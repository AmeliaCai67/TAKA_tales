// Voice/text input owns recognition and scene-local cleanup. Narrative transitions are injected.
// P0-2（spec §5）：语音「可以尝试」才显示入口；权限不预检、失败立即收敛且不永久锁死；
// 打字不再作为儿童退路（无常驻打字行/短按展开/上滑编辑/20s 救援），亲子文本走独立的「家长帮写」。
import { createVoiceSession, type VoiceSession, type FinishReason, type SpeechRecognitionResultListLike } from './voice-session';
import { voiceInputRejectReason } from './voice-input-guard';
import { mountVoiceControl, type VoiceControl } from './voice-control';
import { createAliyunAsrAdapter } from './aliyun-asr-adapter';
import { audioDebugMarkRelease, audioDebugNotePaint } from './audio-debug';
import { primeVoiceCaptureAudio, type VoiceCaptureDeps } from './voice-capture';
import { storyState } from './story-state';
import { type VoiceCapability } from './voice-capability';
import {unlock,showAchievementToast} from './achievements';
import { markAgeGuideUsed } from './age-guide';
import { beginVoiceRecording, isVoiceRecording, onVoiceRecordingChange } from './voice-recording';
import { mountVoiceDiscovery } from './voice-discovery';
import { ICON_MIC } from './icons';
import { uiIcon } from './ui-icons';
import { showStatus, requestExitToShelf, speechPref } from './settings';
import { matchesExitIntent } from './exit-intent';
import { requestStoryReply, generationError } from './generation-client';
import { reportEvent } from './events';
import { createGenerationWait, type GenerationWait } from './generation-wait';
import { createGenerationPad, createBrowserPadDocumentDeps, PAD_FADE_MS, type GenerationPad } from './generation-pad';
import { narrationHasFocus } from './audioPriority';
import { storyAudioDisabled } from './audio-policy';
import { playbackHolds, overlayHolds } from './overlays';
import { t, lang, waitWordPool } from './i18n';
import { detectInputLanguage } from './input-language';
import { voiceGuidanceKind } from './voice-guidance';
import { setFigureState } from './scene-presentation';
import { consumeTakaReaction, cancelTakaReaction } from './taka-reaction';
import { gameShell } from './game-shell';
import { gameNarration } from './game-narration';
import { beginVoiceWait, endVoiceWait, writeWaitStatus, writeWaitBubble } from './voice-wait';
import { pack } from './pack';
import { registerParentWriteAction } from './ui-v2';
import type { Scene } from './story';
import type { GenCtx, StoryAct } from './engine-types';
import type { PcmPreconnect } from './tts-transport';
interface InputContext {
    bookMode: boolean; sceneKey: string; currentText: string;
    afterNarration?: (action: () => void) => void;
    restoreFigure(): void;
    recordInput?: (text: string) => void;
    render(key: string, ctx?: GenCtx, stay?: boolean): void;
    /** 舞台模式（spec §12.2）：输入/生成界面进 AI 抽屉，动作区只留入口按钮 */
    drawer?: { open(content: HTMLElement, options: { label: string; tone: "chat" | "console" | "naming" | "ai"; onClose?: () => void }): () => void; close(): void };
    /** 两拍交接（stage 抽屉场景，对齐 1335b6e 先例）：回复作为独立一拍呈现（HUD 正文 + TTS，
     *  点按可跳过），播完回调 done 推进下一幕——下一幕用自己的文本（不透传 generated）。
     *  responseLang：本条回复的回应语言（A4），供其动态 TTS 选声线。
     *  pcm：本条回复的生成期预连接（PCM 首 chunk 用一次）。
     *  acts：主路字幕锚点演出（2026-12-06）。 */
    replyBeat?: (text: string, done: () => void, responseLang?: "zh" | "en", pcm?: PcmPreconnect | null, acts?: StoryAct[]) => void;
}
let fiCleanup: (() => void) | null = null; // freeInput 引导 timer 与气泡清理（mountChoices 开头统一调用）
// W1 循环等待词控制器（spec docs/plans/2026-11-20-generation-wait-w1-spec.md）：
// 每个 mountFreeInput 实例创建一个，拥有 t0/timer/可见性监听/词序/owner；
// 提交 begin、终态（成功/失败/取消/离场/新录音）end、cleanupFreeInput dispose。
// 独立停用：localStorage taka_wait_words=0（spec §10：只保留思考演出，不回退固定思考文案）。
let genWait: GenerationWait | null = null;
// W2 固定垫句音频控制器（consolidated plan §3-W2）：与 W1 attempt 同缝但 owner 独立——
// 独立 Audio source（不碰 scenePlayer/stopSpeech），900ms 等待门后启动、800ms 预算、
// hold/旁白焦点/隐藏不叠播，主回复等终态先停垫音。正式素材未入库前默认关闭；
// 仅 localStorage taka_wait_audio=1 或 URL ?taka_wait_audio=1 显式启用，=0 或缺失都不发素材请求。
let waitPad: GenerationPad | null = null;

// 正常回复会同步重挂 free-input；旧控制器需跨过一次 cleanup 才能完成 100ms 淡出。
// 之后的任何再次 cleanup 都是真实接管/离场，会立即 dispose 旧控制器。
let padHandoff: { pad: GenerationPad; timer: ReturnType<typeof setTimeout> | null } | null = null;
let preservePadCleanup = false;
const stopPadHandoff = (): void => {
    const current = padHandoff;
    if (!current) return;
    padHandoff = null;
    if (current.timer !== null) clearTimeout(current.timer);
    current.pad.dispose();
};
const beginPadHandoff = (pad: GenerationPad): void => {
    stopPadHandoff();
    pad.end("fade");
    preservePadCleanup = true;
    setTimeout(() => { preservePadCleanup = false; }, 0); // 只豁免本次同步重挂，不豁免后续用户离场
    const entry: { pad: GenerationPad; timer: ReturnType<typeof setTimeout> | null } = { pad, timer: null };
    entry.timer = setTimeout(() => {
        if (padHandoff !== entry) return;
        padHandoff = null;
        pad.dispose();
    }, PAD_FADE_MS + 60);
    padHandoff = entry;
};

// 本次页面会话发生过服务级失败（start 抛错 / service-not-allowed / network）：
// 不写持久标记，仅将能力状态置为 service-error；入口保留可重试，下次会话恢复 available（spec §6.1）。
let sessionVoiceFailed = false;
/** 阿里云流式 ASR 默认全量开启；localStorage taka_voice_asr=0 可显式退出。
 *  开启时走后端 /api/asr/stream 代理（上游模型由服务端 ASR_MODEL 配置），不要求浏览器 SR；
 *  链路失败在会话内粘性回落浏览器 SR（用户拍板 2026-11-22：fallback 复用现有浏览器 ASR）。
 *  QA 钩子：URL 带 ?taka_voice_asr=1（或 =0）写入 localStorage——真机无 devtools，
 *  一次性访问带参 URL 后选择粘住。 */
function aliyunAsrEnabled(): boolean {
    try {
        const override = new URLSearchParams(globalThis.location.search).get("taka_voice_asr");
        if (override === "1" || override === "0") localStorage.setItem("taka_voice_asr", override);
        return localStorage.getItem("taka_voice_asr") !== "0";
    } catch { return true; }
}
/** 语音输入能力判定（fab/chip/hotspot 共用入口条件）：安全上下文 + 识别器存在 +
 *  权限未被明确拒绝（持久标记）。UA 只允许进入诊断 payload，不再决定 available。
 *  权限 prompt ≠ 不可用；service-error 仍渲染入口供重试。 */
export function voiceCapable(): VoiceCapability {
    if (window.isSecureContext === false) return 'unsupported';
    if (aliyunAsrEnabled()) {
        // 阿里云链路：识别在后端，浏览器只需麦克风捕获能力
        if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
    } else {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) return 'unsupported';
    }
    if (localStorage.getItem("taka_voice_broken") === "1") return 'denied';
    if (sessionVoiceFailed) return 'service-error';
    return 'available';
}
// 权限状态监听（spec §5.1）：拒绝时立即收起当前入口；恢复授权时清除持久标记。
// 只 query/监听，不主动请求权限（弹权限只在用户按住话筒后发生）。
let permWatched = false;
function watchPermissionRecovery(): void {
    if (permWatched) return;
    permWatched = true;
    try {
        const perms = (navigator as { permissions?: { query(d: { name: string }): Promise<{ state: string; onchange: (() => void) | null }> } }).permissions;
        if (!perms?.query) return;
        perms.query({ name: "microphone" }).then(status => {
            const onState = () => {
                if (status.state === "granted") localStorage.removeItem("taka_voice_broken");
                if (status.state === "denied") {
                    localStorage.setItem("taka_voice_broken", "1");
                    document.dispatchEvent(new Event("taka-voice-permission-denied"));
                }
            };
            status.onchange = onState;
            onState();
        }).catch(() => { /* 权限名不支持（老内核） */ });
    } catch { /* 无 Permissions API */ }
}
/** 单次录音状态机（P0 Task 2）：一个 mount 生命周期内复用，dispose 后废弃 */
let voiceSession: VoiceSession | null = null;
/** 共享语音双向滑条控件（P0 Task 3）：负责 VN/竖屏/绘本/舞台的真实入口 UI */
let voiceControl: VoiceControl | null = null;


export function cleanupFreeInput(): void {
    registerParentWriteAction(null);
    cancelTakaReaction();
    const shell = gameShell();
    if (shell) gameNarration(shell)?.cancelActs(); // 舞台回复拍的 act 音效不随 reaction 一起清
    endVoiceWait('generation'); // 卸载/切场景：等待演出先回正，别把歪头带进下一个舞台
    genWait?.dispose(); genWait = null; // W1：先停等待词（timer/监听一并清），再走既有清理
    const preservePad = preservePadCleanup && padHandoff?.pad === waitPad;
    preservePadCleanup = false;
    if (padHandoff && !preservePad) stopPadHandoff();
    if (!preservePad) waitPad?.dispose();
    waitPad = null; // W2：正常交接保留旧 owner 至淡出结束；其余清理立即停音并拆监听
    fiCleanup?.(); fiCleanup = null;
    voiceControl?.dispose(); voiceControl = null; // 切场景/卸载：UI 销毁
    voiceSession?.dispose(); voiceSession = null; // abort，不提交
    // Mechanics return before mountChoices; clear legacy input chrome here too.
    const fab = document.getElementById('mic-fab');
    if (fab) { fab.hidden = true; fab.classList.remove('recording', 'awaiting', 'guiding'); }
}
// 语音入口互斥：VN/竖屏/绘本使用选项区滑条，舞台使用动作区滑条。
// 双向滑动到 1/3 阈值开始录音；轻点页面任意处发送；取消按钮中止。
// #mic-fab 只作历史锚点，不再作为独立入口展示。
export function mountFreeInput(scene: Scene, box: HTMLElement, ctx: InputContext): HTMLDivElement {
    const { bookMode, sceneKey: currentSceneKey, currentText, render } = ctx;
    const drawer = ctx.drawer ?? null;
    let disposed = false;
    // W1 等待词控制器：词池按「本条输入语言」冻结（i18n 注入），与界面语言无关（spec §5）
    genWait = createGenerationWait({
        pools: () => ({ zh: waitWordPool("zh"), en: waitWordPool("en") }),
        // 读屏文案走 #ai-status（.wait-words 压成 1px），头边视觉气泡作为家长辅助提示/轻情绪符号
        statusText: () => document.getElementById("ai-status")?.textContent ?? "",
        writeStatus: writeWaitStatus,
        writeVisual: writeWaitBubble,
        enabled: () => { try { return localStorage.getItem("taka_wait_words") !== "0"; } catch { return true; } },
    });
    // W2 垫音控制器：独立 owner/音源；启动门槛（静音/禁音/hold/旁白焦点/隐藏）在 generation-pad 内裁决
    waitPad = createGenerationPad({
        ...createBrowserPadDocumentDeps(),
        now: () => performance.now(),
        schedule: (fn, ms) => setTimeout(fn, ms),
        cancel: h => clearTimeout(h as ReturnType<typeof setTimeout>),
        hidden: () => document.hidden,
        holdsActive: () => playbackHolds.active,
        onHoldsChange: cb => playbackHolds.subscribe(cb),
        narrationActive: () => narrationHasFocus(),
        narrationEnabled: () => speechPref.on && !storyAudioDisabled(),
        volume: () => speechPref.volume,
        assetUrl: l => `${import.meta.env.BASE_URL}audio/wait-pad/${l}.mp3`,
        enabled: () => {
            try {
                const override = new URLSearchParams(globalThis.location.search).get("taka_wait_audio");
                if (override === "1" || override === "0") localStorage.setItem("taka_wait_audio", override);
                return localStorage.getItem("taka_wait_audio") !== "0";
            } catch { return true; }
        },
    });
    watchPermissionRecovery();
    const capability = voiceCapable(); // 挂载时判定四态：available / denied / unsupported / service-error
    const voiceAvailable = capability === 'available';
    const voiceServiceError = capability === 'service-error';
    const voiceTryable = voiceAvailable || voiceServiceError; // 可渲染真实入口并允许尝试
    const SR = voiceTryable ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
    const inlineVoice = voiceTryable;

    // 三个年龄段共用双向滑条，并保留家长帮写。文本行不常驻，只由家长入口展开。
    let row: HTMLDivElement | null = null;
    let input: HTMLInputElement | null = null;
    let hint: HTMLDivElement | null = null;
    let openTextRow: () => void = () => {};
    let parentEntry: HTMLButtonElement | null = null;
    let openInput: (label: string) => void = () => {};

    row = document.createElement("div");
    row.className = "choice-input fi-row";
    row.hidden = true; // 打字行不再常驻：只由「家长帮写」入口展开
    row.onclick = (e) => e.stopPropagation();

    input = document.createElement("input");
    input.type = "text";
    input.maxLength = scene.freeInputMaxLength ?? 300;
    input.placeholder = t("engine.parent_write_ph");
    row.appendChild(input);

    hint = document.createElement("div");
    hint.className = "fi-hint";
    hint.hidden = true;
    row.appendChild(hint); // 提示条保留：仅供家长帮写/调试场景展示

    // UX-01（P1-11）：无语音能力时，家长帮写文本行上方给替代路径说明（家长主动展开才可见：
    // row 初始 hidden，只由 openTextRow/openInput 展开）。
    // 不向孩子显示任何「语音坏了/请打字」提示：语音可用时这里不渲染任何节点。
    const guidanceKind = voiceGuidanceKind({ capable: voiceAvailable, userAgent: navigator.userAgent });
    if (guidanceKind !== "none") {
        const guide = document.createElement("div");
        guide.className = "parent-voice-guidance";
        guide.setAttribute("role", "note");
        guide.textContent = t(guidanceKind === "wechat" ? "engine.voice_guide_wechat" : "engine.voice_guide_generic");
        row.prepend(guide);
    }

    // P0-2（spec §6.1）：unsupported/denied 在动作区/选项区直接可见说明；
    // 不曝光语音入口、不发 voice_fab_shown、不自动聚焦；家长帮写始终可用。
    const createVoiceNote = (cap: 'unsupported' | 'denied') => {
        const note = document.createElement("div");
        note.className = "voice-unavailable-note";
        note.setAttribute("role", "note");
        note.textContent = t(cap === 'unsupported' ? "engine.voice_unsupported" : "engine.mic_not_allowed");
        return note;
    };

    // 话筒状态锚点（fab 只作历史锚点，不再是独立入口）
    const fab = document.getElementById("mic-fab")!;
    fab.setAttribute("aria-label", t("engine.voice_hotspot_label"));
    if (!fab.dataset.iconSet) {
        fab.innerHTML = ICON_MIC;
        fab.dataset.iconSet = "1";
    }
    fab.hidden = true;

    // 语音输入（浏览器能力：Chrome/ArkWeb 走云端）
    // 录音状态（与长按塔卡共用）：进入即静音全场；token 幂等，退出只释放一次。
    let releaseRecordingMute: (() => void) | null = null;
    const endRecordingMute = () => { releaseRecordingMute?.(); releaseRecordingMute = null; };
    let rec: BrowserSpeechRecognition | null = null;
    // 阿里云流式 ASR 默认全量开启（taka_voice_asr=0 显式退出）；链路失败粘性回落浏览器 SR
    let asrProvider: "aliyun" | "browser" = aliyunAsrEnabled() ? "aliyun" : "browser";
    // 必须大于阿里云 ASR 默认 readyTimeoutMs（6000ms），避免握手超时前按空文本抢先结算。
    const aliyunFinalizeTimeoutMs = 7000;
    let aliyunAdapter: ReturnType<typeof createAliyunAsrAdapter> | null = null;
    const captureDeps: VoiceCaptureDeps = {
        mediaDevices: navigator.mediaDevices,
        AudioWorkletNodeCtor: window.AudioWorkletNode,
    };
    // /api/asr/stream 走同源/同 API base 的 WS；story 供后端组装角色名 corpus，自命名动态追加
    const asrWsUrl = (): string => {
        const base = (import.meta.env.VITE_API_BASE || globalThis.location.origin).replace(/^http/, "ws");
        const params = new URLSearchParams({ lang: lang === "en" ? "en" : "zh", story: pack().id });
        const otter = storyState().otterName;
        if (typeof otter === "string" && otter.trim()) params.set("name", otter.trim().slice(0, 24));
        return `${base}/api/asr/stream?${params.toString()}`;
    };
    let viaVoice = false;  // 本次提交文本是否源自语音（漏斗区分 voice_submit / parent_text_submit）
    let drawerOpen = false;
    // voiceControl onStart/onFinish/onCancel 闭包引用的局部 session；onClose 重建抽屉后会同步更新
    let session: VoiceSession | null = null;

    // ===== 入口撤销：权限拒绝 / 不支持时移除真实入口并在动作区/选项区直接显示说明；
    // service-error 不撤销入口，保留话筒可重试（spec §6.1）。
    let discovery: { dispose(): void; dismiss(silent?: boolean): void } | null = null;
    const revokeVoiceEntry = (reason?: 'denied' | 'unsupported') => {
        const fabEl = document.getElementById("mic-fab");
        if (fabEl) { fabEl.hidden = true; fabEl.classList.remove("recording", "awaiting", "guiding"); }
        voiceControl?.dispose(); voiceControl = null;
        voiceSession?.dispose(); voiceSession = null;
        if (!reason) return;
        box.querySelectorAll(".voice-unavailable-note").forEach(el => el.remove());
        const note = createVoiceNote(reason);
        if (drawer) {
            // 舞台：追加到动作区宿主（如已返回则追加到 box）
            const holderEl = document.querySelector(".fi-host") as HTMLElement | null;
            (holderEl || box).appendChild(note);
        } else if (bookMode) {
            box.appendChild(note);
        } else if (modeSwitch) {
            modeSwitch.appendChild(note);
        }
    };
    // 权限明确拒绝：持久标记（跨会话隐藏），直到权限恢复（见 watchPermissionRecovery）
    const markPermissionDenied = () => {
        localStorage.setItem("taka_voice_broken", "1");
        reportEvent({ type: "voice_mark_broken", scene_key: currentSceneKey });
        showStatus(t("engine.mic_not_allowed"), 3500);
        revokeVoiceEntry('denied');
    };
    // 服务级失败：只收敛本会话，不写持久标记；保留入口可重试，显式提示服务不可用（spec §6.1）
    const markServiceFailed = () => {
        sessionVoiceFailed = true;
        reportEvent({ type: "voice_mark_broken", scene_key: currentSceneKey, payload: { session: true } });
        showStatus(t("engine.mic_unavailable"), 3500);
    };

    // 每次真实录音开始时的副作用只执行一次：进入独立的录音状态（所有播放源订阅后统一静音）
    const applyRecordingEffects = () => {
        releaseRecordingMute ??= beginVoiceRecording();
    };

    const finalizeVoice = (text: string, meta: { reason: FinishReason; attempt: number; durationMs: number }) => {
        if (disposed || input?.disabled) return;
        voiceControl?.setFinalizing();
        if (!text) {
            showStatus(t("engine.mic_no_speech"), 2500);
            voiceControl?.reset();
            return;
        }
        // 质量门槛（2026-11-29 spec）：过短录音/整段语气词不进入生成。
        // 时长来自录音结束时刻（不含 ASR 收尾等待）；拒绝时不写输入框、不发 voice_submit、不调 /api/generate。
        const reject = voiceInputRejectReason(text, meta.durationMs);
        if (reject) {
            reportEvent({
                type: "voice_input_rejected",
                scene_key: currentSceneKey,
                // 只记原因/轮次/时长，不记录孩子原话
                payload: { reason: reject, attempt: meta.attempt, duration_ms: Math.round(meta.durationMs) },
            });
            showStatus(t("engine.mic_no_speech"), 2500);
            voiceControl?.reset();
            return;
        }
        // P0-1（spec §4.3）：最终转写命中退出意图 → 在进入 generate 之前本地拦截
        if (matchesExitIntent(text)) {
            reportEvent({ type: "voice_exit_intent", scene_key: currentSceneKey });
            requestExitToShelf();
            return;
        }
        voiceControl?.reset();
        viaVoice = true;
        input!.value = text;
        void submit();
        if (meta.reason === "timeout") showStatus(t("engine.mic_too_long"), 2500);
    };

    const handleVoiceError = (error: string, meta: { reason: string; mode: string | null; hadTranscript: boolean; attempt: number }) => {
        if (disposed) return;
        const reason = meta.reason || error;
        if (asrProvider === "aliyun" && (reason === "network" || reason === "service-not-allowed" || reason === "start-throw")) {
            // 阿里云链路失败 → 本会话粘性回落浏览器 SR（用户拍板 2026-11-22：fallback 复用现有浏览器 ASR）。
            // SR 不存在则不回落，落入下方 service-error 分支（「暂时没有语音」由入口说明承载）。
            const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (SR) {
                asrProvider = "browser";
                aliyunAdapter?.dispose();
                aliyunAdapter = null;
                rec = new SR();
                rec.lang = lang === "zh" ? "zh-CN" : "en-US";
                rec.interimResults = true;
                session = buildVoiceSession();
                voiceSession = session;
                voiceControl?.reset();
                showStatus(t("engine.voice_switched"), 2500);
                return;
            }
        }
        if (reason === "not-allowed") {
            markPermissionDenied();
        } else if (reason === "aborted") {
            showStatus(t("engine.mic_no_speech"), 2500);
        } else {
            if (reason === "service-not-allowed" || reason === "network" || reason === "start-throw") {
                markServiceFailed();
            } else if (reason === "no-speech") {
                showStatus(t("engine.mic_no_speech"), 2500);
            } else if (reason === "audio-capture") {
                showStatus(t("engine.mic_no_device"), 3500);
            } else {
                showStatus(error, 3500);
            }
        }
        voiceControl?.reset();
    };

    const buildVoiceSession = () => createVoiceSession({
            finalizeTimeoutMs: asrProvider === "aliyun" ? aliyunFinalizeTimeoutMs : undefined,
            now: () => performance.now(),
            schedule: (fn, ms) => setTimeout(fn, ms),
            cancel: h => clearTimeout(h as ReturnType<typeof setTimeout>),
            startRecognition(handlers) {
                if (asrProvider === "aliyun") {
                    if (!aliyunAdapter) {
                        aliyunAdapter = createAliyunAsrAdapter({
                            wsUrl: asrWsUrl(),
                            captureDeps,
                            onSilence: () => { voiceControl?.notifySilence?.(); },
                            // 启动遥测只带缓冲量与采集状态，不含 PCM/转写/孩子原话
                            onEvent: (type, payload) => reportEvent({ type, scene_key: currentSceneKey, payload }),
                        });
                    }
                    aliyunAdapter.startRecognition(handlers);
                    return;
                }
                if (!rec) return;
                rec.onstart = handlers.onstart;
                rec.onresult = (e) => handlers.onresult({
                    results: e.results as unknown as SpeechRecognitionResultListLike,
                    resultIndex: e.resultIndex,
                });
                rec.onend = handlers.onend;
                rec.onerror = (e) => handlers.onerror({ error: e.error });
                rec.start();
            },
            stopRecognition: () => {
                audioDebugMarkRelease();
                if (asrProvider === "aliyun") { aliyunAdapter?.stopRecognition(); return; }
                rec?.stop();
            },
            abortRecognition: () => {
                if (asrProvider === "aliyun") { aliyunAdapter?.abortRecognition(); return; }
                rec?.abort();
            },
            onState: (state) => {
                if (state === "recording") voiceControl?.setRecording();
                // starting 已可能开麦（阿里云预录）→ 与 recording 一样静音全场
                if (state === "starting" || state === "recording") applyRecordingEffects();
                else endRecordingMute();
            },
            onTranscript: (text) => {
                voiceControl?.setTranscript(text.slice(0, 40));
                audioDebugNotePaint(text);
            },
            onNoTranscript: () => { voiceControl?.setTranscript(t("engine.mic_no_speech")); },
            onFinalize: (text, meta) => finalizeVoice(text, meta),
            onError: (error, meta) => handleVoiceError(error, meta),
            onEvent: (type, payload) => {
                if (type === "voice_record_start") sessionVoiceFailed = false;
                reportEvent({ type, scene_key: currentSceneKey, payload });
            },
        });

    // 在途生成：关闭抽屉/离开场景必须中止（spec §12.2）；genGen 代际自增使过期回调不得二次交接。
    let genAbort: AbortController | null = null;
    let genGen = 0;
    const cancelGeneration = () => {
        if (!genAbort) return;
        ++genGen;
        genAbort.abort();
        genAbort = null;
        // W1（spec §6 视图所有权）：只清本轮等待词，不动外部通知——
        // 全量 showStatus('') 已删；错误/其他通知若在等待期间接管了状态位，end() 的
        // viewLost 守卫会跳过清理，这里不得绕过它。
        genWait?.end();
        endVoiceWait('generation'); // 等待演出与文案同一拍失效（取消/离场）
        waitPad?.end(); // W2：先停垫音再走取消分支
        ctx.restoreFigure();
    };
    const submit = async (voiceText?: string) => {
        if (disposed || input?.disabled) return;
        const text = (voiceText ?? input?.value ?? "").trim();
        if (!text) return;
        // P0-1（spec §4.3）：文本（家长代写/系统输入法）命中退出意图 → 同语音退出，在进入
        // generate 之前本地拦截：零生成调用、保留断点、回书架；否定句不误触发（exit-intent）。
        if (matchesExitIntent(text)) {
            reportEvent({ type: "voice_exit_intent", scene_key: currentSceneKey, payload: { via: "text" } });
            requestExitToShelf();
            return;
        }
        // 漏斗转化事件：语音/文本分流（2026-09-28）；voice_first_submit 保留兼容旧聚合
        reportEvent({ type: viaVoice ? "voice_submit" : "parent_text_submit", scene_key: currentSceneKey });
        viaVoice = false;
        // 语音引导退出条件之一：完成任意一次提交（语音或文本），永不再引导（2026-09-22）
        if (localStorage.getItem("taka_voice_guided") !== "1") {
            localStorage.setItem("taka_voice_guided", "1");
            reportEvent({ type: "voice_first_submit", scene_key: currentSceneKey });
        }
        dismissGuide?.(); // 提交即摘引导气泡（不重复计 dismissed）
        box.querySelectorAll("button, input").forEach(b => ((b as HTMLButtonElement | HTMLInputElement).disabled = true));
        if (input) input.disabled = true;
        cancelTakaReaction();
        const myGen = ++genGen;
        const controller = new AbortController();
        genAbort = controller;

        // 自定义选择没有 fallback 文案可退（孩子的整活只有 AI 接得住）：
        // 先在当前场景生成，成功才切场景；失败则恢复选项，孩子再选一次
        // 2026-08-20：freeInput 场景可能无预设选项（如抹香鲸"等你开口"），跳转目标用 scene.next
        // 2026-09：新增 freeInputNext 指定回流目标（第四章「自由输入统跳 E」），优先于 choices[0].next / scene.next
        const nextKey = scene.freeInputNext || ((scene.choices && scene.choices[0]) ? scene.choices[0].next : scene.next!);
        // 阻塞-1（2026-11-14）：服务端按意图统一决定目标（intentNext.go / 原默认）。
        // 只信本包真实场景键；旧服务端无 next 字段或哨兵值时回退本地 nextKey（兼容）。
        const resolveTarget = (key: unknown): string =>
            (typeof key === "string" && key && key !== "@stay" && key !== "@exit" && !!pack().scenes[key]) ? key : nextKey;
        setFigureState("st-pondering"); // 思考演出：水泡 + 眼睛漫游 + 光晕（区别于 0.9s 选项预告）
        beginVoiceWait("generation"); // 立绘等待演出：浮动/歪头/眼灯呼吸/水泡（文案只给读屏）
        // W1（spec §4）：删除固定「塔卡在想...」。t0=提交被接受；语言按本条输入冻结；
        // 900ms 后仍不可呈现才出循环词（generation-wait 负责），快响应全程无文字。
        // W2：同一语言给垫音控制器（它自带 900ms 等待门与启动检查），快响应不出声。
        const inputLang = detectInputLanguage(text);
        genWait?.begin(inputLang);
        waitPad?.begin(inputLang);
        try {
            // 游客也可自由输入（展示 AI 能力）：无孩子时用匿名设备 ID 走游客生成通道
            const r = await requestStoryReply(nextKey,currentText,text,currentSceneKey,undefined,controller.signal);
            markAgeGuideUsed();
            if (disposed || myGen !== genGen || controller.signal.aborted) return; // 已取消/过期：不得交接
            // W1：终态优先——先失效 owner 并只清本轮等待词（外部通知若已接管状态位则保留，
            // spec §6），同帧不闪词，再呈现回复。原 showStatus("") 全量清空已删。
            genWait?.end();
            endVoiceWait('generation'); // 回复落地：先回正再呈现，下一段 chunk 准备会重新 begin("voice")
            // W2：主回复/原地回应先淡出停垫音；ignore/exit 立即切断
            if (r.action === "exit" || r.type === "ignore") waitPad?.end("immediate");
            else if (waitPad) beginPadHandoff(waitPad);
            ctx.restoreFigure();
            // 回复已落地：交出中止通道——紧随其后的 drawer.close() 走 onClose 会 genAbort.abort()，
            // 不得杀掉本次提交（两拍的延迟推进靠 disposed/genGen/代际保护，见下方 done 回调）。
            // 在途生成中途关抽屉仍是硬中止（此时 genAbort 还指着本次 controller，9a99708 语义保留）。
            genAbort = null;
            voiceControl?.reset();
            if (drawer) drawer.close(); // §12.2 交接：先关抽屉恢复舞台，再经既有 navigation 渲染回复
            // 服务端判定的退出意图（back / 带脏话的 back）：同 P0-1 本地退出——零生成、
            // 保留断点、回书架；不记孩子的话、不审计为一次承接。
            if (r.action === "exit") {
                r.pcm?.close(); // 预连接不会被消费：立即关闭，不留给服务端 TTL
                reportEvent({ type: "voice_exit_intent", scene_key: currentSceneKey, payload: { via: "server-intent" } });
                cancelTakaReaction();
                requestExitToShelf();
                return;
            }
            // 成功承接时先记录孩子的话，再呈现 AI；不能等到下一幕，否则中途再输入会丢记录。
            if (r.type !== "ignore") ctx.recordInput?.(text);
            if (r.type === "stay") {
                // 舞台也要接住原地回应；重渲舞台会用定稿正文覆盖 generated。
                // 保留当前选择、场景和电量，回复读完后仍等孩子决定。
                // stay 覆盖 meaningful 的主动停留/提问/情绪/关心/闲聊——回应后重给原选项。
                if (ctx.replyBeat) ctx.replyBeat(r.text, () => {}, r.lang, r.pcm, r.acts);
                else render(currentSceneKey, { custom: true, generated: r.text, responseLang: r.lang, pcm: r.pcm, acts: r.acts }, true);
                consumeTakaReaction(r.reaction, { storyId: pack().id, sceneKey: currentSceneKey });
            } else if (r.type === "ignore") {
                // 脏话（无方向性）：零反馈——不回应、不记录路径，直接走默认主线的定稿文本
                r.pcm?.close();
                cancelTakaReaction();
                render(resolveTarget(r.next));
            } else {
                const target = resolveTarget(r.next);
                const a=scene.freeInputAchievement?unlock(scene.freeInputAchievement):null;
                if(a)showAchievementToast(a.icon+' '+a.name+'<br>'+a.desc);
                if (ctx.replyBeat) {
                    // 两拍（2026-11-08）：回复先留在当前场景独立成拍（HUD 正文 + TTS、点按可跳过），
                    // 播完才推进——下一幕用自己的文本，不再透传 generated（advance 一拍到底会让
                    // 回复顶替下一幕开头，ch03 里说什么都被带去录音机）。跳转与交接同一代际/abort
                    // 保护：晚到/被打断的回复不得导航（9a99708 语义保留）。
                    ctx.replyBeat(r.text, () => {
                        if (disposed || myGen !== genGen || controller.signal.aborted) return;
                        render(target, { prevText: currentText, choiceText: text, custom: true, choiceRecorded: !!ctx.recordInput });
                    }, r.lang, r.pcm, r.acts);
                } else {
                    // 阅读面（竖屏/绘本）既有契约（1335b6e）：回复由下一幕的呈现分支承接（流式/收音机）。
                    // responseLang 只随 generated 走：再往下一场（无 ctx.generated）恢复包语言。
                    render(target, { prevText: currentText, choiceText: text, custom: true, generated: r.text, responseLang: r.lang, pcm: r.pcm, acts: r.acts });
                }
                consumeTakaReaction(r.reaction, { storyId: pack().id, sceneKey: currentSceneKey });
            }
        } catch (e) {
            if (disposed || controller.signal.aborted) return; // 主动中止：静默，恢复交给 onClose/重开
            genAbort = null;
            genWait?.end(); // W1：先清等待词再显错误（不叠放；恢复 live 属性让错误保持既有读屏行为）
            endVoiceWait('generation'); // 失败不能把塔卡留在等待态
            waitPad?.end(); // W2：错误同样先停垫音
            showStatus(generationError(e), 4500);
            ctx.restoreFigure();
            voiceControl?.reset();
            box.querySelectorAll("button, input").forEach(b => (b as HTMLButtonElement | HTMLInputElement).disabled = false);
            if (input) input.disabled = false; // 失败回到抽屉内可直接重试（§12.2）
        }
    };

    // ===== 「家长帮写」（spec §5.2）：次级文字入口，语音可用/不可用都常驻 =====
    // 点按展开普通文本框与发送按钮：系统键盘、家长代写、粘贴、微信输入法等系统级语音转文字
    // 统一按 parent_text_submit 提交（网页不识别输入法的声音来源）。入口在孩子的选项和语音之后，
    // 使用低一级文字样式；不短按展开、不上滑编辑、无 20s 救援。
    if (input) {
        openTextRow = () => {
            if (disposed) return;
            input!.disabled = false;
            row!.classList.remove("fi-recording");
            row!.hidden = false;
            setTimeout(() => { if (!disposed) input!.focus(); }, 0);
        };
        parentEntry = document.createElement("button");
        parentEntry.type = "button";
        // 不借用 .choice-btn：舞台 game-actions 的 choice-btn 计数被多条合同占用
        // （game-explore「hotspot 绑定选项不得复制进动作区」），亲子入口必须是独立的次级控件。
        parentEntry.className = "parent-write-entry";
        parentEntry.innerHTML = `<span class="pwe-circle" aria-hidden="true">${uiIcon("pen")}</span><span class="pwe-label"></span>`;
        parentEntry.querySelector(".pwe-label")!.textContent = t("engine.parent_write");
        parentEntry.title = t("engine.type_title");
        parentEntry.setAttribute("aria-label", t("engine.type_title"));

        openInput = (label: string) => {
            if (!drawer || drawerOpen) return;
            drawerOpen = true;
            input!.disabled = false;
            row!.hidden = false;
            drawer.open(row!, {
                label,
                tone: "ai",
                onClose: () => {
                    drawerOpen = false;
                    row!.hidden = true;
                    voiceSession?.dispose(); // 关闭抽屉只销毁本次 attempt，不提交；重开用新 session。
                    voiceSession = buildVoiceSession();
                    session = voiceSession; // 同步 voiceControl onStart 闭包里的局部 session
                    cancelGeneration(); // 关闭抽屉同步恢复状态；成功交接时 genAbort 已为 null。
                    // 取消/完成后恢复入口与输入行（row 已脱离 box，box 的选择器扫不到），重开即可重试
                    input!.disabled = false;
                    box.querySelectorAll("button, input").forEach(b => ((b as HTMLButtonElement | HTMLInputElement).disabled = false));
                },
            });
            queueMicrotask(() => { if (!disposed) input!.focus(); });
        };
    }

    const listeners = new AbortController();
    document.addEventListener("taka-voice-permission-denied", markPermissionDenied, { signal: listeners.signal });

    // 录音优先（滑条与长按塔卡两条入口共用）：新录音终结旧等待词与垫音。
    const unsubscribeRecording = onVoiceRecordingChange(active => {
        if (!active) return;
        stopPadHandoff(); // 新录音是明确中断：旧回复垫音不做 100ms 尾音
        genWait?.end(); // W1（spec §7）：新录音 = 终结旧等待 owner
        waitPad?.end(); // W2：录音开始停垫音
    });

    // 全局生命周期：blur / hidden / 阻断性 overlay 在录音期间触发 finish-and-send
    const finishIfActive = (reason: FinishReason) => {
        if (voiceSession && (voiceSession.state === "starting" || voiceSession.state === "recording")) {
            voiceSession.finish(reason);
        }
    };
    window.addEventListener("blur", () => finishIfActive("blur"), { signal: listeners.signal });
    document.addEventListener("visibilitychange", () => { if (document.hidden) finishIfActive("hidden"); }, { signal: listeners.signal });
    const unsubscribeOverlay = overlayHolds.subscribe((held) => {
        if (held) finishIfActive("overlay");
    });

    let modeSwitch: HTMLDivElement | null = null;
    if (!drawer && !bookMode) {
        // VN/竖屏：available/service-error 放共享滑条；unsupported/denied 放说明
        modeSwitch = document.createElement("div");
        modeSwitch.className = "input-mode-switch";
    }

    // 共享滑条按语音能力挂载；Aliyun 模式不要求浏览器 SR
    if (voiceTryable) {
        if (SR) {
            rec = new SR();
            rec.lang = lang === "zh" ? "zh-CN" : "en-US";
            rec.interimResults = true;
        }

        const controlContainer = document.createElement("div");
        controlContainer.className = "voice-control-host";

        voiceControl = mountVoiceControl({
            container: controlContainer,
            t,
            onStart: () => {
                if (isVoiceRecording()) {
                    voiceControl?.reset();
                    return;
                }
                reportEvent({ type: "voice_fab_tap", scene_key: currentSceneKey, payload: { via: "slider" } });
                primeVoiceCaptureAudio();
                session?.start();
            },
            onFinish: () => { session?.finish("tap-anywhere"); },
            onCancel: () => { session?.cancel(); },
        });
        session = buildVoiceSession();
        voiceSession = session;

        if (drawer) {
            // 舞台：fi-host 在后面追加 voiceControl.root，这里不提前挂载
        } else if (modeSwitch) {
            modeSwitch.appendChild(controlContainer);
        } else {
            // 绘本等没有 modeSwitch 的阅读面，直接落选项区
            box.appendChild(controlContainer);
        }
    }
    // VN/竖屏 unsupported/denied：在选项区直接显示说明
    if (!drawer && !bookMode && (capability === 'unsupported' || capability === 'denied')) {
        modeSwitch!.appendChild(createVoiceNote(capability));
    }

    // 亲子入口接线（语音可用与否都注册；drawer 模式打开 AI 抽屉，阅读模式展开文本行）
    if (input && row && parentEntry) {
        const send = document.createElement("button");
        send.innerText = "✓";
        send.title = t("engine.submit");
        send.onclick = () => submit();
        input.onkeydown = (e) => { if (e.key === "Enter") submit(); };
        row.appendChild(send);

        // 家长帮写入口点击时不得触发「任意处发送」
        const triggerParentWrite = () => {
            if (disposed) return;
            if (voiceControl?.state === "starting" || voiceControl?.state === "recording") return;
            if (drawer) openInput(t("engine.parent_write"));
            else openTextRow();
        };
        const onParentEntryClick = (e: MouseEvent) => {
            e.stopPropagation();
            triggerParentWrite();
        };
        parentEntry.onclick = onParentEntryClick;
        registerParentWriteAction(triggerParentWrite);
    }

    if (!drawer) {
        if (parentEntry) {
            const parentRow = document.createElement("div");
            parentRow.className = "parent-write-row";
            parentRow.appendChild(parentEntry);
            if (modeSwitch) {
                // 竖屏/VN：与语音主钮同住 .input-mode-switch，由 CSS 3 列网格并排居中
                modeSwitch.appendChild(parentRow);
            } else {
                box.appendChild(parentRow); // 横屏：选项…、语音、家长帮写、文本行
            }
        }
        if (modeSwitch) box.appendChild(modeSwitch);
        // 绘本 unsupported/denied：在右栏动作区直接显示说明（左页 hotspot 由 engine 控制不渲染）
        if (bookMode && (capability === 'unsupported' || capability === 'denied')) {
            box.appendChild(createVoiceNote(capability));
        }
    }

    // 语音可发现性只在入口真实可用时挂（unsupported/denied/service-error 零曝光/零引导，spec §5.2 / §6.1）
    if (voiceAvailable) {
        discovery = mountVoiceDiscovery({ scene, box, fab, bookMode, inlineGuide: inlineVoice || bookMode, sceneKey: currentSceneKey });
    }
    const dismissGuide = () => discovery?.dismiss(true);
    fiCleanup = () => {
        disposed = true;
        registerParentWriteAction(null);
        cancelGeneration(); // 离开场景同时清掉旧请求的思考提示。
        voiceSession?.dispose(); voiceSession = null; // 切场景/卸载：abort，不提交
        voiceControl?.dispose(); voiceControl = null;
        listeners.abort();
        unsubscribeOverlay();
        unsubscribeRecording();
        endRecordingMute();
        discovery?.dispose();
    };

    if (drawer) {
        // 舞台模式：返回动作区宿主（display:contents 不改变 flex 布局）。
        // 语音入口在 available/service-error 时渲染；unsupported/denied 显示说明；「家长帮写」常驻。
        const holder = document.createElement("div");
        holder.className = "fi-host";
        holder.style.display = "contents";
        if (voiceControl) {
            holder.appendChild(voiceControl.root);
        } else if (capability === 'unsupported' || capability === 'denied') {
            holder.appendChild(createVoiceNote(capability));
        }
        if (parentEntry) holder.appendChild(parentEntry);
        return holder;
    }

    return row!;
}
