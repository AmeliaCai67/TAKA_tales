// 塔卡本体三层手势的纯状态机：轻戳 / 拖拽 / 长按对讲。
//
// 叶子模块：不依赖 DOM、计时器、音频或故事数据，时间点全部由调用方传入，
// 这样绑定层可以用 requestAnimationFrame/真实时钟驱动，Node 单测用数字驱动。
//
// 状态：
//   idle      没有按下（或没有指针）
//   pending   已按下，位移仍 ≤ 阈值，等待「抬起 = 轻戳」或「到时 = 长按」
//   dragging  位移 > 阈值（从 pending 或 longpress 转来），此后不再升级为长按
//   longpress 到时仍未抬起；长按开始后继续移动 > 阈值仍可转拖拽
//
// 多指：只有第一个 down 的指针拥有手势；第二个 down / 非 owner 的 move/up 一律 ignored，
// 不会覆盖或串改 owner 的状态。cancel 复位后允许新的 down。

export const DEFAULT_MOVE_THRESHOLD = 10;
export const DEFAULT_LONG_PRESS_MS = 380;
export const TAP_GUIDE_LIMIT = 3;

export type GestureState = "idle" | "pending" | "dragging" | "longpress";

export type GestureOutcome =
    | { type: "pending"; pointerId: number }
    | { type: "move"; dx: number; dy: number }
    | { type: "drag"; dx: number; dy: number; entered: boolean; from: "pending" | "longpress" }
    | { type: "longpress"; x: number; y: number }
    | { type: "tap"; x: number; y: number; durationMs: number }
    | { type: "end-drag"; x: number; y: number }
    | { type: "end-longpress"; x: number; y: number; durationMs: number }
    | { type: "cancel"; reason: string; pointerId: number }
    | { type: "ignored"; reason: "busy" | "not-owner" | "idle" }
    | { type: "none" };

export interface GestureArbiterOptions {
    /** 累计位移超过它立刻进入 drag（CSS px，默认 10）。 */
    moveThreshold?: number;
    /** 按下后多久仍未抬起进入 longpress（毫秒，默认 380）。 */
    longPressMs?: number;
}

interface PointerStart {
    id: number;
    x: number;
    y: number;
    t: number;
}

function positive(value: number | undefined, fallback: number, name: string): number {
    if (value === undefined) return fallback;
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} 必须是正数`);
    return value;
}

export class GestureArbiter {
    private readonly moveThreshold: number;
    private readonly longPressMs: number;
    private pointer: PointerStart | null = null;
    private phase: GestureState = "idle";

    constructor(options: GestureArbiterOptions = {}) {
        this.moveThreshold = positive(options.moveThreshold, DEFAULT_MOVE_THRESHOLD, "moveThreshold");
        this.longPressMs = positive(options.longPressMs, DEFAULT_LONG_PRESS_MS, "longPressMs");
    }

    get state(): GestureState {
        return this.phase;
    }

    get owner(): number | null {
        return this.pointer?.id ?? null;
    }

    get startedAt(): number | null {
        return this.pointer?.t ?? null;
    }

    get threshold(): number {
        return this.moveThreshold;
    }

    get holdMs(): number {
        return this.longPressMs;
    }

    /** 按下。返回 pending（或 busy：已有指针拥有手势）。 */
    down(t: number, x: number, y: number, pointerId = 0): GestureOutcome {
        if (this.pointer) return { type: "ignored", reason: "busy" };
        this.pointer = { id: pointerId, x, y, t };
        this.phase = "pending";
        return { type: "pending", pointerId };
    }

    /** 移动。pending 超过阈值转 drag；longpress 超过阈值也转 drag；≤阈值保持待定。 */
    move(_t: number, x: number, y: number, pointerId = 0): GestureOutcome {
        if (!this.pointer) return { type: "ignored", reason: "idle" };
        if (this.pointer.id !== pointerId) return { type: "ignored", reason: "not-owner" };
        const dx = x - this.pointer.x;
        const dy = y - this.pointer.y;
        if (this.phase === "dragging") {
            return { type: "drag", dx, dy, entered: false, from: this.dragFrom };
        }
        if (Math.hypot(dx, dy) > this.moveThreshold) {
            const from = this.phase === "longpress" ? "longpress" : "pending";
            this.phase = "dragging";
            this.dragFrom = from;
            return { type: "drag", dx, dy, entered: true, from };
        }
        return { type: "move", dx, dy };
    }

    /**
     * 时钟推进：到 380ms 且仍 pending → longpress。
     * 已 drag / 已 longpress / 空闲都返回 none，不会重复升级。
     */
    tick(t: number): GestureOutcome {
        if (!this.pointer || this.phase !== "pending") return { type: "none" };
        if (t - this.pointer.t < this.longPressMs) return { type: "none" };
        this.phase = "longpress";
        return { type: "longpress", x: this.pointer.x, y: this.pointer.y };
    }

    /**
     * 抬起。pending 且未超阈值是 tap；pending 但已到时（计时器晚到）按 end-longpress；
     * 拖拽中抬起是 end-drag；长按中抬起是 end-longpress。
     */
    up(t: number, x: number, y: number, pointerId = 0): GestureOutcome {
        if (!this.pointer) return { type: "none" };
        if (this.pointer.id !== pointerId) return { type: "ignored", reason: "not-owner" };
        const pointer = this.pointer;
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        const durationMs = Math.max(0, t - pointer.t);
        const phase = this.phase;
        this.reset();

        if (phase === "dragging") return { type: "end-drag", x, y };
        if (phase === "longpress") return { type: "end-longpress", x, y, durationMs };
        // 没有 move 事件、直接抬手且已超过阈值：仍按拖拽结算，不能误判成轻戳。
        if (Math.hypot(dx, dy) > this.moveThreshold) return { type: "end-drag", x, y };
        // 计时器被节流没来得及跑 tick：抬手时刻已到时，按长按结束处理。
        if (durationMs >= this.longPressMs) return { type: "end-longpress", x, y, durationMs };
        return { type: "tap", x, y, durationMs };
    }

    /** 取消（overlay/hidden/blur/pointercancel/lostpointercapture）。复位后不产生 tap。 */
    cancel(reason = "cancel", pointerId?: number): GestureOutcome {
        if (!this.pointer) return { type: "none" };
        if (pointerId !== undefined && this.pointer.id !== pointerId) {
            return { type: "ignored", reason: "not-owner" };
        }
        const id = this.pointer.id;
        this.reset();
        return { type: "cancel", reason, pointerId: id };
    }

    private dragFrom: "pending" | "longpress" = "pending";

    private reset(): void {
        this.pointer = null;
        this.phase = "idle";
        this.dragFrom = "pending";
    }
}

/** 轻戳引导计数：前 limit 次返回 true；计数按孩子/游客命名空间持久化。 */
export interface TapGuideStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export class TapGuideCounter {
    private readonly store: TapGuideStorage;
    private readonly key: string;
    private readonly limit: number;
    private memory: number;

    constructor(store: TapGuideStorage, key: string, limit = TAP_GUIDE_LIMIT) {
        this.store = store;
        this.key = key;
        this.limit = limit;
        this.memory = readCount(store, key, limit);
    }

    get count(): number {
        return this.memory;
    }

    get exhausted(): boolean {
        return this.memory >= this.limit;
    }

    /** 记录一次轻戳；这次是否属于「前 3 次」（该出引导）。 */
    recordTap(): boolean {
        if (this.memory >= this.limit) return false;
        this.memory += 1;
        try {
            this.store.setItem(this.key, String(this.memory));
        } catch {
            /* 隐私模式/配额满：内存计数仍生效，本次会话不会无限重复 */
        }
        return true;
    }
}

function readCount(store: TapGuideStorage, key: string, limit: number): number {
    let raw: string | null = null;
    try {
        raw = store.getItem(key);
    } catch {
        return 0;
    }
    const parsed = Number.parseInt(raw ?? "0", 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(parsed, limit);
}
