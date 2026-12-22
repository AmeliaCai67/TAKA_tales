import type { AchievementDef } from "./story";

export const CHILD_LINE_MAX_CHARS = 16;

export interface AchievementAnchor {
    /** 给孩子看的一句话短句（不超过 16 字） */
    childLine: string;
    /** 给家长看的行为观察 + 3-6 岁发展意义 */
    parentAnchor: string;
    /** 关联图鉴 id（可选） */
    codexIds?: string[];
    /** 关联 1-2 个低龄英文词（可选） */
    keywords?: string[];
    /** 真实徽章/贴纸图片路径（可选） */
    iconUrl?: string;
    /** 典藏卡稀有度预留 */
    rarity?: "normal" | "rare";
    /** 未解锁时展示的获取线索（不剧透家长锚点） */
    unlockHint?: string;
}

/** 只挂贴纸、没有专属短句锚点的 id 允许只提供部分字段。 */
export type AchievementAnchorLike = Partial<AchievementAnchor>;

export type AchievementLike = Pick<AchievementDef, "id" | "name" | "desc"> &
    Partial<Pick<AchievementDef, "icon" | "iconUrl" | "rarity" | "childLine" | "parentAnchor" | "codexIds" | "keywords">>;

export interface ResolvedAchievementMeta {
    id: string;
    name: string;
    icon: string;
    iconUrl: string | null;
    rarity: "normal" | "rare";
    desc: string;
    childLine: string;
    parentAnchor: string | null;
    codexIds: string[];
    keywords: string[];
    unlockHint: string;
    source: "inline" | "anchor" | "fallback";
}

/** 按 id 兜底的高质量示例，覆盖 ch01～ch05 常见成就风格。 */
export const ACHIEVEMENT_ANCHORS: Readonly<Record<string, AchievementAnchor>> = {
    coral_cleaner: {
        childLine: "你帮珊瑚清掉了脏东西。",
        parentAnchor: "孩子在珊瑚清理场景主动照顾珊瑚：3-6 岁孩子在具体行动里练习责任感，并建立「我的行动能让环境变好」的自信。",
        codexIds: ["coral"],
        keywords: ["coral", "clean"],
        unlockHint: "在海底帮珊瑚做一件小事。",
    },
    listen_to_wind: {
        childLine: "你安静听完了一阵风。",
        parentAnchor: "孩子选择停下来把风声听完：3-6 岁孩子通过专注聆听练习等待与感受，这是情绪调节和观察力发展的基础。",
        keywords: ["wind", "listen"],
        unlockHint: "停下来，听一听风的声音。",
    },
    "whale-healed": {
        childLine: "你帮抹香鲸治好了尾巴。",
        parentAnchor: "孩子完成了帮助抹香鲸治伤的任务：3-6 岁孩子在照顾他人中练习共情，并体验关心别人带来的连接感。",
        codexIds: ["whale"],
        keywords: ["whale", "friend"],
        unlockHint: "帮大鲸鱼看看它的尾巴。",
    },
    "curious-q": {
        childLine: "你问出了一个好问题。",
        parentAnchor: "孩子主动向铆钉提出问题：3-6 岁孩子的提问是思考的开始，被认真回应的问题会保护好奇心和表达欲。",
        codexIds: ["rivet"],
        keywords: ["ask", "why"],
        unlockHint: "把心里的问题问出来。",
    },
    ch04_remember: {
        childLine: "你把看到的都记下来了。",
        parentAnchor: "孩子在旅程中停下来记录所见：3-6 岁孩子通过回忆和讲述整理经验，语言表达与记忆能力在复述中成长。",
        keywords: ["remember", "record"],
        unlockHint: "把一路看到的记在心里。",
    },
    ch05_round_and_round: {
        childLine: "转着转着，笑成一团。",
        parentAnchor: "孩子跟着圈圈转起来并笑出声：3-6 岁孩子在重复动作和身体游戏里探索节奏，共同发笑也在加深安全感。",
        keywords: ["round", "laugh"],
        unlockHint: "跟着小水獭转个圈。",
    },
    ch05_shell_found: {
        childLine: "你循着声音找到贝壳。",
        parentAnchor: "孩子循着「叮」的一声找到贝壳：3-6 岁孩子用声音线索定位目标，在探索中练习专注和空间方向感。",
        codexIds: ["ch05_cooling", "ch05_datacenter"],
        keywords: ["shell", "find"],
        unlockHint: "听一听，声音从哪里来。",
    },
    ch05_your_name: {
        childLine: "你认真叫出了它的名字。",
        parentAnchor: "孩子给新朋友取了名字并叫出口：3-6 岁孩子通过命名建立关系和归属感，也在练习用语言表达在意。",
        keywords: ["name", "call"],
        unlockHint: "给新朋友取一个名字。",
    },
};

const FALLBACK_CHILD_LINE = "你做到了一件很棒的事。";
export const FALLBACK_UNLOCK_HINT = "继续故事，就会遇见它。";

export function truncateText(text: string | null | undefined, maxChars: number): string {
    const clean = (text ?? "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    const chars = Array.from(clean);
    if (chars.length <= maxChars) return clean;
    if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join("");
    return chars.slice(0, maxChars - 1).join("") + "…";
}

/** 故事内徽章短名做空白归一与空值兜底；展示时完整保留，不做截断。 */
export function formatBadgeName(name: string | null | undefined): string {
    return cleanLine(name) || "新徽章";
}

function cleanLine(value: string | null | undefined): string {
    return (value ?? "").replace(/\s+/g, " ").trim();
}

function sanitizeList(values: string[] | null | undefined, limit?: number): string[] {
    if (!Array.isArray(values)) return [];
    const out = values
        .map(v => (typeof v === "string" ? v.trim() : ""))
        .filter(Boolean);
    const unique = [...new Set(out)];
    return typeof limit === "number" ? unique.slice(0, limit) : unique;
}

/** 合并内联字段 → 独立锚点表 → 平滑兜底；旧成就缺失新字段时也保证不出现 undefined。
 *  fallbackChildLine：兜底孩子短句，UI 侧传 t("ach.card_child_line_fallback") 以跟随界面语言
 *  （本模块保持纯函数、不 import i18n，node --test 可直接加载）。 */
export function resolveAchievementMeta(
    achievement: AchievementLike,
    anchors: Readonly<Record<string, AchievementAnchorLike>> = ACHIEVEMENT_ANCHORS,
    fallbackChildLine: string = FALLBACK_CHILD_LINE,
): ResolvedAchievementMeta {
    const anchor = anchors[achievement.id];
    const inlineChildLine = truncateText(achievement.childLine, CHILD_LINE_MAX_CHARS);
    const anchorChildLine = truncateText(anchor?.childLine, CHILD_LINE_MAX_CHARS);
    const descFallback = truncateText(achievement.desc || achievement.name, CHILD_LINE_MAX_CHARS);
    const childLine = inlineChildLine || anchorChildLine || descFallback || fallbackChildLine || FALLBACK_CHILD_LINE;

    const inlineParent = cleanLine(achievement.parentAnchor);
    const parentAnchor = inlineParent || cleanLine(anchor?.parentAnchor) || null;

    const codexIds = sanitizeList(achievement.codexIds ?? anchor?.codexIds);
    const keywords = sanitizeList(achievement.keywords ?? anchor?.keywords, 2);
    const iconUrl = cleanLine(achievement.iconUrl) || cleanLine(anchor?.iconUrl) || null;
    const rarity = (achievement.rarity ?? anchor?.rarity) === "rare" ? "rare" : "normal";
    const unlockHint = cleanLine(anchor?.unlockHint) || FALLBACK_UNLOCK_HINT;

    let source: ResolvedAchievementMeta["source"] = "fallback";
    if (inlineChildLine || inlineParent) source = "inline";
    else if (anchor && (cleanLine(anchor.childLine) || cleanLine(anchor.parentAnchor))) source = "anchor";

    return {
        id: achievement.id,
        name: cleanLine(achievement.name) || "未命名徽章",
        icon: achievement.icon ?? "",
        iconUrl,
        rarity,
        desc: cleanLine(achievement.desc),
        childLine,
        parentAnchor,
        codexIds,
        keywords,
        unlockHint,
        source,
    };
}
