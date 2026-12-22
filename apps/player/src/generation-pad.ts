// W2 固定垫句音频控制器（spec: docs/plans/2026-11-20-consolidated-remaining-plan.md §3-W2）
// 纯策略叶子模块：零 import，时钟/可见性/hold/旁白焦点/音量/媒体播放全部可注入，
// 便于确定性测试（test/generation-pad.test.mjs）。浏览器接线在 free-input.ts。
//
// 生命周期（与 W1 attempt 同缝，但 owner 独立；W1 文字停用不影响本模块）：
//   begin(lang)   —— 提交被接受时调用，只记 t0/语言，不出声。
//   t0+900ms      —— 同一 attempt 的等待门：通过全部启动检查才启动播放（每 attempt 至多一次）。
//   启动后 800ms  —— 预算：未进入 playing（未就绪/404/解码失败/播放拒绝）→ 停止本轮，不重试。
//   end()/dispose() —— 终态（主回复/ignore/exit/error/cancel/跨场景）先停垫音再走既有分支。
//
// 停止语义：自有 Audio source，绝不调用全局 stopSpeech、不 acquireAudio、不碰 scenePlayer；
// 高优先级故事/图鉴旁白、playback hold、页面隐藏出现时停止本轮垫音；恢复不补播。
// 后台不启动：等待门时页面已隐藏 → 本轮直接放弃（保守：不给刚回前台的孩子突然放音）。

export type PadLang = "zh" | "en";

export const PAD_GATE_MS = 900;        // 最早启动点 = W1 等待门（同一 attempt）
export const PAD_PLAY_BUDGET_MS = 800; // 从启动起到进入 playing 的预算
export const PAD_FADE_MS = 100;        // 正常终态淡出时长；立即 stop 可打断

/** 单次垫音播放句柄（浏览器默认实现包一个独立 Audio 元素） */
export interface PadPlayback {
    /** 停止并释放媒体；fadeMs>0 时先线性淡出再 pause。幂等；停后 whenPlaying 定格为 false */
    stop(fadeMs?: number): void;
    /** true=已进入 playing；false=失败/被停/未就绪。promise 永不 reject */
    whenPlaying(): Promise<boolean>;
    setVolume(v: number): void;
}

export interface GenerationPadDeps {
    now(): number;
    schedule(fn: () => void, ms: number): unknown;
    cancel(handle: unknown): void;
    hidden(): boolean;
    onVisibilityChange(cb: () => void): () => void;
    /** playback hold 是否生效（抽屉/弹层等暂停播放的语境） */
    holdsActive(): boolean;
    onHoldsChange(cb: () => void): () => void;
    /** 故事/图鉴旁白是否正占用音频焦点（narrationHasFocus） */
    narrationActive(): boolean;
    /** 焦点信号变化：回调可选携带本次事件的焦点布尔（真实广播 detail.active）；
     *  未携带时回调内部重查 narrationActive()。 */
    onNarrationChange(cb: (focusActive?: boolean) => void): () => void;
    /** 语音总开关 + 故事语言禁音（speechPref.on && !storyAudioDisabled） */
    narrationEnabled(): boolean;
    /** narrationEnabled 可能变化（静音开关切换）：变化时回调，重查门槛 */
    onNarrationEnabledChange(cb: () => void): () => void;
    volume(): number;
    onVolumeChange(cb: () => void): () => void;
    /** 预生成固定垫句资产 URL（中英各一条；不存在 → 404 → 只保留文字） */
    assetUrl(lang: PadLang): string;
    /** W2 独立停用开关（localStorage taka_wait_audio=0）；停用清自己的全部状态 */
    enabled(): boolean;
    play(url: string, volume: number): PadPlayback;
    /** 本地可观测性事件（同 taka-narration-line 惯例；不发任何服务端埋点） */
    emit?(phase: PadPhase, lang: PadLang): void;
}

export type PadPhase =
    | "gate-skipped-hidden"    // 等待门时页面隐藏：本轮放弃
    | "gate-skipped-muted"     // 语音关/故事语言禁音
    | "gate-skipped-hold"      // playback hold 生效
    | "gate-skipped-focus"     // 故事/图鉴旁白占用
    | "gate-skipped-disabled"  // W2 停用（begin 即不出声，此事件不发出）
    | "started"                // 已启动播放（本轮唯一一次）
    | "stopped-terminal"       // 主回复/取消等终态先停垫音
    | "stopped-hidden"         // 播放中转入后台
    | "stopped-hold"           // 播放中出现 playback hold
    | "stopped-focus"          // 播放中旁白占用
    | "stopped-muted"          // 播放中静音开关切换（尊重静音）
    | "budget-exhausted"       // 800ms 未进入 playing（未就绪/404/拒绝）
    | "play-failed";           // whenPlaying 返回 false（媒体错误）

interface Owner {
    lang: PadLang;
    t0: number;
    gateTimer: unknown | null;
    budgetTimer: unknown | null;
    playback: PadPlayback | null;
    started: boolean;
    enteredPlaying: boolean;
    /** 本轮已终结（任何 skip/stop）：后续 gate/终态/回调一律 no-op */
    done: boolean;
}

export interface GenerationPad {
    /** 提交被接受：先结束旧 attempt，再记新 t0（幂等；停用时不发声） */
    begin(inputLang: PadLang): void;
    /** 终态：先停垫音再进入既有分支；mode="fade" 时 100ms 线性淡出（主回复成功）。幂等 */
    end(mode?: "fade" | "immediate"): void;
    /** 组件级清理：end + 移除全部监听；此后 begin 不再生效 */
    dispose(): void;
    isPlaying(): boolean;
}

export function createGenerationPad(overrides: Partial<GenerationPadDeps> = {}): GenerationPad {
    const d: GenerationPadDeps = { ...overrides } as GenerationPadDeps; // 全部依赖必须注入（无浏览器默认）
    let owner: Owner | null = null;
    let disposed = false;
    let watching = false;
    const unsubs: Array<() => void> = [];

    const emit = (phase: PadPhase, lang: PadLang): void => { try { d.emit?.(phase, lang); } catch { /* 观测不影响主流程 */ } };

    interface Retiring {
        pb: PadPlayback;
        cleanup: unknown;
    }
    const retiring: Retiring[] = [];

    const retire = (pb: PadPlayback, fadeMs: number): void => {
        const cleanup = d.schedule(() => {
            const idx = retiring.findIndex(r => r.pb === pb);
            if (idx >= 0) retiring.splice(idx, 1);
        }, Math.max(fadeMs, 0) + 50);
        retiring.push({ pb, cleanup });
        pb.stop(fadeMs);
    };

    const stopRetiring = (fadeMs = 0): void => {
        while (retiring.length) {
            const r = retiring.shift()!;
            d.cancel(r.cleanup);
            r.pb.stop(fadeMs);
        }
    };

    const stopPlayback = (o: Owner, phase: PadPhase, fadeMs = 0): void => {
        const pb = o.playback;
        if (pb) {
            o.playback = null;
            if (fadeMs > 0) retire(pb, fadeMs);
            else pb.stop(0);
        }
        if (!o.done) { o.done = true; emit(phase, o.lang); }
    };

    const clearTimers = (o: Owner): void => {
        if (o.gateTimer != null) { d.cancel(o.gateTimer); o.gateTimer = null; }
        if (o.budgetTimer != null) { d.cancel(o.budgetTimer); o.budgetTimer = null; }
    };

    /** 等待门（t0+900ms）：全部检查通过才启动；任何不满足 → 本轮放弃（不重试、不顺延） */
    const gate = (o: Owner): void => {
        o.gateTimer = null;
        if (owner !== o || o.done) return;
        if (!d.enabled()) { o.done = true; return; }
        if (d.hidden()) { o.done = true; emit("gate-skipped-hidden", o.lang); return; }
        if (!d.narrationEnabled()) { o.done = true; emit("gate-skipped-muted", o.lang); return; }
        if (d.holdsActive()) { o.done = true; emit("gate-skipped-hold", o.lang); return; }
        if (d.narrationActive()) { o.done = true; emit("gate-skipped-focus", o.lang); return; }
        // 启动播放（本轮唯一一次）。play() 同步抛错也必须静默降级（不得逃逸为未处理异常）
        o.started = true;
        let pb: PadPlayback;
        try {
            pb = d.play(d.assetUrl(o.lang), d.volume());
        } catch {
            o.done = true; // 视为媒体失败：只保留文字/思考演出，本轮不重试
            emit("play-failed", o.lang);
            return;
        }
        o.playback = pb;
        emit("started", o.lang);
        o.budgetTimer = d.schedule(() => {
            o.budgetTimer = null;
            if (owner !== o || o.done) return;
            if (!o.enteredPlaying) stopPlayback(o, "budget-exhausted");
        }, PAD_PLAY_BUDGET_MS);
        void pb.whenPlaying().then(playing => {
            if (owner !== o || o.done) return; // 旧回调：不复活、不影响新 owner
            if (!playing) { stopPlayback(o, o.enteredPlaying ? "stopped-terminal" : "play-failed"); return; }
            o.enteredPlaying = true;
            if (o.budgetTimer != null) { d.cancel(o.budgetTimer); o.budgetTimer = null; }
        });
    };

    const onVisibility = (): void => {
        const o = owner;
        if (d.hidden()) {
            if (o?.gateTimer != null) { // 尚未到门就转入后台：本轮放弃（后台不启动，恢复不补播）
                clearTimers(o);
                o.done = true;
                emit("gate-skipped-hidden", o.lang);
            } else if (o?.playback) {
                stopPlayback(o, "stopped-hidden"); // 播放中转后台：停止，本轮恢复不补播
            }
            stopRetiring(0); // 淡出中的旧音频也立即切断
        }
    };
    const onHolds = (): void => {
        const o = owner;
        if (d.holdsActive()) {
            if (o?.gateTimer != null) { clearTimers(o); o.done = true; emit("gate-skipped-hold", o.lang); }
            else if (o?.playback) stopPlayback(o, "stopped-hold");
            stopRetiring(0);
        }
    };
    /** 静音与旁白焦点共用一个重查回调：任一信号变化时同时检查两个条件
     *  （静音优先命名）；播放中静音只停本轮垫音，不触碰其他音频。
     *  focusActive：事件显式携带的焦点布尔（真实广播 detail.active）——
     *  未携带时回查 narrationActive()，两条信息源语义一致。 */
    const onWatch = (focusActive?: boolean): void => {
        const o = owner;
        const muted = !d.narrationEnabled();
        const focused = typeof focusActive === "boolean" ? focusActive : d.narrationActive();
        if (!muted && !focused) return;
        if (o?.gateTimer != null) { // 门后启动前：本轮放弃
            clearTimers(o);
            o.done = true;
            emit(muted ? "gate-skipped-muted" : "gate-skipped-focus", o.lang);
        } else if (o?.playback) {
            stopPlayback(o, muted ? "stopped-muted" : "stopped-focus");
        }
        // 正常文本交接后的主旁白 focus 不得把 100ms 淡出再次硬切；
        // 静音仍需立即切断 retiring，其他 focus 只停止仍在等待的当前 owner。
        if (muted) stopRetiring(0);
    };
    const onVolume = (): void => {
        const o = owner;
        if (o?.playback) o.playback.setVolume(d.volume()); // 尊重音量（实时跟随）
    };

    const ensureWatching = (): void => {
        if (watching || disposed) return;
        watching = true;
        unsubs.push(d.onVisibilityChange(onVisibility));
        unsubs.push(d.onHoldsChange(onHolds));
        unsubs.push(d.onNarrationChange(onWatch));
        unsubs.push(d.onNarrationEnabledChange(onWatch));
        unsubs.push(d.onVolumeChange(onVolume));
    };

    const begin = (inputLang: PadLang): void => {
        if (disposed) return;
        end("immediate", true); // 新 attempt 结束当前 owner，但让上一代正常淡出独立收尾
        if (!d.enabled()) return; // W2 独立停用：无 owner、无事件；W1 与主请求照常
        owner = {
            lang: inputLang, t0: d.now(),
            gateTimer: null, budgetTimer: null,
            playback: null, started: false, enteredPlaying: false, done: false,
        };
        ensureWatching();
        // 关键（终审返工 2026-11-20）：闭包捕获本轮 owner 对象 o，不是可变全局 owner——
        // 否则旧 gate 回调迟到触发时会以新 owner 通过 owner!==o 守卫，提前启动新 attempt。
        const o: Owner = owner;
        o.gateTimer = d.schedule(() => gate(o), PAD_GATE_MS);
    };

    const end = (mode: "fade" | "immediate" = "immediate", preserveRetiring = false): void => {
        if (mode === "immediate" && !preserveRetiring) stopRetiring(0);
        const o = owner;
        if (!o) return;
        owner = null; // 先失效：迟到的 whenPlaying/gate/budget 回调均不得写入
        clearTimers(o);
        if (!o.started) {
            if (!o.done) { o.done = true; emit("stopped-terminal", o.lang); }
            return;
        }
        stopPlayback(o, "stopped-terminal", mode === "fade" ? PAD_FADE_MS : 0);
    };

    const dispose = (): void => {
        const o = owner;
        if (o) {
            owner = null;
            clearTimers(o);
            if (o.playback) stopPlayback(o, "stopped-terminal", 0);
            else if (!o.done) { o.done = true; emit("stopped-terminal", o.lang); }
        }
        stopRetiring(0);
        disposed = true;
        while (unsubs.length) unsubs.pop()!();
    };

    return {
        begin, end, dispose,
        isPlaying: () => owner !== null && owner.enteredPlaying && owner.playback !== null,
    };
}

/* ===== 浏览器默认接线（函数体内才触碰 DOM/Audio；Node 测试不调用） ===== */

/** 独立垫音播放句柄：自有 Audio 元素，不占用 scenePlayer、不经过 stopSpeech。 */
export function createBrowserPadPlayback(url: string, volume: number): PadPlayback {
    const el: HTMLAudioElement = new Audio(url);
    let released = false;
    let fading = false;
    let fadeRaf: number | null = null;
    let settled: boolean | null = null;
    let finish: (v: boolean) => void = () => {}; // 执行器内赋值；stop() 也要能定格结果
    const whenPlaying = new Promise<boolean>(resolve => {
        finish = (v: boolean) => { if (settled === null) { settled = v; resolve(v); } };
        el.addEventListener('playing', () => finish(true), { once: true });
        el.addEventListener('error', () => finish(false), { once: true }); // 404/解码失败
        el.volume = volume;
        el.src = url;
        el.load(); // 移动内核换 src 不 load 会静默丢段（speech.ts 同款惯例）
        el.play().catch(() => finish(false)); // 播放拒绝（自动播放策略等）
    });
    const release = (): void => {
        try { el.pause(); } catch { /* already stopped */ }
        el.removeAttribute('src');
        try { el.load(); } catch { /* release */ }
    };
    return {
        whenPlaying: () => whenPlaying,
        setVolume: v => { if (!released && !fading) el.volume = v; },
        stop: (fadeMs = 0) => {
            finish(false); // 停止即定格 false；之后不再有 playing 状态
            if (released) return;
            if (fadeRaf != null) {
                cancelAnimationFrame(fadeRaf);
                fadeRaf = null;
            }
            if (fadeMs > 0 && typeof requestAnimationFrame === "function") {
                fading = true;
                const startVol = el.volume;
                const start = performance.now();
                const tick = () => {
                    const elapsed = performance.now() - start;
                    if (elapsed >= fadeMs) {
                        fading = false;
                        fadeRaf = null;
                        released = true;
                        el.volume = 0;
                        release();
                        return;
                    }
                    el.volume = startVol * (1 - elapsed / fadeMs);
                    fadeRaf = requestAnimationFrame(tick);
                };
                fadeRaf = requestAnimationFrame(tick);
                return;
            }
            fading = false;
            released = true;
            release();
        },
    };
}

/** 文档级接线：可见性/旁白焦点/静音开关/音量事件 + 本地可观测事件（同 taka-narration-line 惯例）。
 *  焦点事件名必须与 audioPriority.ts 的 notifyFocus 广播一致（taka-narration-focus）；
 *  静音开关事件由 speech.ts 的朗读开关派发（taka-speech-enabled-change）——
 *  taka-narration-change 是 scenePlayer 播放状态广播，不是开关事件，不得挪用。 */
export function createBrowserPadDocumentDeps(): Pick<GenerationPadDeps, 'play' | 'emit' | 'onVisibilityChange' | 'onNarrationChange' | 'onNarrationEnabledChange' | 'onVolumeChange'> {
    return {
        play: createBrowserPadPlayback,
        emit: (phase, lang) => {
            document.dispatchEvent(new CustomEvent('taka-wait-pad', { detail: { phase, lang } }));
        },
        onVisibilityChange: cb => {
            document.addEventListener('visibilitychange', cb);
            return () => document.removeEventListener('visibilitychange', cb);
        },
        onNarrationChange: cb => {
            const onEvent = (e: Event): void => cb((e as CustomEvent).detail?.active);
            document.addEventListener('taka-narration-focus', onEvent);
            return () => document.removeEventListener('taka-narration-focus', onEvent);
        },
        onNarrationEnabledChange: cb => {
            document.addEventListener('taka-speech-enabled-change', cb);
            return () => document.removeEventListener('taka-speech-enabled-change', cb);
        },
        onVolumeChange: cb => {
            document.addEventListener('taka-volume-change', cb);
            return () => document.removeEventListener('taka-volume-change', cb);
        },
    };
}
