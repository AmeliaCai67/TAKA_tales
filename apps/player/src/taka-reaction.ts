import type { TakaReaction } from "./api";
import type { InteractionAudio, InteractionSound } from "./mechanics/interaction-audio";
import {
    isReactionPresetId,
    resolveReactionPreset,
    reactionPresetsEnabled,
    type ResolvedReactionPreset,
} from "./reaction-presets";
import { planReactionTimeline, type ReactionStep } from "./reaction-timeline";
import { bridgeReactionToToonAct } from "./toon-stage/toon-dsl-bridge";

const ALLOWED: Record<string, ReadonlySet<string>> = {
    takaEmotion: new Set(["happy", "curious", "calm", "surprised"]),
    takaTilt: new Set(["left", "right", "none"]),
    gesture: new Set(["nod", "dance", "none"]),
    lamp: new Set(["bright", "soft", "none"]),
    vfx: new Set(["wind-streaks", "bubbles", "splash-drops", "notes", "none"]),
    sfx: new Set(["wind", "water", "splash", "bell", "none"]),
};

let epoch = 0;
let timers = new Set<ReturnType<typeof setTimeout>>();
let activeFigure: HTMLElement | null = null;
let activeVfx: HTMLElement | null = null;
let audio: InteractionAudio | null = null;

export interface ReactionContext { storyId: string; sceneKey: string; }
export interface ThrottleState { key: string; bigCount: number; lastBigPresetId: string | null; }
export interface ReactionPlan {
    kind: "preset" | "legacy" | "throttled" | "none";
    preset?: ResolvedReactionPreset;
    reaction?: TakaReaction;
    throttled?: boolean;
    reducedMotion?: boolean;
}

let throttleState: ThrottleState | null = null;

export function freeReactionEnabled(): boolean {
    try {
        const param = new URLSearchParams(globalThis.location.search).get("taka_free_reaction");
        if (param === "0") { localStorage.setItem("taka_free_reaction", "0"); return false; }
        if (param === "1") { localStorage.setItem("taka_free_reaction", "1"); return true; }
        return localStorage.getItem("taka_free_reaction") !== "0";
    } catch { return true; }
}

export function sanitizeTakaReaction(value: unknown): TakaReaction | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const source = value as Record<string, unknown>;
    const clean: TakaReaction = {};
    for (const [key, allowed] of Object.entries(ALLOWED)) {
        const candidate = source[key];
        if (typeof candidate === "string" && allowed.has(candidate)) {
            (clean as Record<string, string>)[key] = candidate;
        }
    }
    if (isReactionPresetId(source.presetId)) clean.presetId = source.presetId;
    if (source.source === "tool_call" || source.source === "fallback") clean.source = source.source;
    return Object.keys(clean).length ? clean : null;
}

/** 按页面 stageCue 的许可丢掉名单外的反应。nod 对应点头，blink_warm 对应眼灯转亮。 */
export function filterStageActs(reaction: TakaReaction | null, allowedActs: readonly string[]): TakaReaction | null {
    if (!reaction || typeof reaction !== "object") return null;
    const allow = new Set(allowedActs);
    const next: TakaReaction = { ...reaction };
    if (next.gesture === "dance" || (next.gesture === "nod" && !allow.has("nod"))) delete next.gesture;
    if (next.lamp === "bright" && !allow.has("blink_warm")) delete next.lamp;
    return sanitizeTakaReaction(next);
}

function reducedMotion(): boolean {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function makeThrottleKey(context: ReactionContext | null): string {
    if (!context) return "@@anonymous";
    return `${context.storyId ?? "@@anon-story"}:${context.sceneKey ?? "@@anon-scene"}`;
}

function reconcileThrottleState(current: ThrottleState | null, context: ReactionContext | null): ThrottleState {
    const key = makeThrottleKey(context);
    if (current && current.key === key) return current;
    return { key, bigCount: 0, lastBigPresetId: null };
}

export function planReaction(
    reaction: TakaReaction | null,
    options: {
        freeReactionEnabled: boolean;
        reactionPresetsEnabled: boolean;
        reducedMotion: boolean;
        throttleState: ThrottleState | null;
        context: ReactionContext | null;
    },
): { plan: ReactionPlan; nextThrottleState: ThrottleState | null } {
    const { freeReactionEnabled, reactionPresetsEnabled, reducedMotion } = options;
    if (!freeReactionEnabled || !reaction) {
        return { plan: { kind: "none" }, nextThrottleState: options.throttleState };
    }

    const state = reconcileThrottleState(options.throttleState, options.context);
    const preset = reactionPresetsEnabled && reaction.presetId ? resolveReactionPreset(reaction.presetId) : null;

    if (preset) {
        if (preset.tier === "gentle") {
            return { plan: { kind: "preset", preset, reducedMotion }, nextThrottleState: state };
        }
        const throttled = state.bigCount >= 2 || state.lastBigPresetId === preset.presetId;
        if (throttled) {
            return {
                plan: { kind: "legacy", reaction: legacyFields(reaction), throttled: true, reducedMotion },
                nextThrottleState: state,
            };
        }
        return {
            plan: { kind: "preset", preset, reducedMotion },
            nextThrottleState: {
                key: state.key,
                bigCount: state.bigCount + 1,
                lastBigPresetId: preset.presetId,
            },
        };
    }

    return { plan: { kind: "legacy", reaction: legacyFields(reaction), throttled: false, reducedMotion }, nextThrottleState: state };
}

function legacyFields(reaction: TakaReaction): TakaReaction {
    const { presetId, source, ...legacy } = reaction;
    return legacy;
}

function schedule(callback: () => void, delayMs: number): void {
    const id = setTimeout(() => {
        timers.delete(id);
        callback();
    }, delayMs);
    timers.add(id);
}

function clearTimers(): void {
    for (const id of timers) clearTimeout(id);
    timers.clear();
}

function clearActive(): void {
    clearTimers();
    if (activeFigure) {
        for (const key of ["reactionEmotion", "reactionTilt", "reactionGesture", "reactionLamp",
                           "reactionPreset", "reactionAnimation", "reactionSource",
                           "reactionLampPattern", "reactionMotion", "reactionThrottled",
                           "storyMotion", "storyLamp"]) {
            delete activeFigure.dataset[key];
        }
        activeFigure.style.removeProperty("--reaction-eye-color");
        activeFigure.style.removeProperty("--reaction-step-dur");
    }
    activeFigure = null;
    activeVfx?.remove();
    activeVfx = null;
    audio?.stop();
}

export function cancelTakaReaction(): void {
    epoch++;
    clearActive();
}

/** Test-only hook to isolate module-level state between tests. */
export function resetTakaReactionState(): void {
    epoch++;
    clearActive();
    throttleState = null;
}

function hasActivePreset(figure: HTMLElement): boolean {
    return figure.dataset.reactionPreset !== undefined;
}

function hasReactionDataset(figure: HTMLElement): boolean {
    return (
        figure.dataset.reactionPreset !== undefined ||
        figure.dataset.reactionAnimation !== undefined ||
        figure.dataset.reactionEmotion !== undefined ||
        figure.dataset.reactionTilt !== undefined ||
        figure.dataset.reactionGesture !== undefined ||
        figure.dataset.reactionLamp !== undefined ||
        figure.dataset.reactionLampPattern !== undefined ||
        figure.dataset.reactionMotion !== undefined
    );
}

export function consumeStoryMotion(id: string): void {
    if (typeof document === "undefined") return;
    const figure = document.getElementById("taka-figure");
    if (!figure) return;
    if (hasActivePreset(figure)) return;
    if (hasReactionDataset(figure)) cancelTakaReaction();
    activeFigure = figure;
    figure.dataset.storyMotion = id;
    bridgeReactionToToonAct(id);
}

export function consumeStoryLamp(id: string): void {
    if (typeof document === "undefined") return;
    const figure = document.getElementById("taka-figure");
    if (!figure) return;
    if (hasActivePreset(figure)) return;
    if (hasReactionDataset(figure)) cancelTakaReaction();
    activeFigure = figure;
    figure.dataset.storyLamp = id;
    bridgeReactionToToonAct('', id);
}

function playReactionSound(kind: string, mine: number): void {
    void import("./mechanics/interaction-audio").then(({ InteractionAudio: Audio }) => {
        if (mine !== epoch) return;
        audio ??= new Audio();
        audio.play(kind as InteractionSound);
    }).catch(() => {});
}

export function consumeTakaReaction(value: unknown, context?: ReactionContext): () => void {
    cancelTakaReaction();
    const reaction = sanitizeTakaReaction(value);
    if (!reaction || !freeReactionEnabled()) return () => {};
    const figure = document.getElementById("taka-figure");
    if (!figure) return () => {};

    const planResult = planReaction(reaction, {
        freeReactionEnabled: true,
        reactionPresetsEnabled: reactionPresetsEnabled(),
        reducedMotion: reducedMotion(),
        throttleState,
        context: context ?? null,
    });
    const { plan } = planResult;
    throttleState = planResult.nextThrottleState;

    if (plan.kind === "none") return () => {};

    const mine = epoch;
    const isReduced = plan.reducedMotion ?? false;
    activeFigure = figure;

    if (plan.kind === "preset") {
        const preset = plan.preset!;
        figure.dataset.reactionPreset = preset.presetId;
        figure.dataset.reactionAnimation = preset.animationId;
        figure.dataset.reactionSource = reaction.source ?? "fallback";
        bridgeReactionToToonAct(preset.presetId);

        if (!isReduced && preset.vfx !== "none") {
            const layer = buildVfxLayer(preset.vfx);
            if (layer) {
                figure.append(layer);
                activeVfx = layer;
            }
        }

        const timeline = planReactionTimeline(preset.steps, {
            durationMs: preset.durationMs,
            reducedMotion: isReduced,
        });

        const applyStep = (step: ReactionStep) => {
            if (mine !== epoch) return;
            figure.dataset.reactionMotion = step.motion;
            figure.dataset.reactionLampPattern = step.eyePattern;
            figure.style.setProperty("--reaction-eye-color", step.eyeColor);
            figure.style.setProperty("--reaction-step-dur", `${step.durMs}ms`);
            if (step.sfx !== "none") playReactionSound(step.sfx, mine);
        };

        for (const step of timeline.steps) {
            if (step.atMs <= 0) applyStep(step);
            else schedule(() => applyStep(step), step.atMs);
        }

        schedule(() => { if (mine === epoch) cancelTakaReaction(); }, timeline.durationMs);
        return () => { if (mine === epoch) cancelTakaReaction(); };
    }

    const legacy = plan.reaction!;
    if (legacy.takaEmotion) figure.dataset.reactionEmotion = legacy.takaEmotion;
    if (!isReduced) {
        if (legacy.takaTilt && legacy.takaTilt !== "none") figure.dataset.reactionTilt = legacy.takaTilt;
        if (legacy.gesture && legacy.gesture !== "none") figure.dataset.reactionGesture = legacy.gesture;
        if (legacy.vfx && legacy.vfx !== "none") {
            const layer = buildLegacyVfxLayer(legacy.vfx);
            figure.append(layer);
            activeVfx = layer;
        }
    }
    if (legacy.lamp && legacy.lamp !== "none") figure.dataset.reactionLamp = legacy.lamp;
    if (legacy.sfx && legacy.sfx !== "none") playReactionSound(legacy.sfx, mine);
    if (plan.throttled) figure.dataset.reactionThrottled = "1";

    schedule(() => { if (mine === epoch) cancelTakaReaction(); }, 1200);
    return () => { if (mine === epoch) cancelTakaReaction(); };
}

function buildVfxLayer(vfx: "notes" | "sparkles" | "none"): HTMLElement | null {
    if (vfx === "none") return null;
    const layer = document.createElement("div");
    layer.className = `taka-reaction-vfx ${vfx}`;
    layer.setAttribute("aria-hidden", "true");
    const count = vfx === "notes" ? 2 : 8;
    for (let i = 0; i < count; i++) {
        const el = document.createElement("i");
        el.style.setProperty("--reaction-i", String(i));
        layer.append(el);
    }
    return layer;
}

function buildLegacyVfxLayer(vfx: string): HTMLElement {
    const layer = document.createElement("div");
    layer.className = `taka-reaction-vfx ${vfx}`;
    layer.setAttribute("aria-hidden", "true");
    const count = vfx === "notes" ? 2 : 12;
    for (let i = 0; i < count; i++) layer.append(document.createElement("i"));
    return layer;
}
