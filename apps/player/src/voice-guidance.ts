// UX-01（P1-11，spec: docs/plans/2026-11-15-1115-ux-optimization-spec.md）：家长侧语音替代说明分流。
// 纯函数、不读 window（Node 单测 test/voice-guidance.test.mjs 直跑）；能力布尔由调用方传入
// （free-input/settings 用同一 voiceCapable()），这里只负责按 UA 分流文案。
export type VoiceGuidanceKind = "none" | "generic" | "wechat";

// 微信内置浏览器（大小写不敏感）：无网页语音识别，家长需系统输入法语音键或右上角「···」跳浏览器
const WECHAT_UA = /micromessenger/i;

/** 语音可用永远 none；无语音且 UA 含 MicroMessenger 为 wechat，其余 generic */
export function voiceGuidanceKind({ capable, userAgent }: { capable: boolean; userAgent?: string | null }): VoiceGuidanceKind {
    if (capable) return "none";
    return WECHAT_UA.test(userAgent ?? "") ? "wechat" : "generic";
}
