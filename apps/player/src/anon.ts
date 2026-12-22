// 游客匿名记录（可选遥测，2026-08-18）
// - 仅游客（未登录）模式向后端 /api/anon/* 上报游玩进度/成就/会话事件
// - 纯静态部署（GitHub Pages / 无后端）时请求 404，被 catch 静默吞掉，**完全不影响功能**
// - 无第三方追踪：后端由部署者自己提供，数据归部署者所有；不需要就忽略本模块
// - 隐私：anon_id 是随机 UUID 匿名标识，不含个人可识别信息；后端 IP/UA 不对外展示
// - 登录后不再上报（登录用户走正式表 child_id 维度；游客记录是「无账号」的补充观察）
import { api, ApiError } from "./api";
import { session } from "./session";

const ANON_KEY = "taka_anon_id";

interface AnonEventInput {
    story_id: string;
    type: string;        // session_start / session_end / progress / achievement / choice
    scene_key?: string;
    payload?: Record<string, unknown>;
}

let anonId: string | null = localStorage.getItem(ANON_KEY);
let registered = !!anonId;
let validation: Promise<boolean> | null = null;
let registration: Promise<string | null> | null = null;

function resetAnonId(): void {
    anonId = null;
    registered = false;
    validation = null;
    localStorage.removeItem(ANON_KEY);
}

async function validateCachedId(): Promise<boolean> {
    try {
        await api.anonValidate(anonId!);
        return true;
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            resetAnonId();
            return false;
        }
        // 断网或旧服务不可达时保留本地 ID，不把暂时故障当成身份失效。
        return true;
    }
}

/** 同步取当前 anon_id（可能为 null；console-qa 等需要裸 id 的调用方用） */
export function currentAnonId(): string | null { return anonId; }

/** 游客预注册设备 ID（幂等）：旧 ID 每次页面会话只校验一次；404 自动重注册，离线不清身份 */
export async function ensureAnonId(): Promise<string | null> {
    if (registered && anonId) {
        if (!validation) validation = validateCachedId();
        if (await validation) return anonId;
    }
    if (registration) return registration;
    registration = (async () => {
        try {
            const r = await api.anonRegister();
            anonId = r.anon_id;
            localStorage.setItem(ANON_KEY, anonId!);
            registered = true;
            return anonId;
        } catch {
            return null; // 匿名记录降级为纯本地
        } finally {
            registration = null;
        }
    })();
    return registration;
}

/** 游客事件上报：登录用户不记；未注册成功（无 anon_id）时丢弃 */
export function reportAnonEvent(evt: AnonEventInput): void {
    if (session.token || !anonId) return;
    api.anonEvents(anonId, [evt]).catch(() => {});
}
