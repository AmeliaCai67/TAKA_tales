import { mountGameNarration, gameNarration } from './game-narration';
import { pauseReaderSpeech, resumeReaderSpeech } from './speech';
import { storyAudioDisabled } from './audio-policy';
import { VerticalReader } from './vertical-reader';
import { buildStreamUnits, type StreamUnit } from './stream-units';
import { buildDynamicNarrativeChunks } from './dynamic-narrative-chunks';
import { StreamScroll } from './stream-scroll';
import { splitSentences } from './tts-sentence';
import { mountReaderRateHold } from './reader-rate-hold';
import { maybeShowEnergyGuide, disposeEnergyGuide } from './energy-guide';
import { disposeCodexGuide } from './codex-guide';
import { SessionJournal } from './session-journal';
import { overlayHolds, playbackHolds, readingDelay } from './overlays';
import {mountSceneSounds} from './mechanics/scene-sounds';
import {resolveStoryText,storyVariables,clearStoryState} from './story-state';
import { reportEvent } from "./events";
import { mountFreeInput, cleanupFreeInput, voiceCapable } from "./free-input";
import type { VoiceCapability } from "./voice-capability";
import type { GenCtx, StoryAct } from "./engine-types";
import { setFigureState, setFigureMode, setBackground, setAfterSvgRebuild, typeText, stopTyping, isTyping } from "./scene-presentation";
import { beginVoiceWait, clearWaitStatus, endVoiceWait, writeWaitStatus } from "./voice-wait";
import { mountPortraitStage, type PortraitStage } from "./portrait-stage";
import { openingCgSeen, preSequenceEnabled, preludeBlockedByResume, runPreSequence, shouldRunPreSequence } from "./pre-sequence";
import type { PreSequenceHandle } from "./pre-sequence";
import { applyRuby } from "./ruby-text";
// 播放引擎：场景渲染 / 打字机 / 选项 / 自由输入 / 电量状态机 / 聆听条
// 与内容完全解耦——所有故事数据来自 pack()（story.json），本模块只负责“怎么播”
import { pack } from "./pack";
import { uiIcon } from "./ui-icons";
import type { Scene, VerticalPage } from "./story";
import { loadSettings, showStatus, speechPref } from "./settings";
import { unlockForScene, showAchievementToast, unlock, dismissAchievementReveal } from "./achievements";
import { markAgeGuideUsed } from "./age-guide";
import {
    speakStory, speakChoices, stopSpeech, startWind, stopWind, playSceneAudio, parseTextSegs,
    prefetchSceneAudio, prefetchVerticalCues, prefetchTtsCue, playSpeechCues, dynamicCueUrl,
    prepareSpeechChunk, playNarrativeChunk, pcmFirstChunkEnabled, sceneAudioIdle, isSpeechEnabled, playVoiceTapCue,
    type PreparedSpeechChunk, type CuePhase, type CueMediaTime
} from "./speech";
import type { SpeechCue, ResolvedSpeechCue } from './speech-cues';
import type { PcmPreconnect } from './tts-transport';
import { beginReplyOwner, narrativeChunkEnabled, type ReplyOwnerHandle } from "./audio-cache";
import { clearChoiceHighlight } from "./choice-speech-highlight";
import { currentAgeBand } from "./age-band";
import { resolveChoicePresentation } from "./age-choice";
import { ageChoiceIcon, createChoiceStickerSlot } from "./age-choice-icons";
import { api, ApiError } from "./api";
import { session, selectedChild, clearSession } from "./session";
import { saveLocalProgress } from "./progress";
import { reportAnonEvent } from "./anon";
import { markSceneHeard, isSceneHeard } from "./scene-heard";
import { discoverScene, wrapCodexIn, wrapCodexLinks, resetCodexHighlights } from "./codex";
import { setBadge } from "./badge";
import { t, lang } from "./i18n";
import { closeChapterPoster, openChapterPoster } from "./comic-poster/render";
import { attachChapterPosterSave } from "./comic-poster/save-image";
import { applyCh01ComicVariant } from "./comic-poster/ch01-comic-variant";
import { posterCopy } from "./comic-poster/poster-copy";
import type { ComicPosterData } from "./comic-poster/types";
import type { Ch01EndingId } from "./comic-poster/ch01-comic-resolve";
import { energyLampEnabled, resolveEnergy, shouldTremor, energyAriaLabel, type EnergyFrame, type EnergyTier } from "./energy-lamp";
import { bookChoicesEl, renderVNTouches, renderHotspots, renderSceneBook, renderSceneBookRadio, renderSceneMechanic, renderSceneInteractionStage, cleanupMechanic, initMechanicAchievement, parkChromeVN, initBookNav, clearBookStage } from "./book";
import { waitForSceneInteractions } from './book';
import { gameShell, isInteractionStage, type GameShell } from './game-shell';
import { choicesSurface } from './choices-surface';
import type { LandscapeRadioReader } from './landscape-reader';
import { createStoryActPlayer, createStoryActEffects } from './story-act-player';
import { cancelTakaReaction, consumeTakaReaction } from './taka-reaction';
import { mountTakaGestures, clearTakaGestureBubbles, type TakaGestureHandle } from './taka-gestures';
import { setSceneAnchor, clearSceneAnchor } from './scene-anchor';
import { generationError } from './generation-client';
import { InteractionAudio } from './mechanics/interaction-audio';
import { presentActiveSpeaker } from './active-speaker';
import { uiV2Enabled, setUiV2ReaderActive, setCardAdvance, clearCardAdvance, triggerCardAdvance, pulseReplayFeedback } from './ui-v2';
import { uiV3ToonEnabled } from './ui-v3-toon';
import { clearToonChoices, setToonChoices, type ToonChoiceItem } from './toon-stage/toon-choice-bus';

// ===== 电量状态机：全局真电量，场景只声明 cost（消耗量） =====
// 场景字段（story.json）：
//   cost       进入本场景耗的电（缺省 10）
//   sun        太阳事件回电（先扣后回，且救不了已经耗尽的电量）
//   setBattery 结局场景强制值（ending_a 充满 / ending_b 关机归零）
let battery = 100; // 单个故事的局部状态；进 restartScene 时回满

// 档位：耗尽(0) / 低(1-29) / 中(30-70 含) / 高(71-100)
type Tier = "depleted" | "low" | "mid" | "high";
const tierOf = (b: number): Tier => b <= 0 ? "depleted" : b < 30 ? "low" : b <= 70 ? "mid" : "high";

// 电量弧颜色（2026-09 产品规定）：≥50% 绿（充足）、10-49% 黄（注意）、<10% 红（危险）
function energyColor(b: number): string {
    if (b >= 50) return "#48bb78";  // 绿
    if (b >= 10) return "#f0c33c";  // 黄
    return "#e2503a";               // 红
}
const CORE_C = 2 * Math.PI * 12.5; // 电量弧周长（与 HUD SVG 的 r=12.5 一致，≈78.54）

// ===== Energy Lamp v2（T1.1–T1.3）：主/cover SVG 外圈 + HUD 统一映射 =====
let lastEnergyTier: EnergyTier | null = null;
let lastEnergyFrame: EnergyFrame | null = null;
let tremorTimer: ReturnType<typeof setTimeout> | null = null;

const RING_COLORS: Record<EnergyFrame["ringToken"], string> = {
    "energy-depleted": "#3d3d3d",
    "energy-low": "#c77b1e",
    "energy-mid": "#f0c33c",
    "energy-high": "#48bb78",
};

function reducedMotion(): boolean {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function syncEnergyRing(frame: EnergyFrame): void {
    const dash = `${frame.batteryRatio * 100} 100`;
    const figure = document.getElementById("taka-figure");
    if (figure) figure.dataset.energyLampToken = frame.lampToken;
    // 主立绘外圈
    const mainArc = figure?.querySelector(".taka-energy-arc") as SVGCircleElement | null;
    const mainRing = document.querySelector<SVGGElement>("#taka-figure .taka-energy-ring");
    if (mainArc) {
        mainArc.setAttribute("stroke-dasharray", dash);
        mainArc.setAttribute("stroke", RING_COLORS[frame.ringToken]);
    }
    if (mainRing) {
        mainRing.classList.remove("energy-depleted", "energy-low", "energy-mid", "energy-high");
        mainRing.classList.add(frame.ringToken);
    }
    // cover 外圈
    const coverArc = document.querySelector('[data-taka-asset="cover"] .taka-energy-arc') as SVGCircleElement | null;
    if (coverArc) {
        coverArc.setAttribute("stroke-dasharray", dash);
        coverArc.setAttribute("stroke", RING_COLORS[frame.ringToken]);
    }
}

function triggerTremor(): void {
    const eye = document.querySelector<SVGElement>("#taka-figure .eyeGlow");
    if (!eye) return;
    if (tremorTimer) { clearTimeout(tremorTimer); tremorTimer = null; }
    eye.classList.add("taka-energy-tremor");
    tremorTimer = setTimeout(() => {
        eye.classList.remove("taka-energy-tremor");
        tremorTimer = null;
    }, 260);
}

function updateBatteryHUDV2(): void {
    const scene = pack().scenes[currentSceneKey];
    const frame = resolveEnergy(battery, scene?.eyeState, pack().takaRig?.energyLamp, reducedMotion());
    lastEnergyFrame = frame;

    // HUD 百分比与精确数字（保留家长核对入口）
    document.getElementById("battery-text")!.innerText = battery + "%";
    const drawerEnergy = document.getElementById("sp-energy-value");
    if (drawerEnergy) { drawerEnergy.textContent = battery + "%"; drawerEnergy.style.removeProperty("color"); }

    // 核心图标：统一弧长、颜色与 ARIA
    const ico = document.getElementById("core-ico")!;
    ico.style.setProperty("--core", RING_COLORS[frame.ringToken]);
    ico.setAttribute("role", "img");
    ico.setAttribute("aria-label", energyAriaLabel(battery, lang));
    ico.querySelector("svg")?.setAttribute("aria-hidden", "true");
    document.getElementById("battery-text")!.setAttribute("aria-hidden", "true");
    const hudArc = document.getElementById("core-arc")!;
    hudArc.style.strokeDasharray = `${frame.batteryRatio * CORE_C} ${CORE_C}`;

    // 立绘/cover 外圈
    syncEnergyRing(frame);

    // 一次性低电颤抖（仅进入 low 档且非 reduced-motion）
    if (shouldTremor(lastEnergyTier, frame)) triggerTremor();
    lastEnergyTier = frame.tier;
}

function updateBatteryHUD(): void {
    if (!energyLampEnabled()) {
        // 旧路径完整保留：旧 HUD 10/50 颜色、旧眼灯、旧尺寸
        document.getElementById("battery-text")!.innerText = battery + "%";
        const drawerEnergy = document.getElementById("sp-energy-value");
        if (drawerEnergy) { drawerEnergy.textContent = battery + "%"; drawerEnergy.style.color = energyColor(battery); }
        const pct = Math.max(0, Math.min(100, battery));
        const ico = document.getElementById("core-ico")!;
        ico.style.setProperty("--core", energyColor(battery));
        const arc = document.getElementById("core-arc")!;
        arc.style.strokeDasharray = `${(pct / 100) * CORE_C} ${CORE_C}`;
        ico.removeAttribute("role");
        ico.removeAttribute("aria-label");
        ico.querySelector("svg")?.removeAttribute("aria-hidden");
        document.getElementById("battery-text")!.removeAttribute("aria-hidden");
        // 关闭时不应存在 v2 外圈类/颤抖
        const figure = document.getElementById("taka-figure");
        if (figure) delete figure.dataset.energyLampToken;
        document.querySelector<SVGElement>("#taka-figure .eyeGlow")?.classList.remove("taka-energy-tremor");
        lastEnergyFrame = null;
        lastEnergyTier = null;
        return;
    }
    updateBatteryHUDV2();
}

// 背景切换后 WebKit 兼容重建会 clone 主 SVG，重建后从当前 EnergyFrame 重放外圈状态，不重新触发颤抖。
setAfterSvgRebuild(() => {
    if (!energyLampEnabled() || !lastEnergyFrame) return;
    syncEnergyRing(lastEnergyFrame);
});

/** 启动门初始化：写开关数据属性、同步 100% 外圈与 ARIA（不改变唤醒流程）。 */
export function initEnergyLamp(): void {
    document.body.dataset.takaEnergyLamp = energyLampEnabled() ? "1" : "0";
    updateBatteryHUD();
}

// 场景实际灯光 = 声明的 eyeState 经电量档位修正：
// 耗尽强制关灯；低电量把「待机」压成挣扎闪（场景显式指定的特殊状态不动）
function eyeOf(scene: Scene): string {
    if (!energyLampEnabled()) {
        const tier = tierOf(battery);
        return tier === "depleted" ? "st-off"
             : (tier === "low" && scene.eyeState === "st-standby") ? "st-low"
             : (scene.eyeState || "st-standby");
    }
    // 复用最近一次 EnergyFrame 的眼灯状态，避免与 updateBatteryHUD 分歧
    if (lastEnergyFrame && lastEnergyFrame.batteryRatio === Math.max(0, Math.min(100, battery)) / 100) {
        return lastEnergyFrame.eyeState;
    }
    return resolveEnergy(battery, scene.eyeState, pack().takaRig?.energyLamp, reducedMotion()).eyeState;
}

let currentText = ""; // 当前场景实际展示的文本，作为下一场景的「前情」
let currentPageId: string | undefined;
let requestedPageId: string | undefined;
let lastPortraitPage: { storyId: string; sceneKey: string; pageId: string } | null = null;
let currentSceneKey = ""; // 当前场景 key（「保存并返回」冲刷云保存用）
let sceneGeneration = 0;
let preludeAbort: AbortController | null = null;
/** 前奏在拖拽触发后仍管着拖拽/收束，换场景前要能拿到它（abort 负责拆 DOM）。 */
let prelude: PreSequenceHandle | null = null;
let takaGestures: TakaGestureHandle | null = null;
let choiceTimer: (() => void) | null = null;
let verticalReader: VerticalReader | null = null;
let portraitReplayFn: (() => void) | null = null;
let storyTextClickWired = false;
let bookRadio: LandscapeRadioReader | null = null; // 暖纸新版横屏阅读器（旧绘本仍由 book.ts 的 spread 流负责）
let portraitRateHold: ReturnType<typeof mountReaderRateHold> | null = null;
let streamView: StreamScroll | null = null; // audio-driven sentence display; panel shell stays mounted
// look-ahead reply owner（spec docs/plans/2026-11-21-dynamic-tts-lookahead-spec.md §5）：
// 绑定当前动态 reply 的逐 unit 播放生命周期（竖屏流式与横屏 radio 互斥复用）；跨每 unit 的
// startChain→stopSpeech 存活。换场景/换章/新回复（非展示刷新的 renderScene）/回书架（cancelScenePresentation）失效。
// 不与 W1 等待词/W2 垫音 owner 合并；lookahead 关闭时恒 null = 旧行为。
let replyOwner: ReplyOwnerHandle | null = null;
let currentChunkPreparation: PreparedSpeechChunk | null = null;
// 主路字幕锚点演出（2026-12-06）：按当前 generated 回复的 pages 建一个 session；
// 竖屏流式与横屏收音机共用，换场景/新回复 dispose，翻页只 activate/leave。
let storyActPlayer: ReturnType<typeof createStoryActPlayer> | null = null;
let storyActAudio: InteractionAudio | null = null;
let storyActPage = -1;

function disposeStoryActs(): void {
    storyActPlayer?.dispose();
    storyActPlayer = null;
    storyActAudio?.cleanup();
    storyActAudio = null;
    storyActPage = -1;
}

function beginStoryActs(pages: readonly { text: string }[], acts: StoryAct[] | undefined): void {
    disposeStoryActs();
    if (!acts?.length) return;
    storyActAudio = new InteractionAudio();
    storyActPlayer = createStoryActPlayer(pages, acts, createStoryActEffects(storyActAudio));
}

/** 翻页/停止音频只取消当前效果，保留同一回复未来页的未触发队列。 */
function cancelStoryActEffects(): void {
    cancelTakaReaction();
    storyActAudio?.stop();
}

function activateStoryActPage(index: number): void {
    if (!storyActPlayer) return;
    if (storyActPage >= 0 && storyActPage !== index) storyActPlayer.leavePage(storyActPage);
    storyActPage = index;
    storyActPlayer.activatePage(index);
}
let verticalEndingPending = false;
let presentationRefresh = false;
let sceneContext: GenCtx | undefined;
/** 当前场景 reply 的 PCM 预连接（未被首 chunk 消费时随场景销毁关闭，不留给服务端 TTL）。 */
let scenePcm: PcmPreconnect | null = null;
let sceneReadComplete = false;
let choiceRevealed = false; // A5：选项挂载每场景一次（已听过早挂后，旁白稍后的 complete 不重复挂）
let mechanicStarted = false; // Preserve the reply-to-activity handoff during layout refresh.
let refreshState: { unitId?: string; paused: boolean; complete: boolean; draft?: string; inputOpen: boolean } | null = null;
let pendingChoiceSpeech: { generation: number; run: () => void } | null = null; // A5：已听过场景早挂选项的朗读 defer 到本次旁白 complete

// ===== 竖屏舞台（2026-10-30 段落改造）：三个概念彻底解耦 =====
// portraitActive：是否使用全屏竖屏呈现——只由视口与布局决定；usedAI/mechanic 不退出舞台。
// paged：当前场景是否走 VerticalReader 分页——只由当前场景 verticalPages 的就绪状态决定。
// body.portrait-reader = 共享全屏舞台；body.vertical-pages 仅表示分页阅读。
let portraitActive = false;
let portraitStage: PortraitStage | null = null;
let portraitStageStory = ""; // 舞台归属的故事包；换包即重建（背景/角色池不能跨包串）

/** 当前场景的分页就绪检查（场景级，不再因任一场景缺数据静默关闭整包）；开发模式输出原因 */
function pagesReadyOf(scene: Scene, key: string): boolean {
    const pages = scene.verticalPages;
    if (!pages?.length) return false;
    try {
        const units = buildStreamUnits(pages);
        // Annotation review controls ruby visibility, never the reader layout.
        // A readable source/audio sequence keeps its fixed window while pinyin
        // is still being reviewed; applyRuby remains the annotation gate.
        const ready = units.length > 0 && units.every(p => p.silent === true || !!p.cues?.length);
        if (!ready && import.meta.env.DEV) console.warn(`[portrait] 场景 ${key} 缺少逐句音频`);
        return ready;
    } catch (error) {
        if (import.meta.env.DEV) console.warn(`[portrait] 场景 ${key} stream 边界非法`, error);
        return false;
    }
}

/** 暖纸新版横屏的逐句单元：定稿场景走 verticalPages/stream；AI 承接文本按说话人切句动态生成。
 *  2.0/3.0 下缺少 verticalPages 或逐句音频不全时，按定稿文本切句以 silent 单元兜底，
 *  保证横屏始终停留在 .spread.book-radio 全画幅舞台，不退回 1.0 旧双页书导致角色隐身。 */
function fallbackSilentStreamUnits(scene: Scene, text: string, responseLang?: "zh" | "en"): StreamUnit[] {
    let sentences = parseTextSegs(text, scene.voiceOverrides, responseLang)
        .flatMap(seg => splitSentences(seg.text).map(line => line.trim()))
        .filter(Boolean);
    if (!sentences.length) sentences = [text.trim()];
    return sentences.map((line, i) => ({
        id: `fallback-${i}`,
        text: line,
        pinyin: Array.from(line, () => null),
        reviewed: false,
        sourcePageId: '',
        sourcePageIndex: 0,
        silent: true,
    }));
}

function bookStreamUnits(scene: Scene, text: string, usedAI: boolean, responseLang?: "zh" | "en", generatedPageId?: string): StreamUnit[] {
    try {
        if (usedAI) {
            const useChunk = narrativeChunkEnabled();
            if (useChunk) {
                let pages = buildDynamicNarrativeChunks(parseTextSegs(text, undefined, responseLang), responseLang ?? lang, generatedPageId);
                if (!pages.length) pages = buildDynamicNarrativeChunks([{ who: 'narrator', text }], responseLang ?? lang, generatedPageId);
                return pages;
            }
            let sentences = parseTextSegs(text, undefined, responseLang).flatMap(seg => splitSentences(seg.text).map(line => ({ text: line, who: seg.who })));
            if (!sentences.length) sentences = [{ text, who: 'narrator' }];
            return sentences.map((line, i) => ({
                id: `generated-${i}`, text: line.text, pinyin: Array.from(line.text, () => null), reviewed: false,
                sourcePageId: generatedPageId ?? '', sourcePageIndex: 0,
                dynamicCue: { id: `generated-${i}`, kind: 'tts', who: line.who, template: line.text, atomic: true },
            }));
        }
        if (scene.verticalPages?.length) {
            const units = buildStreamUnits(scene.verticalPages);
            if (units.length) {
                if (units.every(unit => unit.silent === true || !!unit.cues?.length)) return units;
                if (uiV2Enabled()) {
                    return units.map(unit => (unit.silent === true || !!unit.cues?.length) ? unit : { ...unit, silent: true });
                }
            }
            return [];
        }
        return uiV2Enabled() ? fallbackSilentStreamUnits(scene, text, responseLang) : [];
    } catch (error) {
        if (import.meta.env.DEV) console.warn('[book-radio] stream 边界非法', error);
        return uiV2Enabled() ? fallbackSilentStreamUnits(scene, text, responseLang) : [];
    }
}

/** 句级音频预热：静态 cue 走字节层预取，AI 动态 cue 先取一次 TTS URL——
 *  换句时不再冷渲染（横屏收音机专门用，竖屏保持原有滚动预取节奏）。
 *  responseLang：AI 动态 cue 的预热 URL 必须与播放链同语言，否则缓存 key 错开（P0 一致性）。
 *  owner（lookahead spec §7.2）：**动态预取移交 onCue(playing) 统一触发**（终审 C 审查 1）——
 *  owner 开启时本函数只做静态预取；无 owner = 旧行为（字节预热，结果即弃）。 */
function prefetchUnitAudio(unit?: StreamUnit, responseLang?: "zh" | "en", owner?: ReplyOwnerHandle | null): void {
    if (!unit) return;
    if (unit.cues?.length) prefetchVerticalCues(unit.cues);
    // chunk=1 的动态准备统一走 prepare 屏障和第一条 playing 钩子，不再由初始 slice(0,2) 另发一批
    if (narrativeChunkEnabled()) {
        if (unit.dynamicCues?.length) return;
    }
    if (unit.dynamicCue && !owner) prefetchTtsCue(unit.dynamicCue, responseLang);
}

function disposePortraitStage(): void {
    portraitStage?.dispose();
    portraitStage = null;
    portraitStageStory = "";
}

function releaseChunkPreparation(): void {
    currentChunkPreparation?.release();
    currentChunkPreparation = null;
}

document.addEventListener("visibilitychange", () => {
    if (document.hidden) { verticalReader?.suspend(); bookRadio?.suspend(); pauseReaderSpeech(); void flushPendingProgress(); void flushDialogueEvents().catch(() => {}); }
    else { retryFinishingJournals(); if (!verticalReader && !bookRadio && !overlayHolds.active) resumeReaderSpeech(); }
});
window.addEventListener('pagehide', () => { void flushPendingProgress(); void flushDialogueEvents().catch(() => {}); });

// ===== 遮罩暂停（2026-10-31）：codex 词条卡/设置抽屉打开时冻结分页音频与尾停 =====
// codex/settings 各自 dispatch 文档级 taka-overlay-pause（不反向 import engine，防模块环）；
// 引擎在这里按 kind 记账：任一遮罩打开 → hold，全部关闭 → release（去重由 kind 布尔比较完成，
// codex 卡/面板互斥切换的重复广播不会造成恢复抖动）。hold/release 的具体语义见 VerticalReader。
const anyOverlayOpen = (): boolean => playbackHolds.active;
playbackHolds.subscribe(held => {
    if (verticalReader) { if (held) verticalReader.hold(); else verticalReader.release(); }
    else if (bookRadio) { if (held) bookRadio.hold(); else bookRadio.release(); }
    else if (gameShell() && gameNarration(gameShell()!)) { /* The stage player preserves its own manual pause. */ }
    else if (held) pauseReaderSpeech(); else resumeReaderSpeech();
});
function cancelScenePresentation(preserveReplyOwner = false): void {
    preludeAbort?.abort();
    preludeAbort = null;
    prelude = null; // abort 的回调已经拆掉了前奏 DOM
    sceneGeneration++;
    dismissAchievementReveal(); // 成就闪卡属于上一场景：换场景/离场/重渲即收掉（新场景解锁的闪卡在后面才挂）
    clearTakaGestureBubbles(); // 转写气泡挂在 body 上，不随 #taka-figure 消失：换场景/离场统一清掉，防孤儿节点
    endVoiceWait(); // 换场景/离场/重渲：任何 owner 的等待演出都先回正（新场景的 preparing 会重新 begin）
    pendingChoiceSpeech = null;
    portraitRateHold?.dispose();
    portraitRateHold = null;
    portraitReplayFn = null;
    clearCardAdvance();
    clearToonChoices();
    document.querySelectorAll('.ui-v3-listening').forEach(el => el.classList.remove('ui-v3-listening'));
    portraitStage?.clearChoiceHotspots();
    verticalReader?.dispose();
    verticalReader = null;
    bookRadio?.dispose();
    bookRadio = null;
    streamView?.dispose();
    streamView = null;
    disposeStoryActs();
    if (!preserveReplyOwner) {
        replyOwner?.dispose(); // 新场景/退出：旧 reply owner 失效（旧晚回不播、不写新 DOM）
        replyOwner = null;
    }
    // presentationOnly 原地重渲仍属于同一 reply：保留 ready/in-flight，避免旋转或切语言重复 GET。
    document.getElementById("story-text")?.classList.remove("portrait-short-line");
    document.querySelectorAll(".portrait-counter").forEach(el=>el.remove());
    document.body.classList.remove("reader-paused");
    document.body.classList.remove("vertical-pages");
    choiceTimer?.();
    choiceTimer = null;
    stopTyping();
    disposeEnergyGuide(); // 首次电量说明不属于任何场景：换场景即拆，旧计时器与监听器一并清理
    disposeCodexGuide(); // 词条首次提示同样随场景销毁，不能锚定旧正文
}
let listenTimer: ReturnType<typeof setInterval> | null = null; // 聆听条 timer

// ===== 横屏绘本模式（2026-08-31）：呈现层分派开关，由 main.ts 按宽度阈值/设置档切换 =====
let sceneSounds:ReturnType<typeof mountSceneSounds>|null=null;
let bookMode = false;
let renderedBookMode = false;
// 暖纸新版阅读器分派（2026-11-06）：默认主题原版暖纸走新横屏；其余主题保留旧绘本。
// renderedRadioBook 标记「当前横屏页是收音机形态」（mountChoices 据此决定选项挂载位置）。
let renderedRadioBook = false;
export function setBookMode(on: boolean): void {
    bookMode = on;
    document.body.classList.toggle("book-mode", on);
}
export function isBookMode(): boolean { return bookMode; }

/** 设置面板切布局档后原地重进当前场景（不重复结算电量） */
export function refreshCurrentScene(): void {
    if (!currentSceneKey) return;
    skipCostOnce = true;
    const root = renderedBookMode ? bookChoicesEl() : document.getElementById('choices');
    // bookMode may already have changed; retain the connected input even when
    // the new renderer's CSS has just hidden the previous surface.
    const input = root?.querySelector('input') as HTMLInputElement | null;
    const position = verticalReader?.position ?? bookRadio?.position;
    refreshState = { ...position, paused: position?.paused ?? false,
        complete: sceneReadComplete, draft: input?.value, inputOpen: !!input && !input.closest<HTMLElement>('.choice-input')?.hidden };
    requestedPageId = refreshState.unitId = position?.id ?? currentPageId ?? (lastPortraitPage?.storyId === pack().id && lastPortraitPage.sceneKey === currentSceneKey ? lastPortraitPage.pageId : undefined);
    presentationRefresh = true;
    void renderScene(currentSceneKey, sceneContext);
}

// ===== 云端同步（M3）：登录且选了孩子才生效；所有同步失败静默（离线/未登录照玩） =====
let runPath: string[] = [];       // 本轮选择路径（进 restartScene 重置）
let visitedSceneKeys: string[] = []; // 本轮真实场景 key 轨迹，给章后海报分支匹配用
let posterWait: MutationObserver | null = null;
let journal: SessionJournal<DialogueEv> | null = null;
const finishingJournals = new Map<SessionJournal<DialogueEv>, { path: string[]; ending: string }>();
type ResumePoint = { sceneKey: string; battery: number; path: string[]; pageId?: string; pageVersion?: number };
let resumePoint: ResumePoint | null = null;
let skipCostOnce = false; // 断点续玩跳场：保存的电量已是扣费后的，恢复时不再结算
let resumingScene = false;

/** 家长入口选中孩子后由 auth.ts 设置断点 */
export function setResumePoint(p: ResumePoint | null): void {
    resumePoint = p?{...p,sceneKey:pack().sceneAliases?.[p.sceneKey]??p.sceneKey}:null;
}

export function hasResumePoint(): boolean {
    return resumePoint !== null;
}

// ===== 如我所书（2026-08-19）：会话对话流收集 + 增量上报 =====
// 孩子的话 role=child（导出映射塔卡声线）；固定场景=beat、AI 生成=ai。
export interface DialogueEv { story_id: string; scene_key: string; role: string; text: string; type: string; }

let dialogueTimer: ReturnType<typeof setTimeout> | null = null;

/** 旅程日志抽屉订阅实时对话流（main.ts 注入） */
let onDialogue: ((evs: DialogueEv[]) => void) | null = null;
export function setDialogueListener(fn: ((evs: DialogueEv[]) => void) | null): void { onDialogue = fn; }

function collectDialogue(evs: DialogueEv[]): void {
    if (!evs.length) return;
    journal?.add(evs);
    if (onDialogue) onDialogue(evs);
    if (dialogueTimer) clearTimeout(dialogueTimer);
    dialogueTimer = setTimeout(() => void flushDialogueEvents().catch(() => {}), 800);
}

/** 冲刷对话流（防抖；结局前 await 确保成书数据完整） */
function flushDialogueEvents(): Promise<void> {
    if (dialogueTimer) { clearTimeout(dialogueTimer); dialogueTimer = null; }
    return journal?.flush() ?? Promise.resolve();
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingProgressSave: (() => Promise<void>) | null = null;
export function flushPendingProgress(): Promise<void> {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    const save = pendingProgressSave;
    pendingProgressSave = null;
    return save?.() ?? Promise.resolve();
}

// 「玩一半被删」降级（spec §6 核心场景）：家长在别处删了当前孩子档案 → 云端保存 404。
// 不打断当前故事（本地状态机本来就完整），回落游客态继续播放，仅提示一次。
let fellBackToGuest = false;
function fallbackToGuest(): void {
    if (!session.token || fellBackToGuest) return;
    fellBackToGuest = true;
    clearSession();
    showStatus(t("engine.child_changed"), 4500);
}

function scheduleProgressSave(sceneKey: string, pageId?: string): void {
    const version = pageId ? pack().version : undefined;
    const savedBattery = battery, savedPath = runPath.slice(), storyId = pack().id, childId = session.childId, token = session.token || '';
    // 本地镜像无条件写（书架角标 + 游客断点；按「故事 × 孩子」隔离）
    saveLocalProgress(storyId, { sceneKey, battery: savedBattery, path: savedPath, pageId, pageVersion: version });
    if (!session.token || !session.childId) {
        // 游客：静默上报进度事件（匿名记录，失败不阻塞；登录后由云端 800ms 防抖接管）
        reportAnonEvent({ story_id: pack().id, type: "progress", scene_key: sceneKey,
                          payload: { battery, path: runPath.slice() } });
        return;
    }
    if (saveTimer) clearTimeout(saveTimer);
    pendingProgressSave = () => api.saveProgress(childId!, storyId, sceneKey, savedBattery, savedPath, pageId, version, token).then(() => {}, (e) => {
            if (e instanceof ApiError && e.status === 404 && session.token === token && session.childId === childId) fallbackToGuest();
        });
    saveTimer = setTimeout(() => void flushPendingProgress(), 800);
}

function syncSessionStart(): void {
    // Each run retains its own event queue, including a delayed start request.
    void flushDialogueEvents().catch(() => {});
    journal = null;
    resetCodexHighlights(); // 记忆库：新一次游玩，关键词「首次出现高亮」追踪归零
    if (session.token && session.childId) {
        const token = session.token;
        const childId = session.childId, storyId = pack().id;
        const ageBand = currentAgeBand();
        journal = new SessionJournal(() => api.startSession(childId, storyId, token, ageBand).then(r => r.session_id),
            (id, events) => api.postEvents(id, events, token),
            (id, path, ending) => api.finishSession(id, path, ending, token));
        return;
    }
    // 游客：会话开始事件（匿名记录）。年龄随这次开场采样，不随之后切档案改写。
    const ageBand = currentAgeBand();
    reportAnonEvent({ story_id: pack().id, type: "session_start", scene_key: pack().restartScene, payload: { age_band: ageBand } });
}

function retryFinishingJournals(): void {
    for (const [run, snapshot] of finishingJournals) {
        void run.finish(snapshot.path, snapshot.ending).then(() => {
            finishingJournals.delete(run);
            setBadge('books', true);
        }).catch(() => {}); // retain for online/visibility retry; never finish without dialogue
    }
}
window.addEventListener('online', retryFinishingJournals);

/** Business completion happens once. Its network work owns the original run,
 * while progress is reset now, before a new run can write a newer checkpoint. */
function syncSessionFinish(ending: string): void {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } // 结局场景自身的延迟保存作废，由归位写取代
    pendingProgressSave = null;
    if (journal) {
        const run = journal;
        journal = null;
        finishingJournals.set(run, { path: runPath.slice(), ending });
        retryFinishingJournals();
    }
    // 进度归位到故事开头：下次「继续上次的故事」不会落在结局页
    if (session.token && session.childId) {
        api.saveProgress(session.childId, pack().id, pack().restartScene, 100, []).catch(() => {});
    } else {
        // 游客：会话结束事件（带完整路径与结局，匿名记录）
        reportAnonEvent({ story_id: pack().id, type: "session_end", scene_key: ending,
                          payload: { path: runPath.slice(), ending } });
    }
    saveLocalProgress(pack().id, { sceneKey: pack().restartScene, battery: 100, path: [], lastEnding: ending });
    resumePoint = null;
}

/** 首次交互补读需要读当前场景文本 */
export function getCurrentText(): string {
    return currentText;
}

/** 切语言后原地重渲用 */
export function getCurrentSceneKey(): string {
    return currentSceneKey;
}

/** 结局判定：setBattery（强制电量）或 ending:true（不动电量）——两者都触发会话收尾与「回到书架」 */
const isEnding = (scene: Scene): boolean => scene.setBattery != null || scene.ending === true;

// ===== 低龄自然停点（Task 15）=====
// 只计本次页面会话里「在故事内且页面可见」的时间；隐藏时暂停，回书架即停。
const REST_POINT_AFTER_MS: Record<string, number> = {
    "3-4": 5 * 60_000,
    "4-5": 8 * 60_000,
};
let storyPlayAccumMs = 0;
let storyPlayStartedAt: number | null = null;
let storyPlaying = false;
let restPointOffered = false;
let restPointEl: HTMLElement | null = null;

function beginStoryClock(): void {
    storyPlaying = true;
    if (storyPlayStartedAt === null && !document.hidden) storyPlayStartedAt = Date.now();
}

function pauseStoryClock(): void {
    if (storyPlayStartedAt === null) return;
    storyPlayAccumMs += Math.max(0, Date.now() - storyPlayStartedAt);
    storyPlayStartedAt = null;
}

function endStoryClock(): void {
    pauseStoryClock();
    storyPlaying = false;
}

function activeStoryMs(): number {
    return storyPlayAccumMs + (storyPlayStartedAt === null ? 0 : Math.max(0, Date.now() - storyPlayStartedAt));
}

document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseStoryClock();
    else if (storyPlaying) storyPlayStartedAt = Date.now();
});

function ensureRestPointOverlay(): HTMLElement {
    if (restPointEl) return restPointEl;
    const el = document.createElement("div");
    el.id = "rest-point";
    el.className = "rest-point-overlay";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "rest-point-line");
    el.innerHTML = `<div class="rest-point-panel">
        <p class="rest-point-line" id="rest-point-line"></p>
        <div class="rest-point-actions">
            <button type="button" class="choice-btn rest-continue"></button>
            <button type="button" class="choice-btn rest-tomorrow"></button>
        </div>
    </div>`;
    document.body.appendChild(el);
    restPointEl = el;
    return el;
}

function closeRestPoint(): void {
    if (!restPointEl || restPointEl.hidden) return;
    restPointEl.hidden = true;
    document.querySelector<HTMLElement>("#choices .choice-btn")?.focus();
}

/** 等当前旁白/选项朗读播完再提议；最多等 20 秒，避免媒体僵死拖住停点。 */
function offerRestPoint(generation: number): void {
    if (generation !== sceneGeneration || restPointOffered) return;
    const show = () => {
        if (generation !== sceneGeneration || restPointOffered) return;
        restPointOffered = true;
        stopSpeech();
        const el = ensureRestPointOverlay();
        const line = t("engine.rest_line");
        el.hidden = false;
        el.querySelector<HTMLElement>(".rest-point-line")!.textContent = line;
        const cont = el.querySelector<HTMLButtonElement>(".rest-continue")!;
        const tomorrow = el.querySelector<HTMLButtonElement>(".rest-tomorrow")!;
        cont.textContent = t("engine.continue");
        tomorrow.textContent = t("engine.rest_tomorrow");
        cont.onclick = closeRestPoint;
        tomorrow.onclick = () => { closeRestPoint(); exitToShelf(); };
        cont.focus();
        if (isSpeechEnabled()) playVoiceTapCue(line, () => { /* 收尾句只读，不导航 */ });
    };
    if (sceneAudioIdle()) { show(); return; }
    const startedAt = Date.now();
    const timer = setInterval(() => {
        if (generation !== sceneGeneration) { clearInterval(timer); return; }
        if (sceneAudioIdle() || Date.now() - startedAt > 20_000) { clearInterval(timer); show(); }
    }, 250);
}

// 结局场景的「回到书架」按钮：由 main.ts 注入（书架是壳层概念，引擎只留钩子）
let shelfReturn: (() => void) | null = null;
export function setShelfReturn(fn: (() => void) | null): void { shelfReturn = fn; }

// 结局场景的「下一章」主行动按钮（2026-10-07 章节衔接，spec: docs/superpowers/specs/2026-10-07-chapter-flow-and-shelf-journey.md）：
// main.ts boot 时注入一次取值函数，引擎渲染结局选项时才求值——标题语言、当前 pack、索引缺失都在调用时决定，
// 中英切换/异包跳转零额外接线。返回 null（末章/索引缺失）则不渲染。
export interface NextChapterAction {
    id: string;    // 下一章包 id（仅供埋点 payload）
    title: string; // 当前语言标题（展示用）
    cover: string; // 封面完整路径（stories/<id>/cover.jpg，boot 已预载）
    go(): void;    // 壳层导航（内部走 pickStory）
}
let nextChapter: (() => NextChapterAction | null) | null = null;
export function setNextChapter(fn: (() => NextChapterAction | null) | null): void { nextChapter = fn; }

// 选项/ hotspot 统一点选入口：禁用全部可点元素（防双击重复生成）后跳场
function navChoice(next: string, ctx?: GenCtx): void {
    markAgeGuideUsed();
    clearChoiceHighlight(); // 点选瞬间退去，不依赖 renderScene 内部的 stopSpeech 时序
    document.querySelectorAll<HTMLButtonElement>(".choice-btn, .hotspot").forEach(b => (b.disabled = true));
    void renderScene(next, ctx);
}

/** 自由输入两拍（stage 抽屉场景，2026-11-08；对齐 1335b6e「承接文本先播完、再挂玩法」的既有先例）：
 *  AI 回复作为独立一拍呈现——正文进玻璃面板叙事槽（reply-beat：按可用空间分页），TTS 朗读，
 *  点按空白可跳过。自然播完才自动进入下一幕（done → 调用方 render(nextKey)，下一幕用自己的
 *  文本）；静音/朗读失败不自动推进——回复留在正文位置，可重播、点按跳过或点 hotspot 自选方向。
 *  代际保护：任何导航（renderScene → cancelScenePresentation → sceneGeneration++）使 done 失效，
 *  晚到/被打断的回复不得导航（与 9a99708 取消语义同一保护）。 */
const replyBeatLifetimes = new WeakMap<GameShell, AbortController>();
function playReplyBeat(shell: GameShell, sceneKey: string, text: string, done: () => void,
                       responseLang?: "zh" | "en", pcm?: PcmPreconnect | null, acts?: StoryAct[]): void {
    replyBeatLifetimes.get(shell)?.abort();
    const lifetime = new AbortController();
    replyBeatLifetimes.set(shell, lifetime);
    shell.root.addEventListener('game-shell:destroy', () => lifetime.abort(), { once: true, signal: lifetime.signal });
    const generation = sceneGeneration;
    const finish = () => {
        if (lifetime.signal.aborted || generation !== sceneGeneration) return;
        lifetime.abort();
        done();
    };
    // 如我所书：AI 承接文本按其他章回复同例入流（type=ai）——两拍不再经 renderScene 的 ctx.generated。
    const segs = parseTextSegs(text, undefined, responseLang);
    collectDialogue(segs.map(s => ({ story_id: pack().id, scene_key: sceneKey, role: s.who, text: s.text, type: "ai" })));
    shell.slot('narrative').classList.add('reply-beat');
    stopSpeech(); // 回复接管音频：正文/选项朗读让位
    const narration = mountGameNarration(shell, { text } as Scene, sceneKey, { reply: text, complete: finish, responseLang, pcm, acts });
    lifetime.signal.addEventListener('abort', () => narration.dispose(), {once:true});
    // 只有画布本身的空白可跳过。正文、滚动条、演员和操作控件都保留自己的语义。
    shell.root.addEventListener('click', e => {
        if (e.target !== shell.canvas) return;
        stopSpeech(); // 终止在途回复朗读（playSpeechCues 以 cancelled 结算，不重复推进）
        finish();
    }, { signal: lifetime.signal });

}

/** 塔卡本体手势层（轻戳 / 拖拽 / 长按对讲）的唯一挂载点。
 *  回复沿用现有呈现：舞台走 replyBeat 原地成拍；阅读面走一次 presentationOnly
 *  原地重渲（不扣电、不重跑序章前奏、不重复解锁成就），正文与 TTS 由既有链路负责。 */
function ensureTakaGestures(): void {
    if (takaGestures) return;
    const el = document.getElementById("taka-figure");
    if (!el) return;
    takaGestures = mountTakaGestures(el, {
        active: () => !!currentSceneKey,
        speak: text => speakStory(text),
        onTap: () => {
            if (!uiV2Enabled() || !replayCurrentNarration()) return false;
            pulseReplayFeedback(el);
            pulseReplayFeedback(activeCaptionCard());
            return true;
        },
        showError: error => showStatus(generationError(error), 4500),
        recordQuestion: text => collectDialogue([{ story_id: pack().id, scene_key: currentSceneKey,
            role: "child", text, type: "freeinput" }]),
        presentAnswer: answer => {
            const shell = gameShell();
            if (shell) {
                playReplyBeat(shell, currentSceneKey, answer.text, () => {}, answer.lang, answer.pcm, answer.acts);
            } else {
                skipCostOnce = true;
                presentationRefresh = true;
                refreshState = { unitId: currentPageId, paused: false, complete: false, inputOpen: false };
                sceneContext = { custom: true, generated: answer.text, responseLang: answer.lang, pcm: answer.pcm, acts: answer.acts };
                const segs = parseTextSegs(answer.text, undefined, answer.lang);
                collectDialogue(segs.map(s => ({ story_id: pack().id, scene_key: currentSceneKey,
                    role: s.who, text: s.text, type: "ai" })));
                void renderScene(currentSceneKey, sceneContext);
            }
            if (answer.reaction) consumeTakaReaction(answer.reaction, { storyId: pack().id, sceneKey: currentSceneKey });
        },
    });
}

// 选项呈现：VN 挂 #choices；绘本挂右页 .book-choices + 左页 hotspot 物化；Game Mode 挂 game-actions
/* UX-06（P2-5）：「从头开始」落点——沿作者开场路线走到第一个需要孩子参与的场景：
 * 线性开场只走一步（第二场景，ch02-04 的 prologue.next）；唯一「继续」选项链跟随到链尾
 * （ch05: a→b→b-naming）。故事包数据只读不改；有分支/玩法/自由输入即停。 */
function startOverRoute(from: string): string {
    const first = pack().scenes[from];
    if (!first) return from;
    if (!(first.choices || []).length) return first.freeInput ? from : (first.next ?? from);
    let key = from;
    for (let depth = 0; depth < 8; depth++) {
        const sc = pack().scenes[key];
        if (!sc) break;
        const choices = sc.choices || [];
        if (choices.length !== 1 || sc.mechanic || sc.freeInput
            || choices[0].text.trim() !== t("engine.continue")) break;
        key = choices[0].next;
    }
    return key;
}

function activeCaptionCard(): HTMLElement | null {
    if (renderedRadioBook) {
        return document.querySelector<HTMLElement>('.spread.book-radio:not(.turned) .book-radio-caption');
    }
    return document.getElementById('story-text');
}

function replayCurrentNarration(): boolean {
    if (gameShell() || !currentSceneKey) return false;
    if (renderedRadioBook && bookRadio) {
        bookRadio.replayCurrent();
        return true;
    }
    if (portraitReplayFn) {
        portraitReplayFn();
        return true;
    }
    const scene = pack().scenes[currentSceneKey];
    if (scene && !scene.mechanic && currentText) {
        speakStory(currentText, scene.isSpecialListen ? 0.55 : undefined, scene.voiceOverrides);
        return true;
    }
    return false;
}

function ensureStoryTextClick(): void {
    if (!uiV2Enabled() || storyTextClickWired) return;
    const storyBox = document.getElementById('story-text');
    if (!storyBox) return;
    storyTextClickWired = true;
    storyBox.addEventListener('click', (e) => {
        if (isTyping()) return;
        if ((e.target as Element | null)?.closest('.codex-link, a, button')) return;
        if (storyBox.dataset.advanceReady === '1') {
            e.stopPropagation();
            triggerCardAdvance();
            return;
        }
        if (replayCurrentNarration()) {
            e.stopPropagation();
            pulseReplayFeedback(storyBox);
        }
    });
    storyBox.addEventListener('keydown', (e) => {
        if (storyBox.dataset.advanceReady !== '1') return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            triggerCardAdvance();
        }
    });
}

function mountChoices(scene: Scene, sceneKey: string, options?: { deferSpeech?: boolean; preserveTransport?: boolean }): void {
    clearCardAdvance();
    clearToonChoices();
    const box = choicesSurface();
    if (options?.preserveTransport) {
        // A5：已听过场景的早挂选项必须保留传输键（上一句/下一句/暂停），直到本次旁白自然完成。
        box.querySelectorAll<HTMLElement>(":scope > :not(.reader-transport)").forEach(el => el.remove());
    } else {
        box.innerHTML = "";
    }
    // 暖纸新版：选项与自由输入统一进右栏底部 .book-action-panel，不物化左页 hotspot
    const radioBook = bookMode && renderedRadioBook;
    const reader = radioBook ? bookRadio : null;
    const afterNarration = (action: () => void) => reader ? reader.afterNarration(action) : action();
    // 绘本模式：有 hotspot 物化声明的选项不重复出气泡按钮。
    // 舞台上永远物化（hotspotIdx 全量）；收音机阅读器保持原样：不物化 hotspot，只保留右栏选项。
    const onStage = !!gameShell();
    const use3DChoices = uiV3ToonEnabled()
        && document.body.classList.contains('ui-v3-toon-webgl')
        && !onStage && (!bookMode || radioBook) && !scene.mechanic;
    const toonChoiceItems: ToonChoiceItem[] = [];
    const hotspotByChoice = new Map((scene.book?.hotspots || []).map(h => [h.choice, h]));
    const hotspotIdx = new Set(
        onStage ? (scene.book?.hotspots || []).map(h => h.choice)
        : bookMode && !radioBook && !uiV2Enabled() ? (scene.book?.hotspots || []).map(h => h.choice)
        : [],
    );
    // 断点续玩：开场场景且存在云端断点时，首位提供「接着听」（UX-06：主按钮）；
    // 页级断点（pageId）即使落在开场场景也提供续玩入口。
    // UX-06：记录本场景是否真的挂载了续玩按钮——「从头开始」改述只随真实挂载出现，不只看 resumePoint。
    const resumeMounted = sceneKey === pack().startScene && !!resumePoint
        && (resumePoint.sceneKey !== pack().startScene || !!resumePoint.pageId);
    if (resumeMounted) {
        const rp = resumePoint!;
        const runResume = () => {
            box.querySelectorAll("button").forEach(b => (b as HTMLButtonElement).disabled = true);
            clearToonChoices();
            resumePoint = null;
            battery = rp.battery;
            updateBatteryHUD();
            runPath = rp.path.slice();
            requestedPageId = rp.pageVersion === pack().version ? rp.pageId : undefined;
            skipCostOnce = true; // 恢复的是「已进入该场景」的状态，不再扣费
            resumingScene = true;
            syncSessionStart(); // 续玩也计一次新会话
            renderScene(rp.sceneKey); // 不带 ctx：恢复的路径不再追加
        };
        if (use3DChoices) {
            toonChoiceItems.push({
                id: `${sceneKey}:resume`,
                choiceIndex: -1,
                label: t("engine.resume"),
                icon: "ear",
                kind: "bubble",
                onSelect: runResume,
            });
        } else {
            const btn = document.createElement("button");
            btn.className = "choice-btn";
            btn.dataset.variant = "primary";
            if (uiV2Enabled()) {
                btn.classList.add("age-choice-picture");
                const label = document.createElement("span");
                label.className = "age-choice-label";
                label.textContent = t("engine.resume");
                btn.append(createChoiceStickerSlot(pack().id, sceneKey, 0, "ear"), label);
                btn.setAttribute("aria-label", t("engine.resume"));
            } else {
                btn.innerText = t("engine.resume");
            }
            btn.onclick = (e) => {
                e.stopPropagation();
                runResume();
            };
            box.appendChild(btn);
        }
    }
    // 结局场景「下一章」主行动（D1.2：排在包自带「重新开始故事」之前——3-6 岁只看第一个大按钮）；
    // 末章/索引缺失时 nextChapter() 返回 null，不渲染（UI 与现状一致）。
    // 被动结局（depletedScene）不加特判：判定统一走 isEnding，与「回到书架」同条件。
    if (isEnding(scene) && nextChapter) {
        const act = nextChapter();
        if (act) {
            const btn = document.createElement("button");
            btn.className = "choice-btn next-chapter";
            const img = document.createElement("img");
            img.className = "nc-cover";
            img.src = act.cover;
            img.alt = "";
            const label = document.createElement("span");
            label.textContent = t("engine.next_chapter", { title: act.title });
            btn.append(img, label);
            if (onStage) {
                btn.setAttribute('aria-label', label.textContent!);
                label.className = 'nc-copy';
                const eyebrow = document.createElement('small');
                eyebrow.textContent = lang === 'en' ? 'Next chapter' : '下一章';
                const title = document.createElement('strong');
                title.textContent = act.title;
                label.replaceChildren(eyebrow, title);
                const arrow = document.createElement('span');
                arrow.className = 'nc-arrow';
                arrow.setAttribute('aria-hidden', 'true');
                arrow.textContent = '→';
                btn.append(arrow);
            }
            btn.onclick = (e) => {
                e.stopPropagation();
                box.querySelectorAll("button").forEach(b => (b as HTMLButtonElement).disabled = true); // 防双击（pickStory 无幂等保护）
                stopSpeech();
                stopWind();
                reportEvent({ type: "chapter_next_click", scene_key: currentSceneKey, payload: { to: act.id } });
                act.go(); // 复用 pickStory 通道：闪屏「故事加载模式」/manifest/预载/断点种子全套自带
            };
            box.appendChild(btn);
        }
    }
    const choices = scene.choices || [];
    const childOff = selectedChild()?.prefs?.ai_enabled === false;
    const fiAllowed = !!(scene.freeInput && loadSettings().enabled && !childOff);
    const isPureContinueLabel = (txt: string): boolean => {
        const normalized = txt.trim().toLowerCase();
        return normalized === t("engine.continue").trim().toLowerCase()
            || normalized === "继续"
            || normalized === "continue"
            || normalized === "开始故事"
            || normalized === "start the story"
            || normalized === "start story";
    };
    const canCollapseToCardAdvance = uiV2Enabled()
        && !onStage
        && (!bookMode || radioBook)
        && !resumeMounted
        && !isEnding(scene)
        && !fiAllowed
        && !scene.freeInput
        && !scene.mechanic
        && !scene.isSpecialListen;
    const cardHost = canCollapseToCardAdvance ? activeCaptionCard() : null;
    const singleLinearAdvance = !!cardHost && !!scene.next && choices.length === 0;
    const singleChoiceAdvance = !!cardHost
        && choices.length === 1
        && !(scene.book?.hotspots?.length)
        && isPureContinueLabel(choices[0].text);
    const collapseSingleAdvance = singleLinearAdvance || singleChoiceAdvance;
    const mountCollapsedAdvance = (label: string, run: () => void) => {
        if (!cardHost) return;
        setCardAdvance(cardHost, label, run);
        const fallback = document.createElement("button");
        fallback.type = "button";
        fallback.className = "choice-btn continue-action ui-v2-sr-only";
        fallback.textContent = label;
        fallback.setAttribute("aria-label", label);
        fallback.onclick = (e) => {
            e.stopPropagation();
            triggerCardAdvance();
        };
        box.appendChild(fallback);
    };
    if (singleChoiceAdvance) {
        const c = choices[0];
        const presentation = resolveChoicePresentation(c, currentAgeBand());
        mountCollapsedAdvance(presentation.label || c.text, () => {
            navChoice(c.next, { prevText: currentText, choiceText: c.text });
        });
    } else {
        choices.forEach((c, i) => {
            if (hotspotIdx.has(i)) return; // 已物化为左页 hotspot
            const startOver = resumeMounted && choices.length === 1
                && c.text.trim() === t("engine.continue");
            const presentation = resolveChoicePresentation(c, currentAgeBand());
            const labelText = startOver ? t("engine.start_over") : presentation.label;
            const runChoice = () => {
                clearToonChoices();
                navChoice(startOver ? startOverRoute(sceneKey) : c.next, { prevText: currentText, choiceText: c.text });
            };
            if (use3DChoices) {
                const hs = hotspotByChoice.get(i);
                const actorName = hs?.actor ?? '';
                const isProp = !!hs || /swim-up|coral|green|screen|door|sun|light/i.test(`${presentation.icon} ${actorName}`) || /上去|游上去|珊瑚|绿灯|屏幕|关着的门/.test(labelText);
                toonChoiceItems.push({
                    id: `${sceneKey}:choice:${i}`,
                    choiceIndex: i,
                    label: labelText,
                    icon: presentation.icon || '',
                    kind: isProp ? 'prop' : 'bubble',
                    actor: hs?.actor,
                    hotspotX: hs?.x,
                    hotspotY: hs?.y,
                    onSelect: runChoice,
                });
                return;
            }
            const btn = document.createElement("button");
            btn.className = "choice-btn";
            btn.dataset.choiceIndex = String(i); // 选项朗读高亮的唯一映射（只标故事选项）
            // UX-06（P2-5）：开场有续玩且唯一作者选项就是「继续」时，改述为「从头开始」（次级）——
            // 落点沿作者路线走到第一个需要孩子参与的场景（唯一「继续」链尾），故事包原文/next 不改。
            // 多选项开场不改写作者选项；无续玩保持原文案。
            btn.classList.add(`age-choice-${presentation.style}`);
            const labelEl = document.createElement("span");
            labelEl.className = "age-choice-label";
            if (uiV2Enabled()) {
                btn.append(createChoiceStickerSlot(pack().id, sceneKey, i, presentation.icon), labelEl);
            } else {
                btn.innerHTML = presentation.style === "text"
                    ? '<span class="age-choice-label"></span>'
                    : `${ageChoiceIcon(presentation.icon)}<span class="age-choice-label"></span>`;
            }
            const labelTarget = btn.querySelector<HTMLElement>(".age-choice-label")!;
            labelTarget.textContent = labelText;
            btn.setAttribute("aria-label", labelText);
            // 选项注音（2026-10-30）：竖屏舞台上使用包里已审核的标注；未标注/未审核/非竖屏一律裸文本。
            // aria-label 保持裸文案——<rt> 拼音会进 accessible name，污染读屏与测试的角色名查询
            if (portraitActive && presentation.label === c.text) {
                if (!startOver) applyRuby(labelTarget, presentation.label, c.pinyin, `choice/${sceneKey}/${i}`);
            }
            // stopPropagation：choices 在 dialog 内，阻止冒泡触发打字机补完
            btn.onclick = (e) => {
                e.stopPropagation();
                runChoice();
            };
            box.appendChild(btn);
        });
    }
    // 线性场景（有 next 无 choices 且非自由输入场景）：「继续」导航按钮。
    // UX-06：开场有续玩时改述「从头开始」（次级），落作者路线第二场景（scene.next）。
    if (scene.next && !choices.length && !scene.freeInput) {
        if (singleLinearAdvance) {
            mountCollapsedAdvance(t("engine.continue"), () => {
                renderScene(scene.next!, { prevText: currentText });
            });
        } else if (use3DChoices) {
            toonChoiceItems.push({
                id: `${sceneKey}:start-over`,
                choiceIndex: 0,
                label: resumeMounted ? t("engine.start_over") : t("engine.continue"),
                icon: "book-star",
                kind: "bubble",
                onSelect: () => {
                    clearToonChoices();
                    renderScene(scene.next!, { prevText: currentText });
                },
            });
        } else {
            const btn = document.createElement("button");
            btn.className = "choice-btn";
            btn.classList.add("continue-action");
            btn.textContent = resumeMounted ? t("engine.start_over") : t("engine.continue");
            if (!resumeMounted) btn.insertAdjacentHTML("beforeend", uiIcon("play"));
            btn.setAttribute("aria-label", btn.textContent);
            btn.onclick = (e) => {
                e.stopPropagation();
                btn.disabled = true;
                renderScene(scene.next!, { prevText: currentText });
            };
            box.appendChild(btn);
        }
    }
    if (use3DChoices && toonChoiceItems.length) {
        setToonChoices(toonChoiceItems);
    }
    document.body.classList.toggle('ui-v3-3d-choices', use3DChoices && toonChoiceItems.length > 0);
    // P0-2（spec §5.3）：专属自由输入场景（无预设选项）在语音不可用、或家长关掉「允许自由发挥」
    // （本机开关 / 该孩子档案 ai_enabled=false，此时自由输入不会挂载）时给出已定稿出口——
    // 走作者已有 freeInputNext / next 主线（零生成调用），保证总有主线出口；
    // 自由输入真正可用且语音可用时保留自由表达，不加按钮。
    const voiceCapability: VoiceCapability = voiceCapable();
    if (scene.freeInput && !choices.length &&
        (!fiAllowed || voiceCapability === 'unsupported' || voiceCapability === 'denied') &&
        (scene.freeInputNext || scene.next)) {
        const goFallback = () => {
            clearToonChoices();
            navChoice(scene.freeInputNext || scene.next!, { prevText: currentText });
        };
        if (use3DChoices) {
            setCardAdvance(activeCaptionCard(), t("engine.continue"), goFallback);
        } else {
            const btn = document.createElement("button");
            btn.className = "choice-btn";
            btn.classList.add("continue-action");
            btn.textContent = t("engine.continue");
            btn.insertAdjacentHTML("beforeend", uiIcon("play"));
            btn.onclick = (e) => {
                e.stopPropagation();
                btn.disabled = true;
                goFallback();
            };
            box.appendChild(btn);
        }
    }
    // 悬浮钮默认隐藏；有 freeInput 且条件允许时由 mountFreeInput 显示
    cleanupFreeInput(); // 清掉上一场景的引导气泡/兜底计时器（防串场景）
    document.getElementById("mic-fab")!.hidden = true;
    // 选项 C 渲染条件：本机开关开 + 家长后台未关该孩子自由发挥；游客也可用（2026-08-20 展示 AI 能力）
    if (fiAllowed) {
        const shell = gameShell();
        box.appendChild(mountFreeInput(scene, box, {
            bookMode: bookMode && !radioBook, sceneKey: currentSceneKey, currentText,
            afterNarration,
            restoreFigure: () => setFigureState(eyeOf(scene)),
            recordInput: shell ? text => collectDialogue([{ story_id: pack().id, scene_key: currentSceneKey,
                role: 'child', text, type: 'freeinput' }]) : undefined,
            drawer: shell ? {
                open: (content, options) => shell.openDrawer(content, options),
                close: () => shell.closeDrawer(),
            } : undefined,
            // 两拍交接（stage 抽屉场景）：回复先在当前场景独立成拍，播完再推进（playReplyBeat）。
            replyBeat: shell ? (text, done, responseLang, pcm, acts) => playReplyBeat(shell, currentSceneKey, text, done, responseLang, pcm, acts) : undefined,
            render: (key, ctx, stay) => { if (stay) skipCostOnce = true; void renderScene(key, ctx); },
        }));
    }
    // 结局场景：追加「回到书架」
    if (isEnding(scene) && shelfReturn) {
        const btn = document.createElement("button");
        btn.className = "choice-btn ending-shelf-btn";
        if (onStage) btn.classList.add('game-shelf');
        btn.innerText = t("engine.back_shelf");
        btn.onclick = (e) => {
            e.stopPropagation();
            stopSpeech();
            stopWind();
            clearSceneAnchor();
            takaGestures?.abort();
            cleanupFreeInput();
            endStoryClock();
            disposePortraitStage(); // 与 exitToShelf 同责：结局按钮直接回书架也要拆竖屏舞台
            cleanupMechanic(); // 交互舞台的 game-shell 同责销毁（destroyGameShell 幂等）
            document.body.classList.remove("portrait-reader");
            portraitActive = false;
            shelfReturn!();
        };
        box.appendChild(btn);
    }
    // 绘本：物化选项上左页（打字播完才出现，与气泡按钮同步）；
    // 第二参=freeInput 且本机语音可用时追加话筒 hotspot（2026-09-28 发现率优化，引擎内置件不进包数据）
    // 暖纸新版的选项/语音入口都在右栏行动区，左页不再重复 hotspot。
    // 舞台上 hotspot 已由 renderSceneInteractionStage 物化进 game-canvas，这里不重复渲染。
    // 3.0 Step 1：暂时隐藏/跳过悬浮在半空的“白色药丸”热点按钮（后续 Step 2 替换为 3D 可点击物体/思考泡泡）
    if (bookMode && (!radioBook || (uiV2Enabled() && !uiV3ToonEnabled())) && !onStage) renderHotspots(scene, fiAllowed && (voiceCapability === 'available' || voiceCapability === 'service-error'));
    if (uiV2Enabled() && !uiV3ToonEnabled() && portraitActive && portraitStage && !onStage && !scene.mechanic && !collapseSingleAdvance) {
        portraitStage.renderChoiceHotspots(scene, (_idx, next, text) => {
            clearChoiceHighlight();
            navChoice(next, { prevText: currentText, choiceText: text });
        });
    } else {
        portraitStage?.clearChoiceHotspots();
    }
    // 收音机每句单独建链；选项不能接到当前句尾，必须等整段正文结束。
    // A5：已听过场景早挂选项时，选项朗读必须等到本次旁白 complete 后，不能随挂载立即追加。
    const readChoices = () => speakChoices((scene.choices || []).map(c => ({
        text: c.text,
        spokenText: resolveChoicePresentation(c, currentAgeBand()).spokenText,
    })), scene.freeInput);
    if (!collapseSingleAdvance) {
        if (options?.deferSpeech) {
            pendingChoiceSpeech = { generation: sceneGeneration, run: readChoices };
        } else {
            afterNarration(readChoices);
        }
    }
    // 舞台上选项/继续/结局行动落进 game-actions 会改变 HUD 高度：通知 game-shell 重新 contain 画幅。
    if (gameShell()) window.dispatchEvent(new Event('resize'));
    if (refreshState?.draft !== undefined) {
        const input = box.querySelector<HTMLInputElement>('.choice-input input');
        if (input) { input.value = refreshState.draft; const row=input.closest<HTMLElement>('.choice-input'); if(row)row.hidden=!refreshState.inputOpen; }
        refreshState = null;
    }
}

function runListenBar(scene: Scene): void {
    // 3.0 模式：彻底移除旧进度条与小灰字，改为手绘文字框微光呼吸；
    // 聆听期间可随时点击手绘文字框（右下呼吸小箭头）手动推进，4 秒聆听结束也会自动平滑推进，绝不卡死。
    if (uiV3ToonEnabled()) {
        const card = activeCaptionCard();
        const label = scene.listenLabel || t("engine.listen_fallback");
        const listenGen = sceneGeneration;
        let advanced = false;
        const advance = () => {
            if (advanced || listenGen !== sceneGeneration) return;
            advanced = true;
            if (listenTimer) { clearInterval(listenTimer); listenTimer = null; }
            card?.classList.remove("ui-v3-listening");
            if (scene.next) {
                renderScene(scene.next, { prevText: currentText, choiceText: t("engine.listen_done_choice") });
            }
        };
        card?.classList.add("ui-v3-listening");
        setCardAdvance(card, label, advance);
        let p = 0;
        listenTimer = setInterval(() => {
            if (overlayHolds.active || document.hidden) return;
            p += 2;
            if (p >= 100) advance();
        }, 80);
        return;
    }

    const bar = document.getElementById("listen-bar")!;
    const fill = document.getElementById("progress-fill")!;
    bar.style.display = "flex";
    fill.style.width = "0%";
    let p = 0;
    listenTimer = setInterval(() => {
        if (overlayHolds.active || document.hidden) return;
        fill.style.width = (p += 2) + "%";
        if (p >= 100) {
            if (listenTimer) clearInterval(listenTimer);
            listenTimer = null;
            const label = scene.listenLabel || t("engine.listen_fallback");
            const btn = document.createElement("button");
            btn.className = "choice-btn";
            btn.textContent = label;
            if (portraitActive) {
                applyRuby(btn, label, scene.listenLabelPinyin, `listen/${currentSceneKey}`);
                btn.setAttribute("aria-label", label + "..."); // 同选项：<rt> 不进 accessible name；省略号与旧行为一致
            }
            btn.append("...");
            btn.onclick = (e) => {
                e.stopPropagation();
                btn.disabled = true;
                renderScene(scene.next!, { prevText: currentText, choiceText: t("engine.listen_done_choice") });
            };
            const box = bookMode ? bookChoicesEl() : document.getElementById("choices")!;
            box.innerHTML = "";
            box.appendChild(btn);
            if (bookRadio) bookRadio.afterNarration(() => speakChoices([{ text: label }]));
            else speakChoices([{ text: label }]);
        }
    }, 80);
}

/** 设置面板「保存并返回书架」：冲刷云端防抖 + 清理语音/计时器 + 回书架。
 *  进度本来就连场景即存（本地即时 / 云端 800ms 防抖），这里补的是最后一哩的确定性。 */
export function exitToShelf(): void {
    posterWait?.disconnect();
    posterWait = null;
    closeChapterPoster();
    endStoryClock();
    void flushPendingProgress();
    cancelScenePresentation();
    scenePcm?.close();
    scenePcm = null;
    stopWind(); // 先清风声恢复标记，再中止在途录音，避免释放静音时风声在书架复活
    clearSceneAnchor();
    takaGestures?.abort();
    cleanupFreeInput();
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    // 同一本书从书架重新打开时不会重拉云端，保留本次退出的续玩点。
    // 结局已由 syncSessionFinish 归位，不能再把结局场景覆盖回云端；
    // 分页结局例外：结局收尾挂在末页 complete 上，读到一半退出仍算断点（页级续玩）。
    const scene = pack().scenes[currentSceneKey];
    const resumable = scene && (!isEnding(scene) || verticalEndingPending);
    const pendingResume = currentSceneKey === pack().startScene && resumePoint;
    const anchor = currentPageId ?? (lastPortraitPage?.storyId===pack().id && lastPortraitPage.sceneKey===currentSceneKey ? lastPortraitPage.pageId : undefined);
    resumePoint = resumable ? pendingResume || { sceneKey: currentSceneKey, battery, path: runPath.slice(), pageId: anchor, pageVersion: anchor ? pack().version : undefined } : null;
    if (resumable && session.token && session.childId) {
        api.saveProgress(session.childId, pack().id, resumePoint!.sceneKey, resumePoint!.battery, resumePoint!.path, resumePoint!.pageId, resumePoint!.pageVersion).catch(() => {});
    }
    stopTyping();
    if (listenTimer) { clearInterval(listenTimer); listenTimer = null; }
    stopSpeech();
    stopWind();
    parkChromeVN(); // 立绘/聆听条可能挂在绘本页里，先归位再清（clearBookStage 的前置要求，同 setBookMode 惯例）
    clearBookStage(); // 绘本：清计时器并整体清空 spread（P0-1：退出残留的旧页会让二次进入出现双「继续上次的故事」；ensureSpreads 重建）
    cleanupMechanic();
    sceneSounds?.cleanup();sceneSounds=null; // 玩法组件：还原立绘/卸监听（从收集等玩法页退出书架）
    disposePortraitStage(); // 竖屏舞台只在故事内常驻；回书架即拆（body 类一并摘）
    document.body.classList.remove("portrait-reader");
    setUiV2ReaderActive(false);
    clearToonChoices();
    portraitActive = false;
    verticalEndingPending = false;
    if (shelfReturn) shelfReturn();
}

function chapterPosterId(storyId: string): string {
    const match = storyId.match(/ch0\d/);
    return match ? match[0] : storyId;
}

function openEndingChapterPoster(endingKey: string): void {
    posterWait?.disconnect();
    posterWait = null;
    if (document.querySelector(".ach-reveal")) {
        posterWait = new MutationObserver(() => {
            if (document.querySelector(".ach-reveal")) return;
            posterWait?.disconnect();
            posterWait = null;
            if (currentSceneKey === endingKey) mountEndingChapterPoster(endingKey);
        });
        posterWait.observe(document.body, { childList: true, subtree: true });
        return;
    }
    mountEndingChapterPoster(endingKey);
}

function mountEndingChapterPoster(endingKey: string): void {
    const story = pack();
    const language = lang === "en" ? "en" : "zh";
    const copy = posterCopy(language);
    const chapterId = chapterPosterId(story.id);
    const lastChoice = runPath[runPath.length - 1] || story.title;
    const childName = selectedChild()?.nickname || copy.a_child;
    const cover = story.cover
        ? (story.cover.includes("/") ? story.cover : story.baseUrl + story.cover)
        : undefined;
    let data: ComicPosterData = {
        chapterId,
        chapterNo: chapterId,
        chapterTitle: story.title,
        heroLabel: story.title,
        heroImage: cover,
        heroHint: story.title,
        childName,
        naming: lastChoice,
        choice: lastChoice,
        doodleCaption: "",
        doodleSvg: "",
        panels: [],
        codex: [],
        englishWords: [],
        takaNote: story.summary || lastChoice,
        siteHost: "takatales.com",
        lang: language,
    };
    const comicEnding = endingKey === "ending_a" || endingKey === "ending_b" || endingKey === story.depletedScene;
    if (story.id.startsWith("ch01") && comicEnding) {
        const endingId: Ch01EndingId = endingKey === "ending_a" ? "ending_a" : "ending_b";
        data = applyCh01ComicVariant(data, visitedSceneKeys, endingId, language);
    }
    const posterRatio = window.matchMedia("(max-width: 699px)").matches ? "9:16" : "3:4";
    const posterLayout = data.comicImageUrl ? "comic" : "cover";
    const posterOverlay = openChapterPoster(data, { ratio: posterRatio, layout: posterLayout });
    attachChapterPosterSave(posterOverlay, data, { ratio: posterRatio, layout: posterLayout });
}

export async function renderScene(key: string, ctx?: GenCtx): Promise<void> {
    key=pack().sceneAliases?.[key]??key;
    const original = pack().scenes[key];
    if (!original) return;
    const generatedSourcePageId = ctx?.generated && key === currentSceneKey
        ? currentPageId ?? (lastPortraitPage?.storyId === pack().id && lastPortraitPage.sceneKey === key ? lastPortraitPage.pageId : undefined)
        : undefined;
    const scene={...original,text:resolveStoryText(original.text)};
    setUiV2ReaderActive(true);
    renderedBookMode = bookMode;
    const presentationOnly = presentationRefresh;
    presentationRefresh = false;
    choiceRevealed = false;
    if (!presentationOnly) beginStoryClock();
    const restBand = currentAgeBand();
    const restThreshold = REST_POINT_AFTER_MS[restBand];
    const restDue = !presentationOnly && scene.restPoint === true && !restPointOffered
        && restThreshold != null && activeStoryMs() >= restThreshold;
    if (!presentationOnly) {
        // 上一个 reply 的预连接：新场景不继承，未消费立即关闭（已消费的 close 是空操作）
        scenePcm?.close();
        scenePcm = ctx?.pcm ?? null;
        sceneContext = ctx; sceneReadComplete = false; mechanicStarted = false; refreshState = null;
    }
    const restored = presentationOnly ? refreshState : null;
    const resuming = resumingScene;resumingScene = false;
    cancelScenePresentation(presentationOnly);
    renderedRadioBook = false;
    const generation = sceneGeneration;
    cleanupFreeInput();
    // Choosing the opening again starts a fresh run; the explicit Resume button
    // clears resumePoint itself and deliberately preserves mechanic checkpoints.
    if (ctx && currentSceneKey === pack().startScene && resumePoint) {
        resumePoint = null;
        clearStoryState();
    }
    currentSceneKey = key;
    currentPageId = undefined;
    if (listenTimer) { clearInterval(listenTimer); listenTimer = null; }
    // 玩法场景（mechanic）：卸载上一场景的玩法组件（还原立绘/卸监听/摘布局类；无玩法时为空操作）
    cleanupMechanic();
    sceneSounds?.cleanup();sceneSounds=null;

    // --- 电量结算：先扣后回，太阳救不了已经耗尽的电量；续玩跳场跳过 ---
    if (key === pack().restartScene && !presentationOnly && !resuming) { // refresh/resume are not new runs
        battery = 100;
        if(!resumePoint)clearStoryState();
        runPath = [];
        visitedSceneKeys = [];
        if (!presentationOnly) syncSessionStart();
    }
    if (!presentationOnly && visitedSceneKeys[visitedSceneKeys.length - 1] !== key) {
        visitedSceneKeys.push(key);
    } else if (resuming && visitedSceneKeys.length === 0) {
        visitedSceneKeys.push(key);
    }
    if (!presentationOnly && ctx && ctx.choiceText && key !== pack().restartScene) {
        runPath.push(ctx.choiceText); // 记录选择路径（重开点击不算剧情选择）
        // 如我所书：孩子的话入对话流（自由输入=custom → freeinput，预设选支 → choice）
        if (!ctx.choiceRecorded) collectDialogue([{ story_id: pack().id, scene_key: key, role: "child", text: ctx.choiceText,
                           type: ctx.custom ? "freeinput" : "choice" }]);
    }
    // 开局场景（restartScene）不扣费：回满 100 后立刻被自身 cost 扣掉，「新章初始电量 100%」
    // 不成立（ch02/ch03/ch04 首景 cost:5 → 一进章就显示 95%）。开局=满电出发，与 line 34 注释一致。
    if (!skipCostOnce && key !== pack().restartScene) {
        battery = Math.max(0, battery - (scene.cost ?? 10));    // 推进剧情耗电
        if (scene.sun && battery > 0)                           // 太阳回电
            battery = Math.min(100, battery + scene.sun);
    }
    skipCostOnce = false;
    if (scene.setBattery != null) battery = scene.setBattery;
    updateBatteryHUD();
    // 首次电量说明（A6）：开场场景 HUD 更新后检查一次性状态；纯呈现刷新不重复触发
    if (key === pack().startScene && !presentationOnly) maybeShowEnergyGuide();
    // 打开封面后的序章只提供「继续 / 重开」，还没作出选择时保留原断点（含页级断点）。
    if (!presentationOnly && !(key === pack().startScene && resumePoint && (resumePoint.sceneKey !== key || resumePoint.pageId))) scheduleProgressSave(key);

    // 非结局场景电量耗尽 → 系统级打断，强制被动结局（优先级高于任何选项）
    if (battery === 0 && !isEnding(scene)) {
        renderScene(pack().depletedScene, ctx);
        return;
    }

    // 成就：进场景即解锁（幂等，重开不重复弹；耗尽打断进结局也会解锁）；纯呈现刷新不重复结算
    const unlocked = presentationOnly ? null : unlockForScene(key);
    if (unlocked) {
        showAchievementToast(unlocked.icon + " " + t("ach.toast_unlock", { name: unlocked.name }) + "<br><span class=\"toast-desc\">" + unlocked.desc + "</span>");
    }

    stopSpeech(); // 切场景打断上一段朗读
    stopWind();   // 风声只属于且听风吟场景
    if (scene.isSpecialListen) startWind(); // 风声起：这 4 秒，风是主角
    document.getElementById("choices")!.innerHTML = "";
    document.getElementById("listen-bar")!.style.display = "none";
    setFigureMode(scene.mode || "land");
    if (!bookMode) { parkChromeVN(); clearBookStage(); } // 立绘/聆听条归位到 VN 容器（从绘本切回时还原），再清掉绘本残留
    // 背景层两种模式都跟随场景：VN 全屏铺满；绘本下 CSS 加模糊压暗成「书外磨砂」氛围
    setBackground(scene.background);

    // 场景文本永远是故事包定稿（作者定稿制）；仅选项 C 携带服务端预生成文本
    const text = (ctx && ctx.generated) || scene.text;
    const usedAI = !!(ctx && ctx.generated);
    // A4：回应语言只随 generated 文本走（本条回应的呈现与动态 TTS）；固定正文不带，恢复包语言
    const responseLang = usedAI ? ctx?.responseLang : undefined;
    // PCM 首 chunk 的预连接只属于本条 reply：呈现刷新复用同一 GenCtx（take 只成功一次）。
    // 不带 generated 的定稿场景没有 AI 首 chunk，pcm 恒为 null。
    const replyPcm = usedAI ? ((ctx?.pcm ?? sceneContext?.pcm) ?? null) : null;
    const pendingMechanicReply = !!scene.mechanic && usedAI && !mechanicStarted;
    // 交互舞台：mechanic 或含非 torch 触点才进 Game Mode；torch-only 对话保留阅读呈现。
    // 判据只读声明，不用 advance；带 mechanic 的场景与 AI 回复交接（pendingMechanicReply）保持既有语义。
    const stageScene = !scene.mechanic && isInteractionStage(scene) && !pendingMechanicReply;
    // portraitActive：2.0/3.0 下与 bookMode 严格互补（消灭窄横屏双 false 死区）；
    // 1.x 回退模式沿用原 orientation: portrait 判定。
    portraitActive = uiV2Enabled()
        ? !bookMode
        : (!bookMode && window.matchMedia('(orientation: portrait)').matches);
    document.body.classList.toggle('portrait-reader', portraitActive);
    // 鲸鱼伤口是故事状态而非美术恒定件：场景声明 whaleHealed（敷伤之后的 ride/rainbow/coda 等）
    // 时给 body 挂 whale-healed，由 figure.css 隐藏 whale.svg 的 .wh-wound（任何渲染宿主都生效）。
    document.body.classList.toggle('whale-healed', !!scene.whaleHealed);
    if (portraitActive && !stageScene) {
        if (portraitStage && portraitStageStory !== pack().id) disposePortraitStage(); // 换包重建（背景/角色池不跨包串）
        portraitStage ??= mountPortraitStage();
        portraitStageStory = pack().id;
        portraitStage.setScene(scene, key, { restore: resuming || presentationOnly }); // mechanic 玩法共享舞台：host/sheet 在分派前就绪
    } else if (portraitStage) {
        // 交互舞台自带 game-shell 画布；离开舞台的阅读场景下次进入时重建竖屏舞台。
        disposePortraitStage();
    }
    const paged = portraitActive && !usedAI && !scene.mechanic && !stageScene && pagesReadyOf(scene, key);
    const streaming = portraitActive && (paged || usedAI) && (!scene.mechanic || pendingMechanicReply);
    verticalEndingPending = isEnding(scene) && (presentationOnly ? verticalEndingPending : paged);
    // 结局会话已收尾（非分页结局在渲染时即 syncSessionFinish 归位）：结局场景的页级推进
    // 不再是断点——本地镜像与云端都不得把已归位的进度覆盖回结局场景，否则书架「已读完」
    // 角标与「续玩不落结局页」的 lastEnding 语义会被后续页存档冲掉（archive-ending 回归）。
    const endingSettled = isEnding(scene) && !verticalEndingPending;

    // 如我所书：场景文本按说话人切句入对话流（固定场景=beat，AI 生成=ai；含开场/序章）。
    // 玩法提示不入对话流；带显式台词 cue 的合并页仍保留正文记录；纯呈现刷新不重复入流。
    // AI 承接文本（自由输入落进玩法场景）按其他章回复同例入流（2026-11-05 自由输入修复）。
    if (!presentationOnly && text && (!scene.mechanic || scene.speechCue || usedAI)) {
        const segs = parseTextSegs(text, scene.voiceOverrides, responseLang);
        collectDialogue(segs.map(s => ({
            story_id: pack().id, scene_key: key, role: s.who, text: s.text, type: usedAI ? "ai" : "beat"
        })));
    }
    if (isEnding(scene) && !paged && !presentationOnly) syncSessionFinish(key);
    if (!presentationOnly) {
        posterWait?.disconnect();
        posterWait = null;
        closeChapterPoster();
    }
    if (endingSettled && !presentationOnly) openEndingChapterPoster(key);

    // 打字机期间 standby 临时切 speaking（spec §7）；特殊状态不被打断
    const eye = eyeOf(scene); // 电量档位修正后的实际灯光
    const duringTyping = eye === "st-standby" ? "st-speaking" : eye;
    setFigureState(duringTyping);

    sceneSounds=mountSceneSounds(scene,key);
    currentText = text;
    setSceneAnchor({ storyId: pack().id, act: pack().title, sceneKey: key, narration: text });
    ensureTakaGestures();
    ensureStoryTextClick();
    if (!presentationOnly) discoverScene(scene); // 记忆库：读到即「发现」（面板出现剪影）
    // 收音机横屏（2026-11-07 起全主题）：句级 cues 由 landscape-reader 播放（与分页同轨），不走整场景 mp3 / 整段 TTS
    const radioUnits = bookMode && !stageScene && (!scene.mechanic || pendingMechanicReply)
        ? bookStreamUnits(scene, text, usedAI, responseLang, generatedSourcePageId) : [];
    const radioBook = radioUnits.length > 0;
    if (portraitStage && shouldRunPreSequence({
        portrait: portraitActive,
        enabled: preSequenceEnabled(),
        hasSequence: !!scene.preSequence,
        presentationOnly,
        seen: openingCgSeen(),
        resuming: preludeBlockedByResume({
            resuming,
            sceneKey: key,
            startScene: pack().startScene,
            resumeSceneKey: resumePoint?.sceneKey,
            resumePageId: resumePoint?.pageId,
        }),
    })) {
        preludeAbort = new AbortController();
        const controller = preludeAbort;
        const portrait = portraitStage;
        prelude = await runPreSequence(portrait, {
            generation,
            signal: controller.signal,
            readGeneration: () => sceneGeneration,
            // 语音开关在进入章节前就决定：关了就按静音放 CG，开着就带声音。
            sound: speechPref.on,
            text: key => t(`prelude.${key}`),
        });
        // controller 故意留到 cancelScenePresentation：前奏在拖拽触发后还要继续管
        // 拖拽、杂物与收束气泡，换场景时必须能中止它。
        if (generation !== sceneGeneration) return;
    } else if (generation === sceneGeneration) {
        document.body.classList.remove("pre-sequence-active", "pre-sequence-dark", "pre-sequence-dawn");
    }
    // 语音双轨：固定文本 → 预渲染 mp3 包（定稿声线）；AI 生成 → 浏览器 TTS 实时念
    // 且听风吟场景两种轨道都 duck 到 0.55，风声与人声平起平坐；玩法场景静默（无旁白）
    // 分页/逐句流式（streaming）由 VerticalReader 的 play 钩子经 playSpeechCues 逐句播放，不走整场景轨道
    const played = !streaming && !radioBook && !stageScene && (!usedAI || text === scene.text) && !scene.mechanic && playSceneAudio(key, scene.isSpecialListen);
    if (!streaming && !radioBook && !stageScene && !played && (!scene.mechanic || pendingMechanicReply)) {
        if(scene.speechCue && !usedAI)void playSpeechCues([{id:key,kind:'tts',...scene.speechCue}],storyVariables());
        else speakStory(text, scene.isSpecialListen ? 0.55 : undefined, scene.voiceOverrides, undefined, responseLang);
    }
    if (paged) {
        // 分页模式只预取真实会播的 cues（本页+下页；pageChanged 再滚动预取），
        // 不做场景级 mp3 预取——分页模式根本不会播 manifest 的整场景音频
        for (const p of buildStreamUnits(scene.verticalPages!).slice(0, 2)) if (p.cues) prefetchVerticalCues(p.cues);
    } else if (!radioBook) {
        prefetchSceneAudio(key); // P1 滚动预取：当前+下一可选场景静态音频进内存（P1-B 统一通道的取用点）
    }

    // 打字播完后的统一收尾：codex 高亮（绘本内部逐气泡已包，VN 在这里整段包）→ 灯光归位 → 选项/聆听条。
    // A5（spec §3）：每场景只挂一次——已听过早挂或玩法 onDone 先到时，旁白稍后的 complete 不重复挂。
    const onTextDone = async (opts?: { early?: boolean }) => {
        if (generation !== sceneGeneration) return;
        if (choiceRevealed) return;
        choiceRevealed = true;
        await waitForSceneInteractions();
        if (generation !== sceneGeneration) return;
        sceneReadComplete = true;
        sceneSounds?.read();
        if (!bookMode && !streaming) wrapCodexLinks(scene); // 绘本模式由 renderSceneBook 逐气泡 wrapCodexIn；流式正文由 StreamScroll decorate 逐行 wrapCodexIn
        setFigureState(scene.endState || eye);
        if (scene.isSpecialListen) {
            runListenBar(scene);
        } else if (pendingMechanicReply) {
            const startMechanic = () => {
                if (generation !== sceneGeneration || mechanicStarted) return;
                mechanicStarted = true;
                // End the reply's reader/audio before the mechanic owns the same surface.
                cancelScenePresentation();
                scenePcm?.close();
                scenePcm = null;
                stopSpeech();
                const mechanicGeneration = sceneGeneration;
                (bookMode ? bookChoicesEl() : document.getElementById('choices')!).replaceChildren();
                renderSceneMechanic(key, scene, () => {
                    if (mechanicGeneration === sceneGeneration) mountChoices(scene, key);
                });
            };
            if (streaming) {
                startMechanic(); // VerticalReader completes after the final sentence.
            } else if (uiV3ToonEnabled()) {
                setCardAdvance(activeCaptionCard(), t('engine.continue'), startMechanic);
            } else {
                // Book bubbles/typewriter completion only means the text is visible.
                // Leave it available to read, including when narration is muted or fails.
                const button = document.createElement('button');
                button.className = 'choice-btn continue-action';
                button.dataset.testid = 'mechanic-reply-continue';
                button.textContent = t('engine.continue');
                button.onclick = event => { event.stopPropagation(); startMechanic(); };
                (bookMode ? bookChoicesEl() : document.getElementById('choices')!).replaceChildren(button);
            }
        } else if (scene.choices && !scene.endState) {
            if (portraitActive || stageScene) {
                mountChoices(scene, key, opts?.early ? { deferSpeech: true, preserveTransport: true } : undefined); // 竖屏与互动舞台立即提供操作，探索可随时继续
            } else {
                // 思考预告：闪三下（约 0.9s）再浮出选项
                const prev = eye;
                setFigureState("st-thinking");
                choiceTimer = readingDelay(() => {
                    if (generation !== sceneGeneration) return;
                    setFigureState(prev); mountChoices(scene, key);
                }, 900);
            }
        } else {
            // 玩法场景（无选项）在 Game Mode 下：actions 槽位归组件（collect 继续钮/journey 面板/otter 行动），
            // 引擎无内容可挂，清空会抹掉组件已挂的继续钮（49945dc 把 wipe 目标切到 game-actions 后回归）。
            if (!gameShell() || !scene.mechanic) mountChoices(scene, key); // endState 场景（结局 B）直接给「重新开始」
        }
        if (restDue) {
            // 等选项挂载与自动口播先开始（VN 有 900ms 思考预告），再等媒体空闲后提议；
            // 若孩子已经点了选项进入新场景，generation 变化会让提议自动作废。
            setTimeout(() => { if (generation === sceneGeneration) offerRestPoint(generation); }, 1200);
        }
    };

    if (scene.mechanic && !pendingMechanicReply) {
        // 玩法场景（mechanic 声明 → registry 分派，如第四章收集）：宿主建画布，组件接管左页。
        // 竖屏下 portraitStage 已先 setScene（host/sheet 就绪），玩法共享舞台不退出全屏；
        // 窄屏「横过来」提示由组件自理；玩法仍渲染（横屏后即可玩）。
        // 携带 AI 承接文本（自由输入落进玩法场景）时不在此早退：文本先走下方呈现分支，
        // onTextDone 再挂玩法（2026-11-05 自由输入修复，主线同洞）。
        mechanicStarted = true;
        renderSceneMechanic(key, scene, onTextDone);
        return;
    }
    if (stageScene) {
        renderSceneInteractionStage(key, scene, onTextDone, usedAI ? text : undefined, responseLang);
        return;
    }
    if (streaming) {
        // look-ahead（spec §7.1）：本 reply 的动态逐 unit 播放建 owner；呈现刷新（presentationOnly）
        // 复用现有 owner（同一 reply，prefetch 不白费）。静态分页（无动态句）owner 空转无害。
        if (!presentationOnly || !replyOwner) {
            replyOwner?.dispose();
            replyOwner = beginReplyOwner();
        }
        const useChunk = usedAI && narrativeChunkEnabled();
        // PCM 首 chunk 的预连接只属于本条 reply：呈现刷新复用同一 GenCtx（take 只成功一次）。
        let pages: StreamUnit[];
        if (usedAI) {
            const segs = parseTextSegs(text, undefined, responseLang);
            if (useChunk) {
                pages = buildDynamicNarrativeChunks(segs, responseLang ?? lang, generatedSourcePageId);
                if (!pages.length) pages = buildDynamicNarrativeChunks([{ who: 'narrator', text }], responseLang ?? lang, generatedSourcePageId);
            } else {
                let dynamicSentences = segs.flatMap(seg => splitSentences(seg.text).map(text => ({ text, who: seg.who })));
                if (!dynamicSentences.length) dynamicSentences = [{ text, who: 'narrator' }];
                pages = dynamicSentences.map((line, i) => ({
                    id: `generated-${i}`, text: line.text, pinyin: Array.from(line.text, () => null), reviewed: false,
                    sourcePageId: generatedSourcePageId ?? '', sourcePageIndex: 0,
                    dynamicCue: { id: `generated-${i}`, kind: 'tts', who: line.who, template: line.text, atomic: true },
                }));
            }
        } else {
            pages = buildStreamUnits(scene.verticalPages!);
        }
        if (usedAI) beginStoryActs(pages, ctx?.acts);
        const box = document.getElementById('story-text')!;
        const sheet = document.getElementById('reader-sheet')!; // 竖屏阅读浮层卡片（portrait-stage 建并收编共享节点）
        document.body.classList.add('vertical-pages');
        const pageControls = document.getElementById('choices')!;
        const view = new StreamScroll(box, line => wrapCodexIn(line, scene), readTo => {
            storyActPlayer?.onReadingProgress(storyActPage, readTo);
        });
        streamView = view;
        // 实体按键播放条：SVG 图标 + 可视隐藏文字。可访问名称与 class/状态机保持
        // 不变（上一句/下一句/Ⅱ 暂停/▶ 继续播放/↻ 重听本句）；不加 aria-label——带 aria-label 的按钮
        // 会被既有 e2e 当成故事选项（选项都有 aria-label，传输键不能有）。
        const setTransport = (btn: HTMLButtonElement, icon: Parameters<typeof uiIcon>[0], label: string) => {
            btn.dataset.transport = icon;
            btn.innerHTML = uiIcon(icon) + `<span class="vh-text">${label}</span>`;
        };
        const nextButton = document.createElement('button');
        nextButton.className = 'choice-btn continue-action reader-next';
        nextButton.setAttribute('aria-label', t('reader.next_line'));
        nextButton.title = t('reader.next_line');
        setTransport(nextButton, 'next', t('reader.next_line'));
        nextButton.onclick = e => { e.stopPropagation(); verticalReader?.next(); };
        const previousButton=document.createElement('button');
        previousButton.className='choice-btn reader-previous';
        previousButton.setAttribute('aria-label', t('reader.prev_line'));
        previousButton.title = t('reader.prev_line');
        setTransport(previousButton, 'prev', t('reader.prev_line'));
        previousButton.onclick=e=>{e.stopPropagation();verticalReader?.previous();};
        const pauseButton=document.createElement('button'); pauseButton.className='choice-btn reader-pause';
        setTransport(pauseButton, 'pause', 'Ⅱ ' + t('reader.pause'));
        pauseButton.onclick=e=>{e.stopPropagation();verticalReader?.togglePause();};
        const counter=document.createElement('span');counter.className='portrait-counter';
        const transport=document.createElement('div');transport.className='reader-transport';
        transport.replaceChildren(previousButton,pauseButton,nextButton);
        pageControls.replaceChildren(transport);
        sheet.prepend(counter);
        portraitRateHold = mountReaderRateHold(nextButton, 'portrait');
        const prefetchedChunkIndices = new Set<number>();
        let lastShownUnitId: string | undefined = pages[0]?.id;
        portraitReplayFn = () => {
            if (!verticalReader) return;
            if (verticalReader.position.id !== undefined) verticalReader.replay();
            else if (lastShownUnitId) verticalReader.start(lastShownUnitId);
        };
        const showPage = (_page: VerticalPage, index: number) => {
            const page = pages[index];
            lastShownUnitId = page.id;
            activateStoryActPage(index);
            if (useChunk) clearWaitStatus(); // 正文已呈现：等待文案/busy 收起（立绘演出等真实 playing 再回正）
            box.classList.remove('portrait-short-line');
            counter.textContent=`${index+1} / ${pages.length}`;
            previousButton.disabled=index===0;
            portraitStage?.showPage(page.sourcePageId);
            prelude?.onPage(index, pages.length); // 序章最后一页：停拖拽、回正、气泡
            presentActiveSpeaker(page);
            sheet.removeAttribute('aria-label');
            // AI chunk 无 stream-preview；静态页与旧逐句动态页保留下一行预览
            if (useChunk) view.show(page);
            else view.show(page, pages[index + 1]);
        };
        verticalReader = new VerticalReader(pages, {
            show: showPage,
            play: raw => {
                const page = raw as StreamUnit;
                if (page.silent) return Promise.resolve('muted');
                const pageIndex = pages.indexOf(page);
                const cues = page.dynamicCues
                    ? page.dynamicCues as Extract<SpeechCue, { kind: 'tts' }>[]
                    : page.dynamicCue
                        ? [page.dynamicCue]
                        : page.cues!.map(c => ({...c, file: pack().baseUrl + c.file}));
                const cueIndex = (id: string) => cues.findIndex(c => c.id === id);
                const onCue = (cue: ResolvedSpeechCue, phase: CuePhase) => {
                    if (phase === 'playing' || phase === 'failed') endVoiceWait('voice'); // 真实 playing = 演出退出信号；失败同样不能停在等待态
                    if (phase === 'playing') {
                        document.dispatchEvent(new CustomEvent('taka-narration-line', {detail:{scene:key, who:cue.who, text:cue.kind === 'static' ? cue.text : cue.displayText}}));
                        if (useChunk && cueIndex(cue.id) === 0 && replyOwner && pageIndex + 1 < pages.length) {
                            // 当前 chunk 第一条 cue playing 后准备下一 chunk；每 reader 实例按 index 去重
                            const nextIndex = pageIndex + 1;
                            const nextPage = pages[nextIndex];
                            if (nextPage?.dynamicCues && !prefetchedChunkIndices.has(nextIndex)) {
                                prefetchedChunkIndices.add(nextIndex);
                                prepareSpeechChunk(nextPage.dynamicCues as Extract<SpeechCue, { kind: 'tts' }>[], {
                                    owner: replyOwner, responseLang, consumer: 'prefetch',
                                }).then(r => r.release()).catch(() => {});
                            }
                        } else {
                            // look-ahead（spec §7.1.2）：N 真实 playing 后准备 N+1 实际会播放的动态句
                            const nextCue = pages[pageIndex + 1]?.dynamicCue;
                            if (replyOwner && nextCue) prefetchTtsCue(nextCue, responseLang, replyOwner);
                        }
                    }
                    if (phase === 'ended') view.finish(page, cueIndex(cue.id));
                };
                const onProgress = (cue: ResolvedSpeechCue, time: CueMediaTime) =>
                    view.progress(page, cueIndex(cue.id), time.currentTime, time.duration);
                // 首 chunk（index 0）走 PCM 流式：跳过了全 ready 屏障，首帧到达即出声；
                // 失败时 playNarrativeChunk 内部回退完整 Blob（从失败那条 cue 起）。
                if (useChunk && pageIndex === 0 && !!page.dynamicCues && pcmFirstChunkEnabled()) {
                    return playNarrativeChunk({
                        cues, pcm: replyPcm, duck: !!scene.isSpecialListen, responseLang,
                        onCue, onProgress,
                    });
                }
                return playSpeechCues(cues, {}, onCue, !!scene.isSpecialListen, onProgress, responseLang, replyOwner)
                    .then(result => { if (result === 'muted') endVoiceWait('voice'); return result; });
            },
            stopAudio: () => {
                releaseChunkPreparation();
                stopSpeech();
                endVoiceWait('voice'); // 翻页/取消：上一页的准备演出不得带到下一页
                cancelStoryActEffects();
            },
            pauseAudio: pauseReaderSpeech,
            resumeAudio: resumeReaderSpeech,
            stateChanged: paused => {
                pauseButton.onclick=e=>{e.stopPropagation();verticalReader?.togglePause();};
                setTransport(pauseButton, paused ? 'play' : 'pause', paused ? '▶ ' + t('reader.resume') : 'Ⅱ ' + t('reader.pause'));
                pauseButton.setAttribute('aria-pressed', String(paused));
                document.body.classList.toggle('reader-paused',paused);
            },
            waiting: () => { sheet.setAttribute('aria-label', t('engine.continue')); setTransport(pauseButton, 'replay', '↻ ' + t('reader.replay')); pauseButton.onclick=e=>{e.stopPropagation();verticalReader?.replay();}; },
            preparing: useChunk ? () => {
                if (!speechPref.on || storyAudioDisabled()) return;
                // 视觉等待交给立绘（voice-wait 的 body[data-voice-wait]）；文案只留给读屏
                beginVoiceWait('voice');
                writeWaitStatus(t('reader.preparing_voice'));
            } : undefined,
            prepare: useChunk ? async (page, _index, signal) => {
                if (!speechPref.on || storyAudioDisabled()) return;
                // 首 chunk 走 PCM 流式：不等整段 ready（听感优先，失败时 playNarrativeChunk 内部回退）
                if (_index === 0 && pcmFirstChunkEnabled()) return;
                const cues = (page as StreamUnit).dynamicCues;
                if (!cues || !replyOwner) return;
                const result = await prepareSpeechChunk(cues as Extract<SpeechCue, { kind: 'tts' }>[], {
                    owner: replyOwner, responseLang, consumer: 'demand', signal,
                });
                if (signal.aborted) { result.release(); return; }
                currentChunkPreparation = result;
                if (!result.ok) throw new Error('chunk prepare failed');
            } : undefined,
            pageChanged: (_page, index) => {
                const page = pages[index];
                releaseChunkPreparation();
                // look-ahead retune（spec §5 skip/上一句/下一句）：按新目标重算窗口——保留当前页
                // （即将升 demand，其 in-flight prefetch 不得被 abort）与下一页的预取，其余释放。
                if (replyOwner) {
                    const keep = new Set<string>();
                    if (useChunk) {
                        const collect = (p?: StreamUnit) => {
                            if (!p?.dynamicCues) return;
                            for (const c of p.dynamicCues) {
                                const u = dynamicCueUrl(c, responseLang);
                                if (u) keep.add(u);
                            }
                        };
                        collect(pages[index]);
                        collect(pages[index + 1]);
                    } else {
                        for (const c of [pages[index]?.dynamicCue, pages[index + 1]?.dynamicCue]) {
                            const u = c ? dynamicCueUrl(c, responseLang) : null;
                            if (u) keep.add(u);
                        }
                    }
                    replyOwner.retainPrefetchOnly(keep);
                }
                if (pages[index + 1]?.cues) prefetchVerticalCues(pages[index + 1].cues!);
                currentPageId = page.sourcePageId || undefined;
                lastPortraitPage = page.sourcePageId ? { storyId: pack().id, sceneKey: key, pageId: page.sourcePageId } : null;
                if (!presentationOnly && !endingSettled && !(key === pack().startScene && resumePoint)) scheduleProgressSave(key, page.sourcePageId || undefined);
            },
            complete: () => {
                releaseChunkPreparation();
                endVoiceWait('voice');
                portraitRateHold?.dispose();
                portraitRateHold = null;
                counter.remove();
                // A5：complete 时只清传输键，不碰已挂选项（首播路径选项尚未挂载，#choices 里只有
                // 传输键，效果相同；已听过早挂路径则保留选项并移除残留的传输键）。
                pageControls.querySelectorAll<HTMLElement>('.reader-transport').forEach(el => el.remove());
                // 阅读面板不承担翻页（spec §5.4）：前进只由传输键或音频自然结束触发；
                // 这里兜底清空面板点击，防止任何来源残留的无条件 next 处理器
                sheet.onclick = null;
                // 进入下一幕前预取其第一页 cues（分页模式不预取场景级 mp3，这里补上跨幕的第一页）
                for (const nextKey of [scene.next, scene.freeInputNext, ...(scene.choices || []).map(c => c.next)]) {
                    const k = nextKey ? (pack().sceneAliases?.[nextKey] ?? nextKey) : null;
                    const firstPage = k ? pack().scenes[k]?.verticalPages?.[0] : undefined;
                    const first = firstPage ? buildStreamUnits([firstPage])[0] : undefined;
                    if (first?.cues) prefetchVerticalCues(first.cues);
                }
                // A5（spec §3.2）：旁白完整走完一遍（自然听完/主动跳过/静音按阅读节奏推进）
                // 才记「已听过」；分页结局的会话收尾挂在末页 complete，中途退出仍是断点。
                markSceneHeard(pack().id, key);
                if (verticalEndingPending) {
                    verticalEndingPending = false;
                    syncSessionFinish(key);
                    openEndingChapterPoster(key);
                }
                void onTextDone();
                // A5：已听过场景早挂选项时，选项朗读在本次旁白完成后恰好触发一次。
                if (generation === sceneGeneration && pendingChoiceSpeech && pendingChoiceSpeech.generation === sceneGeneration) {
                    pendingChoiceSpeech.run();
                    pendingChoiceSpeech = null;
                }
            },
        }, 0, true);
        // 融合裁决（2026-11-04 spec §5.4/§7.4）：取消 pingyin 原型的「整阅读面板点击=翻页」。
        // 面板（含正文、拼音、词条高亮）不再绑定任何推进处理器——词条点击、擦除、拖动都不会
        // 冒泡成翻页；前进只走实体传输键或本页音频自然结束（audioDriven）。
        const startId = requestedPageId;
        requestedPageId = undefined;
        verticalReader.start(startId, restored?.paused);
        if (restored?.complete && !pendingMechanicReply) {
            // Select the terminal sentence without starting obsolete audio,
            // then restore the choice phase synchronously.
            // A revealed book reply is still awaiting Continue, not already read.
            verticalReader.start(pages[pages.length-1]?.id, restored.paused);
            verticalReader.next();
        }
        if (anyOverlayOpen()) verticalReader.hold(); // 遮罩开着时进的场景（如设置里切语言/布局触发的原地重渲）：新阅读器直接冻结
        // A5（spec §3.2）：已听过（本机听过记录/续玩回听）的场景立即挂选项——
        // 新旁白还在播也不等；只对分页首播生效，呈现刷新走 restored.complete 原路径。
        if (paged && !presentationOnly && isSceneHeard(pack().id, key)) void onTextDone({ early: true });
        renderVNTouches(scene,key);
        const touches=document.querySelector('.vn-touch-host');
        if(touches && portraitStage) portraitStage.host.append(touches);
    } else if (bookMode) {
        // 收音机横屏（全主题）：全段歌词式台词 + 句级播放；无 stream 数据的玩法页走旧绘本气泡流。
        if (radioUnits.length) {
            renderedRadioBook = true;
            if (usedAI) beginStoryActs(radioUnits, ctx?.acts);
            // look-ahead（spec §7.2）：radio reply 的 owner 接共同层；静态预热沿用，动态 N+1 由 playing 钩子准备。
            if (!presentationOnly || !replyOwner) {
                replyOwner?.dispose();
                replyOwner = beginReplyOwner();
            }
            // 本场景前两句先进缓存（句级命中后播放链零等待；后续换句由 onPresent 接力）
            for (const unit of radioUnits.slice(0, 2)) prefetchUnitAudio(unit, responseLang, replyOwner);
            const startId = requestedPageId;
            requestedPageId = undefined;
            bookRadio = renderSceneBookRadio(scene, radioUnits, key, {
                startId, paused: restored?.paused, complete: !!restored?.complete, restore: resuming || presentationOnly, responseLang,
                owner: replyOwner,
                pcm: replyPcm,
                releasePreparation: releaseChunkPreparation,
                onPrepared: handle => { currentChunkPreparation = handle; },
                decorate: line => wrapCodexIn(line, scene), // 记忆库关键词只包在台词行内（同旧绘本逐气泡）
                onSettled: () => { void onTextDone(); },     // 台词呈现完 → 选项/「继续」/玩法
                onCharIndex: (unit, readTo) => {
                    storyActPlayer?.onReadingProgress(radioUnits.indexOf(unit), readTo);
                },
                onStopAudio: cancelStoryActEffects,
                onPresent: (unit, index) => {
                    activateStoryActPage(index);
                    prefetchUnitAudio(radioUnits[index + 1], responseLang, replyOwner);
                    if (!unit.sourcePageId) return;
                    currentPageId = unit.sourcePageId;
                    lastPortraitPage = { storyId: pack().id, sceneKey: key, pageId: unit.sourcePageId };
                    if (!presentationOnly && !endingSettled && !(key === pack().startScene && resumePoint)) scheduleProgressSave(key, unit.sourcePageId);
                },
                onComplete: () => {
                    // 下一幕第一句提前进缓存（与竖屏 complete 同款：换场即播，不等网络）
                    // 注：下一幕是定稿正文（不带 responseLang），预取回包语言
                    for (const nextKey of [scene.next, scene.freeInputNext, ...(scene.choices || []).map(c => c.next)]) {
                        const k = nextKey ? (pack().sceneAliases?.[nextKey] ?? nextKey) : null;
                        const firstPage = k ? pack().scenes[k]?.verticalPages?.[0] : undefined;
                        const first = firstPage ? buildStreamUnits([firstPage])[0] : undefined;
                        prefetchUnitAudio(first);
                    }
                },
            });
            if (anyOverlayOpen()) bookRadio.hold(); // 遮罩开着时进的场景：新阅读器直接冻结
        } else {
            renderedRadioBook = false;
            requestedPageId = undefined;
            renderSceneBook(scene, text, onTextDone, key, !!restored?.complete); // 绘本：翻页 + 气泡流
        }
    } else {
        requestedPageId = undefined;
        typeText(text, onTextDone, !!restored?.complete); // VN：打字机
        renderVNTouches(scene,key);
    }
}

// 绘本 hotspot 的导航回调注入（book.ts 不反向 import engine，防循环依赖）；
// currentText 在点击当下惰性读取，与 VN 选项路径的 prevText 语义一致；
// generated/custom 走 main 的选项 C 链路（Daisy 预生成文本进 GenCtx）
initBookNav((next, choiceText, generated, responseLang) => navChoice(next, { prevText: currentText, choiceText, generated, custom:!!generated, responseLang: generated ? responseLang : undefined }));

// 主题切换不再重渲（2026-11-07）：横屏收音机已是全主题唯一绘本形态，换肤由 CSS 变量
// 即时完成（tokens.css 各主题皮肤 → book.css 的 --book-radio-* 映射），重渲反而白停一次音频。

// 玩法组件成就回调（如收集「录满」→ mechanics 声明里的 achievement）：解锁 + toast
initMechanicAchievement((ach) => {
    if (!ach) return;
    const a = unlock(ach);
    if (a) {
        showAchievementToast(a.icon + " " + t("ach.toast_unlock", { name: a.name }) + "<br><span class=\"toast-desc\">" + a.desc + "</span>");
    }
});
