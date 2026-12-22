// 阿里云流式 ASR 适配器：把 /api/asr/stream 代理协议翻译成 voice-session 的
// VoiceRecognitionAdapter（Web Speech 语义），状态机零改动。
//
// 协议（app/asr.py 顶部注释同源）：
//   startRecognition: WS 与麦克风 capture 并行启动；真实 capture 成功后才 onstart，
//                     不等待服务端 ready。
//   server: {"type":"ready"} → 标记传输可用；ready 前采集的 PCM 在本轮有界 FIFO 中
//                                按序补发，之后实时分片直接上行
//           {"type":"interim","text","stash"} → onresult（全量 text+stash，isFinal=false）
//           {"type":"final","text"} → onresult（isFinal=true）
//           {"type":"done"} → onend
//           {"type":"error",...} / WS 异常 → onerror + onend
//   client: 二进制帧 = PCM 分片；{"type":"commit"}；{"type":"finish"}
//
// 预录接管：长按对讲在 pointerdown 就 prewarm 了麦克风，这里通过 deps.capture 直接
// attach——预录分片先按序上行，再转实时；不再等 380ms 长按判定后才开麦（吞首字）。
//
// 收尾：松手先 flush 未满 100ms 的尾片再停麦，避免「为…什么」的尾字被截掉。
//
// 错误映射到既有 taxonomy（free-input handleVoiceError 消费）：
//   capture NotAllowedError → "not-allowed"（权限流不变）
//   capture 找不到麦克风 → "audio-capture"
//   WS 连不上 / ready 超时 / ready 前缓冲溢出 / ready 前被服务端关闭（满载、上游不可用、
//   当日总额线）/ 上游错误 → "network"（接线层据此粘性回落浏览器 SR）
// 每次 startRecognition 开新 WS+新 capture；start 内的异步失败走 onerror，不抛出。

import type {
    SpeechRecognitionErrorLike,
    SpeechRecognitionEventLike,
    VoiceRecognitionAdapter,
} from "./voice-session";
import { CAPTURE_SAMPLE_RATE, createVoiceCapture, type VoiceCapture, type VoiceCaptureDeps } from "./voice-capture";
import { CAPTURE_PCM_MIME } from "./voice-debug";
import { audioDebugBeginTake, audioDebugMarkPacked, audioDebugMarkRelease, audioDebugNoteAsr, audioDebugObserve } from "./audio-debug";

/** ready 前 PCM 的本地上限：16kHz/s16le/mono 下 256000 字节 = 8 秒。
 *  真机上游握手 3-6 秒很常见；4 秒上限会在「孩子说完 + ready 慢」时直接判 network。 */
const PRE_READY_BUFFER_LIMIT = 256000;

export interface AliyunAsrDeps {
    wsUrl: string;
    captureDeps?: VoiceCaptureDeps;
    /** 按下时已经预热的麦克风；传入后直接 attach，不再重新 getUserMedia。 */
    capture?: VoiceCapture | null;
    WebSocketCtor?: typeof WebSocket;
    /** 等 ready 的预算：从 startRecognition 起算，超时按 network 失败（默认 6000ms）。
     *  采集与缓冲并行进行，ready 慢不该把一段已经说完的话判死。 */
    readyTimeoutMs?: number;
    /** 测试注入时钟 */
    schedule?: (fn: () => void, ms: number) => unknown;
    cancel?: (handle: unknown) => void;
    now?: () => number;
    /** 持续静音约 2 秒后回调（3-4 点按话筒自动发送）；不传则不启用检测 */
    onSilence?: () => void;
    /** 诊断事件（voice_asr_ready / voice_asr_upload / voice_asr_result）；不含 PCM 与转写。 */
    onEvent?: (type: string, payload: Record<string, unknown>) => void;
}

interface SessionHandlers {
    onstart: () => void;
    onresult: (event: SpeechRecognitionEventLike) => void;
    onend: () => void;
    onerror: (event: SpeechRecognitionErrorLike) => void;
}

function interimEvent(text: string, isFinal: boolean): SpeechRecognitionEventLike {
    // voice-session.extractTranscript 约定：results[i][0].transcript 连接为全量文本
    return {
        results: { length: 1, 0: { length: 1, isFinal, 0: { transcript: text } } } as unknown as SpeechRecognitionEventLike["results"],
        resultIndex: 0,
    };
}

/** CloseEvent 的关闭码和原因（测试替身可能不传事件对象） */
function closeDetail(event: CloseEvent | undefined): string {
    if (!event || typeof event.code !== "number") return "";
    return ` (code ${event.code}${event.reason ? ` ${event.reason}` : ""})`;
}

function monotonicNow(): number {
    try {
        return globalThis.performance?.now() ?? Date.now();
    } catch {
        return Date.now();
    }
}

export function createAliyunAsrAdapter(deps: AliyunAsrDeps): VoiceRecognitionAdapter & { dispose(): void } {
    const WebSocketCtor = deps.WebSocketCtor ?? WebSocket;
    const readyTimeoutMs = deps.readyTimeoutMs ?? 6000;
    const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    const cancel = deps.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const now = deps.now ?? monotonicNow;

    let ws: WebSocket | null = null;
    let capture: VoiceCapture | null = null;
    let handlers: SessionHandlers | null = null;
    let readyTimer: unknown = null;
    let ended = false; // 本轮 attempt 是否已触发 onend（onend/onerror 幂等）
    let ready = false; // 本轮 attempt 是否收到过服务端 ready
    let audioBytes = 0;
    let chunkCount = 0;
    let sentBytes = 0;
    let pendingPcm: ArrayBuffer[] = []; // ready 前的有界 FIFO（按采集顺序）
    let pendingBytes = 0;
    let stopRequested = false; // 用户已停止：停采、ready 后补发再发控制帧
    let stopSent = false; // commit/finish 是否已发（重复 stop 不重复）
    let captureStarted = false; // 真实麦克风是否已成功启动
    let attemptSeq = 0;
    let activeAttempt = 0; // 迟到 Promise/WS 回调不得写新 attempt 的状态
    let startedAt = 0;
    let readyAt = 0;
    let stopAt = 0;
    let firstAudioAt = 0;
    let prerollBytes = 0;
    let interimText = "";
    let finalText = "";
    let errorCode: string | null = null;

    const clearReadyTimer = (): void => {
        if (readyTimer != null) { cancel(readyTimer); readyTimer = null; }
    };

    const emitEvent = (type: string, payload: Record<string, unknown>): void => {
        try { deps.onEvent?.(type, payload); } catch { /* 遥测异常不得破坏识别 */ }
    };

    const emitResult = (status: string, error?: string): void => {
        emitEvent("voice_asr_result", {
            asr_status: status,
            asr_text_len: (finalText || interimText).length,
            audio_blob_size_bytes: audioBytes,
            mimeType: CAPTURE_PCM_MIME,
            chunk_count: chunkCount,
            preroll_bytes: prerollBytes,
            ready_ms: readyAt ? Math.round(readyAt - startedAt) : null,
            first_audio_ms: firstAudioAt ? Math.round(firstAudioAt - startedAt) : null,
            stop_ms: stopAt ? Math.round(stopAt - startedAt) : null,
            error: error ?? null,
        });
    };

    const finishAttempt = (): void => {
        if (ended) return;
        ended = true;
        clearReadyTimer();
        const current = handlers;
        handlers = null;
        closeTransport();
        emitResult(errorCode ? `error:${errorCode}` : finalText ? "final" : interimText ? "interim_only" : "empty", errorCode ?? undefined);
        if (current) current.onend();
    };

    const failAttempt = (error: string, message?: string): void => {
        if (ended) return;
        errorCode = error;
        const current = handlers;
        if (current) {
            ended = true;
            clearReadyTimer();
            handlers = null;
            closeTransport();
            emitResult(`error:${error}`, error);
            current.onerror({ error, message });
            current.onend();
            return;
        }
        finishAttempt();
    };

    // 收尾统一入口：丢弃本轮 FIFO、停麦、关 WS；迟到回调由 handlers/ended/attempt 守卫
    function closeTransport(): void {
        pendingPcm = [];
        pendingBytes = 0;
        try { capture?.stop(); } catch { /* 已释放 */ }
        capture = null;
        if (ws) {
            const socket = ws;
            ws = null;
            socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
            try { socket.close(); } catch { /* 已关闭 */ }
        }
    }

    const sendAudio = (pcm: ArrayBuffer, afterStop = false): void => {
        if (ended) return;
        // 先记下到达打包点的分片。松手之后的迟到帧只进「原始」，不进「送出」。
        try { audioDebugObserve(pcm, !stopRequested || afterStop); } catch { /* 调试不得影响发送 */ }
        if (stopRequested && !afterStop) return;
        audioBytes += pcm.byteLength;
        chunkCount += 1;
        if (!firstAudioAt) firstAudioAt = now();
        if (!ready) {
            pendingPcm.push(pcm);
            pendingBytes += pcm.byteLength;
            if (pendingBytes > PRE_READY_BUFFER_LIMIT) {
                failAttempt("network", "pre-ready buffer overflow");
            }
            return;
        }
        sentBytes += pcm.byteLength;
        try { ws?.send(pcm); } catch { /* 发送竞态由 close/error 收尾 */ }
    };

    // 只有 ready 之后才允许发控制帧；未 ready 时由 ready 分支在补发后调用
    const sendControlFrames = (): void => {
        if (!ready || !stopRequested || stopSent || ended) return;
        stopSent = true;
        for (const payload of ["commit", "finish"]) {
            try { ws?.send(JSON.stringify({ type: payload })); } catch { /* 已关闭 */ }
        }
    };

    // ready 到达：先按采集顺序补发 FIFO，再放行实时分片；用户已 stop 则接着发控制帧
    const flushPending = (): void => {
        if (!ready) return;
        const queued = pendingPcm;
        pendingPcm = [];
        pendingBytes = 0;
        for (const pcm of queued) {
            if (ended) return;
            sentBytes += pcm.byteLength;
            try { ws?.send(pcm); } catch { /* 发送竞态由 close/error 收尾 */ }
        }
        sendControlFrames();
    };

    const onPcm = (pcm: ArrayBuffer): void => {
        sendAudio(pcm, false);
    };

    const onMessage = (raw: string): void => {
        let event: { type?: string; text?: string; stash?: string; code?: string };
        try {
            event = JSON.parse(raw);
        } catch {
            return;
        }
        const current = handlers;
        if (!current) return;
        switch (event.type) {
            case "ready": {
                if (ready) return;
                ready = true;
                readyAt = now();
                clearReadyTimer();
                emitEvent("voice_asr_ready", {
                    buffered_bytes: pendingBytes,
                    capture_started: captureStarted,
                    preroll_bytes: prerollBytes,
                });
                flushPending();
                return;
            }
            case "interim": {
                const text = (event.text ?? "") + (event.stash ?? "");
                interimText = text;
                try { audioDebugNoteAsr("interim", event.text ?? "", event.stash ?? ""); } catch { /* 调试不得影响识别 */ }
                current.onresult(interimEvent(text, false));
                return;
            }
            case "final": {
                finalText = event.text ?? "";
                try { audioDebugNoteAsr("final", finalText, ""); } catch { /* 调试不得影响识别 */ }
                current.onresult(interimEvent(finalText, true));
                return;
            }
            case "done": {
                finishAttempt();
                return;
            }
            case "error": {
                // 已开始会话但零音频属于空录音，不应误报为服务不可用并触发浏览器 SR 回落。
                failAttempt(audioBytes === 0 ? "no-speech" : "network", event.code);
                return;
            }
            default:
                return;
        }
    };

    return {
        startRecognition(sessionHandlers) {
            if (ws) return; // 上一轮未收尾（状态机保证不会发生），防御
            const myAttempt = ++attemptSeq;
            activeAttempt = myAttempt;
            ended = false;
            ready = false;
            audioBytes = 0;
            chunkCount = 0;
            sentBytes = 0;
            pendingPcm = [];
            pendingBytes = 0;
            stopRequested = false;
            stopSent = false;
            captureStarted = false;
            prerollBytes = 0;
            interimText = "";
            finalText = "";
            errorCode = null;
            startedAt = now();
            readyAt = 0;
            stopAt = 0;
            firstAudioAt = 0;
            handlers = sessionHandlers;
            try {
                ws = new WebSocketCtor(deps.wsUrl);
            } catch (err) {
                ws = null;
                handlers = null;
                sessionHandlers.onerror({ error: "start-throw", message: String(err) });
                sessionHandlers.onend();
                return;
            }
            ws.binaryType = "arraybuffer";
            try { audioDebugBeginTake({ sampleRate: CAPTURE_SAMPLE_RATE, channels: 1 }); } catch { /* 调试不得影响识别 */ }
            ws.onmessage = (event) => {
                if (myAttempt !== activeAttempt) return;
                if (typeof event.data === "string") onMessage(event.data);
            };
            ws.onerror = () => {
                if (myAttempt !== activeAttempt) return;
                failAttempt("network", "socket error");
            };
            ws.onclose = (event) => {
                if (myAttempt !== activeAttempt) return;
                // ready 之前被关闭（满载 1013 / 上游不可用 1011 / 当日总额线）：服务端主动关闭时浏览器
                // 只触发 onclose、不触发 onerror，必须在这里报 network，接线层才会回落浏览器 SR。
                if (!ready) { failAttempt("network", "closed before ready" + closeDetail(event)); return; }
                // done/error 已收尾则幂等跳过；异常断连在此收尾
                finishAttempt();
            };
            // 预算从本次启动起算：连接阶段同样受约束，不能只从 onopen 计时
            readyTimer = schedule(() => {
                readyTimer = null;
                if (myAttempt !== activeAttempt || ended) return;
                failAttempt("network", "ready timeout");
            }, readyTimeoutMs);

            // 与 WS 握手并行开麦；按下已预热的 capture 直接接管，否则现开。
            const captureInstance = deps.capture ?? createVoiceCapture(deps.captureDeps ?? {});
            capture = captureInstance;
            prerollBytes = captureInstance.prerollBytes;
            void captureInstance.attach(onPcm, deps.onSilence).then(() => {
                if (myAttempt !== activeAttempt || ended) return;
                captureStarted = true;
                if (stopRequested) return;
                const current = handlers;
                if (current) {
                    try { current.onstart(); } catch { /* 消费者异常不得破坏适配器 */ }
                }
            }, (err) => {
                if (myAttempt !== activeAttempt || ended) return;
                const name = err instanceof DOMException ? err.name : "";
                failAttempt(name === "NotAllowedError" ? "not-allowed"
                    : name === "NotFoundError" || name === "NotReadableError" ? "audio-capture"
                    : "network", String(err));
            });
        },
        stopRecognition() {
            if (stopRequested) return;
            try { audioDebugMarkRelease(); } catch { /* 调试不得影响收尾 */ }
            // 松手：先把未满 100ms 的尾片（以及尚未 attach 的预录环）交出去，再停采；
            // ready 后补发 PCM 再发 commit/finish（commit 触发断句，finish 结束会话）。
            // capture.flush() 同时覆盖「短按落在 getUserMedia 完成之前」：预录环不会被 stop() 清空。
            stopRequested = true;
            stopAt = now();
            for (const tail of capture?.flush() ?? []) sendAudio(tail, true);
            try { capture?.stop(); } catch { /* 已释放 */ }
            emitEvent("voice_asr_upload", {
                audio_blob_size_bytes: audioBytes,
                mimeType: CAPTURE_PCM_MIME,
                chunk_count: chunkCount,
                duration_ms: Math.round(stopAt - startedAt),
                ready,
                buffered_bytes: pendingBytes,
                sent_bytes: sentBytes,
                preroll_bytes: prerollBytes,
            });
            sendControlFrames();
            try { audioDebugMarkPacked(); } catch { /* 调试不得影响收尾 */ }
        },
        abortRecognition() {
            stopRequested = true;
            finishAttempt();
        },
        dispose() {
            stopRequested = true;
            finishAttempt();
        },
    };
}
