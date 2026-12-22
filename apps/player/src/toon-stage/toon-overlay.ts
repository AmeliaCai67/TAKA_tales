// 3.0 三渲二（Toon Shading）轻量级透明 WebGL 叠加层（Step 1 修复 + Step 2 3D 物化选项）
// - 横屏焦距与安全站位：塔卡/小钉全身完整入画（占视口高度 48%~53%），严禁底边裁切或与 UI 重叠
// - 触控零阻塞：canvas 保持 pointer-events:none，仅 Raycaster 命中 3D 道具/思考泡泡时接管点击
// - 播 CG 自动隐藏：检测 .prelude-cg / .pre-sequence-dark 等过场自动隐去 3D 层
// - 拖拽同步：「拖一拖塔卡」期间 1:1 实时同步 2D 拖拽坐标驱动 3D 塔卡位移
import * as THREE from 'three';
import { defaultTakaLook, loadTakaLook, type TakaLook } from '../taka-look';
import { pack } from '../pack';
import { playBubbleTap, playTakaAckChirp } from '../sfx';
import { disableUiV3Toon } from '../ui-v3-toon';
import { buildTakaToonActor, type TakaToonActor } from './build-taka-toon';
import { readTakaReactionState } from './taka-reaction-bridge';
import { buildRivetToonActor, type RivetToonActor, type RivetToonMode } from './build-rivet-toon';
import { buildOldMachineToonActor, type OldMachineToonActor } from './build-oldmachine-toon';
import { buildSeagullToonActor, type SeagullToonActor } from './build-seagull-toon';
import { buildWhaleToonActor, type WhaleToonActor } from './build-whale-toon';
import { buildR757ToonActor, type R757ToonActor } from './build-r757-toon';
import { buildOtterToonActor, type OtterToonActor } from './build-otter-toon';
import {
    buildBeeToonActor,
    buildCatToonActor,
    buildLobsterToonActor,
    type SimpleToonActor,
} from './build-critters-toon';
import { subscribeSpokenChoice, subscribeToonChoices, type ToonChoiceItem } from './toon-choice-bus';
import { overlayHolds } from '../overlays';
import { createToonChoiceNode, type ToonChoiceNode } from './build-toon-choices';
import { type ToonActEvent } from './toon-dsl-bridge';
import {
    INITIAL_TRIO_MEMORY,
    lerpTrioPose,
    trioFocusEnabled,
    trioSlotTargets,
    updateTrioFocusMemory,
    type TrioFocusMemory,
    type TrioRole,
    type TrioSlotTarget,
} from './toon-trio-focus';

export interface ToonOverlayHandle {
    applyLook(look: TakaLook): void;
    dispose(): void;
}

/** 塔卡在屏幕上的头顶位置（视口坐标），供转写气泡等浮层定位 */
export interface ToonTakaScreenBox {
    /** 水平中心 */
    cx: number;
    /** 头顶上沿 */
    topY: number;
    /** 脚下沿（头顶空间不足时翻到下方用） */
    bottomY: number;
}

let lastTakaBox: ToonTakaScreenBox | null = null;

/** 只读：当前帧 3D 塔卡的真实屏幕盒；3.0 未激活 / 3D 塔卡不可见 / 未挂载时回退 #taka-figure 的 DOM 盒。
 *  轻量、无副作用，可每帧调用；两者都拿不到时返回 null。 */
export function getToonTakaScreenBox(): ToonTakaScreenBox | null {
    if (lastTakaBox) return lastTakaBox;
    if (typeof document === 'undefined') return null;
    const el = document.getElementById('taka-figure');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    return { cx: rect.left + rect.width / 2, topY: rect.top, bottomY: rect.bottom };
}

const CAM_FOV = 34;
const CAM_Z = 10;
const TAKA_VISUAL_HEIGHT = 2.08;
const RIVET_VISUAL_HEIGHT = 2.18;
const OLDMACHINE_VISUAL_HEIGHT = 2.24;
const SEAGULL_VISUAL_HEIGHT = 1.15;
const WHALE_VISUAL_WIDTH = 5.05;
const R757_VISUAL_HEIGHT = 2.05;
const OTTER_VISUAL_HEIGHT = 2.0;
const CRITTER_VISUAL_HEIGHT = 1.35;
/** 相邻右侧 NPC 屏幕包围盒的最小净间距（px） */
const NPC_MIN_GAP = 20;

const UI_BLOCK_SELECTOR = [
    '#exit-to-shelf',
    '#settings-btn',
    '#settings-panel',
    '.book-radio-caption',
    '#story-text',
    '.voice-control',
    '.voice-toy-mic-wrap',
    '.parent-write-row',
    '.parent-write-entry',
    '.choice-input',
    '.choice-btn',
    '.prelude-cg',
    '.taka-customization',
    '.modal',
    '[role="dialog"]',
    '.settings-overlay',
    '.codex-overlay',
    '.journey-scrim',
    '.journey-drawer',
    '.ach-overlay',
    '.parent-overlay',
    '.ach-wall',
    '.archive-overlay',
    '.age-band-overlay',
    '.ach-reveal',
    '.comic-poster',
    '.comic-poster-overlay',
].join(', ');

/** 任何弹层持有舞台（overlayHolds）或 #stage 被置 inert 时，3D 拾取一律让位：防穿透弹层与隔层误触 */
function overlayHoldsStage(): boolean {
    if (overlayHolds.active) return true;
    const stageEl = document.getElementById('stage');
    return !!stageEl && stageEl.inert === true;
}

function isFullScreenCgActive(): boolean {
    if (document.body.classList.contains('pre-sequence-dark') || document.body.classList.contains('pre-sequence-cg')) {
        return true;
    }
    const cg = document.querySelector<HTMLElement>('.prelude-cg:not([hidden])');
    if (cg) {
        const st = getComputedStyle(cg);
        if (st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0.04) {
            return true;
        }
    }
    return false;
}

function isReader3DActive(): boolean {
    const body = document.body;
    if (!body) return false;
    if (!body.classList.contains('ui-v3-toon')) return false;
    if (!body.classList.contains('ui-v2-reader')) return false;
    if (
        body.classList.contains('on-gate') ||
        body.classList.contains('on-shelf') ||
        body.classList.contains('game-active') ||
        body.classList.contains('collect-active') ||
        body.classList.contains('journey-active') ||
        body.classList.contains('otter-active')
    ) {
        return false;
    }
    if (document.getElementById('game-shell')) return false;
    if (isFullScreenCgActive()) return false;
    if (document.querySelector('.taka-customization')) return false;
    if (document.querySelector('#boot-splash:not(.bs-out)')) return false;
    return true;
}

function isElementVisible(el: HTMLElement | null): el is HTMLElement {
    if (!el || !el.isConnected) return false;
    if (el.dataset.visible === 'false') return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) {
        return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 16 && rect.height >= 16;
}

function findActiveActorEl(prefix: string): HTMLElement | null {
    // 统一按前缀匹配（含 ch03 rivetPhoto、ch02 whale 等），均已升级 3D 三渲二模型
    const selector = `[data-actor^="${prefix}"]`;
    if (document.body.classList.contains('book-mode')) {
        const el = document.querySelector<HTMLElement>(
            `#book-stage .spread:not(.turned) .page-scene .scene-actor${selector}`,
        );
        return isElementVisible(el) ? el : null;
    }
    const el = document.querySelector<HTMLElement>(
        `.portrait-art .portrait-actor${selector}[data-visible="true"]`,
    );
    return isElementVisible(el) ? el : null;
}

/** 未建 3D 模型、仍以 2D 立绘出现的可见 NPC（757、水獭、Daisy 等）及其屏幕中心。 */
function findVisibleFallback2dNpc(): { el: HTMLElement; sx: number; sy: number; pxH: number } | null {
    const scope = document.body.classList.contains('book-mode')
        ? '#book-stage .spread:not(.turned) .page-scene .scene-actor[data-actor]'
        : '.portrait-art .portrait-actor[data-actor][data-visible="true"]';
    const els = document.querySelectorAll<HTMLElement>(scope);
    let best: { el: HTMLElement; sx: number; sy: number; pxH: number } | null = null;
    for (const el of els) {
        const actor = el.dataset.actor ?? '';
        if (
            actor.startsWith('rivet') ||
            actor.startsWith('oldmachine') ||
            actor.startsWith('seagull') ||
            actor.startsWith('whale') ||
            actor.startsWith('r757') ||
            actor.startsWith('otter') ||
            actor.startsWith('cat') ||
            actor.startsWith('bee') ||
            actor.startsWith('lobster')
        ) {
            continue;
        }
        if (!isElementVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        const found = {
            el,
            sx: rect.left + rect.width / 2,
            sy: rect.top + rect.height / 2,
            pxH: rect.height,
        };
        if (!best || found.sx > best.sx) best = found;
    }
    return best;
}

function inferRivetMode(el: HTMLElement): RivetToonMode {
    const actor = (el.dataset.actor ?? '').toLowerCase();
    if (actor.includes('frenzy') || actor.includes('panic')) return 'frenzy';
    if (actor.includes('calm') || actor.includes('photo')) return 'calm';
    return 'standby';
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
}

export function mountToonOverlay(): ToonOverlayHandle | null {
    const stage = document.getElementById('stage');
    if (!stage) {
        disableUiV3Toon();
        return null;
    }

    let renderer: THREE.WebGLRenderer | null = null;
    try {
        renderer = new THREE.WebGLRenderer({
            alpha: true,
            antialias: true,
            powerPreference: 'high-performance',
        });
    } catch {
        renderer = null;
    }
    if (!renderer) {
        disableUiV3Toon();
        return null;
    }

    try {
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;

    const canvas = renderer.domElement;
    canvas.className = 'ui-v3-toon-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    stage.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAM_FOV, 1, 0.1, 60);
    camera.position.set(0, 0, CAM_Z);
    camera.lookAt(0, 0, 0);

    // 明快通透绘本布光（配合冷青蓝阴影 3 阶 gradientMap，让角色干净鲜活）
    const hemiLight = new THREE.HemisphereLight(0xfffdf5, 0x8cc2e0, 1.15);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff8e8, 1.05);
    keyLight.position.set(4.5, 7.5, 6.5);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xcceeff, 0.42);
    rimLight.position.set(-5, 3, -3);
    scene.add(rimLight);

    let initialLook: TakaLook = defaultTakaLook();
    try {
        initialLook = loadTakaLook(pack().id);
    } catch {
        initialLook = defaultTakaLook();
    }

    const taka: TakaToonActor = buildTakaToonActor(initialLook);
    const rivet: RivetToonActor = buildRivetToonActor();
    const oldMachine: OldMachineToonActor = buildOldMachineToonActor();
    const seagull: SeagullToonActor = buildSeagullToonActor();
    const whale: WhaleToonActor = buildWhaleToonActor();
    const r757: R757ToonActor = buildR757ToonActor();
    const otter: OtterToonActor = buildOtterToonActor();
    const cat: SimpleToonActor = buildCatToonActor();
    const bee: SimpleToonActor = buildBeeToonActor();
    const lobster: SimpleToonActor = buildLobsterToonActor();
    taka.root.visible = false;
    rivet.root.visible = false;
    oldMachine.root.visible = false;
    seagull.root.visible = false;
    whale.root.visible = false;
    r757.root.visible = false;
    otter.root.visible = false;
    cat.root.visible = false;
    bee.root.visible = false;
    lobster.root.visible = false;
    scene.add(
        taka.root,
        rivet.root,
        oldMachine.root,
        seagull.root,
        whale.root,
        r757.root,
        otter.root,
        cat.root,
        bee.root,
        lobster.root,
    );

    // 3D 选项道具与头顶思考泡泡容器
    const choiceGroup = new THREE.Group();
    scene.add(choiceGroup);
    let choiceNodes: ToonChoiceNode[] = [];
    let lastChoiceItems: ToonChoiceItem[] = [];
    let choiceClickLocked = false;
    let lookHoldUntil = 0;
    let spokenChoiceIdx: number | null = null;

    // 统一演出 DSL 镜头推近状态
    let camFocusTargetZ = CAM_Z;
    let camFocusUntil = 0;

    // 三人同框跟随说话人调度（?taka_trio_focus=0 回退静态分槽）
    const trioFocusFeatureOn = trioFocusEnabled();
    let trioMemory: TrioFocusMemory = { ...INITIAL_TRIO_MEMORY };
    let trioPoses: Partial<Record<TrioRole, TrioSlotTarget>> = {};
    let lastTrioActive = false;
    let lastTrioFocus: TrioRole | null = null;

    const TRIO_VISUAL_HEIGHT: Record<TrioRole, number> = {
        taka: TAKA_VISUAL_HEIGHT,
        rivet: RIVET_VISUAL_HEIGHT,
        otter: OTTER_VISUAL_HEIGHT,
    };
    const trioRootOf = (role: TrioRole): THREE.Object3D =>
        role === 'taka' ? taka.root : role === 'rivet' ? rivet.root : otter.root;
    const commitTrioPose = (role: TrioRole, p: TrioSlotTarget): void => {
        const root = trioRootOf(role);
        const { wx, wy, worldH } = screenToWorld(p.sx, p.sy, p.z);
        root.position.set(wx, wy, p.z);
        root.scale.setScalar(Math.max(0.2, ((p.pxH / vh) * worldH) / TRIO_VISUAL_HEIGHT[role]));
    };

    const syncSpokenChoice = () => {
        for (const n of choiceNodes) {
            n.spoken = spokenChoiceIdx !== null && n.item.choiceIndex === spokenChoiceIdx;
        }
    };

    const rebuildChoiceNodes = (items: ToonChoiceItem[]) => {
        lastChoiceItems = items;
        for (const n of choiceNodes) {
            choiceGroup.remove(n.root);
            n.dispose();
        }
        choiceNodes = [];
        choiceClickLocked = false;
        document.body.classList.remove('ui-v3-toon-hovering');

        items.forEach((item, idx) => {
            const node = createToonChoiceNode(item, idx);
            choiceGroup.add(node.root);
            choiceNodes.push(node);
        });
        syncSpokenChoice();
    };

    // 主题切换（warm ↔ night）时实时重绘 3D 选项泡泡与名牌贴图
    const onThemeChange = () => {
        if (lastChoiceItems.length) rebuildChoiceNodes(lastChoiceItems);
    };
    document.addEventListener('taka-theme-change', onThemeChange);

    const unsubChoices = subscribeToonChoices(rebuildChoiceNodes);
    const unsubSpoken = subscribeSpokenChoice((idx) => {
        spokenChoiceIdx = idx;
        syncSpokenChoice();
        if (idx !== null && taka.root.visible) {
            const hit = choiceNodes.find(n => n.item.choiceIndex === idx);
            if (hit) {
                taka.setLookTarget(
                    hit.root.position.x - taka.root.position.x,
                    hit.root.position.y - taka.root.position.y,
                );
                lookHoldUntil = performance.now() + 900;
            }
        }
    });

    // 监听统一演出 DSL 总线事件（旁路千问、story-acts、内联 [fx:...] 全部收口于此）
    const onDslEvent = (e: Event) => {
        const detail = (e as CustomEvent<ToonActEvent>).detail;
        if (!detail || !isReader3DActive()) return;
        const { target, primitive, param, durMs } = detail;
        if (primitive === 'cam_focus') {
            camFocusTargetZ = CAM_Z * 0.88;
            camFocusUntil = performance.now() + (durMs || 1200);
            return;
        }
        const actorKey = (target ?? 'taka').toLowerCase();
        if (actorKey === 'taka' || actorKey === 'all') {
            taka.playAct(primitive, param ?? undefined, durMs);
        }
        if (actorKey.startsWith('rivet') || actorKey === 'all') {
            if (rivet.root.visible) rivet.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('oldmachine') || actorKey === 'all') {
            if (oldMachine.root.visible) oldMachine.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('seagull') || actorKey === 'all') {
            if (seagull.root.visible) seagull.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('whale') || actorKey === 'all') {
            if (whale.root.visible) whale.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('r757') || actorKey === '757' || actorKey === 'all') {
            if (r757.root.visible) r757.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('otter') || actorKey === 'all') {
            if (otter.root.visible) otter.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('cat') || actorKey === 'all') {
            if (cat.root.visible) cat.playAct(primitive, durMs);
        }
        if (actorKey.startsWith('lobster') || actorKey === 'all') {
            if (lobster.root.visible) lobster.playAct(primitive, durMs);
        }
    };
    document.addEventListener('taka-dsl-stage-event', onDslEvent);

    let vw = Math.max(1, window.innerWidth);
    let vh = Math.max(1, window.innerHeight);

    const syncSize = () => {
        vw = Math.max(1, window.innerWidth);
        vh = Math.max(1, window.innerHeight);
        camera.aspect = vw / vh;
        camera.updateProjectionMatrix();
        renderer.setSize(vw, vh, false);
    };
    syncSize();

    const screenToWorld = (sx: number, sy: number, z = 0): { wx: number; wy: number; worldW: number; worldH: number } => {
        const dist = CAM_Z - z;
        const worldH = 2 * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2)) * dist;
        const worldW = worldH * (vw / vh);
        const ndcX = (sx / vw) * 2 - 1;
        const ndcY = 1 - (sy / vh) * 2;
        return {
            wx: ndcX * (worldW / 2),
            wy: ndcY * (worldH / 2),
            worldW,
            worldH,
        };
    };

    /** 将 3D 角色按视口安全区精准定位与定标（拖拽时 1:1 实时跟手） */
    const placeTaka = (
        el: HTMLElement,
        hasRightNpc: boolean,
        hasLeftNpc: boolean,
        withWhale: boolean,
    ): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');
        const isDragging =
            el.hasAttribute('data-taka-dragging') ||
            document.body.classList.contains('pre-sequence-active');

        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;

        const isSurface =
            el.closest('.surface, [data-environment="surface"]') !== null &&
            el.closest('.underwater') === null;

        if (isDragging) {
            // 2D 拖拽玩法期间 1:1 实时跟随手指坐标，仅限制合理尺寸不爆屏
            pxH = clamp(rect.height, vh * 0.28, vh * 0.44);
        } else if (isLandscape) {
            // 横屏：与抹香鲸同框时站在左前下方前景（z=0），鲸鱼在深海后景（z=-2.4），绝对 0 穿模、完整露出鲸眼与尾伤
            if (withWhale) {
                pxH = clamp(rect.height * 0.60, vh * 0.34, vh * 0.40);
                sx = vw * 0.19;
                sy = vh * 0.58;
            } else {
                // 常规横屏：塔卡完整全身入画（48%~53% 视口高度），安全站位偏左中，绝不被底边裁切或与底部 UI 重叠
                pxH = clamp(rect.height * 0.72, vh * 0.48, vh * 0.53);
                if (hasLeftNpc && !hasRightNpc) {
                    sx = clamp(Math.max(sx, vw * 0.58), vw * 0.56, vw * 0.72);
                } else {
                    const targetMinX = vw * 0.24;
                    const targetMaxX = hasRightNpc ? vw * 0.36 : vw * 0.40;
                    sx = clamp(sx * 0.85 + vw * 0.06, targetMinX, targetMaxX);
                }
                sy = clamp(sy, vh * 0.42, vh * 0.53);
            }
        } else if (isSurface) {
            // 竖屏黎明/日出海面场景：向左下方礁石靠拢，让双脚自然踩在礁石表面，避免悬空站在海浪上
            pxH = clamp(rect.height, vh * 0.29, vh * 0.37);
            sx = vw * 0.33;
            sy = vh * 0.57;
        } else {
            // 竖屏：右侧 NPC（3D 或 2D 回退）同框时缩到约 0.8x 并左移；左侧回退角色则向右让位
            const basePxH = withWhale
                ? clamp(rect.height, vh * 0.22, vh * 0.28)
                : clamp(rect.height, vh * 0.30, vh * 0.42);
            if (withWhale) {
                pxH = basePxH;
                sx = vw * 0.22;
                sy = vh * 0.48;
            } else if (hasRightNpc) {
                pxH = basePxH * 0.80;
                sx = clamp(Math.min(sx, vw * 0.33), vw * 0.22, vw * 0.34);
                sy = clamp(sy, vh * 0.36, vh * 0.54);
            } else if (hasLeftNpc) {
                pxH = basePxH * 0.80;
                sx = clamp(Math.max(sx, vw * 0.67), vw * 0.66, vw * 0.78);
                sy = clamp(sy, vh * 0.36, vh * 0.54);
            } else {
                pxH = basePxH;
                sx = clamp(sx, vw * 0.22, vw * 0.78);
                sy = clamp(sy, vh * 0.30, vh * 0.54);
            }
        }

        const { wx, wy, worldH } = screenToWorld(sx, sy, 0);
        taka.root.position.set(wx, wy, 0);
        const targetWorldH = (pxH / vh) * worldH;
        taka.root.scale.setScalar(Math.max(0.2, targetWorldH / TAKA_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    const placeOldMachine = (el: HTMLElement, hasTrayChoices: boolean): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');

        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;

        if (isLandscape) {
            pxH = clamp(rect.height * 0.72, vh * 0.45, vh * 0.51);
            sx = clamp(sx, vw * 0.56, vw * 0.72);
            sy = clamp(sy, vh * 0.40, vh * 0.52);
        } else {
            // 竖屏偏右安全区：有前景玩具托盘时同步进入 28%~39% 中段，绝不与下方玩具托盘重叠
            pxH = hasTrayChoices
                ? clamp(rect.height, vh * 0.23, vh * 0.28)
                : clamp(rect.height, vh * 0.27, vh * 0.34);
            sx = clamp(Math.max(sx, vw * 0.67), vw * 0.66, vw * 0.76);
            sy = clamp(sy, vh * 0.28, hasTrayChoices ? vh * 0.38 : vh * 0.50);
        }

        const npcZ = -0.78;
        const { wx, wy, worldH } = screenToWorld(sx, sy, npcZ);
        oldMachine.root.position.set(wx, wy, npcZ);
        const targetWorldH = (pxH / vh) * worldH;
        oldMachine.root.scale.setScalar(Math.max(0.2, targetWorldH / OLDMACHINE_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    const placeSeagull = (el: HTMLElement): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');

        // 放置在海面右上方空域，优雅盘旋滑翔
        const sx = isLandscape
            ? clamp(rect.left + rect.width / 2, vw * 0.60, vw * 0.78)
            : clamp(rect.left + rect.width / 2, vw * 0.62, vw * 0.78);
        const sy = isLandscape
            ? clamp(rect.top + rect.height / 2, vh * 0.16, vh * 0.28)
            : clamp(rect.top + rect.height / 2, vh * 0.15, vh * 0.24);
        const pxH = isLandscape
            ? clamp(vh * 0.22, 110, 180)
            : clamp(vw * 0.28, 92, 136);

        const { wx, wy, worldH } = screenToWorld(sx, sy, 0.1);
        seagull.root.position.set(wx, wy, 0.1);
        const targetWorldH = (pxH / vh) * worldH;
        seagull.root.scale.setScalar(Math.max(0.22, targetWorldH / SEAGULL_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    /** 把小钉按屏幕坐标落位（间距保护需要二次微调时复用） */
    const commitRivet = (sx: number, sy: number, pxH: number): void => {
        const npcZ = -0.78;
        const { wx, wy, worldH } = screenToWorld(sx, sy, npcZ);
        rivet.root.position.set(wx, wy, npcZ);
        rivet.root.scale.setScalar(Math.max(0.2, ((pxH / vh) * worldH) / RIVET_VISUAL_HEIGHT));
    };

    /** besideOtter：Ch05 f–j 三人同框（塔卡 + 仰泳海獭 + 小钉），小钉让到右侧/下侧独立槽位 */
    const placeRivet = (el: HTMLElement, hasTrayChoices: boolean, besideOtter = false): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');

        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;

        if (isLandscape) {
            pxH = clamp(rect.height * 0.72, vh * 0.47, vh * 0.52);
            // 三人同框：上限从 0.70vw 放宽到 0.80vw 并靠右（0.76~0.80vw），把中段让给仰泳海獭
            sx = besideOtter ? clamp(sx, vw * 0.76, vw * 0.80) : clamp(sx, vw * 0.54, vw * 0.70);
            sy = clamp(sy, vh * 0.41, vh * 0.52);
        } else {
            pxH = besideOtter
                ? clamp(rect.height, vh * 0.22, vh * 0.26)
                : hasTrayChoices
                    ? clamp(rect.height, vh * 0.23, vh * 0.29)
                    : clamp(rect.height, vh * 0.28, vh * 0.38);
            sx = clamp(Math.max(sx, vw * 0.64), vw * 0.60, vw * 0.76);
            // 三人同框：与仰泳海獭上下错位（小钉在下 0.48~0.52vh），不再共用 [0.27, 0.49]vh
            sy = besideOtter ? clamp(sy, vh * 0.48, vh * 0.52) : clamp(sy, vh * 0.27, hasTrayChoices ? vh * 0.38 : vh * 0.49);
        }

        commitRivet(sx, sy, pxH);
        return { sx, sy, pxH };
    };

    const placeWhale = (el: HTMLElement, hasTrayChoices: boolean): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');

        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxW = rect.width;

        if (isLandscape) {
            // 横屏：完整呈现巨鲸全貌（54%~76% 视口宽），稳居舞台中右上方，左前下方完全让给塔卡
            pxW = clamp(rect.width * 0.92, vw * 0.54, vw * 0.76);
            sx = clamp(sx, vw * 0.56, vw * 0.65);
            sy = clamp(sy, vh * 0.30, vh * 0.42);
        } else {
            // 竖屏：完整横跨 74%~92% 屏宽，额头、眼睛与尾柄伤口全部入画，不压下方托盘
            pxW = clamp(rect.width * 0.96, vw * 0.74, vw * 0.92);
            sx = clamp(sx, vw * 0.51, vw * 0.57);
            sy = clamp(sy, vh * 0.20, hasTrayChoices ? vh * 0.29 : vh * 0.36);
        }

        // 动态深海 Z 景深：确保即使大屏放大，鲸鱼正面最凸点仍严格在塔卡后背之后，物理上 100% 零穿模
        const whaleZ = -2.4;
        const { wx, wy, worldW } = screenToWorld(sx, sy, whaleZ);
        whale.root.position.set(wx, wy, whaleZ);
        const targetWorldW = (pxW / vw) * worldW;
        whale.root.scale.setScalar(Math.max(0.35, targetWorldW / WHALE_VISUAL_WIDTH));
        return { sx, sy, pxH: pxW * 0.40 };
    };

    const placeR757 = (el: HTMLElement, hasTrayChoices: boolean): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');
        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;
        if (isLandscape) {
            pxH = clamp(rect.height * 0.72, vh * 0.44, vh * 0.50);
            sx = clamp(sx, vw * 0.56, vw * 0.72);
            sy = clamp(sy, vh * 0.40, vh * 0.52);
        } else {
            pxH = hasTrayChoices
                ? clamp(rect.height, vh * 0.23, vh * 0.28)
                : clamp(rect.height, vh * 0.27, vh * 0.35);
            sx = clamp(Math.max(sx, vw * 0.65), vw * 0.62, vw * 0.76);
            sy = clamp(sy, vh * 0.27, hasTrayChoices ? vh * 0.38 : vh * 0.49);
        }
        const npcZ = -0.78;
        const { wx, wy, worldH } = screenToWorld(sx, sy, npcZ);
        r757.root.position.set(wx, wy, npcZ);
        r757.root.scale.setScalar(Math.max(0.2, ((pxH / vh) * worldH) / R757_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    /** besideRivet：Ch05 f–j 三人同框，海獭占中间偏左/上侧独立槽位，并把 Z 深度拉到小钉之后 */
    const placeOtter = (
        el: HTMLElement,
        hasTrayChoices: boolean,
        isFloating: boolean,
        besideRivet = false,
    ): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');
        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;
        if (isLandscape) {
            // 仰泳态横躺约 79°：可视宽度≈身高，定标收窄到 [0.28vh, 0.34vh]，防止横躺过宽插进相邻角色
            pxH = isFloating
                ? clamp(rect.height * 0.78, vh * 0.28, vh * 0.34)
                : clamp(rect.height * 0.78, vh * 0.44, vh * 0.50);
            sx = besideRivet ? clamp(sx, vw * 0.48, vw * 0.53) : clamp(sx, vw * 0.56, vw * 0.72);
            sy = clamp(sy, vh * 0.40, vh * 0.54);
        } else {
            pxH = besideRivet
                ? clamp(rect.height, vh * 0.22, vh * 0.26)
                : hasTrayChoices
                    ? clamp(rect.height, vh * 0.23, vh * 0.29)
                    : clamp(rect.height, vh * 0.28, vh * 0.36);
            sx = clamp(Math.max(sx, vw * 0.62), vw * 0.58, vw * 0.76);
            // 三人同框：仰泳海獭在上（0.26~0.30vh），小钉在下（0.48~0.52vh），避免三者挤成一团
            sy = besideRivet ? clamp(sy, vh * 0.26, vh * 0.30) : clamp(sy, vh * 0.27, hasTrayChoices ? vh * 0.38 : vh * 0.49);
        }
        // 与小钉（-0.78）拉开 Z 深度，避免同深度穿插；仍是塔卡（z=0）之后的背景层
        const npcZ = besideRivet ? -1.0 : -0.78;
        const { wx, wy, worldH } = screenToWorld(sx, sy, npcZ);
        otter.root.position.set(wx, wy, npcZ);
        otter.root.scale.setScalar(Math.max(0.2, ((pxH / vh) * worldH) / OTTER_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    /** 屏幕包围盒（视口坐标）：把 3D 角色的世界包围盒 8 个角投影到屏幕，用于相邻角色间距保护 */
    const screenBoxOf = (root: THREE.Object3D): { left: number; right: number; top: number; bottom: number } | null => {
        root.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(root);
        if (box.isEmpty()) return null;
        camera.updateMatrixWorld();
        const corner = new THREE.Vector3();
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (let i = 0; i < 8; i++) {
            corner.set(
                i & 1 ? box.max.x : box.min.x,
                i & 2 ? box.max.y : box.min.y,
                i & 4 ? box.max.z : box.min.z,
            ).project(camera);
            const px = (corner.x + 1) / 2 * vw;
            const py = (1 - corner.y) / 2 * vh;
            if (px < left) left = px;
            if (px > right) right = px;
            if (py < top) top = py;
            if (py > bottom) bottom = py;
        }
        return { left, right, top, bottom };
    };

    /** 相邻右侧 NPC 的净间距硬保护：按布局方向沿分离轴推开小钉——横屏两 NPC 左右分槽（推右），
     *  竖屏上下错位（推下）；只动小钉，且不越出视口。 */
    const separateNpcPair = (
        otterRoot: THREE.Object3D,
        rivetPos: { sx: number; sy: number; pxH: number },
        isLandscape: boolean,
    ): { sx: number; sy: number; pxH: number } => {
        const ob = screenBoxOf(otterRoot);
        const rb = screenBoxOf(rivet.root);
        if (!ob || !rb) return rivetPos;
        const overlapX = Math.min(ob.right, rb.right) - Math.max(ob.left, rb.left); // <0 表示横向净间距
        const overlapY = Math.min(ob.bottom, rb.bottom) - Math.max(ob.top, rb.top); // <0 表示纵向净间距
        if (isLandscape) {
            if (overlapY > 0 && overlapX > -NPC_MIN_GAP) {
                const shift = Math.min(NPC_MIN_GAP + overlapX, Math.max(0, vw - 8 - rb.right));
                if (shift > 0.5) {
                    const next = { ...rivetPos, sx: rivetPos.sx + shift };
                    commitRivet(next.sx, next.sy, next.pxH);
                    return next;
                }
            }
        } else if (overlapX > 0 && overlapY > -NPC_MIN_GAP) {
            const shift = Math.min(NPC_MIN_GAP + overlapY, Math.max(0, vh - 8 - rb.bottom));
            if (shift > 0.5) {
                const next = { ...rivetPos, sy: rivetPos.sy + shift };
                commitRivet(next.sx, next.sy, next.pxH);
                return next;
            }
        }
        return rivetPos;
    };

    const placeCritter = (
        actor: SimpleToonActor,
        el: HTMLElement,
        hasTrayChoices: boolean,
        zDepth: number,
    ): { sx: number; sy: number; pxH: number } => {
        const rect = el.getBoundingClientRect();
        const isLandscape = document.body.classList.contains('book-mode');
        let sx = rect.left + rect.width / 2;
        let sy = rect.top + rect.height / 2;
        let pxH = rect.height;
        if (isLandscape) {
            pxH = clamp(rect.height * 0.85, vh * 0.24, vh * 0.34);
            sx = clamp(sx, vw * 0.50, vw * 0.82);
            sy = clamp(sy, vh * 0.24, vh * 0.58);
        } else {
            pxH = clamp(rect.height * 0.9, vh * 0.16, hasTrayChoices ? vh * 0.22 : vh * 0.26);
            sx = clamp(sx, vw * 0.22, vw * 0.80);
            sy = clamp(sy, vh * 0.22, hasTrayChoices ? vh * 0.38 : vh * 0.48);
        }
        const { wx, wy, worldH } = screenToWorld(sx, sy, zDepth);
        actor.root.position.set(wx, wy, zDepth);
        actor.root.scale.setScalar(Math.max(0.18, ((pxH / vh) * worldH) / CRITTER_VISUAL_HEIGHT));
        return { sx, sy, pxH };
    };

    /** 摆放本场景所有 3D 场景道具与思考泡泡，确保在横竖屏均清晰可点、严格位于角色前方零穿模且不与右侧 NPC 重叠 */
    const layoutChoiceNodes = (
        takaPos: { sx: number; sy: number; pxH: number } | null,
        rivetPos: { sx: number; sy: number; pxH: number } | null,
        rightNpcPos: { sx: number; sy: number; pxH: number } | null,
        hasLeftNpc: boolean,
    ) => {
        if (!choiceNodes.length) return;
        const isLandscape = document.body.classList.contains('book-mode');
        const props = choiceNodes.filter(n => n.archetype !== 'thought-bubble');
        const bubbles = choiceNodes.filter(n => n.archetype === 'thought-bubble');

        // 动态前景安全 Z：塔卡位于 z=0、眼球前凸可达 ~0.66 * takaScale（横屏约 +1.03），
        // 统一将道具与思考泡泡置于塔卡眼球前方，物理上 100% 消除穿模
        const propZ = 1.15;
        const bubbleZ = 1.35;

        // 1. 场景道具类
        props.forEach((node, idx) => {
            if (node.archetype === 'rivet-target' && rivetPos) {
                const { wx, wy, worldH } = screenToWorld(rivetPos.sx, rivetPos.sy, 0.25);
                node.root.position.set(wx, wy, 0.25);
                node.baseScale = Math.max(0.35, ((rivetPos.pxH / vh) * worldH) / 2.2);
                return;
            }

            let sx: number;
            let sy: number;
            if (isLandscape) {
                // 横屏把场景道具摆在舞台中右区（塔卡右侧、右下对白框上方/左侧），清晰舒展
                if (node.archetype === 'light-beam') {
                    sx = vw * 0.62;
                    sy = vh * 0.30;
                } else if (node.archetype === 'coral-branch') {
                    sx = vw * 0.58;
                    sy = vh * 0.60;
                } else {
                    const count = props.length;
                    const span = count > 1 ? 0.26 : 0;
                    const frac = count > 1 ? idx / (count - 1) - 0.5 : 0;
                    sx = vw * (0.64 + frac * span);
                    sy = vh * (0.36 + (idx % 2) * 0.16);
                }
            } else {
                // 竖屏：将「上去」光束移至左上方空旷水域，彻底错开右侧灰色 NPC 机器人
                if (node.archetype === 'light-beam') {
                    sx = vw * 0.25;
                    sy = vh * 0.23;
                } else if (node.archetype === 'coral-branch') {
                    sx = vw * 0.74;
                    sy = vh * 0.54;
                } else {
                    const count = props.length;
                    const frac = count > 1 ? idx / (count - 1) - 0.5 : 0;
                    sx = vw * clamp(0.5 + frac * 0.52, 0.22, 0.78);
                    sy = vh * 0.26;
                }
            }

            const { wx, wy, worldH } = screenToWorld(sx, sy, propZ);
            node.root.position.set(wx, wy, propZ);
            const targetPx = isLandscape ? clamp(vh * 0.26, 120, 210) : clamp(vw * 0.30, 100, 155);
            node.baseScale = Math.max(0.32, ((targetPx / vh) * worldH) / 1.85);
        });

        // 2. 纯对话类：在塔卡头顶上方扇形区域生成 2~3 个漂浮立体思考泡泡云
        if (bubbles.length) {
            const portraitHasRightNpc = !isLandscape && rightNpcPos !== null && rightNpcPos.sx > vw * 0.5;
            const anchorX = takaPos ? takaPos.sx : vw * (isLandscape ? 0.34 : 0.5);
            const anchorY = takaPos
                ? takaPos.sy - takaPos.pxH * (portraitHasRightNpc ? 0.56 : 0.44)
                : vh * 0.36;
            const count = bubbles.length;
            const radiusX = isLandscape
                ? clamp(vw * 0.14, 120, 200)
                : portraitHasRightNpc
                    ? clamp(vw * 0.20, 68, 96)
                    : clamp(vw * 0.28, 86, 130);
            const radiusY = isLandscape
                ? clamp(vh * 0.15, 76, 126)
                : portraitHasRightNpc
                    ? clamp(vh * 0.12, 68, 96)
                    : clamp(vh * 0.11, 64, 96);
            let bubblePx = isLandscape
                ? clamp(vh * 0.18, 96, 148)
                : portraitHasRightNpc
                    ? clamp(vw * 0.21, 74, 96)
                    : clamp(vw * 0.24, 82, 112);
            if (count >= 4) bubblePx *= 0.78;
            const edge = bubblePx / 2 + 8;

            bubbles.forEach((node, idx) => {
                // 扇形角度分布（相对正上方；4 个及以上加大展开角，避免挤成一排重叠）
                const spread = portraitHasRightNpc
                    ? (count === 1 ? 0 : count === 2 ? 0.52 : count === 3 ? 0.74 : 1.22)
                    : (count === 1 ? 0 : count === 2 ? 0.62 : count === 3 ? 0.92 : 1.42);
                const t = count === 1 ? 0 : (idx / (count - 1)) * 2 - 1;
                const angle = t * spread;
                const biasX = isLandscape
                    ? (hasLeftNpc && !rightNpcPos ? -vw * 0.06 : vw * 0.08)
                    : portraitHasRightNpc
                        ? -vw * 0.03
                        : 0;
                const rawSx = anchorX + biasX + Math.sin(angle) * radiusX;
                const rawSy = anchorY - Math.cos(angle) * radiusY;

                const maxBubbleX = rightNpcPos !== null && rightNpcPos.sx > vw * 0.5
                    ? Math.min(vw - edge, Math.max(vw * 0.52, rightNpcPos.sx - edge))
                    : vw - edge;
                const sx = clamp(rawSx, edge, maxBubbleX);
                const sy = clamp(rawSy, edge, portraitHasRightNpc ? vh * 0.34 : vh * 0.58);
                const { wx, wy, worldH } = screenToWorld(sx, sy, bubbleZ);
                node.root.position.set(wx, wy, bubbleZ);
                node.baseScale = Math.max(0.32, ((bubblePx / vh) * worldH) / 1.15);
            });
        }
    };

    // ---------- Raycaster 精准命中（零阻塞 2D 拖拽与 UI 点击） ----------
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    const pickChoiceAt = (clientX: number, clientY: number, target: EventTarget | null): ToonChoiceNode | null => {
        if (!choiceNodes.length || !isReader3DActive()) return null;
        if (overlayHoldsStage()) return null;
        if (target instanceof Element && target.closest(UI_BLOCK_SELECTOR)) return null;

        pointerNdc.x = (clientX / vw) * 2 - 1;
        pointerNdc.y = -(clientY / vh) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, camera);

        const targets: THREE.Object3D[] = [];
        for (const n of choiceNodes) targets.push(...n.hitTargets);
        const hits = raycaster.intersectObjects(targets, false);
        for (const hit of hits) {
            const node = hit.object.userData.toonChoiceNode as ToonChoiceNode | undefined;
            if (node) return node;
        }
        return null;
    };

    let downNode: ToonChoiceNode | null = null;
    let downX = 0;
    let downY = 0;
    let lastStageTapAt = 0;

    // 话筒交互联动状态（悬停 / 按住 / 录音中）
    const MIC_SELECTOR = '.voice-toy-mic, .voice-toy-mic-shell';
    let micHovered = false;
    let micPressed = false;

    const onMicOver = (e: PointerEvent) => {
        if (e.target instanceof Element && e.target.closest(MIC_SELECTOR)) {
            micHovered = true;
        }
    };
    const onMicOut = (e: PointerEvent) => {
        if (e.target instanceof Element && e.target.closest(MIC_SELECTOR)) {
            const rel = e.relatedTarget;
            if (!(rel instanceof Element && rel.closest(MIC_SELECTOR))) {
                micHovered = false;
            }
        }
    };
    const onMicDown = (e: PointerEvent) => {
        if (e.target instanceof Element && e.target.closest(MIC_SELECTOR)) {
            micPressed = true;
        }
    };
    const onMicRelease = () => {
        micPressed = false;
    };

    document.addEventListener('pointerover', onMicOver, true);
    document.addEventListener('pointerout', onMicOut, true);
    document.addEventListener('pointerdown', onMicDown, true);
    window.addEventListener('pointerup', onMicRelease, true);
    window.addEventListener('pointercancel', onMicRelease, true);

    const onPointerMove = (e: PointerEvent) => {
        const hit = pickChoiceAt(e.clientX, e.clientY, e.target);
        for (const n of choiceNodes) n.hovered = n === hit;
        document.body.classList.toggle('ui-v3-toon-hovering', hit !== null);

        if (hit && taka.root.visible) {
            const dx = hit.root.position.x - taka.root.position.x;
            const dy = hit.root.position.y - taka.root.position.y;
            taka.setLookTarget(dx, dy);
        } else if (performance.now() > lookHoldUntil) {
            taka.setLookTarget(null);
        }
    };

    const onPointerDown = (e: PointerEvent) => {
        if (choiceClickLocked) return;
        const hit = pickChoiceAt(e.clientX, e.clientY, e.target);
        downNode = hit;
        downX = e.clientX;
        downY = e.clientY;
        if (hit && taka.root.visible) {
            const dx = hit.root.position.x - taka.root.position.x;
            const dy = hit.root.position.y - taka.root.position.y;
            taka.setLookTarget(dx, dy);
            lookHoldUntil = performance.now() + 360;
            return;
        }

        // 移动端/全端通用：点击舞台空白处（或非拖拽态下的塔卡本体），塔卡转头闪灯 + 轻音回应
        if (!isReader3DActive() || !taka.root.visible) return;
        if (overlayHoldsStage()) return;
        if (document.body.classList.contains('pre-sequence-active')) return;
        if (e.target instanceof Element && e.target.closest(`${UI_BLOCK_SELECTOR}, .codex-hotspot, .touch-target`)) {
            return;
        }
        const now = performance.now();
        if (now - lastStageTapAt < 300) return;
        lastStageTapAt = now;

        const { wx, wy } = screenToWorld(e.clientX, e.clientY, 0);
        taka.triggerTapResponse(wx - taka.root.position.x, wy - taka.root.position.y);
        playTakaAckChirp();
    };

    const onPointerUp = (e: PointerEvent) => {
        if (!downNode || choiceClickLocked || overlayHoldsStage()) {
            downNode = null;
            return;
        }
        const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
        const hit = dist <= 14 ? pickChoiceAt(e.clientX, e.clientY, e.target) : null;
        const picked = hit === downNode ? hit : null;
        downNode = null;

        if (!picked) return;
        e.stopPropagation();
        choiceClickLocked = true;
        picked.clickedAt = performance.now();
        playBubbleTap();

        if (taka.root.visible) {
            const dx = picked.root.position.x - taka.root.position.x;
            const dy = picked.root.position.y - taka.root.position.y;
            taka.setLookTarget(dx, dy);
            lookHoldUntil = performance.now() + 420;
        }

        // 留出 140ms 让孩子看见塔卡转头与 3D 物件 Q 弹反馈，随即切入分支
        setTimeout(() => {
            picked.item.onSelect();
        }, 140);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);

    const onLookChange = (e: Event) => {
        const detail = (e as CustomEvent<TakaLook>).detail;
        if (detail) taka.applyLook(detail);
    };
    document.addEventListener('taka-look-change', onLookChange);
    window.addEventListener('resize', syncSize);

    document.body.classList.add('ui-v3-toon-webgl');

    const reducedMotionQuery = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = reducedMotionQuery?.matches ?? false;
    const onReducedMotionChange = (e: MediaQueryListEvent) => {
        reducedMotion = e.matches;
    };
    reducedMotionQuery?.addEventListener('change', onReducedMotionChange);

    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;
    let disposed = false;

    const frame = (now: number) => {
        if (disposed) return;
        rafId = requestAnimationFrame(frame);
        if (document.hidden) {
            lastTs = now;
            return;
        }
        const dt = Math.min((now - lastTs) / 1000, 0.05);
        lastTs = now;
        if (!reducedMotion) elapsed += dt;

        const active = isReader3DActive();
        canvas.style.display = active ? 'block' : 'none';
        if (!active) {
            document.body.classList.remove('ui-v3-toon-hovering');
            lastTakaBox = null; // 3D 层退场：回退读 #taka-figure 的 DOM 盒
            return;
        }

        // 0. 镜头推近平滑插值（统一 DSL cam_focus；减弱动态效果下保持稳定焦距）
        const desiredCamZ = !reducedMotion && now < camFocusUntil ? camFocusTargetZ : CAM_Z;
        camera.position.z += (desiredCamZ - camera.position.z) * Math.min(1, dt * 6);

        // 1. 定位 NPC（小钉 / 老机器 / 海鸥 / 抹香鲸 / 757 / 小海獭 / 小生物），先查以便塔卡与右侧 NPC 双人构图互相避让
        const rivetEl = findActiveActorEl('rivet');
        const showRivet = rivetEl !== null;
        const otterEl = findActiveActorEl('otter');
        const showOtter = otterEl !== null;
        // Ch05 f–j 三人同框（塔卡 + 仰泳海獭 + 小钉）：两 NPC 各走独立槽位，不再共用同一段 sx/sy
        const npcTrio = showRivet && showOtter;
        const trioFocusOn = npcTrio && trioFocusFeatureOn;
        rivet.root.visible = showRivet;
        let rivetPos: { sx: number; sy: number; pxH: number } | null = null;
        let rivetBasePos: { sx: number; sy: number; pxH: number } | null = null;
        if (showRivet && rivetEl) {
            rivetPos = placeRivet(rivetEl, false, npcTrio);
            rivetBasePos = rivetPos;
            const isPhoto = (rivetEl.dataset.actor ?? '').toLowerCase().includes('photo');
            rivet.setHoldingPhoto(isPhoto);
            rivet.setMode(isPhoto ? 'calm' : inferRivetMode(rivetEl));
            rivet.update(dt, elapsed);
        }

        const oldMachineEl = findActiveActorEl('oldmachine');
        const showOldMachine = oldMachineEl !== null;
        oldMachine.root.visible = showOldMachine;
        let oldMachinePos: { sx: number; sy: number; pxH: number } | null = null;
        if (showOldMachine && oldMachineEl) {
            oldMachinePos = placeOldMachine(oldMachineEl, false);
            oldMachine.setSpeaking(oldMachineEl.classList.contains('is-speaking'));
            oldMachine.update(dt, elapsed);
        }

        const seagullEl = findActiveActorEl('seagull');
        const showSeagull = seagullEl !== null;
        seagull.root.visible = showSeagull;
        if (showSeagull && seagullEl) {
            placeSeagull(seagullEl);
            seagull.setSpeaking(seagullEl.classList.contains('is-speaking'));
            seagull.update(dt, elapsed);
        }

        const whaleEl = findActiveActorEl('whale');
        const showWhale = whaleEl !== null;
        whale.root.visible = showWhale;
        if (showWhale && whaleEl) {
            placeWhale(whaleEl, false);
            whale.setHealed(document.body.classList.contains('whale-healed'));
            whale.setSpeaking(whaleEl.classList.contains('is-speaking'));
            whale.update(dt, elapsed);
        }

        const r757El = findActiveActorEl('r757');
        const showR757 = r757El !== null;
        r757.root.visible = showR757;
        let r757Pos: { sx: number; sy: number; pxH: number } | null = null;
        if (showR757 && r757El) {
            r757Pos = placeR757(r757El, false);
            r757.setVisorDown(r757El.classList.contains('visor-down') || document.body.classList.contains('visor-down'));
            r757.setSpeaking(r757El.classList.contains('is-speaking'));
            r757.update(dt, elapsed);
        }

        otter.root.visible = showOtter;
        let otterPos: { sx: number; sy: number; pxH: number } | null = null;
        let otterBasePos: { sx: number; sy: number; pxH: number } | null = null;
        if (showOtter && otterEl) {
            const isFloating = (otterEl.dataset.actor ?? '').toLowerCase().includes('float');
            otterPos = placeOtter(otterEl, false, isFloating, showRivet);
            otterBasePos = otterPos;
            otter.setFloating(isFloating);
            otter.setSpeaking(otterEl.classList.contains('is-speaking'));
            otter.update(dt, elapsed);
            // 间距硬保护：两 NPC 都落位并更新完姿态后，量真实屏幕包围盒，净间距不足 20px 就再推开小钉
            if (npcTrio && rivetPos && !trioFocusOn) {
                rivetPos = separateNpcPair(otter.root, rivetPos, document.body.classList.contains('book-mode'));
            }
        }

        const catEl = findActiveActorEl('cat');
        const showCat = catEl !== null;
        cat.root.visible = showCat;
        if (showCat && catEl) {
            placeCritter(cat, catEl, false, -0.65);
            cat.setSpeaking(catEl.classList.contains('is-speaking'));
            cat.update(dt, elapsed);
        }

        const beeEl = findActiveActorEl('bee');
        const showBee = beeEl !== null;
        bee.root.visible = showBee;
        if (showBee && beeEl) {
            placeCritter(bee, beeEl, false, -0.45);
            bee.update(dt, elapsed);
        }

        const lobsterEl = findActiveActorEl('lobster');
        const showLobster = lobsterEl !== null;
        lobster.root.visible = showLobster;
        if (showLobster && lobsterEl) {
            placeCritter(lobster, lobsterEl, false, -0.65);
            lobster.setSpeaking(lobsterEl.classList.contains('is-speaking'));
            lobster.update(dt, elapsed);
        }

        // 2. 定位塔卡（兼容 Ch01-Ch05 全部 3D NPC 与 2D 回退，按屏幕中心左右让位）
        const fallbackNpc = findVisibleFallback2dNpc();
        const fallbackOnRight = !!fallbackNpc && fallbackNpc.sx > vw * 0.5;
        const hasRightNpc =
            showRivet || showOldMachine || showWhale || showR757 || showOtter || showCat || showLobster || fallbackOnRight;
        const hasLeftNpc = !!fallbackNpc && !fallbackOnRight;
        const takaEl = document.getElementById('taka-figure');
        const showTaka = isElementVisible(takaEl);
        taka.root.visible = showTaka;
        let takaPos: { sx: number; sy: number; pxH: number } | null = null;
        let takaBasePos: { sx: number; sy: number; pxH: number } | null = null;
        if (showTaka && takaEl) {
            takaPos = placeTaka(takaEl, hasRightNpc, hasLeftNpc, showWhale);
            takaBasePos = takaPos;
            taka.setSpeaking(
                takaEl.classList.contains('st-speaking') || takaEl.classList.contains('is-speaking'),
            );
            taka.setThinking(
                takaEl.classList.contains('st-thinking') || takaEl.classList.contains('st-pondering'),
            );
            const batteryEl = document.getElementById('battery-text');
            const parsedBattery = batteryEl ? parseInt(batteryEl.textContent ?? '100', 10) : 100;
            const isPowerOff =
                takaEl.classList.contains('st-off') || takaEl.dataset.energyLampToken === 'lamp-off';
            taka.setBattery(Number.isFinite(parsedBattery) ? parsedBattery : 100, isPowerOff);
            const isLand =
                takaEl.closest('.land, .surface, [data-environment="surface"], [data-env="land"]') !== null &&
                takaEl.closest('.underwater') === null;
            taka.setMode(isLand ? 'land' : 'underwater');
            // 话筒交互联动：悬停 / 按住 / 录音收听时，驱动塔卡低头看向话筒并点亮底部黄灯呼吸
            const micEl = document.querySelector<HTMLElement>('.voice-toy-mic');
            const micVisible = isElementVisible(micEl);
            const micWrap = micEl?.closest<HTMLElement>('.voice-toy-mic-wrap, .voice-control');
            const micState = micWrap?.dataset.state;
            const micRecording = micState === 'starting' || micState === 'recording';
            if (micVisible && micEl && (micHovered || micPressed || micRecording)) {
                const mr = micEl.getBoundingClientRect();
                const { wx: mwx, wy: mwy } = screenToWorld(mr.left + mr.width / 2, mr.top + mr.height / 2, 0);
                taka.setListeningPose(true, mwx - taka.root.position.x, mwy - taka.root.position.y);
            } else {
                taka.setListeningPose(false);
            }

            taka.setReactionState(readTakaReactionState(takaEl));
            taka.update(dt, elapsed);
            // 本帧 3D 塔卡的真实屏幕盒（sy 为中心、pxH 为可视高度）：供 getToonTakaScreenBox() 只读消费
            lastTakaBox = {
                cx: takaPos.sx,
                topY: takaPos.sy - takaPos.pxH / 2,
                bottomY: takaPos.sy + takaPos.pxH / 2,
            };
        } else {
            taka.setReactionState(null);
            lastTakaBox = null;
        }

        // 2.5 三人同框：按说话人改写三人目标槽位并做屏幕坐标 lerp（首帧吸附，reduce-motion 直接到位）
        if (trioFocusOn && takaEl && takaBasePos && rivetBasePos && otterBasePos && taka.root.visible) {
            const speakingRole: TrioRole | null = otterEl?.classList.contains('is-speaking')
                ? 'otter'
                : rivetEl?.classList.contains('is-speaking')
                    ? 'rivet'
                    : takaEl.classList.contains('is-speaking') ? 'taka' : null;
            trioMemory = updateTrioFocusMemory(trioMemory, speakingRole);
            const targets = trioSlotTargets({
                isLandscape: document.body.classList.contains('book-mode'),
                memory: trioMemory,
                base: { taka: takaBasePos, rivet: rivetBasePos, otter: otterBasePos },
                vw,
                vh,
            });
            // 目标态间距保护：横屏对任意两个屏幕包围盒净间距不足的目标做水平推开（在 lerp 前完成，不瞬移）
            const roles: TrioRole[] = ['taka', 'otter', 'rivet'];
            const pairs: [TrioRole, TrioRole][] = [['taka', 'otter'], ['taka', 'rivet'], ['otter', 'rivet']];
            if (document.body.classList.contains('book-mode')) {
                for (let pass = 0; pass < 4; pass++) {
                    const boxes = {} as Record<TrioRole, NonNullable<ReturnType<typeof screenBoxOf>> | null>;
                    for (const r of roles) {
                        commitTrioPose(r, targets[r]);
                        boxes[r] = screenBoxOf(trioRootOf(r));
                    }
                    let moved = false;
                    for (const [a, b] of pairs) {
                        const ba = boxes[a];
                        const bb = boxes[b];
                        if (!ba || !bb) continue;
                        const overlapX = Math.min(ba.right, bb.right) - Math.max(ba.left, bb.left);
                        const overlapY = Math.min(ba.bottom, bb.bottom) - Math.max(ba.top, bb.top);
                        if (overlapY <= 0 || overlapX <= -NPC_MIN_GAP) continue;
                        const need = overlapX + NPC_MIN_GAP;
                        if (a === 'taka') {
                            targets[b].sx += need;
                            if (bb.right + need > vw - 12) targets[a].sx -= (bb.right + need) - (vw - 12);
                        } else if (b === 'taka') {
                            targets[a].sx += need;
                            if (ba.right + need > vw - 12) targets[b].sx -= (ba.right + need) - (vw - 12);
                        } else {
                            targets[a].sx -= need * 0.5;
                            targets[b].sx += need * 0.5;
                        }
                        moved = true;
                    }
                    if (!moved) break;
                }
            }
            const alpha = reducedMotion ? 1 : Math.min(1, dt * 6);
            const nextPoses: Partial<Record<TrioRole, TrioSlotTarget>> = {};
            for (const r of roles) {
                const prev = trioPoses[r] ?? targets[r];
                const lerped = lerpTrioPose(prev, targets[r], trioPoses[r] ? alpha : 1);
                commitTrioPose(r, lerped);
                nextPoses[r] = lerped;
            }
            trioPoses = nextPoses;
            takaPos = { sx: nextPoses.taka!.sx, sy: nextPoses.taka!.sy, pxH: nextPoses.taka!.pxH };
            rivetPos = { sx: nextPoses.rivet!.sx, sy: nextPoses.rivet!.sy, pxH: nextPoses.rivet!.pxH };
            otterPos = { sx: nextPoses.otter!.sx, sy: nextPoses.otter!.sy, pxH: nextPoses.otter!.pxH };
            lastTrioActive = true;
            lastTrioFocus = trioMemory.focusSpeaker;
            if (takaPos) {
                lastTakaBox = {
                    cx: takaPos.sx,
                    topY: takaPos.sy - takaPos.pxH / 2,
                    bottomY: takaPos.sy + takaPos.pxH / 2,
                };
            }
        } else if (lastTrioActive) {
            trioPoses = {};
            lastTrioActive = false;
            lastTrioFocus = null;
            trioMemory = { ...INITIAL_TRIO_MEMORY };
        }

        // 3. 摆放并动画驱动 3D 选项道具与头顶思考泡泡
        choiceGroup.visible = choiceNodes.length > 0;
        if (choiceNodes.length) {
            const rightNpcPos = oldMachinePos ?? rivetPos ?? r757Pos ?? otterPos ?? (fallbackOnRight ? fallbackNpc : null);
            layoutChoiceNodes(takaPos, rivetPos, rightNpcPos, hasLeftNpc);
            for (const n of choiceNodes) n.update(dt, elapsed);
        }

        if (
            showTaka ||
            showRivet ||
            showOldMachine ||
            showSeagull ||
            showWhale ||
            showR757 ||
            showOtter ||
            showCat ||
            showBee ||
            showLobster ||
            choiceNodes.length > 0
        ) {
            renderer.render(scene, camera);
        } else {
            renderer.clear();
        }
    };

    const debugHost = globalThis as typeof globalThis & {
        __takaToonDebug?: { snapshot(): Record<string, unknown> };
    };
    debugHost.__takaToonDebug = {
        snapshot() {
            camera.updateMatrixWorld();
            const boxes: Record<string, unknown> = {};
            const entries: [string, THREE.Object3D][] = [['taka', taka.root], ['rivet', rivet.root], ['otter', otter.root]];
            for (const [key, root] of entries) {
                if (!root.visible) continue;
                const b = screenBoxOf(root);
                if (!b) continue;
                boxes[key] = { ...b, cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2, z: root.position.z, scale: root.scale.x };
            }
            const v = new THREE.Vector3();
            const choices = choiceNodes.map(n => {
                n.root.getWorldPosition(v).project(camera);
                return { label: n.item.label, choiceIndex: n.item.choiceIndex, sx: (v.x + 1) / 2 * vw, sy: (1 - v.y) / 2 * vh };
            });
            return {
                readerActive: isReader3DActive(),
                trioActive: lastTrioActive,
                focus: lastTrioFocus,
                memory: { ...trioMemory },
                vw,
                vh,
                boxes,
                choices,
            };
        },
    };

    rafId = requestAnimationFrame(frame);

    return {
        applyLook(look: TakaLook) {
            taka.applyLook(look);
        },
        dispose() {
            disposed = true;
            lastTakaBox = null;
            delete debugHost.__takaToonDebug;
            cancelAnimationFrame(rafId);
            unsubChoices();
            unsubSpoken();
            rebuildChoiceNodes([]);
            document.removeEventListener('taka-dsl-stage-event', onDslEvent);
            document.removeEventListener('taka-theme-change', onThemeChange);
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('pointerup', onPointerUp, true);
            document.removeEventListener('pointerover', onMicOver, true);
            document.removeEventListener('pointerout', onMicOut, true);
            document.removeEventListener('pointerdown', onMicDown, true);
            window.removeEventListener('pointerup', onMicRelease, true);
            window.removeEventListener('pointercancel', onMicRelease, true);
            window.removeEventListener('resize', syncSize);
            reducedMotionQuery?.removeEventListener('change', onReducedMotionChange);
            document.removeEventListener('taka-look-change', onLookChange);
            document.body.classList.remove('ui-v3-toon-webgl', 'ui-v3-toon-hovering', 'ui-v3-3d-choices');
            taka.dispose();
            rivet.dispose();
            oldMachine.dispose();
            seagull.dispose();
            whale.dispose();
            r757.dispose();
            otter.dispose();
            cat.dispose();
            bee.dispose();
            lobster.dispose();
            renderer.dispose();
            canvas.remove();
        },
    };
    } catch {
        try { renderer.dispose(); } catch { /* 初始化中途失败，上下文能放就放 */ }
        stage.querySelector(':scope > .ui-v3-toon-canvas')?.remove();
        disableUiV3Toon();
        return null;
    }
}
