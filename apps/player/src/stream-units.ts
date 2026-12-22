import type { VerticalPage } from './story';
import type { SpeechCue } from './speech-cues';

export interface StreamUnit extends VerticalPage {
    sourcePageId: string;
    sourcePageIndex: number;
    /** 仅 chunk=0 旧逐句回退使用；chunk=1 路径写入/读取 dynamicCues，同一 unit 不得双写。 */
    dynamicCue?: Extract<SpeechCue, { kind: 'tts' }>;
    dynamicCues?: Extract<SpeechCue, { kind: 'tts' }>[];
}

/** Offsets always refer to canonical Unicode code points, including punctuation.
 * No text or pinyin is generated, and an unsplit cue is never cut by a timer. */
export function buildStreamUnits(pages: readonly VerticalPage[]): StreamUnit[] {
    return pages.flatMap((page, sourcePageIndex) => {
        const chars = Array.from(page.text);
        const parts = page.stream ?? [{ end: chars.length, cues: page.cues, silent: page.silent }];
        if (!parts.length) throw new Error(`Empty stream: ${page.id}`);
        let start = 0;
        return parts.map((part, i) => {
            if (!Number.isInteger(part.end) || part.end <= start || part.end > chars.length) throw new Error(`Invalid stream boundary: ${page.id}`);
            const text = chars.slice(start, part.end).join('');
            const pinyin = page.pinyin.slice(start, part.end);
            start = part.end;
            if (i === parts.length - 1 && start !== chars.length) throw new Error(`Incomplete stream: ${page.id}`);
            return { id: i === 0 ? page.id : `${page.id}:s${i + 1}`, text, pinyin, reviewed: page.reviewed,
                cues: part.cues, silent: part.silent, sourcePageId: page.id, sourcePageIndex };
        });
    });
}

/** Match utterances to display offsets while ignoring unspoken quote/punctuation
 * differences. Duration fallback within these ranges is approximate, not forced alignment. */
export function cueRanges(unit: VerticalPage): { start: number; end: number }[] {
    const chars = Array.from(unit.text);
    const significant = chars.flatMap((ch, at) => /[\p{L}\p{N}]/u.test(ch) ? [{ ch, at }] : []);
    let cursor = 0;
    const starts = (unit.cues ?? []).map((cue, i) => {
        const spoken = Array.from(cue.text).filter(ch => /[\p{L}\p{N}]/u.test(ch));
        const found = spoken.length ? significant.findIndex((_, at) => at >= cursor && spoken.every((ch, i) => significant[at + i]?.ch === ch)) : -1;
        const at = found >= 0 ? found : cursor;
        cursor = found >= 0 ? found + spoken.length : cursor;
        return i === 0 ? 0 : significant[at]?.at ?? chars.length;
    });
    return starts.map((start, i) => ({ start, end: starts[i + 1] ?? chars.length }));
}

/** Dynamic cue ranges use templates; legacy dynamicCue stays atomic, static ranges use VerticalPage.cues. */
export function streamCueRanges(unit: StreamUnit): { start: number; end: number }[] {
    const chars = Array.from(unit.text);
    const significant = chars.flatMap((ch, at) => /[\p{L}\p{N}]/u.test(ch) ? [{ ch, at }] : []);
    const cues = unit.dynamicCues ?? (unit.dynamicCue ? [unit.dynamicCue] : unit.cues ?? []);
    let cursor = 0;
    const starts = cues.map((cue, i) => {
        const template = cue.kind === 'tts' ? cue.template : cue.text;
        const spoken = Array.from(template).filter(ch => /[\p{L}\p{N}]/u.test(ch));
        const found = spoken.length ? significant.findIndex((_, at) => at >= cursor && spoken.every((ch, j) => significant[at + j]?.ch === ch)) : -1;
        const at = found >= 0 ? found : cursor;
        cursor = found >= 0 ? found + spoken.length : cursor;
        return i === 0 ? 0 : significant[at]?.at ?? chars.length;
    });
    return starts.map((start, i) => ({ start, end: starts[i + 1] ?? chars.length }));
}
