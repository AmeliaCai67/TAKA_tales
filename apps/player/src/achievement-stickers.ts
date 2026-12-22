// 玩家端浏览器侧：贴纸映射 + 成就锚点合并。映射本体在 achievement-stickers-map.ts，
// 与家长后台共用同一份（禁止在此另维护第二份 id → 贴纸对应表）。
import { ACHIEVEMENT_ANCHORS, type AchievementAnchorLike } from "./achievement-anchors";
import { ACHIEVEMENT_STICKER_URLS } from "./achievement-stickers-map";

export { ACHIEVEMENT_STICKER_URLS, achievementStickerUrl } from "./achievement-stickers-map";

/** 锚点表 + 贴纸 URL（iconUrl）。没有专属锚点的 id 只带 iconUrl，短句仍走 desc 兜底。 */
export const ACHIEVEMENT_ANCHORS_WITH_STICKERS: Readonly<Record<string, AchievementAnchorLike>> = Object.freeze(
    Object.fromEntries(
        [...new Set([...Object.keys(ACHIEVEMENT_ANCHORS), ...Object.keys(ACHIEVEMENT_STICKER_URLS)])].map((id) => {
            const anchor: AchievementAnchorLike = ACHIEVEMENT_ANCHORS[id] ? { ...ACHIEVEMENT_ANCHORS[id] } : {};
            return [id, ACHIEVEMENT_STICKER_URLS[id] ? { ...anchor, iconUrl: ACHIEVEMENT_STICKER_URLS[id] } : anchor];
        }),
    ),
);
