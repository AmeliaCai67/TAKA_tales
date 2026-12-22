// 语音链路诊断：按下 → 长按 → 开录 → 松手 → 上传 → ASR 返回。
//
// 控制台始终打印时序/负载摘要与截断后的 asr_text（仅本地 console，不落盘）；
// 持久化的最近 8 轮只留时序与状态，绝不含 PCM 或转写原文（与 asr.py 同原则）。
// 叶子模块：不 import 任何业务模块，采集/适配器/手势层都能安全引用。

const TRACE_KEY = "taka_voice_trace";
const TRACE_LIMIT = 8;
const CONSOLE_TEXT_LIMIT = 60;

export interface VoiceTraceEntry {
    /** 单调毫秒（performance.now），用于算同一轮内的相对时长 */
    at: number;
    /** 墙钟毫秒，方便和家长反馈的时间点对齐 */
    wall: number;
    stage: string;
    [key: string]: unknown;
}

let traceCache: VoiceTraceEntry[] | null = null;

function storage(): Storage | null {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function readTrace(): VoiceTraceEntry[] {
    if (traceCache) return traceCache;
    try {
        const raw = storage()?.getItem(TRACE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        traceCache = Array.isArray(parsed) ? parsed as VoiceTraceEntry[] : [];
    } catch {
        traceCache = [];
    }
    return traceCache;
}

function remember(entry: VoiceTraceEntry): void {
    const list = readTrace();
    list.push(entry);
    if (list.length > TRACE_LIMIT) list.splice(0, list.length - TRACE_LIMIT);
    try {
        storage()?.setItem(TRACE_KEY, JSON.stringify(list));
    } catch {
        /* 隐私模式/配额满：内存里仍有本轮，不影响功能 */
    }
}

function now(): number {
    try {
        return globalThis.performance?.now() ?? Date.now();
    } catch {
        return Date.now();
    }
}

/**
 * 记录一个诊断节点。
 * @param stage 节点名（voice_press / voice_hold / voice_record_start / voice_release / voice_asr_upload / voice_asr_result）
 * @param payload 时序与负载；不要放 PCM 或孩子原话
 * @param text 仅用于控制台调试输出（会截断），不写入持久化轨迹
 */
export function voiceTrace(stage: string, payload: Record<string, unknown> = {}, text?: string): void {
    const entry: VoiceTraceEntry = { at: Math.round(now()), wall: Date.now(), stage, ...payload };
    try {
        if (text) {
            const trimmed = text.length > CONSOLE_TEXT_LIMIT ? `${text.slice(0, CONSOLE_TEXT_LIMIT)}…` : text;
            console.info(`[voice] ${stage}`, payload, `asr_text="${trimmed}"`);
        } else {
            console.info(`[voice] ${stage}`, payload);
        }
    } catch {
        /* 控制台不可用 */
    }
    remember(entry);
}

/** 读最近几轮轨迹：真机可让家长在控制台执行 __takaVoiceTrace() 截图反馈。 */
export function voiceTraceLog(): VoiceTraceEntry[] {
    return readTrace().slice();
}

export function clearVoiceTrace(): void {
    traceCache = [];
    try {
        storage()?.removeItem(TRACE_KEY);
    } catch {
        /* 隐私模式 */
    }
}

/** 原样的 PCM 流描述，给 audio_blob_size_bytes 配一个 mimeType。 */
export const CAPTURE_PCM_MIME = "audio/pcm;codec=s16le;rate=16000;channels=1";

if (typeof window !== "undefined") {
    const w = window as unknown as {
        __takaVoiceTrace?: () => VoiceTraceEntry[];
        __takaVoiceClear?: () => void;
    };
    w.__takaVoiceTrace = voiceTraceLog;
    w.__takaVoiceClear = clearVoiceTrace;
}
