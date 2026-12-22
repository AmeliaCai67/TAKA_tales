// PCM 流式朗读调度器（AudioContext）：把服务端逐帧送来的音频按 cue 顺序排期播放。
// 与 speech.ts 的 <audio> 播放链互不依赖——焦点、暂停语义、倍速界面、失败回退都在 speech.ts。
//
// 传输契约（apps/api/app/tts.py GET /api/tts?stream=pcm）：
//   X-TTS-Transport: pcm  → 正文为裸 s16le / 24000Hz / 单声道字节流（无容器头）
//   X-TTS-Transport: blob → 正文是完整 mp3（缓存命中 / 供应商不支持 PCM / 纯静态部署）
// 一个 cue 一条 GET；多 cue 的 GET 并发发起（网络与供应商渲染并行），排期严格按 cue 顺序：
// 前一条 cue 的字节全部排期完成，才排下一条——顺序与听见的顺序永远一致。
//
// 为什么不是「全部下载完再播」：PCM 的价值就是首帧即播。首条 cue 的音节一到就进队列，
// 后续 cue 在内存里等前一条排期完毕（每句 1-6 秒音频，几十 KB，量级安全）。

const SAMPLE_RATE = 24000;   // 服务端 X-TTS-Sample-Rate；AudioBuffer 自带采样率，与设备采样率无关
const SAMPLE_BYTES = 2;      // s16le：奇数字节必须跨分片拼回（网络分片不保证对齐采样）
const START_LEAD_S = 0.04;   // 首帧提前量：抵消主线程抖动，不改变顺序
const TICK_MS = 33;          // 用 interval 而不是 rAF：后台标签页 rAF 停摆会让链永远不结算

export interface PcmMediaTime {
    /** 归一化进度比值（0-1）。PCM 分片流式到达，cue 总时长播放期间才确定；
     *  上层（高亮/进度条）只用 currentTime/duration 的比值，这里直接发单调递增的比值。 */
    currentTime: number;
    duration: number;
}

export type PcmCuePhase = 'waiting' | 'playing' | 'ended';
export type PcmChunkResult = 'ended' | 'failed' | 'cancelled';

export interface PcmChunkOutcome {
    result: PcmChunkResult;
    /** 是否真的播出过声音（决定上层回退时能否安全重播整段）。 */
    played: boolean;
    /** 失败发生在第几条 cue（0 起；未失败/取消为 null）。 */
    failedIndex: number | null;
}

export interface PcmChunkOptions {
    /** 每条 cue 一个 GET URL（已含 stream=pcm 等参数）。 */
    urls: readonly string[];
    rate?: () => number;
    volume?: () => number;
    onCue?: (index: number, phase: PcmCuePhase) => void;
    onProgress?: (index: number, time: PcmMediaTime) => void;
    /** 第一帧真的开始出声（AudioContext 时钟越过首个排期点）。 */
    onFirstPlaying?: () => void;
}

export interface PcmChunkController {
    start(): Promise<PcmChunkOutcome>;
    /** 冻结播放位置（AudioContext suspend）。返回是否真的挂起了。 */
    pause(): boolean;
    /** 从冻结位置继续。返回是否真的恢复了。 */
    resume(): boolean;
    cancel(): void;
    setPlaybackRate(rate: number): void;
    setVolume(volume: number): void;
    readonly playing: boolean;
}

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

function contextCtor(): AudioContextCtor | null {
    const scope = globalThis as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
    return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

export function pcmAudioSupported(): boolean {
    return contextCtor() !== null;
}

let sharedContext: AudioContext | null = null;
let sharedGain: GainNode | null = null;

function audioContext(): AudioContext | null {
    if (sharedContext && sharedContext.state !== 'closed') return sharedContext;
    const Ctor = contextCtor();
    if (!Ctor) return null;
    try {
        sharedContext = new Ctor({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    } catch {
        try {
            sharedContext = new Ctor();
        } catch {
            sharedContext = null;
            return null;
        }
    }
    sharedGain = sharedContext.createGain();
    sharedGain.gain.value = 1;
    sharedGain.connect(sharedContext.destination);
    return sharedContext;
}

/** 用户手势（唤醒/首点）里调用一次：建上下文并 resume，绕开自动播放策略。 */
export function unlockPcmAudio(): void {
    const context = audioContext();
    if (!context) return;
    if (context.state !== 'running') void context.resume().catch(() => { });
}

/** 共享上下文当前是否已解锁（测试/诊断用）。 */
export function pcmContextState(): string | null {
    return sharedContext?.state ?? null;
}

interface Piece {
    cue: number;
    buffer: AudioBuffer;
    source: AudioBufferSourceNode;
    start: number;
    end: number;
    rate: number;
}

interface CueStream {
    index: number;
    /** 已解码、尚未排期的音频（跨分片拼装后的整块）。 */
    pending: AudioBuffer[];
    /** 已解码总媒体秒数（含已排期）。 */
    decoded: number;
    /** 流结束（成功或失败）。 */
    final: boolean;
    /** 本条 cue 的字节已全部排期完毕。 */
    scheduled: boolean;
    error: Error | null;
    wake: (() => void) | null;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
    const joined = new Uint8Array(a.length + b.length);
    joined.set(a);
    joined.set(b, a.length);
    return joined;
}

function pcmBuffer(context: AudioContext, bytes: Uint8Array): AudioBuffer {
    const count = Math.floor(bytes.length / SAMPLE_BYTES);
    const buffer = context.createBuffer(1, count, SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * SAMPLE_BYTES);
    for (let i = 0; i < count; i++) channel[i] = view.getInt16(i * SAMPLE_BYTES, true) / 32768;
    return buffer;
}

function stopSource(source: AudioBufferSourceNode): void {
    try { source.stop(); } catch { /* 已停止 / 尚未排期 */ }
    try { source.disconnect(); } catch { /* 已断开 */ }
}

/** 无 AudioContext（老内核/受限环境）：立即失败，交给上层走完整 Blob 回退。 */
function unsupportedOutcome(): PcmChunkOutcome {
    return { result: 'failed', played: false, failedIndex: 0 };
}

export function playPcmChunk(options: PcmChunkOptions): PcmChunkController {
    const context = audioContext();
    const gain = sharedGain;

    if (!context || !gain) {
        return {
            start: async () => unsupportedOutcome(),
            pause: () => false,
            resume: () => false,
            cancel() { },
            setPlaybackRate() { },
            setVolume() { },
            get playing() { return false; },
        };
    }

    const rate = options.rate ?? (() => 1);
    const abort = new AbortController();
    const cues: CueStream[] = options.urls.map((_, index) => ({
        index, pending: [], decoded: 0, final: false, scheduled: false, error: null, wake: null,
    }));
    const pieces: Piece[] = [];
    const cueStart: number[] = options.urls.map(() => 0);
    const cueEnd: number[] = options.urls.map(() => 0);
    const cuePlaying = options.urls.map(() => false);
    const cueEnded = options.urls.map(() => false);
    /** 该 cue 已排上至少一块音频（= 可以起播，不必等整条流结束）。 */
    const cueHasAudio = options.urls.map(() => false);
    /** 单调进度（同一 cue 内不回退：流式到达期间已读高亮不能闪回）。 */
    const cueProgress: number[] = options.urls.map(() => 0);

    let nextTime = 0;
    let started = false;
    let scheduledAll = false;
    let settled = false;
    /** 某条 cue 的流失败：停掉后续排期，先让已排上的音频放完再结算（不中途掐断上一句）。 */
    let halted = false;
    let paused = false;
    let played = false;
    let failedIndex: number | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let resolveStart: ((outcome: PcmChunkOutcome) => void) | null = null;
    const outcome = new Promise<PcmChunkOutcome>(resolve => { resolveStart = resolve; });

    const notify = (cue: CueStream): void => {
        const wake = cue.wake;
        cue.wake = null;
        wake?.();
    };

    const waitForData = (cue: CueStream): Promise<void> => new Promise(resolve => {
        cue.wake = resolve;
    });

    const settle = (result: PcmChunkResult): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) { clearInterval(timer); timer = null; }
        abort.abort();
        for (const piece of pieces) stopSource(piece.source);
        pieces.length = 0;
        for (const cue of cues) notify(cue);
        if (paused) { paused = false; void context.resume().catch(() => { }); }
        resolveStart?.({ result, played, failedIndex });
        resolveStart = null;
    };

    const recomputeCueWindows = (): void => {
        for (const cue of cues) {
            const own = pieces.filter(piece => piece.cue === cue.index);
            if (!own.length) { cueStart[cue.index] = nextTime; cueEnd[cue.index] = nextTime; continue; }
            cueStart[cue.index] = own[0].start;
            cueEnd[cue.index] = own[own.length - 1].end;
        }
    };

    /** 排期一块音频：接在上一条之后（不留空拍）；数据晚到时从「现在」重锚，不追补过去的空白。 */
    const enqueue = (cue: number, buffer: AudioBuffer): void => {
        if (settled || buffer.duration <= 0) return;
        const playbackRate = rate() > 0 ? rate() : 1;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = playbackRate;
        source.connect(gain);
        const start = nextTime > context.currentTime + START_LEAD_S
            ? nextTime
            : context.currentTime + START_LEAD_S;
        source.start(start);
        const end = start + buffer.duration / playbackRate;
        pieces.push({ cue, buffer, source, start, end, rate: playbackRate });
        // 窗口随排期即时更新：首块到达就允许 tick 报 playing，不依赖整条流 final。
        if (!cueHasAudio[cue]) { cueHasAudio[cue] = true; cueStart[cue] = start; }
        cueEnd[cue] = end;
        nextTime = end;
    };

    const fetchCue = async (cue: CueStream, url: string): Promise<void> => {
        try {
            const response = await fetch(url, { signal: abort.signal, cache: 'no-store' });
            if (!response.ok) throw new Error(`TTS HTTP ${response.status}`);
            // 缓存命中 / 供应商不支持 PCM 时服务端直接回完整 mp3：解码后走同一队列，顺序不变。
            if (response.headers.get('X-TTS-Transport') !== 'pcm') {
                const bytes = await response.arrayBuffer();
                if (abort.signal.aborted) return;
                const buffer = await context.decodeAudioData(bytes.slice(0));
                cue.pending.push(buffer);
                cue.decoded += buffer.duration;
                return;
            }
            if (!response.body) throw new Error('PCM 响应无正文');
            const reader = response.body.getReader();
            let tail: Uint8Array | null = null;
            for (; ;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (!value?.length) continue;
                const bytes: Uint8Array = tail ? concatBytes(tail, value) : value;
                const usable: number = bytes.length - (bytes.length % SAMPLE_BYTES);
                if (usable > 0) {
                    const buffer = pcmBuffer(context, bytes.subarray(0, usable));
                    cue.pending.push(buffer);
                    cue.decoded += buffer.duration;
                    notify(cue);
                }
                // 奇数字节（分片切断了一个采样）：留到下一片拼回，不能丢——丢 1 字节=后面全部错位。
                tail = usable < bytes.length ? bytes.slice(usable) : null;
            }
        } catch (error) {
            if (!abort.signal.aborted) cue.error = error instanceof Error ? error : new Error(String(error));
        } finally {
            cue.final = true;
            notify(cue);
        }
    };

    const run = async (): Promise<void> => {
        for (const cue of cues) {
            if (settled) return;
            options.onCue?.(cue.index, 'waiting');
            for (; ;) {
                if (settled) return;
                const buffer = cue.pending.shift();
                if (buffer) { enqueue(cue.index, buffer); continue; }
                if (cue.error) {
                    failedIndex = cue.index;
                    halted = true;
                    // 一条都没排上（首条就失败）：立即失败，交给上层完整 Blob 回退
                    if (!pieces.length) settle('failed');
                    return;
                }
                if (cue.final) break;
                await waitForData(cue);
            }
            cue.scheduled = true;
            recomputeCueWindows();
            if (cue.decoded <= 0) cueEnd[cue.index] = nextTime; // 空流：排在队尾即时结算
            nextTime = Math.max(nextTime, cueEnd[cue.index]);
        }
        scheduledAll = true;
    };

    const tick = (): void => {
        if (settled) return;
        const now = context.currentTime;
        for (const cue of cues) {
            const index = cue.index;
            if (cueEnded[index]) continue;
            // 首块还没到、流也没结束：等第一块数据（不能等整条流）
            if (!cueHasAudio[index] && !cue.scheduled) continue;
            if (now < cueStart[index]) continue;
            if (cueHasAudio[index] && now < cueEnd[index]) {
                if (!cuePlaying[index]) {
                    cuePlaying[index] = true;
                    if (!played) {
                        played = true;
                        options.onFirstPlaying?.();
                    }
                    options.onCue?.(index, 'playing');
                }
                // 进度只在流结束后报：总时长未知时按已排期时长算比值会闪回。
                if (cue.final && cueEnd[index] > cueStart[index]) {
                    const fraction = Math.min(1, Math.max(0, (now - cueStart[index]) / (cueEnd[index] - cueStart[index])));
                    if (fraction > cueProgress[index]) {
                        cueProgress[index] = fraction;
                        options.onProgress?.(index, { currentTime: fraction, duration: 1 });
                    }
                }
                continue;
            }
            // 越过 cueEnd 但流还没结束：更长的音频还在路上，不算播完（保持 playing 等待续播）。
            if (!cue.scheduled) continue;
            // 流已排完且越过 cueEnd：本条 cue 播完（空流从未 playing，也在此直接 ended）
            cuePlaying[index] = false;
            cueEnded[index] = true;
            options.onCue?.(index, 'ended');
            if (cueProgress[index] < 1) {
                cueProgress[index] = 1;
                if (cue.final) options.onProgress?.(index, { currentTime: 1, duration: 1 });
            }
        }
        if (scheduledAll && cues.every(cue => cueEnded[cue.index])) settle('ended');
        else if (halted && now >= nextTime) settle('failed');
    };

    const setRate = (value: number): void => {
        if (settled || !(value > 0)) return;
        const now = context.currentTime;
        const future: Piece[] = [];
        let anchor = now + START_LEAD_S;
        for (const piece of pieces) {
            if (piece.end <= now) continue;                       // 已播完
            if (piece.start > now + 0.02) { future.push(piece); continue; } // 未起播：重排
            piece.source.playbackRate.value = value;              // 正在播：立即变速
            anchor = Math.max(anchor, now + (piece.end - now) * piece.rate / value);
            piece.end = anchor;
            piece.rate = value;
        }
        for (const piece of future) {
            stopSource(piece.source);
            const source = context.createBufferSource();
            source.buffer = piece.buffer;
            source.playbackRate.value = value;
            source.connect(gain);
            source.start(anchor);
            piece.source = source;
            piece.rate = value;
            piece.start = anchor;
            piece.end = anchor + piece.buffer.duration / value;
            anchor = piece.end;
        }
        nextTime = anchor;
        recomputeCueWindows();
    };

    gain.gain.value = options.volume?.() ?? 1;

    return {
        start() {
            if (!started) {
                started = true;
                if (!options.urls.length) settle('ended');
                else {
                    // 暂停态（遮罩/后台）起播：保持挂起，等 resume 再走时钟
                    if (context.state === 'suspended' && !paused) void context.resume().catch(() => { });
                    timer = setInterval(tick, TICK_MS);
                    for (const [index, url] of options.urls.entries()) void fetchCue(cues[index], url);
                    void run().catch(() => {
                        if (settled) return;
                        failedIndex = failedIndex ?? 0;
                        settle('failed');
                    });
                }
            }
            return outcome;
        },
        pause() {
            if (settled || paused) return false;
            paused = true;
            void context.suspend().catch(() => { });
            return true;
        },
        resume() {
            if (settled || !paused) return false;
            paused = false;
            void context.resume().catch(() => settle('failed'));
            return true;
        },
        cancel() { settle('cancelled'); },
        setPlaybackRate: setRate,
        setVolume(value: number) { gain.gain.value = value; },
        get playing() { return !settled && !paused && played; },
    };
}
