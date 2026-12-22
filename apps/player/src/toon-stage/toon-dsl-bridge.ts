// 3.0 统一精简演出事件桥（收口原生 DSL / 旁路千问 reaction / 主路 story-acts）
// 用最少的原子原语驱动 3D 舞台：lamp_glow / head_tilt / nod_gentle / body_tense / move_float / hand_wave / cam_focus
import { playDslSfx, type DslSfxPrimitive } from '../sfx';

export type ToonActPrimitive =
    | 'lamp_glow'
    | 'head_tilt'
    | 'nod_gentle'
    | 'body_tense'
    | 'move_float'
    | 'hand_wave'
    | 'cam_focus';

export interface ToonActEvent {
    primitive: ToonActPrimitive;
    target: string | null;
    param: string | null;
    durMs: number;
}

const VALID_ACTOR_PRIMITIVES = new Set<string>([
    'lamp_glow',
    'head_tilt',
    'nod_gentle',
    'body_tense',
    'move_float',
    'hand_wave',
    'cam_focus',
]);

const VALID_SFX_PRIMITIVES = new Set<string>([
    'sfx_beep',
    'sfx_creak',
    'sfx_pipe_ding',
    'sfx_water_wind',
]);

export function emitToonAct(ev: ToonActEvent): void {
    if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
    document.dispatchEvent(new CustomEvent<ToonActEvent>('taka-dsl-stage-event', { detail: ev }));
}

/** 将旁路千问的 presetId / 动作词翻译为精简 3D 原语，统一收口到同一条 3D 演出轨 */
export function bridgeReactionToToonAct(presetOrMotion: string, lamp?: string): void {
    const key = presetOrMotion.toLowerCase();
    if (key.includes('dance') || key.includes('sparkle') || key.includes('eureka')) {
        emitToonAct({ primitive: 'hand_wave', target: 'taka', param: null, durMs: 700 });
        emitToonAct({ primitive: 'move_float', target: 'taka', param: null, durMs: 850 });
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'warm', durMs: 750 });
        return;
    }
    if (key.includes('nod') || key.includes('agree') || key.includes('shy_boast')) {
        emitToonAct({ primitive: 'nod_gentle', target: 'taka', param: null, durMs: 550 });
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'warm', durMs: 600 });
        return;
    }
    if (key.includes('tilt') || key.includes('curious') || key.includes('shake') || key.includes('sulky')) {
        emitToonAct({ primitive: 'head_tilt', target: 'taka', param: null, durMs: 650 });
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'cool', durMs: 600 });
        return;
    }
    if (key.includes('startled') || key.includes('surprise') || key.includes('recoil') || key.includes('tense')) {
        emitToonAct({ primitive: 'body_tense', target: 'taka', param: null, durMs: 550 });
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'pulse', durMs: 650 });
        return;
    }
    if (key.includes('lean') || key.includes('sympathetic') || key.includes('float') || key.includes('wiggle')) {
        emitToonAct({ primitive: 'move_float', target: 'taka', param: null, durMs: 850 });
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'warm', durMs: 700 });
        return;
    }
    if (lamp === 'bright' || lamp === 'blink_double' || lamp === 'pulse_warm') {
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'warm', durMs: 650 });
    } else if (lamp === 'alert_flash') {
        emitToonAct({ primitive: 'lamp_glow', target: 'taka', param: 'pulse', durMs: 650 });
    }
}

/** 若上游文本携带原生 [fx:...] / [v:...] DSL 标签，剥离纯字幕并按精简原语派发 3D 演出与单例音效 */
const FX_RE = /\[fx:([a-z_]+)(?:@([a-z0-9_-]+))?(?:\|([a-z0-9_-]+))?\]/g;
const V_RE = /\[v:[a-z0-9_]+\]/g;

export function stripDslTags(text: string): string {
    if (!text || (!text.includes('[fx:') && !text.includes('[v:'))) return text;
    return text.replace(FX_RE, '').replace(V_RE, '').replace(/\s{2,}/g, ' ').trim();
}

export function dispatchInlineDsl(text: string): void {
    if (!text || !text.includes('[fx:')) return;
    FX_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    let count = 0;
    while ((m = FX_RE.exec(text)) !== null && count < 4) {
        const primitive = m[1];
        const target = m[2] ?? null;
        const param = m[3] ?? null;
        if (target === 'daisy') continue; // 物理白名单：Daisy 无实体
        if (VALID_SFX_PRIMITIVES.has(primitive)) {
            playDslSfx(primitive as DslSfxPrimitive);
            count++;
        } else if (VALID_ACTOR_PRIMITIVES.has(primitive)) {
            emitToonAct({
                primitive: primitive as ToonActPrimitive,
                target,
                param,
                durMs: primitive === 'move_float' ? 900 : 600,
            });
            count++;
        }
    }
}
