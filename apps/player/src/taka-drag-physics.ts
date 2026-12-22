// 塔卡拖拽的纯物理：跟手弹簧、倾角、边界与「摇一摇」检测。
//
// 叶子模块：不依赖 DOM / 计时器 / 音频，时间与坐标全由调用方传入，
// 这样绑定层可以用 requestAnimationFrame 驱动，Node 单测用数字驱动。
// 只描述手感：如何把指针位移变成目标点、如何带阻尼追随、松手如何回正、晃动如何判定。

export interface Vec2 {
    x: number;
    y: number;
}

export interface DragBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

export interface SpringState extends Vec2 {
    vx: number;
    vy: number;
}

export interface SpringTuning {
    /** 回到目标点的劲度（越大越跟手）。 */
    stiffness: number;
    /** 阻尼（越大越不晃；留一点欠阻尼才有果冻感）。 */
    damping: number;
}

/** 拖动中：跟手优先，允许一点点滞后形成“惯性”。 */
export const FOLLOW_SPRING: SpringTuning = { stiffness: 360, damping: 30 };
/** 松手：再软一点，轻微过冲后停住，像橡皮筋回正。 */
export const RETURN_SPRING: SpringTuning = { stiffness: 300, damping: 24 };

export function clampDrag(x: number, y: number, bounds: DragBounds): Vec2 {
    return {
        x: Math.max(bounds.minX, Math.min(bounds.maxX, x)),
        y: Math.max(bounds.minY, Math.min(bounds.maxY, y)),
    };
}

/**
 * 横向位移 → 倾角（度）。往左拖（x<0）微微左倾（负角），往右拖微微右倾。
 * spanPx 是达到最大倾角所需的横向位移，默认 110px。
 */
export function dragTilt(x: number, maxDeg = 7, spanPx = 110): number {
    if (!Number.isFinite(x) || spanPx <= 0) return 0;
    const raw = (x / spanPx) * maxDeg;
    return Math.max(-maxDeg, Math.min(maxDeg, raw));
}

/**
 * 一步弹簧积分。dtMs 会夹到 [1, 50]ms，避免切后台回来后一步炸开。
 * 用法：每帧 stepSpring(state, target, dt, tuning)。
 */
export function stepSpring(state: SpringState, target: Vec2, dtMs: number, tuning: SpringTuning): SpringState {
    const dt = Math.max(0.001, Math.min(0.05, (Number.isFinite(dtMs) ? dtMs : 16.7) / 1000));
    const ax = (target.x - state.x) * tuning.stiffness - state.vx * tuning.damping;
    const ay = (target.y - state.y) * tuning.stiffness - state.vy * tuning.damping;
    const vx = state.vx + ax * dt;
    const vy = state.vy + ay * dt;
    return { x: state.x + vx * dt, y: state.y + vy * dt, vx, vy };
}

/** 松手回正是否已经停稳（位置和速度都足够小）。 */
export function springSettled(state: SpringState, target: Vec2, eps = 0.4, velEps = 6): boolean {
    return Math.abs(state.x - target.x) < eps
        && Math.abs(state.y - target.y) < eps
        && Math.abs(state.vx) < velEps
        && Math.abs(state.vy) < velEps;
}

export interface ShakeOptions {
    /** 判定窗口（毫秒），默认 500。 */
    windowMs?: number;
    /** 同一轴向在窗口内反转多少次算「摇一摇」，默认 2。 */
    reversals?: number;
    /** 单步至少移动多少像素才计入方向（滤掉手指抖动），默认 3。 */
    minStep?: number;
}

/**
 * 摇一摇检测：按水平/垂直两个轴分别记录方向反转时间戳；
 * 任意一个轴在 windowMs 内反转 ≥ reversals 次即触发。
 *
 * 分轴统计（而不是「合成速度方向」）能避免普通 L 形拖动误触发：
 * 右 → 下 → 左 → 上 只在 x、y 各反转一次，不满足同轴 2 次。
 */
export class ShakeDetector {
    private readonly windowMs: number;
    private readonly need: number;
    private readonly minStep: number;
    private last: Vec2 | null = null;
    private dirX = 0;
    private dirY = 0;
    private flipsX: number[] = [];
    private flipsY: number[] = [];

    constructor(options: ShakeOptions = {}) {
        this.windowMs = positive(options.windowMs, 500, "windowMs");
        this.need = Math.max(1, Math.round(positive(options.reversals, 2, "reversals")));
        this.minStep = positive(options.minStep, 3, "minStep");
    }

    /** 喂入一个指针样本；返回 true 表示本次刚好凑满一次「摇一摇」。 */
    push(t: number, x: number, y: number): boolean {
        if (!Number.isFinite(t) || !Number.isFinite(x) || !Number.isFinite(y)) return false;
        if (!this.last) {
            this.last = { x, y };
            return false;
        }
        const dx = x - this.last.x;
        const dy = y - this.last.y;
        this.last = { x, y };

        if (Math.abs(dx) >= this.minStep) {
            const dir = Math.sign(dx);
            if (dir && this.dirX && dir !== this.dirX) this.flipsX.push(t);
            this.dirX = dir;
        }
        if (Math.abs(dy) >= this.minStep) {
            const dir = Math.sign(dy);
            if (dir && this.dirY && dir !== this.dirY) this.flipsY.push(t);
            this.dirY = dir;
        }

        const cutoff = t - this.windowMs;
        while (this.flipsX.length && this.flipsX[0] < cutoff) this.flipsX.shift();
        while (this.flipsY.length && this.flipsY[0] < cutoff) this.flipsY.shift();

        if (this.flipsX.length >= this.need || this.flipsY.length >= this.need) {
            this.reset();
            return true;
        }
        return false;
    }

    reset(): void {
        this.last = null;
        this.dirX = 0;
        this.dirY = 0;
        this.flipsX = [];
        this.flipsY = [];
    }
}

function positive(value: number | undefined, fallback: number, name: string): number {
    if (value === undefined) return fallback;
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} 必须是正数`);
    return value;
}
