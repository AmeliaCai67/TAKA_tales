import type { Scene } from './story';
import { buildStreamUnits, type StreamUnit } from './stream-units';
export interface GameNarrativeBeat {
    id: string;
    text: string;
    unit: StreamUnit;
}
/** Match contiguous legacy clips, including speaker introductions, without replaying earlier lines. */
export function matchNarrationSegments(lines: string[], clips: string[]): ([
    number,
    number
] | undefined)[] {
    let cursor = 0;
    return lines.map(line => {
        for (let start = cursor; start < clips.length; start++) {
            let spoken = '';
            for (let end = start; end < clips.length; end++) {
                spoken += clips[end];
                if (spoken === line) {
                    cursor = end + 1;
                    return [start, cursor];
                }
                if (!line.startsWith(spoken))
                    break;
            }
        }
        return undefined;
    });
}
/** Select authored units, never invent text or cut an atomic recording. */
export function buildGameNarrative(scene: Pick<Scene, 'text' | 'verticalPages'>): GameNarrativeBeat[] {
    const pages = scene.verticalPages?.length ? scene.verticalPages :
        (scene.text ?? '').match(/[^\n]+(?:\n+|$)/g)?.map((text, i) => ({
            id: `scene-${i}`, text, pinyin: [], reviewed: false,
        })) ?? [];
    return buildStreamUnits(pages.filter(page => page.text.trim() && !/^【.*】$/.test(page.text.trim())))
        .filter(unit => unit.text.trim()).map(unit => ({ id: unit.id, text: unit.text, unit }));
}
