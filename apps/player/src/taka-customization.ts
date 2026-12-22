import { t } from "./i18n";
import { errorMessage } from "./errors";
import {
    applyTakaLook,
    clearTakaLook,
    defaultTakaLook,
    loadTakaLook,
    sanitizeTakaLook,
    saveTakaLook,
    SHELL_PALETTE,
    toShellMarkPoint,
    MAX_MARK_GROUPS,
    type SprayColor,
    type SprayShape,
    type TakaLook,
} from "./taka-look";
import { DEFAULT_TAKA_VOICE_ID, type TakaVoiceId } from "./taka-voices";
import { createVoicePreview } from "./taka-voice-preview";
import { voicePickerEnabled } from "./voice-picker";
import { session, generationChildId } from "./session";
import { api } from "./api";
import { overlayHolds, setOverlayOpen } from "./overlays";
import { showStatus } from "./settings";
import { playBubbleTap } from "./sfx";
import { uiV2Enabled, pulseReplayFeedback, speakUiText, stopUiSpeech } from "./ui-v2";

export interface CustomizationHandle { close(): void }

export function customizationEnabled(): boolean {
    try {
        const param = new URLSearchParams(globalThis.location.search).get("taka_customization");
        if (param === "0") { localStorage.setItem("taka_customization", "0"); return false; }
        if (param === "1") { localStorage.setItem("taka_customization", "1"); return true; }
        return localStorage.getItem("taka_customization") !== "0";
    } catch { return true; }
}

export function shouldOfferCustomization(hasResume: boolean): boolean {
    return customizationEnabled() && !hasResume;
}

const COLORS: SprayColor[] = ["sun", "sky", "coral", "mint"];
const SHAPES: SprayShape[] = ["dot", "star", "dash"];

function bucketIcon(color: SprayColor): string {
    const palette = SHELL_PALETTE[color]!;
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="bucket-${color}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${palette.top}"/><stop offset=".55" stop-color="${palette.mid}"/><stop offset="1" stop-color="${palette.bottom}"/></linearGradient></defs><path d="M18 20 C16 3 48 3 46 20" fill="none" stroke="#c7d4d7" stroke-width="4" stroke-linecap="round"/><path d="M13 22 Q32 17 51 22 L47 55 Q32 60 17 55Z" fill="url(#bucket-${color})" stroke="#18323e" stroke-width="2.5"/><rect x="11" y="18" width="42" height="8" rx="4" fill="${palette.mid}" stroke="#18323e" stroke-width="2.5"/><path d="M21 30 L23 48" stroke="#ffffff" stroke-opacity=".55" stroke-width="4" stroke-linecap="round"/></svg>`;
}

function crayonIcon(color: SprayColor): string {
    const spray = SHELL_PALETTE[color]!.spray;
    return `<svg viewBox="0 0 52 76" aria-hidden="true"><g transform="rotate(8 26 38)"><path d="M17 16 L26 2 L35 16Z" fill="${spray}" stroke="#263c47" stroke-width="2"/><path d="M17 16 H35 V63 Q26 68 17 63Z" fill="#f4dfba" stroke="#263c47" stroke-width="2"/><path d="M17 25 H35 V48 H17Z" fill="${spray}"/><path d="M17 25 H35 M17 48 H35" stroke="#263c47" stroke-width="2"/><path d="M21 29 V43" stroke="#ffffff" stroke-opacity=".55" stroke-width="3" stroke-linecap="round"/><path d="M20 17 L26 7" stroke="#ffffff" stroke-opacity=".55" stroke-width="2"/></g></svg>`;
}

function eraserIcon(): string {
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-18 32 32)"><rect x="10" y="22" width="44" height="28" rx="9" fill="#ff9f9a" stroke="#263c47" stroke-width="2.5"/><path d="M36 23 H53 V49 H36Z" fill="#7ed5e8" stroke="#263c47" stroke-width="2.5"/><path d="M17 28 H29" stroke="#ffffff" stroke-opacity=".65" stroke-width="4" stroke-linecap="round"/></g></svg>`;
}

function confirmIcon(): string {
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 33 L28 43 L48 21" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

const GUIDE_SPEAKER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>`;
const BRUSH_BADGE_ICON = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3C10 3 5 9.2 5 12.6a5 5 0 0 0 10 0C15 9.2 10 3 10 3Z"/></svg>`;
const CRAYON_BADGE_ICON = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 5 5-9 9H3v-5l9-9z"/><path d="m10 5 5 5"/></svg>`;

function voiceIcon(id: TakaVoiceId): string {
    if (id === "soft_bubble") {
        return `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="24" fill="rgba(255,230,200,.15)" stroke="currentColor" stroke-width="3"/><circle cx="26" cy="30" r="4" fill="currentColor"/><circle cx="38" cy="30" r="4" fill="currentColor"/><path d="M24 42 Q32 48 40 42" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>`;
    }
    if (id === "energetic_motor") {
        return `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M20 32 L12 24 M20 32 L12 40" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M44 32 L52 24 M44 32 L52 40" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="32" r="16" fill="rgba(255,230,200,.15)" stroke="currentColor" stroke-width="3"/><circle cx="28" cy="30" r="3" fill="currentColor"/><circle cx="36" cy="30" r="3" fill="currentColor"/></svg>`;
    }
    // classic_bot
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="18" y="18" width="28" height="28" rx="6" fill="rgba(255,230,200,.15)" stroke="currentColor" stroke-width="3"/><circle cx="26" cy="30" r="4" fill="currentColor"/><circle cx="38" cy="30" r="4" fill="currentColor"/><path d="M26 42 Q32 45 38 42" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>`;
}

function syncTakaVoiceToCloud(voiceId: TakaVoiceId): void {
    const childId = generationChildId();
    if (!childId) return;
    const child = session.children.find(c => c.id === childId);
    if (child) {
        child.prefs = { ...child.prefs, taka_voice_id: voiceId };
    }
    api.patchChild(childId, { prefs: { taka_voice_id: voiceId } })
        .then(updated => {
            const i = session.children.findIndex(c => c.id === updated.id);
            if (i >= 0) session.children[i] = updated;
        })
        .catch(e => {
            showStatus(t("settings.sync_failed") + errorMessage(e), 3000);
        });
}

export function maybeStartTakaCustomization(
    storyId: string,
    hasResume: boolean,
    onStart: (look: TakaLook) => void,
): CustomizationHandle | null {
    if (!shouldOfferCustomization(hasResume)) return null;
    const figure = document.getElementById("taka-figure");
    if (!figure) return null;

    let originalLook = loadTakaLook(storyId);
    let look = sanitizeTakaLook(originalLook);
    let selectedCrayon: SprayColor = look.shellColor === "original" ? "sun" : look.shellColor;
    let closed = false;
    let finished = false;
    let hasEdits = false;
    let activePointer: number | null = null;
    let lastPoint: { x: number; y: number } | null = null;
    const life = new AbortController();
    const parent = figure.parentNode;
    const nextSibling = figure.nextSibling;
    const voicePreview = createVoicePreview({
        onPulse: active => figure.classList.toggle("taka-voice-preview-pulse", active),
    });
    const stage = document.getElementById("stage");
    const shelf = document.getElementById("shelf-screen");
    const stageInertOutsideOverlay = (stage?.inert ?? false) && !overlayHolds.active;
    const shelfInert = shelf?.inert ?? false;
    const notifyOverlay = (open: boolean) => {
        setOverlayOpen("customization", open);
        if (typeof CustomEvent === "function") {
            document.dispatchEvent(new CustomEvent("taka-overlay-pause", { detail: { kind: "customization", open } }));
        }
    };

    const overlay = document.createElement("div");
    overlay.className = "taka-customization";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "taka-custom-title");

    const undersea = document.createElement("div");
    undersea.className = "taka-custom-undersea";
    undersea.setAttribute("aria-hidden", "true");
    const beams = [
        { left: "12%", rotate: "22deg", delay: "0s", duration: "7s" },
        { left: "42%", rotate: "18deg", delay: "-2.3s", duration: "8.5s" },
        { left: "72%", rotate: "26deg", delay: "-4.6s", duration: "6s" },
    ];
    for (const cfg of beams) {
        const beam = document.createElement("div");
        beam.className = "taka-custom-beam";
        beam.style.left = cfg.left;
        beam.style.transform = `rotate(${cfg.rotate})`;
        beam.style.animationDelay = cfg.delay;
        beam.style.animationDuration = cfg.duration;
        undersea.append(beam);
    }
    const bubbles = [
        { left: "4%", size: 6, duration: 13, delay: 0, top: "78%" },
        { left: "7%", size: 10, duration: 17, delay: -4, top: "42%" },
        { left: "10%", size: 5, duration: 11, delay: -7, top: "65%" },
        { left: "13%", size: 8, duration: 15, delay: -2, top: "88%" },
        { left: "16%", size: 12, duration: 19, delay: -9, top: "28%" },
        { left: "84%", size: 7, duration: 14, delay: -3, top: "74%" },
        { left: "87%", size: 11, duration: 18, delay: -6, top: "50%" },
        { left: "90%", size: 4, duration: 10, delay: -1, top: "91%" },
        { left: "93%", size: 9, duration: 16, delay: -5, top: "36%" },
        { left: "96%", size: 6, duration: 12, delay: -8, top: "62%" },
    ];
    for (const cfg of bubbles) {
        const bubble = document.createElement("span");
        bubble.className = "taka-custom-bubble";
        bubble.style.left = cfg.left;
        bubble.style.width = `${cfg.size}px`;
        bubble.style.height = `${cfg.size}px`;
        bubble.style.setProperty("--bubble-top", cfg.top);
        bubble.style.animationDelay = `${cfg.delay}s`;
        bubble.style.animationDuration = `${cfg.duration}s`;
        bubble.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="rgba(200,240,255,0.22)" stroke="rgba(230,250,255,0.14)" stroke-width="1"/></svg>`;
        undersea.append(bubble);
    }
    const planktons = [
        { left: "22%", top: "30%", delay: 0, duration: 4 },
        { left: "35%", top: "55%", delay: -1.2, duration: 5 },
        { left: "50%", top: "25%", delay: -2.4, duration: 4.5 },
        { left: "65%", top: "60%", delay: -0.8, duration: 5.5 },
        { left: "78%", top: "38%", delay: -3.2, duration: 4 },
        { left: "28%", top: "70%", delay: -1.8, duration: 6 },
    ];
    for (const cfg of planktons) {
        const p = document.createElement("span");
        p.className = "taka-custom-plankton";
        p.style.left = cfg.left;
        p.style.top = cfg.top;
        p.style.animationDelay = `${cfg.delay}s`;
        p.style.animationDuration = `${cfg.duration}s`;
        undersea.append(p);
    }
    overlay.append(undersea);

    const v2 = uiV2Enabled();
    let guideBtn: HTMLButtonElement | null = null;
    let guideTimer: ReturnType<typeof setTimeout> | null = null;
    const playGuide = (pulse: boolean) => {
        if (!v2 || closed) return;
        if (pulse && guideBtn) pulseReplayFeedback(guideBtn);
        speakUiText(t("customization.guide_spoken"));
    };

    const title = document.createElement("h2");
    title.id = "taka-custom-title";
    title.className = "taka-custom-sr-only";
    title.textContent = t("customization.title");
    const preview = document.createElement("div");
    preview.className = "taka-custom-preview";
    preview.setAttribute("aria-hidden", "true");
    const bucketsRow = document.createElement("div");
    bucketsRow.className = "taka-custom-tool-row taka-custom-buckets";
    const crayonsRow = document.createElement("div");
    crayonsRow.className = "taka-custom-tool-row taka-custom-crayons";

    const voiceSection = document.createElement("div");
    voiceSection.className = "taka-custom-voices";
    voiceSection.setAttribute("role", "group");
    voiceSection.setAttribute("aria-label", t("customization.voice_section"));
    // 声线选择未开放：整段不出现在换装工作台。
    const voicesOpen = voicePickerEnabled();

    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "taka-custom-reset";
    reset.innerHTML = eraserIcon();
    reset.setAttribute("aria-label", t("customization.reset_aria"));

    const start = document.createElement("button");
    start.type = "button";
    start.className = "taka-custom-start";
    start.innerHTML = v2
        ? `${confirmIcon()}<span class="taka-custom-start-label">${t("customization.done_btn")}</span>`
        : confirmIcon();
    start.setAttribute("aria-label", v2 ? t("customization.done_btn") : t("customization.start"));
    const actions = document.createElement("div");
    actions.className = "taka-custom-actions";
    actions.append(reset, start);

    if (v2) {
        guideBtn = document.createElement("button");
        guideBtn.type = "button";
        guideBtn.className = "taka-custom-guide";
        guideBtn.setAttribute("aria-label", `${t("customization.guide")}（${t("reader.replay_aria")}）`);
        guideBtn.innerHTML = `<span class="taka-custom-guide-ico">${GUIDE_SPEAKER_ICON}</span><span class="taka-custom-guide-text">${t("customization.guide")}</span>`;
        guideBtn.addEventListener("click", () => {
            playBubbleTap();
            playGuide(true);
        }, { signal: life.signal });

        const studioTools = document.createElement("div");
        studioTools.className = "taka-custom-studio-tools";

        const wrapGroup = (row: HTMLElement, kind: "buckets" | "crayons", icon: string, label: string) => {
            const box = document.createElement("section");
            box.className = `taka-custom-group taka-custom-group-${kind}`;
            box.setAttribute("aria-label", label);
            const tag = document.createElement("div");
            tag.className = "taka-custom-group-label";
            tag.innerHTML = `<span class="taka-custom-group-ico">${icon}</span><span>${label}</span>`;
            box.append(tag, row);
            return box;
        };

        studioTools.append(
            wrapGroup(bucketsRow, "buckets", BRUSH_BADGE_ICON, t("customization.buckets_group")),
            wrapGroup(crayonsRow, "crayons", CRAYON_BADGE_ICON, t("customization.crayons_group")),
        );
        overlay.append(title, guideBtn, preview, studioTools, ...(voicesOpen ? [voiceSection] : []), actions);
        guideTimer = setTimeout(() => { guideTimer = null; playGuide(false); }, 180);
    } else {
        overlay.append(title, preview, bucketsRow, crayonsRow, ...(voicesOpen ? [voiceSection] : []), actions);
    }
    document.body.append(overlay);
    preview.append(figure);
    notifyOverlay(true);
    if (stage) stage.inert = true;
    if (shelf) shelf.inert = true;
    applyTakaLook(look);

    const bucketButtons = new Map<SprayColor, HTMLButtonElement>();
    const crayonButtons = new Map<SprayColor, HTMLButtonElement>();
    const voiceButtons = new Map<TakaVoiceId, HTMLButtonElement>();
    const syncControls = () => {
        for (const [color, button] of bucketButtons) button.setAttribute("aria-pressed", String(color === look.shellColor));
        for (const [color, button] of crayonButtons) button.setAttribute("aria-pressed", String(color === selectedCrayon));
        for (const [id, button] of voiceButtons) {
            const selected = id === look.voiceId;
            button.setAttribute("aria-pressed", String(selected));
            button.classList.toggle("selected", selected);
        }
        reset.disabled = look.shellColor === "original" && look.marks.length === 0
            && (!voicesOpen || look.voiceId === DEFAULT_TAKA_VOICE_ID);
        start.classList.toggle("has-edits", hasEdits);
    };
    for (const color of COLORS) {
        const bucket = document.createElement("button");
        bucket.type = "button";
        bucket.className = "taka-custom-bucket";
        bucket.innerHTML = bucketIcon(color);
        bucket.setAttribute("aria-label", t(`customization.bucket_${color}`));
        bucket.setAttribute("aria-pressed", "false");
        bucket.addEventListener("click", () => {
            if (v2) playBubbleTap();
            look = { ...look, shellColor: color };
            hasEdits = true;
            applyTakaLook(look);
            const icon = bucket.querySelector("svg");
            icon?.classList.remove("is-tapped");
            if (icon) { void icon.getBoundingClientRect(); icon.classList.add("is-tapped"); }
            syncControls();
        }, { signal: life.signal });
        bucketButtons.set(color, bucket);
        bucketsRow.append(bucket);

        const crayon = document.createElement("button");
        crayon.type = "button";
        crayon.className = "taka-custom-crayon";
        crayon.innerHTML = crayonIcon(color);
        crayon.setAttribute("aria-label", t(`customization.crayon_${color}`));
        crayon.setAttribute("aria-pressed", "false");
        crayon.addEventListener("click", () => {
            if (v2) playBubbleTap();
            selectedCrayon = color;
            syncControls();
        }, { signal: life.signal });
        crayonButtons.set(color, crayon);
        crayonsRow.append(crayon);
    }

    const VOICE_ORDER: TakaVoiceId[] = ["classic_bot", "soft_bubble", "energetic_motor"];
    for (const id of (voicesOpen ? VOICE_ORDER : [])) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "taka-custom-voice";
        button.setAttribute("data-voice-id", id);
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-label", t(`customization.voice_${id}_aria`));
        button.innerHTML = `<span class="taka-custom-voice-icon">${voiceIcon(id)}</span><span class="taka-custom-voice-label">${t(`customization.voice_${id}`)}</span>`;
        button.addEventListener("click", () => {
            look = { ...look, voiceId: id };
            hasEdits = true;
            syncControls();
            if (voicePreview.currentVoiceId === id && voicePreview.isPlaying) voicePreview.stop();
            else voicePreview.play(id);
        }, { signal: life.signal });
        voiceButtons.set(id, button);
        voiceSection.append(button);
    }

    syncControls();

    const svgPoint = (svg: SVGSVGElement, event: PointerEvent) => {
        const matrix = svg.getScreenCTM();
        if (!matrix) return null;
        const point = svg.createSVGPoint();
        point.x = event.clientX;
        point.y = event.clientY;
        const local = point.matrixTransform(matrix.inverse());
        return { raw: local, normalized: toShellMarkPoint(local.x, local.y) };
    };
    const addMark = (raw: DOMPoint, normalized: { x: number; y: number }) => {
        if (lastPoint && Math.hypot(raw.x - lastPoint.x, raw.y - lastPoint.y) < 4) return;
        lastPoint = { x: raw.x, y: raw.y };
        const shape = SHAPES[look.marks.length % SHAPES.length];
        const marks = [...look.marks, { color: selectedCrayon, shape, x: normalized.x, y: normalized.y, rotation: (look.marks.length * 37) % 181 - 90 }];
        if (marks.length > MAX_MARK_GROUPS) marks.shift();
        look = { ...look, marks };
        hasEdits = true;
        applyTakaLook(look);
        syncControls();
    };
    const svg = figure.querySelector<SVGSVGElement>("svg");
    svg?.addEventListener("pointerdown", event => {
        event.stopPropagation?.();
        if (activePointer !== null) return;
        const point = svgPoint(svg, event);
        if (!point?.normalized) return;
        event.preventDefault();
        activePointer = event.pointerId;
        lastPoint = null;
        svg.setPointerCapture(event.pointerId);
        addMark(point.raw, point.normalized);
    }, { signal: life.signal });
    svg?.addEventListener("pointermove", event => {
        if (activePointer !== event.pointerId) return;
        const point = svgPoint(svg, event);
        if (!point?.normalized) return;
        event.preventDefault();
        addMark(point.raw, point.normalized);
    }, { signal: life.signal });
    const release = (event: PointerEvent) => {
        if (activePointer !== event.pointerId) return;
        activePointer = null;
        lastPoint = null;
        if (svg?.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    };
    for (const kind of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
        svg?.addEventListener(kind, event => release(event as PointerEvent), { signal: life.signal });
    }

    const close = () => {
        if (closed) return;
        closed = true;
        activePointer = null;
        if (guideTimer) { clearTimeout(guideTimer); guideTimer = null; }
        if (v2) stopUiSpeech();
        life.abort();
        voicePreview.dispose();
        figure.classList.remove("taka-voice-preview-pulse");
        if (!finished) applyTakaLook(originalLook);
        if (parent && parent.isConnected) {
            if (nextSibling && nextSibling.parentNode === parent) parent.insertBefore(figure, nextSibling);
            else parent.appendChild(figure);
        } else {
            const fallbackHost = document.querySelector<HTMLElement>(".portrait-characters") ?? document.getElementById("stage");
            if (fallbackHost?.isConnected) fallbackHost.appendChild(figure);
        }
        overlay.remove();
        notifyOverlay(false);
        if (stage) stage.inert = stageInertOutsideOverlay || overlayHolds.active;
        if (shelf) shelf.inert = shelfInert;
    };
    reset.addEventListener("click", () => {
        if (finished || closed) return;
        if (v2) playBubbleTap();
        voicePreview.stop();
        clearTakaLook(storyId, undefined);
        // 声线选择未开放时，恢复原样只清颜色与喷涂，保留已存声线，等开关打开再生效。
        const resetLook = voicesOpen
            ? defaultTakaLook()
            : { ...defaultTakaLook(), voiceId: look.voiceId };
        originalLook = resetLook;
        look = resetLook;
        selectedCrayon = "sun";
        hasEdits = false;
        applyTakaLook(look);
        syncControls();
        if (voicesOpen) syncTakaVoiceToCloud(defaultTakaLook().voiceId);
    }, { signal: life.signal });
    start.addEventListener("click", () => {
        if (finished || closed) return;
        if (v2) playBubbleTap();
        finished = true;
        voicePreview.stop();
        look = sanitizeTakaLook(look);
        saveTakaLook(storyId, undefined, look);
        applyTakaLook(look);
        close();
        onStart(look);
        if (voicesOpen) syncTakaVoiceToCloud(look.voiceId);
    }, { signal: life.signal });
    overlay.addEventListener("keydown", event => {
        if (event.key !== "Tab") return;
        const focusable = [...(guideBtn ? [guideBtn] : []), ...bucketButtons.values(), ...crayonButtons.values(), ...voiceButtons.values(), reset, start];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }, { signal: life.signal });
    const initialBucket = look.shellColor === "original" ? "sun" : look.shellColor;
    queueMicrotask(() => { if (!closed) bucketButtons.get(initialBucket)?.focus(); });
    return { close };
}
