// 语音输入质量门槛（叶子模块，零 DOM/零状态）：停止录音后、进入生成前拦截
// 过短录音与整段纯语气词。只回答「为什么拒绝」，UI/事件/复位由 free-input 负责。
//
// 产品门槛（2026-11-29 spec）：<1500ms 一律提示重说，即使识别出了短词；
// 整段只有语气词（嗯/呃/啊/哦/…、um/uh/hmm/…）也提示重说；含实际语义不误伤。

export const VOICE_MIN_RECORDING_MS = 1500;

export type VoiceRejectReason = "too_short" | "filler_only";

const ZH_FILLERS = new Set([
    "嗯", "呣", "唔", "呃", "额", "啊", "哦", "噢", "喔", "诶", "欸", "唉", "哎",
]);

const EN_FILLERS = new Set([
    "um", "umm", "ummm", "uh", "uhh", "uhm", "erm", "er", "ah", "ahh", "oh", "ohh",
    "hmm", "hm", "hmmm", "mm", "mmm", "mhm", "eh", "huh",
]);

function normalize(text: string): string {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\s\p{P}]+/gu, " ")
        .trim();
}

/** 整段是否只有语气词（标点、重复、中英混排均可）。空文本不算语气词，由调用方单独处理。 */
export function isFillerOnly(text: string): boolean {
    const normalized = normalize(text);
    if (!normalized) return false;
    for (const token of normalized.split(" ")) {
        if (EN_FILLERS.has(token)) continue;
        if ([...token].every(ch => ZH_FILLERS.has(ch))) continue;
        return false;
    }
    return true;
}

/** 返回拒绝原因；null 表示可以进入生成。durationMs 缺失/非法时不按时长拒绝。 */
export function voiceInputRejectReason(text: string, durationMs: number): VoiceRejectReason | null {
    if (Number.isFinite(durationMs) && durationMs < VOICE_MIN_RECORDING_MS) return "too_short";
    if (isFillerOnly(text)) return "filler_only";
    return null;
}
