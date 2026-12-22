import { pack } from './pack';
import { loadActor } from './scene-host';
import { uiV2Enabled } from './ui-v2';
import type { Scene } from './story';

export type StageEnvironment = Scene['environment'] | 'neutral';

export const STAGE_PARALLAX = {
    bg: 0.25,
    fx: 0.5,
    actors: 1,
    foreground: 1.35,
} as const;

export function sceneEnvironment(scene: Scene): StageEnvironment {
    return scene.environment ?? pack().environment ?? 'neutral';
}

export function landscapeTakaSize(size?: number): number {
    const base = size === undefined ? 46 : Math.max(18, Math.min(62, size * 1.35));
    if (!uiV2Enabled()) return base;
    return Math.min(68, Math.round(base * 1.18));
}

export function applyStageEnvironment(host: HTMLElement, scene: Scene): StageEnvironment {
    const environment = sceneEnvironment(scene);
    host.dataset.environment = environment;
    host.classList.toggle('underwater', environment === 'underwater');
    host.classList.toggle('surface', environment === 'surface');
    return environment;
}

export function createStageEnvironment(host: HTMLElement): { fx: HTMLElement; foreground: HTMLElement } {
    const fx = document.createElement('div');
    fx.className = 'stage-fx';
    fx.dataset.stageLayer = 'fx';
    fx.setAttribute('aria-hidden', 'true');
    const glow = document.createElement('div');
    glow.className = 'stage-surface-glow';
    const caustics = document.createElement('div');
    caustics.className = 'stage-caustics';
    const dust = document.createElement('div');
    dust.className = 'stage-dust';
    for (let i = 0; i < 5; i++) dust.append(document.createElement('i'));
    fx.append(glow, caustics, dust);

    const foreground = document.createElement('div');
    foreground.className = 'stage-foreground';
    foreground.dataset.stageLayer = 'foreground';
    foreground.setAttribute('aria-hidden', 'true');
    for (const [actor, side] of [['coral-cluster', 'left'], ['coral-cluster-right', 'right']]) {
        const plant = document.createElement('span');
        plant.className = `environment-coral ${side}`;
        foreground.append(plant);
        void loadActor(actor).then(svg => { if (svg && host.isConnected) plant.innerHTML = svg; });
    }
    return { fx, foreground };
}
