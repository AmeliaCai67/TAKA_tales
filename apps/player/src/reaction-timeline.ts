export type EyePattern =
  | "single_pulse"
  | "double_pulse"
  | "soft_static"
  | "flicker_fast"
  | "warm_ring"
  | "crescent";

export type ReactionMotion =
  | "lean_back"
  | "lean_in"
  | "bob"
  | "shake"
  | "nod"
  | "hop"
  | "tilt_head";

export interface ReactionStep {
  readonly atMs: number;
  readonly durMs: number;
  readonly eyeColor: string;
  readonly eyePattern: EyePattern;
  readonly motion: ReactionMotion;
  readonly sfx: string;
}

export interface ReactionTimelinePlan {
  readonly steps: readonly ReactionStep[];
  readonly durationMs: number;
  readonly reducedMotion: boolean;
}

export const MIN_STEP_MS = 100;
export const MAX_STEP_MS = 1200;
export const MAX_TOTAL_MS = 1600;

const EYE_PATTERNS: ReadonlySet<string> = new Set<EyePattern>([
  "single_pulse",
  "double_pulse",
  "soft_static",
  "flicker_fast",
  "warm_ring",
  "crescent",
]);
const MOTIONS: ReadonlySet<string> = new Set<ReactionMotion>([
  "lean_back",
  "lean_in",
  "bob",
  "shake",
  "nod",
  "hop",
  "tilt_head",
]);
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

const FALLBACK_STEP: ReactionStep = Object.freeze({
  atMs: 0,
  durMs: 1200,
  eyeColor: "#FFE29A",
  eyePattern: "soft_static",
  motion: "lean_in",
  sfx: "none",
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeStep(value: unknown): ReactionStep | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!Number.isFinite(raw.atMs) || !Number.isFinite(raw.durMs)) return null;

  return {
    atMs: Math.max(0, Math.round(raw.atMs as number)),
    durMs: clamp(Math.round(raw.durMs as number), MIN_STEP_MS, MAX_STEP_MS),
    eyeColor: typeof raw.eyeColor === "string" && HEX_COLOR.test(raw.eyeColor)
      ? raw.eyeColor
      : FALLBACK_STEP.eyeColor,
    eyePattern: typeof raw.eyePattern === "string" && EYE_PATTERNS.has(raw.eyePattern)
      ? raw.eyePattern as EyePattern
      : FALLBACK_STEP.eyePattern,
    motion: typeof raw.motion === "string" && MOTIONS.has(raw.motion)
      ? raw.motion as ReactionMotion
      : FALLBACK_STEP.motion,
    sfx: typeof raw.sfx === "string" ? raw.sfx : "none",
  };
}

/** Normalize untrusted steps into a frozen, time-ordered timeline anchored at 0. */
export function normalizeReactionSteps(value: unknown): readonly ReactionStep[] {
  const steps = Array.isArray(value)
    ? value.map(normalizeStep).filter((step): step is ReactionStep => step !== null)
    : [];
  if (steps.length === 0) return Object.freeze([FALLBACK_STEP]);

  steps.sort((left, right) => left.atMs - right.atMs);
  const shift = steps[0].atMs;
  return Object.freeze(
    steps.map((step) => Object.freeze({ ...step, atMs: Math.max(0, step.atMs - shift) })),
  );
}

export function timelineSpan(steps: readonly ReactionStep[]): number {
  if (steps.length === 0) return FALLBACK_STEP.durMs;
  return Math.max(...steps.map((step) => step.atMs + step.durMs));
}

/**
 * Plan a two-step contrast timeline. Reduced motion collapses it to one gentle,
 * silent step while keeping the reaction's total visible duration.
 */
export function planReactionTimeline(
  steps: unknown,
  options: { durationMs?: number; reducedMotion?: boolean } = {},
): ReactionTimelinePlan {
  const normalized = normalizeReactionSteps(steps);
  const span = timelineSpan(normalized);
  const requested = Number.isFinite(options.durationMs)
    ? Math.round(options.durationMs as number)
    : span;
  const durationMs = clamp(Math.max(span, requested), MIN_STEP_MS, MAX_TOTAL_MS);

  if (options.reducedMotion) {
    const first = normalized[0];
    return Object.freeze({
      durationMs,
      reducedMotion: true,
      steps: Object.freeze([
        Object.freeze({
          atMs: 0,
          durMs: Math.min(durationMs, MAX_STEP_MS),
          eyeColor: first.eyeColor,
          eyePattern: "soft_static" as const,
          motion: "lean_in" as const,
          sfx: "none",
        }),
      ]),
    });
  }

  return Object.freeze({ steps: normalized, durationMs, reducedMotion: false });
}
