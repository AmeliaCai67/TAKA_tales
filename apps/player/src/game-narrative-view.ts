import type { VerticalPage } from './story';
import { applyRuby } from './ruby-text';
import { lang } from './i18n';
/** Display pages are measured separately from audio units. Progress never seeks audio. */
export function mountNarrativeView(root: HTMLElement) {
    const text = root.querySelector<HTMLElement>('[data-game-narrative]')!;
    const reading = root.querySelector<HTMLElement>('.game-narrative-reading')!;
    const tools = root.querySelector<HTMLElement>('.game-narrative-tools')!;
    const previous = tools.querySelector<HTMLButtonElement>('[data-narrative-prev]')!;
    const next = tools.querySelector<HTMLButtonElement>('[data-narrative-next]')!;
    const pause = tools.querySelector<HTMLButtonElement>('[data-narrative-pause]')!;
    let page: VerticalPage = { id: '', text: '', pinyin: [], reviewed: false };
    let slices: [
        number,
        number
    ][] = [], index = 0, disposed = false, measuredWidth = 0, measuredHeight = 0, pendingFrame = 0;
    let boundary = (_direction: number) => { }, manual = () => { }, toggle = () => { };
    let hasPrevious = false, hasNext = false;
    const paint = (start: number, end: number) => {
        const value = Array.from(page.text).slice(start, end).join('');
        text.textContent = value;
        if (lang === 'zh')
            applyRuby(text, value, { reviewed: page.reviewed, pinyin: page.pinyin.slice(start, end) }, 'game-narrative');
    };
    const show = () => {
        const slice = slices[index];
        if (slice)
            paint(...slice);
        else
            text.replaceChildren();
        text.dataset.displayPage = String(index);
        previous.disabled = !hasPrevious && index === 0;
        next.disabled = !hasNext && index >= slices.length - 1;
    };
    const measure = () => {
        if (disposed || !text.clientWidth)
            return;
        measuredWidth = text.clientWidth;
        measuredHeight = reading.clientHeight;
        const chars = Array.from(page.text), oldOffset = slices[index]?.[0] ?? 0;
        slices = [];
        const bodyRows = () => {
            const rows: number[] = [];
            const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                if (node.parentElement?.closest('rt'))
                    continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const rect of range.getClientRects())
                    if (rect.width > .5 && !rows.some(y => Math.abs(y - rect.bottom) < 8))
                        rows.push(rect.bottom);
            }
            return rows.length;
        };
        // A binary search in the real ruby/font layout, including English word wrapping.
        for (let start = 0; start < chars.length;) {
            let lo = start + 1, hi = chars.length, end = lo;
            while (lo <= hi) {
                const mid = Math.floor((lo + hi) / 2);
                paint(start, mid);
                if (bodyRows() <= 2 && text.getBoundingClientRect().height <= reading.clientHeight + 1) {
                    end = mid;
                    lo = mid + 1;
                }
                else
                    hi = mid - 1;
            }
            if (lang === 'en' && end < chars.length) {
                const space = chars.slice(start, end).lastIndexOf(' ');
                if (space > 0)
                    end = start + space + 1;
            }
            // Keep identifiers and Latin words intact when a boundary has room to move.
            if (end < chars.length && /[A-Za-z0-9]/.test(chars[end]) && /[A-Za-z0-9]/.test(chars[end - 1])) {
                let word = end;
                while (word > start && /[A-Za-z0-9]/.test(chars[word - 1]))
                    word--;
                if (word > start)
                    end = word;
            }
            slices.push([start, end]);
            start = end;
        }
        index = Math.max(0, slices.findIndex(([start, end]) => start <= oldOffset && oldOffset < end));
        show();
    };
    const step = (direction: number) => {
        manual();
        const to = index + direction;
        if (to >= 0 && to < slices.length) {
            index = to;
            show();
        }
        else
            boundary(direction);
    };
    previous.onclick = () => step(-1);
    next.onclick = () => step(1);
    pause.onclick = () => toggle();
    const scheduleMeasure = () => {
        if (!pendingFrame && !disposed)
            pendingFrame = requestAnimationFrame(() => { pendingFrame = 0; measure(); });
    };
    // Repaginate when the available reading area changes, not when the caption
    // itself changes height. Defer outside ResizeObserver delivery (Safari).
    const resize = new ResizeObserver(() => { if (text.clientWidth !== measuredWidth || reading.clientHeight !== measuredHeight)
        scheduleMeasure(); });
    resize.observe(reading);
    const prefs = new MutationObserver(scheduleMeasure);
    prefs.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    prefs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    document.fonts.ready.then(scheduleMeasure);
    return {
        set(value: string, unit?: VerticalPage) {
            page = unit ?? { id: '', text: value, pinyin: [], reviewed: false };
            index = 0;
            slices = [];
            text.dataset.beat = page.id;
            text.hidden = !value.trim();
            previous.hidden = next.hidden = pause.hidden = !value.trim();
            measure();
        },
        navigate(fn: (direction: number) => void, before: () => void = () => { }) { boundary = fn; manual = before; },
        neighbours(before: boolean, after: boolean) { hasPrevious = before; hasNext = after; show(); },
        position(at: number, total: number) {
            root.querySelector<HTMLElement>('[data-narrative-position]')!.textContent = total ? `${at + 1} / ${total}` : '';
        },
        progress(fraction: number) {
            const offset = Math.floor(Array.from(page.text).length * Math.max(0, Math.min(1, fraction)));
            const to = slices.findIndex(([, end]) => offset < end);
            index = to < 0 ? Math.max(0, slices.length - 1) : to;
            show();
        },
        pause(fn: () => void) { toggle = fn; },
        paused(value: boolean) {
            pause.classList.toggle('is-playing', !value);
            pause.setAttribute('aria-label', lang === 'en' ? (value ? 'Play narration' : 'Pause narration') : (value ? '播放旁白' : '暂停旁白'));
        },
        destroy() { disposed = true; cancelAnimationFrame(pendingFrame); resize.disconnect(); prefs.disconnect(); },
    };
}
