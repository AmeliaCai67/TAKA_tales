// 单次语音输入状态机（P0 Task 1）
// 叶子模块：零 DOM import，所有时钟、识别器、UI/事件回调全部依赖注入。
// 状态：idle | starting | recording | finalizing | disposed
//
// slide 模式：
//   - start() 创建唯一 attempt 并进入 starting
//   - 真实 SR onstart 进入 recording
//   - finish("tap-anywhere") 停止识别，等待 onend 或兜底超时（默认 1000ms），先到期者落地
//   - cancel() 中止当前 attempt、清 timer、回 idle、可重试、绝不 finalize
//   - dispose() 只 abort、清 timer、不提交

export const VOICE_NO_TRANSCRIPT_PROMPT_MS = 2000;
export const VOICE_MAX_RECORDING_MS = 20000;
export const VOICE_FINALIZE_FALLBACK_MS = 1000;

export type VoiceState =
    | "idle"
    | "starting"
    | "recording"
    | "finalizing"
    | "disposed";

export type VoiceMode = "slide";

export type FinishReason =
    | "tap-anywhere"
    | "slide-out"
    | "pointer-cancel"
    | "capture-lost"
    | "blur"
    | "hidden"
    | "overlay"
    | "timeout"
    | "silence"
    | "recognition-end"
    | "recognition-error";

export interface SpeechRecognitionResultLike {
    readonly transcript: string;
}

export interface SpeechRecognitionResultListLike extends ArrayLike<{
    readonly length: number;
    readonly isFinal: boolean;
    readonly 0: SpeechRecognitionResultLike;
}> {}

export interface SpeechRecognitionEventLike {
    readonly results: SpeechRecognitionResultListLike;
    readonly resultIndex: number;
}

export interface SpeechRecognitionErrorLike {
    readonly error: string;
    readonly message?: string;
}

export interface VoiceRecognitionAdapter {
    startRecognition(handlers: {
        onstart: () => void;
        onresult: (event: SpeechRecognitionEventLike) => void;
        onend: () => void;
        onerror: (event: SpeechRecognitionErrorLike) => void;
    }): void;
    stopRecognition(): void;
    abortRecognition(): void;
}

export interface VoiceSessionCallbacks {
    onState?(state: VoiceState): void;
    onTranscript?(text: string): void;
    onNoTranscript?(): void;
    onFinalize?(
        text: string,
        meta: { reason: FinishReason; mode: VoiceMode; attempt: number; durationMs: number }
    ): void;
    onError?(
        error: string,
        meta: { reason: string; mode: VoiceMode | null; hadTranscript: boolean; attempt: number }
    ): void;
    onEvent?(type: string, payload: Record<string, unknown>): void;
}

export interface VoiceSessionDeps extends VoiceRecognitionAdapter, VoiceSessionCallbacks {
    finalizeTimeoutMs?: number;
    now(): number;
    schedule(fn: () => void, ms: number): unknown;
    cancel(handle: unknown): void;
}

export interface VoiceSession {
    readonly state: VoiceState;
    readonly mode: VoiceMode | null;
    readonly attempt: number;
    start(): void;
    finish(reason: FinishReason): void;
    cancel(): void;
    dispose(): void;
}

interface ActiveAttempt {
    id: number;
    mode: VoiceMode;
    startedAt: number;
    /** 用户停止录音的时刻；收尾等待（ASR finalizing）不计入 durationMs */
    endedAt: number | null;
    transcript: string;
    noTranscriptPrompted: boolean;
    finalized: boolean;
}

function extractTranscript(results: SpeechRecognitionResultListLike): string {
    const out: string[] = [];
    for (let i = 0; i < results.length; i++) {
        const item = results[i];
        if (item && item.length > 0) out.push(item[0].transcript);
    }
    return out.join("");
}

function durationBucket(ms: number): string {
    if (ms < 2000) return "<2s";
    if (ms < 5000) return "2-5s";
    if (ms < 10000) return "5-10s";
    if (ms < 15000) return "10-15s";
    if (ms < 20000) return "15-20s";
    return "20s+";
}

export function createVoiceSession(deps: VoiceSessionDeps): VoiceSession {
    const d: Required<VoiceSessionDeps> = {
        onState: () => {},
        onTranscript: () => {},
        onNoTranscript: () => {},
        onFinalize: () => {},
        onError: () => {},
        onEvent: () => {},
        ...deps,
        // 显式 undefined（浏览器 SR 不走 aliyun 分支时传入）不得覆盖兜底：
        // setTimeout(fn, undefined) 会退化成 0ms，收尾窗口消失、ASR 末句也会被截断
        finalizeTimeoutMs: deps.finalizeTimeoutMs ?? VOICE_FINALIZE_FALLBACK_MS,
    };

    let state: VoiceState = "idle";
    let activeAttempt: ActiveAttempt | null = null;
    let nextAttemptId = 1;

    let noTranscriptTimer: unknown | null = null;
    let maxRecordTimer: unknown | null = null;
    let finalizeTimer: unknown | null = null;

    let finalizingReason: FinishReason | null = null;
    let finalizingAttemptId = 0;
    let abortingForFinalizeTimeout = false;

    const setState = (next: VoiceState): void => {
        if (state === next) return;
        state = next;
        try {
            d.onState(state);
        } catch {
            /* 回调异常不得破坏状态机 */
        }
    };

    const cancelTimer = (handle: unknown | null): void => {
        if (handle != null) {
            d.cancel(handle);
        }
    };

    const clearAttemptTimers = (): void => {
        cancelTimer(noTranscriptTimer);
        noTranscriptTimer = null;
        cancelTimer(maxRecordTimer);
        maxRecordTimer = null;
    };

    const clearAllTimers = (): void => {
        clearAttemptTimers();
        cancelTimer(finalizeTimer);
        finalizeTimer = null;
    };

    const emit = (type: string, payload: Record<string, unknown>): void => {
        try {
            d.onEvent(type, payload);
        } catch {
            /* 事件回调异常不得破坏状态机 */
        }
    };

    const beginAttempt = (): void => {
        const id = nextAttemptId++;
        activeAttempt = {
            id,
            mode: "slide",
            startedAt: 0, // 真实 onstart 时更新
            endedAt: null, // finish() 时记录
            transcript: "",
            noTranscriptPrompted: false,
            finalized: false,
        };
        setState("starting");

        try {
            d.startRecognition({
                onstart: () => handleStart(id),
                onresult: (ev) => handleResult(id, ev),
                onend: () => handleEnd(id),
                onerror: (ev) => handleError(id, ev),
            });
        } catch (err) {
            // start() 抛错：立即失败，不进入 finalizing，不提交
            activeAttempt = null;
            setState("idle");
            const message = err instanceof Error ? err.message : String(err);
            d.onError(message, {
                reason: "start-throw",
                mode: "slide",
                hadTranscript: false,
                attempt: id,
            });
            emit("voice_record_error", {
                reason: "start-throw",
                mode: "slide",
                had_transcript: false,
                attempt: id,
            });
        }
    };

    const handleStart = (id: number): void => {
        if (abortingForFinalizeTimeout || state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
        if (state !== "starting") return;
        activeAttempt.startedAt = d.now();
        setState("recording");
        emit("voice_record_start", { mode: activeAttempt.mode, attempt: id });
        noTranscriptTimer = d.schedule(() => {
            noTranscriptTimer = null;
            if (state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
            if (activeAttempt.transcript.trim() === "" && !activeAttempt.noTranscriptPrompted) {
                activeAttempt.noTranscriptPrompted = true;
                d.onNoTranscript();
            }
        }, VOICE_NO_TRANSCRIPT_PROMPT_MS);
        maxRecordTimer = d.schedule(() => {
            maxRecordTimer = null;
            if (state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
            if (state === "recording") finish("timeout");
        }, VOICE_MAX_RECORDING_MS);
    };

    const handleResult = (id: number, ev: SpeechRecognitionEventLike): void => {
        if (abortingForFinalizeTimeout || state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
        const text = extractTranscript(ev.results);
        if (text === activeAttempt.transcript) return;
        activeAttempt.transcript = text;
        d.onTranscript(text);
    };

    const handleEnd = (id: number): void => {
        if (abortingForFinalizeTimeout || state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
        if (state === "recording") {
            // 识别器自发结束（stop 之外）按 recognition-end 收尾
            finish("recognition-end");
        }
        if (state === "starting") {
            // 识别器在真正启动前自发结束（未触发 onerror）：不得静默回 idle，
            // 必须通知上层中止，确保 PTT 释放静音并退出 listening/thinking、voiceControl 复位。
            const attempt = activeAttempt;
            if (attempt.transcript.trim() !== "") {
                finish("recognition-end");
            } else {
                attempt.finalized = true;
                activeAttempt = null;
                clearAttemptTimers();
                setState("idle");
                d.onError("aborted", {
                    reason: "aborted",
                    mode: attempt.mode,
                    hadTranscript: false,
                    attempt: id,
                });
                emit("voice_record_error", {
                    reason: "aborted",
                    mode: attempt.mode,
                    had_transcript: false,
                    attempt: id,
                });
                return;
            }
        }
        if (state === "finalizing" && finalizingAttemptId === id) {
            // 若已由 finish() 进入收尾，保留外部传入的 reason
            finalize(id, finalizingReason ?? "recognition-end");
        }
    };

    const handleError = (id: number, ev: SpeechRecognitionErrorLike): void => {
        if (abortingForFinalizeTimeout || state === "disposed" || !activeAttempt || activeAttempt.id !== id) return;
        const hadTranscript = activeAttempt.transcript.trim() !== "";
        if (hadTranscript) {
            // 有转写：按 finalize 路径保留并提交一次
            if (state === "recording" || state === "starting") finish("recognition-error");
            if (state === "finalizing" && finalizingAttemptId === id) {
                finalize(id, "recognition-error");
            }
            return;
        }
        // 无转写：本次 attempt 结束，由调用方决定具体 UI（权限/服务/没听清等）
        activeAttempt.finalized = true;
        activeAttempt = null;
        clearAttemptTimers();
        cancelTimer(finalizeTimer);
        finalizeTimer = null;
        const wasFinalizing = state === "finalizing";
        setState("idle");
        d.onError(ev.error, {
            reason: ev.error,
            mode: "slide",
            hadTranscript: false,
            attempt: id,
        });
        emit("voice_record_error", {
            reason: ev.error,
            mode: "slide",
            had_transcript: false,
            attempt: id,
        });
        // 若在 finalizing 时收到无转写错误，确保不再尝试 finalize
        if (wasFinalizing) {
            finalizingReason = null;
            finalizingAttemptId = 0;
        }
    };

    const finalize = (id: number, sourceReason: FinishReason): void => {
        if (state === "disposed") return;
        if (!activeAttempt || activeAttempt.id !== id || activeAttempt.finalized) return;
        if (finalizingAttemptId !== id) return;

        activeAttempt.finalized = true;
        const attempt = activeAttempt;
        const text = attempt.transcript.trim();
        const reason = sourceReason;
        // 录音结束时刻在 finish() 已冻结；这里只用它算时长，不含 onend/兜底等待
        const endedAt = attempt.endedAt ?? d.now();
        const durationMs = attempt.startedAt ? Math.max(0, endedAt - attempt.startedAt) : 0;

        cancelTimer(finalizeTimer);
        finalizeTimer = null;
        activeAttempt = null;
        finalizingReason = null;
        finalizingAttemptId = 0;
        setState("idle");

        emit("voice_record_finish", {
            reason,
            mode: attempt.mode,
            has_transcript: text !== "",
            duration_ms_bucket: durationBucket(durationMs),
            attempt: id,
        });
        d.onFinalize(text, { reason, mode: attempt.mode, attempt: id, durationMs });
    };

    const start = (): void => {
        if (state === "disposed") return;
        if (state !== "idle") return;
        beginAttempt();
    };

    const finish = (reason: FinishReason): void => {
        if (state === "disposed") return;
        if (state === "idle") return;
        if (state === "finalizing") {
            // 已在收尾：继续原 attempt，不重复 finish
            return;
        }
        if (!activeAttempt) {
            setState("idle");
            return;
        }

        setState("finalizing");
        finalizingReason = reason;
        finalizingAttemptId = activeAttempt.id;
        if (activeAttempt.endedAt == null) activeAttempt.endedAt = d.now();

        clearAttemptTimers();

        // 先排兜底：若 onend 同帧到达，finalize 会取消它；若 onend 迟到/不来，兜底才落地
        finalizeTimer = d.schedule(() => {
            finalizeTimer = null;
            if (state === "disposed" || !activeAttempt) return;
            if (activeAttempt.id === finalizingAttemptId && state === "finalizing") {
                const targetId = finalizingAttemptId;
                const targetReason = finalizingReason ?? reason;
                // 先中止底层识别器（关闭残留 WS/麦克风），防止复用适配器因 ws !== null 永久卡死；
                // 期间忽略同步 onend/onerror，确保由本次兜底统一 finalize 一次。
                abortingForFinalizeTimeout = true;
                try {
                    d.abortRecognition();
                } catch {
                    /* abort 已结束识别器可能抛错 */
                } finally {
                    abortingForFinalizeTimeout = false;
                }
                finalize(targetId, targetReason);
            }
        }, d.finalizeTimeoutMs);

        try {
            d.stopRecognition();
        } catch {
            /* 已停止或已结束的识别器 stop() 可能抛错，忽略 */
        }
    };

    const cancel = (): void => {
        if (state === "disposed") return;
        if (state === "idle") return;
        if (!activeAttempt) {
            setState("idle");
            return;
        }

        const attempt = activeAttempt;
        const hadTranscript = attempt.transcript.trim() !== "";

        clearAllTimers();
        activeAttempt = null;
        finalizingReason = null;
        finalizingAttemptId = 0;
        setState("idle");

        try {
            d.abortRecognition();
        } catch {
            /* abort 已结束识别器可能抛错 */
        }

        emit("voice_record_cancel", {
            reason: "user",
            mode: attempt.mode,
            had_transcript: hadTranscript,
            attempt: attempt.id,
        });
    };

    const dispose = (): void => {
        if (state === "disposed") return;
        const shouldAbort = state === "starting" || state === "recording" || state === "finalizing";
        clearAllTimers();
        activeAttempt = null;
        finalizingReason = null;
        finalizingAttemptId = 0;
        setState("disposed");
        if (shouldAbort) {
            try {
                d.abortRecognition();
            } catch {
                /* abort 已结束识别器可能抛错 */
            }
        }
    };

    return {
        get state() {
            return state;
        },
        get mode() {
            return activeAttempt?.mode ?? null;
        },
        get attempt() {
            return activeAttempt?.id ?? 0;
        },
        start,
        finish,
        cancel,
        dispose,
    };
}
