// Three-band age policy: single source of truth for 3-4 / 4-5 / 5-6.
import { selectedChild } from "./session";
import { setOverlayOpen } from "./overlays";

export const AGE_BANDS = ["3-4", "4-5", "5-6"] as const;
export type AgeBand = typeof AGE_BANDS[number];

export interface AgePolicy {
    pinyinDefault: boolean;
    pinyinAllowed: boolean;
    choiceStyle: "picture" | "hybrid" | "text";
    choiceSpeech: "required" | "default-on";
    /** 自由输入手势。三档都用双向滑条：真机上它比点按话筒更稳。 */
    inputStyle: "full";
    codexStyle: "none" | "lite" | "full";
    /** 成就呈现。2026-12-22 产品决策：天降闪卡 / 成就入口 / 章后小漫画全年龄段统一完整展示，
     *  三档一律 "full"（类型保留旧取值，便于回退与历史代码继续比较）。 */
    achievementStyle: "hidden" | "parent-only" | "full";
    guidance: "gesture" | "breathing" | "none";
}

export const AGE_POLICIES: Record<AgeBand, AgePolicy> = {
    "3-4": {
        pinyinDefault: false,
        pinyinAllowed: false,
        choiceStyle: "picture",
        choiceSpeech: "default-on",
        inputStyle: "full",
        codexStyle: "none",
        achievementStyle: "full",
        guidance: "gesture",
    },
    "4-5": {
        pinyinDefault: false,
        pinyinAllowed: true,
        choiceStyle: "hybrid",
        choiceSpeech: "default-on",
        inputStyle: "full",
        codexStyle: "lite",
        achievementStyle: "full",
        guidance: "breathing",
    },
    "5-6": {
        pinyinDefault: true,
        pinyinAllowed: true,
        choiceStyle: "text",
        choiceSpeech: "default-on",
        inputStyle: "full",
        codexStyle: "full",
        achievementStyle: "full",
        guidance: "none",
    },
};

const GUEST_KEY = "taka_guest_age_band";
const GUEST_SEEN_KEY = "taka_guest_age_band_seen";
const DEFAULT_BAND: AgeBand = "5-6";

let guestUrlOverride: AgeBand | null = null;
let pickerDone: (() => void) | null = null;

export function isAgeBand(value: unknown): value is AgeBand {
    return typeof value === "string" && AGE_BANDS.includes(value as AgeBand);
}

/** Current band: logged-in child uses their profile; guest uses explicit local choice or URL override. */
export function currentAgeBand(): AgeBand {
    const child = selectedChild();
    if (child) {
        // Logged-in children ignore guest URL overrides.
        return isAgeBand(child.age_band) ? child.age_band : DEFAULT_BAND;
    }
    if (guestUrlOverride) return guestUrlOverride;
    const stored = localStorage.getItem(GUEST_KEY);
    return isAgeBand(stored) ? stored : DEFAULT_BAND;
}

export function currentAgePolicy(): AgePolicy {
    return AGE_POLICIES[currentAgeBand()];
}

/** Persist a guest's explicit choice. Clears any transient URL override. */
export function setGuestAgeBand(band: AgeBand): void {
    if (!isAgeBand(band)) return;
    try { localStorage.setItem(GUEST_KEY, band); } catch { /* storage unavailable: keep URL override */ }
    try { localStorage.setItem(GUEST_SEEN_KEY, "1"); } catch {}
    guestUrlOverride = null;
    syncAgeBandUi();
}

/** Mark the guest picker as already seen (e.g. after login). */
export function markGuestAgeBandSeen(): void {
    try { localStorage.setItem(GUEST_SEEN_KEY, "1"); } catch {}
}

/** 本机是否已有游客故事进度（taka_prog_*）。
 *  老访客可能在选龄功能上线前就开始玩；重弹选龄会打断在途旅程，
 *  因此按「已看过」处理，静默沿用缺省 5-6。
 *  不能看 taka_anon_id：新游客在进书架前就会静默注册匿名 ID。 */
function hasReturningGuestState(): boolean {
    try {
        for (let i = 0; i < localStorage.length; i++) {
            if (localStorage.key(i)?.startsWith("taka_prog_")) return true;
        }
    } catch { /* storage unavailable */ }
    return false;
}

/** True when the guest has no valid stored choice and has not seen the picker. */
export function shouldAskGuestAgeBand(): boolean {
    // E2E 构建默认关闭选龄弹层，避免每个老用例都要显式 opt-out；
    // 选龄专项测试用 __taka_e2e_age_picker=1 显式打开。生产构建没有该变量。
    if (import.meta.env.VITE_TAKA_E2E === "1" && localStorage.getItem("__taka_e2e_age_picker") !== "1") return false;
    if (selectedChild()) return false;
    if (guestUrlOverride) return false;
    const stored = localStorage.getItem(GUEST_KEY);
    if (isAgeBand(stored)) return false; // valid explicit choice already made
    const seen = localStorage.getItem(GUEST_SEEN_KEY) === "1";
    if (seen) return false;
    if (hasReturningGuestState()) {
        try { localStorage.setItem(GUEST_SEEN_KEY, "1"); } catch {}
        return false;
    }
    if (stored === null) return true;
    // Corrupt value: fall back to default and treat as seen so we don't nag.
    try { localStorage.setItem(GUEST_KEY, DEFAULT_BAND); } catch {}
    try { localStorage.setItem(GUEST_SEEN_KEY, "1"); } catch {}
    return false;
}

/** Show the parent-oriented age band picker, then call onDone. Idempotent. */
export function askGuestAgeBand(onDone: () => void): void {
    if (pickerDone) return;
    pickerDone = onDone;
    const overlay = document.getElementById("age-band-overlay");
    if (!overlay) {
        // Overlay missing: fall through to default so the story is not blocked.
        setGuestAgeBand(DEFAULT_BAND);
        const done = pickerDone;
        pickerDone = null;
        done?.();
        return;
    }
    overlay.hidden = false;
    setOverlayOpen("age-band-overlay", true);
    const first = overlay.querySelector<HTMLElement>(".ab-band");
    first?.focus();
}

function closeGuestAgePicker(): void {
    const overlay = document.getElementById("age-band-overlay");
    if (overlay) {
        overlay.hidden = true;
        setOverlayOpen("age-band-overlay", false);
    }
    const done = pickerDone;
    pickerDone = null;
    done?.();
}

function pickAndClose(band: AgeBand): void {
    setGuestAgeBand(band);
    closeGuestAgePicker();
}

function skipGuestAgePicker(): void {
    setGuestAgeBand(DEFAULT_BAND);
    closeGuestAgePicker();
}

/** Bind picker events once. Called from main boot. */
export function initGuestAgeBandPicker(): void {
    const overlay = document.getElementById("age-band-overlay");
    if (!overlay || overlay.dataset.bound) return;
    overlay.dataset.bound = "1";
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) skipGuestAgePicker();
    });
    overlay.querySelectorAll<HTMLElement>(".ab-band").forEach(btn => {
        btn.addEventListener("click", () => pickAndClose(btn.dataset.band as AgeBand));
    });
    overlay.querySelector<HTMLElement>(".ab-skip")?.addEventListener("click", skipGuestAgePicker);
    document.addEventListener("keydown", (e) => {
        if (!pickerDone || overlay.hidden) return;
        if (e.key === "Escape") skipGuestAgePicker();
    });
}

/** Transient URL override for guests only; never persisted. */
export function applyGuestUrlOverride(band: AgeBand): void {
    if (!isAgeBand(band)) return;
    guestUrlOverride = band;
    syncAgeBandUi();
}

/** Unified pinyin visibility: 3-4 always off; others respect profile pref, device pref, then age default. */
export function pinyinVisible(): boolean {
    const band = currentAgeBand();
    if (band === "3-4") return false;
    const child = selectedChild();
    const childPref = child?.prefs?.show_pinyin;
    if (typeof childPref === "boolean") return childPref;
    if (localStorage.getItem("taka_show_pinyin") === "1") return true;
    if (localStorage.getItem("taka_show_pinyin") === "0") return false;
    return AGE_POLICIES[band].pinyinDefault;
}

/** Sync the global pinyin visibility class and notify controls. Idempotent. */
export function syncPinyinUi(): void {
    document.body.classList.toggle("pinyin-off", !pinyinVisible());
    document.dispatchEvent(new Event("taka-pinyin-change"));
}

/** Sync body[data-age-band] and broadcast changes. Only emits when the value actually changes. */
export function syncAgeBandUi(): void {
    const band = currentAgeBand();
    const body = document.body;
    const prev = body.dataset.ageBand as AgeBand | undefined;
    if (prev === band) return;
    body.dataset.ageBand = band;
    document.dispatchEvent(new CustomEvent("taka-age-band-change", { detail: { band, prev } }));
}
