import type { StreamUnit } from './stream-units';
import type { ReplyOwnerHandle } from './audio-cache';

/** 只有 unit 确实使用 dynamicCues 的 chunk 模式才启用 prepare 屏障；
 *  chunk=0 旧 lookahead 有 owner 但无 dynamicCues，必须保持旧无 prepare 路径。 */
export function shouldUseChunkPrepare(units: readonly StreamUnit[], owner?: ReplyOwnerHandle | null): boolean {
    return !!owner && units.some(u => u.dynamicCues);
}

/** 静音或 story audio 被禁用时 prepare 直接短路，零 GET，reader 进入 muted dwell。
 *  参数由调用方传入，避免本纯模块引入 settings/audio-policy 的副作用。 */
export function isChunkPrepareMuted(speechOn: boolean, storyAudioDisabled: boolean): boolean {
    return !speechOn || storyAudioDisabled;
}
