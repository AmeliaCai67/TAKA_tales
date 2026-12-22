import { buildGameNarrative, matchNarrationSegments } from './game-narrative';
import type { GameShell } from './game-shell';
import type { Scene } from './story';
import { pack } from './pack';
import { lang, t } from './i18n';
import { beginVoiceWait, clearWaitStatus, endVoiceWait, writeWaitStatus } from './voice-wait';
import { parseTextSegs, playSpeechCues, stopSpeech, pauseReaderSpeech, resumeReaderSpeech, prefetchTtsCue, dynamicCueUrl, prepareSpeechChunk, isSpeechEnabled, playNarrativeChunk, pcmFirstChunkEnabled, type PreparedSpeechChunk, type CuePhase, type CueMediaTime } from './speech';
import { beginReplyOwner, narrativeChunkEnabled, type ReplyOwnerHandle } from './audio-cache';
import { playbackHolds } from './overlays';
import { storyVariables, resolveStoryText } from './story-state';
import type { PinyinAnnotation } from './ruby-text';
import type { SpeechCue, ResolvedSpeechCue } from './speech-cues';
import type { PcmPreconnect } from './tts-transport';
import type { StoryAct } from './engine-types';
import { cueRanges, streamCueRanges, type StreamUnit } from './stream-units';
import { buildDynamicNarrativeChunks } from './dynamic-narrative-chunks';
import { applyTtsAliases } from './tts-aliases';
import { cleanSpeechText } from './speech-cues';
import { createStoryActEffects, createStoryActPlayer } from './story-act-player';
import { InteractionAudio } from './mechanics/interaction-audio';
interface NarrationOptions {
    reply?: string;
    auto?: boolean;
    annotation?: PinyinAnnotation;
    cues?: SpeechCue[];
    /** A4：reply（AI 承接文本）的回应语言——动态 TTS 声线跟随；缺省 = 界面/包语言 */
    responseLang?: "zh" | "en";
    complete?: () => void;
    /** A5 选项门（spec §3）：旁白呈现完成时触发一次——自然听完/静音推进/主动跳到末拍
     *  传 heard=true；音频失败也放行（不迟到）但 heard=false（不算完整听过）。
     *  auto=false 的手动旁白（arms 舞台）不走此门，由调用方自行决定挂载时机。 */
    reveal?: (heard: boolean) => void;
    /** PCM 首 chunk 的生成期预连接（2026-11-28）：只对 index 0 的 AI reply 拍生效，消费一次 */
    pcm?: PcmPreconnect | null;
    /** 主路字幕锚点演出（2026-12-06）：按真实朗读字幕触发。 */
    acts?: StoryAct[];
}
const players = new WeakMap<GameShell, ReturnType<typeof createNarration>>();
export function gameNarration(shell: GameShell) { return players.get(shell); }
export function mountGameNarration(shell: GameShell, scene: Scene, key: string, options: NarrationOptions = {}) {
    players.get(shell)?.dispose();
    const player = createNarration(shell, scene, key, options);
    players.set(shell, player);
    return player;
}
function createNarration(shell: GameShell, scene: Scene, key: string, options: NarrationOptions) {
    shell.root.dataset.storyActs = String(options.acts?.length ?? 0);
    const chunkEnabled = !!options.reply && !options.cues && narrativeChunkEnabled();
    const replyUnits: StreamUnit[] = chunkEnabled
        ? buildDynamicNarrativeChunks(
            parseTextSegs(options.reply!, scene.voiceOverrides, options.responseLang),
            options.responseLang ?? lang,
        )
        : [];
    // 无有效 seg 时保留原文 narrator 回退，由共享构建器生成合法 dynamicCues。
    if (chunkEnabled && options.reply && !replyUnits.length) {
        replyUnits.push(...buildDynamicNarrativeChunks([{ who: 'narrator', text: options.reply! }], options.responseLang ?? lang));
    }
    const beats = chunkEnabled
        ? replyUnits.map(unit => ({ id: unit.id, text: unit.text, unit }))
        : buildGameNarrative(options.cues ? { text: scene.text, verticalPages: [{ id: 'activity', text: scene.text, pinyin: options.annotation?.pinyin ?? [], reviewed: options.annotation?.reviewed ?? false }] } : options.reply ? { text: options.reply } : scene);
    let pendingAdvance = false;
    let index = 0, generation = 0, disposed = false, paused = true, ended = true, automatic = options.auto !== false;
    // 主路字幕锚点演出：只跟着 reply 的拍；静态旁白不建 session。
    // show/replay 重置本拍、skip 标记跳过；取消效果与 dispose 分离——换拍不能清掉未来拍。
    const actAudio = options.reply && options.acts?.length ? new InteractionAudio() : null;
    const actEffects = actAudio ? createStoryActEffects(actAudio) : null;
    const actSession = actAudio && actEffects && options.acts
        ? createStoryActPlayer(beats.map(beat => ({ text: beat.text })), options.acts, actEffects)
        : null;
    let actPage = -1;
    const cancelActs = () => { actEffects?.cancel(); actAudio?.stop(); };
    // look-ahead reply owner（spec §7.3）：游戏回复拍的跨拍准备；每拍 show→stopSpeech 不清 N+1 Blob。
    // 仅 reply（AI 承接）建 owner；场景旁白走静态 manifest/fallback，保持旧行为。dispose 失效。
    const owner: ReplyOwnerHandle | null = options.reply ? beginReplyOwner() : null;
    const life = new AbortController();
    let revealed = false;
    let prepared: PreparedSpeechChunk | null = null;
    const releasePrepared = () => { prepared?.release(); prepared = null; };
    let prepCtl: AbortController | null = null;
    const abortPrep = () => { prepCtl?.abort(); prepCtl = null; };
    // 语音等待演出（voice-wait）：游戏回复拍与竖屏/绘本共用同一套「塔卡在等」。
    // 每次 show 递增 generation；只有发起本拍的代次有权结束等待，旧拍晚到的回调
    // （中止的 prepare、旧 Audio 的 playing）不得清掉新拍刚点亮的演出。
    const endWaitFor = (g: number) => { if (g === generation && !disposed) endVoiceWait('voice'); };
    const revealOnce = (heard: boolean) => {
        if (revealed || disposed) return;
        revealed = true;
        options.reveal?.(heard);
    };
    const full = shell.root.querySelector<HTMLButtonElement>('[data-full-text]')!;
    const fullText = resolveStoryText(options.reply ?? scene.text);
    full.hidden = !fullText.trim() || /^【.*】$/.test(fullText.trim());
    full.onclick = () => {
        const body = document.createElement('div');
        body.className = 'game-full-text';
        body.textContent = fullText;
        shell.showFullText(body);
    };
    const fallbackCues = new Map<number, SpeechCue[]>();
    // Keep legacy static clips for packs without verticalPages; never make a new recording just for display wrapping.
    const ready = options.cues || options.reply || scene.verticalPages?.length ? Promise.resolve() : fetch(pack().baseUrl + (lang === 'en' ? 'audio-en/' : 'audio/') + 'manifest.json', { signal: life.signal })
        .then(r => r.ok ? r.json() : null).then(manifest => {
        const segments: {
            file: string;
            who: string;
            text: string;
        }[] = manifest?.[key]?.segments ?? [];
        const clean = (s: string) => applyTtsAliases(cleanSpeechText(s, lang), pack().ttsAliases ?? {}).replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
        const lines = beats.map(beat => parseTextSegs(beat.text, scene.voiceOverrides).map(s => clean(s.text)).join(''));
        matchNarrationSegments(lines, segments.map(s => clean(s.text))).forEach((range, i) => {
            if (range)
                fallbackCues.set(i, segments.slice(...range).map((s, j) => ({ id: `${key}-${i}-${j}`, kind: 'static', who: s.who, text: s.text, file: pack().baseUrl + (lang === 'en' ? 'audio-en/' : 'audio/') + s.file })));
        });
    }).catch(() => { });
    const setPaused = (value: boolean) => {
        paused = value;
        shell.narration.paused(value);
        shell.root.querySelectorAll('[data-touch="replay"]').forEach(button => button.classList.toggle('touch-playing', !value));
    };
    const resolveBeatCues = (beat: ReturnType<typeof buildGameNarrative>[number], beatIndex: number): SpeechCue[] => {
        let cues: SpeechCue[] = options.cues ?? beat.unit.dynamicCues ??
            beat.unit.cues?.map(c => ({ ...c, file: pack().baseUrl + c.file })) ?? fallbackCues.get(beatIndex) ??
            parseTextSegs(beat.text, scene.voiceOverrides, options.responseLang)
                // Display beats retain newlines. The parser may return an empty
                // trailing segment; only speakable segments belong in the queue.
                .filter(seg => cleanSpeechText(seg.text, options.responseLang ?? lang).length > 0)
                .map((seg, i) => ({ id: `game-${beatIndex}-${i}`, kind: 'tts', who: seg.who, template: seg.text, atomic: true }));
        if (beat.unit.silent)
            cues = [];
        return cues;
    };
    // retarget（终审 C 审查 2）：show 的目标 index 确定后按新窗口回收预取——保留当前+下一拍
    // 实际会播放的动态 key（variables 与播放同源），其余 prefetch lease 释放；目标升 demand 的
    // in-flight 因 retain 只删 prefetch lease、不碰 demand，不会被误 abort。
    const retuneWindow = (target: number): void => {
        if (!owner || disposed) return;
        const keep = new Set<string>();
        for (const at of [target, target + 1]) {
            const beat = beats[at];
            if (!beat) continue;
            const cues = beat.unit.dynamicCues ?? resolveBeatCues(beat, at).filter(c => c.kind === 'tts');
            for (const cue of cues) {
                const u = dynamicCueUrl(cue, options.responseLang, storyVariables());
                if (u) keep.add(u);
            }
        }
        owner.retainPrefetchOnly(keep);
    };
    const show = async (at: number, play = false, follow = false): Promise<void> => {
        const mine = ++generation;
        pendingAdvance = false;
        stopSpeech();
        abortPrep(); // 中止上一拍的 pending prepare（dispose 也走这里）
        releasePrepared(); // navigate/replay/dispose：释放上一拍已返回的 preparation lease
        endVoiceWait('voice'); // 新一拍（skip/navigate/replay/dispose 后重建）接管等待，本拍准备好再重新 begin
        index = Math.max(0, Math.min(beats.length - 1, at));
        if (actSession) {
            if (actPage >= 0 && actPage !== index) actSession.leavePage(actPage);
            actSession.activatePage(index); // replay/skip 后重建本拍队列；换拍同时取消上一拍效果
            actPage = index;
        }
        retuneWindow(index); // skip/navigate/replay：旧 N+1 预取回收，新目标升 demand 不误 abort
        ended = true;
        const beat = beats[index];
        if (!beat) {
            shell.setNarrative('');
            return;
        }
        shell.narration.neighbours(index > 0, index < beats.length - 1);
        shell.narration.position(index, beats.length);
        setPaused(!play);
        if (!play) {
            shell.setNarrative(beat.text, beat.unit);
            if (index === beats.length - 1) revealOnce(true); // 手动跳到末拍=跳过旁白，文本已完整可见
            return;
        }
        // chunk=1 AI reply：整拍音频 ready 后才 setNarrative；失败也 fail-soft 显示并播放。
        // 静音/故事音频禁用：立即显示，playSpeechCues 走 muted，零 GET——也不得开启等待演出。
        const voiceChunk = chunkEnabled && !!beat.unit.dynamicCues?.length && !!owner && isSpeechEnabled();
        if (voiceChunk) {
            beginVoiceWait('voice'); // chunk 语音准备开始：立绘演出先行，文案只给读屏
            writeWaitStatus(t('reader.preparing_voice'));
        }
        // 首拍走 PCM 流式（2026-11-28）：跳过「全 ready」屏障，首帧到达即出声。
        if (chunkEnabled && !(index === 0 && pcmFirstChunkEnabled()) && beat.unit.dynamicCues && beat.unit.dynamicCues.length && owner && isSpeechEnabled()) {
            prepCtl = new AbortController();
            const ctl = prepCtl;
            const prep = await prepareSpeechChunk(beat.unit.dynamicCues!, {
                owner: owner!, responseLang: options.responseLang, variables: storyVariables(), consumer: 'demand', signal: ctl.signal,
            });
            if (prepCtl === ctl) prepCtl = null;
            if (disposed || mine !== generation || ctl.signal.aborted) {
                // 已被新拍接管：交回 lease，但不得 end——新拍的演出正在等自己的 playing。
                prep.release();
                return;
            }
            prepared = prep;
            if (!prepared.ok) {
                prepared.release();
                prepared = null;
            }
        }
        shell.setNarrative(beat.text, beat.unit);
        if (voiceChunk) clearWaitStatus(); // 正文已出：读屏文案收起，立绘演出等真实 playing 再回正
        await ready;
        if (disposed || mine !== generation || paused) {
            endWaitFor(mine); // 换拍/暂停：不留悬空演出；恢复播放会重新 begin
            return;
        }
        // 下一拍动态 cue 预取（spec §7.3）：N 真实 playing 后准备 N+1 实际会播放的动态 cues；
        // 静态 fallback 继续走静态缓存。skip/navigate 的 stopSpeech 只释放播放 lease。
        let preparedNextAt = -1;
        const prepareBeat = (at: number): void => {
            if (!owner || disposed || at < 0 || at >= beats.length || at === preparedNextAt) return;
            const next = beats[at];
            if (chunkEnabled && next.unit.dynamicCues) {
                if (!next.unit.dynamicCues.length) return;
                preparedNextAt = at;
                void prepareSpeechChunk(next.unit.dynamicCues, {
                    owner, responseLang: options.responseLang, variables: storyVariables(), consumer: 'prefetch',
                }).then(r => r.release());
            } else {
                const cues = resolveBeatCues(next, at).filter(c => c.kind === 'tts');
                if (!cues.length) return;
                preparedNextAt = at;
                for (const cue of cues) prefetchTtsCue(cue, options.responseLang, owner, storyVariables());
            }
        };
        const cues = resolveBeatCues(beat, index);
        const ranges = beat.unit.dynamicCues
            ? streamCueRanges(beat.unit)
            : cues.every((c): c is Extract<SpeechCue, { kind: 'static' }> => c.kind === 'static')
                ? cueRanges({ ...beat.unit, cues })
                : [];
        ended = false;
        const onCue = (_cue: ResolvedSpeechCue, phase: CuePhase) => {
            if (phase === 'playing' || phase === 'failed') endWaitFor(mine); // 真实播放起点/失败才是演出退出信号
            if (phase === 'playing') prepareBeat(index + 1); // 跨拍 look-ahead（spec §7.3）
        };
        const onProgress = (cue: ResolvedSpeechCue, time: CueMediaTime) => {
            if (disposed || mine !== generation || !Number.isFinite(time.duration) || time.duration <= 0)
                return;
            const ordinal = cues.findIndex(c => c.id === cue.id), range = ranges[ordinal];
            const length = Array.from(beat.text).length;
            const fraction = range ? (range.start + (range.end - range.start) * time.currentTime / time.duration) / length : (ordinal + time.currentTime / time.duration) / Math.max(1, cues.length);
            shell.narration.progress(fraction);
            // 同一 fraction 换算成当前拍的页内码点索引；锚点按真实朗读字幕触发。
            if (actSession) actSession.onReadingProgress(index, Math.max(0, Math.floor(fraction * length)));
        };
        // 首拍（index 0）走 PCM 流式：跳过全 ready 屏障，首帧到达即出声；失败时内部回退
        // 完整 Blob（从失败那条 cue 起，已播过的不重读）。
        const playback = index === 0 && !!beat.unit.dynamicCues?.length && pcmFirstChunkEnabled()
            ? playNarrativeChunk({
                cues, variables: storyVariables(), pcm: options.pcm ?? null,
                responseLang: options.responseLang, owner, onCue, onProgress,
            })
            : playSpeechCues(cues, storyVariables(), onCue, false, onProgress, options.responseLang, owner);
        const result = await playback.catch(() => 'failed' as const);
        if (disposed || mine !== generation)
            return;
        ended = true;
        endWaitFor(mine); // 本拍终态（ended/failed/muted/cancelled）：演出退出，不再等音频事件
        const finished = result === 'ended' || (!options.reply && result === 'muted');
        if (finished && !paused && !playbackHolds.active && follow) {
            if (index + 1 < beats.length)
                void show(index + 1, true, true);
            else {
                setPaused(true);
                revealOnce(true);
                options.complete?.();
            }
        }
        else if (finished && follow && playbackHolds.active) {
            pendingAdvance = true;
        }
        else {
            if (result === 'failed')
                revealOnce(false); // 音频失败不迟到：立即放行选项；文本保留，可重播或手动继续
            else if (result === 'muted')
                revealOnce(true); // 回复拍静音：不自动推进（留在正文位可重播/点按跳过），但选项门放行
            setPaused(true);
            // A failed voice is not a completed reply. Keep its text and let
            // the child retry playback or explicitly choose where to go.
        }
    };
    shell.narration.navigate(direction => void show(index + direction, false), () => { ++generation; stopSpeech(); endVoiceWait('voice'); ended = true; setPaused(true); });
    shell.narration.pause(() => { if (paused) {
        if (ended)
            void show(index, true, automatic);
        else {
            setPaused(false);
            resumeReaderSpeech();
        }
    }
    else {
        setPaused(true);
        pauseReaderSpeech();
    } });
    const unsubscribe = playbackHolds.subscribe(held => { if (held)
        pauseReaderSpeech();
    else if (!paused) {
        if (pendingAdvance) {
            pendingAdvance = false;
            if (index + 1 < beats.length)
                void show(index + 1, true, true);
            else {
                setPaused(true);
                revealOnce(true);
                endWaitFor(generation);
                options.complete?.();
            }
        }
        else
            resumeReaderSpeech();
    } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) {
        setPaused(true);
        pauseReaderSpeech();
    } }, { signal: life.signal });
    const dispose = () => { if (disposed)
        return; disposed = true; ++generation; abortPrep(); releasePrepared(); endVoiceWait('voice'); life.abort(); unsubscribe(); stopSpeech(); actSession?.dispose(); actAudio?.cleanup(); actPage = -1; options.pcm?.close(); owner?.dispose(); delete shell.root.dataset.storyActs; };
    shell.root.addEventListener('game-shell:destroy', dispose, { once: true, signal: life.signal });
    shell.root.addEventListener('game-narrative-replay', () => void show(0, true, true), { signal: life.signal });
    void show(0, automatic, automatic);
    return { show, start(at: number) { automatic = true; void show(at, true, true); }, dispose, cancelActs, stop() { ++generation; pendingAdvance = false; ended = true; stopSpeech(); cancelActs(); endVoiceWait('voice'); setPaused(true); }, beats };
}
