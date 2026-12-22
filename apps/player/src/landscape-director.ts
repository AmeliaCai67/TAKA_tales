import { landscapeTakaSize } from './stage-environment';
import { resolveLandscapePage, type LandscapeSceneResolution } from './landscape-presentation';
import {
    buildActorMotionPlan,
    buildLightPulsePlan,
    resolveActorPose,
    resolveActorTween,
    stageMotionEnabled,
    stageReducedMotion,
} from './stage-motion';
import type { BookActor, PortraitPagePresentation, Scene } from './story';

export class LandscapeDirector {
    private readonly enteredActors = new Set<string>();
    private readonly actorAnimations = new Map<HTMLElement, { animation: Animation; finalTransform: string }>();
    private lightAnimation: Animation | null = null;
    private lightFigure: HTMLElement | null = null;
    private lastPageId: string | null = null;
    private motionEpoch = 0;

    constructor(
        private readonly host: HTMLElement,
        private readonly actorLayer: HTMLElement,
        private readonly taka: HTMLElement,
        private readonly scene: Scene,
        private readonly resolution: LandscapeSceneResolution,
        private readonly enabled = stageMotionEnabled(),
    ) {
        host.dataset.stageMotion = enabled ? '1' : '0';
    }

    private actorTransform(def: BookActor): string {
        return [def.flip ? 'scaleX(-1)' : '', def.rotate ? `rotate(${def.rotate}deg)` : '']
            .filter(Boolean).join(' ');
    }

    private cancelActor(el: HTMLElement): void {
        const active = this.actorAnimations.get(el);
        if (!active) return;
        this.actorAnimations.delete(el);
        active.animation.cancel();
        el.style.transform = active.finalTransform;
        el.style.opacity = '1';
        delete el.dataset.stageTween;
    }

    private cancelLight(): void {
        this.lightAnimation?.cancel();
        this.lightAnimation = null;
        if (this.lightFigure) delete this.lightFigure.dataset.stageLightPulse;
        this.lightFigure = null;
    }

    private setEffect(effect: PortraitPagePresentation['effect']): void {
        this.host.classList.remove('greeting');
        if (effect === 'greeting') {
            void this.host.offsetWidth;
            this.host.classList.add('greeting');
        }
        this.host.classList.toggle('sleeping', effect === 'sleeping');
        this.host.classList.toggle('cleaning', effect === 'cleaning');
    }

    private applyTaka(pres: PortraitPagePresentation | undefined): void {
        const base = this.scene.book?.taka ?? {};
        const pose = pres?.taka;
        this.taka.style.left = `${pose?.[0] ?? base.x ?? 14}%`;
        this.taka.style.top = `${pose?.[1] ?? base.y ?? 34}%`;
        this.taka.style.width = `${landscapeTakaSize(pres?.takaSize ?? base.size)}%`;
        const svg = this.taka.querySelector('svg');
        if (svg) svg.style.transform = pose?.[2] ? `rotate(${pose[2]}deg)` : (base.rotate ? `rotate(${base.rotate}deg)` : '');
    }

    private showActor(
        el: HTMLElement,
        def: BookActor,
        slot: string,
        sameNameIndex: number,
        visible: boolean,
        pres: PortraitPagePresentation | undefined,
        restore: boolean,
        mine: number,
    ): boolean {
        this.cancelActor(el);
        el.style.left = `${def.x}%`;
        el.style.top = `${def.y}%`;
        el.dataset.visible = visible ? 'true' : 'false';
        if (!visible) return false;
        const finalTransform = this.actorTransform(def);
        el.style.transform = finalTransform;
        el.style.opacity = '1';
        const first = !this.enteredActors.has(slot);
        this.enteredActors.add(slot);
        el.dataset.stageEntered = 'true';
        if (!this.resolution.hasLandscape || !this.enabled || !first || restore) return first;
        const sameNameCount = this.resolution.actors.filter(actor => actor.actor === def.actor).length;
        const tween = resolveActorTween(pres?.actorTweens, def.actor, sameNameIndex, sameNameCount);
        if (!tween) return first;
        const plan = buildActorMotionPlan(tween, {
            x: def.x, y: def.y, rotate: def.rotate ?? 0, flip: !!def.flip,
        }, finalTransform, {
            layerWidth: this.actorLayer.clientWidth,
            layerHeight: this.actorLayer.clientHeight,
            targetLeft: this.actorLayer.clientWidth * def.x / 100,
            targetTop: this.actorLayer.clientHeight * def.y / 100,
        }, stageReducedMotion(), 'top-left');
        if (!plan) return first;
        el.dataset.stageTween = tween.ease;
        const animation = el.animate(plan.keyframes, { duration: plan.durationMs, easing: plan.easing });
        this.actorAnimations.set(el, { animation, finalTransform });
        void animation.finished.then(() => {
            if (mine !== this.motionEpoch || this.actorAnimations.get(el)?.animation !== animation) return;
            this.cancelActor(el);
        }).catch(() => {});
        return first;
    }

    private applyLight(pres: PortraitPagePresentation | undefined, restore: boolean, mine: number): void {
        if (!this.enabled || restore) return;
        const plan = buildLightPulsePlan(pres?.lightPulse, stageReducedMotion());
        if (!plan) return;
        const eye = this.taka.querySelector('.eyeGlow');
        if (!eye) return;
        this.taka.dataset.stageLightPulse = plan.color;
        this.lightFigure = this.taka;
        const animation = eye.animate(plan.keyframes, { duration: plan.durationMs, easing: 'ease-in-out' });
        this.lightAnimation = animation;
        void animation.finished.then(() => {
            if (mine !== this.motionEpoch || this.lightAnimation !== animation) return;
            this.cancelLight();
        }).catch(() => {});
    }

    apply(pageId: string, restore = false): { newActor: boolean } {
        if (this.lastPageId === pageId) return { newActor: false };
        this.lastPageId = pageId;
        this.motionEpoch++;
        const mine = this.motionEpoch;
        for (const el of this.actorAnimations.keys()) this.cancelActor(el);
        this.cancelLight();
        const pres = resolveLandscapePage(this.resolution, pageId);
        this.setEffect(pres?.effect);
        if (this.resolution.hasLandscape) this.applyTaka(pres);
        const show = new Set(pres?.show ?? (this.resolution.hasPages ? [] : this.resolution.actors.map(actor => actor.actor)));
        const elements = new Map([...this.actorLayer.querySelectorAll<HTMLElement>('.scene-actor[data-actor-slot]')]
            .map(el => [el.dataset.actorSlot, el]));
        let newActor = false;
        for (const [index, def] of this.resolution.actors.entries()) {
            const slot = `${def.actor}:${index}`;
            const el = elements.get(slot);
            const sameName = this.resolution.actors.filter(actor => actor.actor === def.actor);
            const pose = resolveActorPose(pres?.actorPoses, def.actor, sameName.indexOf(def), sameName.length);
            if (el) newActor = this.showActor(el, { ...def, ...pose }, slot, sameName.indexOf(def), show.has(def.actor), pres, restore, mine) || newActor;
        }
        this.applyLight(pres, restore, mine);
        return { newActor };
    }

    destroy(): void {
        this.motionEpoch++;
        for (const el of this.actorAnimations.keys()) this.cancelActor(el);
        this.cancelLight();
    }
}
