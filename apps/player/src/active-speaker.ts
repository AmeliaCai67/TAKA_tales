import type { VerticalPage } from './story';

export type SpeakerId = 'taka' | 'oldmachine' | 'whale' | 'seagull' | 'rivet' | 'r757' | 'otter' | 'narrator';

const SPEAKER_ALIASES: Record<string, SpeakerId> = {
    '塔卡': 'taka',
    taka: 'taka',
    '老机器': 'oldmachine',
    'old machine': 'oldmachine',
    oldmachine: 'oldmachine',
    '抹香鲸': 'whale',
    whale: 'whale',
    '海鸥': 'seagull',
    seagull: 'seagull',
    '铆钉': 'rivet',
    rivet: 'rivet',
    '小钉': 'rivet',
    '757': 'r757',
    r757: 'r757',
    '小水獭': 'otter',
    '小海獭': 'otter',
    otter: 'otter',
    narrator: 'narrator',
};

export function normalizeSpeaker(value: unknown): SpeakerId | null {
    if (typeof value !== 'string') return null;
    const key = value.trim().toLowerCase()
        .replace(/[（(].*?[）)]/g, '')
        .replace(/[,，].*$/, '')
        .replace(/(?:小声说道|小声地说|说道|说)$/u, '')
        .replace(/(?:quietly|softly)$/u, '')
        .trim();
    return SPEAKER_ALIASES[key] ?? null;
}

export function parseActiveSpeaker(text: unknown): SpeakerId {
    if (typeof text !== 'string') return 'narrator';
    const line = text.trim().replace(/^[“”‘’"'“”‘’\s]+/, '').split(/[\r\n\u2028\u2029]+/)[0];
    const match = /^([^：:]{1,40}?)\s*[：:]/.exec(line);
    if (!match) return 'narrator';
    return normalizeSpeaker(match[1]) ?? 'narrator';
}

export function activeSpeakerFor(input: { who?: unknown; text?: unknown }): SpeakerId {
    return normalizeSpeaker(input.who) ?? parseActiveSpeaker(input.text);
}

function visibleStages(): HTMLElement[] {
    const stages: HTMLElement[] = [];
    const book = document.querySelector<HTMLElement>('.spread:not(.turned) .page-scene');
    const portrait = document.querySelector<HTMLElement>('.portrait-art');
    const visible = (element: HTMLElement | null): element is HTMLElement => {
        if (!element || !element.getClientRects().length) return false;
        const style = getComputedStyle(element);
        return style.display !== 'none' && style.visibility !== 'hidden';
    };
    if (visible(book)) stages.push(book);
    if (visible(portrait)) stages.push(portrait);
    return stages;
}

function actorId(element: HTMLElement): string {
    if (element.id === 'taka-figure') return 'taka';
    const raw = element.dataset.actor ?? '';
    return raw.startsWith('otter') ? 'otter' : raw;
}

function applySpeaker(stage: HTMLElement, speaker: SpeakerId): void {
    const actors = [...stage.querySelectorAll<HTMLElement>('#taka-figure, .scene-actor[data-actor], .portrait-actor[data-actor]')];
    let anchor: HTMLElement | null = null;
    for (const actor of actors) {
        if (actorId(actor) === speaker && actor.getClientRects().length) anchor = actor;
    }
    const updates = actors.map(actor => ({
        actor,
        speaking: speaker !== 'narrator' && actor === anchor,
        listening: speaker !== 'narrator' && !!anchor && actor !== anchor,
    }));
    for (const update of updates) {
        update.actor.classList.toggle('is-speaking', update.speaking);
        update.actor.classList.toggle('is-listening', update.listening);
    }
    stage.dataset.activeSpeaker = anchor ? speaker : 'narrator';
}

export function setActiveSpeaker(input: { who?: unknown; text?: unknown }): SpeakerId {
    const speaker = activeSpeakerFor(input);
    for (const stage of visibleStages()) applySpeaker(stage, speaker);
    return speaker;
}

export function presentActiveSpeaker(page: VerticalPage): SpeakerId {
    const prefixed = parseActiveSpeaker(page.text);
    if (prefixed !== 'narrator') return setActiveSpeaker({ who: prefixed });
    const cue = page.cues?.find(item => {
        const speaker = normalizeSpeaker(item.who);
        return speaker && speaker !== 'narrator';
    }) ?? page.cues?.[0];
    return setActiveSpeaker({ who: cue?.who, text: page.text });
}

export function clearActiveSpeaker(): void {
    setActiveSpeaker({ who: 'narrator' });
}

export function initActiveSpeaker(): void {
    if (typeof document === 'undefined') return;
    document.addEventListener('taka-narration-line', event => {
        const detail = (event as CustomEvent<{ who?: string; text?: string }>).detail;
        setActiveSpeaker(detail);
    });
    document.addEventListener('taka-scene-audio-ended', event => {
        const result = (event as CustomEvent<{ result?: string }>).detail?.result;
        if (result === 'ended' || result === 'failed') clearActiveSpeaker();
    });
}
