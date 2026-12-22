import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STEP_MS,
  MAX_TOTAL_MS,
  planReactionTimeline,
  timelineSpan,
  type ReactionStep,
} from "./reaction-timeline.ts";

function step(overrides: Partial<ReactionStep> = {}): ReactionStep {
  return {
    atMs: 0,
    durMs: 300,
    eyeColor: "#9EDCF0",
    eyePattern: "flicker_fast",
    motion: "lean_back",
    sfx: "scan",
    ...overrides,
  };
}

test("two-step contrast keeps atMs/durMs and derives the total span", () => {
  const steps = [
    step({ atMs: 0, durMs: 300 }),
    step({ atMs: 300, durMs: 500, eyeColor: "#FFE29A", eyePattern: "warm_ring", motion: "lean_in", sfx: "bell" }),
  ];
  const plan = planReactionTimeline(steps, { durationMs: 800 });

  assert.equal(plan.reducedMotion, false);
  assert.equal(plan.durationMs, 800);
  assert.deepEqual(plan.steps.map(({ atMs, durMs }) => [atMs, durMs]), [[0, 300], [300, 500]]);
  assert.equal(plan.steps[1].motion, "lean_in");
  assert.equal(plan.steps[1].eyePattern, "warm_ring");
  assert.equal(plan.steps[1].sfx, "bell");
  assert.equal(timelineSpan(plan.steps), 800);
});

test("timeline total falls back to the last step end and never exceeds the hard cap", () => {
  const steps = [
    step({ atMs: 0, durMs: MAX_STEP_MS }),
    step({ atMs: 1000, durMs: MAX_STEP_MS }),
  ];
  const plan = planReactionTimeline(steps);

  assert.equal(timelineSpan(plan.steps), 2200);
  assert.equal(plan.durationMs, MAX_TOTAL_MS);
});

test("reduced motion collapses a two-step plan into one gentle silent step", () => {
  const steps = [
    step({ atMs: 0, durMs: 300, eyeColor: "#9EDCF0", motion: "lean_back", sfx: "scan" }),
    step({ atMs: 300, durMs: 500, eyeColor: "#FFE29A", motion: "lean_in", sfx: "bell" }),
  ];
  const plan = planReactionTimeline(steps, { durationMs: 800, reducedMotion: true });

  assert.equal(plan.reducedMotion, true);
  assert.equal(plan.durationMs, 800);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].atMs, 0);
  assert.equal(plan.steps[0].durMs, 800);
  assert.equal(plan.steps[0].motion, "lean_in");
  assert.equal(plan.steps[0].eyePattern, "soft_static");
  assert.equal(plan.steps[0].sfx, "none");
  assert.equal(plan.steps[0].eyeColor, "#9EDCF0");
});

test("unsorted steps are normalized to start at 0 and keep monotonic order", () => {
  const plan = planReactionTimeline([
    step({ atMs: 400, durMs: 500 }),
    step({ atMs: 0, durMs: 400 }),
  ]);

  assert.deepEqual(plan.steps.map(({ atMs }) => atMs), [0, 400]);
  assert.equal(plan.durationMs, 900);
});

test("invalid steps are dropped and bad values fall back to safe defaults", () => {
  const plan = planReactionTimeline([
    null,
    "nope",
    { atMs: Number.NaN, durMs: 300 },
    step({ atMs: 0, durMs: 10, eyeColor: "red", eyePattern: "neon" as never, motion: "spin" as never, sfx: 7 as never }),
  ]);

  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].durMs, 100);
  assert.equal(plan.steps[0].eyeColor, "#FFE29A");
  assert.equal(plan.steps[0].eyePattern, "soft_static");
  assert.equal(plan.steps[0].motion, "lean_in");
  assert.equal(plan.steps[0].sfx, "none");
});

test("non-array input yields a single safe step instead of throwing", () => {
  for (const value of [undefined, null, "steps", 42, {}]) {
    const plan = planReactionTimeline(value);
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0].motion, "lean_in");
    assert.equal(plan.durationMs, 1200);
  }
});

test("plan and steps are frozen snapshots", () => {
  const plan = planReactionTimeline([step()]);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.steps), true);
  assert.equal(Object.isFrozen(plan.steps[0]), true);
  assert.throws(() => { (plan.steps[0] as { durMs: number }).durMs = 999; }, TypeError);
});
