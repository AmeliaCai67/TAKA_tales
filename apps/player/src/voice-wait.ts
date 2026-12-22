// 语音等待的视觉状态（2026-11-28）：生成回复与 chunk 语音准备共用一套「塔卡在等」的演出。
// 孩子不识字，等待反馈只走立绘动作（styles/figure.css 的 body[data-voice-wait] 块）；
// 顶部 #ai-status 的文案保留给读屏，视觉上压成 1px（styles/base.css .ai-status.wait-words）。
//
// 生命周期以「谁在等」为 owner 集合，不依赖 .st-* 类——scene-presentation 的 setFigureState
// 每次重建 className，只有 body 上的属性不会被冲掉：
//   begin("generation")  提交被接受（free-input）→ 立绘进入等待演出，30s 兜底上限
//   begin("voice")       当前页 chunk 准备开始（engine / landscape-reader 的 preparing）
//   end("voice")         真实 playing / 失败 / 静音 / 取消 / 翻页 任何一项先到即回正
//   end()                换场景、离场、清理：所有 owner 一起失效
// 计时器与 DOM 全部可注入，逻辑在 node 侧用 fake 时钟测试（test/voice-wait.test.mjs）。

/** 视觉等待态的最长存活时间：任何路径漏了终态清理都不会让塔卡永远在等。 */
export const VOICE_WAIT_CAP_MS = 30000;

export type VoiceWaitReason = "generation" | "voice";

export interface VoiceWaitDeps {
    schedule(fn: () => void, ms: number): unknown;
    cancel(handle: unknown): void;
    /** 写/摘 body[data-voice-wait]（CSS 演出的唯一开关） */
    setWaiting(on: boolean): void;
    /** #ai-status 的 aria-busy：等待期间为 true，终态与上限到期都恢复 */
    setBusy(on: boolean): void;
    /** 写/摘 body[data-voice-wait-phase]（CSS 阶段投影：generation | voice | null） */
    setPhase(phase: VoiceWaitReason | null): void;
}

export interface VoiceWait {
    begin(reason: VoiceWaitReason): void;
    /** 指定 reason 只结束该 owner；省略 = 全部结束。幂等。 */
    end(reason?: VoiceWaitReason): void;
    waiting(reason?: VoiceWaitReason): boolean;
    dispose(): void;
}

export function createVoiceWait(overrides: Partial<VoiceWaitDeps> = {}): VoiceWait {
    const d: VoiceWaitDeps = { ...defaultDeps(), ...overrides };
    const reasons = new Set<VoiceWaitReason>();
    let cap: unknown = null;
    let disposed = false;
    let shown: boolean | null = null; // 只在状态真的变化时写 DOM，避免无谓的属性变更
    let busy: boolean | null = null;
    let projectedPhase: VoiceWaitReason | null = null;

    const stopCap = (): void => {
        if (cap != null) { d.cancel(cap); cap = null; }
    };
    const currentPhase = (): VoiceWaitReason | null =>
        reasons.has("generation") ? "generation" : reasons.has("voice") ? "voice" : null;
    /** 把「是否在等」投影到 body 属性、读屏 aria-busy 与 CSS 阶段（三者同源，不各自判断） */
    const sync = (): void => {
        const waiting = reasons.size > 0;
        if (waiting !== shown) { shown = waiting; d.setWaiting(waiting); }
        if (waiting !== busy) { busy = waiting; d.setBusy(waiting); }
        const phase = currentPhase();
        if (phase !== projectedPhase) { projectedPhase = phase; d.setPhase(phase); }
    };

    const begin = (reason: VoiceWaitReason): void => {
        if (disposed) return;
        reasons.add(reason);
        sync();
        stopCap();
        cap = d.schedule(() => {
            cap = null;
            reasons.clear();
            sync();
        }, VOICE_WAIT_CAP_MS);
    };

    const end = (reason?: VoiceWaitReason): void => {
        if (disposed) return;
        if (reason) reasons.delete(reason);
        else reasons.clear();
        if (reasons.size) return;
        stopCap();
        sync();
    };

    const dispose = (): void => {
        end();
        disposed = true;
    };

    return { begin, end, waiting: (reason?: VoiceWaitReason) => reason ? reasons.has(reason) : reasons.size > 0, dispose };
}

/** 等待文案写入口：只给读屏看，视觉上靠 .wait-words 压成 1px（错误/通知走 settings.showStatus，不经过这里）。 */
export function writeWaitStatus(text: string): void {
    const el = typeof document !== "undefined" ? document.getElementById("ai-status") : null;
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("wait-words", text !== "");
}

/** 正文已呈现 / 翻页 / 终态：清掉等待文案与 busy，但不动 body 的等待演出（那由 end() 负责）。
 *  非 W1 通知（无 .wait-words）不抢回，避免覆盖错误/外部提示（spec §6）。 */
export function clearWaitStatus(): void {
    const el = typeof document !== "undefined" ? document.getElementById("ai-status") : null;
    if (!el) return;
    if (!el.classList.contains("wait-words")) return;
    el.textContent = "";
    el.removeAttribute("aria-busy");
    el.classList.remove("wait-words");
}

/** W1 头边视觉气泡写入口：与读屏 #ai-status 分离，aria-hidden 避免第二个 live region。
 *  节点在 .taka-figure 内创建/复用，终态传空字符串即隐藏。 */
export function writeWaitBubble(text: string): void {
    if (typeof document === "undefined") return;
    const figure = document.getElementById("taka-figure");
    if (!figure) return;
    let bubble = figure.querySelector(".wait-words-bubble") as HTMLElement | null;
    if (!bubble) {
        bubble = document.createElement("div");
        bubble.className = "wait-words-bubble";
        bubble.setAttribute("aria-hidden", "true");
        bubble.hidden = true;
        figure.appendChild(bubble);
    }
    if (!text) {
        bubble.hidden = true;
        bubble.textContent = "";
        return;
    }
    bubble.textContent = text;
    bubble.hidden = false;
}

let active: VoiceWait | null = null;
const shared = (): VoiceWait => (active ??= createVoiceWait());

export function beginVoiceWait(reason: VoiceWaitReason): void { shared().begin(reason); }
export function endVoiceWait(reason?: VoiceWaitReason): void { active?.end(reason); }
export function isVoiceWaiting(reason?: VoiceWaitReason): boolean { return active?.waiting(reason) ?? false; }

const SETTLING_MS = 250;
const SETTLING_MEMORY_MS = 600; // 允许 generation→voice 之间短暂空 owner 仍走归位

function matrixOfTransform(transform: string): number[] {
    if (!transform || transform === "none") return [1, 0, 0, 1, 0, 0];
    const match = /matrix\(([^)]+)\)/.exec(transform);
    if (!match) return [1, 0, 0, 1, 0, 0];
    const values = match[1].split(",").map(Number);
    return values.length === 6 && values.every(Number.isFinite) ? values : [1, 0, 0, 1, 0, 0];
}

export function createPhaseAdapter(schedule: (fn: () => void, ms: number) => unknown, cancel: (handle: unknown) => void) {
    let lastNonNull: VoiceWaitReason | null = null;
    let lastNonNullEndAt = 0;
    let prevPhase: VoiceWaitReason | null = null;
    let settleRaf: number | null = null;
    let settleEnd: unknown | null = null;
    let lastGenerationTransform = "none";
    const doc = (): Document | null => (typeof document !== "undefined" ? document : null);
    const win = (): (Window & typeof globalThis) | null => doc()?.defaultView ?? null;
    const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const cancelSettlingTimer = (): void => {
        if (settleRaf != null) { win()?.cancelAnimationFrame?.(settleRaf); settleRaf = null; }
        if (settleEnd != null) { cancel(settleEnd); settleEnd = null; }
    };
    const removeSettlingAttr = (): void => { doc()?.body?.removeAttribute("data-voice-wait-settling"); };
    return (phase: VoiceWaitReason | null): void => {
        const b = doc()?.body;
        if (!b) return;
        const t = now();
        const isGenToVoice = phase === "voice" && lastNonNull === "generation" && t - lastNonNullEndAt < SETTLING_MEMORY_MS;
        if (isGenToVoice) {
            cancelSettlingTimer();
            const art = doc()?.querySelector?.('#taka-figure .taka-motion') as HTMLElement | null;
            const w = win();
            // 在改属性前取当前动画帧；切到 settling 后 inline matrix 保持该帧，避免先闪回 0。
            const liveTransform = art && w ? art.style.transform || w.getComputedStyle(art).transform : "none";
            const currentTransform = lastGenerationTransform !== "none" ? lastGenerationTransform : liveTransform;
            lastGenerationTransform = "none";
            b.setAttribute("data-voice-wait-settling", "");
            b.removeAttribute("data-voice-wait-phase");
            if (art && w) {
                const startMatrix = matrixOfTransform(currentTransform);
                const identity = [1, 0, 0, 1, 0, 0];
                art.style.transition = 'none';
                art.style.transform = currentTransform || 'none';
                const startT = w.performance.now();
                const step = (): void => {
                    const elapsed = w.performance.now() - startT;
                    if (elapsed >= SETTLING_MS) {
                        settleRaf = null;
                        art.style.transform = '';
                        art.style.transition = '';
                        removeSettlingAttr();
                        b.setAttribute("data-voice-wait-phase", "voice");
                        return;
                    }
                    const progress = elapsed / SETTLING_MS;
                    const values = startMatrix.map((value, index) => value + (identity[index] - value) * progress);
                    art.style.transform = `matrix(${values.map(value => value.toFixed(5)).join(",")})`;
                    settleRaf = w.requestAnimationFrame(step);
                };
                settleRaf = w.requestAnimationFrame(step);
            } else {
                // Node/tests fallback：无真实 DOM，只用 schedule 控制阶段属性
                settleEnd = schedule(() => {
                    settleEnd = null;
                    removeSettlingAttr();
                    b.setAttribute("data-voice-wait-phase", "voice");
                }, SETTLING_MS);
            }
        } else {
            cancelSettlingTimer();
            removeSettlingAttr();
            const art = doc()?.querySelector?.('#taka-figure .taka-motion') as HTMLElement | null;
            const w = win();
            // 在同一任务里 generation→null→voice 时，先保存旧动画矩阵；
            // 不冻结正常回正，只在后续 voice 交接消费这份快照。
            if (phase === null && prevPhase === "generation" && art && w) {
                lastGenerationTransform = art.style.transform || w.getComputedStyle(art).transform || 'none';
            }
            if (art) {
                art.style.transform = '';
                art.style.transition = '';
            }
            if (phase) b.setAttribute("data-voice-wait-phase", phase);
            else b.removeAttribute("data-voice-wait-phase");
            if (phase === "generation") lastGenerationTransform = "none";
        }
        if (phase) {
            lastNonNull = phase;
            lastNonNullEndAt = t;
        } else {
            // 记录非空 phase 的实际结束时刻：generation→voice 之间哪怕只空 1 帧也走 settling
            if (prevPhase) lastNonNullEndAt = t;
            if (t - lastNonNullEndAt > SETTLING_MEMORY_MS) lastNonNull = null;
        }
        prevPhase = phase;
    };
}

function defaultDeps(): VoiceWaitDeps {
    const doc = (): Document | null => (typeof document !== "undefined" ? document : null);
    const schedule = (fn: () => void, ms: number) => setTimeout(fn, ms);
    const cancel = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>);
    return {
        schedule, cancel,
        setWaiting: on => { doc()?.body?.toggleAttribute("data-voice-wait", on); },
        setBusy: on => {
            const el = doc()?.getElementById("ai-status");
            if (!el) return;
            if (on) el.setAttribute("aria-busy", "true");
            else el.removeAttribute("aria-busy");
        },
        setPhase: createPhaseAdapter(schedule, cancel),
    };
}
