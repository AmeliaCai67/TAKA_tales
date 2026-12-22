import { pack } from './pack';
import {
    CAMERA_IDENTITY,
    buildShakePlan,
    cameraTransform,
    sanitizeCamera,
    stageMotionEnabled,
    stageReducedMotion,
} from './stage-motion';
import { STAGE_PARALLAX } from './stage-environment';
import { resolveLandscapePage, resolveLandscapeScene } from './landscape-presentation';
import type { CameraDirection, Scene } from './story';

export const AMBIENT_CAMERA: CameraDirection = {
    zoom: 1.022,
    pan: [0.2, -0.15],
    durationMs: 5000,
};
export const AMBIENT_EASING = 'cubic-bezier(0.25, 0.1, 0.25, 1)';

type LayerCollection = Partial<Record<keyof typeof STAGE_PARALLAX, HTMLElement | HTMLElement[]>>;

const cameraRegistry = new WeakMap<HTMLElement, StageCameraRig>();

export function stageCameraFor(host: HTMLElement): StageCameraRig | undefined {
    const stage = host.closest<HTMLElement>('.page-scene, .portrait-art');
    return stage ? cameraRegistry.get(stage) : undefined;
}

export function stageParallaxTransform(value: unknown, factor: number): string {
    const camera = sanitizeCamera(value);
    const zoom = camera?.zoom ?? 1;
    const pan = camera?.pan ?? [0, 0];
    const depth = factor - 1;
    const x = Math.round(pan[0] * depth * 1000) / 1000;
    const y = Math.round(pan[1] * depth * 1000) / 1000;
    const scale = Math.round((1 + (zoom - 1) * depth) * 100000) / 100000;
    return `translate(${x}%, ${y}%) scale(${scale})`;
}

export function resolveBookCamera(scene: Scene, key: string, pageId?: string): CameraDirection | undefined {
    if (scene.book?.camera) return scene.book.camera;
    const resolution = resolveLandscapeScene(pack(), scene, key);
    const resolvedPageId = pageId ?? resolution.pageIds[0];
    return resolvedPageId ? resolveLandscapePage(resolution, resolvedPageId)?.camera : undefined;
}

export function cameraDurationMs(value: unknown): number {
    const camera = sanitizeCamera(value);
    if (!camera) return 300;
    if (camera.shake) return camera.durationMs;
    if ((camera.zoom !== undefined || camera.pan !== undefined) && camera.durationMs < 1500) return 1800;
    return camera.durationMs;
}

export class StageCameraRig {
    private animation: Animation | null = null;
    private epoch = 0;
    private target: string = CAMERA_IDENTITY;
    private follow: [number, number] = [0, 0];

    constructor(
        private readonly cameraLayer: HTMLElement,
        private readonly layers: LayerCollection,
        private readonly enabled = stageMotionEnabled(),
    ) {
        cameraLayer.classList.add('stage-camera');
        if (cameraLayer.parentElement) cameraRegistry.set(cameraLayer.parentElement, this);
    }

    private syncTransform(): void {
        this.cameraLayer.style.transform = `${this.target} translate(${this.follow[0]}%, ${this.follow[1]}%)`;
    }

    private syncLayers(value: CameraDirection | undefined): void {
        for (const [name, factor] of Object.entries(STAGE_PARALLAX)) {
            const elements = this.layers[name as keyof typeof STAGE_PARALLAX];
            if (!elements) continue;
            for (const element of Array.isArray(elements) ? elements : [elements]) {
                element.style.transform = stageParallaxTransform(value, factor);
            }
        }
    }

    cancel(): void {
        const animation = this.animation;
        if (animation) {
            try {
                animation.commitStyles();
                const computed = getComputedStyle(this.cameraLayer).transform;
                if (computed && computed !== 'none') this.target = computed;
            } catch { /* commitStyles is not available in every engine */ }
            animation.cancel();
            this.animation = null;
        }
        this.epoch++;
    }

    reset(): void {
        this.apply({ durationMs: 1200 }, { ambient: false });
    }

    apply(value: CameraDirection | undefined, options: { immediate?: boolean; ambient?: boolean } = {}): void {
        const reduced = stageReducedMotion();
        const ambient = !value && (options.ambient ?? false) && this.enabled && !reduced;
        const effective = this.enabled ? (value ?? (ambient ? AMBIENT_CAMERA : undefined)) : undefined;
        const target = cameraTransform(effective);
        const computed = getComputedStyle(this.cameraLayer).transform;
        const hasComputedFrame = !!computed && computed !== 'none';
        const from = hasComputedFrame ? computed : target;
        if (hasComputedFrame && this.target === target) {
            this.cancel();
            this.target = target;
            this.syncLayers(effective);
            this.syncTransform();
            return;
        }
        this.cancel();
        const mine = this.epoch;
        this.target = target;
        this.syncLayers(effective);
        this.cameraLayer.style.transform = from;

        if (options.immediate || reduced || !this.enabled || (target === CAMERA_IDENTITY && !effective)) {
            this.syncTransform();
            return;
        }

        const base = this.cameraLayer.animate([{ transform: from }, { transform: target }], {
            duration: cameraDurationMs(effective),
            easing: effective === AMBIENT_CAMERA ? AMBIENT_EASING : 'ease-in-out',
        });
        this.animation = base;
        void base.finished.then(() => {
            if (mine !== this.epoch || this.animation !== base) return;
            this.target = target;
            this.syncTransform();
            base.cancel();
            const shake = buildShakePlan(effective, target, reduced);
            if (!shake) { this.animation = null; return; }
            const shaking = this.cameraLayer.animate(shake.keyframes, {
                duration: shake.durationMs,
                easing: 'linear',
            });
            this.animation = shaking;
            return shaking.finished.then(() => {
                if (mine !== this.epoch || this.animation !== shaking) return;
                this.target = target;
                this.syncTransform();
                shaking.cancel();
                this.animation = null;
            });
        }).catch(() => {});
    }

    setFollow(x: number, y: number): void {
        const clamp = (value: number) => Math.max(-1.2, Math.min(1.2, value));
        this.follow = [clamp(x), clamp(y)];
        this.syncTransform();
    }

    clearFollow(): void {
        this.setFollow(0, 0);
    }

    destroy(): void {
        this.cancel();
    }
}
