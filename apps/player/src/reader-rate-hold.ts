import { setTemporaryRate } from './speech';
import { playbackHolds, readingDelay } from './overlays';
import { t } from './i18n';
import './reader-rate-hold.css';

/** Shared by both readers: hold for 470ms, release to restore the parent's rate.
 * A boost survives sentence changes, but never a modal, backgrounding or teardown. */
export function mountReaderRateHold(button: HTMLButtonElement, surface: 'portrait' | 'landscape') {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pointer: number | null = null;
    let boosted = false;
    let guardUntil = 0;
    const life = new AbortController();
    const cancel = (guardClick = true) => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        pointer = null;
        if (!boosted) return;
        boosted = false;
        setTemporaryRate(null);
        if (guardClick) guardUntil = performance.now() + 450;
    };
    button.classList.add('reader-rate-hold');
    button.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary || playbackHolds.active || document.hidden) return;
        if (button.disabled) return;
        guardUntil = 0;
        cancel(false);
        pointer = event.pointerId;
        timer = setTimeout(() => {
            timer = null;
            if (pointer === null) return;
            boosted = true;
            setTemporaryRate(2);
        }, 470);
    }, { signal: life.signal });
    const release = (event: PointerEvent) => { if (event.pointerId === pointer) cancel(); };
    for (const name of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'] as const) {
        button.addEventListener(name, release, { signal: life.signal });
    }
    for (const name of ['pointerup', 'pointercancel'] as const) {
        window.addEventListener(name, release, { signal: life.signal });
    }
    // Touch has implicit capture: detect leaving the button even without pointerleave.
    button.addEventListener('pointermove', event => {
        if (event.pointerId !== pointer) return;
        const rect = button.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) cancel();
    }, { signal: life.signal });
    button.addEventListener('click', event => {
        if (performance.now() >= guardUntil) return;
        guardUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, { capture: true, signal: life.signal });
    button.addEventListener('contextmenu', event => event.preventDefault(), { signal: life.signal });
    window.addEventListener('blur', () => cancel(), { signal: life.signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, { signal: life.signal });
    const unsubscribe = playbackHolds.subscribe(held => { if (held) cancel(); });
    const disposeGuide = scheduleRateGuide(button, surface);
    return {
        cancel,
        dispose() {
            cancel(false);
            life.abort();
            unsubscribe();
            disposeGuide();
            button.classList.remove('reader-rate-hold');
        },
    };
}

const seenThisSession = new Set<string>();
function scheduleRateGuide(button: HTMLButtonElement, surface: string): () => void {
    // Versioned separately from the old toast; each layout teaches its own button location.
    const key = `taka_rate_guide_v3_${surface}`;
    let seen = seenThisSession.has(key);
    try { seen ||= localStorage.getItem(key) === '1'; } catch { /* session memory still works */ }
    if (seen) return () => {};
    // Non-modal anchored bubble, same design language as the energy guide: no scrim,
    // no setOverlayOpen, no focus grab, no audio hold. `body.reader-held` hides it.
    let close: (() => void) | undefined;
    const stopTimer = readingDelay(() => {
        if (!button.isConnected || !button.getBoundingClientRect().width) return;
        const card = document.createElement('div');
        card.className = 'reader-rate-guide';
        card.setAttribute('role', 'status');
        card.setAttribute('aria-live', 'polite');
        card.innerHTML = `<span class="rate-guide-badge" aria-hidden="true">2×</span><h2 class="rate-guide-title"></h2><p class="rate-guide-detail"></p><button type="button" class="rate-guide-dismiss"></button>`;
        card.querySelector('h2')!.textContent = t('reader.rate_hint');
        card.querySelector('p')!.textContent = t('reader.rate_hint_detail');
        const dismiss = card.querySelector<HTMLButtonElement>('button')!;
        dismiss.textContent = t('reader.rate_hint_dismiss');
        const position = () => {
            const rect = button.getBoundingClientRect();
            if (!rect.width) return;
            const margin = 12, gap = 8;
            const center = (rect.left + rect.right) / 2;
            card.style.left = `${Math.max(margin, Math.min(innerWidth - card.offsetWidth - margin, center - card.offsetWidth / 2))}px`;
            const above = rect.top - card.offsetHeight - gap;
            const below = rect.bottom + gap;
            card.style.top = `${Math.max(margin, Math.min(innerHeight - card.offsetHeight - margin, above >= margin ? above : below))}px`;
            // Short landscape screens have room beside the controls, not above them.
            if (above < margin && below + card.offsetHeight > innerHeight - margin) {
                const left = rect.left - card.offsetWidth - gap;
                if (left >= margin) {
                    card.style.left = `${left}px`;
                    card.style.top = `${Math.max(margin, Math.min(innerHeight - card.offsetHeight - margin, rect.top - card.offsetHeight / 2))}px`;
                }
            }
        };
        const events = new AbortController();
        let closed = false;
        close = () => {
            if (closed) return;
            closed = true;
            events.abort();
            resize.disconnect();
            card.remove();
        };
        const acknowledge = () => {
            seenThisSession.add(key);
            try { localStorage.setItem(key, '1'); } catch { /* session only */ }
            close?.();
        };
        dismiss.addEventListener('click', event => {
            event.stopPropagation(); // Non-modal: don't swallow the story area's click semantics.
            acknowledge();
        }, { signal: events.signal });
        window.addEventListener('keydown', event => {
            // Hidden behind an overlay leaves Escape to that overlay.
            if (event.key !== 'Escape' || event.defaultPrevented || getComputedStyle(card).visibility === 'hidden') return;
            event.preventDefault();
            acknowledge();
        }, { signal: events.signal });
        document.body.append(card);
        const resize = new ResizeObserver(position);
        resize.observe(button);
        resize.observe(card);
        window.addEventListener('resize', position, { signal: events.signal });
        window.addEventListener('scroll', position, { capture: true, signal: events.signal });
        position();
    }, 2000); // Let the opening choices finish mounting before pointing at their neighbours.
    return () => { stopTimer(); close?.(); };
}
