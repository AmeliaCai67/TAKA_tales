import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
    codexCardVariant,
    hotspotPolicy,
    resolveCodexSpotPlacements,
} from "./codex-hotspots.ts";

test("3-4 热点：热区 +20%、明显微光、lite 卡、自动播塔卡、无拼音", () => {
    const policy = hotspotPolicy("3-4");
    assert.equal(policy.scale, 1.2);
    assert.equal(policy.glow, "prominent");
    assert.equal(policy.card.mode, "lite");
    assert.equal(policy.card.autoPlayTaka, true);
    assert.equal(policy.card.takaOnly, true);
    assert.equal(policy.card.showSciencePinyin, false);
    assert.equal(policy.card.foldScience, false);
    assert.equal(policy.card.showSource, false);
});

test("水波涟漪年龄差分：3-4 约 2.2s 且半径更大，5-6 约 3.2s 更克制", () => {
    const small = hotspotPolicy("3-4");
    const big = hotspotPolicy("5-6");
    assert.equal(small.ripple.outerMs, 2200);
    assert.equal(big.ripple.outerMs, 3200);
    assert.ok(small.ripple.spread > big.ripple.spread, "3-4 外圈应扩得更大");
    assert.ok(small.ripple.innerMs < big.ripple.innerMs, "3-4 内圈呼吸更快");
    // 4-5 归入克制档，不抢正文。
    assert.deepEqual(hotspotPolicy("4-5").ripple, big.ripple);
});

test("5-6 热点：不放大、克制微光、full 卡、手动播报、显示拼音", () => {
    const policy = hotspotPolicy("5-6");
    assert.equal(policy.scale, 1);
    assert.equal(policy.glow, "subtle");
    assert.equal(policy.card.mode, "full");
    assert.equal(policy.card.autoPlayTaka, false);
    assert.equal(policy.card.takaOnly, false);
    assert.equal(policy.card.showSciencePinyin, true);
    assert.equal(policy.card.foldScience, false);
    assert.equal(policy.card.showSource, true);
});

test("4-5 热点沿用 lite 面板，但微光跟 5-6 一样克制、不自动播", () => {
    const policy = hotspotPolicy("4-5");
    assert.equal(policy.scale, 1);
    assert.equal(policy.glow, "subtle");
    assert.equal(policy.card.mode, "lite");
    assert.equal(policy.card.autoPlayTaka, false);
    assert.equal(policy.card.foldScience, true);
});

test("3-4 的 codexStyle:none 不挡热点卡，但关键词/面板仍走 none", () => {
    assert.equal(codexCardVariant("3-4", "none", false).mode, "none");
    assert.equal(codexCardVariant("3-4", "none", true).mode, "lite");
    assert.equal(codexCardVariant("5-6", "full", false).mode, "full");
    assert.equal(codexCardVariant("4-5", "lite", false).mode, "lite");
});

test("字符串 actor 取竖屏安全层坐标，坐标热点留在舞台层", () => {
    const stops = resolveCodexSpotPlacements([
        { entry: "oldmachine", actor: "oldmachine", pages: ["p008", "p010"] },
        { entry: "coral", actor: { x: 10, y: 68, size: 16 } },
    ], {
        portraitActors: [{ actor: "oldmachine", x: 70, y: 47, size: 29 }],
        coordinateLayer: "stage",
        actorLayer: "safe",
    });
    assert.equal(stops.length, 2);
    const machine = stops.find(s => s.entry === "oldmachine");
    assert.deepEqual(machine, {
        entry: "oldmachine", x: 70, y: 47, size: 29, pages: ["p008", "p010"], layer: "safe",
    });
    const coral = stops.find(s => s.entry === "coral");
    assert.deepEqual(coral, {
        entry: "coral", x: 10, y: 68, size: 16, pages: undefined, layer: "stage",
    });
});

test("找不到 actor 落点时不生成悬空热点", () => {
    const stops = resolveCodexSpotPlacements([{ entry: "oldmachine", actor: "oldmachine" }]);
    assert.equal(stops.length, 0);
});

test("中文包 sciencePinyin 每条与 science 文本码点数一致", () => {
    const path = fileURLToPath(new URL("../../../content/stories/ch01-wind/story.json", import.meta.url));
    const story = JSON.parse(readFileSync(path, "utf8")) as {
        codex?: { entries?: Array<{ id: string; science?: string[]; sciencePinyin?: Array<{ pinyin: Array<string | null>; reviewed: boolean }> }> };
    };
    const entries = story.codex?.entries ?? [];
    const annotated = entries.filter(e => e.sciencePinyin);
    assert.ok(annotated.length >= 2, "coral 与 oldmachine 都应带 sciencePinyin");
    for (const entry of annotated) {
        const science = entry.science ?? [];
        assert.equal(entry.sciencePinyin!.length, science.length, `${entry.id}: sciencePinyin 条数`);
        for (let i = 0; i < science.length; i++) {
            const ann = entry.sciencePinyin![i];
            const chars = Array.from(science[i]);
            assert.equal(ann.pinyin.length, chars.length, `${entry.id}[${i}]: 拼音数量`);
            assert.equal(ann.reviewed, true, `${entry.id}[${i}]: 应已审核`);
            for (let j = 0; j < chars.length; j++) {
                const isHan = chars[j] >= "\u4e00" && chars[j] <= "\u9fff";
                if (isHan) assert.ok(ann.pinyin[j], `${entry.id}[${i}][${j}]「${chars[j]}」缺拼音`);
            }
        }
    }
});
