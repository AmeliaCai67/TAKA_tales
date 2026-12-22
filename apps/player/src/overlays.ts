import { HoldReasons } from './hold-reasons';

export const overlayHolds = new HoldReasons();
export const playbackHolds = new HoldReasons();
export function setOverlayOpen(reason: string, open: boolean): void { overlayHolds.set(reason, open); }

/** Observe the legacy modals' canonical hidden state, including close paths
 * caused by login and child selection rather than a close button. */
export function initOverlayTracking(): void {
    for (const id of ['ach-wall', 'ach-overlay', 'parent-overlay', 'archive-overlay', 'rotate-hint', 'age-band-overlay']) {
        const el = document.getElementById(id);
        if (!el) continue;
        // A modal cannot be a descendant of the story region it makes inert.
        document.body.append(el);
        const sync = () => setOverlayOpen(id, !el.hidden);
        new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['hidden'] });
        sync();
    }
}

// Preserve the public broadcast used by codex/settings without importing the
// engine back into either UI module.
if (typeof document !== 'undefined') {
    document.addEventListener('taka-overlay-pause', event => {
        const detail = (event as CustomEvent).detail as {kind?: string; open?: boolean} | undefined;
        if (detail?.kind) setOverlayOpen(detail.kind, !!detail.open);
    });
    overlayHolds.subscribe(held => {
        playbackHolds.set('overlays', held);
        document.body.classList.toggle('reader-held', held);
        for (const region of [
            document.getElementById('stage'),
            document.querySelector<HTMLElement>('#game-shell [data-game-content]'),
        ]) {
            if (!region) continue;
            region.inert = held;
            if (held) region.setAttribute('aria-hidden', 'true'); else region.removeAttribute('aria-hidden');
        }
    });
}

/** A reader timer counts visible, unheld time only. Cancellation also detaches
 * its subscription, so an old book reveal cannot run when an overlay closes. */
export function readingDelay(fn: () => void, ms: number): () => void {
    let remaining = ms, started = 0, timer: ReturnType<typeof setTimeout> | null = null, cancelled = false;
    const cancel = () => { cancelled = true; if (timer !== null) clearTimeout(timer); timer = null; unsubscribe(); document.removeEventListener('visibilitychange', visibility); };
    const update = () => {
        if (cancelled) return;
        if (playbackHolds.active || document.hidden) {
            if (timer !== null) { remaining = Math.max(0, remaining - (Date.now() - started)); clearTimeout(timer); timer = null; }
        } else {
            started = Date.now();
            timer = setTimeout(() => { cancel(); fn(); }, remaining);
        }
    };
    const visibility = () => update();
    const unsubscribe = playbackHolds.subscribe(update);
    document.addEventListener('visibilitychange', visibility);
    update();
    return cancel;
}
