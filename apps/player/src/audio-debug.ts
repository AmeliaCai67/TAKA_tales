// 真机录音调试。只留最近一轮，全部在内存里：不写 localStorage，不进 voice-debug 的轨迹。
// 默认没有界面。?debug_audio=1，或设置按钮 2.5 秒内连点 5 次，才挂上浮层。
import "./audio-debug.css";

const DEBUG_CLICKS = 5;
const DEBUG_CLICK_WINDOW_MS = 2500;
const MAX_ASR_LINES = 40;

export interface AudioDebugLine {
    phase: "interim" | "final";
    text: string;
    stash: string;
    at: number;
}

export interface AudioDebugSnapshot {
    sampleRate: number;
    channels: number;
    rawBytes: number;
    sentBytes: number;
    releaseAt: number;
    packedAt: number;
    asrAt: number;
    asrFinalAt: number;
    paintAt: number;
    painted: string;
    lines: AudioDebugLine[];
}

export interface AudioDebugTiming {
    releaseToPacked: number | null;
    packedToAsr: number | null;
    asrToPaint: number | null;
    releaseToAsr: number | null;
    releaseToFinal: number | null;
    releaseToPaint: number | null;
}

interface Take {
    sampleRate: number;
    channels: number;
    raw: ArrayBuffer[];
    sent: ArrayBuffer[];
    rawBytes: number;
    sentBytes: number;
    releaseAt: number;
    packedAt: number;
    asrAt: number;
    asrFinalAt: number;
    paintAt: number;
    painted: string;
    lines: AudioDebugLine[];
}

let clock = (): number => Date.now();
let take: Take | null = null;
let generation = 0;
let root: HTMLElement | null = null;
let collapsed = false;
let installed = false;
let shownKey = "";
let lastPlayerBuild = 0;
let raf = 0;
let urls: string[] = [];

export function audioDebugSetClock(fn: () => number): void {
    clock = fn;
}

export function pcmDurationSec(byteLength: number, sampleRate: number, channels: number): number {
    const bytesPerSec = sampleRate * channels * 2;
    if (bytesPerSec <= 0) return 0;
    return byteLength / bytesPerSec;
}

export function concatPcm(parts: readonly ArrayBuffer[]): Uint8Array {
    let total = 0;
    for (const part of parts) total += part.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(new Uint8Array(part), offset);
        offset += part.byteLength;
    }
    return out;
}

/** 16-bit little-endian PCM → WAV。手机上的 <audio> 播不了裸 PCM。 */
export function pcm16leToWav(pcm: Uint8Array, sampleRate: number, channels: number): Uint8Array {
    const dataBytes = pcm.byteLength;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const write = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    const block = channels * 2;
    view.setUint32(28, sampleRate * block, true);
    view.setUint16(32, block, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, dataBytes, true);
    new Uint8Array(buf, 44).set(pcm);
    return new Uint8Array(buf);
}

export function noteDebugClick(at: number, hits: readonly number[]): { hits: number[]; open: boolean } {
    const next = hits.filter((t) => at - t <= DEBUG_CLICK_WINDOW_MS);
    next.push(at);
    if (next.length >= DEBUG_CLICKS) return { hits: [], open: true };
    return { hits: next, open: false };
}

export function audioDebugRequested(search: string): boolean {
    try {
        return new URLSearchParams(search).get("debug_audio") === "1";
    } catch {
        return false;
    }
}

function delta(from: number, to: number): number | null {
    if (from <= 0 || to <= 0) return null;
    return to - from;
}

export function audioDebugTiming(snapshot: AudioDebugSnapshot): AudioDebugTiming {
    return {
        releaseToPacked: delta(snapshot.releaseAt, snapshot.packedAt),
        packedToAsr: delta(snapshot.packedAt, snapshot.asrAt),
        asrToPaint: delta(snapshot.asrAt, snapshot.paintAt),
        releaseToAsr: delta(snapshot.releaseAt, snapshot.asrAt),
        releaseToFinal: delta(snapshot.releaseAt, snapshot.asrFinalAt),
        releaseToPaint: delta(snapshot.releaseAt, snapshot.paintAt),
    };
}

export function audioDebugSnapshot(): AudioDebugSnapshot | null {
    if (!take) return null;
    return {
        sampleRate: take.sampleRate,
        channels: take.channels,
        rawBytes: take.rawBytes,
        sentBytes: take.sentBytes,
        releaseAt: take.releaseAt,
        packedAt: take.packedAt,
        asrAt: take.asrAt,
        asrFinalAt: take.asrFinalAt,
        paintAt: take.paintAt,
        painted: take.painted,
        lines: take.lines.map((line) => ({ ...line })),
    };
}

export function audioDebugReset(): void {
    take = null;
    generation += 1;
    shownKey = "";
    revokeUrls();
    notify(true);
}

export function audioDebugBeginTake(format: { sampleRate?: number; channels?: number } = {}): void {
    revokeUrls();
    shownKey = "";
    generation += 1;
    take = {
        sampleRate: format.sampleRate ?? 16000,
        channels: format.channels ?? 1,
        raw: [],
        sent: [],
        rawBytes: 0,
        sentBytes: 0,
        releaseAt: 0,
        packedAt: 0,
        asrAt: 0,
        asrFinalAt: 0,
        paintAt: 0,
        painted: "",
        lines: [],
    };
    notify(true);
}

function copyBytes(pcm: ArrayBuffer): ArrayBuffer {
    const src = new Uint8Array(pcm);
    const dst = new Uint8Array(src.byteLength);
    dst.set(src);
    return dst.buffer;
}

function push(into: "raw" | "sent", pcm: ArrayBuffer): void {
    if (pcm.byteLength === 0) return;
    if (!take) audioDebugBeginTake();
    if (!take) return;
    const copy = copyBytes(pcm);
    if (into === "raw") {
        take.raw.push(copy);
        take.rawBytes += copy.byteLength;
    } else {
        take.sent.push(copy);
        take.sentBytes += copy.byteLength;
    }
    notify(false);
}

/** accepted=false：分片到了打包函数，但被丢掉、没有发给 ASR。 */
export function audioDebugObserve(pcm: ArrayBuffer, accepted: boolean): void {
    try {
        push("raw", pcm);
        if (accepted) push("sent", pcm);
    } catch { /* 调试不得影响发送 */ }
}

export function audioDebugMarkRelease(): void {
    try {
        if (!take) audioDebugBeginTake();
        if (!take || take.releaseAt) return;
        take.releaseAt = clock();
        notify(true);
    } catch { /* 调试不得影响收尾 */ }
}

export function audioDebugMarkPacked(): void {
    try {
        if (!take || take.packedAt) return;
        take.packedAt = clock();
        notify(true);
    } catch { /* 调试不得影响收尾 */ }
}

export function audioDebugNoteAsr(phase: "interim" | "final", text: string, stash = ""): void {
    try {
        if (!take) audioDebugBeginTake();
        if (!take) return;
        const at = clock();
        if (!take.asrAt && (phase === "final" || text !== "" || stash !== "")) take.asrAt = at;
        if (phase === "final" && !take.asrFinalAt) take.asrFinalAt = at;
        take.lines.push({ phase, text, stash, at });
        if (take.lines.length > MAX_ASR_LINES) take.lines.splice(0, take.lines.length - MAX_ASR_LINES);
        notify(true);
    } catch { /* 调试不得影响识别回调 */ }
}

export function audioDebugNotePaint(text: string): void {
    try {
        if (!text.trim()) return;
        if (!take) audioDebugBeginTake();
        if (!take) return;
        if (!take.paintAt) take.paintAt = clock();
        take.painted = text;
        notify(true);
    } catch { /* 调试不得影响上屏 */ }
}

function currentDocument(): Document | null {
    try {
        return typeof document === "undefined" ? null : document;
    } catch {
        return null;
    }
}

function revokeUrls(): void {
    for (const url of urls) {
        try { URL.revokeObjectURL(url); } catch { /* 还没有 URL */ }
    }
    urls = [];
}

function formatMs(ms: number | null): string {
    if (ms == null) return "—";
    return `${ms} ms`;
}

function formatSec(sec: number): string {
    return Number.isFinite(sec) ? sec.toFixed(3) : "—";
}

function metricsText(snapshot: AudioDebugSnapshot | null): string {
    if (!snapshot) return "还没有录音。说一句，松手后这里可以回放。";
    const rawSec = pcmDurationSec(snapshot.rawBytes, snapshot.sampleRate, snapshot.channels);
    const sentSec = pcmDurationSec(snapshot.sentBytes, snapshot.sampleRate, snapshot.channels);
    const same = snapshot.rawBytes === snapshot.sentBytes;
    const lines = [
        `采样率 ${snapshot.sampleRate} Hz`,
        `声道 ${snapshot.channels}`,
        `原始 byteLength ${snapshot.rawBytes} · ${formatSec(rawSec)} s`,
        `送出 byteLength ${snapshot.sentBytes} · ${formatSec(sentSec)} s`,
        same
            ? "原始与送出相同（这条链路不裁静音）"
            : `送出比原始少 ${snapshot.rawBytes - snapshot.sentBytes} 字节（松手后丢掉的帧，不是静音裁剪）`,
    ];
    const timing = audioDebugTiming(snapshot);
    lines.push(
        `松手 → 打包完成  ${formatMs(timing.releaseToPacked)}`,
        `打包完成 → ASR 返回转写文本  ${formatMs(timing.packedToAsr)}`,
        `ASR 返回转写文本 → 首字上屏  ${formatMs(timing.asrToPaint)}`,
        `松手 → ASR 最终态  ${formatMs(timing.releaseToFinal)}`,
    );
    if ((timing.releaseToAsr != null && timing.releaseToAsr < 0) || (timing.packedToAsr != null && timing.packedToAsr < 0)) {
        lines.push("识别文本在松手或打包之前就到了");
    }
    if (snapshot.rawBytes === 0 && snapshot.sentBytes === 0 && snapshot.releaseAt > 0) {
        lines.push("这一轮没有 PCM（浏览器识别不交出录音）");
    }
    return lines.join("\n");
}

function asrText(snapshot: AudioDebugSnapshot | null): string {
    if (!snapshot) return "还没有识别文本。";
    const parts: string[] = [];
    if (snapshot.lines.length === 0) {
        parts.push("还没有服务端识别原文。");
    } else {
        const origin = snapshot.releaseAt || snapshot.lines[0].at;
        const shown = snapshot.lines.slice(-12);
        const omitted = snapshot.lines.length - shown.length;
        if (omitted > 0) parts.push(`更早的 ${omitted} 条已省略`);
        for (const line of shown) {
            const rel = line.at - origin;
            const sign = rel >= 0 ? "+" : "";
            const head = line.phase === "final" ? "最终" : "中间";
            parts.push(`${head}  ${sign}${rel} ms\ntext: ${line.text}\nstash: ${line.stash}`);
        }
    }
    if (snapshot.painted) parts.push(`上屏: ${snapshot.painted}`);
    return parts.join("\n\n");
}

function appendPlayer(host: Element, label: string, parts: readonly ArrayBuffer[], filename: string): void {
    if (!take) return;
    const wav = pcm16leToWav(concatPcm(parts), take.sampleRate, take.channels);
    const blob = new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    urls.push(url);
    const wrap = document.createElement("div");
    wrap.className = "ad-clip";
    const title = document.createElement("p");
    title.className = "ad-label";
    title.textContent = label;
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "auto";
    audio.setAttribute("playsinline", "");
    audio.src = url;
    const save = document.createElement("button");
    save.type = "button";
    save.className = "ad-dl";
    save.textContent = "下载";
    save.addEventListener("click", () => { void saveClip(blob, filename, url); });
    wrap.append(title, audio, save);
    host.append(wrap);
}

async function saveClip(blob: Blob, filename: string, url: string): Promise<void> {
    const file = new File([blob], filename, { type: "audio/wav" });
    try {
        if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: filename });
            return;
        }
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
    }
    const d = currentDocument();
    if (!d) return;
    const a = d.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    d.body.appendChild(a);
    a.click();
    a.remove();
}

function updatePlayers(force: boolean): void {
    const host = root?.querySelector(".ad-players");
    if (!host) return;
    if (!take || (take.rawBytes === 0 && take.sentBytes === 0)) {
        if (shownKey !== "empty") {
            revokeUrls();
            shownKey = "empty";
            host.textContent = take?.releaseAt ? "这一轮没有可播放的 PCM。" : "还没有可播放的音频。";
        }
        return;
    }
    const key = `${generation}:${take.rawBytes}:${take.sentBytes}:${take.sampleRate}:${take.channels}`;
    if (key === shownKey) return;
    if (!force && take.packedAt === 0 && clock() - lastPlayerBuild < 400) return;
    shownKey = key;
    lastPlayerBuild = clock();
    revokeUrls();
    host.replaceChildren();
    if (take.rawBytes === take.sentBytes) {
        appendPlayer(host, "送出音频（与原始录音相同）", take.sent, "taka-asr-sent.wav");
        return;
    }
    if (take.rawBytes > 0) appendPlayer(host, "原始录音", take.raw, "taka-asr-raw.wav");
    if (take.sentBytes > 0) appendPlayer(host, "送出音频", take.sent, "taka-asr-sent.wav");
}

function render(forcePlayers: boolean): void {
    if (!root || root.hidden) return;
    const metrics = root.querySelector(".ad-metrics");
    const asr = root.querySelector(".ad-asr");
    const snapshot = audioDebugSnapshot();
    if (metrics) metrics.textContent = metricsText(snapshot);
    if (asr) asr.textContent = asrText(snapshot);
    updatePlayers(forcePlayers);
}

function notify(immediate: boolean): void {
    if (!root || root.hidden) return;
    if (immediate) {
        if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
        raf = 0;
        render(true);
        return;
    }
    if (raf || typeof requestAnimationFrame !== "function") {
        if (!raf) render(false);
        return;
    }
    raf = requestAnimationFrame(() => {
        raf = 0;
        render(false);
    });
}

function syncCollapse(): void {
    if (!root) return;
    root.classList.toggle("is-collapsed", collapsed);
    const toggle = root.querySelector(".ad-toggle");
    if (!toggle) return;
    toggle.textContent = collapsed ? "录音" : "收起";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
}

function ensurePanel(): void {
    const d = currentDocument();
    if (!d?.body || root) return;
    const panel = d.createElement("aside");
    panel.id = "audio-debug";
    panel.hidden = true;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "录音调试");
    panel.innerHTML = `<div class="ad-bar"><span class="ad-title">录音调试</span><button type="button" class="ad-toggle" aria-expanded="true">收起</button><button type="button" class="ad-close">关闭</button></div><div class="ad-body"><p class="ad-metrics"></p><div class="ad-players"></div><p class="ad-asr"></p><p class="ad-foot">只在这一页的内存里，不写入存储。</p></div>`;
    panel.querySelector(".ad-close")?.addEventListener("click", () => closeAudioDebug());
    panel.querySelector(".ad-toggle")?.addEventListener("click", () => {
        collapsed = !collapsed;
        syncCollapse();
    });
    d.body.appendChild(panel);
    root = panel;
}

export function openAudioDebug(): void {
    ensurePanel();
    if (!root) return;
    collapsed = false;
    root.hidden = false;
    syncCollapse();
    render(true);
}

export function closeAudioDebug(): void {
    if (!root) return;
    root.hidden = true;
}

function exposeHook(): void {
    const host = globalThis as typeof globalThis & {
        __takaAudioDebug?: {
            open(): void;
            close(): void;
            snapshot(): AudioDebugSnapshot | null;
            preview(pcm: ArrayBuffer): void;
        };
    };
    host.__takaAudioDebug = {
        open: openAudioDebug,
        close: closeAudioDebug,
        snapshot: audioDebugSnapshot,
        preview(pcm: ArrayBuffer) {
            audioDebugBeginTake({ sampleRate: 16000, channels: 1 });
            audioDebugObserve(pcm, true);
            audioDebugMarkRelease();
            audioDebugMarkPacked();
            audioDebugNoteAsr("final", "预览", "");
            audioDebugNotePaint("预览");
            openAudioDebug();
        },
    };
}

export function installAudioDebug(): void {
    const d = currentDocument();
    if (!d || installed) return;
    installed = true;
    exposeHook();
    let hits: number[] = [];
    d.addEventListener("click", (ev) => {
        const target = ev.target;
        if (!(target instanceof Element) || !target.closest("#settings-btn")) return;
        const next = noteDebugClick(clock(), hits);
        hits = next.hits;
        if (next.open) openAudioDebug();
    }, true);
    let search = "";
    try { search = globalThis.location?.search ?? ""; } catch { search = ""; }
    if (audioDebugRequested(search)) openAudioDebug();
}
