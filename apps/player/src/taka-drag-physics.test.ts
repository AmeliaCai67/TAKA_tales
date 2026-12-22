import { test } from "node:test";
import assert from "node:assert/strict";
import {
    FOLLOW_SPRING,
    ShakeDetector,
    clampDrag,
    dragTilt,
    springSettled,
    stepSpring,
} from "./taka-drag-physics.ts";

test("clampDrag 把位移收进边界", () => {
    const bounds = { minX: -10, maxX: 10, minY: -5, maxY: 5 };
    assert.deepEqual(clampDrag(20, -20, bounds), { x: 10, y: -5 });
    assert.deepEqual(clampDrag(-3, 2, bounds), { x: -3, y: 2 });
});

test("dragTilt：左拖左倾（负）、右拖右倾（正）、并限幅", () => {
    assert.equal(dragTilt(0), 0);
    assert.ok(dragTilt(-55) < 0);
    assert.ok(dragTilt(55) > 0);
    assert.equal(dragTilt(10000), 7);
    assert.equal(dragTilt(-10000), -7);
});

test("stepSpring 朝目标收敛，巨大 dt 也不会炸开", () => {
    let state = { x: 0, y: 0, vx: 0, vy: 0 };
    for (let i = 0; i < 30; i += 1) state = stepSpring(state, { x: 100, y: 0 }, 16.7, FOLLOW_SPRING);
    assert.ok(Number.isFinite(state.x) && Number.isFinite(state.vx));
    assert.ok(state.x > 90 && state.x <= 110, `x 应贴近 100，实际 ${state.x}`);

    let wild = { x: 0, y: 0, vx: 0, vy: 0 };
    wild = stepSpring(wild, { x: 100, y: 100 }, 1_000_000, FOLLOW_SPRING);
    assert.ok(Number.isFinite(wild.x) && Number.isFinite(wild.y));
    assert.ok(Math.abs(wild.x) <= 100 && Math.abs(wild.y) <= 100);
});

test("springSettled 只有接近目标且速度足够小才停", () => {
    assert.equal(springSettled({ x: 0.1, y: -0.1, vx: 1, vy: -1 }, { x: 0, y: 0 }), true);
    assert.equal(springSettled({ x: 5, y: 0, vx: 0, vy: 0 }, { x: 0, y: 0 }), false);
    assert.equal(springSettled({ x: 0, y: 0, vx: 40, vy: 0 }, { x: 0, y: 0 }), false);
});

test("ShakeDetector：500ms 内左右来回 2 次触发", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 3 });
    assert.equal(shake.push(0, 0, 0), false);
    assert.equal(shake.push(50, 20, 0), false);
    assert.equal(shake.push(100, 0, 0), false);
    assert.equal(shake.push(150, 20, 0), true);
});

test("ShakeDetector：上下来回同样能触发", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 3 });
    shake.push(0, 0, 0);
    shake.push(50, 0, 20);
    shake.push(100, 0, 0);
    assert.equal(shake.push(150, 0, 20), true);
});

test("ShakeDetector：慢速来回（超过窗口）不触发", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 3 });
    shake.push(0, 0, 0);
    shake.push(600, 20, 0);
    shake.push(1200, 0, 0);
    assert.equal(shake.push(1800, 20, 0), false);
});

test("ShakeDetector：普通 L 形拖动（x、y 各反转一次）不误触发", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 3 });
    shake.push(0, 0, 0);
    shake.push(50, 20, 0);   // x +，y 不动
    shake.push(100, 20, 20); // y +
    shake.push(150, 0, 20);  // x -（第 1 次 x 反转）
    assert.equal(shake.push(200, 0, 0), false); // y -（第 1 次 y 反转）→ 都不足 2
});

test("ShakeDetector：小于 minStep 的抖动不计方向", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 4 });
    shake.push(0, 0, 0);
    shake.push(50, 2, 0);   // 2px < 4：忽略
    shake.push(100, -2, 0); // 净位移 -4：方向变负，但此前没有有效正方向
    assert.equal(shake.push(150, 2, 0), false);
});

test("ShakeDetector：触发后 reset，需要重新凑满", () => {
    const shake = new ShakeDetector({ windowMs: 500, reversals: 2, minStep: 3 });
    shake.push(0, 0, 0);
    shake.push(50, 20, 0);
    shake.push(100, 0, 0);
    assert.equal(shake.push(150, 20, 0), true);
    shake.push(200, 0, 0); // 只有一次反转
    assert.equal(shake.push(250, 20, 0), false);
});
