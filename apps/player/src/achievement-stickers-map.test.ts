import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC_DIR = new URL("./", import.meta.url).pathname;
const STORIES_DIR = new URL("../../../content/stories/", import.meta.url).pathname;

function storyAchievementIds(): string[] {
    const dirs = ["ch01-wind", "ch02-whale", "ch03-rivet", "ch04-hello757", "ch05-lost-otter"];
    return dirs.flatMap(d => {
        const story = JSON.parse(readFileSync(join(STORIES_DIR, d, "story.json"), "utf8"));
        return (story.achievements || []).map((a: { id: string }) => a.id);
    });
}

test("achievement-stickers-map covers all 28 chapter achievement ids with valid sticker SVG files", () => {
    const mapSrc = readFileSync(join(SRC_DIR, "achievement-stickers-map.ts"), "utf8");
    const importToFile = new Map<string, string>();
    for (const m of mapSrc.matchAll(/import\s+(\w+)\s+from\s+"(\.\/assets\/achievements\/[^"]+\.svg)\?url"/g)) {
        importToFile.set(m[1], m[2]);
    }
    const mapBody = mapSrc.slice(mapSrc.indexOf("ACHIEVEMENT_STICKER_URLS"), mapSrc.indexOf("export function achievementStickerUrl"));
    const pairs: [string, string][] = [];
    for (const m of mapBody.matchAll(/^\s*"?([a-z0-9_-]+)"?:\s*(\w+),/gm)) {
        const file = importToFile.get(m[2]);
        assert.ok(file, `映射项 ${m[1]} 对应的 import ${m[2]} 必须是 .svg?url`);
        pairs.push([m[1], file]);
    }

    const storyIds = storyAchievementIds();
    assert.equal(storyIds.length, 28, "5 章共 28 个成就定义");
    assert.equal(new Set(storyIds).size, 28, "28 个成就 id 无重复");
    assert.equal(pairs.length, 28, "贴纸映射恰好 28 项");
    assert.deepEqual(new Set(pairs.map(p => p[0])), new Set(storyIds), "贴纸映射 id 集合与 28 个成就 id 完全一致");
    assert.equal(new Set(pairs.map(p => p[1])).size, 28, "28 张 SVG 文件不重复");

    for (const [id, rel] of pairs) {
        const filePath = join(SRC_DIR, rel);
        assert.ok(existsSync(filePath), `${id} 贴纸文件存在：${rel}`);
        const svg = readFileSync(filePath, "utf8");
        assert.ok(svg.trimStart().startsWith("<svg"), `${id} 是合法 SVG`);
        assert.ok(svg.includes('viewBox="0 0 160 160"'), `${id} 采用新版邮票贴纸画布`);
    }

    const byId = Object.fromEntries(pairs);
    assert.equal(byId["meet-757"], "./assets/achievements/badge-meet-757.svg");
    assert.equal(byId["dingding"], "./assets/achievements/badge-dingding.svg");
    assert.equal(byId["ch04_never_forget"], "./assets/achievements/badge-ch04_never_forget.svg");
});
