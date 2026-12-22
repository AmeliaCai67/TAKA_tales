// 轻量徽章提示条（2026-12 典藏闪卡分支）：**当前尚未接入任何调用方**，保留待用，不要删除。
// 现状：成就解锁走 achievement-reveal.ts 的天降闪卡（achievements.ts showAchievementToast）。
// 待接入场景：闪卡之外的轻量提示（如玩法内即时解锁、成就墙内回看），接入前请先确认
// 它不会与闪卡的 overlayHolds 记账（'achievement-reveal'）互相顶掉。
import "./achievement-badge-toast.css";
import { formatBadgeName } from "./achievement-anchors";

export interface AchievementBadgeToastInput {
    id?: string;
    /** 内联 SVG 或短字符 */
    icon: string;
    /** 成就短名；由内容侧控制长度，展示时完整保留 */
    name: string;
    onPlaySound?: () => void;
}

export interface AchievementBadgeToastOptions {
    container?: HTMLElement;
    /** 停留时长，默认 2200ms */
    stayMs?: number;
    onPlaySound?: () => void;
    onDismiss?: () => void;
}

export interface AchievementBadgeToastHandle {
    element: HTMLElement;
    dismiss: () => void;
}

interface ActiveToast {
    layer: HTMLElement;
    toast: HTMLElement;
    dismiss: () => void;
}

const activeByContainer = new WeakMap<HTMLElement, ActiveToast>();

function motionQuery(): MediaQueryList | null {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
    return window.matchMedia("(prefers-reduced-motion: reduce)");
}

export function showAchievementBadgeToast(
    input: AchievementBadgeToastInput,
    options: AchievementBadgeToastOptions = {},
): AchievementBadgeToastHandle | null {
    if (typeof document === "undefined") return null;
    const container = options.container ?? document.body;
    if (!container) return null;

    const previous = activeByContainer.get(container);
    if (previous) previous.dismiss();

    const stayMs = Math.max(400, options.stayMs ?? 2200);
    const mq = motionQuery();

    const layer = document.createElement("div");
    layer.className = "ach-badge-toast-layer";

    const toast = document.createElement("div");
    toast.className = "ach-badge-toast";
    toast.dataset.state = "entering";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.setAttribute("aria-atomic", "true");
    if (input.id) toast.dataset.achievementId = input.id;

    const icon = document.createElement("span");
    icon.className = "ach-badge-toast__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = input.icon;

    const name = document.createElement("span");
    name.className = "ach-badge-toast__name";
    name.textContent = formatBadgeName(input.name);

    toast.append(icon, name);
    layer.append(toast);

    let leaveTimer: ReturnType<typeof setTimeout> | null = null;
    let removeTimer: ReturnType<typeof setTimeout> | null = null;
    let dismissed = false;

    const applyMotionPreference = () => {
        toast.classList.toggle("is-reduced-motion", !!mq?.matches);
    };

    const cleanupListeners = () => {
        mq?.removeEventListener?.("change", applyMotionPreference);
    };

    const dismiss = () => {
        if (dismissed) return;
        dismissed = true;
        if (leaveTimer) clearTimeout(leaveTimer);
        if (removeTimer) clearTimeout(removeTimer);
        cleanupListeners();
        toast.removeEventListener("animationend", handleLeaveEnd);
        layer.remove();
        if (activeByContainer.get(container)?.toast === toast) activeByContainer.delete(container);
        options.onDismiss?.();
    };

    const handleLeaveEnd = () => {
        dismiss();
    };

    const beginLeave = () => {
        if (dismissed) return;
        toast.dataset.state = "leaving";
        const exitMs = mq?.matches ? 260 : 440;
        leaveTimer = setTimeout(() => {
            toast.addEventListener("animationend", handleLeaveEnd, { once: true });
        }, 0);
        removeTimer = setTimeout(dismiss, exitMs + 80);
    };

    applyMotionPreference();
    mq?.addEventListener?.("change", applyMotionPreference);
    container.append(layer);

    const playSound = options.onPlaySound ?? input.onPlaySound;
    if (playSound) {
        try { playSound(); } catch (e) { console.warn("[achievements] onPlaySound 失败:", e); }
    }

    leaveTimer = setTimeout(beginLeave, stayMs);

    const active: ActiveToast = { layer, toast, dismiss };
    activeByContainer.set(container, active);

    return { element: toast, dismiss };
}
