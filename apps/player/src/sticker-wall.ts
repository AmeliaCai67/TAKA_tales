// 3-4 纯图片贴纸墙（Task 13）：只呈现已静默记录的成就和发现。
// 视觉上无文字、数字和「还差几个」；每张贴纸用名字做可访问名称，点一下由塔卡读名字。
// 数据只读，打开/点击都不会重复写成就或发现记录。
import { unlockedAchievementDefs } from "./achievements";
import { discoveredCodexEntries } from "./codex";
import { currentAgeBand } from "./age-band";
import { isSpeechEnabled, playVoiceTapCue, stopSpeech } from "./speech";
import { ICON_ACHIEVEMENT_SM } from "./icons";
import { t } from "./i18n";

interface Sticker {
    key: string;
    name: string;
    icon?: string;
    image?: string;
}

const escHtml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

let overlay: HTMLElement | null = null;
let entry: HTMLButtonElement | null = null;

/** 贴纸墙只对 3-4 开放（无文字的纯图片入口）。
 *  2026-12-22 起 achievementStyle 三档统一 "full"，不能再拿它当门禁——否则 3-4 会凭空丢掉贴纸墙；
 *  这里改成直接按年龄段判定，行为与改动前完全一致。 */
function stickerWallAllowed(): boolean {
    return currentAgeBand() === "3-4";
}

function collectStickers(): Sticker[] {
    const achievements = unlockedAchievementDefs().map(a => ({
        key: "ach:" + a.id,
        name: a.name,
        icon: a.icon,
    }));
    const discoveries = discoveredCodexEntries().map(e => ({
        key: "codex:" + e.id,
        name: e.name,
        image: e.image,
    }));
    return [...achievements, ...discoveries];
}

function playStickerName(name: string): void {
    if (!isSpeechEnabled()) return;
    stopSpeech();
    playVoiceTapCue(name, () => { /* 只读名字，不导航 */ });
}

function renderSticker(sticker: Sticker): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sticker";
    btn.dataset.sticker = sticker.key;
    btn.setAttribute("aria-label", sticker.name);
    btn.innerHTML = sticker.icon
        ? `<span class="sticker-art" aria-hidden="true">${sticker.icon}</span>`
        : `<img src="${escHtml(sticker.image || "")}" alt="" loading="lazy">`;
    btn.addEventListener("click", () => playStickerName(sticker.name));
    return btn;
}

function closeStickerWall(): void {
    if (!overlay || overlay.hidden) return;
    stopSpeech();
    overlay.hidden = true;
    entry?.focus();
}

function trapFocus(e: KeyboardEvent): void {
    if (!overlay || overlay.hidden || e.key !== "Tab") return;
    const focusable = [...overlay.querySelectorAll<HTMLElement>("button")].filter(el => el.getClientRects().length);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === overlay)) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
    }
}

function ensureOverlay(): HTMLElement {
    if (overlay) return overlay;
    const el = document.createElement("div");
    el.id = "sticker-wall";
    el.className = "sticker-overlay";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t("ach.sticker_wall"));
    el.innerHTML = `<div class="sticker-panel">
        <button type="button" class="sticker-close" aria-label="${escHtml(t("codex.close"))}"></button>
        <div class="sticker-grid"></div>
    </div>`;
    el.addEventListener("click", e => { if (e.target === el) closeStickerWall(); });
    el.querySelector(".sticker-close")!.addEventListener("click", closeStickerWall);
    document.addEventListener("keydown", e => {
        if (e.key === "Escape" && overlay && !overlay.hidden) {
            e.preventDefault();
            closeStickerWall();
        }
        trapFocus(e);
    });
    document.body.appendChild(el);
    overlay = el;
    return el;
}

export function openStickerWall(): void {
    if (!stickerWallAllowed()) return;
    stopSpeech(); // 打开贴纸墙先停当前旁白，避免和贴纸朗读叠音
    const el = ensureOverlay();
    const grid = el.querySelector<HTMLElement>(".sticker-grid")!;
    grid.replaceChildren(...collectStickers().map(renderSticker));
    el.hidden = false;
    const first = el.querySelector<HTMLElement>(".sticker") || el.querySelector<HTMLElement>(".sticker-close");
    first?.focus();
}

/** 绑定 3-4 的纯图片入口。入口按年龄段判定显隐，切龄时同步。 */
export function initStickerWall(): void {
    if (!entry) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "sticker-btn";
        btn.innerHTML = ICON_ACHIEVEMENT_SM;
        btn.addEventListener("click", openStickerWall);
        entry = btn;
        const hud = document.querySelector(".hud");
        if (hud) hud.prepend(btn);
        else document.getElementById("stage")?.appendChild(btn);
    }
    const sync = () => {
        if (!entry) return;
        const allowed = stickerWallAllowed();
        entry.hidden = !allowed;
        entry.title = allowed ? t("ach.sticker_wall") : "";
        entry.setAttribute("aria-label", t("ach.sticker_wall"));
    };
    document.removeEventListener("taka-age-band-change", sync);
    document.removeEventListener("taka-language-applied", sync);
    document.addEventListener("taka-age-band-change", sync);
    document.addEventListener("taka-language-applied", sync);
    sync();
}
