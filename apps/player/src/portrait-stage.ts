// 竖屏全屏故事舞台（2026-10-30 竖屏段落改造；2026-11-04 main × pingyin 融合移植为四层舞台竖屏参考实现）
//
// 职责只有「竖屏时画面怎么摆」：故事内常驻的 .portrait-art 画布（背景预载交叉淡化 +
// 角色池跨场景复用 DOM），以及按**完整 page id** 查表应用的页面演出（塔卡位姿/宽度/效果/可见角色）。
// 演出数据全部来自包级 presentation.portrait（schema 校验过的包数据）；未声明的场景/页面
// 使用明确默认值——本模块不含任何包 id / 场景名 / 数字页号特判。
// 状态机、语音、进度、分页全在 engine.ts / vertical-reader.ts；本模块不依赖它们。
//
// ===== 四层舞台契约（spec §4；层职责在此定界，指针规则由 portrait-reader.css 落实） =====
//   BackgroundLayer  .portrait-bg（双层交叉淡化）+ .stage-fx（柔光/焦散/暖尘，
//                    水下常驻、海面淡出）+ .stage-foreground（装饰珊瑚）。全部 aria-hidden、
//                    pointer-events:none；纯装饰属背景层，不与可交互珊瑚共享一份模糊概念（§4.2）。
//   ActorLayer       .portrait-characters：共享立绘 figure()（scene-host 借用节点）+ 角色池。
//                    位姿坐标基于宿主安全区，fitActor 按完整旋转外包络收进安全层；角色层默认
//                    不响应指针，热区由交互层声明。异步角色加载检查 isConnected（§4.3）。
//   CameraWrapper    .portrait-camera 只包背景与角色；host、交互层、sheet 和 HUD 不随镜头变换。
//   InteractionLayer host（.portrait-art）本身是交互面根：engine 把声明的触点宿主
//                    （.vn-touch-host）append 进来、玩法组件把画布铺进来——DOM 序保证其覆盖
//                    背景/角色层（CSS z6 对角色 z3/z4、背景 z0/z2）。本模块不感知任何具体手势。
//   UILayer          sheet（#reader-sheet）：收编共享阅读节点（正文/聆听条/选项，id 不变，
//                    engine/mechanic 的 getElementById 零改动）。经 ResizeObserver 把实际高度
//                    公布为 --portrait-sheet-height，交互目标据此避让（§4.3 安全区）。
//   层间优先级（§4.6）：交互宿主 z6 < 底部渐隐 z8 < sheet z9 < HUD z15，由 CSS 维护；
//   背景层不截获指针，交互/拖动不会冒泡成正文点击（正文点击补完走 readingSurface 寻址）。
//
// 与 mechanic 的共享契约：body.portrait-reader 激活期间舞台常驻，engine 保证在
// renderSceneMechanic 之前 .portrait-art（host）与 #reader-sheet（sheet）已就绪——玩法组件把
// 画面铺进 host、把说明/按钮放进 sheet，舞台不感知任何具体玩法。
import { pack } from './pack';
import { figure, listenBar, parkChromeVN, loadActor } from './scene-host';
import type { ActorPoseOverride, ActorTween, CameraDirection, CodexSpot, LightPulse, Scene, StageCue } from './story';
import { currentAgeBand } from './age-band';
import { t } from './i18n';
import { openGlossaryEntry } from './codex';
import {
    mountCodexHotspots,
    resolveCodexSpotPlacements,
    type CodexHotspotsHandle,
} from './codex-hotspots';
import {
    buildActorMotionPlan,
    buildLightPulsePlan,
    resolveActorPose,
    resolveActorTween,
    sanitizeCamera,
    stageMotionEnabled,
    stageReducedMotion,
} from './stage-motion';
import { mountCollageLayers } from './collage-stage';
import { applyStageEnvironment, createStageEnvironment } from './stage-environment';
import { StageCameraRig } from './stage-camera';
import { uiV2Enabled } from './ui-v2';
import { resolveChoicePresentation } from './age-choice';

// 位姿过渡时长在 portrait-reader.css（.portrait-art .taka-figure 的 transition，250–400ms 档）；
// 首帧/进场景不滑行由本模块的 animate 关闸实现；CSS 负责既有过渡，新增 WAAPI 由 stage-motion 的注入判定降级。
// 未声明页面的默认位姿（中心点 % 坐标 + 旋转角）与默认宽度——与旧实现的全局兜底一致
const DEFAULT_POSE: readonly [number, number, number] = [50, 55, 0];

/* presentation.portrait 的结构视图（story.ts 内部接口未导出，这里按结构对齐） */
interface StageActorDef { actor: string; x: number; y: number; size?: number; flip?: boolean; rotate?: number; }
interface StagePagePresentation {
    taka?: [number, number, number];
    takaSize?: number;
    effect?: 'sleeping' | 'cleaning' | 'greeting';
    show?: string[];
    actorTweens?: Record<string, ActorTween>;
    actorPoses?: Record<string, ActorPoseOverride>;
    camera?: CameraDirection;
    lightPulse?: LightPulse;
    stageCue?: StageCue;
}
interface StageScenePresentation {
    actors?: StageActorDef[];
    pages?: Record<string, StagePagePresentation>;
    codexSpots?: CodexSpot[];
}

export interface PortraitStage {
    /** .portrait-art 画布（交互面根：mechanic portrait ctx 的 host；engine 把触点宿主 append 到此） */
    host: HTMLElement;
    /** #reader-sheet 阅读浮层卡片（portrait 模式的 UILayer 阅读面，收编共享阅读节点） */
    sheet: HTMLElement;
    /** 进场景：背景交叉淡化 + 重建角色池可见性；同故事内反复调用不重建已有角色 DOM */
    setScene(scene: Scene, key: string, options?: { restore?: boolean }): void;
    /** 翻页：按完整 page id 应用页面演出（位姿/效果/可见角色） */
    showPage(pageId: string): void;
    /** 相机与画布，供前奏把道具和热区挂到已经存在的层上。 */
    layers(): { camera: HTMLElement; host: HTMLElement };
    /**
     * 前奏接管塔卡位姿。hold=true 时 showPage 只记目标不落位（拖拽期间不被翻页拽回）；
     * hold=false 时把最近一页的目标位姿补上，交还引擎。
     */
    holdPose(hold: boolean): void;
    /** 2.0 竖屏舞台选项热点渲染与清理（点击与底部卡牌等效触发选择） */
    renderChoiceHotspots(scene: Scene, onPick: (choiceIndex: number, next: string, text: string) => void): void;
    clearChoiceHotspots(): void;
    dispose(): void;
}

/** VN 对话框里的三个共享阅读节点——竖屏期间收编进 #reader-sheet，节点保留原 id，
 *  engine / mechanic 的 getElementById 调用零改动；退出竖屏 dispose 时归还 #dialog。 */
function readingNodes(): [HTMLElement, HTMLElement, HTMLElement] {
    return [
        document.getElementById('story-text')!,
        listenBar(),
        document.getElementById('choices')!,
    ];
}

export function mountPortraitStage(): PortraitStage {
    const host = document.createElement('div');
    host.className = 'portrait-art';
    const motionEnabled = stageMotionEnabled();
    host.dataset.stageMotion = motionEnabled ? '1' : '0';
    const cameraLayer = document.createElement('div');
    cameraLayer.className = 'portrait-camera stage-camera';
    cameraLayer.dataset.stageLayer = 'camera';
    cameraLayer.setAttribute('aria-hidden', 'true');
    const bgA = document.createElement('div');
    const bgB = document.createElement('div');
    bgA.className = 'portrait-bg stage-bg';
    bgA.dataset.stageLayer = 'bg';
    bgB.className = 'portrait-bg stage-bg';
    bgB.dataset.stageLayer = 'bg';
    document.getElementById('stage')!.prepend(host);
    // UILayer 阅读浮层卡片：竖屏模式取代 #dialog（VN 对话框在竖屏隐藏）。卡片紧邻画布之后，
    // 卡片贴近底边；正文/聆听条/选项以原 id 收编进来，引擎逻辑不动。
    const sheet = document.createElement('div');
    sheet.id = 'reader-sheet';
    host.after(sheet);
    sheet.append(...readingNodes());
    // 让画面内触点按阅读卡的真实高度避让，包含翻页、选项展开及字号/拼音切换（§4.3 安全区）。
    const sheetSize = new ResizeObserver(() => {
        host.style.setProperty('--portrait-sheet-height', `${sheet.getBoundingClientRect().height}px`);
    });
    sheetSize.observe(sheet);
    const { fx: environmentFx, foreground } = createStageEnvironment(host);
    environmentFx.classList.add('portrait-environment-fx');
    foreground.classList.add('portrait-foreground');
    if (uiV2Enabled()) {
        const bubbles = document.createElement('div');
        bubbles.className = 'ui-v2-bubbles';
        bubbles.setAttribute('aria-hidden', 'true');
        bubbles.innerHTML = '<i></i><i></i><i></i><i></i>';
        foreground.appendChild(bubbles);
    }
    // ActorLayer：只有角色用安全坐标。背景/光照/触点保持全屏。
    const characterLayer = document.createElement('div');
    characterLayer.className = 'portrait-characters stage-actors';
    characterLayer.dataset.stageLayer = 'actors';
    // 记忆库热点层：坐标热点按画布百分比，角色热点按安全层百分比（与 actor 同位）。
    const codexStageLayer = document.createElement('div');
    codexStageLayer.className = 'codex-hotspot-layer';
    codexStageLayer.dataset.space = 'stage';
    const choiceHotspotLayer = document.createElement('div');
    choiceHotspotLayer.className = 'portrait-choice-hotspots';
    let hotspotRaf = 0;
    const cancelHotspotRaf = () => {
        if (!hotspotRaf) return;
        cancelAnimationFrame(hotspotRaf);
        hotspotRaf = 0;
    };
    host.append(cameraLayer, codexStageLayer, choiceHotspotLayer);
    cameraLayer.append(bgA, bgB, environmentFx, characterLayer, foreground);
    mountCollageLayers(cameraLayer);
    characterLayer.append(figure()); // 共享立绘节点移入画布（parkChromeVN 会移回 #stage，逐场景再入）
    const codexSafeLayer = document.createElement('div');
    codexSafeLayer.className = 'codex-hotspot-layer';
    codexSafeLayer.dataset.space = 'safe';
    characterLayer.append(codexSafeLayer);
    const cameraRig = new StageCameraRig(cameraLayer, {
        bg: [bgA, bgB], fx: environmentFx, actors: characterLayer, foreground,
    }, motionEnabled);

    const actors = new Map<string, HTMLElement>(); // 故事内常驻：跨场景/跨页复用，绝不重复重建
    let scenePres: StageScenePresentation | null = null;
    let codexHotspots: CodexHotspotsHandle | null = null;
    let posePlaced = false; // 进场景后的第一帧位姿不滑行
    // 前奏拖拽期间冻结页面位姿：目标先记账，交还时一次落位（见 holdPose）。
    let poseHeld = false;
    let heldPose: { x: number; y: number; tilt: number; size?: number } | null = null;
    let heldEffect: StagePagePresentation['effect'];
    let bgCurrent = '';
    let bgFront: HTMLElement | null = null;
    let currentPose: readonly [number, number, number] = DEFAULT_POSE;
    let rawTakaSize = 38;
    let currentSize = uiV2Enabled() ? 55 : 38;
    let wantedActors: StageActorDef[] = [];
    const currentActorPoses = new Map<string, StageActorDef>();
    let currentSceneKey = '';
    let lastPageId = '';
    let restorePage = false;
    let sceneNeedsAmbient = false;
    let motionEpoch = 0;
    let lightAnimation: Animation | null = null;
    let lightFigure: HTMLElement | null = null;
    const enteredActors = new Set<string>();
    const actorAnimations = new Map<HTMLElement, { animation: Animation; finalTransform: string }>();
    const fittedPoses = new WeakMap<HTMLElement, { width: number; tilt: number }>();

    // Fit the complete rotated rectangle, with extra room for float/cleaning/tilt.
    // Coordinates in story data now describe centres inside the safe stage.
    function fitActor(el: HTMLElement, x: number, y: number, size: number, tilt: number, animate = false): void {
        const svg = el.querySelector('svg');
        const view = svg?.viewBox.baseVal;
        if (!view?.width || !view.height) return; // async actor load will refit
        const width = characterLayer.clientWidth, height = characterLayer.clientHeight;
        const ratio = view.height / view.width;
        // Exact envelope for tilt ±8°, including extrema inside the interval.
        // Sampling only the endpoint underestimates silhouettes near 90°.
        const lo = (tilt - 8) * Math.PI / 180, hi = (tilt + 8) * Math.PI / 180;
        const span = (a: number, b: number): number => {
            const candidates = [lo, hi];
            const peak = Math.atan2(b, a);
            for (let k = -3; k <= 3; k++) for (const sign of [-1, 1]) {
                const angle = k * Math.PI + sign * peak;
                if (angle >= lo && angle <= hi) candidates.push(angle);
            }
            return Math.max(...candidates.map(t => a * Math.abs(Math.cos(t)) + b * Math.abs(Math.sin(t))));
        };
        const rw = span(1, ratio), rh = span(ratio, 1);
        const pad = 18;
        const w = Math.max(0, Math.min(width * size / 100, (width - pad * 2) / rw, (height - pad * 2) / rh));
        const halfW = w * rw / 2, halfH = w * rh / 2;
        const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
        const previous = fittedPoses.get(el);
        // Large silhouette changes stay atomic; ordinary page poses and small
        // rotations retain their gentle transition inside the safe layer.
        animate = animate && !!previous && Math.abs(previous.width - w) < 12;
        fittedPoses.set(el, { width: w, tilt });
        if (!animate) el.style.transition = 'none';
        el.style.width = w + 'px';
        el.style.left = clamp(width * x / 100, pad + halfW, width - pad - halfW) + 'px';
        el.style.top = clamp(height * y / 100, pad + halfH, height - pad - halfH) + 'px';
        if (!animate) { void el.offsetWidth; el.style.transition = ''; }
    }
    /** Step 4：ui-v2 下当塔卡与非巨型 NPC 同屏且横向接近时，微调双方横向站位与宽度，避免手臂与机身重叠 */
    function resolveDualSpacing(): { takaX: number; takaSize: number; actorXBySlot: Map<string, number> } {
        const actorXBySlot = new Map<string, number>();
        if (!uiV2Enabled()) return { takaX: currentPose[0], takaSize: currentSize, actorXBySlot };
        let takaX = currentPose[0];
        let takaSize = currentSize;
        const takaY = currentPose[1];
        const visibleChars: { slot: string; x: number; y: number; size: number }[] = [];
        for (const [index, def] of wantedActors.entries()) {
            const slot = `${def.actor}:${index}`;
            const el = actors.get(slot);
            if (!el || el.dataset.visible !== 'true') continue;
            const pose = currentActorPoses.get(slot) ?? def;
            const baseActorSize = pose.size ?? 25;
            const actorSize = Math.min(56, Math.round(baseActorSize * 1.35));
            actorXBySlot.set(slot, pose.x);
            if (def.actor === 'whale' || baseActorSize > 45) continue;
            visibleChars.push({ slot, x: pose.x, y: pose.y, size: actorSize });
        }
        const nearby = visibleChars.filter(c => Math.abs(takaY - c.y) < 44);
        if (!nearby.length) return { takaX, takaSize, actorXBySlot };
        takaSize = Math.min(currentSize, Math.round(rawTakaSize * 1.28));
        for (const c of nearby) {
            const minGap = (takaSize + c.size) * 0.47;
            const dx = c.x - takaX;
            if (Math.abs(dx) >= minGap) continue;
            const deficit = minGap - Math.abs(dx);
            const sign = dx >= 0 ? 1 : -1;
            takaX = Math.max(22, Math.min(78, takaX - sign * deficit * 0.45));
            const nextAx = Math.max(20, Math.min(80, c.x + sign * deficit * 0.55));
            actorXBySlot.set(c.slot, nextAx);
        }
        return { takaX, takaSize, actorXBySlot };
    }
    function fitCharacters(): void {
        const spacing = resolveDualSpacing();
        if (!poseHeld && figure().parentElement === characterLayer) {
            fitActor(figure(), spacing.takaX, currentPose[1], spacing.takaSize, currentPose[2]);
        }
        for (const [index,def] of wantedActors.entries()) {
            const slot = `${def.actor}:${index}`;
            const el = actors.get(slot);
            const pose = currentActorPoses.get(slot) ?? def;
            const baseActorSize = pose.size ?? 25;
            const actorSize = uiV2Enabled() ? Math.min(56, Math.round(baseActorSize * 1.35)) : baseActorSize;
            const ax = spacing.actorXBySlot.get(slot) ?? pose.x;
            if (el) fitActor(el, ax, pose.y, actorSize, pose.rotate ?? 0);
        }
    }
    const stageSize = new ResizeObserver(fitCharacters);
    stageSize.observe(characterLayer);

    // 背景交叉淡化（BackgroundLayer）：先预载再淡入；回调核对 bgCurrent + host.isConnected，
    // 快速连切/离开故事时旧回调不得覆盖新背景（§4.2 异步回调纪律）。
    // 注意：这里不做 VN 路径的 WebKit 重建——该临时兼容只留在 scene-presentation（不扩散）。
    function setBackground(url: string): void {
        if (url === bgCurrent) return;
        bgCurrent = url;
        if (!url) { bgA.classList.remove('show'); bgB.classList.remove('show'); bgFront = null; return; }
        const img = new Image(); // 先预载再淡入，避免闪底
        img.onload = () => {
            if (url !== bgCurrent || !host.isConnected) return;
            const back = bgFront === bgA ? bgB : bgA;
            const first = !bgFront;
            back.style.backgroundImage = `url("${url}")`;
            back.classList.add('show');
            if (!first) bgFront!.classList.remove('show'); // 双层交叉淡化；首帧直显
            bgFront = back;
        };
        img.src = url;
    }

    function applyPose(x: number, y: number, tilt: number, animate: boolean): void {
        currentPose = [x, y, tilt];
        const f = figure();
        f.style.transform = `translate(-50%,-50%) rotate(${tilt}deg)`;
        const spacing = resolveDualSpacing();
        fitActor(f, spacing.takaX, y, spacing.takaSize, tilt, animate);
    }

    // 页面宽度是安全区宽度的百分比；fitActor 只在必要时缩小以容纳完整位姿。
    function applySize(size: number | undefined): void {
        const base = size ?? 38;
        rawTakaSize = base;
        currentSize = uiV2Enabled() ? Math.min(72, Math.round(base * 1.45)) : base;
        const f = figure();
        if (size === undefined && !uiV2Enabled()) f.style.removeProperty('--portrait-taka-size');
        else f.style.setProperty('--portrait-taka-size', String(currentSize));
    }

    function setEffect(effect: StagePagePresentation['effect']): void {
        // 一次性登场（greeting）：先摘类 + 强制回流再挂上，重新进入该页才会重新计时；
        // 其他效果是常驻态，直接切类。
        host.classList.remove('greeting');
        if (effect === 'greeting') { void host.offsetWidth; host.classList.add('greeting'); }
        host.classList.toggle('sleeping', effect === 'sleeping');
        host.classList.toggle('cleaning', effect === 'cleaning');
    }

    function rebuildCodexHotspots(scene: Scene, pres: StageScenePresentation | null): void {
        codexHotspots?.destroy();
        codexHotspots = null;
        const placements = resolveCodexSpotPlacements(pres?.codexSpots, {
            portraitActors: pres?.actors,
            bookActors: scene.book?.actors,
            coordinateLayer: 'stage',
            actorLayer: 'safe',
        });
        if (!placements.length) return;
        const entries = pack().codex?.entries ?? [];
        if (!entries.length) return;
        codexHotspots = mountCodexHotspots({
            layers: [
                { host: codexStageLayer, placements: placements.filter(p => p.layer === 'stage') },
                { host: codexSafeLayer, placements: placements.filter(p => p.layer === 'safe') },
            ],
            entries,
            band: currentAgeBand(),
            // 舞台有页码：先隐藏带 pages 的热点，等 showPage 命中再显示。
            initialPage: undefined,
            ariaLabel: name => t('codex.hotspot_aria', { name }),
            onOpenGlossary: id => openGlossaryEntry(id, { fromHotspot: true }),
        });
    }

    function actorTransform(def: StageActorDef): string {
        const tf = [def.flip ? 'scaleX(-1)' : '', def.rotate ? `rotate(${def.rotate}deg)` : ''].filter(Boolean).join(' ');
        return `translate(-50%,-50%)${tf ? ` ${tf}` : ''}`;
    }

    function cancelActor(el: HTMLElement): void {
        const active = actorAnimations.get(el);
        if (!active) return;
        actorAnimations.delete(el);
        active.animation.cancel();
        el.style.transform = active.finalTransform;
        el.style.opacity = '1';
        delete el.dataset.stageTween;
    }

    function cancelCamera(): void {
        cameraRig.cancel();
    }

    function cancelLight(): void {
        lightAnimation?.cancel();
        lightAnimation = null;
        if (lightFigure) delete lightFigure.dataset.stageLightPulse;
        lightFigure = null;
    }

    function cancelMotion(): void {
        motionEpoch++;
        for (const el of actorAnimations.keys()) cancelActor(el);
        cancelCamera();
        cancelLight();
    }

    function applyCamera(value: CameraDirection | undefined, immediate: boolean, ambient: boolean): void {
        cameraRig.apply(value, { immediate, ambient });
    }

    function applyLight(value: LightPulse | undefined, restore: boolean, mine: number): void {
        if (!motionEnabled || restore) return;
        const plan = buildLightPulsePlan(value, stageReducedMotion());
        if (!plan) return;
        const f = figure();
        const eye = f.querySelector('.eyeGlow');
        if (!eye) return;
        f.dataset.stageLightPulse = plan.color;
        lightFigure = f;
        const animation = eye.animate(plan.keyframes, { duration: plan.durationMs, easing: 'ease-in-out' });
        lightAnimation = animation;
        void animation.finished.then(() => {
            if (mine !== motionEpoch || lightAnimation !== animation) return;
            cancelLight();
        }).catch(() => {});
    }

    function showActor(
        el: HTMLElement,
        def: StageActorDef,
        slot: string,
        sameNameIndex: number,
        visible: boolean,
        pres: StagePagePresentation | undefined,
        restore: boolean,
        mine: number,
    ): boolean {
        cancelActor(el);
        el.dataset.visible = visible ? 'true' : 'false';
        if (!visible) return false;
        const first = !enteredActors.has(slot);
        const baseActorSize = def.size ?? 25;
        const actorSize = uiV2Enabled() ? Math.min(56, Math.round(baseActorSize * 1.35)) : baseActorSize;
        const ax = resolveDualSpacing().actorXBySlot.get(slot) ?? def.x;
        fitActor(el, ax, def.y, actorSize, def.rotate ?? 0, !first && !restore);
        const finalTransform = actorTransform(def);
        el.style.transform = finalTransform;
        el.style.opacity = '1';
        enteredActors.add(slot);
        el.dataset.stageEntered = 'true';
        if (!motionEnabled || !first || restore) return first;
        const sameNameCount = wantedActors.filter(actor => actor.actor === def.actor).length;
        const tween = resolveActorTween(pres?.actorTweens, def.actor, sameNameIndex, sameNameCount);
        if (!tween) return first;
        const plan = buildActorMotionPlan(tween, {
            x: def.x, y: def.y, rotate: def.rotate ?? 0, flip: !!def.flip,
        }, finalTransform, {
            layerWidth: characterLayer.clientWidth,
            layerHeight: characterLayer.clientHeight,
            targetLeft: parseFloat(el.style.left),
            targetTop: parseFloat(el.style.top),
        }, stageReducedMotion());
        if (!plan) return first;
        el.dataset.stageTween = tween.ease;
        const animation = el.animate(plan.keyframes, { duration: plan.durationMs, easing: plan.easing });
        actorAnimations.set(el, { animation, finalTransform });
        void animation.finished.then(() => {
            if (mine !== motionEpoch || actorAnimations.get(el)?.animation !== animation) return;
            cancelActor(el);
        }).catch(() => {});
        return first;
    }

    function applyStageCue(cue: StageCue | undefined, restore: boolean): void {
        if (!cue) return;
        if (cue.camera === 'zoom_in_soft' && stageMotionEnabled()) {
            const soft = sanitizeCamera({ zoom: 1.04, durationMs: 800 });
            if (soft) applyCamera(soft, restore, false);
        }
        if (restore || !cue.allowedActs?.includes('prop_wiggle')) return;
        const layer = cameraLayer.querySelector('.collage-props');
        if (!layer) return;
        for (const id of cue.activeProps ?? []) {
            const node = layer.querySelector(`[data-prop-id="${id}"]`);
            if (node) node.classList.add('prop-wiggle');
        }
    }

    return {
        host,
        sheet,
        layers() {
            return { camera: cameraLayer, host };
        },
        holdPose(hold) {
            if (hold) {
                poseHeld = true;
                return;
            }
            if (!poseHeld) return;
            poseHeld = false;
            const held = heldPose; // 拖拽期间最近翻到的那一页
            const effect = heldEffect;
            heldPose = null;
            heldEffect = undefined;
            if (!held) return;
            applySize(held.size);
            applyPose(held.x, held.y, held.tilt, true);
            setEffect(effect);
            posePlaced = true;
        },
        setScene(scene, key, options) {
            const sceneChanged = currentSceneKey !== key;
            cancelMotion();
            poseHeld = false; // 换场景一律交还位姿权（前奏的 abort 也会补一次释放）
            heldPose = null;
            heldEffect = undefined;
            if (sceneChanged) enteredActors.clear();
            cancelHotspotRaf();
            choiceHotspotLayer.replaceChildren();
            currentSceneKey = key;
            restorePage = !!options?.restore;
            sceneNeedsAmbient = true;
            lastPageId = '';
            cameraRig.reset();
            scenePres = pack().presentation?.portrait?.scenes?.[key] ?? { actors: scene.book?.actors };
            rebuildCodexHotspots(scene, scenePres);
            // 立绘归属：engine 每场都会先 parkChromeVN 把共享立绘挪回 #stage（清样式防残留），
            // 舞台必须在这里收回来——否则立绘以 VN 静态块（~200px+）参与 #stage 布局，把 art 压矮。
            // 离开舞台只有 dispose() 一条路（内部先 parkChromeVN 归位再拆画布），不存在第二处悬挂归属。
            characterLayer.append(figure());
            if (sceneChanged) {
                characterLayer.classList.remove('scene-actors-enter');
                void characterLayer.offsetWidth;
                characterLayer.classList.add('scene-actors-enter');
            }
            // 共享阅读节点同理会 parkChromeVN 归回 #dialog（park 的 insertBefore 在竖屏已防崩），
            // 这里收编回卡片（幂等 append）；顺序 = 正文 → 聆听条 → 选项（与 VN #dialog 内一致）。
            for (const node of readingNodes()) if (node.parentElement !== sheet) sheet.append(node);
            host.dataset.scene = key;
            host.dataset.story = pack().id;
            applyStageEnvironment(host, scene);
            setBackground(scene.book?.art || scene.background ? pack().baseUrl + (scene.book?.art || scene.background) : '');
            // 角色池：先退场本场景不再声明的，再为声明过的复用/补建并摆位
            const wanted = wantedActors = scenePres?.actors ?? [];
            currentActorPoses.clear();
            for (const [slot, el] of actors) {
                if (!wanted.some((w,i) => `${w.actor}:${i}` === slot)) { el.remove(); actors.delete(slot); }
            }
            for (const [index,def] of wanted.entries()) {
                const slot=`${def.actor}:${index}`;
                currentActorPoses.set(slot, def);
                let el = actors.get(slot);
                if (!el) {
                    el = document.createElement('div');
                    el.className = 'portrait-actor';
                    el.dataset.stageLayer = 'actors';
                    el.setAttribute('aria-hidden', 'true');
                    el.dataset.actor = def.actor;
                    // 异步加载完成后核对挂载状态再注入；viewBox 就绪前 fitActor 直接跳过，落地后统一 refit
                    void loadActor(def.actor).then(svg => { if (svg && el!.isConnected) { el!.innerHTML = svg; fitCharacters(); } });
                    characterLayer.appendChild(el);
                    actors.set(slot, el);
                }
                el.style.transform = actorTransform(def);
            }
            for (const el of actors.values()) el.dataset.visible = 'false'; // 可见性归 showPage 的 show 决定
            applySize(undefined);
            setEffect(undefined);
            applyPose(DEFAULT_POSE[0], DEFAULT_POSE[1], DEFAULT_POSE[2], false); // 默认位姿落位；首页位姿由 showPage 应用
            posePlaced = false;
            fitCharacters();
        },
        showPage(pageId) {
            const samePage = lastPageId === pageId;
            const restore = restorePage;
            if (!samePage) {
                motionEpoch++;
                for (const el of actorAnimations.keys()) cancelActor(el);
                cancelLight();
            }
            const mine = motionEpoch;
            const pres = scenePres?.pages?.[pageId]; // 完整 page id 查表，不解析其中数字
            const show = new Set(pres?.show ?? (scenePres?.pages ? [] : wantedActors.map(a => a.actor)));
            // 先更新当前页角色目标位姿与可见性，保证 resolveDualSpacing 首帧即准确分离塔卡与 NPC
            if (!samePage) {
                for (const [index, def] of wantedActors.entries()) {
                    const slot = `${def.actor}:${index}`;
                    const el = actors.get(slot);
                    const sameName = wantedActors.filter(actor => actor.actor === def.actor);
                    const pose = resolveActorPose(pres?.actorPoses, def.actor, sameName.indexOf(def), sameName.length);
                    const pageDef = { ...def, ...pose };
                    currentActorPoses.set(slot, pageDef);
                    if (el) el.dataset.visible = show.has(def.actor) ? 'true' : 'false';
                }
            }
            const [x, y, tilt] = pres?.taka ?? DEFAULT_POSE;
            if (poseHeld) {
                // 拖拽接管期间只记目标：位置由前奏的指针决定，翻页不得把它拽回；
                // 效果（如 cleaning 的擦洗循环）也等交还时再挂，免得孩子在拖的时候突然自动动。
                heldPose = { x, y, tilt, size: pres?.takaSize };
                heldEffect = pres?.effect;
            } else {
                applySize(pres?.takaSize); // 尺寸先落，位姿/特效再应用（翻页必回缺省，防近景泄漏到下一页）
                applyPose(x, y, tilt, posePlaced); // 进场景首帧不滑行；页间位姿按 CSS 过渡（250–400ms 档）
                posePlaced = true;
                setEffect(pres?.effect);
            }
            if (!samePage) {
                let newActor = false;
                for (const [index, def] of wantedActors.entries()) {
                    const slot = `${def.actor}:${index}`;
                    const el = actors.get(slot);
                    const sameName = wantedActors.filter(actor => actor.actor === def.actor);
                    const pageDef = currentActorPoses.get(slot) ?? def;
                    if (el) newActor = showActor(el, pageDef, slot, sameName.indexOf(def), show.has(def.actor), pres, restore, mine) || newActor;
                }
                applyCamera(pres?.camera, restore, sceneNeedsAmbient || newActor);
                sceneNeedsAmbient = false;
                applyLight(pres?.lightPulse, restore, mine);
                applyStageCue(pres?.stageCue, restore);
            }
            codexHotspots?.setPage(pageId);
            restorePage = false;
            lastPageId = pageId;
        },
        renderChoiceHotspots(scene, onPick) {
            cancelHotspotRaf();
            choiceHotspotLayer.replaceChildren();
            if (!uiV2Enabled()) return;
            const choices = scene.choices || [];
            const hotspots = scene.book?.hotspots || [];
            if (!hotspots.length) return;
            for (const h of hotspots) {
                const c = choices[h.choice];
                if (!c) continue;
                const presentation = resolveChoicePresentation(c, currentAgeBand());
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `hotspot age-choice-${presentation.style}`;
                btn.dataset.choiceIndex = String(h.choice);
                btn.dataset.actor = h.actor;
                btn.style.left = `${h.x}%`;
                btn.style.top = `${h.y < 36 ? h.y + 8 : h.y > 84 ? 80 : h.y}%`;
                btn.setAttribute('aria-label', presentation.label);
                const art = document.createElement('span');
                art.className = 'actor';
                if (h.flip) art.style.transform = 'scaleX(-1)';
                void loadActor(h.actor).then(svg => { if (svg && art.isConnected) art.innerHTML = svg; });
                btn.appendChild(art);
                const label = document.createElement('span');
                label.className = 'label story-choice-bubble';
                const detail = presentation.label.match(/^(.*?)([（(].*[）)])$/);
                const title = document.createElement('span');
                title.className = 'hotspot-title';
                title.textContent = detail ? detail[1] : presentation.label;
                label.appendChild(title);
                if (detail) {
                    const hint = document.createElement('span');
                    hint.className = 'hotspot-hint';
                    hint.textContent = detail[2];
                    label.appendChild(hint);
                }
                btn.appendChild(label);
                btn.onclick = e => {
                    e.stopPropagation();
                    onPick(h.choice, c.next, c.text);
                };
                choiceHotspotLayer.appendChild(btn);
            }
            hotspotRaf = requestAnimationFrame(() => {
                hotspotRaf = 0;
                if (!choiceHotspotLayer.isConnected) return;
                const w = choiceHotspotLayer.clientWidth;
                const h = choiceHotspotLayer.clientHeight;
                if (!w || !h) return;
                choiceHotspotLayer.querySelectorAll<HTMLElement>('.hotspot').forEach(btn => {
                    const padX = btn.offsetWidth / 2 + 10;
                    const padY = btn.offsetHeight / 2 + 8;
                    const cx = Math.max(padX, Math.min(w - padX, btn.offsetLeft));
                    const cy = Math.max(padY, Math.min(h - padY, btn.offsetTop));
                    btn.style.left = `${(cx / w) * 100}%`;
                    btn.style.top = `${(cy / h) * 100}%`;
                });
            });
        },
        clearChoiceHotspots() {
            cancelHotspotRaf();
            choiceHotspotLayer.replaceChildren();
        },
        dispose() {
            cancelHotspotRaf();
            cancelMotion();
            codexHotspots?.destroy();
            codexHotspots = null;
            codexStageLayer.remove();
            codexSafeLayer.remove();
            choiceHotspotLayer.remove();
            sheetSize.disconnect();
            stageSize.disconnect();
            parkChromeVN(); // 立绘/聆听条先归位 #stage/#dialog，再拆画布与卡片（共享节点不能陪葬）
            // 收编过的阅读节点按 VN 原顺序（speaker 之后：正文 → 聆听条 → 选项）归还 #dialog
            document.getElementById('dialog')!.append(...readingNodes());
            actors.clear();
            sheet.remove();
            host.remove();
        },
    };
}
