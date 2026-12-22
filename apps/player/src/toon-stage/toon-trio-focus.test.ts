import { test } from "node:test";
import assert from "node:assert/strict";
import {
    INITIAL_TRIO_MEMORY,
    lerpTrioPose,
    trioFocusEnabled,
    trioSlotTargets,
    updateTrioFocusMemory,
    type TrioBasePose,
    type TrioFocusMemory,
    type TrioRole,
    type TrioSlotTarget,
} from "./toon-trio-focus.ts";

const BASE_LAND: Record<TrioRole, TrioBasePose> = {
    taka: { sx: 300, sy: 380, pxH: 380 },
    otter: { sx: 520, sy: 360, pxH: 220 },
    rivet: { sx: 790, sy: 360, pxH: 360 },
};
const BASE_PORT: Record<TrioRole, TrioBasePose> = {
    taka: { sx: 110, sy: 380, pxH: 205 },
    otter: { sx: 260, sy: 230, pxH: 200 },
    rivet: { sx: 260, sy: 420, pxH: 200 },
};

test("focus memory switches to speaking role and keeps last partner when taka speaks", () => {
    let m: TrioFocusMemory = { ...INITIAL_TRIO_MEMORY };
    m = updateTrioFocusMemory(m, "rivet");
    assert.deepEqual(m, { focusSpeaker: "rivet", lastNonTakaPartner: "rivet" });
    m = updateTrioFocusMemory(m, "taka");
    assert.deepEqual(m, { focusSpeaker: "taka", lastNonTakaPartner: "rivet" });
    m = updateTrioFocusMemory(m, "otter");
    m = updateTrioFocusMemory(m, "taka");
    assert.equal(m.lastNonTakaPartner, "otter");
});

test("narrator, Daisy (no is-speaking) and silence hold last focus unchanged", () => {
    const prev: TrioFocusMemory = { focusSpeaker: "rivet", lastNonTakaPartner: "rivet" };
    assert.equal(updateTrioFocusMemory(prev, null), prev);
});

test("landscape trio: speaker gets 1.06x focus slot and roles take distinct positions", () => {
    for (const role of ["otter", "rivet", "taka"] as const) {
        const memory: TrioFocusMemory = { focusSpeaker: role, lastNonTakaPartner: role === "taka" ? "otter" : role };
        const targets = trioSlotTargets({ isLandscape: true, memory, base: BASE_LAND, vw: 1024, vh: 768 });
        const ratio = targets[role].pxH / BASE_LAND[role].pxH;
        assert.ok(ratio >= 1.05 && ratio <= 1.08, `${role} focus scale ${ratio}`);
        for (const other of ["taka", "otter", "rivet"] as const) {
            if (other === role) continue;
            assert.ok(targets[other].pxH < BASE_LAND[other].pxH, `${other} retreats in size`);
            if (other !== "taka") assert.ok(targets[role].z >= targets[other].z, `${role} focus z in front of ${other}`);
            else if (role !== "taka") assert.equal(targets.taka.z, 0);
        }
    }
    const o = trioSlotTargets({ isLandscape: true, memory: { focusSpeaker: "otter", lastNonTakaPartner: "otter" }, base: BASE_LAND, vw: 1024, vh: 768 });
    const r = trioSlotTargets({ isLandscape: true, memory: { focusSpeaker: "rivet", lastNonTakaPartner: "rivet" }, base: BASE_LAND, vw: 1024, vh: 768 });
    assert.notEqual(o.otter.sx, r.otter.sx);
});

test("portrait trio: shows speaker + taka only, taka speech pairs with last non-taka partner", () => {
    const vw = 390, vh = 844;
    const otterCase = trioSlotTargets({ isLandscape: false, memory: { focusSpeaker: "otter", lastNonTakaPartner: "otter" }, base: BASE_PORT, vw, vh });
    assert.ok(otterCase.otter.sx < vw && otterCase.taka.sx < vw);
    assert.ok(otterCase.rivet.sx - otterCase.rivet.pxH * 0.8 > vw, "rivet fully slides out of viewport");

    const rivetCase = trioSlotTargets({ isLandscape: false, memory: { focusSpeaker: "rivet", lastNonTakaPartner: "rivet" }, base: BASE_PORT, vw, vh });
    assert.ok(rivetCase.rivet.sx < vw && rivetCase.taka.sx < vw);
    assert.ok(rivetCase.otter.sx - rivetCase.otter.pxH * 0.8 > vw, "otter fully slides out of viewport");

    const takaWithRivet = trioSlotTargets({ isLandscape: false, memory: { focusSpeaker: "taka", lastNonTakaPartner: "rivet" }, base: BASE_PORT, vw, vh });
    assert.ok(takaWithRivet.taka.sx < vw && takaWithRivet.rivet.sx < vw);
    assert.ok(takaWithRivet.otter.sx > vw);
    assert.ok(Math.abs(takaWithRivet.taka.pxH / BASE_PORT.taka.pxH - 1.06) < 1e-6);

    const takaWithOtter = trioSlotTargets({ isLandscape: false, memory: { focusSpeaker: "taka", lastNonTakaPartner: "otter" }, base: BASE_PORT, vw, vh });
    assert.ok(takaWithOtter.otter.sx < vw && takaWithOtter.rivet.sx > vw);
});

test("lerpTrioPose interpolates smoothly and clamps alpha", () => {
    const a: TrioSlotTarget = { sx: 100, sy: 200, pxH: 200, z: -1 };
    const b: TrioSlotTarget = { sx: 300, sy: 100, pxH: 300, z: 0 };
    assert.deepEqual(lerpTrioPose(a, b, 0), a);
    assert.deepEqual(lerpTrioPose(a, b, 1), b);
    assert.deepEqual(lerpTrioPose(a, b, 0.5), { sx: 200, sy: 150, pxH: 250, z: -0.5 });
    assert.deepEqual(lerpTrioPose(a, b, 5), b);
    assert.deepEqual(lerpTrioPose(a, b, -1), a);
});

test("trioFocusEnabled defaults on and supports ?taka_trio_focus=0 URL fallback", () => {
    const store = new Map<string, string>();
    const g = globalThis as Record<string, unknown>;
    const origLocation = g.location;
    const origStorage = g.localStorage;
    Object.defineProperty(g, "localStorage", {
        configurable: true,
        value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)) },
    });
    try {
        Object.defineProperty(g, "location", { configurable: true, value: { search: "" } });
        assert.equal(trioFocusEnabled(), true);
        Object.defineProperty(g, "location", { configurable: true, value: { search: "?taka_trio_focus=0" } });
        assert.equal(trioFocusEnabled(), false);
        assert.equal(store.get("taka_trio_focus"), "0");
        Object.defineProperty(g, "location", { configurable: true, value: { search: "" } });
        assert.equal(trioFocusEnabled(), false);
        Object.defineProperty(g, "location", { configurable: true, value: { search: "?taka_trio_focus=1" } });
        assert.equal(trioFocusEnabled(), true);
    } finally {
        if (origLocation === undefined) delete g.location; else Object.defineProperty(g, "location", { configurable: true, value: origLocation });
        if (origStorage === undefined) delete g.localStorage; else Object.defineProperty(g, "localStorage", { configurable: true, value: origStorage });
    }
});
