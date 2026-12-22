import test from "node:test";
import assert from "node:assert/strict";
import { resolveCh01ComicVariant } from "./ch01-comic-resolve.ts";

test("dream 优先于结局：走过 dream 或 clean_branch 都出梦境版", () => {
    assert.equal(resolveCh01ComicVariant(["dream"], "ending_a").imageFile, "ch01-comic-dream-wind.png");
    assert.equal(resolveCh01ComicVariant(["clean_branch"], "ending_b").id, "dream");
    assert.equal(resolveCh01ComicVariant(["clean_branch", "dream"], "ending_a").note, "「睡了一觉，还是想看看上面。」");
});

test("未走梦境时按结局分流", () => {
    assert.equal(resolveCh01ComicVariant(["ending_a"], "ending_a").imageFile, "ch01-comic-homecoming.png");
    assert.equal(resolveCh01ComicVariant(["surface"], "ending_a").note, "「原来风声，是这个样子。」");
    assert.equal(resolveCh01ComicVariant(["ending_b"], "ending_b").imageFile, "ch01-comic-sunset-bond.png");
    assert.equal(resolveCh01ComicVariant([], "ending_b").note, "「电用完了，但风声完整。」");
});

test("传入选项文案不会误命中梦境场景 key", () => {
    const choiceTexts = ["一起上去吧", "闭上眼睛睡觉", "留下清理珊瑚"];
    assert.equal(resolveCh01ComicVariant(choiceTexts, "ending_a").id, "homecoming");
    assert.equal(resolveCh01ComicVariant(choiceTexts, "ending_b").id, "sunset_bond");
});

test("英文底注跟随 lang", () => {
    assert.equal(
        resolveCh01ComicVariant(["ending_a"], "ending_a", "en").note,
        "\"So this is what the wind sounds like.\"",
    );
});
