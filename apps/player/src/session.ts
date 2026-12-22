// 登录态与当前孩子（模块级共享，避免循环依赖）
// token / childId 持久化在 localStorage；email 仅内存展示
import type { ChildInfo } from "./api";

export const session = {
    token: localStorage.getItem("taka_token") || "",
    email: "",
    childId: Number(localStorage.getItem("taka_child_id")) || null as number | null,
    children: [] as ChildInfo[] // /api/auth/me 拉取后由 auth.ts 填充
};

/** 页面加载时是否处于「未登录/游客」态——用于成就「游客→登录」一次性携带判断（2026-08-30） */
export const wasGuestAtLoad: boolean = !localStorage.getItem("taka_token");

/** 当前选中的孩子档案（未选中/未登录为 undefined） */
export function selectedChild(): ChildInfo | undefined {
    return session.children.find(c => c.id === session.childId);
}

/** 能用去服务端校验/记账的孩子档案 id（2026-11-18）。
 *  - 档案在 /api/auth/me 列表里 → 用它
 *  - 列表已拉取但没有它（被彻底删除 / 在回收站 / 换了账号的残留）→ null，调用方改走游客通道
 *  - 列表还没拉取（冷启动第一拍）→ 沿用 localStorage 值，保持旧行为
 *  localStorage 的 taka_child_id 不能直接当授权凭据用：它只是上一位玩家的选择。 */
export function generationChildId(): number | null {
    if (!session.token) return null;
    if (session.children.length === 0) return session.childId;
    return session.children.some(c => c.id === session.childId) ? session.childId : null;
}

export function setToken(token: string): void {
    session.token = token;
    localStorage.setItem("taka_token", token);
}

export function setChild(childId: number | null): void {
    session.childId = childId;
    if (childId) localStorage.setItem("taka_child_id", String(childId));
    else localStorage.removeItem("taka_child_id");
}

export function clearSession(): void {
    session.token = "";
    session.email = "";
    setChild(null);
    localStorage.removeItem("taka_token");
}
