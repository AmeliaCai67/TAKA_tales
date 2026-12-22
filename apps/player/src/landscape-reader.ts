// 横屏暖纸收音机阅读器（2026-11-06，原版暖纸专属）
//
// 职责只有「右栏台词怎么读」：全部 stream unit 一次铺开成歌词行（当前句放大、前后句变暗），
// 句级音频按媒体时间推进逐字高亮，长内容只让歌词容器把当前句柔和居中；固定播放行的按键语义
// （上一句 / 暂停继续 / 下一句）也在这里接线。
// 不拥有：spread 构图与翻页（book.ts）、场景状态机 / 选项 / 进度（engine.ts）、画面触点（scene-touches）。
// 播放语义完整复用 VerticalReader：媒体时间驱动、暂停冻结、遮罩 hold/release、切场 dispose；
// 静音或音频失败时退化为按时长静默推进，选项与全文仍可读（旧绘本同款兜底）。
import { VerticalReader, renderVerticalPage, type PageAudioResult } from './vertical-reader';
import { streamCueRanges, type StreamUnit } from './stream-units';
import { pauseReaderSpeech, playSpeechCues, resumeReaderSpeech, stopSpeech, prefetchTtsCue, dynamicCueUrl, prepareSpeechChunk, playNarrativeChunk, pcmFirstChunkEnabled } from './speech';
import type { ReplyOwnerHandle } from './audio-cache';
import type { PreparedSpeechChunk } from './speech';
import type { CuePhase, CueMediaTime } from './speech';
import type { ResolvedSpeechCue } from './speech-cues';
import type { PcmPreconnect } from './tts-transport';
import { shouldUseChunkPrepare, isChunkPrepareMuted } from './landscape-reader-utils';
import { storyAudioDisabled } from './audio-policy';
import { speechPref } from './settings';
import { readingDelay } from './overlays';
import { mountReaderRateHold } from './reader-rate-hold';
import { pack } from './pack';
import { uiIcon } from './ui-icons';
import { t } from './i18n';
import { beginVoiceWait, endVoiceWait } from './voice-wait';
import { applyUiV2DialogueLayout } from './ui-v2';

/** book.ts 建好的右栏容器：歌词区、固定播放行、整个右侧阅读面（点按补完） */
export interface RadioDom {
    lyrics: HTMLElement;
    transport: HTMLElement;
    panel: HTMLElement;
}

export interface RadioReaderOptions {
    sceneKey: string;
    specialListen?: boolean;
    /** A4：AI 承接文本（dynamicCue）句级播放/预热用的回应语言；静态 cue 不受影响 */
    responseLang?: "zh" | "en";
    /** look-ahead reply owner（spec §7.2）：跨 unit 存活的共享 ready/in-flight 层；缺省 = 旧行为 */
    owner?: ReplyOwnerHandle | null;
    /** PCM 首 chunk 的生成期预连接（2026-11-28）：只对 index 0 的 AI reply 生效，消费一次 */
    pcm?: PcmPreconnect | null;
    /** chunk preparation lease 回调：reader 不持有全局 preparation，只通知 engine 复用 currentChunkPreparation */
    releasePreparation?: () => void;
    onPrepared?: (handle: PreparedSpeechChunk) => void;
    decorate?: (line: HTMLElement) => void;
    /** 全部台词已呈现（选项/「继续」挂载时机）——只触发一次 */
    onSettled: () => void;
    /** 当前句换页：断点续玩页码与进度保存 */
    onPresent?: (unit: StreamUnit, index: number) => void;
    /** 真实字幕进度（2026-12-06 story-act-cues）：读到的页内码点索引。 */
    onCharIndex?: (unit: StreamUnit, readTo: number) => void;
    /** 翻页/停止：只取消当前效果，保留同一回复未来页的演出队列。 */
    onStopAudio?: () => void;
    /** 最后一句读完（音频自然结束） */
    onComplete?: () => void;
}

type IconName = Parameters<typeof uiIcon>[0];

/** 点右栏 / 计时到期都只结算一次；音频是否读完与选项呈现无关（静音也能选）。 */
const SETTLE_MS = 800;

export class LandscapeRadioReader {
    private readonly units: readonly StreamUnit[];
    private readonly dom: RadioDom;
    private readonly opts: RadioReaderOptions;
    private readonly reader: VerticalReader;
    private readonly rows: HTMLElement[] = [];
    private readonly previousButton: HTMLButtonElement;
    private readonly pauseButton: HTMLButtonElement;
    private readonly nextButton: HTMLButtonElement;
    private readonly resize: ResizeObserver;
    private settleTimer: (() => void) | null = null;
    private silent: { cancel(): void }[] = [];
    private frame = 0;
    private index = -1;
    private paused = false;
    private settled = false;
    private completed = false;
    private pendingNarrationActions: (() => void)[] = [];
    private disposed = false;
    private readonly prefetchedNextIndices = new Set<number>();
    private readonly rateHold: ReturnType<typeof mountReaderRateHold>;

    constructor(dom: RadioDom, units: readonly StreamUnit[], opts: RadioReaderOptions) {
        this.dom = dom;
        this.units = units;
        this.opts = opts;

        for (const unit of units) {
            const row = document.createElement('div');
            row.className = 'book-radio-lyric';
            row.dataset.unitId = unit.id;
            // 动态行在 prepare/show 前隐藏；静态行保持原有可见布局
            if (unit.dynamicCues) row.hidden = true;
            renderVerticalPage(row, unit, true, opts.decorate);
            // 逐字高亮：正文（含 ruby 与词条链接）按 Unicode 码点摊平成 .stream-char，
            // 偏移量口径与 stream-units / cueRanges 完全一致（标点、换行也占一个偏移）。
            const line = row.firstElementChild as HTMLElement;
            let offset = 0;
            const walk = (parent: HTMLElement): void => {
                for (const node of Array.from(parent.childNodes)) {
                    if (node instanceof HTMLElement && node.classList.contains('ui-v2-auto-quote')) continue;
                    if (node instanceof HTMLElement && node.tagName === 'RUBY') {
                        const atom = document.createElement('span');
                        atom.className = 'stream-char';
                        atom.dataset.offset = String(offset++);
                        node.replaceWith(atom);
                        atom.append(node);
                    } else if (node.nodeType === Node.TEXT_NODE) {
                        const fragment = document.createDocumentFragment();
                        // UX-05（P2-4）：同一文本节点内连续的拉丁/数字/撇号/连字符包成 .stream-word，
                        // 词内仍逐码点 .stream-char，offset 口径不变；不跨 RUBY/词条/元素边界
                        // （每个文本节点独立成词组，元素边界天然不跨）。
                        let word: HTMLSpanElement | null = null;
                        for (const ch of Array.from(node.textContent ?? '')) {
                            const span = document.createElement('span');
                            span.className = /^\p{Zs}$/u.test(ch)
                                ? 'stream-char stream-space'
                                : 'stream-char';
                            span.dataset.offset = String(offset++);
                            span.textContent = ch;
                            if (/[\p{Script=Latin}\p{N}'’-]/u.test(ch)) {
                                if (!word) {
                                    word = document.createElement('span');
                                    word.className = 'stream-word';
                                    fragment.append(word);
                                }
                                word.append(span);
                            } else {
                                word = null;
                                fragment.append(span);
                            }
                        }
                        node.replaceWith(fragment);
                    } else if (node instanceof HTMLElement) walk(node);
                }
            };
            walk(line);
            applyUiV2DialogueLayout(line, unit.text);
            this.rows.push(row);
            dom.lyrics.append(row);
        }

        const makeTransport = (className: string, icon: IconName, label: string): HTMLButtonElement => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = className;
            this.setTransport(btn, icon, label);
            return btn;
        };
        // 文案只用视觉隐藏文字；传输键额外加 aria-label/title 供读屏与悬停提示。
        this.previousButton = makeTransport('reader-previous transport-button', 'prev', t('reader.prev_line'));
        this.previousButton.setAttribute('aria-label', t('reader.prev_line'));
        this.previousButton.title = t('reader.prev_line');
        this.pauseButton = makeTransport('reader-pause transport-button main', 'pause', t('reader.pause'));
        this.nextButton = makeTransport('reader-next transport-button', 'next', t('reader.next_line'));
        this.nextButton.setAttribute('aria-label', t('reader.next_line'));
        this.nextButton.title = t('reader.next_line');
        dom.transport.replaceChildren(this.previousButton, this.pauseButton, this.nextButton);
        this.previousButton.onclick = e => {
            e.stopPropagation();
            if (this.completed && this.index > 0) this.reader.start(this.units[this.index - 1].id);
            else this.reader.previous();
        };
        this.nextButton.onclick = e => { e.stopPropagation(); this.reader.next(); };
        this.pauseButton.onclick = e => { e.stopPropagation(); this.reader.togglePause(); };
        this.rateHold = mountReaderRateHold(this.nextButton, 'landscape');
        const usePrepare = shouldUseChunkPrepare(units, this.opts.owner);

        this.reader = new VerticalReader(units, {
            show: (_page, index) => { this.retainWindow(index); this.show(index); },
            play: page => this.playUnit(page as StreamUnit),
            stopAudio: () => { this.opts.releasePreparation?.(); stopSpeech(); endVoiceWait('voice'); this.cancelSilent(); this.opts.onStopAudio?.(); },
            pauseAudio: pauseReaderSpeech,
            resumeAudio: resumeReaderSpeech,
            prepare: usePrepare ? async (page, _index, signal) => {
                if (isChunkPrepareMuted(speechPref.on, storyAudioDisabled())) return;
                // 首 unit 走 PCM 流式：不等整段 ready（失败时 playNarrativeChunk 内部回退）
                if (_index === 0 && pcmFirstChunkEnabled()) return;
                const unit = page as StreamUnit;
                if (!unit.dynamicCues || !this.opts.owner) return;
                beginVoiceWait('voice'); // 绘本/收音机同一套立绘等待演出（文案只给读屏）
                const result = await prepareSpeechChunk(unit.dynamicCues, {
                    owner: this.opts.owner, responseLang: this.opts.responseLang, consumer: 'demand', signal,
                });
                if (signal.aborted) { result.release(); return; }
                this.opts.onPrepared?.(result);
                if (!result.ok) throw new Error('chunk prepare failed');
            } : undefined,
            stateChanged: paused => {
                this.paused = paused;
                this.pauseButton.onclick = e => { e.stopPropagation(); this.reader.togglePause(); };
                this.setTransport(this.pauseButton, paused ? 'play' : 'pause', paused ? t('reader.resume') : t('reader.pause'));
                this.pauseButton.setAttribute('aria-pressed', String(paused));
                document.body.classList.toggle('reader-paused', paused);
            },
            waiting: () => {
                // 真正的播放失败（未走静默兜底）：改为重听本句，不自动跳过。
                this.pauseButton.onclick = e => { e.stopPropagation(); this.reader.replay(); };
                this.setTransport(this.pauseButton, 'replay', t('reader.replay'));
            },
            pageChanged: (page, index) => this.opts.onPresent?.(page as StreamUnit, index),
            complete: () => {
                endVoiceWait('voice');
                this.completed = true;
                this.finishRow();
                // VerticalReader 完成后退出页索引；显式重新 start 才能重听或回上一句。
                this.setTransport(this.pauseButton, 'replay', t('reader.replay'));
                this.pauseButton.setAttribute('aria-pressed', 'false');
                this.pauseButton.onclick = e => { e.stopPropagation(); this.reader.start(this.units[this.index].id); };
                this.opts.onComplete?.();
                const actions = this.pendingNarrationActions;
                this.pendingNarrationActions = [];
                for (const action of actions) { if (!this.disposed) action(); }
            },
        }, 0, true);

        this.resize = new ResizeObserver(() => this.center());
        this.resize.observe(dom.lyrics);
        void document.fonts?.ready.then(() => { if (!this.disposed) this.center(); });
        this.settleTimer = readingDelay(() => this.settle(), SETTLE_MS);
    }

    /** 断点续玩/布局刷新恢复：pageId 是 stream unit id（页面首个 unit 的 id 即 sourcePageId） */
    start(pageId?: string, paused = false): void {
        if (this.disposed || !this.units.length) return;
        this.paused = paused;
        this.reader.start(pageId, paused);
    }

    /** 台词呈现完成（点右栏可提前结算）；幂等 */
    settle(): void {
        if (this.disposed || this.settled) return;
        this.settled = true;
        this.settleTimer?.();
        this.settleTimer = null;
        this.opts.onSettled();
    }

    /** 重听当前句（2.0 点击字卡或塔卡触发；已播完时用 start(当前句id) 重播） */
    replayCurrent(): void {
        if (this.disposed || !this.units.length) return;
        const target = this.units[this.index] ?? this.units[0];
        if (!target) return;
        if (this.completed || this.reader.position.id === undefined) {
            this.reader.start(target.id);
        } else {
            this.reader.replay();
        }
    }

    get position(): { id?: string; paused: boolean } {
        return { id: this.units[this.index]?.id, paused: this.paused || this.completed };
    }

    /** 选项可能先呈现或晚于音频完成：两种顺序都只在正文结束后执行，重听不重复排队。 */
    afterNarration(action: () => void): void {
        if (this.disposed) return;
        if (this.completed) action();
        else this.pendingNarrationActions.push(action);
    }

    suspend(): void { this.rateHold.cancel(false); this.reader.suspend(); }
    hold(): void { this.rateHold.cancel(false); this.reader.hold(); }
    release(): void { this.reader.release(); }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.pendingNarrationActions = [];
        this.rateHold.cancel(false); // 长按中途切场：语速必须回到家长设定，不能留在 2×
        this.rateHold.dispose();
        this.settleTimer?.();
        this.settleTimer = null;
        this.cancelSilent();
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.resize.disconnect();
        this.reader.dispose(); // 内部 stopAudio：停句、弃尾停
        this.opts.pcm?.close(); // 首 unit 没来得及消费的预连接：销毁即关闭（已消费的 close 是空操作）
        this.opts.releasePreparation?.(); // 保险：确保 preparation lease 释放
    }

    private setTransport(btn: HTMLButtonElement, icon: IconName, label: string): void {
        btn.dataset.transport = icon;
        btn.innerHTML = uiIcon(icon) + `<span class="vh-text">${label}</span>`;
    }

    private show(index: number): void {
        this.completed = false;
        this.index = index;
        // 换句重置高亮：旧句只保留 past 的暗色，新句从第一个字重新点亮（设计稿同款）
        for (const [i, row] of this.rows.entries()) {
            // 当前/已读行揭示；静态行保持原样；未准备的未来动态行继续隐藏
            if (i <= index || !this.units[i].dynamicCues) row.hidden = false;
            row.classList.toggle('is-current', i === index);
            row.classList.toggle('is-past', i < index);
            row.classList.toggle('is-next', i > index);
            if (i !== index) row.querySelectorAll<HTMLElement>('.stream-char.stream-read').forEach(el => el.classList.remove('stream-read'));
        }
        this.previousButton.disabled = index === 0;
        this.nextButton.disabled = index === this.units.length - 1;
        this.center();
    }

    /** 只滚动歌词容器，把当前句柔和放到中间；页面其余部分不动 */
    private center(): void {
        if (this.disposed) return;
        cancelAnimationFrame(this.frame);
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            const row = this.rows[this.index];
            const box = this.dom.lyrics;
            if (!row || !box.isConnected) return;
            const rowRect = row.getBoundingClientRect(), boxRect = box.getBoundingClientRect();
            const max = Math.max(0, box.scrollHeight - box.clientHeight);
            if (!max) return;
            const middle = box.scrollTop + rowRect.top - boxRect.top - (box.clientHeight - rowRect.height) / 2;
            const top = Math.max(0, Math.min(max, middle));
            if (Math.abs(top - box.scrollTop) < 1) return;
            const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
            box.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
        });
    }

    private markProgress(unit: StreamUnit, cueIndex: number, currentTime: number, duration: number): void {
        if (this.disposed || this.rows[this.index]?.dataset.unitId !== unit.id) return;
        if (!Number.isFinite(duration) || duration <= 0) return;
        const range = streamCueRanges(unit)[cueIndex];
        if (!range) return;
        const fraction = Math.max(0, Math.min(1, currentTime / duration));
        const readTo = Math.min(range.end - 1, range.start + Math.floor((range.end - range.start) * fraction));
        for (const el of this.rows[this.index].querySelectorAll<HTMLElement>('.stream-char')) {
            el.classList.toggle('stream-read', Number(el.dataset.offset) <= readTo);
        }
        this.opts.onCharIndex?.(unit, readTo);
    }

    private finishRow(): void {
        const row = this.rows[this.index];
        row?.querySelectorAll<HTMLElement>('.stream-char').forEach(el => el.classList.add('stream-read'));
    }

    /** look-ahead retune（spec §5）：skip/上一句/下一句/present 按新目标回收预取窗口——
     *  保留当前与下一 unit 的全部 dynamicCues；旧逐句 dynamicCue 继续兼容 chunk=0。 */
    private retainWindow(index: number): void {
        const owner = this.opts.owner;
        if (!owner) return;
        const keep = new Set<string>();
        const collectChunk = (u?: StreamUnit) => {
            if (!u?.dynamicCues) return;
            for (const c of u.dynamicCues) {
                const url = dynamicCueUrl(c, this.opts.responseLang);
                if (url) keep.add(url);
            }
        };
        collectChunk(this.units[index]);
        collectChunk(this.units[index + 1]);
        for (const c of [this.units[index]?.dynamicCue, this.units[index + 1]?.dynamicCue]) {
            const u = c ? dynamicCueUrl(c, this.opts.responseLang) : null;
            if (u) keep.add(u);
        }
        owner.retainPrefetchOnly(keep);
    }

    private playUnit(unit: StreamUnit): Promise<PageAudioResult> {
        if (unit.silent) { endVoiceWait('voice'); return this.dwell(unit); }
        const cues = unit.dynamicCues
            ? unit.dynamicCues
            : unit.dynamicCue
                ? [unit.dynamicCue]
                : unit.cues?.map(c => ({ ...c, file: pack().baseUrl + c.file })) ?? [];
        if (!cues.length) return this.dwell(unit);
        const unitIndex = this.units.indexOf(unit);
        const cueIndex = (id: string) => cues.findIndex(c => c.id === id);
        const onCue = (cue: ResolvedSpeechCue, phase: CuePhase) => {
            if (phase === 'playing' || phase === 'failed') endVoiceWait('voice'); // 真实 playing 即退出；失败也不留在等待态
            if (phase === 'playing') {
                document.dispatchEvent(new CustomEvent('taka-narration-line', {
                    detail: { scene: this.opts.sceneKey, who: cue.who, text: cue.kind === 'static' ? cue.text : cue.displayText },
                }));
                const ci = cueIndex(cue.id);
                // narrative chunk：当前 unit 第一条 cue playing 后准备下一 unit 全部 dynamicCues
                if (this.opts.owner && unit.dynamicCues && ci === 0) {
                    const next = this.units[unitIndex + 1];
                    if (next?.dynamicCues && !this.prefetchedNextIndices.has(unitIndex + 1)) {
                        this.prefetchedNextIndices.add(unitIndex + 1);
                        prepareSpeechChunk(next.dynamicCues, {
                            owner: this.opts.owner, responseLang: this.opts.responseLang, consumer: 'prefetch',
                        }).then(r => r.release()).catch(() => {});
                    }
                } else if (this.opts.owner && unit.dynamicCue) {
                    // look-ahead（spec §7.2）：旧逐句动态 unit 真实 playing 后准备 N+1
                    const next = this.units[unitIndex + 1]?.dynamicCue;
                    if (next) prefetchTtsCue(next, this.opts.responseLang, this.opts.owner);
                }
            }
            if (phase === 'ended') this.markProgress(unit, cueIndex(cue.id), 1, 1);
        };
        const onProgress = (cue: ResolvedSpeechCue, time: CueMediaTime) =>
            this.markProgress(unit, cueIndex(cue.id), time.currentTime, time.duration);
        // 首 unit 走 PCM 流式（跳过全 ready 屏障）；失败时内部回退完整 Blob（从失败那条 cue 起）
        const playback = unitIndex === 0 && !!unit.dynamicCues && pcmFirstChunkEnabled()
            ? playNarrativeChunk({
                cues, pcm: this.opts.pcm ?? null, duck: !!this.opts.specialListen,
                responseLang: this.opts.responseLang, owner: this.opts.owner, onCue, onProgress,
            })
            : playSpeechCues(cues, {}, onCue, !!this.opts.specialListen, onProgress, this.opts.responseLang, this.opts.owner);
        return playback
            .then(result => {
                if (result === 'muted') endVoiceWait('voice');
                return result === 'ended' || result === 'cancelled' ? result : this.dwell(unit);
            })
            .catch(() => this.dwell(unit));
    }

    /** 静音/音频失败/无音频句：按文字长度静默停留后自动推进（全文与选项本来就已可读） */
    private dwell(unit: StreamUnit): Promise<PageAudioResult> {
        const chars = Array.from(unit.text).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
        const ms = Math.min(3800, Math.max(850, chars * 145));
        return new Promise(resolve => {
            let done = false;
            const finish = (result: PageAudioResult) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                this.silent = this.silent.filter(item => item !== entry);
                resolve(result);
            };
            const timer = setTimeout(() => finish('ended'), ms);
            const entry = { cancel: () => finish('cancelled') };
            this.silent.push(entry);
        });
    }

    private cancelSilent(): void {
        for (const entry of this.silent.slice()) entry.cancel();
        this.silent = [];
    }
}
