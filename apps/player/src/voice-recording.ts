// 录音状态（2026-12-08）：点话筒（滑条/点按）与长按塔卡共用同一个「正在录音」状态。
// 进入该状态时所有播放源（旁白/风声/音效/图鉴/收集对话/垫音）必须静音；
// 退出后由各自的订阅者决定是否恢复（旁白不恢复：答案会替换旁白）。
//
// 叶子模块：不 import 任何播放器模块，播放源反向订阅，避免循环依赖。
// 引用计数 + token 幂等：同时存在两条入口（滑条状态机、PTT 相位）时只在 0↔1 广播。

type Listener = (active: boolean) => void;
const listeners = new Set<Listener>();
let depth = 0;

export function isVoiceRecording(): boolean {
    return depth > 0;
}

/** 订阅录音状态变化。返回解绑函数；已进入录音时订阅者需要自行检查 isVoiceRecording()。 */
export function onVoiceRecordingChange(fn: Listener): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

function broadcast(active: boolean): void {
    for (const fn of [...listeners]) {
        try { fn(active); } catch { /* 单个播放源的失败不得影响录音 */ }
    }
    try {
        if (typeof document !== "undefined") {
            document.dispatchEvent(new CustomEvent("taka-voice-recording", { detail: { active } }));
        }
    } catch { /* 观测事件失败不影响录音 */ }
}

/** 进入录音状态。返回幂等 release：重复调用只释放一次，计数归零才广播结束。 */
export function beginVoiceRecording(): () => void {
    depth++;
    if (depth === 1) broadcast(true);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        depth = Math.max(0, depth - 1);
        if (depth === 0) broadcast(false);
    };
}
