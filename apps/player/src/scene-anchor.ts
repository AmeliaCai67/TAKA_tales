// 当前场景锚点：长按提问时要知道「我在哪一幕、哪个场景、刚听到什么」。
//
// 叶子模块，只存内存、不读 DOM；engine.renderScene 在切场时登记一次，
// 手势层按需读取。不做持久化——它描述的是正在播放的这一刻，刷新/回书架后
// 由下一次 renderScene 覆盖，未登记时读取返回 null。

export interface SceneAnchor {
    storyId: string;
    /** 当前章/幕标题（沿用故事包 title），用于提问时标注「这一幕」。 */
    act: string;
    sceneKey: string;
    /** 最近一段旁白/正文：生成时作为 previous 文本，回答完由新一轮渲染覆盖。 */
    narration: string;
    updatedAt: number;
}

let current: SceneAnchor | null = null;

export function setSceneAnchor(anchor: Omit<SceneAnchor, "updatedAt">): void {
    current = { ...anchor, updatedAt: Date.now() };
}

export function readSceneAnchor(): SceneAnchor | null {
    return current;
}

export function clearSceneAnchor(): void {
    current = null;
}
