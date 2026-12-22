import { renderVerticalPage } from './vertical-reader';
import { streamCueRanges, type StreamUnit } from './stream-units';
import { uiV2Enabled, applyUiV2DialogueLayout } from './ui-v2';

/** DOM-only radio display. show() is called by the reader after audio ended (or
 * a deliberate transport action); progress() receives media time, never wall time. */
export class StreamScroll {
    private current: HTMLElement | null = null;
    private preview: HTMLElement | null = null;
    private outgoing: HTMLElement | null = null;
    private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
    private frame = 0;
    private unit: StreamUnit | null = null;
    private readTo = -1;
    private resize: ResizeObserver;
    private disposed = false;
    private fontsLoaded = () => { if (!this.disposed) { this.alignRows(); this.pan(); } };

    constructor(private box: HTMLElement, private decorate?: (line: HTMLElement) => void,
                private onCharIndex?: (readTo: number) => void) {
        box.classList.add('stream-viewport');
        box.replaceChildren();
        this.resize = new ResizeObserver(this.fontsLoaded);
        this.resize.observe(box);
        document.fonts?.addEventListener('loadingdone', this.fontsLoaded);
        void document.fonts?.ready.then(this.fontsLoaded);
    }

    private row(unit: StreamUnit, preview: boolean): HTMLElement {
        const row = document.createElement('div');
        // AI narrative chunk 是多行换行窗口；静态页/旧逐句仍是 80px 单行横向跟读。
        row.className = 'stream-sentence' + (preview ? ' stream-preview' : ' stream-current')
            + (unit.dynamicCues ? ' stream-chunk' : '');
        row.dataset.unitId = unit.id;
        if (preview) row.setAttribute('aria-hidden', 'true');
        else row.tabIndex = 0; // 单行窗口的行盒是横向滚动容器，方向键也能跟读。
        renderVerticalPage(row, unit, true, preview ? undefined : this.decorate);
        const track = row.firstElementChild as HTMLElement;
        track.classList.add('stream-track');
        // Keep ruby base + annotation in one atom; punctuation/Latin/emoji receive
        // ordinary spans, all indexed by the same canonical code point offsets.
        let index = 0;
        const walk = (parent: HTMLElement): void => {
            for (const node of Array.from(parent.childNodes)) {
                if (node instanceof HTMLElement && node.classList.contains('ui-v2-auto-quote')) continue;
                if (node instanceof HTMLElement && node.tagName === 'RUBY') {
                    const atom = document.createElement('span');
                    atom.className = 'stream-char'; atom.dataset.offset = String(index++);
                    node.replaceWith(atom); atom.append(node);
                } else if (node.nodeType === Node.TEXT_NODE) {
                    const fragment = document.createDocumentFragment();
                    for (const ch of Array.from(node.textContent ?? '')) {
                        const span = document.createElement('span');
                        span.className = /^\p{Zs}$/u.test(ch)
                            ? 'stream-char stream-space'
                            : 'stream-char';
                        span.dataset.offset = String(index++); span.textContent = ch;
                        fragment.append(span);
                    }
                    node.replaceWith(fragment);
                } else if (node instanceof HTMLElement) walk(node);
            }
        };
        walk(track);
        applyUiV2DialogueLayout(track, unit.text);
        return row;
    }

    private clearOutgoing(): void {
        if (this.cleanupTimer !== null) clearTimeout(this.cleanupTimer);
        this.cleanupTimer = null;
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.outgoing?.remove(); this.outgoing = null;
    }

    show(unit: StreamUnit, next?: StreamUnit): void {
        if (this.disposed) return;
        this.clearOutgoing();
        // 模式随 unit 切换：只有带 dynamicCues 的 AI chunk 用多行窗口，返回静态页时必须复原。
        const chunk = !!unit.dynamicCues;
        this.box.classList.toggle('stream-chunk-mode', chunk);
        this.box.scrollTop = 0;
        const previous = this.current;
        const previousChunk = !!previous?.classList.contains('stream-chunk');
        if (previous?.firstElementChild) this.resize.unobserve(previous.firstElementChild);
        this.preview?.remove();
        this.unit = unit; this.readTo = -1;
        this.current = this.row(unit, false);
        this.preview = next ? this.row(next, true) : null;
        const animate = previous && !matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (animate) {
            this.outgoing = previous;
            previous.className = 'stream-sentence stream-outgoing' + (previousChunk ? ' stream-chunk' : '');
            previous.setAttribute('aria-hidden', 'true');
            this.current.classList.add('stream-enter');
        } else previous?.remove();
        this.box.append(this.current);
        this.resize.observe(this.current.firstElementChild!);
        if (this.preview) this.box.append(this.preview);
        this.alignRows();
        if (animate) {
            void this.current.offsetWidth;
            this.frame = requestAnimationFrame(() => {
                this.frame = 0;
                this.current?.classList.remove('stream-enter');
                previous.classList.add('stream-exit');
                // Start cleanup with the actual transition frame, not show():
                // a busy frame must not consume the 400ms animation budget.
                // This timer only removes the old row; it cannot advance text.
                this.cleanupTimer = setTimeout(() => { this.outgoing?.remove(); this.outgoing = null; this.cleanupTimer = null; }, 450);
            });
        }
    }

    progress(unit: StreamUnit, cueIndex: number, currentTime: number, duration: number): void {
        if (this.disposed || this.unit !== unit || !Number.isFinite(duration) || duration <= 0) return;
        const ranges = streamCueRanges(unit);
        const range = ranges[cueIndex];
        if (!range) return;
        const fraction = Math.max(0, Math.min(1, currentTime / duration));
        this.readTo = Math.min(range.end - 1, range.start + Math.floor((range.end - range.start) * fraction));
        for (const el of this.current?.querySelectorAll<HTMLElement>('.stream-char') ?? []) {
            el.classList.toggle('stream-read', Number(el.dataset.offset) <= this.readTo);
        }
        this.onCharIndex?.(this.readTo);
        this.pan();
    }

    finish(unit: StreamUnit, cueIndex: number): void { this.progress(unit, cueIndex, 1, 1); }

    /** Native ruby/font metrics differ across Blink and WebKit. Centre the
     * measured base + annotation envelope inside the fixed 80px single-line
     * viewport; multi-line chunk rows keep top 0 (CSS centres them instead). */
    private alignRows(): void {
        if (uiV2Enabled()) {
            for (const row of [this.current, this.preview]) {
                const track = row?.firstElementChild as HTMLElement | null;
                if (track) track.style.top = '0px';
            }
            return;
        }
        for (const row of [this.current, this.preview]) {
            const track=row?.firstElementChild as HTMLElement | null;
            if(!row||!track)continue;
            track.style.top='0px';
            // 多行 chunk 没有单行行盒可居中：保持 0，避免把整段文字上移。
            if (row.classList.contains('stream-chunk')) continue;
            const rects:DOMRect[]=[];
            for(const ruby of track.querySelectorAll('ruby')){
                const range=document.createRange();range.selectNodeContents(ruby.firstChild!);
                rects.push(range.getBoundingClientRect());
                const rt=ruby.querySelector('rt');if(rt)rects.push(rt.getBoundingClientRect());
            }
            const visible=rects.filter(r=>r.height>0);if(!visible.length)continue;
            const bounds=row.getBoundingClientRect();
            const top=Math.min(...visible.map(r=>r.top)),bottom=Math.max(...visible.map(r=>r.bottom));
            track.style.top=`${(bounds.top+bounds.bottom-top-bottom)/2}px`;
        }
    }

    private pan(): void {
        const track = this.current?.querySelector<HTMLElement>('.stream-track');
        const active = track?.querySelector<HTMLElement>(`[data-offset="${this.readTo}"]`);
        if (!track || !this.current || !active) return;
        if (uiV2Enabled() || this.current.classList.contains('stream-chunk')) {
            // 多行模式没有横向溢出，跟读改为纵向：整段仍由孩子自己上下滑。
            const box = this.box.getBoundingClientRect(), r = active.getBoundingClientRect(), pad = 6;
            if (r.bottom > box.bottom - pad) this.box.scrollTop += r.bottom - box.bottom + pad;
            else if (r.top < box.top + pad) this.box.scrollTop -= box.top + pad - r.top;
            return;
        }
        const r = active.getBoundingClientRect(), t = track.getBoundingClientRect();
        const max = Math.max(0, track.scrollWidth - this.current.clientWidth);
        const x = Math.max(0, Math.min(max, r.right - t.left - this.current.clientWidth + 14));
        // Native scrolling keeps every glyph reachable by touch/keyboard when
        // narration is muted or paused. Media updates still follow the active
        // character; only the reader's ended/transport events can turn a unit.
        this.current.scrollLeft = x;
    }

    dispose(): void {
        this.disposed = true;
        document.fonts?.removeEventListener('loadingdone', this.fontsLoaded);
        this.clearOutgoing(); this.resize.disconnect();
        this.box.classList.remove('stream-viewport', 'stream-chunk-mode');
        this.box.replaceChildren();
        this.unit = null; this.current = this.preview = null;
    }
}
