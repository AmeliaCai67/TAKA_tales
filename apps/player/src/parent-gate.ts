// 家长后台入口（阻塞-2，2026-11-15）：
// - 2 秒按住「我是家长」轻门槛：只防孩子误入，不冒充安全边界（真边界仍在服务端 JWT + own_child）。
//   触屏 / 桌面 / 键盘（按住 Enter 或空格）统一走 pointer/keydown 时长判定，不依赖 hover。
// - 持现有 JWT 换 60 秒一次性票据，票据只放 URL fragment（#tk=）——fragment 不进 HTTP 请求行，
//   不落 nginx 访问日志。手机 / 微信内置浏览器 / 桌面统一同标签跳转（location.assign）。
// - openParentModal 由 auth.ts 注入（见 AGENTS.md 踩坑 3：避免 auth ↔ parent-gate 模块环 + TDZ）。
import { api, ApiError } from "./api";
import { session, clearSession } from "./session";
import { errorMessage } from "./errors";
import { t } from "./i18n";
import { showStatus } from "./settings";
import { ICON_PARENT } from "./icons";
import { attachHoldAction } from "./ui-v2";

const HOLD_MS = 2000;

/** 打开家长登录弹窗的处理器（main/auth 侧注入，避免模块环） */
let openParentModalFn: (() => void | Promise<void>) | null = null;
export function setOpenParentModalHandler(fn: (() => void | Promise<void>) | null): void {
    openParentModalFn = fn;
}

/** 家长后台地址：本地 dev 指向 vite 5173，生产同源 /parent/（nginx 挂载）。 */
function parentBase(): string {
    return ((import.meta.env?.VITE_PARENT_URL as string | undefined) || "/parent/").replace(/\/?$/, "/");
}

/** 统一入口：未登录 → 先弹家长登录弹窗；已登录 → 2 秒轻门槛 → 换票同标签跳转。 */
export function openParentDashboard(): void {
    if (!session.token) {
        showStatus(t("auth.login_first_hint"), 3000);
        void openParentModalFn?.();
        return;
    }
    openHoldGate();
}

/* ===== 2 秒按住轻门槛 ===== */

function openHoldGate(): void {
    if (document.getElementById("parent-gate-overlay")) return; // 单实例
    const overlay = document.createElement("div");
    overlay.id = "parent-gate-overlay";
    overlay.className = "parent-gate-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t("auth.gate_title"));
    overlay.innerHTML = `
        <div class="parent-gate-card">
            <div class="parent-gate-ico">${ICON_PARENT}</div>
            <p class="parent-gate-note">${t("auth.hold_note")}</p>
            <button class="parent-gate-hold" id="parent-gate-hold" type="button">
                <span class="pg-fill" aria-hidden="true"></span>
                <span class="pg-label">${t("auth.hold_btn")}</span>
            </button>
            <button class="parent-gate-cancel" id="parent-gate-cancel" type="button">${t("auth.cancel")}</button>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector(".parent-gate-card")!.addEventListener("click", e => e.stopPropagation());
    overlay.addEventListener("pointerdown", e => { if (e.target === overlay) closeHoldGate(); });
    overlay.querySelector("#parent-gate-cancel")!.addEventListener("click", closeHoldGate);
    wireHold(overlay.querySelector("#parent-gate-hold") as HTMLButtonElement);
    (overlay.querySelector(".parent-gate-hold") as HTMLButtonElement).focus();
}

function closeHoldGate(): void {
    document.getElementById("parent-gate-overlay")?.remove();
}

function wireHold(btn: HTMLButtonElement): void {
    const fill = btn.querySelector(".pg-fill") as HTMLElement;
    attachHoldAction(btn, {
        durationMs: HOLD_MS,
        onProgress: p => { fill.style.width = (p * 100).toFixed(1) + "%"; },
        onComplete: () => {
            btn.disabled = true;
            btn.classList.add("busy");
            btn.querySelector<HTMLElement>(".pg-label")!.textContent = t("auth.gate_opening");
            void exchangeAndGo();
        },
    });
}

/* ===== 换票与同标签跳转 ===== */

async function exchangeAndGo(): Promise<void> {
    let ticket = "";
    try {
        ticket = (await api.parentTicket()).ticket;
    } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        if (status === 401) clearSession(); // JWT 过期：退回未登录，弹窗让家长重新登录
        showStatus(t("auth.ticket_fail", { err: errorMessage(error) }), 4500);
        if (status === 401) void openParentModalFn?.();
        closeHoldGate();
        return;
    }
    closeHoldGate();
    // 票据只放 fragment；同标签跳转保证手机/微信里 sessionStorage 会话能接住，返回时登录态和进度都在。
    location.assign(parentBase() + "#tk=" + encodeURIComponent(ticket));
}
