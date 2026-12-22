import { test } from "node:test";
import assert from "node:assert/strict";
import { beginVoiceRecording, isVoiceRecording, onVoiceRecordingChange } from "./voice-recording.ts";

test("两条入口同时录音：只在 0↔1 广播，每个 token 只释放一次", () => {
    const seen: boolean[] = [];
    const off = onVoiceRecordingChange(active => seen.push(active));
    const slider = beginVoiceRecording();
    const longPress = beginVoiceRecording();
    assert.equal(isVoiceRecording(), true);
    slider();
    slider(); // 重复释放无效
    assert.equal(isVoiceRecording(), true);
    assert.deepEqual(seen, [true]);
    longPress();
    assert.equal(isVoiceRecording(), false);
    assert.deepEqual(seen, [true, false]);
    off();
});

test("解绑后不再收到广播", () => {
    let calls = 0;
    const off = onVoiceRecordingChange(() => { calls++; });
    off();
    const release = beginVoiceRecording();
    release();
    assert.equal(calls, 0);
});

test("单个订阅者抛错不影响其他订阅者与状态", () => {
    const seen: boolean[] = [];
    const offBad = onVoiceRecordingChange(() => { throw new Error("boom"); });
    const offGood = onVoiceRecordingChange(active => seen.push(active));
    const release = beginVoiceRecording();
    assert.equal(isVoiceRecording(), true);
    assert.deepEqual(seen, [true]);
    release();
    assert.equal(isVoiceRecording(), false);
    assert.deepEqual(seen, [true, false]);
    offBad();
    offGood();
});
