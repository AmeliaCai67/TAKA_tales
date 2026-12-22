// 本地进度（书架角标 + 游客续玩）：按「故事 × 孩子」隔离
// 登录用户的真源仍在云端（M3），本模块是本地镜像——离线/游客也能有角标和断点
import { session } from "./session";

interface LocalProgress {
    sceneKey: string;
    battery: number;
    path: string[];
    pageId?: string;
    pageVersion?: number;
    lastEnding?: string; // 已完成结局；有值表示「已读完」
}

function key(storyId: string): string {
    return "taka_prog_" + storyId + "_" + (session.childId ?? "guest");
}

export function loadLocalProgress(storyId: string): LocalProgress | null {
    try {
        const p = JSON.parse(localStorage.getItem(key(storyId)) || "null");
        return p && p.sceneKey ? p as LocalProgress : null;
    } catch { return null; }
}

export function saveLocalProgress(storyId: string, p: LocalProgress): void {
    try {
        localStorage.setItem(key(storyId), JSON.stringify(p));
        localStorage.setItem('taka_last_story_' + (session.childId ?? 'guest'), storyId);
    } catch {}
}

/** A child-scoped pointer; older installations fall back to their first unfinished book. */
export function lastStoryId(ids: string[]): string | undefined {
    try {
        const last = localStorage.getItem('taka_last_story_' + (session.childId ?? 'guest'));
        if (last && ids.includes(last)) return last;
    } catch {}
    return ids.find(id => { const p = loadLocalProgress(id); return p && !p.lastEnding; });
}
