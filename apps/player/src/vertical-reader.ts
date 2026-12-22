// Portrait pagination runs within a scene; entering a page never re-enters the scene.
import type { VerticalPage } from './story';
import { applyRuby } from './ruby-text';
import { uiV2Enabled, formatUiV2DialogueText, balanceUiV2Quotes } from './ui-v2';

export type PageAudioResult = 'ended' | 'failed' | 'muted' | 'cancelled';
export interface VerticalReaderHooks {
    show: (page: VerticalPage, index: number) => void;
    play: (page: VerticalPage) => Promise<PageAudioResult>;
    stopAudio: () => void;
    pauseAudio?: () => void;
    resumeAudio?: () => void;
    stateChanged?: (paused: boolean) => void;
    waiting: (page: VerticalPage, index: number) => void;
    complete: () => void;
    pageChanged?: (page: VerticalPage, index: number) => void;
    /** 当前页有音频准备时，在 prepare 之前调用；用于显示“正在准备语音”状态。 */
    preparing?: (page: VerticalPage, index: number) => void;
    /** 可选准备屏障。返回的 Promise 被 await；resolve 后 show→play，reject 时 fail-soft 继续 show→play。 */
    prepare?: (page: VerticalPage, index: number, signal: AbortSignal) => Promise<void>;
}

/** Audio failure/muting falls back to reading-dwell advance (A5); only legacy
 * non-audioDriven readers still wait for a deliberate action. */
export class VerticalReader {
    /** audioDriven 页静音/音频失败时的阅读尾停（engine 构造传 0 只影响 ended 路径，不用于此） */
    private static readonly QUIET_DWELL_MS = 1400;
    private generation = 0;
    private paused = false;
    private ended = false;
    private pendingAdvance = false;
    private audioDriven: boolean;
    private startHeld = false;
    private suspended = false;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private dwellDeadline = 0;      // 自动翻页到期时刻（暂停时据此折算剩余尾停）
    private dwellRemaining: number | null = null; // 暂停冻结的剩余尾停；恢复时续延，不重播整页
    private index = -1;
    private disposed = false;
    private prepareCtl: AbortController | null = null;
    private shownForIndex = -1; // 避免同页在准备屏障期间重复 DOM show
    get position(): { id?: string; paused: boolean } {
        return { id: this.pages[this.index]?.id, paused: this.paused };
    }
    private pages: readonly VerticalPage[];
    private hooks: VerticalReaderHooks;
    private delayMs: number;
    constructor(pages: readonly VerticalPage[], hooks: VerticalReaderHooks, delayMs = 1400, audioDriven = false) {
        this.audioDriven = audioDriven;
        this.pages = pages;
        this.hooks = hooks;
        this.delayMs = delayMs; // 普通页默认尾停 1400ms（2026-10-30 段落页节奏）；页面 dwellMs 逐页覆盖
    }

    start(pageId?: string, paused = false): void {
        if (this.disposed || !this.pages.length) return;
        this.paused = paused;
        this.shownForIndex = -1; // 显式 start 允许重新 show
        const target = pageId ? this.pages.findIndex(page => page.id === pageId) : 0;
        this.present(Math.max(target, 0));
    }

    next(): void {
        if (this.disposed || this.index < 0) return;
        this.cancelCurrent();
        if (this.index + 1 >= this.pages.length) {
            this.index = -1;
            this.hooks.complete();
        } else this.present(this.index + 1);
    }

    replay(): void {
        if (this.disposed || this.index < 0) return;
        this.paused = false; this.suspended = false;
        this.shownForIndex = -1; // 显式 replay 允许重新 show
        this.present(this.index);
    }

    previous(): void {
        if (!this.disposed && this.index > 0) this.present(this.index - 1);
    }

    togglePause(): void {
        if (this.disposed || this.index < 0) return;
        this.paused = !this.paused;
        this.hooks.stateChanged?.(this.paused);
        if (this.paused) {
            if (this.prepareCtl) {
                // 准备期间被用户暂停：立即出字，让在途准备后台完成
                this.showOnce(this.pages[this.index], this.index);
            }
            if (this.timer !== null) {
                // 暂停冻结尾停：记下剩余毫秒，恢复时续延——不丢计时也不重播整页
                this.dwellRemaining = Math.max(0, this.dwellDeadline - Date.now());
                clearTimeout(this.timer);
                this.timer = null;
            }
            this.hooks.pauseAudio?.();
        } else if (this.startHeld) {
            this.present(this.index);
        } else if (this.audioDriven && this.pendingAdvance) {
            this.pendingAdvance = false; this.next();
        } else if (this.dwellRemaining !== null) {
            const ms = this.dwellRemaining;
            this.dwellRemaining = null;
            this.hooks.resumeAudio?.(); // 音频早已自然结束：引擎侧为空操作，仅为暂停/恢复成对
            this.armDwell(ms);
        } else if (this.suspended) {
            this.suspended = false;
            this.hooks.resumeAudio?.();
        } else if (this.ended) this.present(this.index);
        else this.hooks.resumeAudio?.();
    }

    /** Freeze media position and automatic turns; foreground recovery is an
     * explicit resume, with the same media attempt rather than a replay. */
    suspend(): void {
        if (this.disposed || this.index < 0) return;
        if (!this.paused) this.togglePause();
        this.suspended = true;
    }

    /* ===== 遮罩暂停（2026-10-31：codex 词条卡/设置抽屉）=====
       hold 冻结当前页音频与尾停，但不改用户可见的暂停态（不触发 stateChanged）；
       release 只在「遮罩打开前并非用户手动暂停」时续播——用户原本的手动暂停保持原样。
       嵌套遮罩由引擎计数后成对调用；遮罩期间被后台（suspend）或手动挂起时 release 不恢复，
       维持既有挂起语义（回前台由「继续播放」手动接续）。dispose 后两者皆为空操作。 */
    private holds = 0;
    private userPausedBeforeHold = false;

    hold(): void {
        if (this.disposed) return;
        this.holds++;
        if (this.holds > 1 || this.index < 0) return;
        this.userPausedBeforeHold = this.paused;
        if (this.prepareCtl && !this.paused) {
            // 准备期间被遮罩 hold：立即出字，让在途准备后台完成
            this.showOnce(this.pages[this.index], this.index);
        }
        if (this.paused) return; // 手动暂停态：音频已停、剩余尾停已冻结，无动作
        if (this.timer !== null) {
            this.dwellRemaining = Math.max(0, this.dwellDeadline - Date.now());
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.hooks.pauseAudio?.();
    }

    release(): void {
        if (this.disposed || this.holds === 0) return;
        this.holds--;
        if (this.holds > 0 || this.index < 0) return;
        const wasUserPaused = this.userPausedBeforeHold;
        this.userPausedBeforeHold = false;
        if (wasUserPaused) return; // 用户原本手动暂停：不被遮罩关闭自动恢复
        if (this.paused || this.suspended) return; // 遮罩期间被后台/挂起：维持挂起，不误恢复
        if (typeof document !== 'undefined' && document.hidden) return;
        if (this.startHeld) { this.present(this.index); return; }
        if (this.audioDriven && this.pendingAdvance) { this.pendingAdvance = false; this.next(); return; }
        if (this.dwellRemaining !== null) {
            const ms = this.dwellRemaining;
            this.dwellRemaining = null;
            this.hooks.resumeAudio?.(); // 音频已自然结束：为空操作，仅为暂停/恢复成对
            this.armDwell(ms); // 只续剩余尾停，不重播整页
        } else {
            this.hooks.resumeAudio?.();
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.cancelCurrent();
    }

    private cancelCurrent(): void {
        this.generation++;
        this.prepareCtl?.abort();
        this.prepareCtl = null;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.pendingAdvance = false;
        this.startHeld = false;
        this.dwellRemaining = null; // 翻页/跳过即放弃本页尾停
        this.hooks.stopAudio();
    }

    private showOnce(page: VerticalPage, index: number): void {
        if (this.shownForIndex === index) return;
        this.hooks.show(page, index);
        this.shownForIndex = index;
    }

    /** 尾停计时器：到期自动翻页；后台标签页改为挂起等手动恢复 */
    private armDwell(ms: number): void {
        const generation = this.generation;
        this.dwellDeadline = Date.now() + ms;
        this.timer = setTimeout(() => {
            this.timer = null;
            if (this.disposed || generation !== this.generation) return;
            if (typeof document !== 'undefined' && document.hidden) { this.suspend(); return; }
            this.next();
        }, ms);
    }

    private present(index: number): void {
        this.cancelCurrent();
        this.index = index;
        this.ended = false;
        this.hooks.stateChanged?.(this.paused);
        const page = this.pages[index];
        const generation = this.generation;

        if (this.hooks.prepare) {
            this.hooks.pageChanged?.(page, index);
            if (this.paused || this.holds > 0) {
                // 已暂停/被遮罩：先出字，等真正恢复时再准备播放
                this.showOnce(page, index);
                this.startHeld = true;
                return;
            }
            this.hooks.preparing?.(page, index);
            const ctl = new AbortController();
            this.prepareCtl = ctl;
            void (async () => {
                try {
                    await this.hooks.prepare!(page, index, ctl.signal);
                } catch {
                    // fail-soft：准备失败仍尝试显示并走既有播放/兜底路径
                }
                this.prepareCtl = null;
                if (this.disposed || generation !== this.generation) return;
                if (this.paused || this.holds > 0) {
                    // 准备期间被暂停/遮罩：立即出字一次，但不播放；恢复后重新准备
                    this.showOnce(page, index);
                    this.startHeld = true;
                    return;
                }
                this.showOnce(page, index);
                return this.runPlay(page, generation);
            })();
            return;
        }

        this.showOnce(page, index);
        this.hooks.pageChanged?.(page, index);
        void Promise.resolve().then(() => {
            if (this.disposed || generation !== this.generation) return 'cancelled' as const;
            if (this.paused) { this.startHeld = true; return 'cancelled' as const; }
            if (this.holds > 0) { this.startHeld = true; return 'cancelled' as const; }
            return this.hooks.play(page);
        }).catch(() => 'failed' as const).then(result => this.onPlaySettled(result, page, generation));
    }

    private runPlay(page: VerticalPage, generation: number): Promise<void> {
        return Promise.resolve()
            .then(() => {
                if (this.disposed || generation !== this.generation) return 'cancelled' as const;
                return this.hooks.play(page);
            })
            .catch(() => 'failed' as const)
            .then(result => this.onPlaySettled(result, page, generation));
    }

    private onPlaySettled(result: PageAudioResult | 'cancelled' | 'failed', page: VerticalPage, generation: number): void {
        if (this.disposed || generation !== this.generation) return;
        if (this.startHeld) return;
        this.ended = true;
        if (this.audioDriven) {
            if (result === 'ended') {
                this.pendingAdvance = true;
                if (this.paused || this.holds > 0) return;
                if (typeof document !== 'undefined' && document.hidden) { this.suspend(); return; }
                this.pendingAdvance = false;
                this.next(); // natural ended is the only automatic trigger; no dwell timer
                return;
            }
            if (result === 'cancelled') return; // 代际守卫已过滤，这里只兜底
            // A5（spec §3.1）：静音/无音频按阅读 dwell 口径自动推进，音频失败不无限等待——
            // 两者都不再把页面停在「重听」等待态挂死故事选项。
            if (this.paused || this.holds > 0) { this.pendingAdvance = true; return; }
            if (typeof document !== 'undefined' && document.hidden) { this.pendingAdvance = true; this.suspend(); return; }
            this.armDwell(page.dwellMs ?? VerticalReader.QUIET_DWELL_MS);
            return;
        }
        if (this.paused) return;
        if (result !== 'ended' || (typeof document !== 'undefined' && document.hidden)) { this.hooks.waiting(page, this.index); return; }
        this.armDwell(page.dwellMs ?? this.delayMs);
    }
}

/** 句末标点：拼音只注在汉字上，句号右侧那一格空白会把整行（拼音带 + 墨迹）往左拽，
 *  短句尤其明显。收尾标点单独包一层交给 CSS 半挂（负右边距），整块按「拼音 + 正文」
 *  的宽度居中。 */
const TAIL_PUNCT = /[\u3002\uff0c\u3001\uff01\uff1f\uff1b\uff1a\u2026,.;:!?]+$/;

/** 页面文案几乎都以段落换行收尾（"……。\n\n"），标点与空白在同一个文本节点里，
 *  所以匹配前先剥掉尾部空白、拆完再把空白原样接回去——DOM 文本仍与 page.text 逐字相等。 */
function hangTailPunctuation(line: HTMLElement): void {
    // 末尾可能先是纯空白节点（换行单独成节）；真正的标点在它前面的文本节点里。
    let node = line.lastChild;
    while (node && node.nodeType === Node.TEXT_NODE && !(node as Text).data.trim()) node = node.previousSibling;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const text = node as Text;
    const trimmed = text.data.replace(/\s+$/, '');
    const match = trimmed.match(TAIL_PUNCT);
    if (!match) return;
    const parent = text.parentNode;
    if (!parent) return;
    const punct = match[0];
    const trailing = text.data.slice(trimmed.length);
    text.data = trimmed.slice(0, trimmed.length - punct.length);
    const hang = document.createElement('span');
    hang.className = 'subtitle-hang';
    hang.textContent = punct;
    parent.insertBefore(hang, text.nextSibling);
    if (trailing) parent.insertBefore(document.createTextNode(trailing), hang.nextSibling);
}

/** Ruby rendering delegates to the shared renderer; unreviewed pinyin is never displayed.
 *  正文（含拼音、词条高亮）先铺进一个 .subtitle-line 包装，再由包装整体居中——不靠逐个
 *  ruby 的 inline 宽度各自凑位置。decorate 收到的就是这个包装节点。 */
export function renderVerticalPage(target: HTMLElement, page: VerticalPage, showPinyin: boolean,
                                   decorate?: (line: HTMLElement) => void): void {
    const line = document.createElement('span');
    line.className = 'subtitle-line';
    const text = uiV2Enabled() ? formatUiV2DialogueText(page.text) : page.text;
    line.textContent = text;
    target.replaceChildren(line);
    decorate?.(line);
    applyRuby(line, text, showPinyin ? { pinyin: page.pinyin, reviewed: page.reviewed } : null,
              `page/${page.id}`);
    hangTailPunctuation(line);
    if (uiV2Enabled()) balanceUiV2Quotes(line);
}
