// 自由输出文本 → 叙事 chunk（旁白＋话轮 / 连续话轮）。
// 纯函数，不依赖 DOM/Audio；复用 tts-segments 的 Seg 与 tts-sentence 的句级保护。
// 输出 StreamUnit.dynamicCues[]，旧 dynamicCue 单数字段不再写入。

import type { Seg } from './tts-segments';
import type { StreamUnit } from './stream-units';
import type { SpeechCue } from './speech-cues';
import { splitSentences } from './tts-sentence';

const MAX_CUE_CHARS = 240;
const MAX_CUES_PER_CHUNK = 4;

type NarrationBlock = { kind: 'narration'; text: string };
type TurnPart = { who: string; text: string };
type TurnBlock = { kind: 'turn'; parts: TurnPart[] };
type Block = NarrationBlock | TurnBlock;

type RawCue = { who: string; text: string };

function needsJoinSpace(a: string, b: string): boolean {
    if (!a || !b) return false;
    const aEnd = a.slice(-1);
    const bStart = b[0];
    if (/\s/.test(aEnd) || /\s/.test(bStart)) return false;
    if (/[A-Za-z0-9.!?]/.test(aEnd) && /[A-Za-z]/.test(bStart)) return true;
    return false;
}

function joinTexts(a: string, b: string, language: "zh" | "en"): string {
    if (language !== "en") return a + b;
    if (needsJoinSpace(a, b)) return a + " " + b;
    return a + b;
}

/** 将发言归属并入对应话轮；连续普通旁白合并。
 *  before attribution 与普通旁白一起组成旁白块；after attribution 作为独立 narrator part
 *  追加到前一话轮末尾，保持原文顺序但不与角色台词合并。 */
function mergeAttributionAndNarration(segs: readonly Seg[], language: "zh" | "en"): Block[] {
    const blocks: Block[] = [];
    let narrationText = "";

    function flushNarration() {
        if (!narrationText) return;
        blocks.push({ kind: "narration", text: narrationText });
        narrationText = "";
    }
    function appendNarration(text: string) {
        if (!text) return;
        narrationText = narrationText ? joinTexts(narrationText, text, language) : text;
    }

    for (const seg of segs) {
        // attribution 标记只对 narrator 段有意义；角色段带标记时按普通角色段处理。
        if (seg.who === "narrator" && seg.attribution === "before") {
            appendNarration(seg.text);
            continue;
        }
        if (seg.who === "narrator" && seg.attribution === "after") {
            const last = blocks[blocks.length - 1];
            if (last && last.kind === "turn") {
                last.parts.push({ who: "narrator", text: seg.text });
            } else {
                appendNarration(seg.text);
            }
            continue;
        }
        if (seg.who === "narrator") {
            appendNarration(seg.text);
        } else {
            flushNarration();
            blocks.push({ kind: "turn", parts: [{ who: seg.who, text: seg.text }] });
        }
    }
    flushNarration();
    return blocks;
}

/** 旁白块 + 紧随话轮组成 chunk；连续话轮组成 chunk；独立块自成 chunk。 */
function groupIntoChunks(blocks: readonly Block[]): Block[][] {
    const chunks: Block[][] = [];
    let i = 0;
    while (i < blocks.length) {
        const b = blocks[i];
        const next = blocks[i + 1];
        if (b.kind === "narration" && next && next.kind === "turn") {
            chunks.push([b, next]);
            i += 2;
        } else if (b.kind === "turn" && next && next.kind === "turn") {
            chunks.push([b, next]);
            i += 2;
        } else {
            chunks.push([b]);
            i += 1;
        }
    }
    return chunks;
}

/** 把一个 chunk 的 blocks 展开为 cue 候选，合并相邻同 who。 */
function buildRawCues(chunk: readonly Block[], language: "zh" | "en"): RawCue[] {
    const items: RawCue[] = [];
    for (const b of chunk) {
        if (b.kind === "narration") {
            items.push({ who: "narrator", text: b.text });
        } else {
            for (const part of b.parts) items.push(part);
        }
    }
    const merged: RawCue[] = [];
    for (const it of items) {
        if (!it.text) continue;
        const last = merged[merged.length - 1];
        if (last && last.who === it.who) {
            last.text = joinTexts(last.text, it.text, language);
        } else {
            merged.push({ who: it.who, text: it.text });
        }
    }
    return merged;
}

/** 英文在空白边界切分，保持单词完整；中文按字符切分。 */
function splitByWordBoundary(text: string, maxLen: number, language: "zh" | "en"): string[] {
    if (language !== "en") {
        // 中文按字符硬切
        const out: string[] = [];
        for (let start = 0; start < text.length; start += maxLen) {
            out.push(text.slice(start, start + maxLen));
        }
        return out;
    }
    const out: string[] = [];
    let start = 0;
    while (start < text.length) {
        if (text.length - start <= maxLen) {
            out.push(text.slice(start));
            break;
        }
        let cut = start + maxLen;
        // 往回找空白
        while (cut > start && !/\s/.test(text[cut])) cut--;
        if (cut === start) {
            // 单个单词长度超过 maxLen，向前找下一个空白
            cut = start + maxLen;
            while (cut < text.length && !/\s/.test(text[cut])) cut++;
            out.push(text.slice(start, cut));
            start = cut;
        } else {
            // 包含末尾空白，避免 cue 尾端出现残缺单词
            out.push(text.slice(start, cut + 1));
            start = cut + 1;
        }
        // 跳过前导空格
        while (start < text.length && /\s/.test(text[start])) start++;
    }
    return out;
}

/** 句级保护：单 cue 不超过 MAX_CUE_CHARS。
 *  优先句边界，再逗号/顿号，英文再单词空白边界；中文按字符回退。 */
function splitLongCue(cue: RawCue, language: "zh" | "en"): RawCue[] {
    if (cue.text.length <= MAX_CUE_CHARS) return [cue];
    const sentences = splitSentences(cue.text);
    const out: RawCue[] = [];
    let buf = "";
    for (const s of sentences) {
        if (buf.length && buf.length + s.length > MAX_CUE_CHARS) {
            out.push({ who: cue.who, text: buf });
            buf = s;
        } else {
            buf = buf ? joinTexts(buf, s, language) : s;
        }
        if (buf.length > MAX_CUE_CHARS) {
            // 先尝试逗号/顿号软切
            const soft = softSplit(buf);
            out.push(...soft.slice(0, -1).map(t => ({ who: cue.who, text: t })));
            buf = soft[soft.length - 1];
        }
        if (buf.length > MAX_CUE_CHARS) {
            // 英文按单词边界、中文按字符切分
            const pieces = splitByWordBoundary(buf, MAX_CUE_CHARS, language);
            out.push(...pieces.slice(0, -1).map(t => ({ who: cue.who, text: t })));
            buf = pieces[pieces.length - 1];
        }
    }
    if (buf) out.push({ who: cue.who, text: buf });
    return out;
}

const BREAKS = "，、,";

function softSplit(text: string): string[] {
    const out: string[] = [];
    let start = 0, cut = -1;
    for (let i = 0; i < text.length; i++) {
        if (BREAKS.includes(text[i])) cut = i + 1;
        if (i + 1 - start >= MAX_CUE_CHARS && cut > start) {
            out.push(text.slice(start, cut));
            start = cut;
        }
    }
    if (start < text.length) out.push(text.slice(start));
    return out;
}

function ensureCueLimits(raw: readonly RawCue[], language: "zh" | "en"): RawCue[] {
    return raw.flatMap(c => splitLongCue(c, language));
}

/** 若 chunk 超 4 cue，在话轮边界拆分。 */
function splitAtTurnBoundaries(chunk: readonly Block[]): Block[][] {
    const out: Block[][] = [];
    let current: Block[] = [];
    for (const b of chunk) {
        if (b.kind === "turn" && current.length > 0) {
            out.push(current);
            current = [b];
        } else {
            current.push(b);
        }
    }
    if (current.length) out.push(current);
    return out.length ? out : [[]];
}

/** 把 cues 按 MAX_CUES_PER_CHUNK 拆成多个 chunk 描述。 */
function splitChunkByCueLimit(rawCues: RawCue[]): Block[][] {
    // 纯技术拆分：按 cue 数均分，保证每份 <= 4 cue
    const out: Block[][] = [];
    let start = 0;
    while (start < rawCues.length) {
        const end = Math.min(start + MAX_CUES_PER_CHUNK, rawCues.length);
        const parts = rawCues.slice(start, end).map(c => ({ who: c.who, text: c.text }));
        out.push([{ kind: "turn", parts }]);
        start = end;
    }
    return out;
}

export function buildDynamicNarrativeChunks(
    segs: readonly Seg[],
    language: "zh" | "en",
    sourcePageId = "",
): StreamUnit[] {
    if (!segs.length) return [];

    const blocks = mergeAttributionAndNarration(segs, language);
    const chunks = groupIntoChunks(blocks);

    const finalChunks: Block[][] = [];
    for (const chunk of chunks) {
        const raw = buildRawCues(chunk, language);
        const cues = ensureCueLimits(raw, language);
        if (cues.length > MAX_CUES_PER_CHUNK) {
            finalChunks.push(...splitAtTurnBoundaries(chunk));
        } else {
            finalChunks.push([...chunk]);
        }
    }

    // 二次校验：技术拆分后仍可能超 4 cue（单个长话轮）
    const limitedChunks: Block[][] = [];
    for (const chunk of finalChunks) {
        const raw = buildRawCues(chunk, language);
        const cues = ensureCueLimits(raw, language);
        if (cues.length > MAX_CUES_PER_CHUNK) {
            limitedChunks.push(...splitChunkByCueLimit(cues));
        } else {
            limitedChunks.push(chunk);
        }
    }

    return limitedChunks.map((chunk, chunkIndex) => {
        const cues = ensureCueLimits(buildRawCues(chunk, language), language);
        const text = cues.map(c => c.text).reduce((a, b) => joinTexts(a, b, language), "");
        const dynamicCues: Extract<SpeechCue, { kind: "tts" }>[] = cues.map((c, cueIndex) => ({
            id: `generated-${chunkIndex}-c${cueIndex}`,
            kind: "tts",
            who: c.who,
            template: c.text,
            atomic: true,
        }));
        return {
            id: `generated-${chunkIndex}`,
            text,
            pinyin: [],
            reviewed: false,
            cues: [],
            silent: false,
            sourcePageId,
            sourcePageIndex: 0,
            dynamicCues,
        };
    });
}
