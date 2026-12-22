// A5 已听过记录（spec: docs/plans/2026-11-13-a4-a5-p0-interaction-spec.md §3.2）：
// 按「孩子/游客 + 故事 + 场景」记录在本机；只有旁白完整走完一遍（自然听完、主动跳过、
// 静音按阅读节奏推进）才记录——单纯文本显示完成不记录。已听过的场景可立即挂故事选项。
// 叶子模块：只依赖 session，不反向 import 引擎（防模块环，同 initBookNav 模式）。
import { session } from "./session";

const KEY = "taka_scene_heard";
type HeardTable = Record<string, Record<string, Record<string, true>>>;

function read(): HeardTable {
    try {
        const raw = localStorage.getItem(KEY);
        return raw ? JSON.parse(raw) as HeardTable : {};
    } catch { return {}; }
}

function childKey(): string {
    return session.childId ? String(session.childId) : "guest";
}

export function markSceneHeard(storyId: string, sceneKey: string): void {
    const table = read();
    const byChild = table[storyId] ?? (table[storyId] = {});
    const scenes = byChild[childKey()] ?? (byChild[childKey()] = {});
    if (scenes[sceneKey]) return;
    scenes[sceneKey] = true;
    try { localStorage.setItem(KEY, JSON.stringify(table)); } catch { /* 配额满：已听过语义失效，不影响播放 */ }
}

export function isSceneHeard(storyId: string, sceneKey: string): boolean {
    return !!read()[storyId]?.[childKey()]?.[sceneKey];
}
