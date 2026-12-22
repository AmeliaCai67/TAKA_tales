import { test } from "node:test";
import assert from "node:assert/strict";
import { GestureArbiter, TapGuideCounter } from "./taka-gesture-machine.ts";

test("9px 内位移、379ms 抬起 = tap", () => {
    const gesture = new GestureArbiter();
    assert.deepEqual(gesture.down(0, 100, 100, 1), { type: "pending", pointerId: 1 });
    const moved = gesture.move(120, 109, 100, 1);
    assert.equal(moved.type, "move");
    const up = gesture.up(379, 109, 100, 1);
    assert.equal(up.type, "tap");
    if (up.type === "tap") assert.equal(Math.round(up.durationMs), 379);
    assert.equal(gesture.state, "idle");
});

test("381ms 到时未抬起 = longpress，抬起 = end-longpress", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 0, 0, 7);
    assert.equal(gesture.tick(379).type, "none");
    assert.equal(gesture.tick(381).type, "longpress");
    assert.equal(gesture.state, "longpress");
    const up = gesture.up(400, 0, 0, 7);
    assert.equal(up.type, "end-longpress");
    assert.equal(gesture.state, "idle");
});

test("11px 位移 = drag，之后满 380ms 也不会进入 longpress", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 10, 10, 1);
    const moved = gesture.move(50, 21, 10, 1);
    assert.equal(moved.type, "drag");
    if (moved.type === "drag") {
        assert.equal(moved.entered, true);
        assert.equal(moved.from, "pending");
    }
    assert.equal(gesture.tick(500).type, "none");
    assert.equal(gesture.state, "dragging");
    assert.equal(gesture.up(600, 21, 10, 1).type, "end-drag");
});

test("长按中移动 >10px 转 drag，长按不再继续", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 50, 50, 3);
    assert.equal(gesture.tick(380).type, "longpress");
    const moved = gesture.move(420, 61, 50, 3);
    assert.equal(moved.type, "drag");
    if (moved.type === "drag") {
        assert.equal(moved.entered, true);
        assert.equal(moved.from, "longpress");
    }
    assert.equal(gesture.state, "dragging");
    assert.equal(gesture.tick(900).type, "none");
    assert.equal(gesture.up(950, 61, 50, 3).type, "end-drag");
});

test("多指与重复 down 不串状态；非 owner 事件被忽略", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 0, 0, 1);
    assert.equal(gesture.down(10, 30, 30, 2).type, "ignored");
    assert.equal(gesture.owner, 1);
    assert.equal(gesture.move(20, 30, 30, 2).type, "ignored");
    assert.equal(gesture.up(30, 30, 30, 2).type, "ignored");
    assert.equal(gesture.state, "pending");
    assert.equal(gesture.move(40, 0, 0, 1).type, "move");
    assert.equal(gesture.up(50, 0, 0, 1).type, "tap");
});

test("cancel 复位后可以重新开始，旧指针不再影响状态", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 0, 0, 5);
    const cancelled = gesture.cancel("overlay", 5);
    assert.equal(cancelled.type, "cancel");
    assert.equal(gesture.state, "idle");
    assert.equal(gesture.owner, null);
    assert.equal(gesture.move(10, 20, 0, 5).type, "ignored");
    assert.equal(gesture.down(20, 0, 0, 6).type, "pending");
    assert.equal(gesture.owner, 6);
});

test("未跑 tick 但抬手已过 380ms：按 end-longpress 结算，不误判 tap", () => {
    const gesture = new GestureArbiter();
    gesture.down(0, 0, 0, 1);
    assert.equal(gesture.up(381, 0, 0, 1).type, "end-longpress");
});

test("阈值/时长可注入", () => {
    const gesture = new GestureArbiter({ moveThreshold: 4, longPressMs: 200 });
    gesture.down(0, 0, 0, 1);
    assert.equal(gesture.move(10, 5, 0, 1).type, "drag");
    const hold = new GestureArbiter({ moveThreshold: 4, longPressMs: 200 });
    hold.down(0, 0, 0, 1);
    assert.equal(hold.tick(200).type, "longpress");
});

test("引导计数只对前 3 次轻戳返回 true，并按 key 持久化", () => {
    const data = new Map<string, string>();
    const store = {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => { data.set(key, value); },
    };
    const counter = new TapGuideCounter(store, "child:1");
    assert.deepEqual(
        [counter.recordTap(), counter.recordTap(), counter.recordTap(), counter.recordTap()],
        [true, true, true, false],
    );
    assert.equal(counter.count, 3);
    assert.equal(counter.exhausted, true);
    assert.equal(new TapGuideCounter(store, "child:1").exhausted, true);
    assert.equal(new TapGuideCounter(store, "guest:local").recordTap(), true);
});
