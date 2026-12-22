// 共享语音双向滑条控件（P0 Task 2）
// 只负责 UI/手势：阈值启动、取消、轻点发送、声波/转写、蓝色边缘。
// 不创建 VoiceSession，生命周期通过 onStart/onFinish/onCancel 注入。

import { ICON_MIC } from './icons';
import { uiV2Enabled } from './ui-v2';

export type VoiceControlState = "idle" | "starting" | "recording" | "finalizing" | "disposed";

export function voiceInputOwnsClick(): boolean {
    const state = document.querySelector(".voice-control")?.getAttribute("data-state");
    return state === "starting" || state === "recording" || state === "finalizing";
}

export interface VoiceControlOptions {
    /** 滑条要挂载到的容器；蓝色边缘层会独立挂到 document.body */
    container: HTMLElement;
    /** 文案函数，key 见 i18n engine */
    t(key: string): string;
    /** aria-live 播报（可选；控件内部已写 aria-live，但调用方可额外播报） */
    announce?(text: string): void;
    onStart(): void;
    onFinish(): void;
    onCancel(): void;
}

export interface VoiceControl {
    readonly root: HTMLElement;
    readonly edge: HTMLElement;
    readonly state: VoiceControlState;
    start(): void;
    finish(): void;
    cancel(): void;
    setRecording(): void;
    setTranscript(text: string): void;
    setFinalizing(): void;
    notifySilence?(): void;
    reset(): void;
    dispose(): void;
}

const NUDGE_ANIMATION_MS = 300;

const EDGE_SVG_CANCEL =
    '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

export function mountVoiceControl(opts: VoiceControlOptions): VoiceControl {
    const { container, t, announce, onStart, onFinish, onCancel } = opts;

    let state: VoiceControlState = "idle";
    let pointerId: number | null = null;
    let startX = 0;
    let rawDx = 0;
    let visualDx = 0;
    let suppressActivationClick = false;
    let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
    const isUiV2 = uiV2Enabled();
    let toyMicPointerId: number | null = null;
    let toyHoldStartedAt = 0;
    let toyLocked = false;
    let toyHasTranscript = false;
    let vadSilenceTimer: ReturnType<typeof setTimeout> | null = null;
    let noSpeechTimer: ReturnType<typeof setTimeout> | null = null;

    // ===== DOM =====
    const root = document.createElement("div");
    root.className = "voice-control";
    root.dataset.state = "idle";

    const slider = document.createElement("div");
    slider.className = "voice-slider";
    slider.dataset.state = "idle";
    slider.setAttribute("role", "group");
    slider.setAttribute("aria-label", t("engine.voice_guide"));

    const track = document.createElement("div");
    track.className = "voice-slider-track";

    const progress = document.createElement("div");
    progress.className = "voice-slider-progress";
    progress.setAttribute("aria-hidden", "true");

    const chevronLeft = document.createElement("span");
    chevronLeft.className = "voice-slider-hint left";
    chevronLeft.textContent = "‹";
    chevronLeft.setAttribute("aria-hidden", "true");

    const chevronRight = document.createElement("span");
    chevronRight.className = "voice-slider-hint right";
    chevronRight.textContent = "›";
    chevronRight.setAttribute("aria-hidden", "true");

    const labelLeft = document.createElement("span");
    labelLeft.className = "voice-slider-label left";
    labelLeft.dataset.i18n = "engine.voice_slide_left";
    labelLeft.textContent = t("engine.voice_slide_left");

    const labelRight = document.createElement("span");
    labelRight.className = "voice-slider-label right";
    labelRight.dataset.i18n = "engine.voice_slide_right";
    labelRight.textContent = t("engine.voice_slide_right");

    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = "voice-slider-thumb";
    thumb.innerHTML = ICON_MIC;
    thumb.setAttribute("aria-label", t("engine.voice_guide"));

    const listening = document.createElement("div");
    listening.className = "voice-listening";
    listening.hidden = true;

    const wave = document.createElement("div");
    wave.className = "voice-wave";
    wave.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 5; i++) {
        const bar = document.createElement("i");
        wave.appendChild(bar);
    }

    const transcript = document.createElement("span");
    transcript.className = "voice-transcript";
    transcript.textContent = t("engine.voice_starting");

    listening.appendChild(wave);
    listening.appendChild(transcript);

    track.appendChild(progress);
    track.appendChild(chevronLeft);
    track.appendChild(labelLeft);
    track.appendChild(labelRight);
    track.appendChild(chevronRight);
    track.appendChild(thumb);

    slider.appendChild(track);
    slider.appendChild(listening);
    root.appendChild(slider);

    // 2.0：隐藏滑条，渲染居中 68×68 双模发光玩具麦克风（按住说话松手发 / 单击锁录静音自动发）
    let toyWrap: HTMLDivElement | null = null;
    let toyMic: HTMLButtonElement | null = null;
    let toyCancel: HTMLButtonElement | null = null;
    let toyPill: HTMLDivElement | null = null;
    let toyWave: HTMLDivElement | null = null;
    if (isUiV2) {
        slider.hidden = true;
        toyWrap = document.createElement("div");
        toyWrap.className = "voice-toy-mic-wrap";
        toyWrap.dataset.state = "idle";

        const toyRow = document.createElement("div");
        toyRow.className = "voice-toy-row";

        const toyShell = document.createElement("div");
        toyShell.className = "voice-toy-mic-shell";

        const ripple1 = document.createElement("span");
        ripple1.className = "voice-toy-ripple";
        ripple1.setAttribute("aria-hidden", "true");
        const ripple2 = document.createElement("span");
        ripple2.className = "voice-toy-ripple delay";
        ripple2.setAttribute("aria-hidden", "true");

        toyMic = document.createElement("button");
        toyMic.type = "button";
        toyMic.className = "voice-toy-mic";
        toyMic.setAttribute("aria-label", t("engine.voice_entry_label"));
        toyMic.setAttribute("aria-pressed", "false");
        const micIco = document.createElement("span");
        micIco.className = "voice-toy-mic-ico";
        micIco.innerHTML = ICON_MIC;
        toyWave = document.createElement("div");
        toyWave.className = "voice-wave voice-toy-wave";
        toyWave.setAttribute("aria-hidden", "true");
        for (let i = 0; i < 5; i++) toyWave.appendChild(document.createElement("i"));
        toyMic.append(micIco, toyWave);

        toyShell.append(ripple1, ripple2, toyMic);

        toyCancel = document.createElement("button");
        toyCancel.type = "button";
        toyCancel.className = "voice-toy-cancel";
        toyCancel.hidden = true;
        toyCancel.setAttribute("aria-label", t("engine.voice_cancel"));
        toyCancel.title = t("engine.voice_cancel");
        toyCancel.innerHTML = EDGE_SVG_CANCEL;

        toyRow.append(toyShell, toyCancel);

        toyPill = document.createElement("div");
        toyPill.className = "voice-toy-pill";
        toyPill.textContent = t("engine.voice_entry_label");

        toyWrap.append(toyRow, toyPill);
        root.appendChild(toyWrap);
    }

    // 蓝色边缘层（挂 body，跨主题统一蓝色）
    const edge = document.createElement("div");
    edge.className = "voice-edge";
    edge.setAttribute("role", "status");
    edge.setAttribute("aria-live", "polite");
    edge.setAttribute("aria-label", t("engine.voice_starting"));
    edge.hidden = true;

    const edgeStatus = document.createElement("div");
    edgeStatus.className = "voice-edge-status";
    edgeStatus.textContent = t("engine.voice_starting");

    const edgeCancel = document.createElement("button");
    edgeCancel.type = "button";
    edgeCancel.className = "voice-edge-cancel";
    edgeCancel.innerHTML = `${EDGE_SVG_CANCEL}<span>${t("engine.voice_cancel")}</span>`;
    edgeCancel.setAttribute("aria-label", t("engine.voice_cancel"));

    const edgeHint = document.createElement("div");
    edgeHint.className = "voice-edge-hint";
    edgeHint.textContent = t("engine.voice_tap_anywhere");

    edge.appendChild(edgeStatus);
    edge.appendChild(edgeCancel);
    edge.appendChild(edgeHint);

    container.appendChild(root);
    document.body.appendChild(edge);

    // ===== helpers =====
    const clearToyTimers = (): void => {
        if (vadSilenceTimer) { clearTimeout(vadSilenceTimer); vadSilenceTimer = null; }
        if (noSpeechTimer) { clearTimeout(noSpeechTimer); noSpeechTimer = null; }
    };

    const setState = (next: VoiceControlState): void => {
        if (state === next) return;
        state = next;
        root.dataset.state = next;
        slider.dataset.state = next;
        edge.dataset.state = next;
        if (toyWrap) toyWrap.dataset.state = next;
    };

    const threshold = (): number => Math.max(1, track.clientWidth / 3);

    const maxTravel = (): number => {
        const trackW = track.clientWidth;
        const thumbW = thumb.offsetWidth;
        return Math.max(0, trackW / 2 - thumbW / 2 - 4);
    };

    const paint = (): void => {
        thumb.style.translate = `${visualDx}px 0`;
        const half = track.clientWidth / 2;
        const left = half + Math.min(0, visualDx);
        const width = Math.abs(visualDx);
        progress.style.left = `${(left / track.clientWidth) * 100}%`;
        progress.style.width = `${width}px`;
        const th = threshold();
        const fade = Math.max(0.2, 1 - Math.abs(rawDx) / th);
        labelLeft.style.opacity = String(fade);
        labelRight.style.opacity = String(fade);
        chevronLeft.style.opacity = String(fade);
        chevronRight.style.opacity = String(fade);
    };

    const resetSliderVisuals = (): void => {
        rawDx = 0;
        visualDx = 0;
        paint();
        labelLeft.style.opacity = "1";
        labelRight.style.opacity = "1";
        chevronLeft.style.opacity = "1";
        chevronRight.style.opacity = "1";
    };

    const clearNudgeTimer = (): void => {
        if (nudgeTimer) {
            clearTimeout(nudgeTimer);
            nudgeTimer = null;
        }
    };

    const doAnnounce = (text: string): void => {
        edge.setAttribute("aria-label", text);
        announce?.(text);
    };

    const safe = (fn: () => void): void => {
        try {
            fn();
        } catch {
            /* 消费者回调异常不得破坏控件状态 */
        }
    };

    const resetToIdle = (): void => {
        if (state === "disposed") return;
        setState("idle");
        slider.classList.remove("listening", "dragging", "returning");
        track.hidden = false;
        listening.hidden = true;
        wave.hidden = false;
        edge.hidden = true;
        edgeCancel.hidden = false;
        edgeHint.hidden = false;
        transcript.textContent = t("engine.voice_starting");
        edgeStatus.textContent = t("engine.voice_starting");
        resetSliderVisuals();
        clearNudgeTimer();
        clearToyTimers();
        toyMicPointerId = null;
        toyLocked = false;
        toyHasTranscript = false;
        if (toyWrap) delete toyWrap.dataset.locked;
        if (toyMic) toyMic.setAttribute("aria-pressed", "false");
        if (toyCancel) toyCancel.hidden = true;
        if (toyPill) toyPill.textContent = t("engine.voice_entry_label");
    };

    const doCancel = (): void => {
        // finalizing 也允许丢弃：转写尚未提交，取消入口不能消失
        if (state !== "starting" && state !== "recording" && state !== "finalizing") return;
        resetToIdle();
        doAnnounce(t("engine.voice_cancel"));
        safe(onCancel);
    };

    // 停止录音后的收尾态：识别仍在收最后一句，取消按钮保持可见；不提前宣告「收到」
    const enterFinalizing = (): void => {
        clearToyTimers();
        setState("finalizing");
        edgeCancel.hidden = false;
        edgeHint.hidden = true;
        edgeStatus.textContent = t("engine.voice_status_finalizing");
        if (toyPill) toyPill.textContent = t("engine.voice_status_finalizing");
        doAnnounce(t("engine.voice_status_finalizing"));
    };

    const doFinish = (): void => {
        // finalizing 中重复点击/按键不得再次 finish
        if (state !== "starting" && state !== "recording") return;
        enterFinalizing();
        safe(onFinish);
    };

    const doStart = (via: "pointer" | "keyboard" | "api"): void => {
        if (state !== "idle") return;
        if (via !== "api" && pointerId !== null) {
            try {
                thumb.releasePointerCapture(pointerId);
            } catch {
                /* capture 可能已丢失 */
            }
            pointerId = null;
        }
        setState("starting");
        if (via === "pointer") suppressActivationClick = true;
        // starting 只显示「正在打开麦克风…」与取消入口：真实 capture 成功前不进入
        // listening 外观（无蓝色边缘呼吸、无声波），避免提示与采集脱节。
        slider.classList.remove("dragging", "returning", "nudge", "listening");
        listening.hidden = false;
        wave.hidden = true;
        track.hidden = true;
        edge.hidden = false;
        edge.tabIndex = -1;
        edge.focus({ preventScroll: true });
        transcript.textContent = t("engine.voice_starting");
        edgeStatus.textContent = t("engine.voice_starting");
        edgeCancel.hidden = false;
        edgeHint.hidden = false;
        if (toyMic) toyMic.setAttribute("aria-pressed", "true");
        if (toyCancel) toyCancel.hidden = false;
        if (toyPill) toyPill.textContent = t("engine.voice_starting");
        resetSliderVisuals();
        if (navigator.vibrate) navigator.vibrate(20);
        doAnnounce(t("engine.voice_starting"));
        safe(onStart);
    };

    // ===== pointer events =====
    const onPointerDown = (event: PointerEvent): void => {
        if (state !== "idle") return;
        if (pointerId !== null) return;
        if (event.button !== 0) return;
        event.preventDefault();
        pointerId = event.pointerId;
        startX = event.clientX;
        rawDx = 0;
        visualDx = 0;
        slider.classList.remove("returning", "nudge");
        slider.classList.add("dragging");
        thumb.setPointerCapture(pointerId);
        paint();
    };

    const onPointerMove = (event: PointerEvent): void => {
        if (state !== "idle") return;
        if (event.pointerId !== pointerId) return;
        rawDx = event.clientX - startX;
        visualDx = Math.max(-maxTravel(), Math.min(maxTravel(), rawDx));
        paint();
        if (Math.abs(rawDx) >= threshold()) {
            doStart("pointer");
        }
    };

    const onPointerUp = (event: PointerEvent): void => {
        if (state === "starting" || state === "recording" || state === "finalizing") {
            // 启动序列的 pointerup 不触发发送；其可能产生的合成 click 由 document 捕获消费
            return;
        }
        if (state !== "idle") return;
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        const wasZero = Math.abs(rawDx) < 1;
        slider.classList.remove("dragging");
        slider.classList.add("returning", "nudge");
        resetSliderVisuals();
        clearNudgeTimer();
        nudgeTimer = setTimeout(() => slider.classList.remove("nudge"), NUDGE_ANIMATION_MS);
        doAnnounce(wasZero ? t("engine.voice_guide") : t("engine.voice_guide"));
    };

    const onPointerCancel = (event: PointerEvent): void => {
        if (state === "starting" || state === "recording" || state === "finalizing") return;
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        slider.classList.remove("dragging");
        slider.classList.add("returning");
        resetSliderVisuals();
    };

    const onLostPointerCapture = (event: PointerEvent): void => {
        if (state !== "idle") return;
        if (event.pointerId !== pointerId) return;
        pointerId = null;
        slider.classList.remove("dragging");
        slider.classList.add("returning");
        resetSliderVisuals();
    };

    thumb.addEventListener("pointerdown", onPointerDown);
    thumb.addEventListener("pointermove", onPointerMove);
    thumb.addEventListener("pointerup", onPointerUp);
    thumb.addEventListener("pointercancel", onPointerCancel);
    thumb.addEventListener("lostpointercapture", onLostPointerCapture);

    if (toyMic) {
        const armVadNoSpeech = () => {
            if (noSpeechTimer) clearTimeout(noSpeechTimer);
            noSpeechTimer = setTimeout(() => {
                noSpeechTimer = null;
                if (toyLocked && !toyHasTranscript && (state === "starting" || state === "recording")) {
                    doFinish();
                }
            }, 8000);
        };
        toyMic.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            if (state === "idle") {
                toyMicPointerId = event.pointerId;
                toyHoldStartedAt = performance.now();
                toyLocked = false;
                toyHasTranscript = false;
                if (toyWrap) delete toyWrap.dataset.locked;
                try { toyMic!.setPointerCapture(event.pointerId); } catch { /* ignore */ }
                doStart("pointer");
                return;
            }
            if (state === "starting" || state === "recording") {
                suppressActivationClick = true;
                setTimeout(() => { suppressActivationClick = false; }, 0);
                doFinish();
            }
        });
        toyMic.addEventListener("pointerup", (event) => {
            if (event.pointerId !== toyMicPointerId) return;
            toyMicPointerId = null;
            try { if (toyMic!.hasPointerCapture(event.pointerId)) toyMic!.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
            event.stopPropagation();
            suppressActivationClick = true;
            setTimeout(() => { suppressActivationClick = false; }, 0);
            if (state !== "starting" && state !== "recording") return;
            const heldMs = performance.now() - toyHoldStartedAt;
            if (heldMs >= 380) {
                doFinish();
            } else {
                toyLocked = true;
                if (toyWrap) toyWrap.dataset.locked = "1";
                if (toyPill) toyPill.textContent = t("engine.voice_tap_button_to_send");
                armVadNoSpeech();
            }
        });
        toyMic.addEventListener("pointercancel", (event) => {
            if (event.pointerId !== toyMicPointerId) return;
            toyMicPointerId = null;
            if (!toyLocked && (state === "starting" || state === "recording")) doCancel();
        });
        toyMic.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                if (state === "idle") {
                    toyLocked = true;
                    toyHasTranscript = false;
                    if (toyWrap) toyWrap.dataset.locked = "1";
                    doStart("keyboard");
                    armVadNoSpeech();
                } else if (state === "starting" || state === "recording") {
                    doFinish();
                }
            }
        });
    }
    if (toyCancel) {
        toyCancel.addEventListener("pointerdown", (e) => { e.stopPropagation(); });
        toyCancel.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            doCancel();
        });
    }

    // ===== keyboard =====
    thumb.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (state === "idle") {
                doStart("keyboard");
            } else if (state === "starting" || state === "recording") {
                doFinish();
            }
        }
    });

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape"
            && (state === "starting" || state === "recording" || state === "finalizing")) {
            event.preventDefault();
            doCancel();
        }
    };
    document.addEventListener("keydown", onKeyDown);

    const onEdgeKeyDown = (event: KeyboardEvent): void => {
        if (state !== "starting" && state !== "recording" && state !== "finalizing") return;
        if (event.key === "Escape") {
            event.preventDefault();
            doCancel();
        } else if ((event.key === "Enter" || event.key === " ") && state !== "finalizing") {
            event.preventDefault();
            doFinish();
        }
    };
    edge.addEventListener("keydown", onEdgeKeyDown);

    // ===== 消费启动序列的合成 click；新独立手势开始时清除抑制 =====
    const onDocumentPointerDown = (): void => {
        suppressActivationClick = false;
    };
    document.addEventListener("pointerdown", onDocumentPointerDown);

    // ===== 任意处发送（capture 阶段，确保比选项/hotspot 的 bubble 点击先执行） =====
    // 外壳控件（退出/返回/设置/语言/朗读/音效）在录音中点按照常生效；其余点击一律归「停止并发送」。
    const SHELL_CHROME_SELECTORS = ["#exit-to-shelf", "#reader-back", "#settings-btn", "#lang-toggle", "#speech-btn", "#sfx-btn", ".shell-tools"];
    const isShellChrome = (target: Node): boolean =>
        target instanceof Element && SHELL_CHROME_SELECTORS.some(sel => target.closest(sel) != null);
    const onDocumentClickCapture = (event: MouseEvent): void => {
        if (suppressActivationClick) {
            // 启动 slider 时 pointerup 产生的合成 click：只消费，不发送
            suppressActivationClick = false;
            event.stopPropagation();
            event.preventDefault();
            return;
        }
        if (state === "finalizing") {
            // 收尾中只有取消按钮有效：页面其他点击既不重复 finish，也不得穿透去推进剧情/重挂场景
            event.preventDefault();
            event.stopPropagation();
            const finalizingTarget = event.target as Node | null;
            if (finalizingTarget && (edgeCancel.contains(finalizingTarget) || (toyCancel && toyCancel.contains(finalizingTarget)))) doCancel();
            return;
        }
        if (state !== "starting" && state !== "recording") return;
        const target = event.target as Node | null;
        if (!target) return;
        if (edgeCancel.contains(target) || (toyCancel && toyCancel.contains(target))) {
            event.preventDefault();
            event.stopPropagation();
            doCancel();
            return;
        }
        // 点击滑条本体/转写区/页面任意处都发送。这次点击只属于「停止并发送」：
        // 不交给故事选项/hotspot 导航，也不触发正文打字机的「立即补完」（会重渲染场景、
        // 把仍在收尾的语音控件销毁，转写随之丢失）。但外壳控件（退出/设置/语言等）照常生效，
        // 离场仍走既有的 dispose-only 路径。
        doFinish();
        if (!isShellChrome(target)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    document.addEventListener("click", onDocumentClickCapture, true);

    edgeCancel.addEventListener("click", (event) => {
        event.stopPropagation();
        doCancel();
    });

    // ===== public API =====
    const start = (): void => {
        doStart("api");
    };

    const finish = (): void => {
        doFinish();
    };

    const cancel = (): void => {
        doCancel();
    };

    const setRecording = (): void => {
        if (state !== "starting") return;
        setState("recording");
        // 只有真实 onstart 才进入 listening：蓝色边缘、声波与「塔卡正在听」同拍出现。
        slider.classList.add("listening");
        wave.hidden = false;
        transcript.textContent = t("engine.voice_hint_recording");
        edgeStatus.textContent = t("engine.voice_status_listening");
        edge.setAttribute("aria-label", t("engine.voice_status_listening"));
        if (toyPill && !toyHasTranscript) {
            toyPill.textContent = toyLocked ? t("engine.voice_tap_button_to_send") : t("engine.voice_hint_recording");
        }
        doAnnounce(t("engine.voice_status_listening") + "。" + t("engine.voice_tap_anywhere"));
    };

    const setTranscript = (text: string): void => {
        transcript.textContent = text;
        if (toyPill) toyPill.textContent = text || t("engine.voice_hint_recording");
        const clean = text.trim();
        if (clean && clean !== t("engine.mic_no_speech")) {
            toyHasTranscript = true;
            if (noSpeechTimer) { clearTimeout(noSpeechTimer); noSpeechTimer = null; }
            if (toyLocked && state === "recording") {
                if (vadSilenceTimer) clearTimeout(vadSilenceTimer);
                vadSilenceTimer = setTimeout(() => {
                    vadSilenceTimer = null;
                    if (toyLocked && state === "recording") doFinish();
                }, 2000);
            }
        }
    };

    const notifySilence = (): void => {
        if (toyLocked && toyHasTranscript && state === "recording") {
            doFinish();
        }
    };

    const setFinalizing = (): void => {
        if (state !== "starting" && state !== "recording") return;
        enterFinalizing();
    };

    const reset = (): void => {
        resetToIdle();
    };

    const dispose = (): void => {
        if (state === "disposed") return;
        setState("disposed");
        document.removeEventListener("keydown", onKeyDown);
        edge.removeEventListener("keydown", onEdgeKeyDown);
        document.removeEventListener("pointerdown", onDocumentPointerDown);
        document.removeEventListener("click", onDocumentClickCapture, true);
        clearNudgeTimer();
        clearToyTimers();
        root.remove();
        edge.remove();
    };

    // 初始渲染
    paint();

    return {
        get root() {
            return root;
        },
        get edge() {
            return edge;
        },
        get state() {
            return state;
        },
        start,
        finish,
        cancel,
        setRecording,
        setTranscript,
        setFinalizing,
        notifySilence,
        reset,
        dispose,
    };
}
