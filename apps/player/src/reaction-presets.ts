import registry from '../../../packages/story-schema/reaction-presets.json';
import type { InteractionSound } from './mechanics/interaction-audio';
import type { EyePattern, ReactionMotion, ReactionStep } from './reaction-timeline';

export type ReactionSfx = InteractionSound | 'none';

export interface ResolvedReactionPreset {
  presetId: string;
  animationId: string;
  tier: 'big' | 'gentle';
  takaEmotion: 'happy' | 'curious' | 'calm' | 'surprised';
  eyeColor: string;
  eyePattern: EyePattern;
  sfx: ReactionSfx;
  vfx: 'notes' | 'sparkles' | 'none';
  durationMs: number;
  steps: readonly ReactionStep[];
}

interface RegistryStep {
  atMs: number;
  durMs: number;
  eyeColor: string;
  eyePattern: EyePattern;
  motion: ReactionMotion;
  sfx: ReactionSfx;
}

interface RegistryPreset {
  animationId: string;
  tier: 'big' | 'gentle';
  takaEmotion: 'happy' | 'curious' | 'calm' | 'surprised';
  vfx: 'notes' | 'sparkles' | 'none';
  durationMs: number;
  cue: string;
  steps: RegistryStep[];
}

const presets = registry.presets as unknown as Record<string, RegistryPreset>;
Object.freeze(presets);
for (const preset of Object.values(presets)) {
  for (const step of preset.steps) Object.freeze(step);
  Object.freeze(preset.steps);
  Object.freeze(preset);
}

export function isReactionPresetId(value: unknown): value is string {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(presets, value);
}

export function resolveReactionPreset(value: unknown): ResolvedReactionPreset | null {
  if (!isReactionPresetId(value)) return null;
  const source = presets[value];
  if (!source.steps.length) return null;
  const steps = Object.freeze(source.steps.map((step) => Object.freeze({ ...step })));
  const first = steps[0];
  return Object.freeze({
    presetId: value,
    animationId: source.animationId,
    tier: source.tier,
    takaEmotion: source.takaEmotion,
    eyeColor: first.eyeColor,
    eyePattern: first.eyePattern,
    sfx: first.sfx,
    vfx: source.vfx,
    durationMs: source.durationMs,
    steps,
  });
}

export function reactionPresetsEnabled(): boolean {
  try {
    const param = new URLSearchParams(globalThis.location.search).get('taka_reaction_presets');
    if (param === '0' || param === '1') {
      try { localStorage.setItem('taka_reaction_presets', param); } catch { /* URL decision still stands */ }
      return param !== '0';
    }
    return localStorage.getItem('taka_reaction_presets') !== '0';
  } catch {
    return true;
  }
}
