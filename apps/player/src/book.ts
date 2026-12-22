import { mountGameNarration } from './game-narration';
import {mountSceneTouches} from './mechanics/scene-touches';
import { uiIcon } from "./ui-icons";
import { readingDelay, playbackHolds } from './overlays';
import { captureStoryState } from './story-state';
import { typeText } from './scene-presentation';
// 横屏绘本模式 renderer（2026-08-31，plan: docs/superpowers/plans/2026-08-31-landscape-book-mode.md）
// 职责只有「场景怎么画」：spread 双缓冲翻页、右页气泡流（stagger 揭示 + 点击补完）、
// 左页构图（art/decor/塔卡定位/hotspot 物化）。状态机、语音、进度全在 engine.ts。
// 反向依赖 engine 只有一处导航回调，由 engine 模块尾部 initBookNav 注入（防循环 import）。
// 2026-10-03 mechanic 组件化 Phase 1：共享件下沉 scene-host.ts、collect 玩法下沉 mechanics/collect.ts（本模块只留宿主接线）。
import { pack } from "./pack";
import { markSceneHeard, isSceneHeard } from "./scene-heard";
import type { BookActor, Scene } from "./story";
import { parseTextSegs } from "./speech";
import { openGlossaryEntry, wrapCodexIn } from "./codex";
import { mountCodexHotspots, resolveCodexSpotPlacements, type CodexHotspotsHandle } from "./codex-hotspots";
import { clearChoiceHighlight } from './choice-speech-highlight';
import { uiV2Enabled, pulseReplayFeedback, triggerCardAdvance } from "./ui-v2";
import { attachDraggableCaption } from "./ui-v3-draggable";
import { figure, listenBar, parkChromeVN, loadActor, decorEl } from "./scene-host";
import { getMechanic } from "./mechanics/registry";
import { destroyGameShell, gameShell, mountGameShell } from "./game-shell";
import type { GameSurface } from "./game-shell";
import { mountInteractionStage, type InteractionStage } from "./interaction-stage";
import type { MechanicHandle } from "./mechanics/types";
import { t } from "./i18n";
import { LandscapeRadioReader } from "./landscape-reader";
import type { StreamUnit } from "./stream-units";
import { currentAgeBand } from "./age-band";
import { resolveChoicePresentation } from "./age-choice";
import { applyStageEnvironment, createStageEnvironment, landscapeTakaSize } from './stage-environment';
import { resolveBookCamera, StageCameraRig } from './stage-camera';
import { clearActiveSpeaker, presentActiveSpeaker } from './active-speaker';
import { resolveLandscapeScene } from './landscape-presentation';
import { LandscapeDirector } from './landscape-director';

/* 共享件的既有对外导出（main 消费）经再导出保持不变；collect 相关再导出见文末玩法组件区 */
export { parkChromeVN } from "./scene-host";

/* ---------- 导航注入 ---------- */
let navFn: (next: string, choiceText: string, generated?: string, responseLang?: "zh" | "en") => void = () => {};
export function initBookNav(fn: (next: string, choiceText: string, generated?: string, responseLang?: "zh" | "en") => void): void { navFn = fn; }

/* ---------- spread 双缓冲翻页 ---------- */
let front: HTMLElement | null = null;  // 当前展示中的 spread
let back: HTMLElement | null = null;   // 幕后填入下一页的 spread
let revealTimers: (() => void)[] = [];
let activeTouches:ReturnType<typeof mountSceneTouches>|null=null;
let activeCodexHotspots:CodexHotspotsHandle|null=null;
let activeCaptionDragCleanup:(() => void)|null=null;
let vnTouches:HTMLElement|null=null;
let vnTouchBounds:ResizeObserver|null=null;
let sceneSeq = 0; // 场景序号（废弃回调防串场：翻页动画未完成又进下一场景时丢弃旧回调）
const bookCameraRigs = new Map<HTMLElement, StageCameraRig>();
const bookCameraInitialized = new WeakSet<HTMLElement>();
const bookDirectors = new Map<HTMLElement, LandscapeDirector>();
let previousBookArt = '';
let previousBookScene = '';

export function resetBook(): void {
    clearActiveSpeaker();
    for (const [left, rig] of bookCameraRigs) {
        rig.destroy();
        bookCameraInitialized.delete(left);
        bookDirectors.get(left)?.destroy();
    }
    bookCameraRigs.clear();
    bookDirectors.clear();
    activeInteractionStage?.destroy();activeInteractionStage=null;
    vnTouchBounds?.disconnect();vnTouchBounds=null;
    activeTouches?.cleanup();activeTouches=null;vnTouches?.remove();vnTouches=null;
    activeCodexHotspots?.destroy();activeCodexHotspots=null;
    activeCaptionDragCleanup?.();activeCaptionDragCleanup=null;
    for (const cancel of revealTimers) cancel();
    revealTimers = [];
    sceneSeq++;
}

export function bookChoicesEl(): HTMLElement {
    return (front?.querySelector(".book-choices") as HTMLElement) || document.getElementById("choices")!;
}

export function waitForSceneInteractions(): Promise<void> {
    if(!activeTouches?.pending())return Promise.resolve();
    activeTouches.offerAssistance(
        gameShell()?.slot('actions') ?? (document.body.classList.contains('book-mode')?bookChoicesEl():document.getElementById('choices')!));
    return activeTouches.whenComplete;
}

function stage(): HTMLElement { return document.getElementById("book-stage")!; }

/** 离开绘本布局：清空舞台。双缓冲的隐藏页里还留着可聚焦的播放键/选项——
 *  切到竖屏/VN 后它们不该继续留在 DOM 里（reveal/键盘焦点都会撞见）。
 *  必须在 parkChromeVN 之后调用：立绘/聆听条可能正挂在绘本页里，先归位再清。 */
export function clearBookStage(): void {
    if (!front && !back && !stage().firstChild) return;
    resetBook();
    front = null;
    back = null;
    stage().innerHTML = "";
}

function ensureSpreads(): void {
    if (front && back) return;
    stage().innerHTML = "";
    front = document.createElement("div");
    back = document.createElement("div");
    front.className = "spread";
    back.className = "spread";
    back.style.visibility = "hidden";
    stage().append(front, back);
}

/** 翻页转场：旧页翻出 + 双缓冲交换（绘本场景与玩法组件共用；2026-10-03 自 renderSceneBook 尾部抽出） */
function flipSpread(): void {
    const old = front!;
    // 复用页可能仍在翻出，或正在隐藏状态下反向过渡；先无动画归位，
    // 再显示，避免新内容从上一轮的缩转姿态放大回来。
    back!.style.transition = "none";
    back!.classList.remove("turned");
    void back!.offsetWidth; // 提交无过渡的初始姿态，再恢复正常翻出动画
    back!.style.transition = "";
    back!.style.visibility = "visible";
    if (old.innerHTML) {
        old.classList.add("turned");
        const oldRef = old;
        setTimeout(() => {
            if (front === oldRef) return; // 1s 内又翻了页、该 spread 已被双缓冲复用为当前页——绝不能藏当前页
            oldRef.style.visibility = "hidden";
            oldRef.classList.remove("turned");
            oldRef.classList.remove("book-radio"); // 旧收音机页已藏：摘掉布局类，免得选择器命中隐藏页
            clearRadioBackdrop(oldRef);
        }, 1000);
    }
    const tmp = front; front = back; back = tmp;
}

/** 说话人显示名：seg.who 是声线 id，反查 speakers 表；narrator 无名牌。
 *  场景级声线变体（voiceOverrides 产物，如 rivet-calm）不在表里——剥掉「-变体」后缀用基名再查 */
function whoLabel(who: string): { name: string; cls: string } {
    if (who === "narrator") return { name: "", cls: "narr" };
    const speakers = Object.entries(pack().speakers);
    const takaEntry = speakers.find(([, v]) => v === "taka");
    if (who === "taka") return { name: takaEntry?.[0] || "TAKA", cls: "taka-b" };
    const entry = speakers.find(([, v]) => v === who)
        ?? speakers.find(([, v]) => v === who.split("-")[0]);
    return { name: entry?.[0] || who, cls: "char-b" };
}

/** 场景画面内容（背景/decor/actors/塔卡）铺进任意宿主：左页与 game-canvas 同一套。 */
function paintSceneContents(scene: Scene, host: HTMLElement, withTaka: boolean,
                            opts: { paintArt: boolean; skipHotspotActors?: boolean; decorHost?: HTMLElement; actors?: BookActor[] }): void {
    const art = scene.book?.art || scene.background;
    if (opts.paintArt && art) host.style.backgroundImage = `url("${pack().baseUrl + art}")`;
    for (const d of scene.book?.decor || []) (opts.decorHost ?? host).appendChild(decorEl(d));
    // 常驻角色（非交互演出件）：背景之上、塔卡之下。
    // skipHotspotActors：本场景同时把同一 actor 声明为 hotspot（选项物化）时，常驻件让位给
    // 可点击的 hotspot 图标，避免旧绘本左页出现双影；收音机/舞台不物化 hotspot，保持常驻件。
    const hotspotActors = opts.skipHotspotActors ? new Set((scene.book?.hotspots || []).map(h => h.actor)) : null;
    for (const [index, a] of (opts.actors ?? scene.book?.actors ?? []).entries()) {
        if (hotspotActors?.has(a.actor)) continue;
        const d = document.createElement("div");
        d.className = "scene-actor";
        d.dataset.actor = a.actor;
        d.dataset.actorSlot = `${a.actor}:${index}`;
        d.style.left = a.x + "%";
        d.style.top = a.y + "%";
        d.style.width = (a.size ?? 20) + "%";
        const tf = [a.flip ? "scaleX(-1)" : "", a.rotate ? `rotate(${a.rotate}deg)` : ""].filter(Boolean).join(" ");
        if (tf) d.style.transform = tf;
        void loadActor(a.actor).then(svg => { if (svg && d.isConnected) d.innerHTML = svg; });
        host.appendChild(d);
    }
    if (!withTaka) return;
    // 塔卡：同一 DOM 节点移入宿主（6 态灯光/思考演出 CSS 零改动继承）
    const f = figure();
    const tp = scene.book?.taka || {};
    f.style.left = (tp.x ?? 14) + "%";
    f.style.top = (tp.y ?? 34) + "%";
    f.style.width = landscapeTakaSize(tp.size) + "%";
    (f.querySelector("svg") as SVGSVGElement).style.transform = tp.rotate ? `rotate(${tp.rotate}deg)` : "";
    host.appendChild(f);
}

/** 左页记忆库热点：pages 命中的页才显示。旧绘本一次呈现整场（没有页码概念），传 show-all；
 *  收音机按句翻页，先 wait，由 onPresent 把 sourcePageId 交给 setPage。 */
function mountBookCodexHotspots(scene: Scene, key: string, host: HTMLElement,
                                pageMode: "show-all" | "wait"): void {
    activeCodexHotspots?.destroy();
    activeCodexHotspots = null;
    const pres = pack().presentation?.portrait?.scenes?.[key];
    const placements = resolveCodexSpotPlacements(pres?.codexSpots, {
        portraitActors: pres?.actors,
        bookActors: scene.book?.actors,
        coordinateLayer: "stage",
        actorLayer: "stage",
    });
    if (!placements.length) return;
    const entries = pack().codex?.entries ?? [];
    if (!entries.length) return;
    activeCodexHotspots = mountCodexHotspots({
        layers: [{ host, placements }],
        entries,
        band: currentAgeBand(),
        initialPage: pageMode === "show-all" ? null : undefined,
        ariaLabel: name => t("codex.hotspot_aria", { name }),
        onOpenGlossary: id => openGlossaryEntry(id, { fromHotspot: true }),
    });
}

/** 左页构建：背景/decor/常驻角色；withTaka 时把塔卡移入左页（VN↔绘本共用同一 DOM 节点，6 态灯光 CSS 零改动继承）。
 *  玩法场景（mechanic）传 withTaka=false——塔卡的挂载/定位/换装归玩法组件。 */
function buildLeftPage(scene: Scene, withTaka: boolean, key: string,
                       opts: { skipHotspotActors?: boolean; codexPages?: "show-all" | "wait" } = {}): HTMLElement {
    const left = document.createElement("div");
    left.className = "page-scene crayon";
    const { codexPages = "show-all", ...paintOpts } = opts;
    left.dataset.story = pack().id;
    const presentation = resolveLandscapeScene(pack(), scene, key);
    applyStageEnvironment(left, scene);

    const camera = document.createElement("div");
    camera.className = "book-camera";
    const bg = document.createElement("div");
    bg.className = "stage-bg";
    bg.dataset.stageLayer = "bg";
    const art = scene.book?.art || scene.background;
    const artUrl = art ? pack().baseUrl + art : '';
    if (art) bg.style.backgroundImage = `url("${artUrl}")`;
    if (previousBookArt && previousBookArt !== artUrl) left.classList.add('scene-crossfade');
    previousBookArt = artUrl;
    const sceneChanged = !!previousBookScene && previousBookScene !== key;
    previousBookScene = key;
    const { fx, foreground } = createStageEnvironment(left);
    const actorLayer = document.createElement("div");
    actorLayer.className = "stage-actors";
    actorLayer.dataset.stageLayer = "actors";
    if (sceneChanged) actorLayer.classList.add('scene-actors-enter');
    camera.append(bg, fx, actorLayer, foreground);
    left.appendChild(camera);

    paintSceneContents(scene, actorLayer, withTaka, { paintArt: false, decorHost: fx, actors: presentation.actors, ...paintOpts });
    const directedTaka = actorLayer.querySelector<HTMLElement>('#taka-figure');
    if (directedTaka) bookDirectors.set(left, new LandscapeDirector(left, actorLayer, directedTaka, scene, presentation));
    const rig = new StageCameraRig(camera, { bg, fx, actors: actorLayer, foreground });
    bookCameraRigs.set(left, rig);
    rig.apply(resolveBookCamera(scene, key), { ambient: true });
    if (withTaka && scene.interactions?.length) activeTouches = mountSceneTouches(scene, key, actorLayer);
    mountBookCodexHotspots(scene, key, camera, codexPages);
    return left;
}

function updateBookCamera(scene: Scene, key: string, left: HTMLElement, pageId: string, restore = false): void {
    const first = !bookCameraInitialized.has(left);
    const { newActor } = bookDirectors.get(left)?.apply(pageId, restore) ?? { newActor: false };
    const declared = resolveBookCamera(scene, key, pageId);
    if (declared) bookCameraRigs.get(left)?.apply(declared, { immediate: restore });
    else if (!first && newActor) bookCameraRigs.get(left)?.apply(undefined, { ambient: true });
    bookCameraInitialized.add(left);
}

/** 场景渲染：填入幕后 spread → 翻页。onTextDone 由 engine 传入（灯光归位 + 选项/聆听条）。 */
export function renderSceneBook(scene: Scene, text: string, onTextDone: () => void, key: string, revealed = false): void {
    resetBook();
    ensureSpreads();
    parkChromeVN(); // 共享节点（立绘/聆听条）先归位到 #stage/#dialog，避免清空 spread 时把它们一并销毁
    const seq = ++sceneSeq;
    const spread = back!;
    spread.innerHTML = "";
    spread.classList.remove("collect-mode"); // 清掉上一收集节点的整页布局（右页恢复显示）
    spread.classList.remove("book-radio"); // 双缓冲复用：上一轮可能是暖纸新版阅读器
    clearRadioBackdrop(spread); // 旧绘本不该继承收音机的铺底

    /* ----- 左页：画面 ----- */
    const left = buildLeftPage(scene, true, key, { skipHotspotActors: true }); // 旧绘本物化 hotspot：同 actor 常驻件让位，防双影
    spread.appendChild(left);

    /* ----- 右页：文字气泡 ----- */
    const right = document.createElement("div");
    right.className = "page-text";
    const bubblesBox = document.createElement("div");
    bubblesBox.className = "bubbles";
    right.appendChild(bubblesBox);
    // 聆听条挂右页底部（engine 的 runListenBar 只认 id，位置由这里决定）
    right.appendChild(listenBar());
    const choices = document.createElement("div");
    choices.className = "book-choices";
    right.appendChild(choices);
    const pagenum = document.createElement("div");
    pagenum.className = "pagenum";
    pagenum.textContent = pack().title;
    const header = document.createElement("header");
    header.className = "reader-page-header";
    header.appendChild(pagenum);
    right.prepend(header);
    spread.appendChild(right);

    /* ----- 气泡流：stagger 揭示，点右页补完（对齐 VN 点对话框补完的习惯） ----- */
    const segs = parseTextSegs(text, scene.voiceOverrides);
    const bubbleEls: HTMLElement[] = segs.map(s => {
        const b = document.createElement("div");
        const w = whoLabel(s.who);
        b.className = "bubble " + w.cls;
        if (w.name) {
            const who = document.createElement("span");
            who.className = "who";
            who.textContent = w.name;
            b.appendChild(who);
        }
        const txt = document.createElement("span");
        txt.className = "bubble-text";
        txt.textContent = s.text;
        b.appendChild(txt);
        bubblesBox.appendChild(b);
        return b;
    });

    const finish = () => {
        if (seq !== sceneSeq) return; // 已切场景，旧回调作废
        for (const cancel of revealTimers) cancel();
        revealTimers = [];
        bubbleEls.forEach(b => b.classList.add("in"));
        // 记忆库：逐气泡包关键词（气泡是纯文本节点容器，wrapCodexIn 直接可用）
        bubbleEls.forEach(b => wrapCodexIn(b.querySelector(".bubble-text") as HTMLElement, scene));
        right.onclick = null;
        onTextDone();
    };
    bubbleEls.forEach((b, i) => {
        revealTimers.push(readingDelay(() => {
            if (seq !== sceneSeq) return;
            b.classList.add("in");
            if (i === bubbleEls.length - 1) finish();
        }, 350 * (i + 1)));
    });
    if (!bubbleEls.length) finish();
    right.onclick = finish; // 点击补完

    /* ----- 翻页转场：旧页翻出，新页入 ----- */
    flipSpread();
    if (revealed) finish();
}

/* ---------- 暖纸新版横屏阅读器（2026-11-06） ----------
   与旧绘本共用一个 spread 舞台与双缓冲翻页，但右栏换成「收音机」：全部台词一次铺开、
   当前句放大、逐字高亮、固定播放行，选项与自由输入统一进底部 .book-action-panel。
   左页只留画面与场景自身声明的触点——不再为选项物化 hotspot（避免和右栏重复）。
   逐句播放/暂停/恢复/静音兜底全部在 landscape-reader.ts，本模块只搭壳。 */

export interface BookRadioSceneHooks {
    startId?: string;
    paused?: boolean;
    complete?: boolean;
    restore?: boolean;
    /** A4：AI 承接文本（dynamicCue）的回应语言，透传给句级播放与预热 */
    responseLang?: "zh" | "en";
    /** look-ahead reply owner（spec §7.2），原样透传 LandscapeRadioReader */
    owner?: import("./audio-cache").ReplyOwnerHandle | null;
    /** PCM 首 chunk 的生成期预连接（2026-11-28），原样透传 LandscapeRadioReader */
    pcm?: import("./tts-transport").PcmPreconnect | null;
    /** chunk preparation lease 回调：reader 不持有全局 preparation，只通知 engine */
    releasePreparation?: () => void;
    onPrepared?: (handle: import("./speech").PreparedSpeechChunk) => void;
    decorate?: (line: HTMLElement) => void;
    onSettled: () => void;
    onPresent?: (unit: StreamUnit, index: number) => void;
    /** 真实字幕进度（story-act-cues）：读到的页内码点索引，透传 LandscapeRadioReader */
    onCharIndex?: (unit: StreamUnit, readTo: number) => void;
    /** 翻页/停止：只取消当前效果，透传 LandscapeRadioReader */
    onStopAudio?: () => void;
    onComplete?: () => void;
}

const BOOK_FONT_OPTIONS: { value: string; label: string; text: string }[] = [
    { value: "standard", label: "reader.font_standard", text: "A" },
    { value: "large", label: "reader.font_large", text: "A+" },
    { value: "xlarge", label: "reader.font_xlarge", text: "A++" },
];

/** 字号三档按钮：事件由 settings.ts 的事件委托接线（随场景重渲不重复绑定），这里只出节点与初始态 */
function bookFontControls(): HTMLElement {
    const box = document.createElement("div");
    box.className = "book-radio-fonts";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", t("reader.book_font"));
    const current = document.documentElement.dataset.bookFont || "large";
    for (const option of BOOK_FONT_OPTIONS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.bookFont = option.value;
        btn.setAttribute("aria-pressed", String(option.value === current));
        btn.title = t(option.label);
        btn.textContent = option.text;
        box.appendChild(btn);
    }
    return box;
}

/** 收音机铺底：右栏 40% 乳白要透出「本场景同一张画」，所以把左页用的
 *  scene.book.art || scene.background 也铺到 spread 上（cover/center，与 .page-scene 同口径）。 */
function applyRadioBackdrop(spread: HTMLElement, scene: Scene): void {
    const art = scene.book?.art || scene.background;
    if (!art) { clearRadioBackdrop(spread); return; }
    applyStageEnvironment(spread, scene);
    spread.style.setProperty("--book-radio-art", `url("${pack().baseUrl + art}")`);
}

/** 双缓冲复用：旧绘本/玩法页接管 spread 时摘掉收音机铺底，免得旧版式带着上一场景的插画。 */
function clearRadioBackdrop(spread: HTMLElement): void {
    spread.style.removeProperty("--book-radio-art");
    spread.style.backgroundImage = "";
    delete spread.dataset.environment;
    spread.classList.remove("underwater", "surface");
}

export function renderSceneBookRadio(scene: Scene, units: readonly StreamUnit[], key: string,
                                    hooks: BookRadioSceneHooks): LandscapeRadioReader {
    resetBook();
    ensureSpreads();
    parkChromeVN(); // 共享节点先归位，避免清空 spread 时销毁立绘/聆听条
    const seq = ++sceneSeq;
    const spread = back!;
    spread.innerHTML = "";
    spread.classList.remove("collect-mode");
    spread.classList.add("book-radio");
    applyRadioBackdrop(spread, scene);

    /* ----- 左页：画面（构图复用旧绘本；只挂场景自身声明的触点） ----- */
    spread.appendChild(buildLeftPage(scene, true, key, { codexPages: "wait" }));

    /* ----- 右栏：标题/字号 → 歌词 → 固定播放行 → 统一行动区 ----- */
    const right = document.createElement("div");
    right.className = "page-text radio-panel";
    const header = document.createElement("header");
    header.className = "book-radio-header";
    const title = document.createElement("span");
    title.className = "book-radio-title";
    title.textContent = pack().title;
    header.append(title, bookFontControls());
    // 字号键平时收起（CSS :hover/:focus-within 展开），触屏没有 hover：点一下标题行即展开
    header.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "mouse") header.classList.add("fonts-revealed");
    });
    const caption = document.createElement("div");
    caption.className = "book-radio-caption";
    caption.setAttribute("aria-live", "polite");
    const lyrics = document.createElement("div");
    lyrics.className = "book-radio-lyrics";
    caption.appendChild(lyrics);
    const transport = document.createElement("div");
    transport.className = "book-radio-transport";
    const action = document.createElement("div");
    action.className = "book-action-panel";
    action.appendChild(listenBar()); // isSpecialListen 场景沿用引擎的聆听条（结束后按钮进 .book-choices）
    const choices = document.createElement("div");
    choices.className = "book-choices";
    action.appendChild(choices);
    right.append(header, caption, transport, action);
    spread.appendChild(right);

    flipSpread();

    const { startId, paused, complete, restore, onPresent, onComplete, ...radioOpts } = hooks;
    let restorePending = !!restore;
    const reader = new LandscapeRadioReader({ lyrics, transport, panel: right }, units,
        {
            ...radioOpts,
            sceneKey: key,
            specialListen: !!scene.isSpecialListen,
            // 句级翻页同步热点、镜头导演轨与说话者；pages 不命中的热点保持隐藏。
            onPresent: (unit: StreamUnit, index: number) => {
                activeCodexHotspots?.setPage(unit.sourcePageId || null);
                const left = front?.querySelector<HTMLElement>('.page-scene');
                if (left) updateBookCamera(scene, key, left, unit.sourcePageId, restorePending);
                restorePending = false;
                presentActiveSpeaker(unit);
                onPresent?.(unit, index);
            },
            onComplete: () => {
                clearActiveSpeaker();
                onComplete?.();
            },
        });
    right.onclick = () => { if (seq === sceneSeq) reader.settle(); }; // 点右栏提前结算（沿用旧绘本习惯）
    if (uiV2Enabled()) {
        const activateCaption = () => {
            if (seq !== sceneSeq) return;
            if (caption.dataset.advanceReady === "1") {
                triggerCardAdvance();
                return;
            }
            reader.replayCurrent();
            pulseReplayFeedback(caption);
        };
        caption.addEventListener("click", (e) => {
            if ((e.target as Element | null)?.closest(".codex-link, a, button")) return;
            e.stopPropagation();
            activateCaption();
        });
        caption.addEventListener("keydown", (e) => {
            if (caption.dataset.advanceReady !== "1") return;
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                triggerCardAdvance();
            }
        });
        activeCaptionDragCleanup?.();
        activeCaptionDragCleanup = attachDraggableCaption(caption);
    }
    if (startId) activeCodexHotspots?.setPage(startId); // 断点/续玩直接落在命中页，不等首句回调
    reader.start(startId, !!paused || !!complete);
    if (complete) reader.settle(); // 断点已读完：直接恢复选项，不重播
    return reader;
}

/* ---------- hotspot 物化（选项打字播完后上左页；engine.mountChoices 调用） ----------
   第二参 voiceHotspot：freeInput 场景且语音可用时，追加内置话筒 hotspot（2026-09-28 发现率优化）。
   它是引擎行为而非包数据（不动 story.json schema）——「说话」也是一种选择，用孩子已会的「点发光的东西」语言表达。 */
export interface HotspotOptions {
    host?: HTMLElement | null;
    /** 舞台上关掉 `y < 40 ? y + 10` 纸签下移，锚点必须等于声明坐标 */
    anchorOffset?: boolean;
    /** 舞台上关掉纸签边缘钳制（舞台标签绝对定位、不参与按钮宽度） */
    clamp?: boolean;
}

export function renderHotspots(scene: Scene, _voiceHotspot = false, options: HotspotOptions = {}): void {
    const left = options.host ?? front?.querySelector<HTMLElement>(".page-scene .stage-actors") ?? null;
    if (!left) return;
    const anchorOffset = options.anchorOffset ?? true;
    const clamp = options.clamp ?? true;
    left.querySelectorAll(".hotspot").forEach(h => h.remove());
    const choices = scene.choices || [];
    let any = false;
    for (const h of scene.book?.hotspots || []) {
        const c = choices[h.choice];
        if (!c) continue;
        any = true;
        const presentation = resolveChoicePresentation(c, currentAgeBand());
        const btn = document.createElement("button");
        btn.className = "hotspot";
        btn.classList.add(`age-choice-${presentation.style}`);
        btn.dataset.choiceIndex = String(h.choice); // 选项朗读高亮映射（与右栏按钮同下标）
        btn.style.left = h.x + "%";
        btn.style.top = (anchorOffset && h.y < 40 ? h.y + 10 : h.y) + "%"; // 上方纸签略下移，延续旧标签在图标下方的布局
        if (options.host) btn.style.pointerEvents = "auto"; // game-canvas 继承 game-overlay 的 pointer-events:none，舞台上热点必须自己恢复命中
        btn.dataset.actor = h.actor;
        btn.setAttribute("aria-label", presentation.label);
        const art = document.createElement("span");
        art.className = "actor";
        if (h.flip) art.style.transform = "scaleX(-1)"; // 镜像加在图标上：按钮自身 transform 承担居中定位，不能占用
        if (options.host && h.artTarget) {
            btn.classList.add('art-hotspot');
            btn.style.left = h.artTarget.x + '%';
            btn.style.top = h.artTarget.y + '%';
            btn.style.width = h.artTarget.width + '%';
            btn.style.height = h.artTarget.height + '%';
            btn.dataset.soundX = String(h.x);
            btn.dataset.soundY = String(h.y);
            btn.dataset.labelAbove = String(h.artTarget.y > 55);
            art.hidden = true;
        } else void loadActor(h.actor).then(svg => { if (svg && art.isConnected) art.innerHTML = svg; });
        btn.appendChild(art);
        const label = document.createElement("span");
        label.className = "label story-choice-bubble";
        const detail = presentation.label.match(/^(.*?)([（(].*[）)])$/);
        const title = document.createElement("span");
        title.className = "hotspot-title";
        title.textContent = detail ? detail[1] : presentation.label;
        label.appendChild(title);
        if (detail) {
            const hint = document.createElement("span");
            hint.className = "hotspot-hint";
            hint.textContent = detail[2];
            label.appendChild(hint);
        }
        btn.appendChild(label);
        btn.onclick = (e) => {
            e.stopPropagation();
            clearChoiceHighlight();
            navFn(c.next, c.text);
        };
        left.appendChild(btn);
    }
    // 合并纸签比旧图标更宽：按实际尺寸限制在左页内，保留包里的定位意图。
    // 舞台上（clamp:false）纸签绝对定位、pointer-events:none，关掉钳制，锚点 = 声明坐标。
    if (clamp) requestAnimationFrame(() => {
        if (!left.isConnected || !left.clientWidth || !left.clientHeight) return;
        left.querySelectorAll<HTMLElement>(".hotspot").forEach(btn => {
            const halfW = btn.offsetWidth / 2 + 8;
            const halfH = btn.offsetHeight / 2 + 8;
            const x = parseFloat(btn.style.left) / 100 * left.clientWidth;
            const y = parseFloat(btn.style.top) / 100 * left.clientHeight;
            btn.style.left = Math.max(halfW, Math.min(left.clientWidth - halfW, x)) / left.clientWidth * 100 + "%";
            btn.style.top = Math.max(halfH, Math.min(left.clientHeight - halfH, y)) / left.clientHeight * 100 + "%";
        });
    });
    // 有物化选项时给第一次读绘本的孩子一句提示
    if (any && !sessionStorage.getItem("taka_book_hinted")) {
        sessionStorage.setItem("taka_book_hinted", "1");
        const hint = document.createElement("div");
        hint.className = "flip-hint";
        hint.innerHTML = uiIcon("tap") + t("book.tap_glow");
        left.appendChild(hint);
        setTimeout(() => hint.remove(), 6000);
    }
}

/* ---------- 玩法分发（2026-10-03 mechanic 组件化 Phase 2，plan: docs/superpowers/plans/2026-10-03-mechanic-component-architecture.md） ----------
   场景声明 mechanic → 包级 mechanics 查声明 → registry 按 type 找组件 → 交出画布（左页 host + 整页 spread）。
   本模块/引擎不认识任何具体玩法；声明缺失或类型未注册时 fail-soft 退化普通书页（文本流可读、选项可用）。
   新玩法接入 = mechanics/<type>.ts 实现组件 + registry.ts 加一行 import + story.json 加声明。 */
let activeMechanic: MechanicHandle | null = null;
let mechanicScope: AbortController | null = null;
let mechanicAchFn: ((id: string) => void) | null = null;
let activeInteractionStage: InteractionStage | null = null;

/** 玩法成就回调注入（engine 模块尾部调用，同 initBookNav 模式）：组件经 ctx.unlockAchievement 触发 */
export function initMechanicAchievement(fn: ((id: string) => void) | null): void { mechanicAchFn = fn; }

/** 离开玩法场景时调用（engine.renderScene 顶部 + exitToShelf）：还原立绘/卸监听/摘布局类；无玩法时为空操作 */
export function cleanupMechanic(): void {
    mechanicScope?.abort();mechanicScope=null;
    activeInteractionStage?.destroy();activeInteractionStage=null;
    vnTouchBounds?.disconnect();vnTouchBounds=null;
    activeTouches?.cleanup();activeTouches=null;vnTouches?.remove();vnTouches=null;
    activeCodexHotspots?.destroy();activeCodexHotspots=null;
    activeCaptionDragCleanup?.();activeCaptionDragCleanup=null;
    try {
        activeMechanic?.cleanup();
    } finally {
        activeMechanic = null;
        // 玩法异常中断时 otter.ts 的 cleanup 可能没跑到，3D 舞台不能被残留类永久关掉。
        document.body.classList.remove("otter-active");
    }
    if (gameShell()?.canvas.contains(figure())) parkChromeVN();
    destroyGameShell();
}

/** 玩法场景渲染：宿主建全屏 game-shell（全视口背景 + 原画比例 contain 画幅）→ 组件挂载。
 *  组件的 onDone/埋点等回调都发生在 shell 挂载之后；离开场景由 cleanupMechanic 统一销毁。 */
export function renderSceneMechanic(key: string, scene: Scene, onDone: () => void): void {
    const decl = scene.mechanic ? pack().mechanics?.[scene.mechanic] : undefined;
    const comp = decl ? getMechanic(decl.type) : undefined;
    if (!comp || !decl) {
        console.warn("[mechanics] 玩法声明缺失或类型未注册，退化普通书页:", scene.mechanic);
        mechanicFallback(scene, decl, onDone, key);
        return;
    }
    const surface = document.body.classList.contains('portrait-reader') ? 'portrait' : 'book';
    const baseCtx = {
        sceneKey: key,
        scene,
        decl,
        nav: (next: string, choiceText: string, generated?: string, responseLang?: "zh" | "en") => navFn(next, choiceText, generated, responseLang),
        unlockAchievement: (id: string) => mechanicAchFn?.(id),
        onDone,
    };
    resetBook();
    parkChromeVN();
    const shell = mountGameShell({ scene, sceneKey: key, surface, art: scene.book?.art ?? scene.background });
    const host = document.createElement('div');
    host.className = 'game-scene-content';
    shell.canvas.append(host);
    paintSceneContents(scene, host, false, { paintArt: false });
    // Every mechanic starts with authored narration; activities may replace it
    // with their own reply/cue controller when the interaction advances.
    mountGameNarration(shell, scene, key, { auto: false });
    activeMechanic = mountMechanic(comp, {
        ...baseCtx, surface, host, spread: shell.overlay, game: shell,
    });
}

/** 交互舞台（任意 scene.interactions）：全屏 Game Mode，正文首行进 HUD/说明栏，
 *  画面内容（背景/decor/actors/塔卡）铺进 game-canvas，触点与 hotspot 同宿主物化。
 *  A5（spec §3）：故事选项热区与选项挂载等旁白呈现完成——已听过/手动旁白（arms）立即挂，
 *  静音按呈现口径即时推进，音频失败放行不迟到；玩法触点不等旁白，始终立即可用。
 *  离开场景由 cleanupMechanic/resetBook 统一销毁。 */
export function renderSceneInteractionStage(key: string, scene: Scene, onTextDone: () => void, reply?: string,
                                            responseLang?: "zh" | "en"): void {
    resetBook();
    parkChromeVN();
    clearBookStage(); // 收音机/绘本页不留在游戏模式背后（离开舞台后由 ensureSpreads 重建）
    const surface: GameSurface = document.body.classList.contains('portrait-reader') ? 'portrait' : 'book';
    const shell = mountGameShell({ scene, sceneKey: key, surface, art: scene.book?.art ?? scene.background });
    paintSceneContents(scene, shell.canvas, true, { paintArt: false });
    shell.slot('narrative').classList.add('stage-narrative');
    if (reply) shell.slot('narrative').classList.add('reply-beat');
    shell.setStatus('');
    const auto = !scene.interactions?.some(it => it.kind === 'arms') || !!reply;
    const heard = isSceneHeard(pack().id, key);
    let revealed = false;
    const reveal = (completed: boolean) => {
        if (revealed) return;
        revealed = true;
        if (completed) markSceneHeard(pack().id, key);
        stage.revealHotspots(); // 选项热区此刻才存在；旁白期间没有透明热区
        onTextDone();
    };
    // 旁白播放器必须先于触点挂载：scene-touches 的 arms 处理器在挂载时捕获
    // gameNarration(shell)，后挂会让 player 捕获为 undefined，response 拍永不显示。
    mountGameNarration(shell, scene, key, {
        reply, auto, responseLang,
        reveal: auto && !heard ? reveal : undefined,
    });
    const stage = mountInteractionStage({
        scene, key, shell,
        hotspots: host => renderHotspots(scene, false, { host, anchorOffset: false, clamp: false }),
    });
    activeInteractionStage = stage;
    activeTouches = stage.touches;
    if (!auto || heard) reveal(heard); // 手动旁白（arms）或已听过：不等旁白，立即挂
}

function mechanicFallback(scene: Scene, decl: unknown, done: () => void, key: string): void {
    if(!mechanicScope || mechanicScope.signal.aborted)mechanicScope=new AbortController();
    const scope=mechanicScope;
    const next = (decl as {next?:string} | undefined)?.next ?? scene.next;
    const complete = async () => {
        await done();
        if(scope.signal.aborted)return;
        if (scene.choices?.length || scene.next) return;
        const box=document.body.classList.contains('book-mode')?bookChoicesEl():document.getElementById('choices')!;
        const button=document.createElement('button');button.className='choice-btn mechanic-fallback';
        const target=next && pack().scenes[next]?next:pack().restartScene;
        button.textContent=t('engine.continue');button.onclick=()=>navFn(target,'');box.append(button);
    };
    if(document.body.classList.contains('book-mode'))renderSceneBook(scene,scene.text,complete,key);
    else typeText(scene.text,complete);
}

function mountMechanic(comp: import('./mechanics/types').MechanicComponent,
    ctx: Omit<import('./mechanics/types').MechanicCtx,'canvas'|'controls'|'signal'|'playback'|'state'|'navigation'>): MechanicHandle {
    const scope=mechanicScope=new AbortController(),reasons=new Set<string>();
    const state=captureStoryState();
    const nav:typeof ctx.nav=(...args)=>{if(!scope.signal.aborted)ctx.nav(...args);};
    const release=(reason:string)=>{const id=`mechanic:${ctx.sceneKey}:${reason}`;reasons.delete(id);playbackHolds.set(id,false);};
    scope.signal.addEventListener('abort',()=>{for(const id of reasons)playbackHolds.set(id,false);reasons.clear();},{once:true});
    try {
        return comp({...ctx,nav,canvas:ctx.host,controls:ctx.spread,signal:scope.signal,
            onDone(){if(!scope.signal.aborted)ctx.onDone();},
            unlockAchievement(id){if(!scope.signal.aborted)ctx.unlockAchievement(id);},
            playback:{hold(reason){if(scope.signal.aborted)return;const id=`mechanic:${ctx.sceneKey}:${reason}`;reasons.add(id);playbackHolds.set(id,true);},release},
            navigation:{request:(next,choice='',generated,responseLang)=>nav(next,choice,generated,responseLang)},
            state:{read<T>(){return (state.read().mechanics as Record<string,T> | undefined)?.[ctx.sceneKey];},
                write<T>(value:T){state.patch({mechanics:{...(state.read().mechanics as Record<string,unknown>??{}),[ctx.sceneKey]:value}});}}});
    } catch(error) {
        scope.abort();console.warn('[mechanics] mount failed',error);
        const actor=figure();const layer=document.querySelector('.portrait-characters');
        if(layer)layer.append(actor);else parkChromeVN();
        ctx.host.replaceChildren();mechanicFallback(ctx.scene,ctx.decl,ctx.onDone,ctx.sceneKey);
        return {cleanup(){}};
    }
}

/** Narrow-screen novel mode uses the same optional picture gestures. */
export function renderVNTouches(scene:Scene,key:string):void{
 if(!scene.interactions?.length)return;
 const stage=document.getElementById('stage')!,dialog=document.getElementById('dialog')!,actor=figure();
 const choices=document.getElementById('choices');
 const host=document.createElement('div');host.className='vn-touch-host';stage.append(host);vnTouches=host;
 // VN text grows in normal flow on phones. Keep picture gestures above its
 // actual top edge instead of positioning them against the full page height.
 // 横屏时下边界同时让开对话框与选项；选项顶边异常落到互动层上方时，
 // 退回正文顶边，避免可用高度被算成 0、触点被排到视口外。
 const fit=()=>{
  if(document.body.classList.contains('portrait-reader')) {
   host.style.removeProperty('top');host.style.removeProperty('height');return;
  }
  const origin=stage.getBoundingClientRect(),text=dialog.getBoundingClientRect();
  const choicesTop=choices&&choices.getClientRects().length?choices.getBoundingClientRect().top:Infinity;
  const top=Math.max(0,actor.getBoundingClientRect().top-origin.top);
  const lowerEdge=choicesTop>top?Math.min(text.top,choicesTop):text.top;
  host.style.top=top+'px';
  host.style.height=Math.max(0,lowerEdge-origin.top-top-12)+'px';
 };
 fit();vnTouchBounds=new ResizeObserver(fit);
 for(const element of [stage,dialog,actor])vnTouchBounds.observe(element);
 if(choices)vnTouchBounds.observe(choices); // 选项区出现/换行也会改变上边界
 activeTouches=mountSceneTouches(scene,key,host);
}
