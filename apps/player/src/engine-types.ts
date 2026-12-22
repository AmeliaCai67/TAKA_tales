import type { PcmPreconnect } from './tts-transport';

/** 主路字幕锚点演出软元数据（2026-12-06 story-act-cues）。
 *  只在本次 generated 回复生效，不持久化、不进故事包。 */
export type StoryAct = {
    anchor: string;
    motion?: 'wiggle_gentle' | 'dance_bounce' | 'nod_yes' | 'shake_no' | 'tilt_curious' | 'float_drift';
    lamp?: 'steady' | 'blink_double' | 'pulse_warm' | 'pause_dim' | 'alert_flash';
    sfx?: 'bubble_pop' | 'water_swirl' | 'muffled_wind' | 'servo_chirp' | 'metal_clink_soft';
};

/** 选项 C 生成上下文（生成在服务端完成，玩家端只传参） */
export interface GenCtx {
    prevText?: string;
    choiceText?: string;
    custom?: boolean;      // 选项 C 自由输入
    generated?: string;    // 服务端预生成好的文本
    /** A4：generated 文本的回应语言（跟随本条输入）；缺省=界面/包语言。
     *  只作用于本次回应的呈现与动态 TTS——下一场定稿正文不带它，恢复包语言。 */
    responseLang?: "zh" | "en";
    choiceRecorded?: boolean; // 舞台回复前已写入孩子的话；导航仍记路径，但不重复写日志
    /** PCM 首 chunk 的生成期预连接（2026-11-28）：只有 generated 的首条叙事 chunk 消费一次。
     *  呈现分支用掉或丢弃后即失效；同一 GenCtx 被呈现刷新复用时 take 返回 null（不重复消费）。 */
    pcm?: PcmPreconnect | null;
    /** 主路字幕锚点演出（2026-12-06）：随 generated 文本一起呈现，按真实朗读字幕触发。 */
    acts?: StoryAct[];
}
