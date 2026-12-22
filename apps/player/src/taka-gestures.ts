// 塔卡本体三层交互：轻戳 / 拖拽 / 长按对讲。
//
// 只绑定 #taka-figure 一个节点，不碰通用 gestures.ts / pointer-state.ts 的默认阈值：
//   - 序章拖拽（.is-prelude-draggable）优先，本层直接让路；
//   - overlay 打开、文档隐藏、窗口失焦、指针取消都复位，不产生 tap；
//   - 长按复用 createVoiceSession + createAliyunAsrAdapter（浏览器 SR 回落），
//     识别完成后走 requestStoryReply「原地回答」。
//
// 反应接口 onTriggerReaction(dslPreset) 预留给后续 DSL 组合动作；未知 preset 由
// consumeTakaReaction 的既有 sanitize 安全忽略，本层只负责确定性的轻戳反馈。

import "./taka-gestures.css";
import {
    GestureArbiter,
    TapGuideCounter,
    type TapGuideStorage,
} from "./taka-gesture-machine";
import { overlayHolds } from "./overlays";
import { getToonTakaScreenBox } from "./toon-stage/toon-overlay";
import { readSceneAnchor, type SceneAnchor } from "./scene-anchor";
import {
    createVoiceSession,
    type SpeechRecognitionResultListLike,
} from "./voice-session";
import { createAliyunAsrAdapter } from "./aliyun-asr-adapter";
import {
    createVoiceCapture,
    primeVoiceCaptureAudio,
    type VoiceCapture,
    type VoiceCaptureDeps,
} from "./voice-capture";
import { createPushToTalk, type PttSessionHandlers, type PushToTalk } from "./voice-ptt";
import { voiceTrace } from "./voice-debug";
import { audioDebugMarkRelease, audioDebugNotePaint } from "./audio-debug";
import { reportEvent } from "./events";
import { requestStoryReply } from "./generation-client";
import { consumeTakaReaction, cancelTakaReaction } from "./taka-reaction";
import { beginVoiceRecording, isVoiceRecording } from "./voice-recording";
import { requestExitToShelf } from "./settings";
import {
    FOLLOW_SPRING,
    RETURN_SPRING,
    ShakeDetector,
    clampDrag,
    dragTilt,
    springSettled,
    stepSpring,
    type DragBounds,
    type SpringState,
    type Vec2,
} from "./taka-drag-physics";
import { InteractionAudio } from "./mechanics/interaction-audio";
import { voiceCapable } from "./free-input";
import { beginVoiceWait, endVoiceWait } from "./voice-wait";
import { t, lang } from "./i18n";
import { pack } from "./pack";
import { storyState } from "./story-state";
import { generationChildId } from "./session";
import { currentAnonId } from "./anon";
import type { TakaReaction } from "./api";
import type { StoryAct } from "./engine-types";
import type { PcmPreconnect } from "./tts-transport";

const TAP_PRESET = "nod_agree";
const TAP_FLASH_MS = 460;
const GUIDE_COOLDOWN_MS = 8000;
/** 必须大于阿里云 ASR 默认 readyTimeoutMs（6000ms），避免握手超时前被按空文本抢先结算。 */
const ALIYUN_FINALIZE_TIMEOUT_MS = 7000;
/** 幼儿按住时手会轻微滑动：比默认 10px 放宽，避免长按被误判成拖拽。 */
const HOLD_MOVE_THRESHOLD = 16;
const DRAG_PROBE_INTERVAL_MS = 100;
const DRAG_NEAR_PAD = 14;
const BUMP_COOLDOWN_MS = 900;
const SHAKE_COOLDOWN_MS = 1600;
const SHAKE_MARK_MS = 1200;
const GUIDE_KEY_PREFIX = "taka_tap_guide:";
const ACTOR_SELECTOR = [
    ".scene-actor[data-actor]",
    ".portrait-actor[data-actor]",
    '[data-actor="oldmachine"]',
    '[data-actor="old-machine"]',
    '[data-actor*="coral"]',
    ".coral",
    ".coral-cluster",
    ".touch-coral",
    ".environment-coral",
    // 记忆库热区：代码里珊瑚/老机器不一定有实体 actor，热区本身就是落点。
    ".codex-hotspot[data-entry]",
].join(",");

export interface TakaGestureAnswer {
    text: string;
    lang: "zh" | "en";
    pcm?: PcmPreconnect | null;
    acts?: StoryAct[];
    reaction?: TakaReaction;
}

export interface TakaGestureDeps {
    /** 额外的游玩态判定（返回 false 时让路）。 */
    active?: () => boolean;
    /** 把「原地回答」交给阅读面/TTS 呈现；缺省只记录不发请求。 */
    presentAnswer?: (answer: TakaGestureAnswer) => void;
    /** 把孩子的提问写入对话流（如我所书）。 */
    recordQuestion?: (text: string) => void;
    /** 本地兜底提示的朗读通道（沿用项目 TTS 偏好）。 */
    speak?: (text: string) => void;
    /** 生成失败提示（沿用 engine 的 generationError）。 */
    showError?: (error: unknown) => void;
    /** DSL 组合动作接入点；缺省走 consumeTakaReaction({presetId, source:'fallback'})。 */
    onTriggerReaction?: (dslPreset: string) => void;
    /** 轻戳回调：返回 true 时抑制默认长按引导朗读（如 2.0 触发重听当前句）。 */
    onTap?: () => boolean | void;
    storage?: TapGuideStorage;
    now?: () => number;
}

export interface TakaGestureHandle {
    dispose(): void;
    /** 离场/回书架时中止在途手势、录音与生成，但不卸载节点监听。 */
    abort(): void;
    /** 供外部（DSL/测试）直接触发一次预设反应。 */
    triggerReaction(preset: string): void;
}

let liveTrigger: ((preset: string) => void) | null = null;
let gestureSeq = 0;

/** 气泡与塔卡头顶的间距 / 气泡与视口左右边缘的最小边距（px） */
const BUBBLE_GAP = 14;
const BUBBLE_EDGE = 12;

/** 场景切换/离场兜底：气泡挂在 body 上，不会随 #taka-figure 一起消失，残留节点由这里统一清掉。 */
export function clearTakaGestureBubbles(): void {
    if (typeof document === "undefined") return;
    document.querySelectorAll(".taka-gesture-bubble").forEach(node => node.remove());
}

/** 预留接口：后续 worktree 的 DSL 组合动作可直接调用；未挂载时安静忽略。 */
export function onTriggerReaction(dslPreset: string): void {
    if (typeof dslPreset !== "string" || !dslPreset.trim()) return;
    liveTrigger?.(dslPreset.trim());
}

const mounted = new WeakMap<HTMLElement, TakaGestureHandle>();

export function mountTakaGestures(el: HTMLElement, deps: TakaGestureDeps = {}): TakaGestureHandle {
    mounted.get(el)?.dispose();
    const handle = createTakaGestures(el, deps);
    mounted.set(el, handle);
    return handle;
}

function createTakaGestures(el: HTMLElement, deps: TakaGestureDeps): TakaGestureHandle {
    const clock = deps.now ?? (() => performance.now());
    const machine = new GestureArbiter({ moveThreshold: HOLD_MOVE_THRESHOLD });
    const life = new AbortController();
    const audio = new InteractionAudio(() => active());
    const guideCounter = new TapGuideCounter(guideStorage(deps.storage), GUIDE_KEY_PREFIX + guideScope());
    let disposed = false;
    let held = false;
    let activePointer: number | null = null;
    let longTimer: ReturnType<typeof setTimeout> | null = null;
    let tapTimer: ReturnType<typeof setTimeout> | null = null;
    let dragResetTimer: ReturnType<typeof setTimeout> | null = null;
    let listenHintTimer: ReturnType<typeof setTimeout> | null = null;
    let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
    let bubbleEl: HTMLElement | null = null;
    let lastGuideAt = -Infinity;
    let micHintShown = false;
    let lastProbeAt = -Infinity;
    let dragBounds: DragBounds | null = null;
    let dragTarget: Vec2 = { x: 0, y: 0 };
    let dragSpring: SpringState = { x: 0, y: 0, vx: 0, vy: 0 };
    let dragRaf: number | null = null;
    let dragLastTs = 0;
    let dragParent: HTMLElement | null = null;
    let dragParentOverflow: string | null = null;
    let dragArt: SVGElement | null = null;
    let dizzyVfx: HTMLElement | null = null;
    let shakeMarkTimer: ReturnType<typeof setTimeout> | null = null;
    let shakeCooldownUntil = -Infinity;
    const shake = new ShakeDetector();
    let recordingScene: SceneAnchor | null = null;
    // 录音状态（与话筒滑条共用）：PTT 相位进入 listening 即静音全场，离开录音/思考态释放。
    let releaseRecordingMute: (() => void) | null = null;
    const mutePlaybackForRecording = (): void => { releaseRecordingMute ??= beginVoiceRecording(); };
    const unmutePlaybackAfterRecording = (): void => { releaseRecordingMute?.(); releaseRecordingMute = null; };
    let pendingAnswer: AbortController | null = null;
    let browserRec: BrowserSpeechRecognition | null = null;
    let aliyunAdapter: ReturnType<typeof createAliyunAsrAdapter> | null = null;
    let asrProvider: "aliyun" | "browser" = aliyunEnabled() ? "aliyun" : "browser";
    const lastBump = new WeakMap<HTMLElement, number>();
    const reduceMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    // setFigureState 会整体覆写 #taka-figure 的 className（只留 px-*），
    // 所以交互态同时写在 data-* 上，CSS 也按 data-* 选中，避免手感被场景状态机擦掉。
    const MARKS = {
        "taka-tap-flash": "takaTap",
        "is-listening": "takaListening",
        "is-dragging": "takaDragging",
        "gesture-pressed": "takaPressed",
        "is-thinking": "takaThinking",
        "taka-shake": "takaShake",
    } as const;
    type Mark = keyof typeof MARKS;
    const setMark = (name: Mark, on: boolean): void => {
        el.classList.toggle(name, on);
        if (on) el.dataset[MARKS[name]] = "1";
        else delete el.dataset[MARKS[name]];
    };
    const hasMark = (name: Mark): boolean => el.dataset[MARKS[name]] === "1";
    const instanceMark = `m${++gestureSeq}`;

    const hasVisibleCustomModal = (): boolean => {
        const modals = document.querySelectorAll<HTMLElement>(
            ".taka-custom-overlay, .taka-custom-modal, .taka-customization",
        );
        for (const modal of modals) {
            if (modal.hidden) continue;
            if (typeof getComputedStyle === "function") {
                const style = getComputedStyle(modal);
                if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
            }
            return true;
        }
        return false;
    };

    const active = (): boolean =>
        !disposed &&
        !document.hidden &&
        !overlayHolds.active &&
        !el.classList.contains("is-prelude-draggable") &&
        !el.classList.contains("px-mode") &&
        !document.body.classList.contains("on-shelf") &&
        !document.body.classList.contains("on-gate") &&
        !document.body.classList.contains("collect-active") &&
        !hasVisibleCustomModal() &&
        readSceneAnchor() !== null &&
        (deps.active?.() ?? true);

    /* ---------- 轻戳 ---------- */
    const showGuide = () => {
        const now = clock();
        // 冷却与「前 3 次」一起把门：冷却内的连点不消耗次数，否则孩子一口气点三下就再也见不到引导。
        if (now - lastGuideAt < GUIDE_COOLDOWN_MS) return;
        if (!guideCounter.recordTap()) return;
        lastGuideAt = now;
        const text = t("engine.taka_ask_hold_hint");
        showBubble(text, 4200);
        deps.speak?.(text);
    };

    const tap = () => {
        const handled = deps.onTap?.() === true;
        fireTapFeedback(TAP_PRESET);
        if (!handled) showGuide();
    };

    const fireTapFeedback = (preset: string) => {
        setMark("taka-tap-flash", false);
        void el.offsetWidth;
        setMark("taka-tap-flash", true);
        if (tapTimer) clearTimeout(tapTimer);
        tapTimer = setTimeout(() => { tapTimer = null; setMark("taka-tap-flash", false); }, TAP_FLASH_MS);
        audio.play("servo_chirp");
        triggerPreset(preset);
    };

    const triggerPreset = (preset: string) => {
        if (deps.onTriggerReaction) {
            deps.onTriggerReaction(preset);
            return;
        }
        const anchor = readSceneAnchor();
        // consumeTakaReaction 会对未知 presetId 安全忽略（sanitize 名单外即丢弃）。
        consumeTakaReaction({ presetId: preset, source: "fallback" } as TakaReaction, {
            storyId: anchor?.storyId ?? safePackId(),
            sceneKey: anchor?.sceneKey ?? "",
        });
    };

    /* ---------- 长按对讲 ---------- */
    const currentSceneKey = (): string => recordingScene?.sceneKey ?? readSceneAnchor()?.sceneKey ?? "";

    const prewarmMic = (): VoiceCapture | null => {
        if (asrProvider !== "aliyun") return null; // 浏览器 SR 自己开麦，不走预录
        if (isVoiceRecording() && !releaseRecordingMute) return null; // 另一语音入口正在录音，不抢占麦克风
        const capability = voiceCapable();
        if (capability === "unsupported" || capability === "denied") return null;
        const capture = createVoiceCapture({
            mediaDevices: navigator.mediaDevices,
            AudioWorkletNodeCtor: window.AudioWorkletNode,
            onEvent: (type, payload) => {
                voiceTrace(type, payload);
                reportEvent({ type, scene_key: currentSceneKey(), payload });
            },
        });
        // 预录在 pointerdown 的同一拍启动：getUserMedia / worklet 启动空窗被长按的 380ms 覆盖。
        void capture.prewarm().catch(() => { /* 预热失败：长按后会走权限/设备错误流 */ });
        return capture;
    };

    const dropMic = (capture: VoiceCapture | null): void => {
        try { capture?.stop(); } catch { /* 已释放 */ }
    };

    const enterLongPress = () => {
        if (!active()) {
            resetGesture("inactive");
            return;
        }
        // 双语音入口互斥：free-input 正在录音时（非本入口持有录音锁）不抢占麦克风。
        if (isVoiceRecording() && !releaseRecordingMute) {
            held = false;
            return;
        }
        // 先检查能力，避免权限拒绝/不支持时提前挂出永不过期的「我在听」气泡或打断上一轮 thinking。
        const capability = voiceCapable();
        if (capability === "unsupported" || capability === "denied") {
            held = false;
            if (ptt.phase === "thinking") return;
            if (listenHintTimer) clearTimeout(listenHintTimer);
            setMark("is-listening", true);
            listenHintTimer = setTimeout(() => { listenHintTimer = null; setMark("is-listening", false); }, 700);
            hintOnce(t(capability === "denied" ? "engine.mic_not_allowed" : "engine.voice_unsupported"));
            ptt.cancel();
            return;
        }
        // 上一轮还在 thinking（松手 250ms + 网络收尾）：不抢断、不改 recordingScene、不覆写思考视觉与气泡。
        if (!ptt.begin()) {
            held = false;
            return;
        }
        if (ptt.phase !== "listening") {
            held = false;
            return;
        }
        held = true;
        recordingScene = readSceneAnchor();
        pendingAnswer?.abort();
        pendingAnswer = null;
        endVoiceWait("generation");
        // 不在开录瞬间播提示音：预录已经开麦，「嘀」会落进孩子语音首帧。
        // 开始反馈交给震动 + 眼灯呼吸（CSS，由 ptt onPhase("listening") 同步点亮）；口头提示由收尾/失败文案承接。
        try { navigator.vibrate?.(15); } catch { /* 不支持震动 */ }
    };

    const endLongPress = () => {
        held = false;
        // 松手立即切「思考态」；250ms 尾音缓冲与 finish 时机由 PTT 负责（voice-ptt）。
        ptt.release();
    };

    const abortLongPress = () => {
        held = false;
        recordingScene = null;
        const wasVoice = hasMark("is-listening") || hasMark("is-thinking");
        if (listenHintTimer) { clearTimeout(listenHintTimer); listenHintTimer = null; }
        setMark("is-listening", false);
        setMark("is-thinking", false);
        ptt.cancel();
        if (wasVoice) hideBubble();
    };

    const handleVoiceFinal = (text: string, holdMs: number) => {
        const scene = recordingScene;
        recordingScene = null;
        if (!scene) return;
        const clean = text.trim();
        if (clean.length < 2) {
            promptRetry();
            return;
        }
        // 转写立即上屏：家长能看到孩子被听成了什么，也是定位「吞句」问题的第一现场。
        showBubble(t("engine.voice_heard", { text: clean }), Math.min(3200, Math.max(1800, Math.round(holdMs * 1.2))));
        voiceTrace("voice_heard_shown", { asr_text_len: clean.length });
        const latest = readSceneAnchor();
        if (!latest || latest.sceneKey !== scene.sceneKey) return;

        const controller = new AbortController();
        pendingAnswer?.abort();
        pendingAnswer = controller;
        beginVoiceWait("generation");
        void requestStoryReply(latest.sceneKey, latest.narration, clean, latest.sceneKey, undefined, controller.signal)
            .then(reply => {
                if (controller.signal.aborted) { reply.pcm?.close(); return; }
                const stillHere = readSceneAnchor();
                if (!stillHere || stillHere.sceneKey !== latest.sceneKey) {
                    reply.pcm?.close();
                    return;
                }
                pendingAnswer = null;
                endVoiceWait("generation");
                if (reply.action === "exit") {
                    reply.pcm?.close();
                    reportEvent({ type: "voice_exit_intent", scene_key: latest.sceneKey, payload: { via: "server-intent" } });
                    cancelTakaReaction();
                    hideBubble();
                    requestExitToShelf();
                    return;
                }
                if (reply.type === "ignore") {
                    // 脏话（无方向性）：零反馈——不回应、不记录、不弹 503
                    reply.pcm?.close();
                    cancelTakaReaction();
                    hideBubble();
                    return;
                }
                const answer = reply.text?.trim() ?? "";
                if (!answer) {
                    reply.pcm?.close();
                    showBubble(t("engine.err_503"), 3200);
                    return;
                }
                deps.recordQuestion?.(clean);
                if (deps.presentAnswer) {
                    deps.presentAnswer({
                        text: answer,
                        lang: reply.lang,
                        pcm: reply.pcm,
                        acts: reply.acts,
                        reaction: reply.reaction,
                    });
                } else {
                    reply.pcm?.close();
                }
            }, error => {
                if (controller.signal.aborted) { return; }
                pendingAnswer = null;
                endVoiceWait("generation");
                deps.showError?.(error);
            });
    };

    const promptRetry = () => {
        clearListeningVisual();
        const text = t("engine.taka_ask_retry");
        showBubble(text, 3600);
        deps.speak?.(text);
    };

    const handleVoiceError = (error: string, reason: string) => {
        // 阿里云链路失败 → 本会话粘性回落浏览器 SR（与 free-input 同策略）。
        if (asrProvider === "aliyun" && (reason === "network" || reason === "service-not-allowed" || reason === "start-throw")) {
            const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SR) {
                asrProvider = "browser";
                aliyunAdapter?.dispose();
                aliyunAdapter = null;
                // 手指还按着：用浏览器 SR 重开这一轮；PTT 保证旧会话的回调全部失效。
                if (held) ptt.restart();
                return;
            }
        }
        recordingScene = null;
        if (reason === "not-allowed") {
            try { localStorage.setItem("taka_voice_broken", "1"); } catch { /* 隐私模式 */ }
            clearListeningVisual();
            hideBubble();
            hintOnce(t("engine.mic_not_allowed"));
            return;
        }
        if (reason === "no-speech") {
            promptRetry();
            return;
        }
        if (reason === "aborted") {
            clearListeningVisual();
            hideBubble();
            return;
        }
        if (reason === "audio-capture") {
            clearListeningVisual();
            hideBubble();
            hintOnce(t("engine.mic_no_device"));
            return;
        }
        clearListeningVisual();
        hideBubble();
        hintOnce(t("engine.mic_unavailable"));
        // error 只用于兜底（无麦克风/服务不可用），不把原始异常抛给用户。
        void error;
    };

    const hintOnce = (text: string) => {
        if (micHintShown) return;
        micHintShown = true;
        showBubble(text, 3600);
    };

    const clearListeningVisual = () => {
        setMark("is-listening", false);
        setMark("is-thinking", false);
        if (listenHintTimer) { clearTimeout(listenHintTimer); listenHintTimer = null; }
    };

    /* ---------- 语音会话（复用 free-input 同一套适配器） ---------- */
    const buildVoiceSession = (capture: VoiceCapture | null, handlers: PttSessionHandlers) => {
        const session = createVoiceSession({
            finalizeTimeoutMs: asrProvider === "aliyun" ? ALIYUN_FINALIZE_TIMEOUT_MS : undefined,
            now: () => performance.now(),
            schedule: (fn, ms) => setTimeout(fn, ms),
            cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
            startRecognition(recHandlers) {
                if (asrProvider === "aliyun") {
                    // 每次 attempt 一个新适配器：预热 capture 是一次性的，不能跨轮复用。
                    aliyunAdapter?.dispose();
                    aliyunAdapter = createAliyunAsrAdapter({
                        wsUrl: asrWsUrl(),
                        capture,
                        captureDeps: capture ? undefined : captureDeps(),
                        onEvent: (type, payload) => {
                            voiceTrace(type, payload);
                            reportEvent({ type, scene_key: currentSceneKey(), payload });
                        },
                    });
                    aliyunAdapter.startRecognition(recHandlers);
                    return;
                }
                const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
                if (!SR) {
                    recHandlers.onerror({ error: "service-not-allowed" });
                    recHandlers.onend();
                    return;
                }
                const rec = new SR();
                rec.lang = lang === "zh" ? "zh-CN" : "en-US";
                rec.interimResults = true;
                rec.onstart = recHandlers.onstart;
                rec.onresult = event => recHandlers.onresult({
                    results: event.results as unknown as SpeechRecognitionResultListLike,
                    resultIndex: event.resultIndex,
                });
                rec.onend = recHandlers.onend;
                rec.onerror = event => recHandlers.onerror({ error: event.error });
                browserRec = rec;
                try { rec.start(); } catch { recHandlers.onerror({ error: "start-throw" }); recHandlers.onend(); }
            },
            stopRecognition: () => {
                audioDebugMarkRelease();
                if (asrProvider === "aliyun") { aliyunAdapter?.stopRecognition(); return; }
                browserRec?.stop();
            },
            abortRecognition: () => {
                if (asrProvider === "aliyun") { aliyunAdapter?.abortRecognition(); return; }
                browserRec?.abort();
            },
            onState: state => {
                if (state === "recording") setMark("is-listening", true);
                handlers.onState(state);
            },
            onTranscript: text => {
                if (ptt.phase !== "listening") return;
                // 实时转写保留末尾最新内容（长句/英文实时说话时看到的是最新一段，不是开头 32 字）
                showBubble(text.slice(-48) || t("engine.voice_hint_recording"), 0);
                audioDebugNotePaint(text);
                handlers.onTranscript(text);
            },
            onNoTranscript: () => { /* 保持「我在听」，收尾时统一提示重说 */ },
            onFinalize: (text, meta) => handlers.onFinalize(text, meta),
            onError: (error, meta) => handlers.onError(error, meta),
        });
        return session;
    };

    const ptt: PushToTalk = createPushToTalk({
        now: clock,
        schedule: (fn, ms) => setTimeout(fn, ms),
        cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
        prewarm: prewarmMic,
        releasePrewarm: dropMic,
        createSession: (capture, handlers) => buildVoiceSession(capture, handlers),
        onPhase: phase => {
            if (phase === "listening") {
                mutePlaybackForRecording(); // 麦克风已开：旁白/音效/风声全部让位
                setMark("is-listening", true);
                showBubble(t("engine.voice_hint_recording"), 0);
            } else if (phase === "thinking") {
                // 松手后麦克风仍开 releaseBufferMs，保持静音直到收尾
                setMark("is-listening", false);
                setMark("is-thinking", true);
                showBubble(t("engine.voice_thinking"), 0);
            } else {
                unmutePlaybackAfterRecording();
                setMark("is-listening", false);
                setMark("is-thinking", false);
            }
        },
        onFinal: (text, info) => {
            setMark("is-thinking", false);
            handleVoiceFinal(text, info.holdMs);
        },
        onError: (error, info) => {
            setMark("is-thinking", false);
            handleVoiceError(error, info.reason);
        },
    });

    /* ---------- 拖拽：弹簧跟手 + 倾角 + 松手回正 ---------- */
    const startDragLoop = () => {
        if (dragRaf !== null) return;
        const frame = (ts: number) => {
            dragRaf = null;
            if (!dragBounds) return;
            const dt = dragLastTs ? ts - dragLastTs : 16.7;
            dragLastTs = ts;
            const moving = hasMark("is-dragging");
            if (reduceMotion()) {
                dragSpring = { x: dragTarget.x, y: dragTarget.y, vx: 0, vy: 0 };
            } else {
                dragSpring = stepSpring(dragSpring, dragTarget, dt, moving ? FOLLOW_SPRING : RETURN_SPRING);
            }
            const x = reduceMotion() ? dragTarget.x : dragSpring.x;
            const y = reduceMotion() ? dragTarget.y : dragSpring.y;
            el.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
            // 倾角放在内层 svg 上：figure 自己带 translate(-50%,-50%)，直接 rotate 会让中心漂移。
            if (!reduceMotion() && dragArt) dragArt.style.rotate = `${dragTilt(x).toFixed(2)}deg`;
            probeScenery(el.getBoundingClientRect());
            if (!moving && springSettled(dragSpring, { x: 0, y: 0 })) {
                resetDragStyle();
                return;
            }
            dragRaf = requestAnimationFrame(frame);
        };
        dragRaf = requestAnimationFrame(frame);
    };

    const stopDragLoop = () => {
        if (dragRaf !== null) { cancelAnimationFrame(dragRaf); dragRaf = null; }
    };

    const releaseDragOverflow = () => {
        if (dragParent && dragParentOverflow !== null) dragParent.style.overflow = dragParentOverflow;
        dragParent = null;
        dragParentOverflow = null;
    };

    const beginDrag = () => {
        stopDragLoop();
        releaseDragOverflow();
        if (dragResetTimer) { clearTimeout(dragResetTimer); dragResetTimer = null; }
        // 上一次回正可能还没停稳：先归零再量边界，避免把残余 translate 算进初始位姿。
        setMark("is-dragging", false);
        el.style.transition = "none";
        el.style.removeProperty("translate");
        dragArt = el.querySelector("svg");
        dragArt?.style.removeProperty("rotate");
        void el.offsetWidth;
        dragBounds = measureDragBounds(el);
        dragTarget = { x: 0, y: 0 };
        dragSpring = { x: 0, y: 0, vx: 0, vy: 0 };
        dragLastTs = 0;
        dragParent = el.parentElement;
        if (dragParent) {
            dragParentOverflow = dragParent.style.overflow;
            // 安全层只有一屏宽、立绘却占 ~79%：横向先按「中心」放宽，再临时放开裁切，
            // 否则横拖只剩几十像素，手感像没反应。
            dragParent.style.overflow = "visible";
        }
        shake.reset();
        setMark("is-dragging", true);
        startDragLoop();
    };

    const applyDrag = (dx: number, dy: number) => {
        if (!dragBounds) return;
        dragTarget = clampDrag(dx, dy, dragBounds);
        if (dragRaf === null) startDragLoop();
    };

    const finishDrag = () => {
        setMark("is-dragging", false);
        dragTarget = { x: 0, y: 0 };
        if (reduceMotion()) {
            resetDragStyle();
            return;
        }
        if (dragRaf === null) startDragLoop();
    };

    const resetDragStyle = () => {
        stopDragLoop();
        if (dragResetTimer) { clearTimeout(dragResetTimer); dragResetTimer = null; }
        setMark("is-dragging", false);
        dragBounds = null;
        dragTarget = { x: 0, y: 0 };
        dragSpring = { x: 0, y: 0, vx: 0, vy: 0 };
        dragLastTs = 0;
        releaseDragOverflow();
        el.style.transition = "none";
        el.style.removeProperty("translate");
        if (dragArt) { dragArt.style.removeProperty("rotate"); dragArt = null; }
        requestAnimationFrame(() => { if (!hasMark("is-dragging")) el.style.removeProperty("transition"); });
    };

    /* ---------- 摇一摇：被摇晕 / 逗乐 ---------- */
    const showDizzyVfx = () => {
        if (dizzyVfx) dizzyVfx.remove();
        const vfx = document.createElement("div");
        vfx.className = "taka-dizzy-vfx";
        vfx.setAttribute("aria-hidden", "true");
        el.append(vfx);
        dizzyVfx = vfx;
        setTimeout(() => {
            vfx.remove();
            if (dizzyVfx === vfx) dizzyVfx = null;
        }, SHAKE_MARK_MS);
    };

    const clearShake = () => {
        shake.reset();
        shakeCooldownUntil = -Infinity;
        if (shakeMarkTimer) { clearTimeout(shakeMarkTimer); shakeMarkTimer = null; }
        setMark("taka-shake", false);
        if (dizzyVfx) { dizzyVfx.remove(); dizzyVfx = null; }
    };

    const triggerShake = () => {
        const now = clock();
        if (now < shakeCooldownUntil) return;
        shakeCooldownUntil = now + SHAKE_COOLDOWN_MS;
        shake.reset();
        setMark("taka-shake", true);
        if (shakeMarkTimer) clearTimeout(shakeMarkTimer);
        shakeMarkTimer = setTimeout(() => {
            shakeMarkTimer = null;
            setMark("taka-shake", false);
        }, SHAKE_MARK_MS);
        if (!reduceMotion()) showDizzyVfx();
        audio.play("dizzy_chirp", 0, 0.9);
        showBubble(t("engine.taka_shake_bubble"), 2200);
        try { navigator.vibrate?.([0, 30, 40, 30]); } catch { /* 不支持震动 */ }
    };

    const probeScenery = (figureRect: DOMRect) => {
        const now = clock();
        if (now - lastProbeAt < DRAG_PROBE_INTERVAL_MS) return;
        lastProbeAt = now;
        const nodes = document.querySelectorAll<HTMLElement>(ACTOR_SELECTOR);
        let checked = 0;
        for (const node of nodes) {
            if (checked >= 16) break;
            if (node.closest("#taka-figure")) continue;
            const actor = node.dataset.actor ?? node.dataset.entry ?? node.className;
            if (!/coral|oldmachine|old-machine/i.test(String(actor))) continue;
            if (!node.getClientRects().length) continue;
            const style = getComputedStyle(node);
            if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
            checked += 1;
            const actorRect = node.getBoundingClientRect();
            if (!actorRect.width || !actorRect.height) continue;
            if (!rectsNear(figureRect, actorRect, DRAG_NEAR_PAD)) continue;
            if (now - (lastBump.get(node) ?? -Infinity) < BUMP_COOLDOWN_MS) continue;
            lastBump.set(node, now);
            node.classList.remove("taka-bumped");
            void node.offsetWidth;
            node.classList.add("taka-bumped");
            setTimeout(() => node.classList.remove("taka-bumped"), 480);
            const cx = actorRect.left + actorRect.width / 2;
            const cy = actorRect.top + actorRect.height / 2;
            rippleAt(cx, cy);
            bubbleBurstAt(cx, cy);
            audio.play(/oldmachine|old-machine/i.test(String(actor)) ? "metal_clink_soft" : "bubble_pop", 0, 0.7);
        }
    };

    /* ---------- 指针绑定 ---------- */
    const clearLongTimer = () => {
        if (longTimer) { clearTimeout(longTimer); longTimer = null; }
    };

    const scheduleLongPress = (delayMs = machine.holdMs) => {
        clearLongTimer();
        longTimer = setTimeout(() => {
            longTimer = null;
            if (disposed || !held || machine.state !== "pending") return;
            const now = clock();
            const outcome = machine.tick(now);
            if (outcome.type === "longpress") {
                enterLongPress();
                return;
            }
            // setTimeout 早到 0.1–2ms 时重新补排剩余毫秒，防止长按永不生效。
            if (held && machine.state === "pending") {
                const startedAt = machine.startedAt;
                const remaining = startedAt === null
                    ? machine.holdMs
                    : Math.max(1, Math.ceil(machine.holdMs - (now - startedAt)));
                scheduleLongPress(remaining);
            }
        }, delayMs);
    };

    const releaseCapture = (pointerId: number | null) => {
        if (pointerId === null) return;
        try { if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId); } catch { /* 已释放 */ }
    };

    const resetGesture = (reason: string) => {
        const outcome = machine.cancel(reason);
        if (outcome.type !== "cancel") return;
        clearLongTimer();
        releaseCapture(outcome.pointerId);
        activePointer = null;
        held = false;
        setMark("gesture-pressed", false);
        resetDragStyle();
        clearShake();
        abortLongPress();
    };

    const onDown = (event: PointerEvent) => {
        if (event.button !== 0 || !active()) return;
        const outcome = machine.down(clock(), event.clientX, event.clientY, event.pointerId);
        if (outcome.type !== "pending") return;
        activePointer = event.pointerId;
        held = true;
        event.preventDefault();
        event.stopPropagation();
        setMark("gesture-pressed", true);
        try { el.setPointerCapture(event.pointerId); } catch { /* capture 不可用仍能收 move/up */ }
        // 双语音入口互斥（以及 thinking 收尾中）：正在录音时不预热也不抢占麦克风。
        if (!isVoiceRecording()) {
            // AudioContext 必须在 pointerdown 的同步手势任务里创建 + resume；
            // 等到 380ms 的 setTimeout 里就晚了（iOS/WebView 会一直 suspended）。
            primeVoiceCaptureAudio();
            ptt.press();
        }
        scheduleLongPress();
    };

    const onMove = (event: PointerEvent) => {
        if (activePointer === null) return;
        const outcome = machine.move(clock(), event.clientX, event.clientY, event.pointerId);
        if (outcome.type === "ignored" || outcome.type === "none") return;
        if (!active()) {
            resetGesture("inactive");
            return;
        }
        event.stopPropagation();
        if (outcome.type !== "drag") return;
        clearLongTimer();
        // thinking 态（上一轮正在 250ms 尾音缓冲或等待 ASR 返回）不得因再次拖拽塔卡而被中止。
        if (ptt.phase !== "thinking") {
            if (outcome.from === "longpress") abortLongPress();
            else ptt.cancel();
        }
        if (outcome.entered) beginDrag();
        applyDrag(outcome.dx, outcome.dy);
        if (bubbleEl) positionBubble(); // 气泡不再挂在塔卡节点上：拖拽时跟着真实头顶位置走
        if (shake.push(clock(), event.clientX, event.clientY)) triggerShake();
    };

    const onUp = (event: PointerEvent) => {
        if (activePointer === null) return;
        const outcome = machine.up(clock(), event.clientX, event.clientY, event.pointerId);
        if (outcome.type === "ignored" || outcome.type === "none") return;
        event.stopPropagation();
        clearLongTimer();
        releaseCapture(event.pointerId);
        activePointer = null;
        held = false;
        setMark("gesture-pressed", false);
        if (outcome.type === "tap") { ptt.tap(); tap(); }
        else if (outcome.type === "end-longpress") endLongPress();
        else if (outcome.type === "end-drag") {
            if (ptt.phase !== "thinking") ptt.cancel();
            finishDrag();
        }
    };

    const onPointerEnd = (reason: string) => (event: PointerEvent) => {
        const outcome = machine.cancel(reason, event.pointerId);
        if (outcome.type !== "cancel") return;
        clearLongTimer();
        releaseCapture(outcome.pointerId);
        activePointer = null;
        held = false;
        setMark("gesture-pressed", false);
        resetDragStyle();
        clearShake();
        if (ptt.phase !== "thinking") abortLongPress();
    };

    el.addEventListener("pointerdown", onDown, { signal: life.signal });
    el.addEventListener("pointermove", onMove, { signal: life.signal });
    el.addEventListener("pointerup", onUp, { signal: life.signal });
    el.addEventListener("pointercancel", onPointerEnd("pointer-cancel"), { signal: life.signal });
    el.addEventListener("lostpointercapture", onPointerEnd("capture-lost"), { signal: life.signal });
    // 浏览器长按菜单/文本选择/原生拖拽会打断按住不放的手势（尤其 iOS/Android WebView）。
    const blockDefault = (event: Event) => event.preventDefault();
    el.addEventListener("contextmenu", blockDefault, { signal: life.signal });
    el.addEventListener("selectstart", blockDefault, { signal: life.signal });
    el.addEventListener("dragstart", blockDefault, { signal: life.signal });
    el.dataset.takaGestures = instanceMark;

    const onVisibility = () => { if (document.hidden) resetGesture("hidden"); };
    const onBlur = () => resetGesture("blur");
    document.addEventListener("visibilitychange", onVisibility, { signal: life.signal });
    window.addEventListener("blur", onBlur, { signal: life.signal });
    const unsubscribeOverlay = overlayHolds.subscribe(heldNow => { if (heldNow) resetGesture("overlay"); });
    const preludeObserver = new MutationObserver(() => {
        if (el.classList.contains("is-prelude-draggable") || el.classList.contains("px-mode")) resetGesture("prelude");
    });
    preludeObserver.observe(el, { attributes: true, attributeFilter: ["class"] });

    /* ---------- 气泡 / 涟漪 ---------- */
    /** 气泡挂在 body 顶层（fixed / z=80），定位在 3D 塔卡真实头顶上方；
     *  头顶空间不足时翻到脚下空白带，仍放不下就贴阅读卡片上沿，绝不把字压在塔卡身上。 */
    function positionBubble(): void {
        if (!bubbleEl || !bubbleEl.isConnected) return;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = bubbleEl.offsetWidth;
        const h = bubbleEl.offsetHeight;
        const half = w / 2;
        const box = getToonTakaScreenBox();
        const centerX = Math.min(
            Math.max(box ? box.cx : vw / 2, half + BUBBLE_EDGE),
            Math.max(half + BUBBLE_EDGE, vw - half - BUBBLE_EDGE),
        );
        let top = box ? box.topY - h - BUBBLE_GAP : BUBBLE_EDGE;
        if (top < BUBBLE_EDGE) {
            const sheet = document.getElementById("reader-sheet");
            const sheetTop = sheet && sheet.getClientRects().length ? sheet.getBoundingClientRect().top : null;
            const below = box ? box.bottomY + BUBBLE_GAP : BUBBLE_EDGE;
            const limit = sheetTop !== null ? sheetTop - BUBBLE_GAP : vh - BUBBLE_EDGE;
            top = below + h <= limit ? below : Math.max(BUBBLE_EDGE, limit - h);
        }
        bubbleEl.style.left = `${Math.round(centerX - half)}px`;
        bubbleEl.style.top = `${Math.round(top)}px`;
    }

    function showBubble(text: string, ttlMs: number): void {
        if (disposed || !text) return;
        if (!bubbleEl || !bubbleEl.isConnected) {
            bubbleEl = document.createElement("div");
            bubbleEl.className = "taka-gesture-bubble";
            bubbleEl.setAttribute("role", "status");
            // 挂 body 而非 #taka-figure：脱离 .portrait-art 的 isolation、.portrait-characters 的
            // overflow:hidden 与 #taka-figure 的 scale，不会再被 3D canvas 压住或被裁掉
            document.body.append(bubbleEl);
        }
        bubbleEl.textContent = text;
        positionBubble();
        if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null; }
        if (ttlMs > 0) bubbleTimer = setTimeout(hideBubble, ttlMs);
    }

    function hideBubble(): void {
        if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null; }
        bubbleEl?.remove();
        bubbleEl = null;
    }

    const myTrigger = (preset: string) => {
        if (!disposed) fireTapFeedback(preset);
    };
    liveTrigger = myTrigger;

    return {
        abort() {
            if (disposed) return;
            const outcome = machine.cancel("abort");
            clearLongTimer();
            releaseCapture(outcome.type === "cancel" ? outcome.pointerId : activePointer);
            activePointer = null;
            held = false;
            setMark("gesture-pressed", false);
            resetDragStyle();
            clearShake();
            pendingAnswer?.abort();
            pendingAnswer = null;
            endVoiceWait("generation");
            abortLongPress();
            unmutePlaybackAfterRecording();
            hideBubble();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            recordingScene = null;
            if (liveTrigger === myTrigger) liveTrigger = null;
            machine.cancel("dispose");
            clearLongTimer();
            if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
            if (dragResetTimer) { clearTimeout(dragResetTimer); dragResetTimer = null; }
            if (listenHintTimer) { clearTimeout(listenHintTimer); listenHintTimer = null; }
            stopDragLoop();
            releaseDragOverflow();
            clearShake();
            pendingAnswer?.abort();
            pendingAnswer = null;
            endVoiceWait("generation");
            ptt.dispose();
            unmutePlaybackAfterRecording();
            aliyunAdapter?.dispose();
            aliyunAdapter = null;
            try { browserRec?.abort(); } catch { /* 已结束 */ }
            browserRec = null;
            hideBubble();
            if (el.dataset.takaGestures === instanceMark) delete el.dataset.takaGestures;
            for (const name of Object.keys(MARKS) as Mark[]) setMark(name, false);
            el.style.removeProperty("translate");
            dragArt?.style.removeProperty("rotate");
            dragArt = null;
            el.style.removeProperty("transition");
            unsubscribeOverlay();
            preludeObserver.disconnect();
            audio.cleanup();
            life.abort();
        },
        triggerReaction(preset: string) {
            if (!disposed && typeof preset === "string" && preset.trim()) fireTapFeedback(preset.trim());
        },
    };
}

function measureDragBounds(el: HTMLElement): DragBounds {
    const pad = 8;
    const container = el.parentElement;
    const box = container?.getBoundingClientRect();
    const viewport = {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
    };
    const area = box && box.width > 0 && box.height > 0
        ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom }
        : viewport;
    const dialog = document.getElementById("dialog");
    if (dialog && !document.body.classList.contains("portrait-reader")) {
        const rect = dialog.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.top > area.top) {
            area.bottom = Math.min(area.bottom, rect.top - pad);
        }
    }
    const figure = el.getBoundingClientRect();
    const centerX = figure.left + figure.width / 2;
    // 横向按「中心」算边界：立绘本身就占安全层 ~79%，按整框裁边只剩几十像素，
    // 孩子横着拖会像没反应。纵向仍按整框收在安全层内，免得压到顶栏/阅读卡。
    const minX = area.left + pad - centerX;
    const maxX = area.right - pad - centerX;
    const minY = area.top + pad - figure.top;
    const maxY = area.bottom - pad - figure.bottom;
    return {
        minX: Math.min(minX, maxX),
        maxX: Math.max(minX, maxX),
        minY: Math.min(minY, maxY),
        maxY: Math.max(minY, maxY),
    };
}

function rectsNear(a: DOMRect, b: DOMRect, pad: number): boolean {
    return !(b.right < a.left - pad || b.left > a.right + pad || b.bottom < a.top - pad || b.top > a.bottom + pad);
}

function rippleAt(x: number, y: number): void {
    const ripple = document.createElement("i");
    ripple.className = "taka-gesture-ripple";
    ripple.setAttribute("aria-hidden", "true");
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    document.body.append(ripple);
    setTimeout(() => ripple.remove(), 700);
}

/** 碰撞处的微弱气泡粒子：只做视觉糖，不参与逻辑，几百毫秒后自清。 */
function bubbleBurstAt(x: number, y: number): void {
    for (let i = 0; i < 4; i += 1) {
        const bubble = document.createElement("i");
        bubble.className = "taka-bubble-particle";
        bubble.setAttribute("aria-hidden", "true");
        bubble.style.left = `${x + (Math.random() * 2 - 1) * 10}px`;
        bubble.style.top = `${y + (Math.random() * 2 - 1) * 6}px`;
        bubble.style.setProperty("--bub-dx", `${(Math.random() * 2 - 1) * 14}px`);
        bubble.style.setProperty("--bub-rise", `${18 + Math.random() * 16}px`);
        bubble.style.setProperty("--bub-delay", `${i * 40}ms`);
        bubble.style.setProperty("--bub-size", `${3 + Math.random() * 3}px`);
        document.body.append(bubble);
        setTimeout(() => bubble.remove(), 1050);
    }
}

function aliyunEnabled(): boolean {
    try {
        const override = new URLSearchParams(globalThis.location.search).get("taka_voice_asr");
        if (override === "1" || override === "0") localStorage.setItem("taka_voice_asr", override);
        return localStorage.getItem("taka_voice_asr") !== "0";
    } catch {
        return true;
    }
}

function asrWsUrl(): string {
    const base = (import.meta.env.VITE_API_BASE || globalThis.location.origin).replace(/^http/, "ws");
    const params = new URLSearchParams({ lang: lang === "en" ? "en" : "zh", story: safePackId() });
    const otter = storyState().otterName;
    if (typeof otter === "string" && otter.trim()) params.set("name", otter.trim().slice(0, 24));
    return `${base}/api/asr/stream?${params.toString()}`;
}

function captureDeps(): VoiceCaptureDeps {
    return {
        mediaDevices: navigator.mediaDevices,
        AudioWorkletNodeCtor: window.AudioWorkletNode,
    };
}

function guideStorage(provided?: TapGuideStorage): TapGuideStorage {
    if (provided) return provided;
    return {
        getItem(key) {
            try { return localStorage.getItem(key); } catch { return null; }
        },
        setItem(key, value) {
            try { localStorage.setItem(key, value); } catch { /* 隐私模式 */ }
        },
    };
}

function guideScope(): string {
    const child = generationChildId();
    if (child) return `child:${child}`;
    return `guest:${currentAnonId() ?? "local"}`;
}

function safePackId(): string {
    try { return pack().id; } catch { return "local"; }
}
