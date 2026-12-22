// 故事书架：进大门后的选故事界面（多故事的入口框架，M6 前奏）
// 角标三态：新故事 / 进行中 / 已读完·再听一遍；卡片附成就计数
// 登录后左上角可切换孩子（切换后角标/成就随孩子隔离的存储而变）
import { loadStoriesIndex } from "./story";
import { ICON_CHILD, ICON_LOG, ICON_CODEX, ICON_SETTINGS, ICON_PARENT } from "./icons";
import { themeOptions, PICKER_CHEVRON } from "./theme";
import type { StoryMeta } from "./story";
import { session, selectedChild } from "./session";
import { selectChild, openParentModal } from "./auth";
import { openParentDashboard } from "./parent-gate";
import { openArchive } from "./archive";
import { openCodexPanel } from "./codex";
import { switchLang } from "./language-switch";
import { lang, t } from "./i18n";
import { loadLocalProgress } from "./progress";
import { speechPref } from "./settings";
import { renderBadges, clearBadge } from "./badge";
import { unlockedAchievementIds } from "./achievements";
import { ICON_ACHIEVEMENT_SM } from "./icons";
import { setUiV2ReaderActive } from "./ui-v2";

let pickHandler: (s: StoryMeta) => void = () => {};
let knownStories: StoryMeta[] | undefined;

export function initShelf(onPick: (s: StoryMeta) => void): void {
    pickHandler = onPick;
}

export function shelfVisible(): boolean {
    const el = document.getElementById("shelf-screen");
    return !!el && !el.hidden;
}

export function hideShelf(): void {
    document.getElementById("shelf-screen")!.hidden = true;
    document.body.classList.remove("on-shelf");
}

export function showShelf(preparedStories?: StoryMeta[]): Promise<void> {
    setUiV2ReaderActive(false);
    if (preparedStories?.length) knownStories = preparedStories;
    const el = document.getElementById("shelf-screen")!;
    el.hidden = false;
    document.body.classList.add("on-shelf"); // 书架模式：藏起 emoji 工具组，换 iBooks 风顶栏
    return render(el, preparedStories ?? knownStories);
}

function badgeOf(s: StoryMeta): { cls: string; text: string } {
    const p = loadLocalProgress(s.id);
    if (!p) return { cls: "new", text: t("shelf.badge_new") };
    if (p.lastEnding) return { cls: "done", text: t("shelf.badge_done") };
    return { cls: "going", text: t("shelf.badge_going") };
}

async function render(el: HTMLElement, preparedStories?: StoryMeta[]): Promise<void> {
    const stories = preparedStories ?? await loadStoriesIndex();
    if (!shelfVisible()) return; // 拉索引期间已进故事，别覆盖
    if (stories.length) knownStories = stories;

    const child = selectedChild();
    const chip = session.token
        ? `<button class="shelf-child" id="shelf-child-btn" aria-expanded="false" aria-controls="shelf-child-menu"><span class="sc-fish">${ICON_CHILD}</span><span class="shelf-child-name">${child ? child.nickname : t("shelf.pick_child")}</span>${PICKER_CHEVRON}</button>`
        : "";
    const unlocked = new Set(unlockedAchievementIds());
    // i18n：en 模式用 index.json 的 alt.en 字段（sync-content 内联）
    const titleOf = (s: StoryMeta) => lang === "en" ? (s.alt?.en?.title || s.title) : s.title;
    const summaryOf = (s: StoryMeta) => lang === "en" ? (s.alt?.en?.summary || s.summary) : s.summary;
    const achOf = (s: StoryMeta) => {
        const got = s.achIds.filter(id => unlocked.has(id)).length;
        if (!s.achIds.length) return "";
        /* UX-07（P2-8）：成就徽章独立放封面区（不再挤在阅读状态旁的 sc-foot/jh-foot 里）；
           aria 带完整数量（「已得 5 个成就，共 8 个」），可见文本带「成就」字样。 */
        return `<span class="sc-ach" aria-label="${t("shelf.ach_badge_aria", { got, total: s.achIds.length })}"><span class="sc-ach-ico">${ICON_ACHIEVEMENT_SM}</span><span class="sc-ach-text">${t("shelf.ach_badge", { got, total: s.achIds.length })}</span></span>`;
    };
    const coverOf = (s: StoryMeta) => s.cover
        ? `<img class="sc-cover" src="${s.cover}" alt="${titleOf(s)} cover">`
        : `<div class="sc-cover sc-cover-empty">${t("shelf.cover_fallback")}</div>`;
    const stepChip = (n: number, hero: boolean) => `<span class="jc-step${hero ? " hero" : ""}">${n}</span>`;

    // 旅程化（2026-10-07，spec: docs/superpowers/specs/2026-10-07-chapter-flow-and-shelf-journey.md）：
    // hero = 第一个非「已读完」的章（下一步该读哪章的直接翻译）；全部读完 hero 回 ch01 + 祝贺行（D2.3）。
    // DOM 兼容不变式（D2.5）：hero 排第一、副卡保持 index 数组序 → 冷启动顺序与旧 .shelf-grid 逐位相同，
    // 既有 e2e 的 .shelf-card nth 选择器零改动成立。
    const badges = stories.map(s => badgeOf(s));
    const heroIdx = badges.findIndex(b => b.cls !== "done");
    const allDone = heroIdx < 0;
    const heroI = allDone ? 0 : heroIdx;
    const hero = stories[heroI];
    const hb = badges[heroI];

    const heroCard = hero ? `<button class="shelf-card journey-hero" data-id="${hero.id}">
        ${stepChip(heroI + 1, true)}
        ${coverOf(hero)}
        ${achOf(hero)}
        <div class="jh-body">
            <div class="jh-kicker">${t("shelf.chapter_n", { n: heroI + 1 })} · ${t("shelf.up_next")}</div>
            <div class="jh-title">${titleOf(hero)}</div>
            <div class="jh-summary">${summaryOf(hero) || ""}</div>
            <div class="jh-foot"><span class="sc-badge ${hb.cls}">${hb.text}</span></div>
            <span class="jh-cta">${t(hb.cls === "going" ? "shelf.hero_continue" : "shelf.hero_start")}</span>
        </div>
    </button>` : "";

    // 副卡之间的箭头连接件（≥900px 才显示，CSS 控制）；入场动效按序 +60ms 递增
    const rowCards = stories
        .map((s, i) => ({ s, i }))
        .filter(x => x.i !== heroI)
        .map((x, k) => {
            const b = badges[x.i];
            return `<button class="shelf-card journey-card" data-id="${x.s.id}" style="animation-delay:${60 * (k + 1)}ms">
            ${stepChip(x.i + 1, false)}
            ${coverOf(x.s)}
            ${achOf(x.s)}
            <div class="sc-body">
                <div class="sc-title">${titleOf(x.s)}</div>
                <div class="sc-summary">${summaryOf(x.s) || ""}</div>
                <div class="sc-foot"><span class="sc-badge ${b.cls}">${b.text}</span></div>
            </div>
        </button>`;
        });
    const journeyRow = `<div class="journey-row">${rowCards.join(`<span class="journey-link" aria-hidden="true"></span>`)}</div>`;
    const doneLine = allDone ? `<div class="journey-done-line"><span class="jdl-ico">${ICON_ACHIEVEMENT_SM}</span>${t("shelf.all_done")}</div>` : "";

    el.innerHTML = `
        <div class="shelf-topbar">
            <span class="shell-logo">${lang === "en" ? "TAKA" : "塔卡"}</span>
            <div class="st-actions">
                ${chip}
                ${`<button data-act="parent">${ICON_PARENT}${t("gate.parent")}</button>`}
                <details class="shell-tools"><summary>${ICON_SETTINGS}<span>${t("shell.tools")}</span></summary>
                    <div class="shell-tool-menu">
                        <button data-act="speech">${speechPref.on ? t("shelf.speech_on") : t("shelf.speech_off")}</button>
                        <button data-act="settings">${t("shelf.settings")}</button>
                        <button class="lang-toggle" data-act="lang">中 / EN</button>
                        <div class="shell-theme">
                            <span class="st-theme-label">${t("shell.theme")}</span>
                            ${themeOptions().map(o => `<button type="button" data-theme-option="${o.value}" aria-selected="${o.selected}"><span class="picker-check" aria-hidden="true">✓</span><span>${o.label}</span></button>`).join("")}
                        </div>
                    </div>
                </details>
            </div>
        </div>
        <div class="shelf-inner">
            <div class="shell-desk-head"><div><h1 class="shelf-title">${t("shell.shelf_title")}</h1><p>${t("shell.shelf_note")}</p></div>
                <div class="shell-collections">
                    <button data-act="books">${ICON_LOG}${t("shelf.books")}</button>
                    <button data-act="codex">${ICON_CODEX}${t("shelf.codex")}</button>
                    <button data-act="ach">${ICON_ACHIEVEMENT_SM}${t("shelf.ach")}</button>
                </div>
            </div>
            <div class="shelf-journey"><div class="shell-hero-stack">${heroCard}</div>${journeyRow}${doneLine}</div>
            <p class="shell-footer">${t("shell.shelf_footer")}</p>
        </div>`;

    // 顶栏按钮复用隐藏 emoji 按钮的既有接线（成就/语音/设置）；「家 长」登录前后都显示（阻塞-2：
    // 登录后不再只藏在孩子下拉里；旧 spec §2.4 的「仅未登录显示」已被取代）
    el.querySelector('[data-act="books"]')!.addEventListener("click", () => { clearBadge("books"); void openArchive(); });
    el.querySelector('[data-act="codex"]')!.addEventListener("click", () => { clearBadge("codex"); void openCodexPanel(); });
    el.querySelector('[data-act="ach"]')!.addEventListener("click", () => { clearBadge("ach"); document.getElementById("ach-btn")!.click(); });
    el.querySelector('[data-act="settings"]')!.addEventListener("click", () => document.getElementById("settings-btn")!.click());
    el.querySelector('[data-act="parent"]')?.addEventListener("click", () => void openParentModal());
    el.querySelector('[data-act="lang"]')!.addEventListener("click", () => void switchLang(lang === "zh" ? "en" : "zh"));
    el.querySelector('[data-act="speech"]')!.addEventListener("click", () => {
        document.getElementById("speech-btn")!.click();
        showShelf(); // 重渲刷新「语音 · 开/关」文案
    });
    renderBadges(); // 按 localStorage 未读状态，给「如我所书/成就/记忆库」按钮加橙黄点

    el.querySelectorAll<HTMLElement>(".shelf-card").forEach(card => {
        card.onclick = () => {
            const s = stories.find(x => x.id === card.dataset.id);
            if (s) pickHandler(s);
        };
    });

    el.querySelectorAll<HTMLElement>(".shelf-card").forEach(card => {
        card.addEventListener("pointermove", e => {
            if (!matchMedia('(hover:hover) and (pointer:fine)').matches || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
            const r=card.getBoundingClientRect();
            card.style.setProperty('--rx',(-(e.clientY-r.top-r.height/2)/r.height*3).toFixed(2)+'deg');
            card.style.setProperty('--ry',((e.clientX-r.left-r.width/2)/r.width*3).toFixed(2)+'deg');
        });
        card.addEventListener('pointerleave',()=>{card.style.removeProperty('--rx');card.style.removeProperty('--ry');});
    });
    el.querySelectorAll('.shell-tool-menu button').forEach(b=>b.addEventListener('click',()=>el.querySelector('details')?.removeAttribute('open')));
    el.querySelector('details')?.addEventListener('keydown', e=>{if((e as KeyboardEvent).key==='Escape')el.querySelector('details')?.removeAttribute('open');});

    const chipBtn = el.querySelector<HTMLElement>("#shelf-child-btn");
    if (chipBtn) chipBtn.onclick = (e) => { e.stopPropagation(); toggleChildMenu(el, chipBtn); };
}

function toggleChildMenu(el: HTMLElement, anchor: HTMLElement): void {
    const old = el.querySelector("#shelf-child-menu");
    if (old) { old.dispatchEvent(new Event("menu-dismiss")); return; }

    const overlay = document.createElement("div");
    overlay.className = "shelf-child-menu-overlay";
    overlay.addEventListener("pointerdown", (e) => { e.stopPropagation(); closeMenu(); });

    const menu = document.createElement("div");
    menu.id = "shelf-child-menu";
    menu.className = "shelf-child-menu";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", t("shelf.pick_child"));
    anchor.setAttribute("aria-expanded", "true");

    const dismiss = new AbortController();
    const closeMenu = () => {
        menu.remove();
        overlay.remove();
        anchor.setAttribute("aria-expanded", "false");
        dismiss.abort();
    };
    menu.addEventListener("menu-dismiss", closeMenu, { once: true });

    for (const c of session.children) {
        const b = document.createElement("button");
        b.className = c.id === session.childId ? "active" : "";
        b.setAttribute("aria-pressed", String(c.id === session.childId));
        b.innerText = (c.id === session.childId ? "✓ " : "") + c.nickname;
        b.onclick = async (e) => {
            e.stopPropagation();
            closeMenu();
            await selectChild(c.id); // afterChildSelect 钩子会触发书架重渲
            if (shelfVisible()) showShelf();
        };
        menu.appendChild(b);
    }
    // 「＋ 添加孩子」→ 家长弹窗（管理面：添加孩子/退出登录）。已登录时 chip 下拉是唯一家长枢纽（spec §2.2）
    const add = document.createElement("button");
    add.className = "scm-add";
    add.innerText = t("shelf.add_child");
    add.onclick = (e) => {
        e.stopPropagation();
        closeMenu();
        void openParentModal();
    };
    menu.appendChild(add);
    // 家长后台入口：独立 Vue dashboard；阻塞-2 起走 parent-gate（2 秒轻门槛 + 换票 + 同标签跳转）
    const divider = document.createElement("div");
    divider.className = "scm-divider";
    menu.appendChild(divider);
    const dash = document.createElement("button");
    dash.className = "scm-dash";
    dash.innerHTML = `<span class="ui-icon">${ICON_PARENT}</span><span>${t("shelf.dashboard")}</span>`;
    dash.onclick = (e) => {
        e.stopPropagation();
        closeMenu();
        openParentDashboard();
    };
    menu.appendChild(dash);

    const place = () => {
        const r = anchor.getBoundingClientRect();
        if (window.innerWidth < 560) {
            menu.classList.add("scm-narrow");
            menu.style.removeProperty("top");
            menu.style.removeProperty("left");
            menu.style.removeProperty("right");
            menu.style.removeProperty("bottom");
        } else {
            menu.classList.remove("scm-narrow");
            const m = menu.getBoundingClientRect();
            const w = m.width;
            const h = m.height;
            const left = Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12));
            const top = Math.max(12, Math.min(r.bottom + 6, window.innerHeight - h - 12));
            menu.style.left = left + "px";
            menu.style.top = top + "px";
            menu.style.right = "auto";
            menu.style.bottom = "auto";
        }
    };

    menu.style.visibility = "hidden";
    el.appendChild(overlay);
    el.appendChild(menu);
    place();
    menu.style.visibility = "";

    (menu.querySelector<HTMLButtonElement>("button.active") || menu.querySelector<HTMLButtonElement>("button"))?.focus();
    menu.addEventListener("keydown", e => {
        if (e.key === "Escape") { e.preventDefault(); closeMenu(); anchor.focus(); return; }
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button")];
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        let next: number | null = null;
        if (e.key === "ArrowDown") next = (current + 1) % buttons.length;
        if (e.key === "ArrowUp") next = (current - 1 + buttons.length) % buttons.length;
        if (e.key === "Home") next = 0;
        if (e.key === "End") next = buttons.length - 1;
        if (next !== null) { e.preventDefault(); buttons[next]?.focus(); }
    });

    window.addEventListener("resize", () => { if (menu.isConnected) place(); }, { signal: dismiss.signal });
    window.addEventListener("orientationchange", () => { if (menu.isConnected) place(); }, { signal: dismiss.signal });
    el.addEventListener("scroll", () => closeMenu(), { signal: dismiss.signal, passive: true });

    setTimeout(() => {
        if (!menu.isConnected) return;
        document.addEventListener("pointerdown", ev => {
            if (!menu.contains(ev.target as Node) && !anchor.contains(ev.target as Node)) closeMenu();
        }, { signal: dismiss.signal });
    }, 0);
}
