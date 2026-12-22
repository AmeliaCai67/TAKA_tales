import { errorMessage } from "./errors";
import { playConfirm } from "./sfx";
// 家长入口：邮箱验证码登录 → 孩子档案选择/新建 → 断点续玩与成就上云
// 未登录完全可玩（本地存储），登录是「家长动作」，不挡孩子
import { pack } from "./pack";
import { ICON_PARENT } from "./icons";
import { api, ApiError } from "./api";
import { session, setToken, setChild, clearSession } from "./session";
import { syncFromServer, carryGuestAchievements } from "./achievements";
import { syncAgeBandUi, syncPinyinUi, markGuestAgeBandSeen, type AgeBand } from "./age-band";
import { setResumePoint } from "./engine";
import { cleanupFreeInput } from "./free-input";
import { applyTakaLook, loadTakaLook } from "./taka-look";
import { showStatus } from "./settings";
import { t } from "./i18n";
import { openParentDashboard, setOpenParentModalHandler } from "./parent-gate";
import { createSendCodeCooldown } from "../../../packages/login-ui/login-cooldown";

// parent-gate 未登录时回弹家长登录弹窗；注入而非反向 import（避免模块环 + TDZ，AGENTS.md 踩坑 3）
setOpenParentModalHandler(() => openParentModal());

function syncParentBtn(): void {
    const btn = document.getElementById("parent-btn")!;
    if (!btn.dataset.iconSet) { btn.innerHTML = ICON_PARENT; btn.dataset.iconSet = "1"; }
    // 阻塞-2：登录后也保留可见的「家长」入口，不再只藏在孩子名字下拉里（点开 = 家长弹窗）
    btn.style.display = "";
    const child = session.children.find(c => c.id === session.childId);
    btn.title = session.token
        ? t("auth.parent_prefix") + session.email + (child ? " / " + child.nickname : "")
        : t("misc.parent_btn_title");
}

/** 选中孩子后的回调（书架重渲用），main.ts 可注入 */
let afterChildSelect: (() => void | Promise<void>) | null = null;
export function setAfterChildSelect(fn: (() => void | Promise<void>) | null): void { afterChildSelect = fn; }

/** 选中孩子：成就合并 + 拉断点 */
export async function selectChild(id: number): Promise<void> {
    cleanupFreeInput(); // 身份切换先中止旧孩子的在途生成/等待 owner，再写新 childId。
    setChild(id);
    carryGuestAchievements(id); // 游客→登录一次性携带（首个孩子得游客成就；此后新建孩子从 0 开始）
    await syncFromServer();
    try {
        const p = await api.loadProgress(id, pack().id);
        if (p.found && p.scene_key && (p.scene_key !== pack().restartScene || !!p.page_id)) {
            setResumePoint({ sceneKey: p.scene_key, battery: p.battery ?? 100, path: p.path ?? [], pageId: p.page_id ?? undefined, pageVersion: p.page_version ?? undefined });
        } else {
            setResumePoint(null);
        }
    } catch { setResumePoint(null); }
    syncParentBtn();
    applyCurrentTakaLook();
    if (afterChildSelect) await afterChildSelect();
}

/* ===== 弹窗两种状态渲染 ===== */

/** 关掉弹窗；若还在大门上，以游客身份进书架（记住选择，不再反复打扰） */
function dismissAsGuest(): void {
    localStorage.setItem("taka_guest", "1");
    document.getElementById("parent-overlay")!.hidden = true;
    // 家长动作不替孩子触碰灯；关闭后保留唤醒/探索状态。
}

function closeBtn(): string {
    return `<button class="pm-close" id="pm-close" title="${t("auth.close")}">✕</button>`;
}

function bindClose(body: HTMLElement): void {
    body.querySelector("#pm-close")?.addEventListener("click", e => {
        e.stopPropagation();
        dismissAsGuest();
    });
}

/** 大门上完成「选孩子/建档」→ 关门进书架；故事/书架里则只重渲弹窗 */
function advanceIfOnGate(body: HTMLElement): void {
    const gateBtn = document.getElementById("gate-btn");
    if (gateBtn) {
        document.getElementById("parent-overlay")!.hidden = true;
        // 保留两次触碰仪式，选择档案后仍由孩子开启。
        return;
    }
    renderLoggedIn(body);
}

// 发码 60 秒倒计时（阻塞-2）：与家长后台登录页共用同一套逻辑（packages/login-ui）。
// 弹窗 innerHTML 会整体重渲，onTick/onDone 每次现查 #pm-send，避免拿住旧节点；
// 冷却状态放模块级单例——重渲/重开弹窗都要能恢复剩余冷却。
function syncSendBtn(left: number): void {
    const b = document.querySelector<HTMLButtonElement>("#pm-send");
    if (!b) return;
    b.disabled = left > 0;
    b.textContent = left > 0 ? t("auth.resend_in", { s: String(left) }) : t("auth.send_code");
}
const sendCooldown = createSendCodeCooldown(syncSendBtn, () => syncSendBtn(0));

function renderLoggedOut(body: HTMLElement): void {
    body.innerHTML = `
        ${closeBtn()}
        <div class="pm-note">${t("auth.login_note")}</div>
        <input type="email" id="pm-email" placeholder="${t("auth.email_ph")}" autocomplete="email">
        <div class="pm-row">
            <input type="text" id="pm-code" placeholder="${t("auth.code_ph")}" maxlength="6" inputmode="numeric">
            <button id="pm-send">${t("auth.send_code")}</button>
        </div>
        <div class="pm-hint" id="pm-hint"></div>
        <button class="pm-main" id="pm-login">${t("auth.login")}</button>
        <button class="pm-guest" id="pm-guest">${t("auth.guest")}</button>`;
    bindClose(body);
    body.querySelector("#pm-guest")!.addEventListener("click", e => {
        e.stopPropagation();
        dismissAsGuest();
    });
    const hint = body.querySelector("#pm-hint")!;
    let devCode = "";
    if (sendCooldown.remaining() > 0) syncSendBtn(sendCooldown.remaining()); // 重开弹窗恢复剩余冷却
    body.querySelector("#pm-send")!.addEventListener("click", async () => {
        const email = (body.querySelector("#pm-email") as HTMLInputElement).value.trim();
        if (!email) return;
        hint.textContent = t("auth.sending");
        try {
            const r = await api.sendCode(email);
            devCode = r.dev_code || "";
            hint.textContent = r.sent ? t("auth.sent")
                                      : t("auth.dev_code_prefix") + devCode; // SMTP 未配置时回显
            sendCooldown.start(); // 发码成功才进入 60 秒冷却；失败不冷却
        } catch (e) {
            hint.textContent = t("auth.send_fail_prefix") + errorMessage(e);
            // 命中服务端 429：重开整轮冷却（两端都不解析 Retry-After，见 login-cooldown.ts 头注释）
            if (e instanceof ApiError && e.status === 429) sendCooldown.start();
        }
    });
    body.querySelector("#pm-login")!.addEventListener("click", async () => {
        const email = (body.querySelector("#pm-email") as HTMLInputElement).value.trim();
        const code = (body.querySelector("#pm-code") as HTMLInputElement).value.trim();
        if (!email || !code) return;
        try {
            const r = await api.verify(email, code);
            setToken(r.token);
            session.email = email;
            await refreshMe();
            renderLoggedIn(body);
            syncParentBtn();
            playConfirm();
        } catch (e) { hint.textContent = errorMessage(e); }
    });
}

function applyCurrentTakaLook(): void {
    try {
        applyTakaLook(loadTakaLook(pack().id));
    } catch {
        // 故事包未加载时不操作（如大门/书架首次渲染前）。
    }
}

function esc(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderLoggedIn(body: HTMLElement): void {
    const rows = session.children.map(c =>
        `<button class="pm-child${c.id === session.childId ? " active" : ""}" data-id="${c.id}">` +
        `<span>${esc(c.nickname)}</span><span class="pm-band">${c.id === session.childId ? '<b class="pm-check">✓</b>' : ""}${c.age_band} ${t("auth.years_old")}</span></button>`).join("");
    const current = session.children.find(c => c.id === session.childId);
    const selected = (band: string) => current && current.age_band === band ? ' selected' : '';
    body.innerHTML = `
        ${closeBtn()}
        <div class="pm-note">${session.email}</div>
        <div class="pm-label">${t("auth.who_playing")}</div>
        <div class="pm-children">${rows || `<div class="pm-hint">${t("auth.no_child")}</div>`}</div>
        ${current ? `<div class="pm-editsec">
            <div class="pm-addlabel">${t("auth.edit_child_label")}</div>
            <div class="pm-row">
                <span id="pm-edit-nick">${esc(current.nickname)}</span>
                <select id="pm-edit-band"><option value="3-4"${selected('3-4')}>3-4</option><option value="4-5"${selected('4-5')}>4-5</option><option value="5-6"${selected('5-6')}>5-6</option></select>
            </div>
            <button class="pm-addbtn" id="pm-edit-band-save">${t("settings.save")}</button>
        </div>` : ""}
        <div class="pm-addsec">
            <div class="pm-addlabel">${t("auth.add_child_label")}</div>
            <div class="pm-row">
                <input type="text" id="pm-nick" placeholder="${t("auth.nick_ph")}" maxlength="12">
                <select id="pm-band"><option>3-4</option><option>4-5</option><option>5-6</option></select>
            </div>
            <button class="pm-addbtn" id="pm-add">${t("shelf.add_child")}</button>
        </div>
        <button class="pm-dash" id="pm-dash">${t("auth.dashboard")}</button>
        <button class="pm-logout" id="pm-logout">${t("auth.logout")}</button>`;
    bindClose(body);
    // 阻塞-2：家长弹窗内的「家长后台」入口——关弹窗走轻门槛换票流程（同标签跳转）
    body.querySelector("#pm-dash")!.addEventListener("click", e => {
        e.stopPropagation();
        document.getElementById("parent-overlay")!.hidden = true;
        openParentDashboard();
    });
    body.querySelectorAll(".pm-child").forEach(b =>
        b.addEventListener("click", async () => {
            const id = Number((b as HTMLElement).dataset.id);
            await selectChild(id);
            advanceIfOnGate(body); // 大门：关门进书架
            // 书架/故事里（非大门）：选了就生效——自动关弹窗 + toast 反馈。
            // 不加确认按钮：切换成本极低（再点一次就换回来），一步即达比两步确认顺手
            if (!document.getElementById("gate-btn")) {
                document.getElementById("parent-overlay")!.hidden = true;
                const nick = session.children.find(c => c.id === id)?.nickname || "";
                showStatus(t("auth.now_playing", { nick }), 2500);
            }
        }));
    const editSaveBtn = body.querySelector("#pm-edit-band-save") as HTMLButtonElement | null;
    if (editSaveBtn) {
        editSaveBtn.addEventListener("click", async () => {
            const child = session.children.find(c => c.id === session.childId);
            const band = (body.querySelector("#pm-edit-band") as HTMLSelectElement).value as AgeBand;
            if (!child || child.age_band === band) return;
            // 先改当前档案再同步，阅读器和设置不必等 PATCH 回来才换年龄段。
            const before = child.age_band;
            child.age_band = band;
            syncAgeBandUi();
            syncPinyinUi();
            try {
                const updated = await api.patchChild(child.id, { age_band: band });
                const i = session.children.findIndex(c => c.id === updated.id);
                if (i >= 0) session.children[i] = updated;
                syncAgeBandUi();
                syncPinyinUi();
                if (afterChildSelect) await afterChildSelect();
                renderLoggedIn(body);
                showStatus(t("settings.saved"), 2000);
            } catch (e) {
                child.age_band = before;
                syncAgeBandUi();
                syncPinyinUi();
                showStatus(errorMessage(e), 3000);
            }
        });
    }
    body.querySelector("#pm-add")!.addEventListener("click", async () => {
        const nick = (body.querySelector("#pm-nick") as HTMLInputElement).value.trim();
        const band = (body.querySelector("#pm-band") as HTMLSelectElement).value as AgeBand;
        if (!nick || !["3-4", "4-5", "5-6"].includes(band)) return;
        try {
            const c = await api.createChild(nick, band);
            session.children.push(c);
            await selectChild(c.id);
            advanceIfOnGate(body);
        } catch (e) { showStatus(errorMessage(e), 3000); }
    });
    body.querySelector("#pm-logout")!.addEventListener("click", () => {
        logoutEverywhere();
        renderLoggedOut(body);
    });
}

/** 设置面板「退出登录」走这里（2026-09-02）：与弹层同一套清理，不依赖弹层 DOM */
export function logoutEverywhere(): void {
    cleanupFreeInput(); // 退出登录先停旧身份的生成/等待，避免晚到回复落入游客或下一位孩子。
    clearSession();
    session.children = [];
    setResumePoint(null);
    syncParentBtn();
    showStatus(t("auth.logged_out"), 2500);
    void afterChildSelect?.();
}

async function refreshMe(): Promise<void> {
    const r = await api.me();
    session.email = r.parent.email;
    session.children = r.children;
    applyCurrentTakaLook();
}

/** 打开家长弹窗（登录/档案/退出）。导出给大门：未登录点「听风声」先弹这个 */
export async function openParentModal(): Promise<void> {
    const overlay = document.getElementById("parent-overlay")!;
    const body = document.getElementById("parent-body")!;
    overlay.hidden = false;
    if (session.token) {
        try { await refreshMe(); renderLoggedIn(body); }
        catch { clearSession(); renderLoggedOut(body); } // token 过期
    } else {
        renderLoggedOut(body);
    }
}

/** 启动时静默恢复登录态：有 token 拉 me；唯一孩子自动选中；多孩子等家长在弹窗里选 */
export async function initAuth(): Promise<void> {
    const overlay = document.getElementById("parent-overlay")!;
    document.getElementById("parent-btn")!.onclick = openParentModal;
    // 启动门上的家长入口（家长先登录再递给孩子）；阻止冒泡触发大门开播
    const gateParent = document.getElementById("gate-parent");
    if (gateParent) gateParent.onclick = (e) => { e.stopPropagation(); void openParentModal(); };
    overlay.onclick = () => { overlay.hidden = true; };
    overlay.querySelector(".ach-modal")!.addEventListener("click", e => e.stopPropagation());
    syncParentBtn();

    if (!session.token) return;
    try {
        await refreshMe();
        const saved = session.children.find(c => c.id === session.childId);
        if (saved) await selectChild(saved.id);
        else {
            // 原选中档案已不在（被删/进回收站）：清掉残留 childId，回落「选择孩子」；唯一孩子则直接选中
            setChild(null);
            if (session.children.length === 1) await selectChild(session.children[0].id);
        }
        // 登录态已看过选龄浮层；退出登录后不再以游客身份重弹。
        markGuestAgeBandSeen();
        syncParentBtn();
    } catch {
        clearSession(); // token 失效，安静退回未登录
        syncParentBtn();
    }
}
