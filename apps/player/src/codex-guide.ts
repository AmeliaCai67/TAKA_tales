import { session } from './session';
import { readingDelay } from './overlays';
import { t } from './i18n';
import { voiceInputOwnsClick } from './voice-control';

const KEY_PREFIX = 'taka_codex_guide_v1';
const VISIBLE_MS = 8000;
const seenThisSession = new Set<string>();

let anchor: HTMLElement | null = null;
let bubble: HTMLElement | null = null;
let stopTimer: (() => void) | null = null;
let events: AbortController | null = null;

function keyFor(): string {
    return `${KEY_PREFIX}_${session.childId ?? 'guest'}`;
}

function markSeen(key: string): void {
    seenThisSession.add(key);
    try { localStorage.setItem(key, '1'); } catch { /* Session memory still works. */ }
}

function hasSeen(key: string): boolean {
    if (seenThisSession.has(key)) return true;
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

export function disposeCodexGuide(learned = false): void {
    if (learned) markSeen(keyFor());
    stopTimer?.();
    stopTimer = null;
    events?.abort();
    events = null;
    bubble?.remove();
    bubble = null;
    anchor = null;
}

function position(): void {
    const el = bubble;
    if (!el || !anchor?.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    if (!rect.width) return;
    const margin = 12, gap = 10;
    const w = el.offsetWidth, h = el.offsetHeight;
    const center = rect.left + rect.width / 2;
    el.style.left = `${Math.round(Math.max(margin, Math.min(innerWidth - w - margin, center - w / 2)))}px`;
    const above = rect.top - h - gap;
    const below = rect.bottom + gap;
    const top = above >= margin ? above : below;
    el.style.top = `${Math.round(Math.max(margin, Math.min(innerHeight - h - margin, top)))}px`;
}

function show(key: string): void {
    if (!anchor?.isConnected || key !== keyFor() || hasSeen(key)) return;
    const rect = anchor.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const el = document.createElement('div');
    el.className = 'codex-guide';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    const text = document.createElement('p');
    text.className = 'codex-guide-text';
    text.textContent = t('codex.guide');
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'codex-guide-dismiss';
    dismiss.textContent = t('codex.guide_dismiss');
    dismiss.setAttribute('aria-label', t('codex.guide_dismiss'));
    el.append(text, dismiss);
    document.body.append(el);
    bubble = el;
    if (!el.offsetWidth || !el.offsetHeight) { disposeCodexGuide(); return; }
    markSeen(key);
    events = new AbortController();
    dismiss.addEventListener('click', event => {
        if (voiceInputOwnsClick()) return; // 录音中的点击只发送语音，不并行关闭引导
        event.stopPropagation();
        disposeCodexGuide();
    }, { signal: events.signal });
    window.addEventListener('resize', position, { signal: events.signal });
    window.addEventListener('scroll', position, { capture: true, signal: events.signal });
    position();
    stopTimer = readingDelay(() => disposeCodexGuide(), VISIBLE_MS);
}

export function maybeShowCodexGuide(nextAnchor: HTMLElement): void {
    if (bubble || stopTimer) return;
    const key = keyFor();
    if (hasSeen(key)) return;
    anchor = nextAnchor;
    stopTimer = readingDelay(() => {
        stopTimer = null;
        show(key);
    }, 0);
}
