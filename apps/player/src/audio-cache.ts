// Audio bytes, cache and object URL ownership, independent of playback UI state.
import { TTS_ENDPOINT } from './config';
import { reportEvent } from './events';
const TTS_FETCH_CAP = 2;
const TTS_FETCH_TIMEOUT = 30000; // 覆盖服务端 sem=2 排队 + 阿里云最坏冷渲（codex 验收实测 27.4s）+ 退避重试
// 尺寸门槛（与服务端 MIN_MP3_BYTES 同源，apps/api/tests/calibrate_min_mp3.py 实测校准 2026-10-06）：
// 客户端不区分声线类，取全局下限（fx 阈值 950B）；fx 声线的 1440B 级残片由服务端原子发布+锁内校验拦截
const MIN_TTS_BYTES = 950;

/** 动态 TTS 与静态包音频的判别：动态 URL 一律 TTS_ENDPOINT + "?text=…"（ttsUrlRaw 唯一出口）。
 *  校验门槛分流（P1-B）：动态句沿用 950B 下限（空/残废 mp3 会 200 但秒 ended=吞句）；
 *  静态 mp3 是构建期产物文件完整，放宽为 size>0——误杀合法短文件比放过残片代价高。 */
function isDynamicTts(url: string): boolean {
    return url.startsWith(TTS_ENDPOINT + "?");
}

/** 静态 mp3 内存缓存（P1 滚动预取的落点）：url → 原始 Blob。存 Blob 而非 objectURL——
 *  播放链每次取用时现 createObjectURL，revokeBlobUrl 随便吊销不会毒化缓存。initAudioAssets 换包时清空。
 *  ⚠ 字节存在/size>0 不证明可解码：媒体级失败由 evictStaticBlob 反查淘汰（review 2026-10-08 #2）。 */
const staticBlobs = new Map<string, Blob>();
const MAX_STATIC_BYTES = 8 * 1024 * 1024;
let staticBytes = 0;
let cacheGeneration = 0;
function deleteStatic(url: string): void {
    staticBytes -= staticBlobs.get(url)?.size || 0;
    staticBlobs.delete(url);
}
function rememberStatic(url: string, blob: Blob): void {
    deleteStatic(url);
    if (blob.size > MAX_STATIC_BYTES) return;
    while (staticBytes + blob.size > MAX_STATIC_BYTES && staticBlobs.size) deleteStatic(staticBlobs.keys().next().value!);
    staticBlobs.set(url, blob);
    staticBytes += blob.size;
}
export function clearAudioCache(): void { cacheGeneration++; staticBlobs.clear(); staticBytes = 0; }

/** 在途请求去重（review 2026-10-08）：预取池（prefetchSceneAudio/prefetchTts）与播放池可能
 *  同时拉同一 url——复用在途 promise，不再各发一份（服务端 _locks 只合并同句渲染，不省传输）。 */
const inflight = new Map<string, Promise<Blob | null>>();
/** objectURL → 源 url：媒体级失败（解码 error）时反查淘汰 staticBlobs 坏条目 */
const srcByObjectUrl = new Map<string, string>();

export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export function revokeBlobUrl(u?: string | Blob | null): void {
    if (!u || typeof u !== 'string') return; // owner 链 blobs 存 Blob 占位：非 URL 无需回收
    URL.revokeObjectURL(u);
    srcByObjectUrl.delete(u);
    const lease = ownerLeaseByObjectUrl.get(u);
    if (lease) { ownerLeaseByObjectUrl.delete(u); lease.release(); } // 媒体回收点 = demand hold 释放
}

/** 媒体级失败（error 重播+重取后仍 failed）→ 字节层缓存不可信，淘汰防复发（review #2） */
export function evictStaticBlob(objUrl?: string | Blob | null): void {
    if (!objUrl || typeof objUrl !== 'string') return; // owner 链 blobs 存 Blob：无 URL 反查
    const src = srcByObjectUrl.get(objUrl);
    if (src) deleteStatic(src);
}

interface FetchOpts {
    bustCache?: boolean; // 恢复请求：绕过**并淘汰**内存缓存，必走网络（review #2：此前命中短路，恢复=重放坏字节）
    signal?: AbortSignal; // 链停止时取消在途请求；aborted 后不再重试
    /** lookahead owner（spec §4.2）：动态请求走 ready/in-flight/lease 共享层；bustCache 恢复不经此 */
    owner?: ReplyOwnerHandle;
    /** 消费者优先级：demand（当前播放）| prefetch（投机预取）；缺省 demand */
    consumer?: "demand" | "prefetch";
}

/** 字节层：url → Blob（静态进 staticBlobs 供滚动预取命中）；30s 超时 + 失败重试 1 次（退避 0.9s——
 *  覆盖服务端 sem=2 排队 + 阿里云限流退避重试最坏 ~30s，codex 验收实测冷渲最坏 27.4s），双败返回 null。
 *  ⚠ 尺寸防御（2026-10-06 与服务端校准门槛对齐）：空/残废 mp3 会 200 但秒 ended=吞句。
 *  动态句 <MIN_TTS_BYTES 视为失败；静态包是构建期产物，放宽为 size>0（误杀合法短文件代价更高）。
 *  ⚠ bustCache（2026-10-06 spec §三.4）：重试用 **reload** 而非 no-store——坏响应被浏览器缓存后
 *  reload 绕过且回写，一次恢复请求即治愈缓存条目。
 *  ⚠ lookahead（2026-11-21 spec §4.2/§4.3）：带 owner 的动态请求走 ready/in-flight/lease 共享层；
 *  开启时所有实际 GET 经统一 gate（总在途≤2/投机≤1/current 优先），静态缓存与播放语义不变。 */
export async function fetchAudioBytes(url: string, opts?: FetchOpts): Promise<Blob | null> {
    const dynamic = isDynamicTts(url);
    const generation = cacheGeneration;
    // owner-aware 动态路径：ready 命中零 GET、在途共享 Promise、lease 取消隔离、预算/TTL 全在 owner 层。
    if (dynamic && opts?.owner && !opts?.bustCache && ownerAwareEnabled()) {
        const { promise, lease } = opts.owner.acquire(url, opts.consumer ?? "demand");
        if (opts.signal) opts.signal.addEventListener("abort", lease.release, { once: true });
        void promise.catch(() => {}).finally(() => lease.release()); // settle 即释放 consumer；ready 留给 owner（TTL 兜底）
        return promise;
    }
    if (!dynamic) {
        if (opts?.bustCache) deleteStatic(url); // 恢复请求：先淘汰疑似坏条目，绝不重放坏字节
        else if (staticBlobs.has(url)) return staticBlobs.get(url)!; // 滚动预取命中：零网络
    }
    if (!opts?.bustCache && inflight.has(url)) return inflight.get(url)!;
    // 统一并发出口（spec §4.3）：bustCache 恢复也是 current demand——过同一 gate 按需求优先级
    // 排队（终审预审 4：不绕过到失控并发），但保持 bustCache「不读旧缓存」语义。
    const slot = ownerAwareEnabled()
        ? (await gateSlot(opts?.consumer === "prefetch" && !opts?.bustCache ? "prefetch" : "demand").promise)
        : null;
    try {
        const p = (async () => {
            const minBytes = dynamic ? MIN_TTS_BYTES : 1;
            for (let attempt = 0; attempt < 2; attempt++) {
                if (opts?.signal?.aborted) return null; // 链已停：立即终止，不进退避重试
                if (attempt > 0) await sleep(900);
                const ctl = new AbortController();
                const onAbort = () => ctl.abort(); // 外部取消桥进本请求的超时控制器
                opts?.signal?.addEventListener("abort", onAbort);
                const timer = setTimeout(() => ctl.abort(), TTS_FETCH_TIMEOUT);
                try {
                    const res = await fetch(url, {
                        signal: ctl.signal,
                        cache: attempt > 0 || opts?.bustCache ? "reload" : "default",
                    });
                    if (!res.ok) throw new Error("HTTP " + res.status);
                    // P4：服务端标缓存状态（warm=缓存命中或锁内合并 / cold=本次新渲染）→ warm 命中率埋点
                    const cacheState = res.headers.get("X-TTS-Cache");
                    if (cacheState) reportEvent({ type: "tts_warm_hit", payload: { hit: cacheState === "warm" } });
                    const blob = await res.blob();
                    if (blob.size < minBytes) throw new Error("空音频 " + blob.size + "B");
                    if (!dynamic && generation === cacheGeneration) rememberStatic(url, blob);
                    return blob;
                } catch {
                    if (opts?.signal?.aborted) return null; // 外部取消：立即终止不重试
                    /* 超时/网络/HTTP 错/坏音频 → 重试或放弃 */
                } finally {
                    clearTimeout(timer);
                    opts?.signal?.removeEventListener("abort", onAbort);
                }
            }
            return null;
        })();
        if (!opts?.bustCache) {
            inflight.set(url, p);
            void p.then(
                () => { if (inflight.get(url) === p) inflight.delete(url); },
                () => { if (inflight.get(url) === p) inflight.delete(url); },
            );
        }
        return p;
    } finally {
        slot?.release();
    }
}

/** owner demand lease 的媒体使用期登记（终审预审 2）：ObjectURL → lease。
 *  revokeBlobUrl（播放链回收点：stopSpeech/finished/取消/destroy）时释放——
 *  「字节已就绪但媒体仍 playing」期间 lease 在，LRU/TTL 不得驱逐该 entry。 */
const ownerLeaseByObjectUrl = new Map<string, ReplyOwnerLease>();

/** objectURL 层（播放链用）：字节就绪后 createObjectURL + 登记源映射。
 *  prefetchSceneAudio 只做字节预热（fetchAudioBytes），不产生 objectURL——预取结果被丢弃
 *  造成的泄漏源就此消除（review 对 plan 的补充意见）。 */
export async function fetchTtsBlob(url: string, opts?: FetchOpts): Promise<string | null> {
    // owner-aware 播放消费：demand lease 覆盖媒体使用期；失败/中止即释放。
    if (isDynamicTts(url) && opts?.owner && !opts?.bustCache && ownerAwareEnabled()) {
        const { promise, lease } = opts.owner.acquire(url, opts.consumer ?? "demand");
        const onAbort = () => lease.release();
        if (opts.signal) opts.signal.addEventListener("abort", onAbort, { once: true });
        const b = await promise;
        if (!b) {
            if (opts.signal) opts.signal.removeEventListener("abort", onAbort); // settle 后移除（终审预审 6）
            lease.release();
            return null;
        }
        const objUrl = URL.createObjectURL(b);
        srcByObjectUrl.set(objUrl, url);
        ownerLeaseByObjectUrl.set(objUrl, lease);
        if (opts.signal) opts.signal.removeEventListener("abort", onAbort); // 此后由 revokeBlobUrl 释放
        return objUrl;
    }
    const b = await fetchAudioBytes(url, opts);
    if (!b) return null;
    const objUrl = URL.createObjectURL(b);
    srcByObjectUrl.set(objUrl, url);
    return objUrl;
}

/** 句级 tts URL 批量预取（并发池 cap）：返回与 urls 对齐的 promise 数组（null=该句失败）。
 *  播放链（startStreamChain）与自带播放器的调用方（控制台问答）共用。 */
export function prefetchTts(urls: string[]): Promise<string | null>[] {
    const resolveAt: ((value: string | null) => void)[] = [];
    const promises = urls.map((_, index) => new Promise<string | null>(resolve => { resolveAt[index] = resolve; }));
    let next = 0;
    const worker = async () => {
        while (next < urls.length) {
            const index = next++;
            try { resolveAt[index](await fetchTtsBlob(urls[index], { consumer: "prefetch" })); } // 批量预取=投机槽
            catch { resolveAt[index](null); }
        }
    };
    for (let i = 0; i < Math.min(TTS_FETCH_CAP, urls.length); i++) void worker();
    return promises;
}
/* =====================================================================
 * Dynamic TTS look-ahead 共同层（spec: docs/plans/2026-11-21-dynamic-tts-lookahead-spec.md §4–§6）
 * reply owner、canonical-key entry（ready Blob / 共享 in-flight）、consumer lease、
 * 统一有界调度（总在途≤2 / 投机≤1 / current 优先）、动态 ready 预算（3 entry / 16 MiB / 120s）。
 * 单一行为开关 taka_dynamic_tts_lookahead=1；缺省（关闭/读取异常）全部旁路 = 旧行为。
 * 预取只存 Blob 不建 ObjectURL；实际播放由播放链 createObjectURL 并按既有 revokeBlobUrl 回收。
 * ===================================================================== */

/** 本地开关读取：URL 钩子 > localStorage > 默认值。
 *  钩子 `?taka_tts=chunk` 打开、`?taka_tts=0` 关闭，并粘进 localStorage——
 *  真机没有 devtools，这是唯一的现场开关方式。 */
function localFlag(key: string): boolean {
    try {
        const param = new URLSearchParams(globalThis.location.search).get("taka_tts");
        if (param === "0") { localStorage.setItem(key, "0"); return false; }
        if (param === "chunk") { localStorage.setItem(key, "1"); return true; }
        return localStorage.getItem(key) !== "0";
    } catch {
        return true;
    }
}

/** 单一行为开关（spec §8）。
 *  2026-11-30：默认开启——此前是 `=== "1"` 才开，线上实测 0 次 PCM 请求、
 *  逐句 MP3 的 p90 首包 3.1 秒，句间明显卡顿。翻成默认开后，localStorage 写 "0"
 *  或 URL 带 `?taka_tts=0` 即可退回旧行为。 */
export function lookaheadEnabled(): boolean {
    return localFlag("taka_dynamic_tts_lookahead");
}

/** 叙事 chunk 开关（spec §6.3）：默认开启，同上可用 "0" 关闭。 */
export function narrativeChunkEnabled(): boolean {
    return localFlag("taka_dynamic_tts_narrative_chunk");
}

/** owner-aware 路径与统一 gate 的总开关：旧 lookahead 或新 chunk 任一开启即生效。 */
function ownerAwareEnabled(): boolean { return lookaheadEnabled() || narrativeChunkEnabled(); }

function maxReadyEntries(): number { return narrativeChunkEnabled() ? 8 : 3; }
function maxPrefetch(): number { return narrativeChunkEnabled() ? 2 : 1; }

const LOOKAHEAD_MAX_READY_BYTES = 16 * 1024 * 1024; // 每 reply ready Blob 总预算
const LOOKAHEAD_IDLE_TTL_MS = 120 * 1000;           // 无消费者 entry 的兜底 TTL
const GATE_MAX_TOTAL = 2;                           // 音频 GET 总在途上限（含 demand）

/* ----- 统一有界调度 gate：所有相关实际 GET 的唯一并发出口（spec §4.3）-----
 * queued prefetch 升级 demand = 改 ticket 优先级（entry/请求数量不变）；
 * demand 被堵时 prefetch 不放行；总在途由 total 上限约束。
 * 计数按 grant 时刻的实际类型结算（升级后 release 不得按最初参数 --，终审预审 1）；幂等。 */
type GatePriority = "demand" | "prefetch";
interface GateTicket {
    priority: GatePriority;
    promote(p: GatePriority): void;
    /** 排队期间撤销（owner dispose / abort）：出队并空结算，grant 永不发生 */
    cancel(): void;
}
let gateRunning = 0;
let gatePrefetchRunning = 0;
const gateQueue: { ticket: GateTicket; grant: () => void }[] = [];
function gateCanStart(t: GateTicket): boolean {
    if (gateRunning >= GATE_MAX_TOTAL) return false;
    if (t.priority === "prefetch" && gatePrefetchRunning >= maxPrefetch()) return false;
    if (t.priority === "prefetch" && gateQueue.some(q => q.ticket.priority === "demand")) return false;
    return true;
}
function pumpGate(): void {
    while (gateQueue.length) {
        const demandIdx = gateQueue.findIndex(q => q.ticket.priority === "demand");
        const idx = demandIdx >= 0 ? demandIdx : 0;
        const q = gateQueue[idx];
        if (!gateCanStart(q.ticket)) return;
        gateQueue.splice(idx, 1);
        q.grant(); // 计数只在 grant 闭包里做一次（pump 不重复计，终审预审 1 + 死锁根因修复）
    }
}
/** 取一个并发槽：同步返回 { promise, ticket }——ticket 在排队期间即可 promote/cancel
 *  （entry.gateTicket 需要在 slot promise resolve 前就可触达）。release 幂等，按 grant 时刻类型结算。 */
interface GateSlotHandle { release(): void; ticket: GateTicket }
function gateSlot(priority: GatePriority): { promise: Promise<GateSlotHandle>; ticket: GateTicket } {
    let settled = false;
    let granted: GatePriority | null = null;
    let resolveSlot: (s: { release(): void; ticket: GateTicket }) => void = () => {};
    const ticket: GateTicket = {
        priority,
        promote(p: GatePriority) { ticket.priority = p; pumpGate(); },
        cancel() {
            if (settled) return;
            const idx = gateQueue.findIndex(q => q.ticket === ticket);
            if (idx >= 0) {
                gateQueue.splice(idx, 1);
                settled = true;
                resolveSlot({ release() { /* 撤销的空槽：无计数 */ }, ticket });
            }
        },
    };
    const qe = { ticket, grant: () => {
        settled = true;
        granted = ticket.priority; // grant 时刻的实际类型（可能已被升级）；计数恰一次
        gateRunning++;
        if (granted === "prefetch") gatePrefetchRunning++;
        resolveSlot({ release: () => {
            if (granted === null) return; // 幂等
            gateRunning--;
            if (granted === "prefetch") gatePrefetchRunning--;
            granted = null;
            pumpGate();
        }, ticket });
    } };
    const promise = new Promise<GateSlotHandle>(resolve => { resolveSlot = resolve; }); // 先挂 resolver：pump 可能同步 grant
    gateQueue.push(qe);
    pumpGate();
    return { promise, ticket };
}
/** 诊断/测试：gate 计数 */
export function lookaheadGateStatsForTests(): { running: number; prefetchRunning: number; queued: number } {
    return { running: gateRunning, prefetchRunning: gatePrefetchRunning, queued: gateQueue.length };
}

/* ----- reply owner 与 canonical-key entry（spec §4.1/§4.2/§4.4/§5）-----
 * entry 以 (owner, url) 为域：动态 ready Blob 只在本 reply owner 生命周期内复用（spec §3 不变量 7），
 * 不跨 reply/孩子长期共享；同 owner 内 demand/prefetch 共用同一 entry 与一份请求结果。
 * consumer 两种生命周期（终审预审 2）：
 *   - 字节/预取 consumer：promise settle 即释放（prefetch ready 留给 owner，TTL 兜底）；
 *   - 媒体播放 lease（hold）：fetchTtsBlob 创建 ObjectURL 时建立、revokeBlobUrl（播放链回收点）
 *     或 chain abort 时释放——「字节已就绪但媒体仍播放」期间 entry 有 consumer，LRU/TTL 不驱逐。 */
export interface ReplyOwnerLease { release(): void }
export interface ReplyOwnerHandle {
    readonly id: number;
    /** demand/prefetch 共用 entry：命中 ready 零 GET；在途共享 Promise；升级不重启网络 */
    acquire(url: string, kind: GatePriority): { promise: Promise<Blob | null>; lease: ReplyOwnerLease };
    /** fire-and-forget 预取：完成即释放 consumer，ready Blob 留给 owner 复用（不建 ObjectURL） */
    prefetch(url: string): Promise<Blob | null>;
    /** 本 unit 计划 GET 的 key 预登记（warm 去重先于 chain acquire，spec §6，终审预审 5） */
    plan(url: string): void;
    /** warm 去重：该 url 是否已被计划/GET 准备/完成（spec §6） */
    has(url: string): boolean;
    /** skip/上一句/下一句：释放不在目标集内的本 owner prefetch lease（spec §5） */
    retainPrefetchOnly(urls: ReadonlySet<string>): void;
    /** 当前句超大例外：预取是否被暂停（spec §4.4） */
    prefetchSuspended(): boolean;
    /** 失效：释放全部 entry/lease/queue/controller/timer（owner-scoped，无跨 owner 泄露） */
    dispose(): void;
    /** 诊断/测试 */
    readonly stats: { readyEntries: number; readyBytes: number; leases: number };
}
interface DynConsumer { kind: GatePriority }
interface DynEntry {
    url: string;
    owner: ReplyOwnerState;         // owner-scoped：ready 所有权唯一
    ready: Blob | null;
    promise: Promise<Blob | null> | null;
    controller: AbortController | null;
    gateTicket: GateTicket | null;
    consumers: Map<number, DynConsumer>;
    lastUsed: number;
    ttlTimer: ReturnType<typeof setTimeout> | null;
}
interface ReplyOwnerState {
    id: number;
    disposed: boolean;
    known: Set<string>;             // 已计划/GET 的 key（warm 去重 + dispose 泄露审计）
    ready: Map<string, DynEntry>;
    readyBytes: number;
    suspended: boolean;
    ttlSchedule: ((fn: () => void, ms: number) => unknown) | null;
}
const dynamicEntries = new Map<string, DynEntry>(); // key = `${ownerId}|${url}`
const replyOwners = new Set<ReplyOwnerState>();
let ownerSeq = 0;
let consumerSeq = 0;
// 测试注入：TTL 定时器（默认真实 setTimeout）
let ttlScheduler: ((fn: () => void, ms: number) => unknown) | null = null;
export function setLookaheadTtlSchedulerForTests(s: ((fn: () => void, ms: number) => unknown) | null): void {
    ttlScheduler = s;
}
/** 诊断/测试：动态 entry 总数与活跃 owner 数（多轮 dispose 无增长断言用） */
export function lookaheadEntryCountForTests(): number { return dynamicEntries.size; }
export function lookaheadOwnerCountForTests(): number { return replyOwners.size; }

const entryKey = (owner: ReplyOwnerState, url: string): string => `${owner.id}|${url}`;

function armTtl(entry: DynEntry): void {
    const owner = entry.owner;
    if (entry.ttlTimer != null || owner.disposed) return;
    // 守卫：entry 已被驱逐/拆除（如 release→enforceBudget 驱逐了刚完成的自己）时不得再装
    // 120s 真实 timer——那会让测试/页面白等 TTL 全长（终审 122s 根因）。
    if (dynamicEntries.get(entryKey(owner, entry.url)) !== entry) return;
    const schedule = owner.ttlSchedule ?? ttlScheduler ?? ((fn, ms) => setTimeout(fn, ms));
    entry.ttlTimer = schedule(() => {
        entry.ttlTimer = null;
        if (entry.consumers.size === 0) { // 兜底清理：无消费者 entry 到期拆除（活跃播放有 consumer，不清）
            owner.ready.delete(entry.url);
            owner.readyBytes -= entry.ready?.size ?? 0;
            owner.known.delete(entry.url);
            maybeDropEntry(entry);
        }
    }, LOOKAHEAD_IDLE_TTL_MS) as unknown as ReturnType<typeof setTimeout>;
}
function maybeDropEntry(entry: DynEntry): void {
    if (entry.consumers.size > 0) return; // 仍有有效 consumer（播放 hold/在途共享）
    if (dynamicEntries.get(entryKey(entry.owner, entry.url)) !== entry) return;
    if (entry.ttlTimer != null) { clearTimeout(entry.ttlTimer); entry.ttlTimer = null; }
    if (entry.gateTicket) { entry.gateTicket.cancel(); entry.gateTicket = null; } // 排队期间撤销（终审预审 6）
    if (entry.controller && entry.ready === null) entry.controller.abort(); // 最后引用释放且无 ready：中止无用 in-flight
    dynamicEntries.delete(entryKey(entry.owner, entry.url));
    entry.owner.known.delete(entry.url);
    if (entry.owner.ready.get(entry.url) === entry) {
        entry.owner.ready.delete(entry.url);
        entry.owner.readyBytes -= entry.ready?.size ?? 0;
    }
    entry.controller = null;
    entry.ready = null;
    entry.promise = null;
    entry.consumers.clear();
}
function enforceBudget(owner: ReplyOwnerState): void {
    while (owner.ready.size > maxReadyEntries() || owner.readyBytes > LOOKAHEAD_MAX_READY_BYTES) {
        const victim = [...owner.ready.values()].filter(e => e.consumers.size === 0)
            .sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (!victim) break; // 全部活跃（媒体 hold/在途 consumer）：暂停预取，不驱逐
        maybeDropEntry(victim);
    }
    owner.suspended = owner.ready.size > maxReadyEntries() || owner.readyBytes > LOOKAHEAD_MAX_READY_BYTES;
}

/** 创建 reply owner（owner-aware 路径关闭时返回 null = 旧行为） */
export function beginReplyOwner(clock?: { ttlSchedule?: (fn: () => void, ms: number) => unknown }): ReplyOwnerHandle | null {
    if (!ownerAwareEnabled()) return null;
    const state: ReplyOwnerState = {
        id: ++ownerSeq, disposed: false,
        known: new Set(), ready: new Map(), readyBytes: 0, suspended: false,
        ttlSchedule: clock?.ttlSchedule ?? null,
    };
    replyOwners.add(state);
    return wrapOwner(state);
}

function wrapOwner(state: ReplyOwnerState): ReplyOwnerHandle {
    const acquireEntry = (url: string): DynEntry => {
        const key = entryKey(state, url);
        let entry = dynamicEntries.get(key);
        if (!entry) {
            entry = { url, owner: state, ready: null, promise: null, controller: null, gateTicket: null, consumers: new Map(), lastUsed: 0, ttlTimer: null };
            dynamicEntries.set(key, entry);
        }
        return entry;
    };
    const startRequest = (entry: DynEntry): Promise<Blob | null> => {
        if (entry.promise) return entry.promise;
        const highest = [...entry.consumers.values()].some(c => c.kind === "demand") ? "demand" : "prefetch";
        const controller = new AbortController();
        entry.controller = controller;
        const slot = gateSlot(highest); // 同步拿 ticket：排队期间 entry.gateTicket 可 promote/cancel
        entry.gateTicket = slot.ticket;
        entry.promise = (async () => {
            const granted = await slot.promise;
            entry.gateTicket = null;
            try {
                if (dynamicEntries.get(entryKey(state, entry.url)) !== entry || controller.signal.aborted) return null; // 撤销后空结算
                // 底层字节抓取：服务端同款校验门槛（MIN_TTS_BYTES）；bustCache 恢复路径不经此
                return await rawLookaheadFetch(entry.url, controller.signal);
            } finally {
                granted.release();
            }
        })();
        void entry.promise.then(blob => {
            if (dynamicEntries.get(entryKey(state, entry.url)) !== entry) return; // 旧请求 finally 不删新 entry（spec §4.2）
            if (!blob) { // 失败/404/过小字节：不写 ready，拆除（无未处理 rejection）
                maybeDropEntry(entry);
                return;
            }
            entry.ready = blob;
            entry.promise = null;
            entry.controller = null;
            entry.lastUsed = Date.now();
            if (!state.disposed) {
                state.ready.set(entry.url, entry);
                state.readyBytes += blob.size;
                enforceBudget(state);
            }
            if (entry.consumers.size === 0) armTtl(entry);
        }, () => {
            if (dynamicEntries.get(entryKey(state, entry.url)) === entry) maybeDropEntry(entry);
        });
        return entry.promise;
    };
    const handle: ReplyOwnerHandle = {
        id: state.id,
        acquire(url: string, kind: GatePriority): { promise: Promise<Blob | null>; lease: ReplyOwnerLease } {
            if (state.disposed) return { promise: Promise.resolve(null), lease: { release: () => {} } };
            const id = ++consumerSeq;
            const entry = acquireEntry(url);
            state.known.add(url);
            entry.consumers.set(id, { kind });
            if (entry.ttlTimer != null) { clearTimeout(entry.ttlTimer); entry.ttlTimer = null; } // 有 consumer：TTL 停表
            if (kind === "demand" && entry.gateTicket) entry.gateTicket.promote("demand"); // queued prefetch 升级
            const promise = entry.ready !== null ? Promise.resolve(entry.ready) : startRequest(entry);
            entry.lastUsed = Date.now();
            let released = false;
            const lease: ReplyOwnerLease = {
                release: () => {
                    if (released) return; // 幂等
                    released = true;
                    entry.consumers.delete(id);
                    if (entry.consumers.size > 0) return;
                    if (entry.ready === null) { // 最后 consumer 释放且无 ready：中止无用 in-flight
                        maybeDropEntry(entry);
                    } else {
                        enforceBudget(state);
                        armTtl(entry); // ready 保留给 owner 复用；stopSpeech 不清 N+1 Blob
                    }
                },
            };
            return { promise, lease };
        },
        prefetch(url: string): Promise<Blob | null> {
            if (state.disposed || state.suspended) return Promise.resolve(null); // 超大例外：暂停新预取
            const { promise, lease } = handle.acquire(url, "prefetch");
            // 单层 then：settle 当轮即释放 consumer（catch+finally 会晚一轮，await 恢复时
            // consumer 仍未释放 → TTL/预算断言与消费语义错位）。release 幂等。
            void promise.then(() => lease.release(), () => lease.release());
            return promise;
        },
        plan(url: string): void { if (!state.disposed) state.known.add(url); },
        has(url: string): boolean { return state.known.has(url); },
        retainPrefetchOnly(urls: ReadonlySet<string>): void {
            for (const entry of [...dynamicEntries.values()]) {
                if (entry.owner !== state) continue;
                for (const [id, c] of [...entry.consumers.entries()]) {
                    if (c.kind !== "prefetch") continue;
                    if (!urls.has(entry.url)) entry.consumers.delete(id); // 不再需要的预取 lease
                }
                if (entry.consumers.size === 0 && entry.ready === null) maybeDropEntry(entry);
            }
        },
        prefetchSuspended: () => state.suspended,
        dispose(): void {
            if (state.disposed) return;
            state.disposed = true;
            for (const entry of [...dynamicEntries.values()]) {
                if (entry.owner !== state) continue;
                entry.consumers.clear(); // 本 owner 的全部 lease 一并失效
                maybeDropEntry(entry);
            }
            state.ready.clear();
            state.readyBytes = 0;
            state.known.clear();
            replyOwners.delete(state);
        },
        get stats() {
            return {
                readyEntries: state.ready.size,
                readyBytes: state.readyBytes,
                leases: [...dynamicEntries.values()].filter(e => e.owner === state).reduce((n, e) => n + e.consumers.size, 0),
            };
        },
    };
    return handle;
}

/** owner-aware 底层字节抓取：同款 30s 超时 + 一次退避重试 + MIN_TTS_BYTES 校验；不经静态缓存。 */
async function rawLookaheadFetch(url: string, signal: AbortSignal): Promise<Blob | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
        if (signal.aborted) return null;
        if (attempt > 0) await sleep(900);
        const ctl = new AbortController();
        const onAbort = () => ctl.abort();
        signal.addEventListener("abort", onAbort);
        const timer = setTimeout(() => ctl.abort(), TTS_FETCH_TIMEOUT);
        try {
            const res = await fetch(url, { signal: ctl.signal, cache: attempt > 0 ? "reload" : "default" });
            if (!res.ok) throw new Error("HTTP " + res.status);
            const cacheState = res.headers.get("X-TTS-Cache");
            if (cacheState) reportEvent({ type: "tts_warm_hit", payload: { hit: cacheState === "warm" } });
            const blob = await res.blob();
            if (blob.size < MIN_TTS_BYTES) throw new Error("空音频 " + blob.size + "B");
            return blob;
        } catch {
            if (signal.aborted) return null;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
        }
    }
    return null;
}
