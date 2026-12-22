import { stageReducedMotion } from './stage-motion';
import type { StageCameraRig } from './stage-camera';

export const MAX_DRAG_TILT = 7;

export function dragTiltForVelocity(pixelsPerMs: number): number {
    if (!Number.isFinite(pixelsPerMs)) return 0;
    return Math.max(-MAX_DRAG_TILT, Math.min(MAX_DRAG_TILT, pixelsPerMs * 9));
}

export function dampingFactor(dtSeconds: number, rate = 14): number {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return 0;
    return 1 - Math.exp(-Math.min(dtSeconds, 0.1) * rate);
}

export class DampedValue {
    value = 0;
    target = 0;

    step(dtSeconds: number): number {
        this.value += (this.target - this.value) * dampingFactor(dtSeconds);
        if (Math.abs(this.value - this.target) < 0.002) this.value = this.target;
        return this.value;
    }
}

interface DragMotionOptions {
    camera?: StageCameraRig;
    follow?: boolean;
    translateTarget?: HTMLElement;
}

export function createDragMotion(element: HTMLElement, options: DragMotionOptions = {}) {
    const tilt = new DampedValue();
    const followX = new DampedValue();
    const followY = new DampedValue();
    const translateX = new DampedValue();
    const translateY = new DampedValue();
    let frame = 0;
    let previousFrame = 0;
    let lastX = 0;
    let lastTime = 0;
    let startX = 0;
    let startY = 0;
    let width = 1;
    let height = 1;
    let dragging = false;

    const tick = (now: number) => {
        const dt = previousFrame ? Math.min(0.05, (now - previousFrame) / 1000) : 1 / 60;
        previousFrame = now;
        if (stageReducedMotion()) tilt.target = 0;
        else if (dragging && now - lastTime > 70) tilt.target = 0;
        if (!dragging) {
            followX.target = 0;
            followY.target = 0;
            translateX.target = 0;
            translateY.target = 0;
        }
        const angle = tilt.step(dt);
        const x = followX.step(dt);
        const y = followY.step(dt);
        const tx = translateX.step(dt);
        const ty = translateY.step(dt);
        element.style.setProperty('--drag-tilt', `${angle.toFixed(3)}deg`);
        options.translateTarget?.style.setProperty('--drag-tilt', `${angle.toFixed(3)}deg`);
        options.camera?.setFollow(x, y);
        if (options.translateTarget) options.translateTarget.style.translate = `${tx}px ${ty}px`;
        const moving = Math.abs(tilt.value - tilt.target) > 0
            || Math.abs(followX.value - followX.target) > 0
            || Math.abs(followY.value - followY.target) > 0
            || Math.abs(translateX.value - translateX.target) > 0
            || Math.abs(translateY.value - translateY.target) > 0;
        if (dragging || moving) frame = requestAnimationFrame(tick);
        else {
            frame = 0;
            previousFrame = 0;
            element.style.setProperty('--drag-tilt', '0deg');
            options.camera?.clearFollow();
            if (options.translateTarget) {
                options.translateTarget.style.translate = '0px 0px';
                options.translateTarget.style.setProperty('--drag-tilt', '0deg');
            }
        }
    };

    const ensureFrame = () => {
        if (!frame) frame = requestAnimationFrame(tick);
    };

    return {
        start(x: number, y: number, time: number, bounds?: { width: number; height: number }) {
            lastX = startX = x;
            startY = y;
            lastTime = time;
            width = Math.max(1, bounds?.width ?? 1);
            height = Math.max(1, bounds?.height ?? 1);
            dragging = true;
            ensureFrame();
        },
        move(x: number, y: number, time: number) {
            if (!dragging) return;
            const elapsed = Math.max(8, time - lastTime);
            tilt.target = stageReducedMotion() ? 0 : dragTiltForVelocity((x - lastX) / elapsed);
            if (options.follow && !stageReducedMotion()) {
                followX.target = (x - startX) / width * 0.8;
                followY.target = (y - startY) / height * 0.5;
            }
            if (options.translateTarget && !stageReducedMotion()) {
                translateX.target = Math.max(-width * 0.18, Math.min(width * 0.18, x - startX));
                translateY.target = Math.max(-height * 0.18, Math.min(height * 0.18, y - startY));
            }
            lastX = x;
            lastTime = time;
            ensureFrame();
        },
        end() {
            dragging = false;
            tilt.target = 0;
            followX.target = 0;
            followY.target = 0;
            translateX.target = 0;
            translateY.target = 0;
            ensureFrame();
        },
        dispose() {
            dragging = false;
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            previousFrame = 0;
            tilt.value = tilt.target = 0;
            followX.value = followX.target = 0;
            followY.value = followY.target = 0;
            translateX.value = translateX.target = 0;
            translateY.value = translateY.target = 0;
            element.style.setProperty('--drag-tilt', '0deg');
            options.camera?.clearFollow();
            if (options.translateTarget) {
                options.translateTarget.style.translate = '0px 0px';
                options.translateTarget.style.setProperty('--drag-tilt', '0deg');
            }
        },
    };
}

export function createDampedPosition(update: (x: number, y: number) => void) {
    const x = new DampedValue();
    const y = new DampedValue();
    let frame = 0;
    let previous = 0;
    const tick = (now: number) => {
        const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 1 / 60;
        previous = now;
        const nextX = x.step(dt);
        const nextY = y.step(dt);
        update(nextX, nextY);
        if (x.value !== x.target || y.value !== y.target) frame = requestAnimationFrame(tick);
        else { frame = 0; previous = 0; }
    };
    const ensure = () => { if (!frame) frame = requestAnimationFrame(tick); };
    return {
        snap(nextX: number, nextY: number) {
            x.value = x.target = nextX;
            y.value = y.target = nextY;
            update(nextX, nextY);
        },
        setTarget(nextX: number, nextY: number) {
            x.target = nextX;
            y.target = nextY;
            ensure();
        },
        settle() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            previous = 0;
            x.value = x.target;
            y.value = y.target;
            update(x.value, y.value);
        },
        dispose() {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            previous = 0;
        },
    };
}
