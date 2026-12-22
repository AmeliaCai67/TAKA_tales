import { setOverlayOpen } from "./overlays";
import { stageReducedMotion } from "./stage-motion";
import { mountOpeningCg } from "./prelude-cg";
import { mountPreludeDrag, type PreludeDragHandle } from "./prelude-drag";
import { burstBubbles } from "./prelude-bubbles";

const FLAG = "taka_pre_sequence";

export interface PreSequenceGate {
    portrait: boolean;
    enabled: boolean;
    hasSequence: boolean;
    presentationOnly: boolean;
    resuming: boolean;
    /** 本机是否已经看过开场 CG（localStorage 标记）。false 时忽略 resuming，强制走一遍。 */
    seen: boolean;
}

export interface PreSequenceStage {
    layers(): { camera: HTMLElement; host: HTMLElement };
    /** 前奏接管塔卡位姿；false 时按最近一页的目标回位。 */
    holdPose?(hold: boolean): void;
}

export type PreludeTextKey = "cg_playing" | "cg_skip" | "drag_hint";

export interface PreSequenceLife {
    generation: number;
    signal: AbortSignal;
    readGeneration?: () => number;
    baseUrl?: string;
    schedule?: (ms: number, fn: () => void) => () => void;
    /** 界面文案由引擎按当前语言注入；缺省用中文兜底。 */
    text?: (key: PreludeTextKey) => string;
    /** 占位 CG 的自动结束时间。缺省 3000ms。 */
    placeholderMs?: number;
    /** 开场 CG 带声音播放（默认开；进入章节前关掉语音时由引擎传 false）。 */
    sound?: boolean;
    /** CG 淡出时长。缺省 420ms。 */
    fadeMs?: number;
    /** 宣发录制自动拖拽前的停顿。缺省 1200ms。 */
    autoDelayMs?: number;
    autoMs?: number;
}

/** 前奏在拖拽触发后把控制权交回引擎，但自己继续管拖拽与收束。 */
export interface PreSequenceHandle {
    /** 每次正文翻页调用；到最后一页时收束（停拖拽、回正、气泡）。 */
    onPage(index: number, total: number): void;
    dispose(): void;
}

const DEFAULT_TEXT: Record<PreludeTextKey, string> = {
    cg_playing: "开场 CG 播放中（点击跳过）",
    cg_skip: "跳过",
    drag_hint: "拖一拖塔卡，去珊瑚旁边看看吧",
};
const CG_FADE_MS = 420;

/** 宣发参数只看这一次地址栏。不写 localStorage，也不进 flags.json。 */
export function preSequencePreview(): boolean {
    try {
        return new URLSearchParams(globalThis.location.search).get("taka_pv") === "1";
    } catch {
        return false;
    }
}

/** 序章前奏开关。默认开；查询参数 1/0 写入本地后生效，写 "0" 回退关闭。 */
export function preSequenceEnabled(): boolean {
    try {
        const params = new URLSearchParams(globalThis.location.search);
        const raw = params.get(FLAG);
        if (raw === "1" || raw === "0") {
            try { localStorage.setItem(FLAG, raw); } catch { /* URL 决定仍然有效 */ }
            return raw === "1";
        }
        return localStorage.getItem("taka_pre_sequence") !== "0";
    } catch {
        return true;
    }
}

/** 竖屏、开关、前奏、非呈现刷新、非续玩，四条同时成立才进入。 */
// 2026-12-09：序章 CG 的「看过」标记。
// 之前只看 resuming：老玩家（有阅读断点 / 已涂装过）升级后会直接跳过新加的序章 CG，
// 等于永远看不到。现在改成「没看过就必看一遍」，与是否续玩、是否涂装无关。
// 键名是全局的（当前只有第一章有 CG）；以后别的章也加 CG 时改成按 storyId 分开。
const OPENING_CG_SEEN_KEY = "taka_opening_cg_seen";

export function openingCgSeen(): boolean {
    try { return localStorage.getItem(OPENING_CG_SEEN_KEY) === "1"; } catch { return true; }
}

export function markOpeningCgSeen(): void {
    try { localStorage.setItem(OPENING_CG_SEEN_KEY, "1"); } catch { /* 隐私模式忽略 */ }
}

export function shouldRunPreSequence(input: PreSequenceGate): boolean {
    const base = input.portrait && input.enabled && input.hasSequence && !input.presentationOnly;
    if (!base) return false;
    // 没看过 CG → 不管是不是续玩/有没有断点，都要先看一遍。
    if (!input.seen) return true;
    return !input.resuming;
}

/**
 * 书架上的「接着听」还没点，但本地已经有阅读断点时，也不走前奏。
 * 断点条件和开场「接着听」按钮相同：不在开场，或开场上带有页锚点。
 * 显式点了「接着听」时 resuming 为真，同样跳过。
 */
export function preludeBlockedByResume(input: {
    resuming: boolean;
    sceneKey: string;
    startScene: string;
    resumeSceneKey?: string;
    resumePageId?: string;
}): boolean {
    if (input.resuming) return true;
    if (!input.resumeSceneKey || input.sceneKey !== input.startScene) return false;
    return input.resumeSceneKey !== input.startScene || !!input.resumePageId;
}

/** 真正关掉旋转提示，并放开 #stage。只改 CSS 藏不住，inert 还在。 */
function dismissRotateHint(): void {
    const hint = document.getElementById("rotate-hint");
    if (hint) hint.hidden = true;
    setOverlayOpen("rotate-hint", false);
    const stage = document.getElementById("stage");
    if (!stage) return;
    stage.inert = false;
    if (typeof stage.removeAttribute === "function") stage.removeAttribute("aria-hidden");
}

function currentGeneration(life: PreSequenceLife): number {
    return life.readGeneration ? life.readGeneration() : life.generation;
}

function ownsPrelude(life: PreSequenceLife): boolean {
    return life.generation === currentGeneration(life);
}

function defaultSchedule(ms: number, fn: () => void): () => void {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
}

function parseAxis(value: string | undefined, span: number): number | null {
    if (!value) return null;
    const trimmed = value.trim();
    const num = Number.parseFloat(trimmed);
    if (!Number.isFinite(num)) return null;
    if (trimmed.endsWith("%")) return span * num / 100;
    return num;
}

/** 基于回正目标样式坐标计算气泡起点（.portrait-camera 本地 px），避免在回正动画前读到拖拽旧位置。 */
function targetBubblePoint(
    camera: HTMLElement,
    layer: HTMLElement | null,
    figure: HTMLElement,
): { x: number; y: number } | null {
    const cameraBox = camera.getBoundingClientRect?.();
    const figureBox = figure.getBoundingClientRect?.();
    if (!cameraBox || !figureBox?.width) return null;
    const layerBox = layer?.getBoundingClientRect?.();
    if (layerBox && (layerBox.width || layerBox.height)) {
        const targetX = parseAxis(figure.style.left, layerBox.width);
        const targetY = parseAxis(figure.style.top, layerBox.height);
        if (targetX !== null && targetY !== null) {
            return {
                x: layerBox.left - cameraBox.left + targetX,
                y: layerBox.top - cameraBox.top + targetY - figureBox.height / 2,
            };
        }
    }
    return {
        x: figureBox.left - cameraBox.left + figureBox.width / 2,
        y: figureBox.top - cameraBox.top,
    };
}

/**
 * 收束回正。舞台已经按当前页把目标位姿落好；这里用 FLIP 从拖拽位置滑过去，
 * 不直接依赖 CSS 过渡（尺寸/角度变化时 fitActor 会原子落位）。
 */
function flipTo(
    el: HTMLElement,
    before: { left: string; top: string; transform: string },
    reduced: boolean,
    onDone?: () => void,
): () => void {
    const after = { left: el.style.left, top: el.style.top, transform: el.style.transform };
    if (reduced || !before.left || !after.left) { onDone?.(); return () => {}; }
    if (before.left === after.left && before.top === after.top && before.transform === after.transform) {
        onDone?.();
        return () => {};
    }
    el.style.transition = "none";
    el.style.left = before.left;
    el.style.top = before.top;
    el.style.transform = before.transform;
    if (typeof el.animate !== "function") {
        el.style.left = after.left;
        el.style.top = after.top;
        el.style.transform = after.transform;
        el.style.transition = "";
        onDone?.();
        return () => {};
    }
    let cancelled = false;
    let settled = false;
    const animation = el.animate([
        { left: before.left, top: before.top, transform: before.transform },
        { left: after.left, top: after.top, transform: after.transform },
    ], { duration: 620, easing: "cubic-bezier(.42,0,.3,1)" });
    const land = () => {
        if (cancelled || settled) return;
        settled = true;
        el.style.left = after.left;
        el.style.top = after.top;
        el.style.transform = after.transform;
        el.style.transition = "";
        onDone?.();
    };
    const finished = (animation as Animation | undefined)?.finished;
    if (finished?.then) void finished.then(land, land);
    else land(); // 测试桩没有 finished：直接落位
    return () => {
        if (cancelled || settled) return;
        cancelled = true;
        try { animation?.cancel?.(); } catch { /* ignore */ }
        el.style.transition = "";
    };
}

/**
 * 序章第一幕。开着开关、竖屏、场景声明了 preSequence、且不是续玩时进入：
 *   1. 全幅开场 CG（缺失走深海占位，3s 自动结束或点击跳过）；
 *   2. CG 淡出，塔卡可拖拽，珊瑚方向出现虚线引导；
 *   3. 拖到珊瑚旁 → resolve，把正文交回引擎（阅读卡亮起、旁白开始）；
 *   4. 拖拽与杂物清理继续可用，直到
 *   5. 旁白推进到最后一页 → 停拖拽、平滑回正、浮起气泡。
 * 返回 null 表示这次没有接管（缺角色/已中止），引擎照今天的路径走。
 */
export async function runPreSequence(stage: PreSequenceStage, life: PreSequenceLife): Promise<PreSequenceHandle | null> {
    const { camera } = stage.layers();
    const figure = document.getElementById("taka-figure");
    const layer = camera.querySelector<HTMLElement>(".portrait-characters");
    const reduced = stageReducedMotion();
    const schedule = life.schedule ?? defaultSchedule;
    const text = (key: PreludeTextKey) => life.text?.(key) || DEFAULT_TEXT[key];

    dismissRotateHint();
    document.body.classList.add("pre-sequence-active", "pre-sequence-cg");

    let cg: ReturnType<typeof mountOpeningCg> | null = null;
    let drag: PreludeDragHandle | null = null;
    let bubbles: HTMLElement | null = null;
    let cancelFlip: (() => void) | null = null;
    let holding = false;
    let finished = false;
    let stripped = false;

    const releaseHold = () => {
        if (!holding) return;
        holding = false;
        stage.holdPose?.(false);
    };

    // 换场景/离场时的唯一出口：摘掉 CG、引导、杂物、气泡，并把位姿权交还。
    const strip = () => {
        stripped = true;
        cancelFlip?.();
        cancelFlip = null;
        drag?.dispose();
        drag = null;
        bubbles?.remove();
        bubbles = null;
        cg?.dispose();
        cg = null;
        releaseHold();
        document.body.classList.remove("pre-sequence-active", "pre-sequence-cg");
    };
    life.signal.addEventListener("abort", strip, { once: true });
    if (life.signal.aborted) { strip(); return null; }

    const exhausted = () => life.signal.aborted || !ownsPrelude(life);

    const finishFinale = () => {
        drag?.clear();
        const before = figure
            ? { left: figure.style.left, top: figure.style.top, transform: figure.style.transform }
            : null;
        releaseHold();
        const target = figure ? targetBubblePoint(camera, layer, figure) : null;
        const spawnBubbles = () => {
            if (stripped || exhausted() || !target) return;
            bubbles = burstBubbles(camera, target, { reducedMotion: reduced });
        };
        if (figure && before) cancelFlip = flipTo(figure, before, reduced, spawnBubbles);
        else spawnBubbles();
        drag?.dispose();
        drag = null;
    };

    // 1) 开场 CG
    const opening = mountOpeningCg(camera, {
        signal: life.signal,
        baseUrl: life.baseUrl,
        reducedMotion: reduced,
        sound: life.sound,
        placeholderMs: life.placeholderMs,
        schedule,
        label: text,
    });
    cg = opening;
    await opening.done;
    if (exhausted()) { strip(); return null; }
    markOpeningCgSeen(); // 看完（或主动跳过）开场 CG 即记下，下次不再拦
    opening.root.classList.add("is-leaving");
    document.body.classList.remove("pre-sequence-cg");
    await wait(reduced ? 0 : life.fadeMs ?? CG_FADE_MS, life.signal);
    if (exhausted()) { strip(); return null; }
    opening.dispose();
    cg = null;

    // 2) 拖拽 + 引导
    if (!figure || !layer) { strip(); return null; }
    stage.holdPose?.(true);
    holding = true;
    let armed = false;
    let wake: () => void = () => {};
    const near = new Promise<void>((resolve) => {
        wake = resolve;
        // 中止时也要把等待解开，否则 await 会把整条前奏挂在半路。
        life.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    try {
        drag = mountPreludeDrag(figure, {
            layer,
            camera,
            figure,
            signal: life.signal,
            coral: camera.querySelector<HTMLElement>(".portrait-foreground .environment-coral.left"),
            hintText: text("drag_hint"),
            reducedMotion: reduced,
            onNear: () => { if (!armed) { armed = true; wake(); } },
            auto: preSequencePreview(),
            autoDelayMs: life.autoDelayMs,
            autoMs: life.autoMs,
            schedule,
        });
    } catch {
        strip();
        return null;
    }
    await near;
    if (exhausted()) { strip(); return null; }

    // 3) 正文接管：阅读卡亮起；拖拽留给第四步
    document.body.classList.remove("pre-sequence-active");
    drag.hideHint();

    return {
        onPage(index, total) {
            if (finished || total <= 0 || index < total - 1) return;
            finished = true;
            finishFinale();
        },
        dispose: strip,
    };
}
