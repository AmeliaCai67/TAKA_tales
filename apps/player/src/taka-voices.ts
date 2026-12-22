// 塔卡声线清单解析器。单一事实源：packages/story-schema/taka-voices.json
// 任何非法/缺失 voiceId 都回退到默认经典声线，Fail-Closed。
import registry from "../../../packages/story-schema/taka-voices.json";

export type TakaVoiceId = "classic_bot" | "soft_bubble" | "energetic_motor";
export const DEFAULT_TAKA_VOICE_ID = registry.defaultVoiceId as TakaVoiceId;

export interface TakaVoiceOption {
  id: TakaVoiceId;
  label: string;
  description: string;
  previewText: string;
  previewAudioUrl: string;
  cosyvoice_voice_id: string;
  rate: number;
  pitch: number;
  cosyvoice_voice_id_en: string;
  rate_en: number;
  pitch_en: number;
}

const ALLOWED_IDS = new Set<string>(registry.voices.map(v => v.id));

/** 校验并返回只读声线配置。非法值、缺失、非字符串均回退 classic_bot。 */
export function resolveTakaVoice(value: unknown): Readonly<TakaVoiceOption> {
  const id: TakaVoiceId = typeof value === "string" && ALLOWED_IDS.has(value) ? (value as TakaVoiceId) : DEFAULT_TAKA_VOICE_ID;
  const found = registry.voices.find(voice => voice.id === id);
  // defaultVoiceId 必须在清单内；find 失败是防御性兜底。
  return Object.freeze(found ?? registry.voices[0]) as Readonly<TakaVoiceOption>;
}

/** 返回清单中所有 voiceId，顺序与 JSON 一致。 */
export function listTakaVoiceIds(): TakaVoiceId[] {
  return registry.voices.map(v => v.id as TakaVoiceId);
}
