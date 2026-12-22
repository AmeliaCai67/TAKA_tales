import storyActs from '../../../packages/story-schema/story-acts.json';
import { consumeStoryLamp, consumeStoryMotion, cancelTakaReaction } from './taka-reaction';
import type { InteractionAudio } from './mechanics/interaction-audio';
import type { InteractionSound } from './mechanics/interaction-audio';
import type { StoryAct } from './engine-types';
export type { StoryAct };

export interface CompiledAct extends StoryAct {
  startIndex: number;
  fired: boolean;
}

export interface StoryActEffects {
  motion(id: string): void;
  lamp(id: string): void;
  sfx(id: string): void;
  cancel(): void;
  reducedMotion(): boolean;
}

type EffectKey = 'motion' | 'lamp' | 'sfx';
const EFFECT_KEYS: EffectKey[] = ['motion', 'lamp', 'sfx'];

function toChars(text: string): string[] {
  return Array.from(text);
}

function findAnchorIndex(chars: string[], anchor: string, cursor: number): number {
  const needle = toChars(anchor);
  if (needle.length === 0) return -1;
  for (let i = cursor; i <= chars.length - needle.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (chars[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

function isValidAnchor(anchor: string): boolean {
  const trimmed = anchor.trim();
  if (!trimmed) return false;
  // 简单判定：含中文字符按码点 2-4；否则按 2-4 个空白分隔 token。
  const hasCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(trimmed);
  if (hasCjk) {
    const count = toChars(trimmed).length;
    return count >= 2 && count <= 4;
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return tokens.length >= 2 && tokens.length <= 4;
}

function loadWhitelist(): { motion: string[]; lamp: string[]; sfx: string[] } {
  return {
    motion: storyActs.motion,
    lamp: storyActs.lamp,
    sfx: storyActs.sfx,
  };
}

export function compilePageActs(text: string, rawActs: unknown): CompiledAct[] {
  if (!Array.isArray(rawActs)) return [];
  const whitelist = loadWhitelist();
  const chars = toChars(text);
  const compiled: CompiledAct[] = [];
  let cursor = 0;
  for (const item of rawActs) {
    if (compiled.length >= 3) break;
    if (!item || typeof item !== 'object') continue;
    const act = item as Record<string, unknown>;
    const anchor = act.anchor;
    if (typeof anchor !== 'string' || !isValidAnchor(anchor)) continue;
    const trimmed = anchor.trim();

    let effectKey: keyof StoryAct | null = null;
    let effectValue: string | null = null;
    for (const key of EFFECT_KEYS) {
      if (key in act) {
        if (effectKey !== null) {
          effectKey = null;
          break;
        }
        const value = act[key];
        if (typeof value !== 'string') {
          effectKey = null;
          break;
        }
        const list = whitelist[key];
        if (!list.includes(value)) {
          effectKey = null;
          break;
        }
        effectKey = key;
        effectValue = value;
      }
    }
    if (effectKey === null || effectValue === null) continue;

    const at = findAnchorIndex(chars, trimmed, cursor);
    if (at < 0) continue;
    compiled.push({
      anchor: trimmed,
      [effectKey]: effectValue,
      startIndex: at,
      fired: false,
    } as CompiledAct);
    cursor = at + toChars(trimmed).length;
  }
  return compiled;
}

export function createStoryActPlayer(
  pages: readonly { text: string }[],
  rawActs: unknown,
  effects: StoryActEffects,
): {
  activatePage(index: number): void;
  leavePage(index: number): void;
  onReadingProgress(index: number, localCharIndex: number): void;
  dispose(): void;
} {
  const fullChars: string[] = [];
  const pageStart: number[] = [];
  const pageEnd: number[] = [];
  for (const page of pages) {
    pageStart.push(fullChars.length);
    fullChars.push(...toChars(page.text));
    pageEnd.push(fullChars.length);
  }

  const fullText = fullChars.join('');
  const allActs = compilePageActs(fullText, rawActs);
  const pageActs: CompiledAct[][] = pages.map(() => []);
  for (const act of allActs) {
    const pageIndex = pageStart.findIndex((start, i) => act.startIndex >= start && act.startIndex < pageEnd[i]);
    if (pageIndex >= 0) {
      pageActs[pageIndex].push(act);
    }
  }

  let activePage = -1;
  let disposed = false;

  function resetPage(index: number) {
    for (const act of pageActs[index] ?? []) {
      act.fired = false;
    }
  }

  function markPageSkipped(index: number) {
    for (const act of pageActs[index] ?? []) {
      act.fired = true;
    }
  }

  function dispatch(act: CompiledAct) {
    try {
      if (act.motion) {
        if (!effects.reducedMotion()) {
          effects.motion(act.motion);
        }
      } else if (act.lamp) {
        effects.lamp(act.lamp);
      } else if (act.sfx) {
        effects.sfx(act.sfx);
      }
    } catch (error) {
      // 单个效果抛错不得中断其余回调或音频。
    }
  }

  return {
    activatePage(index: number) {
      if (disposed || index < 0 || index >= pages.length) return;
      effects.cancel();
      activePage = index;
      resetPage(index);
    },
    leavePage(index: number) {
      if (disposed || index < 0 || index >= pages.length) return;
      markPageSkipped(index);
    },
    onReadingProgress(index: number, localCharIndex: number) {
      if (disposed || index !== activePage || index < 0 || index >= pages.length) return;
      if (!Number.isFinite(localCharIndex) || localCharIndex < 0) return;
      const globalIndex = pageStart[index] + Math.floor(localCharIndex);
      const acts = pageActs[index];
      for (const act of acts) {
        if (act.fired) continue;
        if (globalIndex >= act.startIndex) {
          act.fired = true;
          dispatch(act);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      activePage = -1;
      effects.cancel();
    },
  };
}

export function createStoryActEffects(audio: InteractionAudio): StoryActEffects {
  return {
    motion: (id) => consumeStoryMotion(id),
    lamp: (id) => consumeStoryLamp(id),
    sfx: (id) => audio.play(id as InteractionSound),
    cancel: () => cancelTakaReaction(),
    reducedMotion: () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
}
