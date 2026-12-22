// 设置：AI 开关（生成在服务端完成，M4 起本地不再存任何 key）+ 语音偏好
import { soundEffectsOn, setSoundEffects } from "./sfx";
import { themeControl } from "./theme";
import { overlayHolds } from './overlays';
import { t, applyStatic, lang } from "./i18n";
import { voiceGuidanceKind } from "./voice-guidance";
import type { VoiceCapability } from "./voice-capability";
import { applyTakaLook, clearTakaLook, currentTakaVoiceId, defaultTakaLook } from "./taka-look";
import { maybeStartTakaCustomization, customizationEnabled } from "./taka-customization";
import { voicePickerEnabled } from "./voice-picker";
import { pack } from "./pack";
import { session } from "./session";
import { api, ApiError } from "./api";
import { AGE_BANDS, type AgeBand, currentAgeBand, setGuestAgeBand, pinyinVisible, syncPinyinUi } from "./age-band";
import { uiIcon } from "./ui-icons";
import { uiV2Enabled, attachHoldAction, hasParentWriteAction, triggerParentWriteAction } from "./ui-v2";

interface AiSettings {
    enabled: boolean; // 允许选项 C 调服务端生成（游客不显示选项 C，开关只控制已登录状态）
}

const SETTINGS_KEY = "taka_ai_settings";
const DEFAULT_SETTINGS: AiSettings = { enabled: true };

export function loadSettings(): AiSettings {
    try {
        const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
        return { enabled: raw.enabled !== false }; // 历史遗留的 baseUrl/apiKey 字段直接忽略
    } catch { return { ...DEFAULT_SETTINGS }; }
}

/* ===== 语音偏好（朗读开关 / 主音量 / 是否朗读选项 / 基础语速） ===== */
interface SpeechPref {
    on: boolean;
    readChoices: boolean;
    rate: number;
    volume: number;
}

const SPEECH_KEY = "taka_speech";

function loadSpeechPref(): SpeechPref {
    const def: SpeechPref = { on: true, readChoices: true, rate: 0.95, volume: 1 };
    try {
        const saved = { ...def, ...JSON.parse(localStorage.getItem(SPEECH_KEY) || "{}") };
        saved.volume = Number.isFinite(saved.volume) ? Math.max(0, Math.min(1, saved.volume)) : 1;
        return saved;
    }
    catch { return def; }
}

export const speechPref: SpeechPref = loadSpeechPref();

export function saveSpeechPref(): void {
    localStorage.setItem(SPEECH_KEY, JSON.stringify(speechPref));
}

/* ===== 布局偏好（2026-08-31 绘本模式）：auto=宽度阈值判定 / book=强制绘本 / vn=强制小说 =====
 * 设置面板已不再暴露「页面布局」（2026-12-21）：历史遗留的本地偏好仍按原语义读取，
 * 只是没有入口再改它——layout.ts 的宽度阈值判定不受影响。 */
type LayoutPref = "auto" | "book" | "vn";
const LAYOUT_KEY = "taka_layout";

export function loadLayoutPref(): LayoutPref {
    const v = localStorage.getItem(LAYOUT_KEY);
    return v === "book" || v === "vn" ? v : "auto";
}

/* ===== 语速（2026-11-07：快捷倍速排已移除——横屏阅读器长按播放区即临时 2×，滑块走 speech.ts 的接线） ===== */

/** 滑块数值/读数跟随 speechPref.rate（语言切换等面板重渲后保持一致） */
function syncSpeechRateUi(): void {
    const slider = document.getElementById("sp-rate") as HTMLInputElement | null;
    if (slider && slider.value !== String(speechPref.rate)) slider.value = String(speechPref.rate);
    const rateVal = document.getElementById("sp-rate-val");
    if (rateVal) rateVal.innerText = Number(speechPref.rate).toFixed(2) + "x";
}

document.addEventListener("taka-rate-change", syncSpeechRateUi);
syncSpeechRateUi();

/* ===== 顶部状态条（AI 状态/提示共用） ===== */
let statusTimer: ReturnType<typeof setTimeout> | null = null;

export function showStatus(msg: string, ms?: number): void {
    const el = document.getElementById("ai-status")!;
    el.innerText = msg;
    el.classList.remove("wait-words"); // 错误/通知必须可见：等待词才压成读屏专用（voice-wait.ts）
    if (statusTimer) clearTimeout(statusTimer);
    if (msg && ms) {
        statusTimer = setTimeout(() => { document.getElementById("ai-status")!.innerText = ""; }, ms);
    }
}

/* ===== 设置面板 DOM 接线（2026-09-02 改版：即改即存，点面板外自动关闭；删保存/关闭钮；加退出登录） ===== */
/** 「保存并返回书架」处理器（main.ts 注入 engine.exitToShelf，避免 settings↔engine 循环依赖） */
let exitToShelfHandler: (() => void) | null = null;
export function setExitToShelfHandler(fn: () => void): void { exitToShelfHandler = fn; }
/** P0-1（spec §4.3）：语音退出经此复用同一 exitToShelf 通道（free-input 不能反向 import engine） */
export function requestExitToShelf(): void { exitToShelfHandler?.(); }

/** 「退出登录」处理器（main.ts 注入 auth.logoutEverywhere，同样防循环依赖） */
let logoutHandler: (() => void) | null = null;
export function setLogoutHandler(fn: () => void): void { logoutHandler = fn; }

/** 登录态查询（main.ts 注入 session 快照，控制「退出登录」显隐） */
let isLoggedInFn: (() => boolean) | null = null;
export function setIsLoggedInFn(fn: () => boolean): void { isLoggedInFn = fn; }

let openBooks: (() => void) | null = null;
let openCodex: (() => void) | null = null;
export function setDrawerCollections(books: () => void, codex: () => void): void { openBooks = books; openCodex = codex; }

/** 「家长后台」处理器（main.ts 注入 parent-gate.openParentDashboard，避免 settings ↔ parent-gate 模块环） */
let parentDashboardHandler: (() => void) | null = null;
export function setParentDashboardHandler(fn: (() => void) | null): void { parentDashboardHandler = fn; }

/** UX-01：语音能力查询（main.ts 注入 free-input.voiceCapable，避免 settings ↔ free-input 模块环）；
 *  家长区「语音说明」折叠项与 free-input 的家长说明共用同一能力判断。 */
let voiceCapableFn: (() => VoiceCapability) | null = null;
export function setVoiceCapabilityFn(fn: (() => VoiceCapability) | null): void { voiceCapableFn = fn; }

// UX-01 微信版图示：迷你浏览器窗口 + 右上角「···」→ 指向「在浏览器打开」的内联线稿（跟随主题色）
const WECHAT_STEP_SVG = `<svg viewBox="0 0 92 26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="1" y="3" width="56" height="20" rx="4"/><path d="M1 10h56"/><circle cx="6.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="10.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle class="rvh-dots" cx="45" cy="6.5" r="1.6" fill="currentColor" stroke="none"/><circle class="rvh-dots" cx="50" cy="6.5" r="1.6" fill="currentColor" stroke="none"/><circle class="rvh-dots" cx="55" cy="6.5" r="1.6" fill="currentColor" stroke="none"/><path d="M64 13h16m-4.5-3.5L80 13l-4.5 3.5"/></svg>`;

// 设置抽屉统一现代线条图标（18px、1.75px 线宽、纯 currentColor 绑定主题色，无硬编码亮黄）
const DRAWER_ICON_SHELF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19v20H6.5a2.5 2.5 0 0 1 0-5H19"/><path d="M9 10h6"/></svg>`;

export function initSettingsPanel(): void {
    const settingsBtn = document.getElementById("settings-btn") as HTMLButtonElement;
    if (uiV2Enabled()) {
        settingsBtn.innerHTML = `<svg class="parent-lock-ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22"/></svg><svg class="parent-lock-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/><circle cx="12" cy="16" r="1.2" fill="currentColor" stroke="none"/></svg>`;
        settingsBtn.setAttribute("data-i18n-title", "reader.parent_lock_title");
        settingsBtn.setAttribute("data-i18n-label", "reader.parent_lock_title");
        settingsBtn.title = t("reader.parent_lock_title");
        settingsBtn.setAttribute("aria-label", t("reader.parent_lock_title"));
    } else {
        settingsBtn.innerHTML = `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m13 4 6 .3 1 4 3 1.5 4-1 3 5-3 3v3l2 3-4 4-3-2-3 1-1.5 4-6-.4-.8-4-3-1.6-4 1-2.7-5 3-2.8v-3l-2-3 4-4 3 2 3-1Z" transform="translate(0 -1) scale(.96)"/><circle cx="16" cy="16" r="4.8"/></svg>`;
    }
    document.querySelector("#sp-toshelf .sp-shelf-ico")!.innerHTML = DRAWER_ICON_SHELF;
    const sfxButton = document.getElementById('sfx-btn')!;
    const syncSfx = () => sfxButton.setAttribute('aria-pressed', String(soundEffectsOn()));
    syncSfx();
    sfxButton.onclick = () => { setSoundEffects(!soundEffectsOn()); syncSfx(); };
    const s = loadSettings();
    const enabledEl = document.getElementById("sp-enabled") as HTMLInputElement;
    const readChoicesEl = document.getElementById("sp-readchoices") as HTMLInputElement;
    enabledEl.checked = s.enabled;
    readChoicesEl.checked = speechPref.readChoices;
    const pinyinEl = document.getElementById("sp-pinyin") as HTMLInputElement;
    const pinyinRow = pinyinEl.closest<HTMLElement>(".sp-toggle");
    const syncPinyinSwitch = () => {
        const visible = pinyinVisible();
        pinyinEl.checked = visible;
        if (pinyinRow) pinyinRow.hidden = currentAgeBand() === "3-4";
    };
    syncPinyinSwitch();
    syncPinyinUi();
    pinyinEl.onchange = async () => {
        if (currentAgeBand() === "3-4") return; // 3-4 不允许覆盖
        const show = pinyinEl.checked;
        const child = session.children.find(c => c.id === session.childId);
        if (!child) {
            localStorage.setItem("taka_show_pinyin", show ? "1" : "0");
            syncPinyinUi();
            return;
        }
        // 登录态只写当前档案，不写本机键：否则会串到其他孩子和退出后的游客
        const before = child.prefs;
        child.prefs = { ...before, show_pinyin: show };
        syncPinyinUi();
        try {
            const updated = await api.patchChild(child.id, { prefs: { show_pinyin: show } });
            const i = session.children.findIndex(c => c.id === updated.id);
            if (i >= 0) session.children[i] = updated;
        } catch (e) {
            child.prefs = before;
            const msg = e instanceof ApiError ? e.message : String(e);
            showStatus(t("settings.sync_failed") + msg, 3000);
        }
        syncPinyinUi();
    };
    document.addEventListener("taka-age-band-change", syncPinyinUi);
    document.addEventListener("taka-pinyin-change", syncPinyinSwitch);
    // 年龄段：游客可改（分段切换器 + 隐藏 select 双向同步）；登录态只展示当前档案年龄
    const ageBandEl = document.getElementById("sp-age-band") as HTMLSelectElement | null;
    const ageSegBtns = [...document.querySelectorAll<HTMLButtonElement>("#rd-age-seg [data-age-seg]")];
    if (ageBandEl) {
        const syncAgeBandSelect = () => {
            const band = currentAgeBand();
            const valueChanged = ageBandEl.value !== band;
            if (valueChanged) ageBandEl.value = band;
            const loggedIn = !!session.token;
            const disabledChanged = ageBandEl.disabled !== loggedIn;
            ageBandEl.disabled = loggedIn;
            for (const btn of ageSegBtns) {
                const active = btn.dataset.ageSeg === band;
                btn.setAttribute("aria-checked", String(active));
                btn.disabled = loggedIn;
            }
            if (valueChanged || disabledChanged) ageBandEl.dispatchEvent(new Event("picker-sync"));
        };
        syncAgeBandSelect();
        document.addEventListener("taka-age-band-change", syncAgeBandSelect);
        document.addEventListener("taka-pinyin-change", syncAgeBandSelect);
        ageBandEl.onchange = () => {
            const band = ageBandEl.value as AgeBand;
            if (!AGE_BANDS.includes(band)) return;
            if (session.token) return; // 登录态不本地伪切换
            setGuestAgeBand(band);
        };
        for (const btn of ageSegBtns) {
            btn.onclick = () => {
                const band = btn.dataset.ageSeg as AgeBand;
                if (!AGE_BANDS.includes(band) || session.token) return;
                ageBandEl.value = band;
                setGuestAgeBand(band);
            };
        }
    }
    // 塔卡外观重置：仅清存储并恢复默认外观，不重渲场景、不扣电、不重播旁白
    const lookResetBtn = document.getElementById("sp-taka-look-reset") as HTMLButtonElement | null;
    if (lookResetBtn) {
        lookResetBtn.onclick = () => {
            try {
                clearTakaLook(pack().id, session.childId);
            } catch {
                // 包未就绪时静默忽略
            }
            applyTakaLook(defaultTakaLook());
            syncTakaVoiceRow();
        };
    }
    // 塔卡声线：设置面板常驻重选入口；声线选择暂停开放时整行隐藏（含标签）
    const takaVoiceRow = document.getElementById("sp-taka-voice-row");
    const takaVoiceBtn = document.getElementById("sp-taka-voice") as HTMLButtonElement | null;
    const voiceEntryOpen = voicePickerEnabled() && customizationEnabled();
    if (takaVoiceRow) takaVoiceRow.hidden = !voiceEntryOpen;
    const syncTakaVoiceRow = () => {
        if (!takaVoiceBtn) return;
        takaVoiceBtn.hidden = !voiceEntryOpen;
        takaVoiceBtn.textContent = t("customization.voice_" + currentTakaVoiceId(pack().id));
    };
    if (takaVoiceBtn) {
        syncTakaVoiceRow();
        takaVoiceBtn.onclick = () => {
            closePanel(true, false);
            const editor = maybeStartTakaCustomization(pack().id, false, (look) => {
                applyTakaLook(look);
                syncTakaVoiceRow();
                document.getElementById("settings-btn")?.focus();
            });
            if (!editor) document.getElementById("settings-btn")?.focus();
        };
    }
    // 塔卡重新上色：用户主动入口，不受首次进故事的 hasResume 限制；点击后关抽屉再开工作台
    const lookEditRow = document.getElementById("sp-taka-look-edit-row");
    const lookEditBtn = document.getElementById("sp-taka-look-edit") as HTMLButtonElement | null;
    if (lookEditRow) lookEditRow.hidden = !customizationEnabled();
    if (lookEditBtn) {
        lookEditBtn.onclick = () => {
            closePanel(true, false);
            const editor = maybeStartTakaCustomization(pack().id, false, (look) => {
                applyTakaLook(look);
                syncTakaVoiceRow();
                document.getElementById("settings-btn")?.focus();
            });
            if (!editor) document.getElementById("settings-btn")?.focus();
        };
    }
    const panel = document.getElementById("settings-panel")!;
    const overlay = document.getElementById("settings-overlay")!;
    document.body.appendChild(overlay); // 独立层，避开 #stage / 翻页的堆叠与裁切。
    // Step 1（ui-2.0）：在家长面板顶部承接收口后的「家长帮写」入口（仅自由输入场景可见）
    const parentWriteSection = document.createElement("section");
    parentWriteSection.className = "rd-section";
    parentWriteSection.id = "rd-parent-write-row";
    parentWriteSection.hidden = !hasParentWriteAction();
    const parentWriteBtn = document.createElement("button");
    parentWriteBtn.id = "rd-parent-write-btn";
    parentWriteBtn.type = "button";
    parentWriteBtn.innerHTML = `${uiIcon("pen")}<span data-i18n="engine.parent_write">${t("engine.parent_write")}</span>`;
    parentWriteSection.appendChild(parentWriteBtn);
    panel.querySelector(".rd-heading")!.after(parentWriteSection);
    const syncParentWriteRow = () => {
        parentWriteSection.hidden = !(uiV2Enabled() && hasParentWriteAction());
    };
    document.addEventListener("taka-parent-write-change", syncParentWriteRow);
    document.getElementById("rd-theme")!.innerHTML = themeControl();
    for (const [id, host] of [["lang-toggle","rd-language"],["speech-btn","rd-speech"],["log-btn","rd-log"],["ach-btn","rd-ach"],["parent-btn","rd-parent"]]) {
        document.getElementById(host)!.appendChild(document.getElementById(id)!);
    }
    // 语言分段切换器（[ 中文 | EN ]）与 #lang-toggle 联动
    const langSegBtns = [...document.querySelectorAll<HTMLButtonElement>("#rd-lang-seg [data-lang-seg]")];
    const syncLangSeg = () => {
        for (const btn of langSegBtns) {
            btn.setAttribute("aria-checked", String(btn.dataset.langSeg === lang));
        }
    };
    syncLangSeg();
    document.addEventListener("taka-language-applied", syncLangSeg);
    for (const btn of langSegBtns) {
        btn.onclick = () => {
            if (btn.dataset.langSeg && btn.dataset.langSeg !== lang) {
                document.getElementById("lang-toggle")?.click();
            }
        };
    }
    // 阻塞-2：设置抽屉内直接的「家长后台」入口（触屏/桌面同等可用；未登录点开会先弹家长登录弹窗）
    // 抽屉里的导航行整行可点、右侧只有一枚 chevron，按钮本体不渲染图标
    const dashBtn = document.createElement("button");
    dashBtn.id = "rd-dash-btn";
    dashBtn.type = "button";
    dashBtn.setAttribute("aria-label", t("reader.parent_dashboard"));
    document.getElementById("rd-dash")!.appendChild(dashBtn);
    dashBtn.onclick = () => { closePanel(true, false); parentDashboardHandler?.(); };
    document.querySelector(".hud")!.prepend(document.getElementById("settings-btn")!);
    document.getElementById("reader-back")!.onclick = () => exitToShelfHandler?.();

    // 即改即存：两个开关直接落盘
    enabledEl.onchange = () => {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify({ enabled: enabledEl.checked } satisfies AiSettings));
        document.dispatchEvent(new Event('taka-free-input-pref-change'));
    };
    readChoicesEl.onchange = () => {
        speechPref.readChoices = readChoicesEl.checked;
        saveSpeechPref();
        document.dispatchEvent(new Event('taka-read-choices-change'));
    };

    // UX-01（P1-11）：家长区「语音说明」折叠项——打开面板时按同一能力结果（voiceCapable + UA）
    // 决定存在与否：语音可用时整体不存在（#rd-voice-help 不渲染）；已构建则复用同一节点，
    // 关闭再打开不重复插入。文案走 data-i18n，语言切换由 applyStatic 同步。
    const ensureVoiceHelp = () => {
        const existing = document.getElementById("rd-voice-help-wrap");
        const kind = voiceGuidanceKind({ capable: voiceCapableFn ? voiceCapableFn() === 'available' : false, userAgent: navigator.userAgent });
        if (kind === "none") { existing?.remove(); return; }
        if (existing) return; // 同一能力结果：不重复插入
        const details = document.createElement("details");
        details.className = "rd-voice-help";
        details.id = "rd-voice-help-wrap";
        const summary = document.createElement("summary");
        summary.id = "rd-voice-help-summary";
        summary.setAttribute("data-i18n", "reader.voice_help");
        const body = document.createElement("div");
        body.id = "rd-voice-help";
        body.setAttribute("role", "note");
        const text = document.createElement("p");
        text.className = "rvh-text";
        text.setAttribute("data-i18n", kind === "wechat" ? "engine.voice_guide_wechat" : "engine.voice_guide_generic");
        body.appendChild(text);
        if (kind === "wechat") { // 微信版附轻量「··· → 在浏览器打开」图示（内联 SVG + 文字）
            const step = document.createElement("div");
            step.className = "rvh-diagram";
            step.innerHTML = WECHAT_STEP_SVG + `<span data-i18n="reader.voice_help_step"></span>`;
            body.appendChild(step);
        }
        details.appendChild(summary);
        details.appendChild(body);
        document.getElementById("rd-dash-row")!.after(details);
        applyStatic(details); // 即时填充文案（语言切换再由全局 applyStatic 覆盖）
    };

    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    let opener: HTMLElement | null = null;
    // 遮罩暂停广播（2026-10-31）：设置抽屉打开/真正关闭时通知引擎冻结/恢复分页阅读。
    // 关闭延迟到 finish()（淡出完成后）——淡出中重开（closeTimer 被清）不会发 false，避免恢复又立刻再暂停的抖动。
    const notifyOverlay = (open: boolean) =>
        document.dispatchEvent(new CustomEvent("taka-overlay-pause", { detail: { kind: "settings", open } }));
    const closePanel = (immediate = false, restore = true) => {
        if (closeTimer) clearTimeout(closeTimer);
        overlay.classList.remove("is-open");
        document.getElementById("settings-btn")!.setAttribute("aria-expanded", "false");
        const finish = () => {
            panel.hidden = true; overlay.hidden = true;
            notifyOverlay(false);
            document.getElementById("stage")!.inert = overlayHolds.active;
            if (!overlayHolds.active) document.getElementById("stage")!.removeAttribute("aria-hidden");
            if (restore) {
                const target = opener?.isConnected && opener.getClientRects().length ? opener : document.querySelector<HTMLElement>('.shell-tools summary, #settings-btn');
                target?.focus();
            }
        };
        if (immediate || matchMedia('(prefers-reduced-motion:reduce)').matches) finish();
        else closeTimer = setTimeout(finish, 280);
    };
    const openPanel = () => {
        if (closeTimer) clearTimeout(closeTimer);
        opener = document.activeElement as HTMLElement;
        overlay.hidden = false; panel.hidden = false;
        notifyOverlay(true);
        ensureVoiceHelp(); // UX-01：打开面板时按当前能力结果决定「语音说明」显隐（见下）
        syncPinyinUi(); // 登录/退出不一定改变年龄段，开面板时按当前身份重对一次开关与年龄下拉
        requestAnimationFrame(() => overlay.classList.add("is-open"));
        const shelf = document.getElementById("shelf-screen")!;
        document.getElementById("sp-toshelf")!.style.display = shelf.hidden ? "" : "none";
        document.getElementById("sp-logout")!.hidden = !(isLoggedInFn && isLoggedInFn());
        // 阻塞-2：「家长入口」「家长后台」两行登录后也保留可见（入口不再藏进孩子下拉）
        document.getElementById("rd-parent-row")!.hidden = false;
        document.getElementById("rd-dash-row")!.hidden = false;
        syncParentWriteRow();
        document.getElementById("sp-energy-value")!.textContent = document.getElementById("battery-text")!.textContent;
        document.getElementById("settings-btn")!.setAttribute("aria-expanded", "true");
        panel.focus();
        document.getElementById("stage")!.inert = true;
        document.getElementById("stage")!.setAttribute("aria-hidden", "true");
    };
    parentWriteBtn.onclick = () => {
        closePanel(true, false);
        triggerParentWriteAction();
    };
    settingsBtn.setAttribute("aria-controls", "settings-panel");
    settingsBtn.setAttribute("aria-expanded", "false");
    if (uiV2Enabled()) {
        let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
        attachHoldAction(settingsBtn, {
            durationMs: 2000,
            onProgress: p => {
                settingsBtn.style.setProperty("--hold-progress", p.toFixed(3));
            },
            onComplete: () => {
                if (overlay.hidden || !overlay.classList.contains("is-open")) openPanel();
                else closePanel();
            },
            onCancel: () => {
                settingsBtn.classList.remove("is-nudge");
                void settingsBtn.offsetWidth;
                settingsBtn.classList.add("is-nudge");
                if (nudgeTimer) clearTimeout(nudgeTimer);
                nudgeTimer = setTimeout(() => settingsBtn.classList.remove("is-nudge"), 360);
                showStatus(t("reader.parent_lock_hint"), 1800);
            },
        });
    } else {
        settingsBtn.onclick = e => {
            e.stopPropagation();
            if (overlay.hidden || !overlay.classList.contains('is-open')) openPanel(); else closePanel();
        };
    }
    document.getElementById("settings-close")!.onclick = () => closePanel();
    overlay.addEventListener('pointerdown', e => { if (e.target === overlay) closePanel(); });
    overlay.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
        if (e.key !== 'Tab') return;
        const focusable = [...panel.querySelectorAll<HTMLElement>('button,select,input,summary,[tabindex="0"]')].filter(el=>!el.hasAttribute('disabled') && el.getClientRects().length);
        const first = focusable[0], last = focusable[focusable.length-1];
        if (e.shiftKey && (document.activeElement===first || document.activeElement===panel)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && (document.activeElement===last || document.activeElement===panel)) { e.preventDefault(); first?.focus(); }
    });
    for (const id of ['log-btn','ach-btn','parent-btn']) {
        document.getElementById(id)!.addEventListener('click', () => closePanel(true, false), { capture:true });
    }
    document.getElementById('rd-books')!.onclick = () => { closePanel(true, false); openBooks?.(); };
    document.getElementById('rd-codex')!.onclick = () => { closePanel(true, false); openCodex?.(); };
    document.getElementById("sp-toshelf")!.onclick = () => {
        closePanel(true, false);
        if (exitToShelfHandler) exitToShelfHandler();
    };
    document.getElementById("sp-logout")!.onclick = () => {
        closePanel(true, false);
        if (logoutHandler) logoutHandler();
    };
}
