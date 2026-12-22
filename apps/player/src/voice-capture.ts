// 麦克风捕获叶子模块：getUserMedia + AudioWorklet（降 ScriptProcessor）→ PCM s16le 16kHz 分片。
// DSP（重采样/int16 转换/分块累积）全在本模块主线程完成并导出供 Node 测试；
// AudioWorklet 只做哑管道（转发原始 Float32 帧），避免主线程与 worklet 双份算法漂移。
// 浏览器 API 全部依赖注入（voice-session 同风格），纯逻辑可离线测试。
//
// 预录（prewarm）：长按对讲在手指按下的同一拍开麦，帧先进有界环形缓冲；
// 长按成立后 attach() 把缓冲按序交给识别链路，再转为实时。这样孩子从「按下」就开始说的话
// 不会丢在 380ms 长按判定与 getUserMedia/worklet 启动的空窗里。
//
// AudioContext：必须显式 resume。创建发生在 setTimeout（长按 380ms）里，不是用户手势任务，
// iOS/Safari 与部分 WebView 会一直 suspended → worklet 零帧 → ASR 空录音。
// primeVoiceCaptureAudio() 在 pointerdown 的同步调用栈里创建并 resume，采集复用同一个 context。

export const CAPTURE_SAMPLE_RATE = 16000;
export const CAPTURE_CHUNK_MS = 100;
/** 预录环形缓冲时长：覆盖 380ms 长按判定 + 启动抖动 */
export const CAPTURE_PREROLL_MS = 600;
/** AudioContext.resume 超时保护：防止 iOS/WebView 策略挂起导致采集永久 pending */
export const CAPTURE_RESUME_TIMEOUT_MS = 800;
/** 音量低于该 RMS 视为静音（-34 dBFS 左右；3-4 点按话筒自动发送用） */
export const VOICE_SILENCE_RMS = 0.02;
/** 持续静音达到该时长后自动 finish；孩子停顿换气不会触发，走开/说完会 */
export const VOICE_SILENCE_HOLD_MS = 2000;
// 与 name-asr.ts 同参数：回声消除/降噪/单声道（孩子说话场景）
const MIC_CONSTRAINTS: MediaStreamConstraints = {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: false,
};

export interface MicStreamSource {
    getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
}

export interface VoiceCaptureDeps {
    mediaDevices?: MicStreamSource;
    AudioContextCtor?: typeof AudioContext;
    AudioWorkletNodeCtor?: typeof AudioWorkletNode;
    /** 每片样本数（16k 下 1600 = 100ms）；测试可调小 */
    chunkSamples?: number;
    /** 预录时长（毫秒），默认 CAPTURE_PREROLL_MS */
    prerollMs?: number;
    /** context.resume() 超时上限（毫秒），默认 CAPTURE_RESUME_TIMEOUT_MS */
    resumeTimeoutMs?: number;
    /** 采集诊断（context 状态、预录字节数）；不得包含 PCM */
    onEvent?: (type: string, payload: Record<string, unknown>) => void;
}

export interface VoiceCapture {
    /** 打开麦克风并把帧留在预录环形缓冲里（不回调）；重复调用是 no-op。 */
    prewarm(maxMs?: number): Promise<void>;
    /** 绑定实时回调：先按序交出预录分片，再持续实时分片；返回时麦克风确实在采集。 */
    attach(onChunk: (pcm: ArrayBuffer) => void, onSilence?: () => void): Promise<void>;
    /** = prewarm() + attach()（滑条/点按入口沿用）。 */
    start(onChunk: (pcm: ArrayBuffer) => void, onSilence?: () => void): Promise<void>;
    /** 交出未满一个 chunk 的尾片（停止前调用，避免吞掉最后一个字）。 */
    flush(): ArrayBuffer[];
    /** 停止并释放麦克风/音频上下文；幂等 */
    stop(): void;
    readonly active: boolean;
    readonly contextState: string;
    readonly prerollBytes: number;
    readonly deliveredBytes: number;
}

/** 静音检测：按帧样本时长累计连续低于阈值的时间，达到 holdMs 后只触发一次。
 *  纯逻辑（采样率/阈值/时长可注入），Node 单测可喂人工帧序列。 */
export class SilenceDetector {
    private silentMs = 0;
    private fired = false;

    constructor(
        private readonly sampleRate: number = CAPTURE_SAMPLE_RATE,
        private readonly threshold: number = VOICE_SILENCE_RMS,
        private readonly holdMs: number = VOICE_SILENCE_HOLD_MS,
    ) {}

    /** 返回 true 表示本次刚达到持续静音阈值；同一轮不会重复返回 true。 */
    push(frame: Float32Array): boolean {
        if (this.fired) return false;
        if (!frame.length) return false;
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        const rms = Math.sqrt(sum / frame.length);
        if (rms >= this.threshold) {
            this.silentMs = 0;
            return false;
        }
        this.silentMs += (frame.length / this.sampleRate) * 1000;
        if (this.silentMs < this.holdMs) return false;
        this.fired = true;
        return true;
    }

    reset(): void {
        this.silentMs = 0;
        this.fired = false;
    }
}

/** Float32 [-1,1] → Int16 PCM（饱和 + 四舍五入） */
export function floatToInt16(input: Float32Array): Int16Array {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        out[i] = s < 0 ? -Math.round(-s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
}

/** 跨回调累积器：线性插值重采样 → int16 → 按 chunkSamples 分块吐出。
 *  残余缓冲 + 下一个输出位置（pos 可 >1：idx 超出本帧时按超冲量顺延到下一帧）
 *  保证跨帧对位连续；纯 DSP 可 Node 测试。 */
export class PcmChunker {
    private residual: Float32Array = new Float32Array(0);
    private pos = 0; // 下一输出位置相对 residual[0] 的源样本偏移（可为小数或 >1）
    private pending: Int16Array = new Int16Array(0);
    private readonly ratio: number;

    constructor(fromRate: number, private readonly chunkSamples: number) {
        this.ratio = fromRate / CAPTURE_SAMPLE_RATE;
    }

    /** 喂入一帧 Float32；返回攒齐的完整块（可能 0 个或多个） */
    push(input: Float32Array): ArrayBuffer[] {
        const merged = new Float32Array(this.residual.length + input.length);
        merged.set(this.residual, 0);
        merged.set(input, this.residual.length);
        this.residual = merged;
        let idx = this.pos;
        let outs: number[];
        if (this.ratio === 1) {
            outs = Array.from(merged); // 同采样率直通：无插值，不扣末样本
            idx = merged.length;
        } else {
            outs = [];
            while (idx + 1 < merged.length) {
                const i0 = Math.floor(idx);
                outs.push(merged[i0] + (merged[i0 + 1] - merged[i0]) * (idx - i0));
                idx += this.ratio;
            }
        }
        // 下一输出位置 idx 可能 ≥ merged.length（超冲）：残余起点钳到帧尾，超冲量并入 pos
        const start = Math.min(Math.floor(idx), merged.length);
        this.residual = merged.subarray(start);
        this.pos = idx - start;
        const samples = floatToInt16(Float32Array.from(outs));
        const chunks: ArrayBuffer[] = [];
        let offset = 0;
        while (offset < samples.length) {
            const take = Math.min(this.chunkSamples - this.pending.length, samples.length - offset);
            const next = new Int16Array(this.pending.length + take);
            next.set(this.pending, 0);
            next.set(samples.subarray(offset, offset + take), this.pending.length);
            this.pending = next;
            offset += take;
            if (this.pending.length >= this.chunkSamples) {
                chunks.push(this.pending.buffer as ArrayBuffer);
                this.pending = new Int16Array(0);
            }
        }
        return chunks;
    }

    /** 交出未满块的尾片（停止时别吞掉最后几十毫秒）。 */
    flush(): ArrayBuffer | null {
        if (!this.pending.length) return null;
        const tail = this.pending.buffer as ArrayBuffer;
        this.pending = new Int16Array(0);
        return tail;
    }
}

// AudioWorklet 哑管道源码：把输入帧原样 postMessage 给主线程（DSP 在主线程 PcmChunker）
const WORKLET_SOURCE = `
class TakaCapturePipe extends AudioWorkletProcessor {
    process(inputs) {
        const channel = inputs[0] && inputs[0][0];
        if (channel && channel.length) this.port.postMessage(channel.slice(0));
        return true;
    }
}
registerProcessor('taka-capture-pipe', TakaCapturePipe);
`;

// —— 共享 AudioContext：只在用户手势里 prime，之后所有采集复用 ——
let sharedContext: AudioContext | null = null;
let sharedCtor: typeof AudioContext | null = null;
// 按 AudioContext 实例缓存 audioWorklet.addModule，避免复用 sharedContext 时重复 registerProcessor 抛 NotSupportedError。
const workletModules = new WeakMap<AudioContext, Promise<void>>();

function ensureWorkletModule(context: AudioContext): Promise<void> {
    const cached = workletModules.get(context);
    if (cached) return cached;
    const loading = (async () => {
        const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));
        try {
            await context.audioWorklet.addModule(url);
        } finally {
            URL.revokeObjectURL(url);
        }
    })().catch(err => {
        if (workletModules.get(context) === loading) workletModules.delete(context);
        throw err;
    });
    workletModules.set(context, loading);
    return loading;
}

function resumeWithTimeout(context: AudioContext, timeoutMs: number): Promise<void> | void {
    if (typeof context.resume !== "function") return;
    let p: Promise<void>;
    try {
        p = context.resume();
    } catch {
        return;
    }
    if (!p || typeof p.then !== "function") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    return new Promise<void>(resolve => {
        const done = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            resolve();
        };
        timer = setTimeout(done, timeoutMs);
        p.then(done, done);
    });
}

function browserAudioContextCtor(): typeof AudioContext | null {
    const w = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function createContext(ctor: typeof AudioContext): AudioContext {
    try {
        // 显式 16k：让 PcmChunker 走直通，省一次重采样；不支持时退回默认采样率。
        return new ctor({ sampleRate: CAPTURE_SAMPLE_RATE, latencyHint: "interactive" });
    } catch {
        return new ctor();
    }
}

/**
 * 在 pointerdown 的同步调用栈里创建并 resume AudioContext。
 * 返回当前 state（"running" 才算真正在跑）；不支持 WebAudio 时返回 "none"。
 */
export function primeVoiceCaptureAudio(ctor?: typeof AudioContext | null): string {
    const Ctor = ctor ?? browserAudioContextCtor();
    if (!Ctor) return "none";
    try {
        if (!sharedContext || sharedContext.state === "closed" || sharedCtor !== Ctor) {
            sharedContext = createContext(Ctor);
            sharedCtor = Ctor;
        }
        if (sharedContext.state !== "running") {
            // 同步调用 resume：必须在用户手势任务里，晚到 setTimeout 里就来不及了。
            void sharedContext.resume().catch(() => { /* 仍有可能被策略拒绝，采集侧会有诊断事件 */ });
        }
        return sharedContext.state;
    } catch {
        return "none";
    }
}

export function voiceCaptureContextState(): string {
    return sharedContext?.state ?? "none";
}

/** 测试/离场时释放共享 context（正常使用不需要；保留给 E2E 清理）。 */
export function releaseVoiceCaptureAudio(): void {
    const context = sharedContext;
    sharedContext = null;
    sharedCtor = null;
    if (context && context.state !== "closed") void context.close().catch(() => { /* 已关闭 */ });
}

export function createVoiceCapture(deps: VoiceCaptureDeps): VoiceCapture {
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let ownsContext = false;
    let node: AudioWorkletNode | ScriptProcessorNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let sink: GainNode | null = null;
    let chunker: PcmChunker | null = null;
    let silence: SilenceDetector | null = null;

    let liveChunk: ((pcm: ArrayBuffer) => void) | null = null;
    let onChunkRef: ((pcm: ArrayBuffer) => void) | null = null;
    let onSilenceRef: (() => void) | null = null;

    let buffered: ArrayBuffer[] = [];
    let bufferedBytes = 0;
    let prerollMaxBytes = Math.round((CAPTURE_SAMPLE_RATE * 2 * (deps.prerollMs ?? CAPTURE_PREROLL_MS)) / 1000);
    let deliveredBytes = 0;
    let stopped = false;
    let generation = 0;
    let startPromise: Promise<void> | null = null;

    const emit = (type: string, payload: Record<string, unknown>): void => {
        try { deps.onEvent?.(type, payload); } catch { /* 遥测异常不得破坏采集 */ }
    };

    const contextState = (): string => context?.state ?? voiceCaptureContextState();

    const bufferPcm = (pcm: ArrayBuffer): void => {
        buffered.push(pcm);
        bufferedBytes += pcm.byteLength;
        while (bufferedBytes > prerollMaxBytes && buffered.length > 1) {
            const dropped = buffered.shift();
            bufferedBytes -= dropped?.byteLength ?? 0;
        }
    };

    const deliver = (pcm: ArrayBuffer): void => {
        deliveredBytes += pcm.byteLength;
        const callback = liveChunk;
        if (callback) callback(pcm);
        else bufferPcm(pcm);
    };

    const feed = (frame: Float32Array): void => {
        if (!chunker || stopped) return;
        const callback = liveChunk;
        if (silence) {
            if (silence.push(frame)) {
                const notify = onSilenceRef;
                onSilenceRef = null; // 每轮只自动 finish 一次（手动 finish/取消照样走 session 状态门）
                notify?.();
                if (stopped || liveChunk !== callback) return;
            }
        }
        for (const chunk of chunker.push(frame)) {
            // 回调内可能 stop()（如 ready 前缓冲溢出）：剩余分片一并丢弃
            if (stopped) return;
            deliver(chunk);
        }
    };

    const stop = (): void => {
        stopped = true;
        generation++;
        liveChunk = null;
        onChunkRef = null;
        onSilenceRef = null;
        chunker = null;
        silence = null;
        buffered = [];
        bufferedBytes = 0;
        // 不把 port.onmessage 置空：迟到的 worklet 帧会落进 feed()，由 stopped 守卫丢弃。
        // （部分内核对 port 置空后再赋值不支持；测试替身也依赖可调用的 onmessage。）
        try { node?.disconnect(); } catch { /* 已断开 */ }
        try { source?.disconnect(); } catch { /* 已断开 */ }
        try { sink?.disconnect(); } catch { /* 已断开 */ }
        node = null;
        source = null;
        sink = null;
        stream?.getTracks().forEach((track) => track.stop());
        stream = null;
        // 共享 context 不关闭（下一轮长按直接复用；空闲的 context 不采集）。
        if (ownsContext && context) void context.close().catch(() => { /* 关闭竞态无害 */ });
        context = null;
        ownsContext = false;
    };

    const doStart = async (): Promise<void> => {
        if (stream && context) return;
        if (!deps.mediaDevices?.getUserMedia) {
            throw new DOMException("capture unavailable", "NotSupportedError");
        }
        stopped = false;
        const own = ++generation;
        const acquired = await deps.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
        if (own !== generation || stopped) {
            acquired.getTracks().forEach(track => track.stop());
            return;
        }
        stream = acquired;

        if (deps.AudioContextCtor) {
            context = createContext(deps.AudioContextCtor);
            ownsContext = true;
        } else {
            const Ctor = browserAudioContextCtor();
            // 手势里已经 prime 过共享 context：即使全局构造器暂时取不到（WebView 差异）也复用它。
            if (sharedContext && (!Ctor || sharedCtor === Ctor)) {
                context = sharedContext;
                ownsContext = false;
            } else {
                if (!Ctor) throw new DOMException("audio context unavailable", "NotSupportedError");
                primeVoiceCaptureAudio(Ctor);
                context = sharedContext ?? createContext(Ctor);
                ownsContext = sharedContext === null;
            }
        }
        if (!context) throw new DOMException("audio context unavailable", "NotSupportedError");
        if (context.state !== "running") {
            const resuming = resumeWithTimeout(context, deps.resumeTimeoutMs ?? CAPTURE_RESUME_TIMEOUT_MS);
            if (resuming) await resuming;
        }

        if (own !== generation || stopped) return;
        chunker = new PcmChunker(context.sampleRate, deps.chunkSamples ?? (CAPTURE_SAMPLE_RATE / 1000) * CAPTURE_CHUNK_MS);
        silence = onSilenceRef ? new SilenceDetector(context.sampleRate) : null;
        source = context.createMediaStreamSource(stream);

        let usingWorklet = false;
        if (deps.AudioWorkletNodeCtor && context.audioWorklet) {
            try {
                await ensureWorkletModule(context);
                if (own !== generation || stopped) return;
                const worklet = new deps.AudioWorkletNodeCtor(context, "taka-capture-pipe");
                worklet.port.onmessage = (event) => feed(event.data as Float32Array);
                source.connect(worklet);
                node = worklet;
                usingWorklet = true;
            } catch {
                // CSP/内核差异导致 worklet 不可用：降级 ScriptProcessor，不把整轮判死。
                if (own !== generation || stopped) return;
                emit("voice_capture_worklet_fallback", {});
                connectScriptProcessor();
            }
        } else {
            connectScriptProcessor();
        }

        emit("voice_capture_ready", {
            context_state: context.state,
            sample_rate: context.sampleRate,
            preroll_bytes: bufferedBytes,
            worklet: usingWorklet,
        });
    };

    function connectScriptProcessor(): void {
        if (!context || !source) return;
        // 1024 帧（16k 下 64ms）：比 4096（256ms）更早拿到首片，短句尾音也少截一截。
        const processor = context.createScriptProcessor(1024, 1, 1);
        processor.onaudioprocess = (event) => feed(event.inputBuffer.getChannelData(0));
        sink = context.createGain();
        sink.gain.value = 0;
        processor.connect(sink);
        sink.connect(context.destination);
        source.connect(processor);
        node = processor;
    }

    const ensureStarted = (): Promise<void> => {
        if (stream && context) return Promise.resolve();
        if (startPromise) return startPromise;
        startPromise = doStart().finally(() => { startPromise = null; });
        return startPromise;
    };

    const flushPreroll = (callback: (pcm: ArrayBuffer) => void): void => {
        const queued = buffered;
        buffered = [];
        bufferedBytes = 0;
        for (const pcm of queued) {
            if (onChunkRef !== callback || stopped) return;
            callback(pcm);
        }
    };

    const attach = (onChunk: (pcm: ArrayBuffer) => void, onSilence?: () => void): Promise<void> => {
        onChunkRef = onChunk;
        onSilenceRef = onSilence ?? null;
        return ensureStarted().then(() => {
            if (stopped || onChunkRef !== onChunk) return;
            if (onSilenceRef && !silence && context) silence = new SilenceDetector(context.sampleRate);
            // 先切成实时回调再按序补预录：补发过程中 stop() 会清空剩下分片。
            liveChunk = onChunk;
            flushPreroll(onChunk);
        });
    };

    return {
        prewarm(maxMs) {
            if (maxMs && maxMs > 0) {
                const limit = Math.round((CAPTURE_SAMPLE_RATE * 2 * maxMs) / 1000);
                prerollMaxBytes = Math.max(prerollMaxBytes, limit);
            }
            return ensureStarted();
        },
        attach,
        start(onChunk, onSilence) {
            return attach(onChunk, onSilence);
        },
        flush() {
            const out: ArrayBuffer[] = [];
            // 还没 attach（短按落在 getUserMedia 完成之前）：预录环里就是本轮全部录音。
            if (buffered.length) {
                out.push(...buffered);
                buffered = [];
                bufferedBytes = 0;
            }
            if (chunker && liveChunk) {
                const tail = chunker.flush();
                if (tail && tail.byteLength > 0) {
                    deliveredBytes += tail.byteLength;
                    out.push(tail);
                }
            }
            return out;
        },
        stop,
        get active() {
            return stream !== null && !stopped;
        },
        get contextState() {
            return contextState();
        },
        get prerollBytes() {
            return bufferedBytes;
        },
        get deliveredBytes() {
            return deliveredBytes;
        },
    } as VoiceCapture;
}
