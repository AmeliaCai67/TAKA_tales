import type {
    ActorPoseOverride,
    ActorTween,
    BookActor,
    PortraitPagePresentation,
    PortraitScenePresentation,
    Scene,
    StoryPack,
} from './story';

export interface LandscapeSceneResolution {
    hasLandscape: boolean;
    hasPages: boolean;
    actors: BookActor[];
    portrait?: PortraitScenePresentation;
    landscape?: PortraitScenePresentation;
    pageIds: string[];
}

export function mergeLandscapeActors(base: readonly BookActor[], overrides: readonly BookActor[] = []): BookActor[] {
    const merged = base.map(actor => ({ ...actor }));
    const indexes = new Map<string, number>();
    for (const override of overrides) {
        const index = indexes.get(override.actor) ?? 0;
        indexes.set(override.actor, index + 1);
        const sameName = merged.filter(actor => actor.actor === override.actor);
        if (index < sameName.length) Object.assign(sameName[index], override);
        else merged.push({ ...override });
    }
    return merged;
}

export function resolveLandscapeScene(
    story: Pick<StoryPack, 'presentation'>,
    scene: Scene,
    key: string,
): LandscapeSceneResolution {
    const portrait = story.presentation?.portrait?.scenes?.[key];
    const landscape = story.presentation?.landscape?.scenes?.[key];
    const hasLandscape = !!landscape;
    const baseActors = portrait?.actors ?? scene.book?.actors ?? [];
    return {
        hasLandscape,
        hasPages: !!(portrait?.pages || landscape?.pages),
        actors: hasLandscape ? mergeLandscapeActors(baseActors, landscape?.actors) : [...(scene.book?.actors ?? [])],
        portrait,
        landscape,
        pageIds: [...new Set([...Object.keys(portrait?.pages ?? {}), ...Object.keys(landscape?.pages ?? {})])],
    };
}

function mergeActorTweens(
    portrait?: Record<string, ActorTween>,
    landscape?: Record<string, ActorTween>,
): Record<string, ActorTween> | undefined {
    if (!portrait && !landscape) return undefined;
    const merged: Record<string, ActorTween> = { ...portrait };
    for (const [key, tween] of Object.entries(landscape ?? {})) {
        merged[key] = { ...portrait?.[key], ...tween };
    }
    return merged;
}

function mergeActorPoses(
    portrait?: Record<string, ActorPoseOverride>,
    landscape?: Record<string, ActorPoseOverride>,
): Record<string, ActorPoseOverride> | undefined {
    if (!portrait && !landscape) return undefined;
    const merged: Record<string, ActorPoseOverride> = { ...portrait };
    for (const [key, pose] of Object.entries(landscape ?? {})) merged[key] = { ...portrait?.[key], ...pose };
    return merged;
}

export function resolveLandscapePage(
    resolution: LandscapeSceneResolution,
    pageId: string,
): PortraitPagePresentation | undefined {
    const portrait = resolution.portrait?.pages?.[pageId];
    const landscape = resolution.landscape?.pages?.[pageId];
    if (!portrait && !landscape) return undefined;
    const actorTweens = mergeActorTweens(portrait?.actorTweens, landscape?.actorTweens);
    const actorPoses = mergeActorPoses(portrait?.actorPoses, landscape?.actorPoses);
    return {
        ...portrait,
        ...landscape,
        ...(actorTweens ? { actorTweens } : {}),
        ...(actorPoses ? { actorPoses } : {}),
    };
}
