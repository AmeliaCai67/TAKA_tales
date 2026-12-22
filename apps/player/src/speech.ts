import {storyAudioDisabled} from './audio-policy';
import { playbackHolds } from './overlays';
import { fetchAudioBytes, fetchTtsBlob, revokeBlobUrl, evictStaticBlob, clearAudioCache, sleep,
         type ReplyOwnerHandle, type ReplyOwnerLease } from './audio-cache';
// 语音系统（生产版，M2 起）：**不依赖浏览器 speechSynthesis**
//   固定场景 → 故事包预渲染 mp3（edge-tts 定稿声线，manifest 驱动播放链）
//   动态文本（选项 C 现场生成 / manifest 缺失补读）→ 服务端 /api/tts 实时渲染
// 两者共用同一条 Audio 播放链；朗读与音效独立开关；主音量共享；家长语速滑块 = playbackRate。
import { pack, speakersFor } from "./pack";
import { ICON_SOUND_ON, ICON_SOUND_OFF } from "./icons";
import { speechPref, saveSpeechPref } from "./settings";
import { TTS_ENDPOINT } from "./config";
import { acquireAudio } from "./audioPriority";
import { isVoiceRecording, onVoiceRecordingChange } from "./voice-recording";
import { reportEvent } from "./events";
import { session } from "./session";
import { ensureAnonId } from "./anon";
import { t, lang } from "./i18n";
import { splitSentences } from "./tts-sentence";
import { applyTtsAliases } from "./tts-aliases";
import { cleanSpeechText, resolveSpeechCues, type SpeechCue, type ResolvedSpeechCue } from "./speech-cues";
import { pcmStreamEnabled, pcmTransportUrl, type PcmPreconnect } from "./tts-transport";
import { playPcmChunk, pcmAudioSupported, unlockPcmAudio, type PcmChunkController, type PcmChunkOutcome } from "./pcm-chunk-player";
import { clearChoiceHighlight, collectChoiceRects, highlightChoice, planChoiceSpeech } from "./choice-speech-highlight";
import { currentAgeBand } from "./age-band";
import { currentTakaVoiceId } from "./taka-look";
import { resolveTakaVoice, type TakaVoiceId } from "./taka-voices";
import type { InputLanguage } from "./input-language";

/* ===== A4 回应语言（spec §2.2）：动态回应的 TTS 必须用该次回应的语言，不隐式取全局界面 lang。
 *  responseLang 缺省（undefined）= 固定故事文本/固定选项 → 界面/故事包语言，行为与 A4 之前一致。
 *  回应语言只作用于单次播放/预热请求，不落任何全局状态——下一场定稿正文自动恢复包语言。 */

/* ===== 台词归属（tts-segments.ts 纯模块，与 packages/tts-pipeline/tts_pipeline/segments.py 严格镜像） =====
   2026-10-12：解析整体迁入 tts-segments.ts（可独立测试），并补齐英文状态机——
   此前客户端只有中文式正则，LLM 生成的英文台词（TAKA says, “…”/弯引号/后置归属）全部塌给 narrator。 */
import { parseTextSegs as parseSegs, type Seg } from "./tts-segments";
import {parseSpeakerLines} from './speaker-lines';
export type { Seg };

/** 如我所书（2026-08-19）：把一段故事文本解析成逐句（说话人+文本），供对话流收集/上报。
 *  与朗读链路同一解析器，保证书的内容与听到的一致。
 *  script：AI 承接文本按回应语言解析归属（en 走英文状态机）；缺省 = 界面语言。
 *  角色表同样按回应语言取（speakersFor）——跨语言回复（英文包 + 中文正文）必须用
 *  中文台名表，否则整段匹配不上、全部塌给 narrator；无显式语言时仍是当前包。 */
export function parseTextSegs(text: string, overrides?: Record<string, string>, script?: InputLanguage): Seg[] {
    const speakers = speakersFor(script);
    return pack().textFormat === 'speaker-lines'
        ? parseSpeakerLines(text, speakers, overrides)
        : parseSegs(text, speakers, overrides, script ?? lang);
}

// 朗读前清洗：去掉（）内舞台说明（英文含半角括号）；去掉引号字符
function cleanForSpeech(s: string, script?: InputLanguage): string {
    return cleanSpeechText(s, script ?? lang);
}

/** 读音别名（story.json ttsAliases）：显示文本不动，只改喂给 TTS 的文案（757 → 七五七）
 *  注入在 ttsUrl：所有动态朗读路径（正文/选项/选项 C 生成文本）统一经过这里。 */
function aliasForSpeech(t: string): string {
    const aliases = pack().ttsAliases;
    if (!aliases) return t;
    return applyTtsAliases(t, aliases);
}

/** URL 组装：**spoken 必须是已过 aliasForSpeech 的最终文案**——它同时进播放 URL 与 warm 清单
 *  （P0 缓存 key 一致性的唯一接缝：两处同源，服务端 sha1 key 才能逐字节一致） */
function ttsUrlRaw(spoken: string, who: string, responseLang?: InputLanguage,
                   voiceId?: TakaVoiceId): string {
    // i18n（2026-08-28）：en 模式走英文声线表（/api/tts?lang=en → voices_en）
    // A4：回应语言优先于界面语言（缺省仍按界面 lang）
    const langParam = (responseLang ?? lang) === "en" ? "&lang=en" : "";
    // 声线只作用于塔卡动态台词；其他角色即使拿到 voiceId 也不带参数。
    const voiceParam = who === "taka"
        ? "&voice_id=" + encodeURIComponent(resolveTakaVoice(voiceId).id)
        : "";
    // pv=声线表版本：URL 一次性绕开浏览器里按旧 URL 缓存的旧供应商音频（服务端不认识此参数、
    // 不进缓存 key，warm 一致性不受影响）。15=塔卡可选声线（2026-12-06）。
    return TTS_ENDPOINT + "?text=" + encodeURIComponent(spoken) + "&who=" + encodeURIComponent(who) + langParam +
        "&story=" + encodeURIComponent(pack().id) + "&pv=15" + voiceParam;
}

function ttsUrl(text: string, who: string): string {
    const voiceId = who === "taka" ? currentTakaVoiceId(pack().id) : undefined;
    return ttsUrlRaw(aliasForSpeech(text), who, undefined, voiceId);
}

const WARM_BATCH = 24; // 与服务端 WARM_MAX_ITEMS 对齐（tts.py）——review 2026-10-08 #4：整批超限=422 全拒

/** P0 批量预热（plan: docs/superpowers/plans/2026-10-08-tts-robustness-antidrop.md）：
 *  文本定稿时刻把最终句清单 POST 给服务端开渲——渲染起跑线提前到孩子读字的几秒里，
 *  播放时的逐句请求退化成「取文件」。fire-and-forget：任何失败（无身份/断网/401/422）只是
 *  优雅降级回「播放时逐句冷请求」的现状，不影响播放。鉴权复用双通道（Bearer / X-Anon-ID）。
 *  review 2026-10-08 #4 修复：长回复按 ≤24 分批（8/12 真实回复超单批上限，整批 POST 必 422）；
 *  检查 res.ok 并逐批上报 tts_warm_batch（接受/拒绝/失败可观测，不再静默失效）。 */
async function warmTts(items: { text: string; who: string }[], responseLang?: InputLanguage,
                      voiceId?: TakaVoiceId): Promise<void> {
    if (!items.length || !speechPref.on || storyAudioDisabled()) return;
    const story = pack().id;
    const voice_id = resolveTakaVoice(voiceId).id;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (session.token) {
        headers["Authorization"] = "Bearer " + session.token;
    } else {
        const id = await ensureAnonId();
        if (!id) return; // 游客未注册成功：预热放弃，播放链自会冷请求
        headers["X-Anon-ID"] = id;
    }
    for (let i = 0; i < items.length; i += WARM_BATCH) {
        const batch = items.slice(i, i + WARM_BATCH);
        let ok = false, status = 0;
        try {
            const res = await fetch(TTS_ENDPOINT + "/warm", {
                method: "POST",
                headers,
                body: JSON.stringify({ items: batch, lang: responseLang ?? lang, story, voice_id }),
            });
            ok = res.ok;
            status = res.status;
        } catch { /* 断网/超时：优雅降级冷请求 */ }
        reportEvent({ type: "tts_warm_batch", payload: { ok, status, n: batch.length } });
    }
}

/* ===== 统一播放链：mp3 包与动态 TTS 共用 ===== */
const scenePlayer = new Audio();
for (const event of ['playing', 'pause', 'ended', 'error']) {
    scenePlayer.addEventListener(event, () => document.dispatchEvent(new Event('taka-narration-change')));
}

/** 临时倍速（长按播放区）：按住期间覆盖家长设定的语速，松手立刻回到 speechPref.rate。
 *  必须跨句存活——换句走 stopSpeech 并不该把它清掉，否则长按读到下一句就悄悄掉速。 */
let temporaryRate: number | null = null;
const effectiveRate = (): number => temporaryRate ?? (speechPref.rate || 1);

/** 长按临时倍速的唯一入口（null = 恢复家长设定语速）。原地改 playbackRate 不重起句子，
 *  不 seek、不 pause，逐字高亮照旧按 currentTime 推进。 */
export function setTemporaryRate(rate: number | null): void {
    temporaryRate = rate;
    scenePlayer.playbackRate = effectiveRate();
    pcmActive?.setPlaybackRate(effectiveRate());
}

/** 任何入口改语速（设置面板滑块 / 阅读页快捷倍速）都广播此事件：正在播的句子立即变速，
 *  不重启当前句，也不打断逐字高亮。 */
document.addEventListener('taka-rate-change', () => {
    scenePlayer.playbackRate = effectiveRate();
    pcmActive?.setPlaybackRate(effectiveRate());
});

/** 家长在设置里关掉「朗读选项」：若正在读选项则立即停播；若还在读正文，仅裁掉队尾已排队的
 *  选项片段而不打断正文；同时立刻清除选项高亮。 */
document.addEventListener('taka-read-choices-change', () => {
    if (speechPref.readChoices) return;
    clearChoiceHighlight();
    if (!chain || chain.choiceStart === undefined) return;
    if (chain.choiceStart === 0 || chain.activeIdx >= chain.choiceStart) {
        stopSpeech();
    } else {
        const cut = chain.choiceStart;
        for (let i = cut; i < chain.blobs.length; i++) revokeBlobUrl(chain.blobs[i]);
        chain.urls.length = cut;
        chain.blobs.length = cut;
        chain.cueHooks = chain.cueHooks.filter(h => h.from < cut);
        chain.choiceStart = undefined;
        choicesQueued = false;
    }
});

/** Prime this same media element in the wake gesture before the reveal animation. */
export function unlockStoryAudio(): void {
    if ((!speechPref.on || storyAudioDisabled())) return;
    // PCM 首 chunk 用独立的 AudioContext：同一手势里建上下文并 resume，否则自动播放策略会
    // 静默挂起 PCM 起播（媒体元素的解锁对它无效）。
    if (pcmStreamEnabled()) unlockPcmAudio();
    const wav = new ArrayBuffer(44 + 1600), view = new DataView(wav);
    const write = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    write(0,'RIFF'); view.setUint32(4, wav.byteLength - 8, true); write(8,'WAVE'); write(12,'fmt ');
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,16000,true); view.setUint32(28,32000,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
    write(36,'data'); view.setUint32(40,1600,true);
    const url = URL.createObjectURL(new Blob([wav], {type:'audio/wav'}));
    scenePlayer.src = url;
    void scenePlayer.play().then(() => { if (scenePlayer.src === url) scenePlayer.pause(); }).catch(() => {}).finally(() => URL.revokeObjectURL(url));
}
let voiceGain = 1;
let speechGen = 0;            // 播放代际：stopSpeech/新播放使旧协程失效（自增即失效）
let choicesQueued = false;    // 选项朗读已在链里（manifest choices.mp3）→ speakChoices 不再重复

/* ===== PCM 首 chunk（spec: PCM 主线 2026-11-28）=====
 * 只有 AI reply 的第一条叙事 chunk 走 AudioContext 流式（首帧即播）；其余 chunk 与静态音频
 * 仍在下面的媒体元素链上。两条路共享同一套语义：音频焦点、暂停/恢复、倍速、音量、取消代际。
 * pcmActive 非空 = 当前发声的是 PCM；stopSpeech/pauseReaderSpeech/resumeReaderSpeech 双路都管。 */
let pcmActive: PcmChunkController | null = null;
let pcmVoiceGain = 1;
const pcmVolume = (): number => pcmVoiceGain * speechPref.volume;
/** 首 chunk 是否走 PCM：入口据此跳过「全 ready」屏障（失败时 PCM 内部已回退，不再补屏障）。 */
export function pcmFirstChunkEnabled(): boolean {
    return isSpeechEnabled() && pcmStreamEnabled() && pcmAudioSupported();
}

/** 单次播放的独立上下文（review 2026-10-08 #1 修复）：请求、队列、水位、计数器全部绑定
 *  链对象——旧链的一切异步回调（预取 resolve/播放事件/定时器）先核对 state === chain，
 *  过期结果只回收（revoke）不回写。此前这些状态是模块级共享变量，切场/停播/自由输入换链后，
 *  旧请求返回会覆盖新链同索引的 blob（真实 Chrome 复现：新塔卡台词被旧旁白替换）。 */
interface ChainState {
    gen: number;
    urls: string[];
    blobs: (Blob | string | null | undefined)[]; // 句 → owner 链存 Blob / 旧链存 blob URL（undefined=在途 / null=失败）
    launched: number;                     // 预取已发出数
    settled: number;                      // 预取已结算数
    playbackStarted: boolean;             // 首句开播前只预取首句（t0 单发最快出声）
    idx: number;                          // 播放进度（下一句待取索引）
    activeIdx: number;                    // 当前正在等待/播放的句索引（-1 = 尚未开始）
    choiceStart?: number;                 // 自动朗读选项在本链内的起始索引（关掉开关时据此停播或裁剪）
    finished: boolean;                    // 自然播完（appendChain 据此决定续接还是新开）
    t0: number | null;                    // 首声埋点基准（本链第一个请求发出时刻）
    abort: AbortController;               // stopSpeech 时取消本链在途请求
    release: (() => void) | null;         // 故事层音频焦点（供高优先级暂停/恢复）
    owner: ReplyOwnerHandle | null;       // lookahead reply owner（spec §4.2）：动态句 GET 走共享层
    onCue?: CueHooks["onCue"];
    onDone?: CueHooks["onDone"];
    onProgress?: CueHooks["onProgress"];
    hadFailure?: boolean;
    ready: Set<() => void>;               // 等待某句缓冲的接力协程集合（blob 结算即唤醒，替代死等轮询）
    // 追加片的局部 cue 监听（选项朗读）：from/count 是本链内的区间，派发时换算成
    // 追加片的相对下标；正文链自身的 onCue 不受影响。
    cueHooks: { from: number; count: number; onCue: NonNullable<CueHooks["onCue"]> }[];
}
export interface CueMediaTime { currentTime: number; duration: number; }
export type CuePhase = "waiting" | "playing" | "ended" | "failed";
export type CueSequenceResult = "ended" | "failed" | "cancelled" | "muted";
interface CueHooks {
    onCue?: (index: number, phase: CuePhase) => void;
    onDone?: (result: CueSequenceResult) => void;
    onProgress?: (index: number, time: CueMediaTime) => void;
}
let chain: ChainState | null = null;

/** P1-B 播放通道统一（plan 2026-10-08）：固定场景 mp3 不再走裸 Audio 换 src 的旧链
 *  （每段 1 次 error 重试就跳段=吞音主源），统一进 fetch→blob→playBlobStrict 严格接力——
 *  白拿动态链的全部韧性（同 blob 重播/重取/看门狗/ended-only advance）。
 *  静态文件无渲染延迟，blob 化只赚不亏；manifest 的 mp3 文件完整，校验放宽为 size>0（见 fetchAudioBytes）。 */
function startChain(urls: string[], duck?: boolean, hooks?:CueHooks, owner?: ReplyOwnerHandle | null): void {
    startStreamChain(urls, duck, hooks, owner);
}

/** 3-4 点按式话筒开麦前提示：塔卡声线朗读一句短提示，结束后回调。
 *  全局静音或故事禁音时返回 false，由调用方直接开麦。 */
export function playVoiceTapCue(text: string, onDone: (result: CueSequenceResult) => void): boolean {
    if ((!speechPref.on || storyAudioDisabled())) {
        onDone("muted");
        return false;
    }
    startStreamChain([ttsUrl(text, "taka")], false, {
        onDone: (result) => {
            document.dispatchEvent(new CustomEvent('taka-scene-audio-ended', { detail: { scene: '__voice_tap_cue__', result } }));
            onDone(result);
        },
    });
    return true;
}

function appendChain(urls: string[], hooks?: { onCue?: CueHooks["onCue"] }, isChoices = false): void {
    if (isVoiceRecording()) return; // 录音中不排新播放（选项/引导音等）
    const c = chain;
    if (c && !c.finished) {
        const from = c.urls.length;
        c.urls.push(...urls);
        c.blobs.push(...urls.map(() => undefined));
        if (isChoices && c.choiceStart === undefined) c.choiceStart = from;
        if (hooks?.onCue) c.cueHooks.push({ from, count: urls.length, onCue: hooks.onCue });
        launchPrefetch(c); // 已开播则立即放行新句预取；未开播仍受「首句单发」限制
    } else {
        startChain(urls, false, hooks);
        if (isChoices && chain) chain.choiceStart = 0;
    }
}

/** 链内 cue 派发：正文链自己的 onCue + 各追加片的局部区间监听。
 *  追加片只收到自己的相对下标；区间外（正文句、后续队列）不触发。 */
function emitCue(state: ChainState, index: number, phase: CuePhase): void {
    state.onCue?.(index, phase);
    for (const hook of state.cueHooks) {
        if (index >= hook.from && index < hook.from + hook.count) hook.onCue(index - hook.from, phase);
    }
}

/* ===== 阅读器暂停/恢复（竖屏逐句阅读）：冻结的是媒体层，不是整条链 =====
 * 暂停保留播放位置，恢复从原句原地续播（不是重播整页）；句间缓冲与预取不受暂停影响。
 * resume 只在确有挂起 attempt 时 play——音频已自然结束（句间/链尾）时是空操作。
 * playing 兜底：暂停期间任何来源的 play（音频焦点归还、解锁手势等）都被立即压回暂停。 */
let readerPaused = false;
export function pauseReaderSpeech(): void { readerPaused = true; pcmActive?.pause(); scenePlayer.pause(); }
export function resumeReaderSpeech(): void {
    readerPaused = playbackHolds.active || document.hidden;
    if (readerPaused) return;
    if (pcmActive) { pcmActive.resume(); return; } // PCM 冻结的是 AudioContext，不是媒体元素
    if (chain && currentCancel) void scenePlayer.play().catch(() => stopSpeech());
}
scenePlayer.addEventListener("playing", () => { if (readerPaused || isVoiceRecording()) scenePlayer.pause(); });

/** 朗读开关与故事音频策略的综合状态 */
export function isSpeechEnabled(): boolean { return speechPref.on && !storyAudioDisabled(); }

export function stopSpeech(): void {
    readerPaused = false;
    speechGen++; // 使旧协程失效
    clearChoiceHighlight(); // 切场/停播/新链接管：选项高亮不得跨代残留
    const pcm = pcmActive;
    pcmActive = null;
    pcm?.cancel(); // PCM：停排期中的句段 + abort 在途流；settle 后由 playNarrativeChunk 收尾
    const c = chain;
    chain = null; // 同步摘链：旧链一切回调从此「过期」（只回收不回写）
    if (c) {
        c.abort.abort(); // 取消在途预取/重渲请求（不再白占带宽，也不再有回写窗口）
        for (const b of c.blobs) revokeBlobUrl(b);
        if (c.release) { c.release(); c.release = null; }
    }
    currentCancel?.(); // 同步收尾挂起的播放 attempt——不依赖异步 pause 事件（review #3：pause 派发前旧 attempt 悬挂）
    scenePlayer.pause();
    scenePlayer.onended = null;
    scenePlayer.onerror = null;
    scenePlayer.onpause = null;
    scenePlayer.onplaying = null;
    scenePlayer.ontimeupdate = scenePlayer.onseeked = scenePlayer.ondurationchange = null;
    choicesQueued = false;
    c?.onDone?.("cancelled");
}

/** 首次交互补读用：播放链是否空闲 */
export function sceneAudioIdle(): boolean {
    return scenePlayer.paused && !pcmActive?.playing;
}

/* ===== 动态文本朗读（服务端 TTS） ===== */

/* ----- 句级接力播放（2026-10-03 v2，plan: docs/superpowers/plans/2026-10-03-tts-serial-relay-playback.md） -----
   v1（纯预取+80ms 轮询）的两大问题：①advance 下一句除了正常 ended 还有「error 重试耗尽也放行」，
   内核虚假 error/解码失败时句子被截断就进下一句（用户真机确认）；②等待语义与播放结束无关。
   v2 接力模型（用户拍板）：t0 只发首句（最快出声）→ 首句开播后其余句最大并发预取 → 每句 ended 后
   才进入下一句的等待窗口（1s×5 → 2s×5 ≈15s → 重渲一次 → 跳句；渲染时长由 fetch 30s 超时兜底）；
   **advance 只认 ended**：error 升级链 = 同 blob 重播（ArkWeb 虚假 error 零成本）→ 重渲整句 → 跳句。 */
const TTS_FETCH_CAP = 2;      // 对齐服务端 _sem=2（阿里云限流实测并发>2 即 task-failed，超开只会白排队）
/** 播放链专用池：预取本链 urls 里的句子。首句开播前只放行首句（t0 单发最快出声）；
 *  开播后其余句最大并发补齐（appendChain 追加的由接力循环补调）。
 *  review 2026-10-08 #1 修复：一切回调先核对链归属——过期链的结果只回收（revoke）不回写，
 *  不再污染新链同索引的 blob；水位计数也各自独立，不再跨链串数。 */
function launchPrefetch(state: ChainState): void {
    const limit = state.playbackStarted ? state.urls.length : Math.min(1, state.urls.length);
    while (state.launched < limit && state.launched - state.settled < TTS_FETCH_CAP) {
        const i = state.launched++;
        // 优先级接线（终审预审 4）：当前句（idx）= demand；链内未来句 = 投机预取（≤1 槽）。
        // owner 链（spec §4.5，终审最终审查）：**预取只存 Blob，不创建 ObjectURL**——
        // 未来句走 owner.prefetch（Blob-only），当前 demand 句走 fetchAudioBytes（字节层）；
        // URL 由 playBlobStrict 在实际播放时创建并由播放链 revoke。
        // 优先级（终审预审 4）：当前句（idx）= demand；链内未来句 = 投机预取（≤1 槽）。旧链（无 owner）行为不变。
        const isCurrent = i === state.idx;
        const request: Promise<Blob | string | null> = state.owner
            ? (isCurrent
                ? fetchAudioBytes(state.urls[i], { signal: state.abort.signal, owner: state.owner, consumer: "demand" })
                : state.owner.prefetch(state.urls[i]))
            : fetchTtsBlob(state.urls[i], { signal: state.abort.signal, consumer: isCurrent ? "demand" : "prefetch" });
        request.then(res => {
            if (state !== chain) {
                if (typeof res === 'string') URL.revokeObjectURL(res); // 过期链：只回收不回写
                return;
            }
            state.blobs[i] = res; // owner 链 = Blob；旧链 = ObjectURL；失败 = null
            if (i === 0 && state.t0 !== null) { // 首声埋点：首句 blob 就绪耗时 ≈ 出声前等待（不含 LLM 段）
                reportEvent({ type: "tts_latency", payload: { first_ms: Date.now() - state.t0, sents: state.urls.length } });
                state.t0 = null;
            }
        }).catch(() => { if (state === chain) state.blobs[i] = null; })
          .finally(() => { state.settled++; state.ready.forEach(notify => notify()); if (state === chain) launchPrefetch(state); });
    }
}

/** 单句播放结果三态（review 2026-10-08 #3）：ended=自然播完；cancelled=链已停（切场/停播），
 *  不算故障不上报；failed=媒体故障（error / play 拒绝耗尽 / 看门狗超时），交升级链处置。
 *  ⚠ 2026-10-03 v2：error 不在本层重试或放行下一句——升级链在 playBlobStrict。
 *  ⚠ attempt 所有权（review #3）：共享 scenePlayer 上旧 attempt 的看门狗到期只能收尾自己，
 *  不得清掉新 attempt 的 handlers——以 playSeq 序号判定「我是否还是最新 attempt」。 */
type PlayResult = "ended" | "cancelled" | "failed";
let playSeq = 0; // 共享 Audio 的 attempt 序号：新 attempt 装新 handlers（属性赋值天然覆盖旧的）
let currentCancel: (() => void) | null = null; // 最新 attempt 的同步收尾通道（stopSpeech 用，不依赖异步 pause 事件）

function playBlob(url: string, state: ChainState): Promise<PlayResult> {
    return new Promise(resolve => {
        const mine = ++playSeq;
        let settled = false;
        const done = (r: PlayResult) => {
            if (settled) return;
            settled = true;
            clearInterval(playingWatchdog); clearInterval(hardCap);
            if (currentCancel === cancelSelf) currentCancel = null;
            if (playSeq === mine) { // 只有最新 attempt 能清共享 handlers——旧看门狗到期不再误杀新段
                scenePlayer.onended = null; scenePlayer.onerror = null;
                scenePlayer.onpause = null; scenePlayer.onplaying = null;
                scenePlayer.ontimeupdate = scenePlayer.onseeked = scenePlayer.ondurationchange = null;
            }
            resolve(r);
        };
        const cancelSelf = () => done("cancelled");
        const stale = () => state !== chain;
        if (stale()) { done("cancelled"); return; }
        currentCancel = cancelSelf; // 覆盖旧的（旧 attempt 仍有自己的看门狗兜底收尾）
        scenePlayer.src = url;
        scenePlayer.load(); // 移动内核换 src 不 load 会静默丢段（2026-09-01 Mate 60 实测）
        scenePlayer.playbackRate = effectiveRate(); // 家长语速滑块 / 长按临时倍速
        let playTries = 2;
        // 看门狗（真机僵死保险）：①8s 活跃时间内没有 playing 事件（play() 挂起/被静默拒绝）→ 失败上交；
        // ②单句硬上限 60s 活跃时间（正常句 1-6s）——任何事件缺席的媒体僵死都不能让链永久卡死。
        // 只计未暂停的活跃时间：阅读暂停期间看门狗与硬上限一起冻结，恢复后继续（不误杀被暂停的句）
        let started = false;
        let activeMs = 0;
        const playingWatchdog = setInterval(() => {
            if (!readerPaused && !started && activeMs >= 8000) done("failed");
        }, 1000);
        const hardCap = setInterval(() => {
            if (!readerPaused) activeMs += 1000;
            if (activeMs >= 60000) done("failed");
        }, 1000);
        const tryPlay = () => {
            if (stale()) { done("cancelled"); return; }
            scenePlayer.play().catch(() => {
                if (stale()) { done("cancelled"); return; }
                if (playTries-- > 0) setTimeout(tryPlay, 300);
                else done("failed"); // 起不来（如自动播放策略）：失败上交，链层决定升级
            });
        };
        // 媒体时间发布（近似逐字高亮用）：只对最新 attempt 且链存活时上报当前句的 currentTime/duration
        const publishTime = () => {
            if (!settled && !stale() && playSeq === mine && Number.isFinite(scenePlayer.duration) && scenePlayer.duration > 0) {
                state.onProgress?.(state.idx - 1, { currentTime: scenePlayer.currentTime, duration: scenePlayer.duration });
            }
        };
        scenePlayer.ontimeupdate = scenePlayer.onseeked = scenePlayer.ondurationchange = publishTime;
        scenePlayer.onplaying = () => {
            started = true;
            clearInterval(playingWatchdog);
            scenePlayer.onplaying = null;
            if (!stale()) emitCue(state, state.idx - 1, "playing");
            publishTime();
        };
        scenePlayer.onended = () => done("ended");
        scenePlayer.onerror = () => { done(stale() ? "cancelled" : "failed"); }; // 解码/加载失败：升级链接手
        // stopSpeech 已同步摘链（chain=null）并触发 currentCancel；这里的 pause 兜底处理
        // 其他来源的 pause（音频焦点插播不 resolve——链没死，resume 后继续播）
        scenePlayer.onpause = () => { if (stale()) done("cancelled"); };
        tryPlay();
    });
}

/** cue 一旦缓冲就绪立即唤醒等待中的接力协程。超时只是既有的网络重试预算——
 *  已缓存的句子不再吃满 1s 轮询间隔（逐句阅读的句间空拍由此归零）。
 *  链被摘除或 abort 时同样立即返回（返回后由调用方核对链归属）。 */
function waitForCueBuffer(state: ChainState, i: number, ms: number): Promise<void> {
    return new Promise(resolve => {
        const finish = () => { clearTimeout(timer); state.ready.delete(notify); state.abort.signal.removeEventListener('abort', finish); resolve(); };
        const notify = () => { if (state !== chain || state.blobs[i] !== undefined) finish(); };
        const timer = setTimeout(finish, ms);
        state.ready.add(notify);
        state.abort.signal.addEventListener('abort', finish, { once: true });
        notify();
    });
}

/** 播放结束后等待第 i 句渲染就绪：1s×5 → 2s×5 → 3s×5（≈30s）→ 每轮耗尽后重新渲染一次
 *  （fetch 30s 超时×2）→ 两轮重渲仍失败才跳句（最后手段，
 *  上报 tts_skip 诊断事件——2026-10-03 用户要求宁慢勿丢）。 */
async function waitBlob(state: ChainState, i: number): Promise<Blob | string | null> {
    const gaps = [1000, 1000, 1000, 1000, 1000, 2000, 2000, 2000, 2000, 2000, 3000, 3000, 3000, 3000, 3000];
    for (const gap of gaps) {
        const b = state.blobs[i];
        if (b) return b;
        if (b === null) break; // 预取双败 → 走重渲
        if (state !== chain) return null;
        await waitForCueBuffer(state, i, gap);
    }
    if (state !== chain) return null;
    for (let round = 0; round < 2; round++) {
        const again = await fetchTtsBlob(state.urls[i], { bustCache: true, signal: state.abort.signal }); // 重渲绕浏览器缓存（spec §三.4）
        if (state !== chain) return null;
        if (again) {
            if (state.blobs[i]) revokeBlobUrl(state.blobs[i]);
            state.blobs[i] = again;
            return again;
        }
        await sleep(2000); // 给服务端缓存/网络一个喘息窗口再试
    }
    reportEvent({ type: "tts_skip", payload: { i, text: state.urls[i].slice(0, 120) } });
    return null;
}

/** 严格接力：只有自然 ended 才算本句完成（2026-10-03 v2 修复「句子被截断就进下一句」）。
 *  error → 同 blob 重播一次（ArkWeb 虚假 error 零成本）→ 仍败 → 重新 fetch 整句再播 →
 *  仍败跳句。review 2026-10-08 #3 修复：跳句一律上报 tts_skip（此前 play 拒绝/重取失败
 *  被静默吞掉，tts_skip=0 不代表没吞句），并淘汰媒体级失败的静态内存条目（#2）。 */
async function playBlobStrict(state: ChainState, i: number): Promise<PlayResult> {
    const reportSkip = () => {
        reportEvent({ type: "tts_skip", payload: { i, text: state.urls[i].slice(0, 120) } });
        evictStaticBlob(state.blobs[i]); // 字节能过尺寸门槛 ≠ 可解码：坏条目不再供应
    };
    // 实际播放才创建 ObjectURL（spec §4.5，终审最终审查）：owner 链的预取产物是 Blob，
    // 此处经 fetchTtsBlob(owner demand) 命中 ready 零 GET → URL + hold lease；
    // hold 在 revokeBlobUrl（本句播放结果确定后的回收点）释放，LRU/TTL 不驱逐播放中条目。
    // 旧链（无 owner）blobs[i] 本来就是 URL。该句 URL 的 revoke 在 finally（不早不漏）。
    const urlsToRevoke: string[] = [];
    try {
        const raw = state.blobs[i]; // Blob（owner ready）| string（旧链 URL/重渲产物）| null/undefined
        let first: string;
        if (typeof raw === "string") first = raw;
        else if (raw instanceof Blob) {
            const u = await fetchTtsBlob(state.urls[i], { owner: state.owner ?? undefined, consumer: "demand", signal: state.abort.signal });
            if (!u) { reportSkip(); return "failed"; }
            first = u;
            urlsToRevoke.push(u);
        } else { reportSkip(); return "failed"; } // 预取双败
        const firstResult = await playBlob(first, state);
        if (firstResult !== "failed") return firstResult;
        if (state !== chain) return "cancelled";
        const retryResult = await playBlob(first, state);
        if (retryResult !== "failed") return retryResult; // 同 blob 重播
        if (state !== chain) return "cancelled";
        const again = await fetchTtsBlob(state.urls[i], { bustCache: true, signal: state.abort.signal }); // 重渲：直接 URL（当前句马上播）
        if (state !== chain) return "cancelled";
        if (!again) { reportSkip(); return "failed"; }
        urlsToRevoke.push(again);
        state.blobs[i] = again;
        const result = await playBlob(again, state);
        if (result === "failed") reportSkip();
        return result;
    } finally {
        for (const u of urlsToRevoke) revokeBlobUrl(u);
    }
}

/** 接力协程（2026-10-03 v2）：每句 ended 后才进入下一句的等待窗口；等待期间预取在后台继续，
 *  正常路径零等待（预取早已就绪）。首句开播那一刻才放行其余句的并发预取。
 *  review 2026-10-08 #1：循环条件=链归属（state === chain），旧协程在 stopSpeech 后自然退出。 */
async function runStreamChain(state: ChainState): Promise<void> {
    while (state === chain) {
        launchPrefetch(state);
        const i = state.idx;
        if (i >= state.urls.length) {
            state.finished = true; // appendChain 据此决定「续接」还是「新开」
            for (const b of state.blobs) revokeBlobUrl(b);
            if (state.release) { state.release(); state.release = null; } // 归还音频焦点（此前仅 stopSpeech 归还）
            if (chain === state) chain = null;
            state.onDone?.(state.hadFailure ? "failed" : "ended");
            return;
        }
        state.activeIdx = i;
        emitCue(state, i, "waiting");
        const b = await waitBlob(state, i);
        if (state !== chain) return;
        state.idx = i + 1;
        if (!b) { state.hadFailure = true; emitCue(state, i, "failed"); continue; } // waitBlob 已上报 tts_skip
        if (!state.playbackStarted) { state.playbackStarted = true; launchPrefetch(state); }
        const result = await playBlobStrict(state, i);
        if (state !== chain) return;
        if (result === "failed") state.hadFailure = true;
        emitCue(state, i, result === "ended" ? "ended" : "failed");
    }
}

/** 句级接力播放链：队列/水位/进度全在 ChainState 里，appendChain 续接语义不变。
 *  owner（spec §5 reply owner）：跨 unit 存活，动态句 GET 走共享 ready/in-flight 层；
 *  stopSpeech 只释放当前 chain 的 demand lease，不清同 reply 的 N+1 Blob。 */
function startStreamChain(urls: string[], duck?: boolean, hooks?: CueHooks, owner?: ReplyOwnerHandle | null): void {
    stopSpeech(); // 停旧链（abort 在途 + revoke 旧 blob + 收尾挂起 attempt）+ speechGen++
    readerPaused = playbackHolds.active || document.hidden;
    voiceGain = duck ? 0.55 : 1;
    scenePlayer.volume = voiceGain * speechPref.volume; // 且听风吟：人声 duck 给风声
    chain = {
        gen: speechGen,
        ready: new Set(),
        urls: urls.slice(),
        blobs: new Array(urls.length).fill(undefined),
        launched: 0, settled: 0,
        playbackStarted: false,
        idx: 0, activeIdx: -1, finished: false,
        t0: Date.now(),
        abort: new AbortController(),
        release: acquireAudio("story", () => scenePlayer.pause(), () => scenePlayer.play()),
        owner: owner ?? null,
        ...hooks,
        cueHooks: [],
    };
    launchPrefetch(chain);
    void runStreamChain(chain);
}

/** Explicit cues keep one short authored utterance atomic, including internal punctuation.
 * Static and dynamic sources share the existing queue, cache, focus and cancellation.
 * duck：整链压低人声给风声/环境声（且听风吟竖屏页用）；onProgress：逐句媒体时间
 * （CueMediaTime，近似对齐）——竖屏当前朗读高亮与句内进度条由此驱动。 */
export async function playSpeechCues(cues: readonly SpeechCue[], variables: Readonly<Record<string, string>> = {},
    onCue?: (cue: ResolvedSpeechCue, phase: CuePhase) => void, duck = false,
    onProgress?: (cue: ResolvedSpeechCue, time: CueMediaTime) => void,
    responseLang?: InputLanguage,
    owner?: ReplyOwnerHandle | null,
    voiceId?: TakaVoiceId): Promise<CueSequenceResult> {
    if ((!speechPref.on || storyAudioDisabled())) return "muted";
    if (isVoiceRecording()) return "cancelled"; // 录音优先：任何旁白不得起播
    const selectedVoiceId = voiceId ?? currentTakaVoiceId(pack().id);
    const resolved = resolveSpeechCues(cues, variables, responseLang ?? lang);
    if (!resolved.length) return "ended";
    const warm: { text: string; who: string }[] = [];
    const warmUrls: string[] = []; // 与 warm 对齐：本 reply 已被 GET 准备/完成的 key 不重复 POST（spec §6）
    const urls = resolved.map(cue => {
        if (cue.kind === "static") return cue.file;
        const text = aliasForSpeech(cue.spokenText);
        const url = ttsUrlRaw(text, cue.who, responseLang, selectedVoiceId);
        warmUrls.push(url);
        warm.push({ text, who: cue.who });
        return url;
    });
    // warm/GET 去重顺序（终审预审 5）：先登记本 unit 计划 GET 的 key，再过滤 warm——
    // 否则当前句 demand 尚未 acquire，同 key 的 warm 会与 GET 并发。
    if (owner) for (const u of warmUrls) owner.plan(u);
    void warmTts(owner ? warm.filter((_, i) => !owner.has(warmUrls[i])) : warm, responseLang, selectedVoiceId);
    return new Promise<CueSequenceResult>(resolve => {
        startStreamChain(urls, duck, {
            // 链尾可追加引导音频；它们不是本次正文 cue，不能回传 undefined。
            onCue: (i, phase) => { if (resolved[i]) onCue?.(resolved[i], phase); },
            onProgress: (i, time) => { if (resolved[i]) onProgress?.(resolved[i], time); },
            onDone: resolve,
        }, owner);
    });
}

/* ===== 首 chunk：PCM 流式（spec: PCM 主线 2026-11-28） ===== */

export interface NarrativeChunkOptions {
    cues: readonly SpeechCue[];
    variables?: Readonly<Record<string, string>>;
    /** 生成期预连接句柄（StoryReply → GenCtx → 入口一路传下来）。null = 没有预连接，仍可冷连。 */
    pcm?: PcmPreconnect | null;
    duck?: boolean;
    responseLang?: InputLanguage;
    owner?: ReplyOwnerHandle | null;
    onCue?: (cue: ResolvedSpeechCue, phase: CuePhase) => void;
    onProgress?: (cue: ResolvedSpeechCue, time: CueMediaTime) => void;
}

/** 等预连接最多这么久：它从生成开始就在跑，播放时通常已就绪；超时直接冷连，不让握手拖住出声。 */
const PCM_SESSION_JOIN_MS = 300;

async function joinPreconnect(pcm: PcmPreconnect): Promise<string | null> {
    const id = await Promise.race([
        pcm.ready,
        new Promise<null>(resolve => { setTimeout(() => resolve(null), PCM_SESSION_JOIN_MS); }),
    ]);
    return id ? pcm.take() : null;
}

/** AI reply 首 chunk 朗读：PCM 首帧即播；失败回退既有完整 Blob 链（从失败那条 cue 起，
 *  已播过的不重读）。非流式条件（开关关闭/无 AudioContext/含静态 cue）直接走 playSpeechCues，
 *  行为与改动前一致。返回同样的 CueSequenceResult，上层阅读器不区分两条路。 */
export async function playNarrativeChunk(options: NarrativeChunkOptions): Promise<CueSequenceResult> {
    const { cues, variables = {}, pcm = null, duck = false, responseLang, owner = null } = options;
    if (!isSpeechEnabled()) { pcm?.close(); return "muted"; }
    if (isVoiceRecording()) { pcm?.close(); return "cancelled"; } // 录音优先：首 chunk 也不得起播
    let resolved: ResolvedSpeechCue[];
    try {
        resolved = resolveSpeechCues(cues, variables, responseLang ?? lang);
    } catch {
        pcm?.close();
        return "failed"; // 变量未填/空文本：与既有链路同样的失败语义（由上层 fail-soft）
    }
    if (!resolved.length) { pcm?.close(); return "ended"; }
    // 整条 chunk 只采样一次：PCM URL 与失败回退的 Blob/warm 必须用同一选择。
    const selectedVoiceId = currentTakaVoiceId(pack().id);
    const streamable = pcmStreamEnabled() && pcmAudioSupported()
        && resolved.every(cue => cue.kind === "tts");
    if (!streamable) {
        pcm?.close();
        return playSpeechCues(cues, variables, options.onCue, duck, options.onProgress, responseLang, owner, selectedVoiceId);
    }
    // 广播/暂停等异步间隙里 stopSpeech 可能已经发生：等预连接回来后先核对代际，
    // 过期回复不得在切场后突然出声（与播放链 speechGen 同一语义）。
    const gen = speechGen;
    const sessionId = pcm ? await joinPreconnect(pcm) : null;
    pcm?.close(); // take 之后 close 不再 DELETE：会话已交给 GET
    if (gen !== speechGen) return "cancelled";
    // 与既有链（startStreamChain）同一接管语义：先停旧旁白/旧 chunk（防叠音），
    // 再按遮罩/后台恢复正确的暂停态（后台不许起播）。
    stopSpeech();
    readerPaused = playbackHolds.active || document.hidden;
    const streamCues = resolved.filter((cue): cue is Extract<ResolvedSpeechCue, { kind: "tts" }> => cue.kind === "tts");
    // session 带在本 chunk 的所有 cue 上：首 cue 可能是静态/Edge（服务端回 blob，不消费会话），
    // 真正需要 PCM 的后续 cue 仍能拿到预连接；重复/已消费的请求由服务端冷连兜底。
    const urls = streamCues.map(cue => {
        // 与 Blob 路径同一 canonical 文本/声线 → 服务端缓存 key 一致（后台转出的 mp3 后续可复用）
        const base = ttsUrlRaw(aliasForSpeech(cue.spokenText), cue.who, responseLang, selectedVoiceId);
        return pcmTransportUrl(base, sessionId);
    });
    const requestedAt = Date.now();
    let firstAudioMs = -1;
    pcmVoiceGain = duck ? 0.55 : 1;
    const controller = playPcmChunk({
        urls,
        rate: effectiveRate,
        volume: pcmVolume,
        onCue: (index, phase) => {
            const cue = resolved[index];
            if (cue) options.onCue?.(cue, phase);
        },
        onProgress: (index, time) => {
            const cue = resolved[index];
            if (cue) options.onProgress?.(cue, time);
        },
        onFirstPlaying: () => {
            if (firstAudioMs < 0) firstAudioMs = Date.now() - requestedAt;
            // 与媒体元素链同一广播：占位/思考演出据此退出（taka-narration-change 是播放态事件）。
            document.dispatchEvent(new Event('taka-narration-change'));
            reportEvent({ type: "tts_pcm_playing", payload: {
                ms: firstAudioMs, sents: resolved.length, session: !!sessionId,
            } });
        },
    });
    pcmActive = controller;
    if (readerPaused) controller.pause(); // 遮罩/后台：建链即冻结，resumeReaderSpeech 再走时钟
    const release = acquireAudio("story", () => controller.pause(), () => controller.resume());
    let outcome: PcmChunkOutcome;
    try {
        outcome = await controller.start();
    } finally {
        if (pcmActive === controller) pcmActive = null;
        release();
        document.dispatchEvent(new Event('taka-narration-change'));
    }
    if (outcome.result === "failed") {
        const from = Math.max(0, Math.min(outcome.failedIndex ?? 0, resolved.length - 1));
        reportEvent({ type: "tts_pcm_fallback", payload: {
            at: from, played: outcome.played, sents: resolved.length,
        } });
        return playSpeechCues(cues.slice(from), variables, options.onCue, duck, options.onProgress, responseLang, owner, selectedVoiceId);
    }
    return outcome.result;
}

/** 控制台问答等自带播放器的调用方用：句切 + 清洗 + URL 化（alias/lang 已含）。
 *  侧效应：把同一份最终句清单 POST 给 /api/tts/warm 开渲（P0）——urls 与 warm items 同源产出，
 *  缓存 key 天然一致；问一问的回答在 typewriter 慢慢出字的时刻渲染已经在跑。
 *  responseLang：动态回应按该语言选声线（A4）；缺省 = 界面/包语言。 */
export function splitTtsUrls(text: string, who: string, responseLang?: InputLanguage): string[] {
    const selectedVoiceId = currentTakaVoiceId(pack().id);
    const urls: string[] = [];
    const warm: { text: string; who: string }[] = [];
    for (const s of splitSentences(text)) {
        const cleaned = cleanForSpeech(s, responseLang);
        if (cleaned) {
            const spoken = aliasForSpeech(cleaned);
            urls.push(ttsUrlRaw(spoken, who, responseLang, selectedVoiceId));
            warm.push({ text: spoken, who });
        }
    }
    void warmTts(warm, responseLang, selectedVoiceId);
    return urls;
}

/** 整段故事文本朗读。返回是否真的起了播放链（静音/无可读句 = false）。
 *  sceneKey 提供时（「再听一遍」的 TTS 回落路径）链结束发 taka-scene-audio-ended，
 *  与 manifest 路径同一完成信号——两条路都能「播完灯灭」（2026-11-08 replay 语义修复）。 */
export function speakStory(text: string, volume?: number, overrides?: Record<string, string>, sceneKey?: string,
    responseLang?: InputLanguage): boolean {
    if ((!speechPref.on || storyAudioDisabled())) return false;
    if (isVoiceRecording()) return false; // 录音优先
    const selectedVoiceId = currentTakaVoiceId(pack().id);
    const urls: string[] = [];
    const warm: { text: string; who: string }[] = [];
    for (const seg of parseTextSegs(text, overrides, responseLang)) { // 先在原文上归属角色（引号还在，定界精确）
        for (const s of splitSentences(seg.text)) {     // 段内句切 → 每句继承所在段的 who
            const cleaned = cleanForSpeech(s, responseLang); // 再清洗（去舞台说明/引号字符）
            if (cleaned) {
                const spoken = aliasForSpeech(cleaned); // 与播放 URL 同一字符串（P0 key 一致性）
                urls.push(ttsUrlRaw(spoken, seg.who, responseLang, selectedVoiceId));
                warm.push({ text: spoken, who: seg.who });
            }
        }
    }
    if (urls.length) {
        void warmTts(warm, responseLang, selectedVoiceId); // fire-and-forget：失败=退回逐句冷请求现状，播放链照走
        startStreamChain(urls, volume !== undefined && volume < 1, sceneKey ? { onDone: result => {
            document.dispatchEvent(new CustomEvent('taka-scene-audio-ended', { detail: { scene: sceneKey, result } }));
        } } : undefined);
        return true;
    }
    return false;
}

/* ===== 选项朗读：前缀 / 每项一句 / 自由输入后缀各自独立 cue =====
 * 高亮必须跟真实 playing/ended 走，所以不能再把选项拼成一个 TTS 请求。
 * 位置在朗读开始那一刻用实际按钮/hotspot 的矩形判定：左右并排→左右，上下→上下，
 * 三项及以上/折行/斜向错位→次序词；只有一项维持原文案，不加方位词。 */
const CHOICE_TAIL_PUNCT = /[。．.!！?？;；,，、…]+$/u;

function cleanChoiceForSpeech(text: string): string {
    return cleanForSpeech(text).replace(CHOICE_TAIL_PUNCT, "").trim();
}

function ordinalChoiceText(ordinal: number, text: string): string {
    if (ordinal === 1) return t("speech.choice_first", { text });
    if (ordinal === 2) return t("speech.choice_second", { text });
    if (ordinal === 3) return t("speech.choice_third", { text });
    return t("speech.choice_later", { n: ordinal, text });
}

function choiceCueText(step: ReturnType<typeof planChoiceSpeech>["steps"][number], raw: string): string {
    const text = cleanChoiceForSpeech(raw);
    if (step.placement === "left") return t("speech.choice_left", { text });
    if (step.placement === "right") return t("speech.choice_right", { text });
    if (step.placement === "top") return t("speech.choice_top", { text });
    if (step.placement === "bottom") return t("speech.choice_bottom", { text });
    return ordinalChoiceText(step.ordinal, text);
}

export interface ChoiceSpeechOptions {
    /** 与选项并列的单项朗读：只绕过 readChoices 自动朗读偏好，不绕过全局语音/故事禁音 */
    manual?: boolean;
    /** 手动朗读的高亮目标（选项下标；choices 只传当前一项时默认为 0） */
    choiceIndex?: number;
    /** 内部用：本次调用已是「布局翻转重读」，不允许再次重启（防振荡） */
    relayoutRetry?: boolean;
}

// 接在正文链尾；两个及以上选项时前缀“你选。”；有自由输入时末尾补“或者，说说你的想法”。
// 选项原文不改，方位词只进播放器口播模板；年龄口播变体（spokenText）覆盖读出的文案。
export function speakChoices(choices?: { text: string; spokenText?: string }[], hasFreeInput?: boolean,
    options?: ChoiceSpeechOptions): void {
    if ((!speechPref.on || storyAudioDisabled()) || !choices || !choices.length) return;
    if (isVoiceRecording()) return; // 录音优先
    if (options?.manual) {
        // 手动单项：先取消旧口播代际，再只读当前一项；不加“你选”/自由输入后缀。
        const text = cleanChoiceForSpeech(choices[0].spokenText ?? choices[0].text);
        if (!text.trim()) return;
        stopSpeech();
        const choiceIndex = options.choiceIndex ?? 0;
        appendChain([ttsUrl(text, "narrator")], { onCue: (_index, phase) => {
            if (phase === "playing") highlightChoice(choiceIndex);
            else if (phase === "ended" || phase === "failed") clearChoiceHighlight();
        } });
        return;
    }
    if (!speechPref.readChoices || choicesQueued) return;
    const plan = planChoiceSpeech(choices.length > 1
        ? collectChoiceRects(choices.length)
        : [null]);
    // 测量时刻与试听时刻之间布局可能翻转（旋转、窄屏换行、字体/图标加载回流）；
    // 方位词是烘进 cue URL 的，播报时必须以当前真实几何为准，见播放回调里的重规划守卫。
    let relayoutRetried = options?.relayoutRetry === true;
    const cues: { text: string; choiceIndex: number | null }[] = [];
    if (choices.length > 1) cues.push({ text: t("speech.choice_prefix"), choiceIndex: null });
    for (const step of plan.steps) {
        const raw = choices[step.index].spokenText ?? choices[step.index].text;
        const cue = plan.layout === "single"
            ? cleanChoiceForSpeech(raw)
            : choiceCueText(step, raw);
        cues.push({ text: cue, choiceIndex: step.index });
    }
    if (hasFreeInput) cues.push({ text: t("speech.freeinput_suffix"), choiceIndex: null });
    const active = cues.filter(c => c.text.trim().length > 0);
    if (!active.length) return;
    const urls = active.map(c => ttsUrl(c.text, "narrator"));
    clearChoiceHighlight(); // 新代开始前先摘旧态（正常情况下 stopSpeech 已清）
    appendChain(urls, { onCue: (index, phase) => {
        // 播放中关掉「朗读选项」开关则后续 cue 不再点亮。
        if (!speechPref.readChoices) { clearChoiceHighlight(); return; }
        const cue = active[index];
        if (!cue || cue.choiceIndex === null) return; // 前缀/后缀不高亮任何选项
        if (phase === "playing") {
            // 方位词与真实几何的一致性守卫（AGENTS 4.4）：读到某一项时重测布局，
            // 若「左右↔上下」类别相对规划时翻转，掐链重规划重读——口播的方位必须
            // 跟着绝对位置走，而不是跟着测量瞬间的快照走。每次调用最多重启一次。
            if (!relayoutRetried && (plan.layout === "side-by-side" || plan.layout === "stacked")) {
                const now = planChoiceSpeech(collectChoiceRects(choices.length)).layout;
                if ((now === "side-by-side" || now === "stacked") && now !== plan.layout) {
                    relayoutRetried = true;
                    stopSpeech();
                    speakChoices(choices, hasFreeInput, { ...options, relayoutRetry: true });
                    return;
                }
            }
            highlightChoice(cue.choiceIndex);
        }
        else if (phase === "ended" || phase === "failed") clearChoiceHighlight();
    } }, true);
}

/* ===== 风声 BGM：isSpecialListen（且听风吟）场景专属 ===== */
const windAudio = new Audio();
windAudio.loop = true;
windAudio.volume = 0;
let windFade: ReturnType<typeof setInterval> | null = null;
let windLevel = 0;
let windGen = 0;
let windResumeAfterRecording = false;

function windTo(target: number, ms = 800): void { // 音量渐变，避免硬切
    if (windFade) clearInterval(windFade);
    const from = windLevel, steps = 16;
    let i = 0;
    windFade = setInterval(() => {
        windLevel = Math.max(0, Math.min(1, from + (target - from) * (++i / steps)));
        windAudio.volume = windLevel * speechPref.volume;
        if (i >= steps) {
            if (windFade) clearInterval(windFade);
            if (target === 0) { windAudio.pause(); windAudio.currentTime = 0; }
        }
    }, ms / steps);
}

export function startWind(): void {
    if ((!speechPref.on || storyAudioDisabled())) return;
    if (isVoiceRecording()) return; // 录音优先：录音期间不得起播风声
    const gen = ++windGen;
    windAudio.play().then(() => {
        if (gen !== windGen || isVoiceRecording() || !speechPref.on || storyAudioDisabled()) {
            windAudio.pause();
            windAudio.currentTime = 0;
            return;
        }
        windTo(0.55);
    }).catch(() => {});
}

export function stopWind(fadeMs = 500): void {
    windGen++;
    windResumeAfterRecording = false; // 主动停风（切场景/回书架/关语音）不得在录音结束后复活风声
    if (fadeMs <= 0) {
        // 录音静音要求同步生效：不等渐变，直接停源。
        if (windFade) { clearInterval(windFade); windFade = null; }
        windLevel = 0;
        windAudio.volume = 0;
        windAudio.pause();
        windAudio.currentTime = 0;
        return;
    }
    if (!windAudio.paused) windTo(0, fadeMs);
}

/* 录音状态 = 全场静音：点话筒/长按塔卡进入录音时停掉旁白与风声。
 * 风声只在本场原本有风声时于录音结束后恢复；旁白不恢复（答案会替换旁白）。 */
onVoiceRecordingChange(active => {
    if (active) {
        const shouldResume = !windAudio.paused && windAudio.volume > 0;
        stopSpeech();
        stopWind(0);
        windResumeAfterRecording = shouldResume;
        return;
    }
    if (windResumeAfterRecording) {
        windResumeAfterRecording = false;
        startWind();
    }
});

/* ===== 预渲染语音包：manifest 驱动的场景播放 ===== */
// manifest 加载失败（file:// 协议/资源缺失）时 audioManifest 为 null，全程走服务端 TTS
interface ManifestEntry {
    segments: { file: string; who: string; text: string }[];
    choices: { file: string; text: string } | null;
}
let audioManifest: Record<string, ManifestEntry> | null = null;

/** 故事包加载后调用：定位音频资产 + 拉取 manifest（版本参数防缓存错位）。返回 Promise 供启动门等待。
 *  en 模式先试 audio-en/manifest.json，没有则回退中文包（语音会自动降级为服务端 TTS 英文声线） */
export function initAudioAssets(): Promise<void> {
    clearAudioCache(); // 换包：上一故事的静态音频缓存全部失效（防跨故事串音与内存堆积）
    // 只有含 isSpecialListen 场景的故事才有风声资产，避免无风声包白 404
    if (Object.values(pack().scenes).some(s => s.isSpecialListen)) {
        windAudio.src = pack().baseUrl + "audio/" + encodeURIComponent("风声") + ".mp3";
    }
    const manifestUrl = lang === "en"
        ? pack().baseUrl + "audio-en/manifest.json?v=" + Date.now()
        : pack().baseUrl + "audio/manifest.json?v=" + Date.now();
    return fetch(manifestUrl)
        .then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(m => { audioManifest = m; })
        .catch(() => {
            // en 包还没渲出来：回退中文包（内容对不上时服务端 TTS 会兜底英文）
            if (lang === "en") {
                return fetch(pack().baseUrl + "audio/manifest.json?v=" + Date.now())
                    .then(r => r.ok ? r.json() : Promise.reject(r.status))
                    .then(m => { audioManifest = m; })
                    .catch(() => {});
            }
        });
}

export function playSceneAudio(key: string, duck?: boolean): boolean {
    if (!audioManifest || !audioManifest[key] || (!speechPref.on || storyAudioDisabled())) return false;
    if (isVoiceRecording()) return false; // 录音优先
    const entry = audioManifest[key];
    const base = pack().baseUrl + (lang === "en" ? "audio-en/" : "audio/");
    const urls = entry.segments.map(s => base + s.file);
    // 多选项场景不再把整段 choices.mp3 当唯一源：无法在单文件里可靠地知道读到哪一项，
    // 改为逐选项动态 TTS（mountChoices → speakChoices）以驱动高亮。单选项「继续」类
    // 没有方位/高亮映射，继续用整段预录。
    // 年龄口播变体存在时，choices.mp3 的文案与要读出的文案不一致，必须禁用整段预录。
    const sceneChoices = pack().scenes[key]?.choices || [];
    const choiceCount = sceneChoices.length;
    const band = currentAgeBand();
    const hasAgeVariants = band !== "5-6" && sceneChoices.some(c => !!c.ageVariants?.[band]);
    const willQueueChoices = !!(entry.choices && speechPref.readChoices && choiceCount <= 1 && !hasAgeVariants);
    if (willQueueChoices) urls.push(base + entry.choices!.file);
    startChain(urls, duck,{onCue:(index,phase)=>{
        const segment=entry.segments[index];
        if(phase==='playing'&&segment)document.dispatchEvent(new CustomEvent('taka-narration-line',{detail:{scene:key,who:segment.who,text:segment.text}}));
    },onDone:(result)=>{
        // 播放链完成通知（自然播完/失败/被打断都发）：「再听一遍」触点借此在播完时灭灯，
        // e2e 也用同一真实事件模拟播完（2026-11-08 replay 语义修复）。
        document.dispatchEvent(new CustomEvent('taka-scene-audio-ended',{detail:{scene:key,result}}));
    }});
    // startChain→stopSpeech 会把 choicesQueued 重置为 false，必须在其后再赋值，
    // 否则 speakChoices 不认为选项已读，会在 mp3 之后再动态 TTS 一遍（选项双读 bug）
    choicesQueued = willQueueChoices;
    if (willQueueChoices && chain) chain.choiceStart = entry.segments.length;
    return true;
}

/** 竖屏逐句阅读：预取下一页（或下下页）的静态 cue 音频——只做字节层预热
 *  （fetchAudioBytes，不产生 objectURL、不起播）；播放链取句时命中缓存零等待。 */
export function prefetchVerticalCues(cues: readonly {file:string}[]): void {
    if (!speechPref.on || storyAudioDisabled()) return;
    // 投机预取标记（终审预审 4）：过统一 gate 的 prefetch 槽（≤1），不与当前句 demand 抢优先级
    for (const cue of cues) void fetchAudioBytes(pack().baseUrl + cue.file, { consumer: "prefetch" }).catch(() => {});
}

/** 动态 TTS 句预取：把 tts cue 的最终 URL 先取一次。
 *  owner（lookahead，2026-11-21 spec §4.2）：走共享 ready/in-flight 层——完成的 Blob 保留给同
 *  reply 复用，正式播放零重复 GET（旧实现动态完成结果即弃，预取先结束、播放后开始会再次 GET）。
 *  无 owner（旧行为）：仅字节层预热。variables：与实际播放同源的模板变量（终审 C 审查——
 *  预热与播放的 canonical key 必须一致，含名字变量的 cue 传 storyVariables()，否则预热跳过或 key 错开）。
 *  变量未填/文本为空的 cue 直接跳过：报错留给播放层。 */
export function prefetchTtsCue(cue: Extract<SpeechCue, { kind: "tts" }>, responseLang?: InputLanguage,
    owner?: ReplyOwnerHandle | null, variables: Readonly<Record<string, string>> = {},
    voiceId?: TakaVoiceId): void {
    if (!speechPref.on || storyAudioDisabled()) return;
    const url = dynamicCueUrl(cue, responseLang, variables, voiceId);
    if (!url) return;
    if (owner) { void owner.prefetch(url).catch(() => {}); return; }
    void fetchAudioBytes(url).catch(() => {});
}

/** 动态 cue 的最终 canonical URL（spec §4.1）：与播放链 ttsUrlRaw 同源产出——
 *  alias/模板解析后的最终发送文本（含 variables 填充）、who、lang、story、pv 全部包含在内。
 *  look-ahead 预取与正式播放共用此 key；解析失败（空文本/未填变量）返回 null。 */
export function dynamicCueUrl(cue: SpeechCue, responseLang?: InputLanguage,
    variables: Readonly<Record<string, string>> = {}, voiceId?: TakaVoiceId): string | null {
    if (cue.kind !== "tts") return null;
    try {
        const selectedVoiceId = voiceId ?? currentTakaVoiceId(pack().id);
        const resolved = resolveSpeechCues([cue], variables, responseLang ?? lang);
        const r = resolved[0];
        if (r.kind !== "tts") return null;
        return ttsUrlRaw(aliasForSpeech(r.spokenText), r.who, responseLang, selectedVoiceId);
    } catch {
        return null;
    }
}

/** 叙事 chunk 准备句柄（spec §6.1）：全部 cue ready 后调用方获准 show/play；
 *  demand 的 preparation lease 由 release() 或 abort 释放，用于保护当前 chunk 未播 cue。 */
export interface PreparedSpeechChunk {
    ok: boolean;
    release(): void;
}

/** 准备一组动态 cue 的字节（spec §6）：只取得 Blob，不创建 ObjectURL，不播放。
 *  consumer=demand 时保留 preparation lease；consumer=prefetch 时 settle 即释放。
 *  全部成功才 ok=true；任一失败 ok=false；prefetchSuspended 时不绕过预算暂停。 */
export async function prepareSpeechChunk(
    cues: readonly Extract<SpeechCue, { kind: "tts" }>[],
    opts: {
        owner: ReplyOwnerHandle;
        responseLang?: InputLanguage;
        variables?: Readonly<Record<string, string>>;
        consumer: "demand" | "prefetch";
        signal?: AbortSignal;
        voiceId?: TakaVoiceId;
    },
): Promise<PreparedSpeechChunk> {
    const { owner, responseLang, variables, consumer, signal } = opts;
    if (signal?.aborted) return { ok: false, release() {} };
    if (consumer === "prefetch" && owner.prefetchSuspended()) {
        return { ok: false, release() {} };
    }
    const selectedVoiceId = opts.voiceId ?? currentTakaVoiceId(pack().id);
    const urls: string[] = [];
    for (const cue of cues) {
        const url = dynamicCueUrl(cue, responseLang, variables, selectedVoiceId);
        if (!url) return { ok: false, release() {} };
        urls.push(url);
    }
    if (urls.length === 0) return { ok: false, release() {} };
    const leases: ReplyOwnerLease[] = [];
    let released = false;
    const onAbort = () => {
        if (released) return;
        released = true;
        if (signal) signal.removeEventListener("abort", onAbort);
        for (const lease of leases) lease.release();
        leases.length = 0;
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    for (const url of urls) owner.plan(url);
    const acquisitions = urls.map(url => {
        const { promise, lease } = owner.acquire(url, consumer);
        leases.push(lease);
        return promise.then(blob => ({ ok: blob !== null, url }));
    });
    const results = await Promise.allSettled(acquisitions);
    const allOk = results.every(r => r.status === "fulfilled" && r.value.ok);
    if (consumer === "prefetch") {
        onAbort(); // settle 即释放 consumer，ready 留给 owner
    }
    const release = () => {
        if (released) return;
        released = true;
        if (signal) signal.removeEventListener("abort", onAbort);
        for (const lease of leases) lease.release();
        leases.length = 0;
    };
    return { ok: allOk, release };
}

/** P1 滚动预取（plan 2026-10-08）：当前场景 + 下一可选场景的静态音频拉进内存缓存。
 *  引擎每 renderScene 调一次（initAudioAssets 之后才有 manifest，内部直接 no-op）；
 *  分支场景最多 3 个 next，量有界；命中与否对播放链透明（fetchAudioBytes 先查缓存）。
 *  review 2026-10-08 修订：只做字节层预热（fetchAudioBytes），不产生 objectURL——
 *  此前经 prefetchTts 产生的 objectURL 被丢弃=泄漏；重复 url 由 inflight 去重，重复调用零开销。 */
export function prefetchSceneAudio(key: string): void {
    if (!audioManifest || (!speechPref.on || storyAudioDisabled())) return;
    const scene = pack().scenes[key];
    const targets = new Set<string>([key]);
    if (scene) {
        for (const c of scene.choices || []) if (c.next) targets.add(c.next);
        if (scene.next) targets.add(scene.next);
    }
    const base = pack().baseUrl + (lang === "en" ? "audio-en/" : "audio/");
    const urls: string[] = [];
    for (const k of targets) {
        const entry = audioManifest[k];
        if (!entry) continue;
        for (const s of entry.segments) urls.push(base + s.file);
        if (entry.choices) urls.push(base + entry.choices.file); // 选项朗读接链尾，一并备好
    }
    let launched = 0, settled = 0;
    const pump = (): void => {
        while (launched < urls.length && launched - settled < TTS_FETCH_CAP) {
            const u = urls[launched++];
            // 循环保留为生产者；实际 GET 经统一 gate 的 prefetch 槽（spec §4.3 无第二套并发池）
            void fetchAudioBytes(u, { consumer: "prefetch" }).finally(() => { settled++; pump(); });
        }
    };
    pump();
}

/* ===== 🔊 按钮 + 语速滑块（语速即调即生效，无需试听——2026-08-27 移除试听按钮） ===== */

export function initSpeech(): void {
    const btn = document.getElementById("speech-btn")!;
    const volumeSlider = document.getElementById("sp-volume") as HTMLInputElement;
    const volumeValue = document.getElementById("sp-volume-value")!;
    const sync = () => {
        btn.innerHTML = speechPref.on ? ICON_SOUND_ON : ICON_SOUND_OFF;
        btn.setAttribute("aria-pressed", String(speechPref.on));
        volumeSlider.disabled = false; // Shared volume also controls independent sound effects.
    };
    volumeSlider.value = String(Math.round(speechPref.volume * 100));
    volumeValue.textContent = volumeSlider.value + "%";
    volumeSlider.oninput = () => {
        speechPref.volume = Number(volumeSlider.value) / 100;
        volumeValue.textContent = volumeSlider.value + "%";
        saveSpeechPref();
        scenePlayer.volume = voiceGain * speechPref.volume;
        pcmActive?.setVolume(pcmVolume());
        windAudio.volume = windLevel * speechPref.volume;
        document.dispatchEvent(new Event('taka-volume-change'));
    };
    sync();
    (document.getElementById("sp-readchoices") as HTMLInputElement).checked = speechPref.readChoices;
    // 语速滑块：即调即生效（含正在播放的链），无需点保存
    const slider = document.getElementById("sp-rate") as HTMLInputElement;
    const rateVal = document.getElementById("sp-rate-val")!;
    slider.value = String(speechPref.rate);
    rateVal.innerText = Number(speechPref.rate).toFixed(2) + "x";
    slider.oninput = () => {
        const v = Number(slider.value);
        rateVal.innerText = v.toFixed(2) + "x";
        speechPref.rate = v;
        saveSpeechPref();
        scenePlayer.playbackRate = effectiveRate(); // 全局：正在播放的链也立即变速（风声 BGM 不变速）
        document.dispatchEvent(new Event('taka-rate-change'));
    };
    btn.onclick = () => {
        speechPref.on = !speechPref.on;
        if ((!speechPref.on || storyAudioDisabled())) { stopSpeech(); stopWind(); } // Narration off; effects have their own switch.
        saveSpeechPref();
        sync();
        // W2 垫音等低优先级音源的「尊重静音」接缝（2026-11-20）：朗读开关变化广播——
        // taka-narration-change 是 scenePlayer 播放状态广播，不是开关事件，不能挪用。
        document.dispatchEvent(new Event('taka-speech-enabled-change'));
    };
}
