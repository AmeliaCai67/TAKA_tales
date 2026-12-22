// 长按对讲编排（叶子模块，零 DOM）：按下预热 → 长按开录 → 松手 250ms 尾音 → 收尾。
//
// 手势仲裁（380ms 长按 vs 轻戳 vs 拖拽）留在 taka-gesture-machine；这里只负责语音时序：
//   press()   手指按下：立刻开麦预热（预录环从这一刻开始，孩子马上开口也不丢首字）
//   begin()   长按成立：用预热好的 capture 建会话并开始识别
//   release() 松手：立刻切「思考态」，再留 releaseBufferMs 让尾音进 ASR，然后 finish
//   tap()     没到长按：立刻释放预热麦克风
//   cancel()  拖拽/离屏/取消：中止本轮，不提交
//
// 所有时钟、调度、会话工厂、麦克风预热都由 taka-gestures 注入，Node 端可整链回放。

import type { VoiceCapture } from "./voice-capture";
import type { FinishReason, VoiceSession, VoiceState } from "./voice-session";
import { voiceTrace } from "./voice-debug";

export const PTT_RELEASE_BUFFER_MS = 250;

export type PttPhase = "idle" | "pressed" | "listening" | "thinking" | "heard";

export interface PttPhaseInfo {
    holdMs: number;
    transcript?: string;
    /** 开录时麦克风是否已经在跑（预录接管成功） */
    captureActive?: boolean;
}

export interface PttFinalInfo {
    holdMs: number;
    durationMs: number;
    reason: FinishReason;
}

export interface PttSessionHandlers {
    onState(state: VoiceState): void;
    onTranscript(text: string): void;
    onFinalize(text: string, meta: { reason: FinishReason; durationMs: number; attempt: number }): void;
    onError(error: string, meta: { reason: string; hadTranscript: boolean; attempt: number }): void;
}

export interface PttDeps {
    now(): number;
    schedule(fn: () => void, ms: number): unknown;
    cancel(handle: unknown): void;
    /** 同步创建并启动麦克风预热；不支持时返回 null（begin 会走正常开麦）。 */
    prewarm(): VoiceCapture | null;
    /** 释放预热麦克风（轻点/取消/收尾）。幂等。 */
    releasePrewarm(capture: VoiceCapture | null): void;
    createSession(capture: VoiceCapture | null, handlers: PttSessionHandlers): VoiceSession;
    onPhase(phase: PttPhase, info: PttPhaseInfo): void;
    onTranscript?(text: string): void;
    onFinal(text: string, info: PttFinalInfo): void;
    /** 失败回调在 setPhase("idle") 释放静音后触发：接线层仍可在这条回调里切到浏览器 SR 再调 restart()。 */
    onError(error: string, info: { reason: string; hadTranscript: boolean }): void;
    releaseBufferMs?: number;
}

export interface PushToTalk {
    readonly phase: PttPhase;
    press(): void;
    begin(): boolean;
    release(): void;
    tap(): void;
    cancel(): void;
    restart(): boolean;
    dispose(): void;
}

export function createPushToTalk(deps: PttDeps): PushToTalk {
    const releaseBufferMs = deps.releaseBufferMs ?? PTT_RELEASE_BUFFER_MS;

    let phase: PttPhase = "idle";
    let pressAt = 0;
    let releaseAt = 0;
    let holdMs = 0;
    let session: VoiceSession | null = null;
    let capture: VoiceCapture | null = null;
    let releaseTimer: unknown = null;
    let generation = 0;
    let restartingFromError: VoiceSession | null = null;

    const cancelRelease = (): void => {
        if (releaseTimer != null) {
            deps.cancel(releaseTimer);
            releaseTimer = null;
        }
    };

    const setPhase = (next: PttPhase, info: Partial<PttPhaseInfo> = {}): void => {
        phase = next;
        deps.onPhase(next, { holdMs, ...info });
    };

    const startAttempt = (): void => {
        const myGen = ++generation;
        const current = deps.createSession(capture, {
            onState(state) {
                if (myGen !== generation) return;
                if (state === "recording") {
                    voiceTrace("voice_record_start", {
                        ms_since_press: Math.round(deps.now() - pressAt),
                        hold_duration_ms: holdMs,
                        capture_active: capture?.active ?? false,
                        context_state: capture?.contextState ?? "none",
                        preroll_bytes: capture?.prerollBytes ?? 0,
                        delivered_bytes: capture?.deliveredBytes ?? 0,
                    });
                }
            },
            onTranscript(text) {
                if (myGen !== generation) return;
                deps.onTranscript?.(text);
            },
            onFinalize(text, meta) {
                if (myGen !== generation) return;
                generation += 1; // 迟到回调（onend/二次 error）不得再进场
                const doneCapture = capture;
                capture = null;
                session = null;
                cancelRelease();
                deps.releasePrewarm(doneCapture);
                const clean = text.trim();
                setPhase("heard", { transcript: clean });
                voiceTrace("voice_asr_result", {
                    asr_status: clean ? "text" : "empty",
                    asr_text_len: clean.length,
                    hold_duration_ms: holdMs,
                    duration_ms: Math.round(meta.durationMs),
                    reason: meta.reason,
                    delivered_bytes: doneCapture?.deliveredBytes ?? 0,
                }, clean);
                deps.onFinal(clean, { holdMs, durationMs: meta.durationMs, reason: meta.reason });
                // 本轮结束：允许下一次按压（气泡/回答由接线层继续呈现）
                phase = "idle";
            },
            onError(error, meta) {
                if (myGen !== generation) return;
                const prevPhase = phase;
                voiceTrace("voice_asr_result", {
                    asr_status: `error:${meta.reason}`,
                    error,
                    hold_duration_ms: holdMs,
                    delivered_bytes: capture?.deliveredBytes ?? 0,
                });
                generation += 1;
                cancelRelease();
                const oldSession = session;
                const doneCapture = capture;
                capture = null;
                session = null;
                // 先切回 idle 释放录音静音，再通知上层：避免 no-speech 重试朗读被 isVoiceRecording() 吞掉。
                setPhase("idle");
                deps.releasePrewarm(doneCapture);
                restartingFromError = prevPhase === "listening" ? oldSession : null;
                try {
                    deps.onError(error, { reason: meta.reason, hadTranscript: meta.hadTranscript });
                } finally {
                    restartingFromError = null;
                }
            },
        });
        session = current;
        try {
            current.start();
        } catch (error) {
            const prevPhase = phase;
            voiceTrace("voice_asr_result", {
                asr_status: "error:start-throw",
                error: error instanceof Error ? error.message : String(error),
            });
            generation += 1;
            session = null;
            const doneCapture = capture;
            capture = null;
            setPhase("idle");
            deps.releasePrewarm(doneCapture);
            restartingFromError = prevPhase === "listening" ? current : null;
            try {
                deps.onError(error instanceof Error ? error.message : String(error), {
                    reason: "start-throw",
                    hadTranscript: false,
                });
            } finally {
                restartingFromError = null;
            }
        }
    };

    const press = (): void => {
        if (phase !== "idle") return;
        pressAt = deps.now();
        holdMs = 0;
        setPhase("pressed");
        capture = deps.prewarm();
        voiceTrace("voice_press", {
            capture: capture ? "prewarm" : "none",
            context_state: capture?.contextState ?? "none",
        });
    };

    const begin = (): boolean => {
        if (phase !== "pressed") return false;
        holdMs = Math.max(0, Math.round(deps.now() - pressAt));
        cancelRelease();
        setPhase("listening", { captureActive: capture?.active ?? false });
        voiceTrace("voice_hold", {
            hold_duration_ms: holdMs,
            capture_active: capture?.active ?? false,
            context_state: capture?.contextState ?? "none",
            preroll_bytes: capture?.prerollBytes ?? 0,
        });
        startAttempt();
        return true;
    };

    const tap = (): void => {
        if (phase !== "pressed") return;
        const doneCapture = capture;
        capture = null;
        phase = "idle";
        deps.releasePrewarm(doneCapture);
    };

    const release = (): void => {
        if (phase === "pressed") {
            tap();
            return;
        }
        if (phase !== "listening") return;
        releaseAt = deps.now();
        setPhase("thinking");
        voiceTrace("voice_release", {
            hold_duration_ms: Math.round(releaseAt - pressAt),
            tail_buffer_ms: releaseBufferMs,
            delivered_bytes: capture?.deliveredBytes ?? 0,
            context_state: capture?.contextState ?? "none",
        });
        releaseTimer = deps.schedule(() => {
            releaseTimer = null;
            if (phase !== "thinking" || !session) return;
            try { session.finish("tap-anywhere"); } catch { /* 已结束 */ }
        }, releaseBufferMs);
    };

    const cancel = (): void => {
        cancelRelease();
        generation += 1;
        const doneSession = session;
        session = null;
        const doneCapture = capture;
        capture = null;
        try { doneSession?.cancel(); } catch { /* 已释放 */ }
        deps.releasePrewarm(doneCapture);
        if (phase !== "idle") setPhase("idle");
    };

    const restart = (): boolean => {
        const fromError = restartingFromError;
        if (phase !== "listening" && !fromError) return false;
        restartingFromError = null;
        cancelRelease();
        generation += 1;
        const old = session ?? fromError;
        session = null;
        try { old?.dispose(); } catch { /* 已释放 */ }
        const doneCapture = capture;
        capture = null;
        if (doneCapture) deps.releasePrewarm(doneCapture);
        capture = deps.prewarm();
        if (phase !== "listening") setPhase("listening", { captureActive: capture?.active ?? false });
        startAttempt();
        return true;
    };

    return {
        get phase() {
            return phase;
        },
        press,
        begin,
        release,
        tap,
        cancel,
        restart,
        dispose() {
            cancelRelease();
            generation += 1;
            const done = session;
            session = null;
            const doneCapture = capture;
            capture = null;
            try { done?.dispose(); } catch { /* 已释放 */ }
            deps.releasePrewarm(doneCapture);
            phase = "idle";
        },
    };
}
