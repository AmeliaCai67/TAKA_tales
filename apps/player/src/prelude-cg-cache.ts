// 开场 CG 的提前预取与客户端持久缓存（2026-12-15）。
//
// 背景：CG 2.3MB，弱网首次加载会超过 prelude-cg.ts 的 loadMs（1.5s）而落占位跳过；
// 公网前置代理还会额外追加 Cache-Control: no-cache，HTTP 缓存对回访也不可靠。
// 这里在「书架」展示后延迟预取一次 CG，并在 Cache API 里按版本 URL 存一份 Blob；
// 下次进入时直接用本地 Blob URL 播放，不依赖 HTTP 缓存头，也不改 loadMs/fallback 逻辑。
//
// 为了避免预取与首访 CG 的视频流抢带宽：预取启动前若用户已经点进章节，会 abort；
// 首访仍走原来的 <video> 流式加载，只有预取已完成（或上次已缓存）才走 Blob 快路径。
import { resolveCollageUrl } from "./collage-stage";
import { pack } from "./pack";

export const OPENING_CG_VERSION = "2";
const CACHE_NAME = "taka-opening-cg-v1";
const PREFETCH_DELAY_MS = 900;

// 同一页面会话：绝对 URL → 本地 Blob URL。prelude-cg.ts 同步查这个表。
const memory = new Map<string, string>();
let current: { key: string; controller: AbortController; promise: Promise<void> } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function cacheKey(url: string): string {
    try {
        return new URL(url, globalThis.location?.href).href;
    } catch {
        return url;
    }
}

function candidates(baseUrl?: string): string[] {
    const urls: (string | null)[] = [
        resolveCollageUrl(`collage/opening_cg.mp4?v=${OPENING_CG_VERSION}`, baseUrl),
        resolveCollageUrl(`collage/opening_cg.webm?v=${OPENING_CG_VERSION}`, baseUrl),
    ];
    return urls.filter((u): u is string => !!u);
}

function makeObjectUrl(blob: Blob): string | null {
    try { return URL.createObjectURL(blob); } catch { return null; }
}

async function readCache(key: string): Promise<boolean> {
    if (memory.has(key)) return true;
    try {
        if (!("caches" in globalThis)) return false;
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(key);
        if (!hit) return false;
        const blob = await hit.blob();
        const objectUrl = makeObjectUrl(blob);
        if (!objectUrl) return false;
        memory.set(key, objectUrl);
        return true;
    } catch {
        return false;
    }
}

async function writeCache(key: string, response: Response, blob: Blob): Promise<void> {
    const objectUrl = makeObjectUrl(blob);
    if (objectUrl) memory.set(key, objectUrl);
    try {
        if (!("caches" in globalThis)) return;
        const cache = await caches.open(CACHE_NAME);
        await cache.put(key, response);
    } catch { /* Cache API 不可用（隐私模式/配额）时只保留内存缓存 */ }
}

/** 同步查询：预取已完成时返回本地 Blob URL，否则返回 null，调用方继续走网络 URL。 */
export function cachedOpeningCgUrl(url: string | null): string | null {
    if (!url) return null;
    return memory.get(cacheKey(url)) ?? null;
}

/** 只读本地持久缓存进内存（不产生网络请求）：启动后尽早调用，回访时进章即可用。 */
export async function primeOpeningCgCache(baseUrl?: string): Promise<void> {
    for (const url of candidates(baseUrl)) {
        if (await readCache(cacheKey(url))) return;
    }
}

/** 预取开场 CG（mp4 优先，失败再试 webm）。幂等；任何失败静默吞掉。 */
export function prefetchOpeningCg(baseUrl?: string, delayMs = PREFETCH_DELAY_MS): Promise<void> {
    const urls = candidates(baseUrl);
    if (!urls.length) return Promise.resolve();
    const head = cacheKey(urls[0]);
    if (current && current.key === head) return current.promise;
    if (memory.has(head)) return Promise.resolve();
    if (timer) { clearTimeout(timer); timer = null; }
    const controller = new AbortController();
    let resolveStart!: () => void;
    const promise = new Promise<void>(resolve => { resolveStart = resolve; });
    current = { key: head, controller, promise };
    const run = async () => {
        timer = null;
        if (controller.signal.aborted) { if (current?.controller === controller) current = null; return; }
        for (const url of urls) {
            const key = cacheKey(url);
            if (await readCache(key)) break;
            try {
                // 低优先级：不与首访 CG 的视频流抢带宽（Chromium 支持；其他浏览器忽略）。
                const res = await fetch(url, { priority: "low", signal: controller.signal } as RequestInit);
                if (!res.ok) continue;
                const copy = res.clone();
                const blob = await res.blob();
                if (!blob.size) continue;
                await writeCache(key, copy, blob);
                break;
            } catch {
                if (controller.signal.aborted) break;
                /* 试下一个候选/静默失败 */
            }
        }
        if (current?.controller === controller) current = null;
        resolveStart();
    };
    if (delayMs <= 0) {
        void run();
    } else {
        timer = setTimeout(() => { void run(); }, delayMs);
    }
    return promise;
}

/** 用户已经点进故事：取消尚未开始/进行中的预取，避免和首访 CG/章节资源抢带宽。 */
export function cancelOpeningCgPrefetch(): void {
    if (timer) { clearTimeout(timer); timer = null; }
    if (current) {
        const old = current;
        current = null;
        old.controller.abort();
        // promise 由 run() 的早退分支收尾；不让调用方永久等待。
    }
}

/** 预取当前故事包的开场 CG（仅当包声明了 preSequence）。 */
export function prefetchOpeningCgForCurrentPack(): void {
    try {
        if (!Object.values(pack().scenes).some(sc => !!sc.preSequence)) return;
        void prefetchOpeningCg(pack().baseUrl);
    } catch { /* 无 pack/异常时不预取 */ }
}

/** 只读缓存，不触网；用于启动时/切包后尽快把本地 Blob 放回内存。 */
export function primeOpeningCgCacheForCurrentPack(): void {
    try {
        if (!Object.values(pack().scenes).some(sc => !!sc.preSequence)) return;
        void primeOpeningCgCache(pack().baseUrl);
    } catch { /* 无 pack/异常时跳过 */ }
}
