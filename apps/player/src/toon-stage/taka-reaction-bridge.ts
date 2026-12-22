// 3.0 三渲二塔卡 reaction 与 story-act 演出桥接层
// 只读取 DOM dataset / CSS 变量并计算 3D 姿态与眼灯增量，不反向依赖 taka-reaction.ts，避免循环引用。

export interface TakaReactionState {
    /** 优先级：reactionAnimation > reactionMotion > reactionGesture > reactionTilt > storyMotion */
    motionId: string | null;
    motionDurSec: number;
    /** 若同时存在 reactionGesture 与 reactionTilt（legacy 路径），保留 tilt 供微调 */
    tiltFallback: 'left' | 'right' | null;
    /** 优先级：reactionLampPattern > reactionLamp > storyLamp */
    lampId: string | null;
    lampDurSec: number;
    eyeColor: string | null;
    reducedMotion: boolean;
}

export interface TakaReactionPose {
    dx: number;
    dy: number;
    dz: number;
    rotX: number;
    rotY: number;
    rotZ: number;
    scaleX: number;
    scaleY: number;
    scaleZ: number;
    armLRotZ: number;
    armRRotZ: number;
}

export interface TakaLampPose {
    active: boolean;
    eyeColor: string | null;
    /** 相对于基础值的乘数或目标强度 */
    emissiveIntensity: number;
    glowOpacity: number;
    glowScale: number;
    /** 眼部额外垂直缩放（如 crescent 弯月笑眼），1 为正常 */
    eyeScaleY: number;
}

const DEFAULT_DURATIONS_SEC: Record<string, number> = {
    dance_joy_high: 1.2,
    jump_surprise_high: 1.2,
    nod_agree_high: 1.2,
    shake_curious_high: 1.2,
    sparkle_delight_high: 1.2,
    lean_close_soft: 1.2,
    curious_recoil_high: 0.8,
    shy_boast_high: 1.0,
    eureka_spark_high: 1.0,
    startled_shiver_high: 0.7,
    proud_puff_high: 0.9,
    sulky_peek_soft: 1.0,
    sympathetic_lean_soft: 1.0,
    nod: 1.2,
    dance: 1.2,
    tilt_left: 1.2,
    tilt_right: 1.2,
    wiggle_gentle: 1.2,
    dance_bounce: 1.2,
    nod_yes: 1.0,
    shake_no: 1.0,
    tilt_curious: 1.2,
    float_drift: 2.0,
    lean_back: 0.5,
    lean_in: 0.6,
    bob: 0.6,
    shake: 0.6,
    hop: 0.6,
    tilt_head: 0.6,
};

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

function parseStepDurSec(raw: string | undefined): number | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (trimmed.endsWith('ms')) {
        const ms = parseFloat(trimmed.slice(0, -2));
        return Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
    }
    if (trimmed.endsWith('s')) {
        const s = parseFloat(trimmed.slice(0, -1));
        return Number.isFinite(s) && s > 0 ? s : null;
    }
    const n = parseFloat(trimmed);
    return Number.isFinite(n) && n > 0 ? (n > 20 ? n / 1000 : n) : null;
}

export function isReducedMotionPreferred(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function readTakaReactionState(
    el: HTMLElement,
    reducedMotion = isReducedMotionPreferred(),
): TakaReactionState {
    const ds = el.dataset;
    const stepDurSec = parseStepDurSec(el.style?.getPropertyValue('--reaction-step-dur'));
    const rawColor = el.style?.getPropertyValue('--reaction-eye-color')?.trim() ?? '';
    const eyeColor = HEX_COLOR.test(rawColor) ? rawColor : null;

    let motionId: string | null = null;
    let tiltFallback: 'left' | 'right' | null = null;

    if (ds.reactionAnimation) {
        motionId = ds.reactionAnimation;
    } else if (ds.reactionMotion) {
        motionId = ds.reactionMotion;
    } else if (ds.reactionGesture && ds.reactionGesture !== 'none') {
        motionId = ds.reactionGesture;
        if (ds.reactionTilt === 'left' || ds.reactionTilt === 'right') {
            tiltFallback = ds.reactionTilt;
        }
    } else if (ds.reactionTilt === 'left' || ds.reactionTilt === 'right') {
        motionId = `tilt_${ds.reactionTilt}`;
    } else if (ds.storyMotion) {
        motionId = ds.storyMotion;
    }

    const motionDurSec =
        (motionId && DEFAULT_DURATIONS_SEC[motionId]) ||
        stepDurSec ||
        1.2;

    let lampId: string | null = null;
    if (ds.reactionLampPattern) {
        lampId = ds.reactionLampPattern;
    } else if (ds.reactionLamp && ds.reactionLamp !== 'none') {
        lampId = `lamp_${ds.reactionLamp}`;
    } else if (ds.storyLamp) {
        lampId = ds.storyLamp;
    }

    const lampDurSec = stepDurSec || (lampId && DEFAULT_DURATIONS_SEC[lampId]) || 1.1;

    return {
        motionId,
        motionDurSec,
        tiltFallback,
        lampId,
        lampDurSec,
        eyeColor,
        reducedMotion,
    };
}

function clamp01(v: number): number {
    return Math.max(0, Math.min(1, v));
}

function smoothstep(t: number): number {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
}

/** 在 [0..1] 区间内按关键帧分段线性 + smoothstep 插值 */
function sampleKeyframes(u: number, points: readonly [number, number][]): number {
    if (u <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
        const [t1, v1] = points[i];
        if (u <= t1) {
            const [t0, v0] = points[i - 1];
            const span = t1 - t0;
            const local = span > 0 ? smoothstep((u - t0) / span) : 1;
            return v0 + (v1 - v0) * local;
        }
    }
    return points[points.length - 1][1];
}

const NEUTRAL_POSE: TakaReactionPose = {
    dx: 0,
    dy: 0,
    dz: 0,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    armLRotZ: 0,
    armRRotZ: 0,
};

export function evaluateTakaReactionPose(
    motionId: string | null,
    tSec: number,
    durSec: number,
    mode: 'underwater' | 'land',
    reducedMotion: boolean,
): TakaReactionPose {
    if (!motionId || reducedMotion) return { ...NEUTRAL_POSE };
    const dur = Math.max(0.1, durSec);
    const u = clamp01(tSec / dur);
    if (u >= 1) return { ...NEUTRAL_POSE };

    // 统一包络：头尾平滑归零
    const pose: TakaReactionPose = { ...NEUTRAL_POSE };

    switch (motionId) {
        case 'dance_joy_high':
        case 'dance':
        case 'bob': {
            const amp = motionId === 'dance_joy_high' ? 1.0 : motionId === 'dance' ? 0.72 : 0.65;
            pose.dx = sampleKeyframes(u, [[0, 0], [0.2, -0.09], [0.45, 0.09], [0.7, -0.07], [0.85, 0.04], [1, 0]]) * amp;
            pose.dy = sampleKeyframes(u, [[0, 0], [0.2, 0.14], [0.35, 0.04], [0.5, 0.16], [0.7, 0.12], [0.88, 0.03], [1, 0]]) * amp;
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.2, 0.22], [0.45, -0.22], [0.7, 0.18], [0.85, -0.09], [1, 0]]) * amp;
            const s = 1 + sampleKeyframes(u, [[0, 0], [0.2, 0.07], [0.45, 0.08], [0.7, 0.06], [1, 0]]) * amp;
            pose.scaleX = pose.scaleY = pose.scaleZ = s;
            pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.25, -0.45], [0.5, -0.2], [0.75, -0.42], [1, 0]]) * amp;
            pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.25, 0.45], [0.5, 0.2], [0.75, 0.42], [1, 0]]) * amp;
            break;
        }
        case 'dance_bounce': {
            pose.dy = sampleKeyframes(u, [[0, 0], [0.3, 0.13], [0.6, 0.06], [0.82, 0.09], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.3, 0.10], [0.6, -0.08], [1, 0]]);
            const s = 1 + sampleKeyframes(u, [[0, 0], [0.3, 0.05], [0.6, 0.02], [1, 0]]);
            pose.scaleX = pose.scaleY = pose.scaleZ = s;
            pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.3, -0.32], [1, 0]]);
            pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.3, 0.32], [1, 0]]);
            break;
        }
        case 'jump_surprise_high':
        case 'hop': {
            if (mode === 'underwater') {
                pose.dy = sampleKeyframes(u, [[0, 0], [0.1, -0.03], [0.32, 0.26], [1, 0]]);
                pose.rotZ = sampleKeyframes(u, [[0, 0], [0.32, 0.06], [1, 0]]);
                pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.3, -0.4], [1, 0]]);
                pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.3, 0.4], [1, 0]]);
            } else {
                pose.dy = sampleKeyframes(u, [[0, 0], [0.1, -0.02], [0.32, 0.30], [0.56, 0], [0.72, 0.09], [1, 0]]);
                pose.scaleY = sampleKeyframes(u, [[0, 1], [0.1, 0.93], [0.32, 1.05], [0.56, 0.92], [0.72, 1.03], [1, 1]]);
                pose.scaleX = pose.scaleZ = 1 + (1 - pose.scaleY) * 0.55;
                pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.3, -0.48], [0.65, -0.15], [1, 0]]);
                pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.3, 0.48], [0.65, 0.15], [1, 0]]);
            }
            break;
        }
        case 'sparkle_delight_high': {
            pose.dy = sampleKeyframes(u, [[0, 0], [0.1, -0.02], [0.35, 0.19], [0.55, -0.02], [0.75, 0.08], [1, 0]]);
            const s = 1 + sampleKeyframes(u, [[0, 0], [0.35, 0.09], [0.55, 0.02], [0.75, 0.05], [1, 0]]);
            pose.scaleX = pose.scaleY = pose.scaleZ = s;
            pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.35, -0.42], [0.75, -0.22], [1, 0]]);
            pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.35, 0.42], [0.75, 0.22], [1, 0]]);
            break;
        }
        case 'nod_agree_high':
        case 'nod':
        case 'nod_yes': {
            const amp = motionId === 'nod_agree_high' ? 1.0 : 0.72;
            pose.dy = sampleKeyframes(u, [[0, 0], [0.22, -0.08], [0.38, 0], [0.58, -0.09], [0.8, -0.01], [1, 0]]) * amp;
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.22, 0.16], [0.38, 0], [0.58, 0.18], [0.8, 0.02], [1, 0]]) * amp;
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.22, -0.05], [0.58, -0.06], [1, 0]]) * amp;
            break;
        }
        case 'shake_curious_high':
        case 'shake':
        case 'shake_no':
        case 'wiggle_gentle': {
            const amp = motionId === 'shake_curious_high' ? 1.0 : motionId === 'wiggle_gentle' ? 0.45 : 0.75;
            pose.dx = sampleKeyframes(u, [[0, 0], [0.2, -0.07], [0.45, 0.06], [0.7, -0.05], [0.88, 0.03], [1, 0]]) * amp;
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.2, 0.16], [0.45, -0.14], [0.7, 0.10], [0.88, -0.05], [1, 0]]) * amp;
            pose.rotY = sampleKeyframes(u, [[0, 0], [0.2, -0.14], [0.45, 0.14], [0.7, -0.09], [1, 0]]) * amp;
            break;
        }
        case 'tilt_left': {
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.35, 0.11], [0.7, 0.11], [1, 0]]);
            break;
        }
        case 'tilt_right':
        case 'tilt_curious':
        case 'tilt_head': {
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.35, -0.12], [0.72, -0.10], [1, 0]]);
            pose.rotY = sampleKeyframes(u, [[0, 0], [0.35, 0.08], [0.72, 0.06], [1, 0]]);
            break;
        }
        case 'lean_close_soft':
        case 'lean_in': {
            pose.dz = sampleKeyframes(u, [[0, 0], [0.35, 0.16], [0.75, 0.16], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.35, 0.07], [0.75, 0.07], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.35, -0.04], [0.75, -0.04], [1, 0]]);
            break;
        }
        case 'lean_back': {
            pose.dz = sampleKeyframes(u, [[0, 0], [0.35, -0.14], [0.7, -0.12], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.35, -0.10], [0.7, -0.08], [1, 0]]);
            break;
        }
        case 'curious_recoil_high': {
            // 先后仰惊退，再好奇前倾
            pose.dz = sampleKeyframes(u, [[0, 0], [0.22, -0.13], [0.36, -0.10], [0.58, 0.15], [0.8, 0.12], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.22, -0.11], [0.58, 0.08], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.22, 0.12], [0.58, -0.09], [1, 0]]);
            break;
        }
        case 'shy_boast_high': {
            // 害羞左右晃，再开心点头
            pose.dx = sampleKeyframes(u, [[0, 0], [0.18, -0.05], [0.32, 0.05], [0.46, -0.03], [0.58, 0], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.18, 0.09], [0.32, -0.09], [0.46, 0.06], [0.58, 0], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.58, 0], [0.72, 0.14], [0.84, 0.02], [0.92, 0.10], [1, 0]]);
            pose.dy = sampleKeyframes(u, [[0, 0], [0.58, 0], [0.72, -0.06], [0.84, 0], [1, 0]]);
            break;
        }
        case 'eureka_spark_high': {
            // 歪头灵光一闪，随后跳起
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.2, -0.15], [0.35, -0.14], [0.5, 0], [1, 0]]);
            pose.dy = sampleKeyframes(u, [[0, 0], [0.35, 0.02], [0.52, 0.24], [0.68, -0.02], [0.8, 0.08], [1, 0]]);
            pose.armLRotZ = sampleKeyframes(u, [[0, 0], [0.45, -0.4], [0.8, -0.15], [1, 0]]);
            pose.armRRotZ = sampleKeyframes(u, [[0, 0], [0.45, 0.4], [0.8, 0.15], [1, 0]]);
            break;
        }
        case 'startled_shiver_high': {
            // 急促哆嗦，然后稳住前倾安慰
            pose.dx = sampleKeyframes(u, [[0, 0], [0.1, -0.06], [0.2, 0.06], [0.3, -0.04], [0.4, 0.03], [0.5, 0], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.1, 0.08], [0.2, -0.08], [0.3, 0.06], [0.4, -0.05], [0.6, -0.06], [1, 0]]);
            pose.dz = sampleKeyframes(u, [[0, 0], [0.4, -0.05], [0.65, 0.12], [0.85, 0.10], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.45, 0], [0.68, 0.08], [1, 0]]);
            break;
        }
        case 'proud_puff_high': {
            // 挺胸仰起再落回
            pose.dy = sampleKeyframes(u, [[0, 0], [0.25, 0.10], [0.5, 0.08], [0.72, -0.04], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.25, -0.10], [0.5, -0.07], [0.72, 0.06], [1, 0]]);
            const s = 1 + sampleKeyframes(u, [[0, 0], [0.25, 0.07], [0.5, 0.06], [0.72, -0.01], [1, 0]]);
            pose.scaleX = pose.scaleY = pose.scaleZ = s;
            break;
        }
        case 'sulky_peek_soft': {
            // 扭头别过去，再悄悄偷瞄回来
            pose.rotY = sampleKeyframes(u, [[0, 0], [0.25, -0.28], [0.48, -0.24], [0.65, 0.14], [0.85, 0.10], [1, 0]]);
            pose.dx = sampleKeyframes(u, [[0, 0], [0.25, -0.07], [0.48, -0.06], [0.65, 0.03], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.25, 0.11], [0.65, -0.09], [1, 0]]);
            break;
        }
        case 'sympathetic_lean_soft': {
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.25, -0.08], [0.8, -0.06], [1, 0]]);
            pose.dz = sampleKeyframes(u, [[0, 0], [0.35, 0.04], [0.62, 0.15], [0.85, 0.12], [1, 0]]);
            pose.rotX = sampleKeyframes(u, [[0, 0], [0.62, 0.09], [0.85, 0.07], [1, 0]]);
            break;
        }
        case 'float_drift': {
            pose.dy = sampleKeyframes(u, [[0, 0], [0.5, 0.10], [1, 0]]);
            pose.dx = sampleKeyframes(u, [[0, 0], [0.5, 0.06], [1, 0]]);
            pose.rotZ = sampleKeyframes(u, [[0, 0], [0.5, -0.05], [1, 0]]);
            break;
        }
        default:
            break;
    }

    return pose;
}

export function evaluateTakaLampPose(
    lampId: string | null,
    eyeColor: string | null,
    tSec: number,
    durSec: number,
    reducedMotion: boolean,
): TakaLampPose {
    if (!lampId && !eyeColor) {
        return {
            active: false,
            eyeColor: null,
            emissiveIntensity: 1,
            glowOpacity: 0.42,
            glowScale: 1,
            eyeScaleY: 1,
        };
    }

    if (reducedMotion) {
        return {
            active: true,
            eyeColor,
            emissiveIntensity: lampId === 'pause_dim' || lampId === 'lamp_soft' ? 0.55 : 1.3,
            glowOpacity: lampId === 'pause_dim' || lampId === 'lamp_soft' ? 0.25 : 0.62,
            glowScale: 1.08,
            eyeScaleY: 1,
        };
    }

    const dur = Math.max(0.1, durSec);
    const u = clamp01(tSec / dur);

    let emissive = 1.2;
    let glowOpacity = 0.55;
    let glowScale = 1.05;
    let eyeScaleY = 1;

    switch (lampId) {
        case 'single_pulse':
        case 'pulse_warm': {
            const p = sampleKeyframes(u, [[0, 0.65], [0.45, 1.75], [0.9, 0.9], [1, 0.85]]);
            emissive = p;
            glowOpacity = 0.35 + (p - 0.65) * 0.42;
            glowScale = 1 + (p - 0.65) * 0.25;
            break;
        }
        case 'double_pulse':
        case 'blink_double':
        case 'alert_flash': {
            const peak = lampId === 'alert_flash' ? 1.95 : 1.75;
            const dip = lampId === 'alert_flash' ? 0.35 : 0.65;
            const p = sampleKeyframes(u, [
                [0, 0.7],
                [0.22, peak],
                [0.45, dip],
                [0.7, peak],
                [0.92, 0.85],
                [1, 0.8],
            ]);
            emissive = p;
            glowOpacity = 0.28 + Math.max(0, p - 0.5) * 0.45;
            glowScale = 0.95 + Math.max(0, p - 0.6) * 0.26;
            break;
        }
        case 'flicker_fast': {
            const on = Math.floor(tSec / 0.14) % 2 === 0;
            emissive = on ? 1.75 : 0.42;
            glowOpacity = on ? 0.78 : 0.18;
            glowScale = on ? 1.18 : 0.88;
            break;
        }
        case 'warm_ring': {
            const p = sampleKeyframes(u, [[0, 0.75], [0.4, 1.65], [1, 1.55]]);
            emissive = p;
            glowOpacity = 0.35 + (p - 0.75) * 0.48;
            glowScale = 1.05 + (p - 0.75) * 0.32;
            break;
        }
        case 'crescent': {
            const p = sampleKeyframes(u, [[0, 0.9], [0.45, 1.6], [1, 1.05]]);
            emissive = p;
            glowOpacity = 0.45 + (p - 0.9) * 0.45;
            glowScale = 1.12;
            eyeScaleY = sampleKeyframes(u, [[0, 1], [0.25, 0.72], [0.75, 0.72], [1, 1]]);
            break;
        }
        case 'soft_static':
        case 'steady':
        case 'lamp_bright': {
            emissive = 1.48;
            glowOpacity = 0.68;
            glowScale = 1.15;
            break;
        }
        case 'pause_dim':
        case 'lamp_soft': {
            emissive = 0.45;
            glowOpacity = 0.2;
            glowScale = 0.85;
            break;
        }
        default: {
            emissive = 1.35;
            glowOpacity = 0.6;
            glowScale = 1.1;
            break;
        }
    }

    return {
        active: true,
        eyeColor,
        emissiveIntensity: emissive,
        glowOpacity,
        glowScale,
        eyeScaleY,
    };
}
