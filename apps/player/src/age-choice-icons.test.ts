import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveStickerFiles } from "./age-choice-icons.ts";

test("resolveStickerFiles only picks files present in the manifest", () => {
    const empty = new Set<string>();
    assert.deepEqual(resolveStickerFiles("ch04-hello757-e-0", empty), { primary: null, fallback: null });

    const pngOnly = new Set<string>(["ear.png"]);
    assert.deepEqual(resolveStickerFiles("ear", pngOnly), { primary: "ear.png", fallback: null });

    const both = new Set<string>(["ear.webp", "ear.png"]);
    assert.deepEqual(resolveStickerFiles("ear", both), { primary: "ear.webp", fallback: "ear.png" });

    const webpOnly = new Set<string>(["ear.webp"]);
    assert.deepEqual(resolveStickerFiles("ear", webpOnly), { primary: "ear.webp", fallback: null });
});
