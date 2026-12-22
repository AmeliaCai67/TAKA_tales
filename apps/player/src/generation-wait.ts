// W1 可取消循环等待词（spec: docs/plans/2026-11-20-generation-wait-w1-spec.md）
// 叶子模块：零 import。时钟、随机数、页面可见性、减小动态、读屏静音和状态位读写全部可注入，
// 便于 fake-clock 确定性测试（test/generation-wait.test.mjs）。
//
// 生命周期（每个 attempt）：
//   begin(lang) —— 提交被接受时调用：结束旧 owner、记 t0、冻结本条输入语言。
//   t0+900ms    —— 响应仍不可呈现且状态位空闲时，从本语言池无放回抽 2–3 句显示首句（polite 播报一次）。
//   每 2000ms   —— 换下一句（读屏静默）；末尾循环，邻句不重复。
//   t0+6900ms   —— 定格：停止轮换，保留当前句直到请求终结；不新增请求超时。
//   end()       —— 终态（成功/失败/取消/离场/新录音）先调用：失效 owner、停 timer、
//                  只清仍属于本轮的状态位文案、恢复全局 live 属性；幂等。
//
// 不变量（spec §6）：同一实例同时最多一个 active owner；owner 失效后 timer/visibility/回调
// 不得写入 UI；状态位被其他通知占用时不抢回、终态只清本轮文案；不触碰请求/路由/故事状态/音频。

/** 固定时间轴（毫秒）。900/2000/6000 是初始建议值，内容审核不能改时序契约。 */
export const WAIT_FIRST_SHOW_MS = 900;
export const WAIT_ROTATE_MS = 2000;
/** 首句可见后再等 6s 定格：默认时间轴 t0+6900。 */
export const WAIT_FREEZE_AFTER_FIRST_MS = 6000;

export type WaitLang = "zh" | "en";

export interface GenerationWaitDeps {
    /** 单调毫秒时钟 */
    now(): number;
    schedule(fn: () => void, ms: number): unknown;
    cancel(handle: unknown): void;
    /** [0,1) 随机源：无放回抽句与句序 */
    random(): number;
    /** 页面是否隐藏 */
    hidden(): boolean;
    onVisibilityChange(cb: () => void): () => void;
    /** prefers-reduced-motion: reduce 是否生效 */
    reducedMotion(): boolean;
    onReducedMotionChange(cb: () => void): () => void;
    /** 顶部状态位当前文案（#ai-status） */
    statusText(): string;
    writeStatus(text: string): void;
    /** 头边视觉气泡文案（可选；与读屏 status 分离，voice prepare 不得写入） */
    writeVisual?(text: string): void;
    /** 轮换期间静音读屏（aria-live=off），首句与终态前保持 polite */
    hushLive(): void;
    /** 恢复全局 live 属性（清理/停用后不得留在关闭状态） */
    restoreLive(): void;
    /** 中英固定词池（i18n 注入）；空池 = 只保留思考演出 */
    pools(): Record<WaitLang, string[]>;
    /** W1 文字独立停用开关；停用时不显示任何等待文字 */
    enabled(): boolean;
}

type Phase = "first" | "rotate" | "frozen" | "silent";

interface Owner {
    lang: WaitLang;
    t0: number;
    pool: string[];
    /** 首句需要展示时才无放回抽取（spec §5：尚未到 900ms 可以不抽取） */
    words: string[] | null;
    index: number;
    timer: unknown | null;
    phase: Phase;
    lastWritten: string | null;
    /** 状态位被其他通知占用：本轮不再写、终态也不清（只清仍属于本轮的文案） */
    viewLost: boolean;
}

export interface GenerationWait {
    /** 提交被接受：先结束旧 owner（双提交/重入安全），再创建新 owner 并开始计时 */
    begin(inputLang: WaitLang): void;
    /** 终态/取消/离场：失效 owner、停 timer、清理本轮文案；幂等 */
    end(): void;
    /** 组件级清理：end + 移除全部监听；此后 begin 不再生效 */
    dispose(): void;
    /** 是否有未终结的 owner（测试/断言用） */
    isWaiting(): boolean;
}

const freezeAt = (t0: number): number => t0 + WAIT_FIRST_SHOW_MS + WAIT_FREEZE_AFTER_FIRST_MS;

export function createGenerationWait(overrides: Partial<GenerationWaitDeps> = {}): GenerationWait {
    const d: GenerationWaitDeps = { ...defaultDeps(), ...overrides };
    let owner: Owner | null = null;
    let disposed = false;
    let watching = false;
    const unsubs: Array<() => void> = [];

    const stopTimer = (o: Owner): void => {
        if (o.timer != null) { d.cancel(o.timer); o.timer = null; }
    };
    const arm = (o: Owner, ms: number): void => {
        stopTimer(o);
        o.timer = d.schedule(() => {
            if (!owner || owner !== o || o.timer == null) return; // 已失效：迟到回调不得写入
            o.timer = null;
            if (o.phase === "first") showFirst(o);
            else if (o.phase === "rotate") rotate(o);
        }, ms);
    };

    /** 无放回抽 2 或 3 句形成随机顺序；池内只有一句时静态显示该句 */
    const pickWords = (pool: string[]): string[] => {
        if (pool.length <= 1) return pool.slice();
        const n = Math.min(pool.length, d.random() < 0.5 ? 2 : 3);
        const bag = pool.slice();
        for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(d.random() * (i + 1));
            const tmp = bag[i]; bag[i] = bag[j]; bag[j] = tmp;
        }
        return bag.slice(0, n);
    };

    const showFirst = (o: Owner): void => {
        // 页面隐藏时不写 UI（spec §8.1）：phase 留在 first，恢复可见由 onVisibility 只显示一次首句
        if (d.hidden()) return;
        const words = o.words ?? (o.words = pickWords(o.pool));
        if (!words.length) { o.phase = "silent"; return; }
        // 状态位已被其他通知占用：本轮不抢回，终态也不清
        if (d.statusText() !== "") { o.viewLost = true; d.writeVisual?.(""); o.phase = "frozen"; return; }
        o.lastWritten = words[0];
        o.index = 0;
        d.writeStatus(o.lastWritten); // polite：首句播报一次
        d.writeVisual?.(o.lastWritten);
        if (d.reducedMotion() || d.now() >= freezeAt(o.t0)) { o.phase = "frozen"; return; }
        o.phase = "rotate";
        arm(o, WAIT_ROTATE_MS);
    };

    const rotate = (o: Owner): void => {
        // 隐藏期间到期的轮换拍不写 UI：恢复可见由 onVisibility 从恢复点重新调度（不补播）
        if (d.hidden()) return;
        const words = o.words!;
        // 定格：只停文字替换，保留当前句继续等待原请求（spec §4.2）
        if (d.now() >= freezeAt(o.t0)) { o.phase = "frozen"; return; }
        // 状态位被其他通知写了（或自动清空）：不抢回，本轮静默；视觉气泡也清空
        if (o.viewLost || d.statusText() !== o.lastWritten) { o.viewLost = true; d.writeVisual?.(""); o.phase = "frozen"; return; }
        const next = words[(o.index + 1) % words.length];
        o.index = (o.index + 1) % words.length;
        if (next === o.lastWritten) { arm(o, WAIT_ROTATE_MS); return; } // 单句池：静态显示，不重复写
        d.hushLive(); // 中间换句对读屏静默（spec §8.3）
        d.writeStatus(next);
        d.writeVisual?.(next);
        o.lastWritten = next;
        arm(o, WAIT_ROTATE_MS);
    };

    /** 隐藏暂停 / 恢复不补播：只在 owner 仍有效时对齐当前应显示的文字 */
    const onVisibility = (): void => {
        const o = owner;
        if (!o || o.phase === "silent" || o.phase === "frozen") return;
        if (d.hidden()) { stopTimer(o); return; }
        const elapsed = d.now() - o.t0;
        if (o.phase === "first") {
            stopTimer(o);
            if (elapsed >= WAIT_FIRST_SHOW_MS) showFirst(o);
            else arm(o, WAIT_FIRST_SHOW_MS - elapsed);
        } else if (o.phase === "rotate") {
            stopTimer(o);
            if (elapsed >= WAIT_FIRST_SHOW_MS + WAIT_FREEZE_AFTER_FIRST_MS) { o.phase = "frozen"; return; }
            // 当前句已显示：恢复起等完整 2 秒再换下一句（不补播、不重置 t0）
            arm(o, WAIT_ROTATE_MS);
        }
    };

    /** 减小动态中途生效：停在当前句；中途解除不重放（保守，spec §8.2） */
    const onReducedChange = (): void => {
        const o = owner;
        if (o && o.phase === "rotate" && d.reducedMotion()) {
            stopTimer(o);
            o.phase = "frozen";
        }
    };

    const ensureWatching = (): void => {
        if (watching || disposed) return;
        watching = true;
        unsubs.push(d.onVisibilityChange(onVisibility));
        unsubs.push(d.onReducedMotionChange(onReducedChange));
    };

    const begin = (inputLang: WaitLang): void => {
        if (disposed) return;
        end(); // 用户主动再次提交 = 新 attempt：先结束旧 owner，再重新计时和抽取
        const pool = (d.pools()[inputLang] ?? []).filter(w => typeof w === "string" && w.length > 0);
        const silent = !d.enabled() || pool.length === 0; // 停用/空池：无等待文字，不回退固定思考文案
        owner = {
            lang: inputLang, t0: d.now(), pool, words: null, index: 0,
            timer: null, phase: silent ? "silent" : "first", lastWritten: null, viewLost: false,
        };
        ensureWatching();
        // attempt 开始时页面已隐藏：不排 timer（spec §8.1 隐藏暂停），恢复可见由 onVisibility 调度
        if (!silent && !d.hidden()) arm(owner, WAIT_FIRST_SHOW_MS);
    };

    const end = (): void => {
        const o = owner;
        if (!o) return;
        owner = null; // 先失效：迟到的 timer / visibility / Promise 回调均不得写入
        stopTimer(o);
        d.writeVisual?.(""); // 终态无条件清空气泡（spec §6）
        if (o.phase === "silent") return;
        if (!o.viewLost && o.lastWritten != null && d.statusText() === o.lastWritten) d.writeStatus("");
        d.restoreLive(); // 幂等：恢复全局 live 属性，错误/取消等既有通知保持既有读屏行为
    };

    const dispose = (): void => {
        end();
        disposed = true;
        while (unsubs.length) unsubs.pop()!();
    };

    return { begin, end, dispose, isWaiting: () => owner !== null };
}

function defaultDeps(): GenerationWaitDeps {
    const doc = (): Document | null => (typeof document !== "undefined" ? document : null);
    return {
        now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
        schedule: (fn, ms) => setTimeout(fn, ms),
        cancel: h => clearTimeout(h as ReturnType<typeof setTimeout>),
        random: () => Math.random(),
        hidden: () => doc()?.hidden ?? false,
        onVisibilityChange(cb) {
            doc()?.addEventListener("visibilitychange", cb);
            return () => doc()?.removeEventListener("visibilitychange", cb);
        },
        reducedMotion: () => (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches),
        onReducedMotionChange(cb) {
            if (typeof matchMedia !== "function") return () => {};
            const m = matchMedia("(prefers-reduced-motion: reduce)");
            m.addEventListener?.("change", cb);
            return () => m.removeEventListener?.("change", cb);
        },
        statusText: () => doc()?.getElementById("ai-status")?.innerText ?? "",
        writeStatus: text => { const el = doc()?.getElementById("ai-status"); if (el) el.innerText = text; },
        hushLive: () => { doc()?.getElementById("ai-status")?.setAttribute("aria-live", "off"); },
        restoreLive: () => { doc()?.getElementById("ai-status")?.setAttribute("aria-live", "polite"); },
        pools: () => ({ zh: [], en: [] }), // 由 free-input 注入 i18n 词池；默认空 = 无等待文字
        enabled: () => true,
    };
}
