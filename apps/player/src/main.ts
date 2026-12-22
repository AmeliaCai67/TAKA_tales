import { bootStories, setBootStories, loadPack, pickStory, nextChapterAction } from "./story-navigation";
import { customizationEnabled } from "./taka-customization";
import { applyTakaLook, defaultTakaLook, loadTakaLook } from "./taka-look";
import { computeBookMode } from "./layout";
import { initOverlayTracking } from './overlays';
import { switchLang, setLanguageRefreshHandler } from "./language-switch";
import { splashProgress, splashHide } from "./boot-splash";
// 入口：i18n → 故事索引 → 首个故事包 → 各子系统初始化 → 启动门 → 书架
import "./styles.css";
import { initSoundEffects } from "./sfx";
import { narrationHasFocus } from "./audioPriority";
import { initShell } from "./shell";
import "./reader-stage.css";
import "./energy-guide.css";
import "./portrait-reader.css";
import "./pre-sequence.css";
import "./collections.css";
import "./codex-hotspots.css";
import "./pickers.css";
import "./age-band.css";
import "./age-guide";
import "./mechanics/ui.css";
import "./ui-v2.css";
import "./ui-v3-toon.css";
import { initTheme } from "./theme";
import { initUiV2, registerUiSpeechActions } from "./ui-v2";
import { disableUiV3Toon, initUiV3Toon } from "./ui-v3-toon";
import { mountToonOverlay } from "./toon-stage/toon-overlay";
import { initChoiceLinkHover } from "./choice-speech-highlight";
initTheme();
const isUiV2 = initUiV2();
const isUiV3Toon = initUiV3Toon();
import { initI18n, applyStatic, t, lang } from "./i18n";
import { loadStoriesIndex } from "./story";
import type { StoryMeta } from "./story";
import { setPack, pack } from "./pack";
import { initSettingsPanel, speechPref, showStatus, setExitToShelfHandler, setLogoutHandler, setIsLoggedInFn, setDrawerCollections, setParentDashboardHandler, setVoiceCapabilityFn } from "./settings";
import { voiceCapable } from "./free-input";
import { openParentDashboard } from "./parent-gate";
import {
    initAudioAssets, initSpeech, speakStory, stopSpeech, sceneAudioIdle, unlockStoryAudio
} from "./speech";
import { initAchievementData, initAchievements, migrateLegacyAchievements } from "./achievements";
import { initStickerWall } from "./sticker-wall";
import { initAuth, setAfterChildSelect, logoutEverywhere } from "./auth";
import {  getCurrentText, getCurrentSceneKey, setShelfReturn, setNextChapter, exitToShelf, setBookMode, isBookMode, refreshCurrentScene, initEnergyLamp } from "./engine";
import { initShelf, showShelf, shelfVisible } from "./shelf";
import { lastStoryId } from "./progress";
import { ensureAnonId } from "./anon";
import { initJourneyLog, initArchive, openArchive } from "./archive";
import { initCodex, hydrateCodex, openCodexPanel } from "./codex";
import { session } from "./session";
import { applyGuestUrlOverride, isAgeBand, syncAgeBandUi, syncPinyinUi, shouldAskGuestAgeBand, askGuestAgeBand, initGuestAgeBandPicker } from "./age-band";
import { preloadImages } from "./preload";
import { clearBadge } from "./badge";
import { ENGINE_PIECE_URLS, mountTakaFigures } from "./scene-host";
import { installAudioDebug } from "./audio-debug";
import { initActiveSpeaker } from './active-speaker';
import { prefetchOpeningCgForCurrentPack, primeOpeningCgCacheForCurrentPack } from "./prelude-cg-cache";

// 内测远程诊断：?debug=1 动态加载 eruda 控制台（不进正式用户的关键路径，脚本加载失败静默）
if (new URLSearchParams(location.search).get("debug") === "1") {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/eruda@3";
    s.onload = () => window.eruda?.init();
    document.head.appendChild(s);
}

// 真机录音调试：默认不挂界面。?debug_audio=1 或设置按钮连点 5 次才出现，不写 localStorage。
installAudioDebug();

function applyCurrentTakaLook(): void {
    applyTakaLook(customizationEnabled() ? loadTakaLook(pack().id) : defaultTakaLook());
}

/** 游客首次进入故事前弹出年龄选择；已选/登录/URL 覆盖均直接放行。 */
function guardedPickStory(s: StoryMeta): void {
    if (shouldAskGuestAgeBand()) {
        askGuestAgeBand(() => pickStory(s));
        return;
    }
    pickStory(s);
}

function guardedNextChapterAction() {
    const act = nextChapterAction();
    if (!act) return null;
    return { ...act, go: () => {
        if (shouldAskGuestAgeBand()) {
            askGuestAgeBand(act.go);
            return;
        }
        act.go();
    }};
}

// 启动门：浏览器要求用户手势后才能播放音频（Audio 元素同样受自动播放策略约束）。
// 唤醒动画结束后进入书架，由读者选择故事；已有断点仍在选书后恢复。
function initStartGate(): void {
    initShell(() => {
        prefetchOpeningCgForCurrentPack();
        return showShelf(bootStories);
    }, unlockStoryAudio);
    document.getElementById("lang-toggle")?.addEventListener("click", () => {
        void switchLang(lang === "zh" ? "en" : "zh");
    });
}

async function boot(): Promise<void> {
    splashProgress(5);
    await initI18n();          // i18n 最先：后续所有 UI 文案都要 t()
    applyStatic();             // index.html 静态文案
    // 年龄段：游客 URL 覆盖仅本次页面会话，登录态忽略；缺省/损坏回退 5-6
    const urlBand = new URLSearchParams(location.search).get("ageBand");
    if (urlBand && isAgeBand(urlBand)) applyGuestUrlOverride(urlBand);
    syncAgeBandUi();
    syncPinyinUi();
    splashProgress(10);
    let first: StoryMeta | undefined;
    try {
        const stories = await loadStoriesIndex();
        setBootStories(stories);
        splashProgress(15);
        const last = lastStoryId(stories.map(s => s.id));
        first = stories.find(s => s.id === last) || stories[0];
        setPack(await loadPack(first ? first.id : "ch01-wind"));
        splashProgress(20);
    } catch (e) {
        splashHide();
        showStatus(t("engine.pack_load_fail"), 0);
        throw e;
    }
    document.title = t("misc.doc_title") + " - " + pack().title;
    // 说话人标签：从包取（zh=塔卡 / en=TAKA）
    const spLabel = document.getElementById("speaker-label");
    if (spLabel) {
        const tk = Object.entries(pack().speakers).find(([, v]) => v === "taka");
        spLabel.textContent = tk ? tk[0] : t("misc.doc_title");
    }

    // manifest 先就位（3s 超时容忍），保证点封面时 prologue 的 mp3 能同步起播
    await Promise.race([
        initAudioAssets(),
        new Promise(r => setTimeout(r, 3000))
    ]);
    splashProgress(25);
    // 只预载引擎内置的小 SVG 件；封面与章节背景改为进书架/进章时按需加载，
    // 避免启动门前下载全量章节图（4G 实测曾 >5MB、首屏 13s）。失败/超时仍由 preload 兜底。
    await preloadImages(ENGINE_PIECE_URLS, (done, total) => {
        if (total > 0) splashProgress(25 + Math.round((done / total) * 65));
    });
    splashProgress(90);
    await mountTakaFigures();
    if (isUiV3Toon && !mountToonOverlay()) {
        // 挂载失败时清掉内存里的 3.0 开关，热点和对白框回到 2.0。
        disableUiV3Toon();
    }
    applyStatic();
    initSettingsPanel();
    initOverlayTracking();
    initGuestAgeBandPicker();
    initSpeech();
    registerUiSpeechActions({ speak: text => speakStory(text), stop: () => stopSpeech() });
    if (isUiV2) initChoiceLinkHover();
    initAchievementData();   // 成就表来自故事包
    initAchievements();
    initStickerWall();       // 3-4 纯图片贴纸墙入口（按年龄段判定，与成就墙各自独立）
    migrateLegacyAchievements(); // 旧版全局成就池 → 游客池一次性迁移（未登录才迁；已登录由服务端拉回）
    initJourneyLog();        // 如我所书：旅程日志抽屉（故事页 📖）
    setDrawerCollections(() => { clearBadge("books"); void openArchive(); }, () => { clearBadge("codex"); void openCodexPanel(); });
    initArchive();           // 如我所书：我的书架浮层（关闭按钮）
    initCodex();             // 记忆库：关键词点击委托
    await initAuth();        // 静默恢复登录态；选中孩子则拉断点与成就
    syncAgeBandUi();         // 登录态恢复后重新评估年龄（URL 覆盖仅对游客有效）
    syncPinyinUi();          // 登录态恢复后重新评估拼音偏好
    applyCurrentTakaLook();
    splashProgress(95);
    await hydrateCodex();    // 恢复态必须先就绪；否则快速续玩收集页会把已录入物品显示成未收集。
    if (!session.token) void ensureAnonId(); // 游客预注册匿名设备 ID（静默失败，本地照玩）

    initShelf(guardedPickStory);
    setLanguageRefreshHandler(() => {
        if (shelfVisible()) void showShelf();
        else if (getCurrentSceneKey()) refreshCurrentScene();
    });
    setShelfReturn(showShelf); // 结局场景「回到书架」
    setNextChapter(guardedNextChapterAction); // 结局场景「下一章」主行动（2026-10-07 章节衔接）
    setExitToShelfHandler(exitToShelf); // 设置面板「保存并返回书架」
    const exitBtn = document.getElementById("exit-to-shelf")!;
    if (isUiV2) {
        const iconSpan = exitBtn.querySelector<HTMLElement>("span[aria-hidden='true']");
        if (iconSpan) {
            iconSpan.innerHTML = `<svg class="ui-v2-back-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`;
        }
    }
    exitBtn.onclick = () => exitToShelf(); // P0-1 全局常驻退出
    setLogoutHandler(logoutEverywhere); // 设置面板「退出登录」（2026-09-02）
    setParentDashboardHandler(openParentDashboard); // 设置抽屉「家长后台」（阻塞-2）
    setVoiceCapabilityFn(voiceCapable); // 设置抽屉「语音说明」与 free-input 共用同一能力判断（UX-01）
    setIsLoggedInFn(() => !!session.token);
    // 切龄：取消旧在途生成/口播并原地刷新当前场景（不重复扣电、不重建会话）
    document.addEventListener("taka-age-band-change", () => {
        syncPinyinUi();
        if (!shelfVisible() && getCurrentSceneKey()) refreshCurrentScene();
    });
    // 允许自由发挥开关：立即在当前场景显示或隐藏自由输入栏与语音按钮
    document.addEventListener("taka-free-input-pref-change", () => {
        if (!shelfVisible() && getCurrentSceneKey()) refreshCurrentScene();
    });

    // 玩途中旋转/拉宽/调高窗口：只要横竖屏方向或 bookMode 变化即切换；
    // 软键盘弹出或地址栏收起不改变横竖屏与 bookMode，会直接早退不打断输入。
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let portrait = matchMedia('(orientation: portrait)').matches;
    window.addEventListener("resize", () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            const bm = computeBookMode();
            const nextPortrait = matchMedia('(orientation: portrait)').matches;
            const orientationChanged = nextPortrait !== portrait;
            portrait = nextPortrait;
            if (bm === isBookMode() && !orientationChanged) return;
            setBookMode(bm);
            if (!shelfVisible() && getCurrentSceneKey()) refreshCurrentScene();
        }, 250);
    });
    // 书架上的孩子切换即时反映；记忆库状态同步水合（孩子 × 词条隔离）
    setAfterChildSelect(async () => { await hydrateCodex(); applyCurrentTakaLook(); syncAgeBandUi(); syncPinyinUi(); if (shelfVisible()) await showShelf(); });
    initStartGate();
    initEnergyLamp(); // 启动门：初始化外圈 100% 与开关数据属性
    splashProgress(100);
    splashHide();
    // 启动门展示后只读一次本地 CG 缓存（不触网）；网络预取等用户真正进入书架后再启动。
    // 其余故事图片不再在门/书架期间全量预取，避免弱网首屏被几十张图拖慢。
    primeOpeningCgCacheForCurrentPack();

    // 首次交互补读：起播竞态漏读时兜住（播放链空闲才补，避免重复）
    document.addEventListener("pointerdown", function once() {
        document.removeEventListener("pointerdown", once);
        if (speechPref.on && getCurrentText() && sceneAudioIdle()) {
            speakStory(getCurrentText());
        }
    });
}

initSoundEffects({ volume: () => speechPref.volume, narrating: () => !sceneAudioIdle() || narrationHasFocus() });
initActiveSpeaker();
boot();
