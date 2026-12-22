import { test } from "node:test";
import assert from "node:assert/strict";
import { clearActiveSpeaker, setActiveSpeaker } from "./active-speaker.ts";

function makeActor(id: string, actor?: string): HTMLElement {
    const classes = new Set<string>();
    return {
        id,
        dataset: (actor ? { actor } : {}) as DOMStringMap,
        classList: {
            add(...names: string[]) { for (const n of names) classes.add(n); },
            remove(...names: string[]) { for (const n of names) classes.delete(n); },
            toggle(name: string, force?: boolean) {
                if (force) classes.add(name); else classes.delete(name);
            },
            contains(name: string) { return classes.has(name); },
        },
        getClientRects() { return [{} as DOMRect]; },
    } as unknown as HTMLElement;
}

function installStage(actors: HTMLElement[]): { stage: { dataset: Record<string, string> }; restore(): void } {
    const stage = {
        dataset: {} as Record<string, string>,
        getClientRects: () => [{} as DOMRect],
        querySelectorAll: () => actors,
    };
    const g = globalThis as Record<string, unknown>;
    const origDoc = g.document;
    const origComputed = g.getComputedStyle;
    g.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
    g.document = {
        querySelector(selector: string) {
            if (selector === ".portrait-art") return stage;
            return null;
        },
    };
    return {
        stage,
        restore() {
            if (origDoc === undefined) delete g.document; else g.document = origDoc;
            if (origComputed === undefined) delete g.getComputedStyle; else g.getComputedStyle = origComputed;
        },
    };
}

test("otter-floating DOM actor matches canonical 'otter' speaker and lights is-speaking", () => {
    const taka = makeActor("taka-figure");
    const otter = makeActor("", "otter-floating");
    const rivet = makeActor("", "rivet");
    const { stage, restore } = installStage([taka, otter, rivet]);
    try {
        setActiveSpeaker({ who: "otter", text: "小海獭：贝壳回来啦！" });
        assert.equal(otter.classList.contains("is-speaking"), true);
        assert.equal(taka.classList.contains("is-speaking"), false);
        assert.equal(rivet.classList.contains("is-speaking"), false);
        assert.equal(stage.dataset.activeSpeaker, "otter");

        setActiveSpeaker({ who: "rivet" });
        assert.equal(rivet.classList.contains("is-speaking"), true);
        assert.equal(otter.classList.contains("is-speaking"), false);
        assert.equal(otter.classList.contains("is-listening"), true);
        assert.equal(stage.dataset.activeSpeaker, "rivet");

        setActiveSpeaker({ who: "taka" });
        assert.equal(taka.classList.contains("is-speaking"), true);
        assert.equal(rivet.classList.contains("is-speaking"), false);

        setActiveSpeaker({ who: "Daisy", text: "Daisy：已归档。" });
        assert.equal(taka.classList.contains("is-speaking"), false);
        assert.equal(otter.classList.contains("is-speaking"), false);
        assert.equal(rivet.classList.contains("is-speaking"), false);
        assert.equal(stage.dataset.activeSpeaker, "narrator");

        clearActiveSpeaker();
        assert.equal(stage.dataset.activeSpeaker, "narrator");
    } finally {
        restore();
    }
});
