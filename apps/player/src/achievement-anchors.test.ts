import test from "node:test";
import assert from "node:assert/strict";
import {
    ACHIEVEMENT_ANCHORS,
    CHILD_LINE_MAX_CHARS,
    FALLBACK_UNLOCK_HINT,
    formatBadgeName,
    resolveAchievementMeta,
    truncateText,
} from "./achievement-anchors.ts";

test("锚点表至少覆盖 ch01～ch05 常见成就，childLine 不超 16 字", () => {
    const ids = Object.keys(ACHIEVEMENT_ANCHORS);
    assert.ok(ids.length >= 5);
    for (const id of ["coral_cleaner", "whale-healed", "curious-q", "ch04_remember", "ch05_shell_found"]) {
        assert.ok(ACHIEVEMENT_ANCHORS[id], `缺少锚点示例: ${id}`);
    }
    for (const [id, anchor] of Object.entries(ACHIEVEMENT_ANCHORS)) {
        assert.ok(Array.from(anchor.childLine).length <= CHILD_LINE_MAX_CHARS, `${id} childLine 超长`);
        assert.ok(anchor.parentAnchor.length > 12, `${id} parentAnchor 过短`);
        assert.match(anchor.parentAnchor, /3-6\s*岁/, `${id} parentAnchor 需包含 3-6 岁发展意义`);
        if (anchor.keywords) {
            assert.ok(anchor.keywords.length >= 1 && anchor.keywords.length <= 2, `${id} keywords 需 1-2 个`);
            for (const word of anchor.keywords) assert.match(word, /^[a-z]+$/);
        }
    }
});

test("内联字段优先于锚点表，且兜底数组被清洗", () => {
    const meta = resolveAchievementMeta({
        id: "coral_cleaner",
        name: "珊瑚清理者",
        desc: "不需要潜水服吗？",
        iconUrl: "/assets/achievements/badge-coral.svg",
        rarity: "rare",
        childLine: "你照顾了珊瑚！",
        parentAnchor: "孩子主动照顾珊瑚：3-6 岁孩子在行动中建立责任感。",
        codexIds: ["coral", " coral ", ""],
        keywords: ["coral", "clean", "extra"],
    });
    assert.equal(meta.source, "inline");
    assert.equal(meta.childLine, "你照顾了珊瑚！");
    assert.equal(meta.iconUrl, "/assets/achievements/badge-coral.svg");
    assert.equal(meta.rarity, "rare");
    assert.deepEqual(meta.codexIds, ["coral"]);
    assert.deepEqual(meta.keywords, ["coral", "clean"]);
});

test("缺少新字段的旧成就平滑降级，不出现 undefined", () => {
    const meta = resolveAchievementMeta({
        id: "legacy_unknown",
        name: "旧版徽章",
        desc: "这是一段很长很长的旧描述，用来验证截断逻辑不会崩溃。",
    });
    assert.equal(meta.source, "fallback");
    assert.ok(meta.childLine.length > 0);
    assert.ok(Array.from(meta.childLine).length <= CHILD_LINE_MAX_CHARS);
    assert.equal(meta.parentAnchor, null);
    assert.equal(meta.iconUrl, null);
    assert.equal(meta.rarity, "normal");
    assert.deepEqual(meta.codexIds, []);
    assert.deepEqual(meta.keywords, []);
    assert.equal(meta.unlockHint, FALLBACK_UNLOCK_HINT);
    for (const value of Object.values(meta)) {
        if (typeof value === "string") assert.ok(!value.includes("undefined"));
    }
});

test("锚点表为旧成就补齐双层信息，未解锁线索不泄露家长锚点", () => {
    const meta = resolveAchievementMeta({
        id: "ch05_shell_found",
        name: "辞海拾贝",
        desc: "循着一声叮，找回一枚贝壳。",
    });
    assert.equal(meta.source, "anchor");
    assert.equal(meta.childLine, ACHIEVEMENT_ANCHORS.ch05_shell_found.childLine);
    assert.equal(meta.parentAnchor, ACHIEVEMENT_ANCHORS.ch05_shell_found.parentAnchor);
    assert.equal(meta.unlockHint, ACHIEVEMENT_ANCHORS.ch05_shell_found.unlockHint);
    assert.deepEqual(meta.codexIds, ["ch05_cooling", "ch05_datacenter"]);
});

test("文本截断与故事内徽章短名完整保留", () => {
    assert.equal(truncateText("  你 好  世界  ", 16), "你 好 世界");
    assert.equal(truncateText(undefined, 8), "");
    assert.equal(formatBadgeName("了不起的 Daisy"), "了不起的 Daisy");
    assert.equal(formatBadgeName(""), "新徽章");
});
