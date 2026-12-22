// PCM 流式 TTS 的传输开关与生成期预连接（spec: PCM 主线 / 2026-11-28）。
//
// 开关：localStorage `taka_dynamic_tts_pcm_stream`
//   =0 → 关闭，AI 首 chunk 走既有「完整 mp3 Blob + prepare 屏障」路径；
//   =1 → 强制开启（仍需 narrative_chunk=1：没有 chunk 就没有「首 chunk」）；
//   缺省 → 跟随 taka_dynamic_tts_narrative_chunk=1 启用。
//
// 预连接：生成期间（LLM 还在出字）先把阿里云 TTS 的 websocket 握手做掉，本 chunk 的 PCM GET
// 都带 `session=<id>` 参数，由首条真正走 PCM 的请求消费它，省掉一次握手 RTT。预连接只是加速：失败/超时/未消费都不阻塞
// 既有 TTS 链路，服务端 TTL=45s 兜底。
import { TTS_ENDPOINT } from './config';
import { narrativeChunkEnabled } from './audio-cache';

/** 预连接是否在本次会话可用：chunk 路径 + 未显式关闭 + 没有被 localStorage 判死。 */
export function pcmStreamEnabled(): boolean {
    if (!narrativeChunkEnabled()) return false;
    try {
        return localStorage.getItem('taka_dynamic_tts_pcm_stream') !== '0';
    } catch {
        return true;
    }
}

/** 首 chunk 的 PCM GET URL：`stream=pcm` 恒带。`session` 会带在本 chunk 的每条 cue 上——
 *  首条能走 PCM 的请求消费预连接，其余（含已消费/重复/lookahead 抢跑）由服务端冷连兜底。 */
export function pcmTransportUrl(base: string, sessionId: string | null): string {
    return base + '&stream=pcm' + (sessionId ? '&session=' + encodeURIComponent(sessionId) : '');
}

/** 生成期预连接句柄（一次 reply 一个）。三次进入：take 消费、close 丢弃、ready 观测。 */
export interface PcmPreconnect {
    /** 预连接 id（失败/取消为 null）；永不 reject。 */
    readonly ready: Promise<string | null>;
    /** 取走会话 id（只生效一次）。已 close 或第二次调用返回 null。 */
    take(): Promise<string | null>;
    /** 丢弃：未消费的会话 DELETE 关闭；已在途的等响应到达后关闭。幂等。 */
    close(): void;
}

const PRECONNECT_TIMEOUT_MS = 8000;      // 单次 POST 上限：生成期发起，不能无限挂住
const PRECONNECT_IDLE_CLOSE_MS = 25000;  // 未被消费的兜底关闭（服务端 TTL=45s，提前一档）

/** 发一次 /api/tts/preconnect。无身份（既无 token 也无 anon id）直接放弃。
 *  signal：生成请求的取消信号——生成失败/取消时旧会话必须关闭，不能串到下一 reply。 */
export function openPcmPreconnect(
    auth: { token?: string; anonId?: string | null },
    signal?: AbortSignal,
): PcmPreconnect | null {
    const headers: Record<string, string> = {};
    if (auth.token) headers['Authorization'] = 'Bearer ' + auth.token;
    else if (auth.anonId) headers['X-Anon-ID'] = auth.anonId;
    else return null; // 预连接必 401：跳过，播放时冷连

    let taken = false;
    let closed = false;
    let discarded = false;
    let id: string | null = null;
    let settled = false;
    let resolveReady: (value: string | null) => void = () => {};
    const ready = new Promise<string | null>(resolve => { resolveReady = resolve; });

    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (signal) {
        if (signal.aborted) ctl.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
    }

    const drop = (sessionId: string) => {
        void fetch(TTS_ENDPOINT + '/preconnect/' + encodeURIComponent(sessionId), {
            method: 'DELETE', headers, cache: 'no-store', keepalive: true,
        }).catch(() => {});
    };

    const request = (async (): Promise<string | null> => {
        try {
            const response = await fetch(TTS_ENDPOINT + '/preconnect', {
                method: 'POST', headers, signal: ctl.signal, cache: 'no-store',
            });
            if (!response.ok) return null;
            const body = await response.json() as { id?: unknown };
            return typeof body?.id === 'string' && body.id ? body.id : null;
        } catch {
            return null;
        }
    })();

    const timeout = setTimeout(() => ctl.abort(), PRECONNECT_TIMEOUT_MS);
    const idle = setTimeout(() => close(), PRECONNECT_IDLE_CLOSE_MS);

    function close(): void {
        if (closed) return;
        closed = true;
        clearTimeout(idle);
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (settled) {
            if (id && !taken) { drop(id); id = null; }
            return;
        }
        // 响应未到：不 abort（服务端可能已经建连，让它落地再 DELETE，避免留孤儿连接）
    }

    void request.then(value => {
        clearTimeout(timeout);
        settled = true;
        id = value;
        if (value && (closed || ctl.signal.aborted)) {
            drop(value);
            id = null;
            discarded = true;
        }
        resolveReady(value);
    });

    return {
        ready,
        take() {
            if (taken) return Promise.resolve(null);
            taken = true;
            clearTimeout(idle); // 已消费：会话由首条 GET 取走，不再自动 DELETE
            // close 在握手落地前到达：会话已被（或将由 request 回收）DELETE，不能交给 GET 冷启动失败。
            return ready.then(value => (closed || discarded ? null : value));
        },
        close,
    };
}
