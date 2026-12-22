import type { ActorPoseOverride, ActorTween, CameraDirection, LightPulse } from './story';

export const CAMERA_IDENTITY = 'translate(0%, 0%) scale(1)' as const;

const MOTION_FLAG = 'taka_stage_motion' as const;
const EASE_CSS: Record<ActorTween['ease'], string> = {
    glide: 'cubic-bezier(.2,.7,.2,1)',
    'ease-out': 'cubic-bezier(.16,1,.3,1)',
    'soft-bounce': 'cubic-bezier(.34,1.56,.64,1)',
};

function getGlobalWindow(): Window | undefined {
    const g = globalThis as typeof globalThis & { window?: Window };
    return typeof g.window !== 'undefined' ? g.window : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isInt(value: unknown): value is number {
    return isFiniteNumber(value) && Number.isInteger(value);
}

export function stageMotionEnabled(): boolean {
    try {
        const params = new URLSearchParams(globalThis.location.search);
        const raw = params.get(MOTION_FLAG);
        if (raw === '0' || raw === '1') {
            try { localStorage.setItem(MOTION_FLAG, raw); } catch { /* URL decision still stands */ }
            return raw !== '0';
        }
        return localStorage.getItem("taka_stage_motion") !== '0';
    } catch {
        return true;
    }
}

export function stageReducedMotion(injected?: boolean): boolean {
    if (typeof injected === 'boolean') return injected;

    try {
        const win = getGlobalWindow();
        const mq = win?.matchMedia?.('(prefers-reduced-motion: reduce)');
        return !!mq?.matches;
    } catch {
        return false;
    }
}

export function sanitizeActorTween(value: unknown): ActorTween | null {
    if (!isPlainObject(value)) return null;

    const from = value.from;
    if (!Array.isArray(from) || from.length !== 3) return null;

    const [x, y, rotate] = from;
    if (!isFiniteNumber(x) || x < -50 || x > 150) return null;
    if (!isFiniteNumber(y) || y < -50 || y > 150) return null;
    if (!isFiniteNumber(rotate) || rotate < -180 || rotate > 180) return null;

    const ease = value.ease;
    if (ease !== 'glide' && ease !== 'ease-out' && ease !== 'soft-bounce') return null;

    const durationMs = value.durationMs;
    if (!isInt(durationMs) || durationMs < 200 || durationMs > 1500) return null;

    return { from: [x, y, rotate], ease, durationMs };
}

export function sanitizeCamera(value: unknown): CameraDirection | null {
    if (!isPlainObject(value)) return null;

    const durationMs = value.durationMs;
    if (!isInt(durationMs) || durationMs < 300 || durationMs > 6000) return null;

    const out: CameraDirection = { durationMs };

    if ('zoom' in value) {
        const zoom = value.zoom;
        if (!isFiniteNumber(zoom) || zoom < 0.95 || zoom > 1.32) return null;
        out.zoom = zoom;
    }

    if ('pan' in value) {
        const pan = value.pan;
        if (!Array.isArray(pan) || pan.length !== 2) return null;
        const [px, py] = pan;
        if (!isFiniteNumber(px) || px < -12 || px > 12) return null;
        if (!isFiniteNumber(py) || py < -12 || py > 12) return null;
        out.pan = [px, py];
    }

    if ('shake' in value) {
        const shake = value.shake;
        if (!isPlainObject(shake)) return null;
        if (shake.strength !== 'small') return null;
        const times = shake.times;
        if (!isInt(times) || times < 1 || times > 3) return null;
        out.shake = { strength: 'small', times };
    }

    return out;
}

export function sanitizeLightPulse(value: unknown): LightPulse | null {
    if (!isPlainObject(value)) return null;

    if (value.target !== 'eye') return null;

    const count = value.count;
    if (!isInt(count) || count < 1 || count > 3) return null;

    const intervalMs = value.intervalMs;
    if (!isInt(intervalMs) || intervalMs < 350) return null;

    const color = value.color;
    if (color !== 'warm' && color !== 'amber' && color !== 'warn') return null;

    const out: LightPulse = { target: 'eye', count, intervalMs, color };

    if ('at' in value) {
        const at = value.at;
        if (isPlainObject(at) && typeof at.cue === 'string') {
            out.at = { cue: at.cue };
        }
    }

    return out;
}

export function resolveActorTween(
    tweens: unknown,
    actor: string,
    sameNameIndex: number,
    sameNameCount: number,
): ActorTween | null {
    if (!isPlainObject(tweens)) return null;
    if (typeof actor !== 'string') return null;
    if (!isInt(sameNameIndex) || sameNameIndex < 0) return null;
    if (!isInt(sameNameCount) || sameNameCount < 1) return null;
    if (sameNameIndex >= sameNameCount) return null;

    if (sameNameCount === 1) {
        const raw = tweens[actor];
        if (raw !== undefined) return sanitizeActorTween(raw);
    }
    const raw = tweens[`${actor}#${sameNameIndex}`];
    return raw !== undefined ? sanitizeActorTween(raw) : null;
}

export function resolveActorPose(
    poses: unknown,
    actor: string,
    sameNameIndex: number,
    sameNameCount: number,
): ActorPoseOverride | null {
    if (!isPlainObject(poses) || typeof actor !== 'string') return null;
    if (!isInt(sameNameIndex) || sameNameIndex < 0 || !isInt(sameNameCount) || sameNameCount < 1) return null;
    if (sameNameIndex >= sameNameCount) return null;
    const raw = sameNameCount === 1 && poses[actor] !== undefined ? poses[actor] : poses[`${actor}#${sameNameIndex}`];
    if (!isPlainObject(raw)) return null;
    const out: ActorPoseOverride = {};
    if ('x' in raw) {
        if (!isFiniteNumber(raw.x) || raw.x < 0 || raw.x > 100) return null;
        out.x = raw.x;
    }
    if ('y' in raw) {
        if (!isFiniteNumber(raw.y) || raw.y < 0 || raw.y > 100) return null;
        out.y = raw.y;
    }
    if ('rotate' in raw) {
        if (!isFiniteNumber(raw.rotate) || raw.rotate < -180 || raw.rotate > 180) return null;
        out.rotate = raw.rotate;
    }
    return out;
}

export function buildActorMotionPlan(
    tweenValue: unknown,
    target: { x: number; y: number; rotate: number; flip: boolean },
    finalTransform: string,
    geometry: { layerWidth: number; layerHeight: number; targetLeft: number; targetTop: number },
    reducedMotion?: boolean,
    anchor: 'center' | 'top-left' = 'center',
): { durationMs: number; easing: string; keyframes: Array<{ transform: string; opacity: number }> } | null {
    if (reducedMotion) return null;

    const tween = sanitizeActorTween(tweenValue);
    if (!tween) return null;

    if (!isPlainObject(geometry)) return null;
    const layerWidth = geometry.layerWidth;
    const layerHeight = geometry.layerHeight;
    const targetLeft = geometry.targetLeft;
    const targetTop = geometry.targetTop;
    if (!isFiniteNumber(layerWidth) || layerWidth <= 0) return null;
    if (!isFiniteNumber(layerHeight) || layerHeight <= 0) return null;
    if (!isFiniteNumber(targetLeft)) return null;
    if (!isFiniteNumber(targetTop)) return null;

    if (!isPlainObject(target)) return null;
    if (!isFiniteNumber(target.x)) return null;
    if (!isFiniteNumber(target.y)) return null;
    if (!isFiniteNumber(target.rotate)) return null;
    if (typeof target.flip !== 'boolean') return null;

    if (typeof finalTransform !== 'string') return null;

    const fromX = (tween.from[0] / 100) * layerWidth;
    const fromY = (tween.from[1] / 100) * layerHeight;
    const deltaX = fromX - targetLeft;
    const deltaY = fromY - targetTop;
    const flip = target.flip ? 'scaleX(-1) ' : '';

    const origin = anchor === 'center' ? 'translate(-50%,-50%) ' : '';
    const initialTransform = `${origin}translate(${deltaX}px, ${deltaY}px) ${flip}rotate(${tween.from[2]}deg)`;

    return {
        durationMs: tween.durationMs,
        easing: EASE_CSS[tween.ease],
        keyframes: [
            { transform: initialTransform, opacity: 0 },
            { transform: finalTransform, opacity: 1 },
        ],
    };
}

export function cameraTransform(value: unknown): string {
    if (value === null || value === undefined) return CAMERA_IDENTITY;

    const cam = sanitizeCamera(value);
    if (!cam) return CAMERA_IDENTITY;

    const zoom = cam.zoom ?? 1;
    const pan = cam.pan ?? [0, 0];
    return `translate(${pan[0]}%, ${pan[1]}%) scale(${zoom})`;
}

export function buildShakePlan(
    cameraValue: unknown,
    targetTransform: string,
    reducedMotion?: boolean,
): { durationMs: number; keyframes: Array<{ transform: string; offset: number }> } | null {
    if (reducedMotion) return null;

    const cam = sanitizeCamera(cameraValue);
    if (!cam || !cam.shake) return null;

    const { times } = cam.shake;
    if (times < 1 || times > 3) return null;

    const durationMs = times * 120;
    const amp = 3;
    const keyframes: Array<{ transform: string; offset: number }> = [
        { transform: targetTransform, offset: 0 },
    ];

    const steps = times * 2;
    for (let i = 1; i <= steps; i++) {
        const offset = i / steps;
        if (i % 2 === 0) {
            keyframes.push({ transform: targetTransform, offset });
        } else {
            const shakeIndex = Math.floor((i - 1) / 2);
            const dx = shakeIndex % 2 === 0 ? amp : -amp;
            const dy = shakeIndex % 2 === 0 ? Math.round(amp * 0.6 * 10) / 10 : Math.round(-amp * 0.6 * 10) / 10;
            keyframes.push({
                transform: `translate(${dx}px, ${dy}px) ${targetTransform}`,
                offset,
            });
        }
    }

    return { durationMs, keyframes };
}

export function buildLightPulsePlan(
    value: unknown,
    reducedMotion?: boolean,
): { color: 'warm' | 'amber' | 'warn'; durationMs: number; keyframes: Array<{ opacity: number; offset: number }> } | null {
    const pulse = sanitizeLightPulse(value);
    if (!pulse) return null;

    if (reducedMotion) {
        return {
            color: pulse.color,
            durationMs: pulse.intervalMs,
            keyframes: [
                { opacity: 0.55, offset: 0 },
                { opacity: 0.85, offset: 0.5 },
                { opacity: 0.55, offset: 1 },
            ],
        };
    }

    const { count, intervalMs } = pulse;
    const durationMs = count * intervalMs;
    const keyframes: Array<{ opacity: number; offset: number }> = [{ opacity: 0.25, offset: 0 }];

    for (let i = 0; i < count; i++) {
        keyframes.push({ opacity: 1, offset: (i + 0.5) / count });
        keyframes.push({ opacity: 0.25, offset: (i + 1) / count });
    }

    return { color: pulse.color, durationMs, keyframes };
}
