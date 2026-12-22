// 塔卡（TAKA）三渲二（Toon Shading）实时 3D 角色模型
// 完整保留 experiments/3d/taka_3d.html 的全部程序化几何体与叙事细节：
// 圆角铁盒机身、正面涂色 CanvasTexture 面板、松动带锈螺丝、缺损螺孔+海藻、
// 凸面观察窗单眼+眨眼、底部三盏指示灯、波纹软管双臂+软胶夹、伸缩腿、背部空调外机风扇。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { defaultTakaLook, type TakaLook } from '../taka-look';
import {
    addToonOutline,
    createGlowSprite,
    createToonMaterial,
    paintTakaLookCanvas,
    resolveTakaShellHex,
    TOON_INK_COLOR,
} from './toon-materials';
import type { ToonActPrimitive } from './toon-dsl-bridge';
import {
    evaluateTakaLampPose,
    evaluateTakaReactionPose,
    type TakaReactionState,
} from './taka-reaction-bridge';

export type TakaToonMode = 'underwater' | 'land';

export interface TakaToonActor {
    root: THREE.Group;
    applyLook(look: TakaLook): void;
    setMode(mode: TakaToonMode): void;
    setSpeaking(speaking: boolean): void;
    setThinking(thinking: boolean): void;
    /** 同步单眼外圈能量环（0-100；off=true 或 battery<=0 时整圈熄灭） */
    setBattery(battery: number, off?: boolean): void;
    setReactionState(state: TakaReactionState | null): void;
    /** 让塔卡真实转头朝向目标方向（dx/dy 为目标相对塔卡的世界偏移；传 null 恢复默认视角） */
    setLookTarget(dx: number | null, dy?: number): void;
    /** 话筒交互联动：俯身低头 + 好奇歪头 + 点亮底部中间黄色通讯指示灯 */
    setListeningPose(active: boolean, dx?: number, dy?: number): void;
    /** 轻点空白处回应：目光轻微追随 0.8s + 主眼灯双闪 + 底部三灯顺次扫亮 */
    triggerTapResponse(dx: number, dy: number): void;
    /** 统一精简 DSL 演出执行口（lamp_glow / head_tilt / nod_gentle / body_tense / move_float / hand_wave） */
    playAct(primitive: ToonActPrimitive, param?: string | null, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

/** 生成与机身正面贴合的圆角矩形几何体，UV 严格归一化到 [0..1] 供 CanvasTexture 精准映射 */
function createRoundedFrontPanelGeometry(w: number, h: number, r: number): THREE.ShapeGeometry {
    const hw = w / 2;
    const hh = h / 2;
    const shape = new THREE.Shape();
    shape.moveTo(-hw + r, -hh);
    shape.lineTo(hw - r, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
    shape.lineTo(hw, hh - r);
    shape.quadraticCurveTo(hw, hh, hw - r, hh);
    shape.lineTo(-hw + r, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
    shape.lineTo(-hw, -hh + r);
    shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

    const geo = new THREE.ShapeGeometry(shape, 8);
    const pos = geo.attributes.position;
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i);
        const py = pos.getY(i);
        uvs[i * 2] = (px + hw) / w;
        uvs[i * 2 + 1] = (py + hh) / h;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    return geo;
}

export function buildTakaToonActor(initialLook: TakaLook = defaultTakaLook()): TakaToonActor {
    const root = new THREE.Group();
    const swayGroup = new THREE.Group();
    root.add(swayGroup);

    // 明快温润油画棒固有色（去灰提纯，与钴蓝/明黄/橘红背景自然呼应）
    const matBody = createToonMaterial(resolveTakaShellHex(initialLook));
    const matPanel = createToonMaterial(0x5d7a92);
    const matNut = createToonMaterial(0x7c97ad);
    const matNutRust = createToonMaterial(0xd67942);
    const matScreenRing = createToonMaterial(0x2f4356);
    const matGripper = createToonMaterial(0x4c6275);
    const matHose = createToonMaterial(0xc6d8e6);
    const matArmJoint = createToonMaterial(0x8aa6bd);
    const matSlot = createToonMaterial(0x2e4052);
    const matLegOuter = createToonMaterial(0x88a5bd);
    const matLegInner = createToonMaterial(0x7694ad);
    const matBlade = createToonMaterial(0x637f96, { side: THREE.DoubleSide });

    // 正面涂色 CanvasTexture 面板（512x624，与 1.2 : 1.46 机身比例一致）
    const paintCanvas = document.createElement('canvas');
    paintCanvas.width = 512;
    paintCanvas.height = 624;
    paintTakaLookCanvas(paintCanvas, initialLook);
    const paintTexture = new THREE.CanvasTexture(paintCanvas);
    paintTexture.colorSpace = THREE.SRGBColorSpace;
    paintTexture.needsUpdate = true;

    const matFrontPaint = createToonMaterial(0xffffff, {
        map: paintTexture,
    });

    const bodyCenterY = 0.9;
    const halfH = 1.46 / 2;

    // --- 身体：方形圆角铁盒 + BackSide 手绘炭灰描边 ---
    const body = new THREE.Mesh(new RoundedBoxGeometry(1.2, 1.46, 0.85, 4, 0.06), matBody);
    body.position.y = bodyCenterY;
    addToonOutline(body, [1.045, 1.038, 1.055]);
    swayGroup.add(body);

    // 正面涂装面板（紧贴盒体正面 z=+0.427，承接暖纸画室实时涂色）
    const frontPanel = new THREE.Mesh(createRoundedFrontPanelGeometry(1.1, 1.36, 0.05), matFrontPaint);
    frontPanel.position.set(0, bodyCenterY, 0.427);
    swayGroup.add(frontPanel);

    // 铁皮接缝炭笔线条
    const bodyEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(body.geometry, 22),
        new THREE.LineBasicMaterial({ color: TOON_INK_COLOR, transparent: true, opacity: 0.32 }),
    );
    bodyEdges.position.copy(body.position);
    swayGroup.add(bodyEdges);

    // ---------- 六角螺丝（保留全部叙事细节） ----------
    const nutGeoCache = new Map<string, THREE.CylinderGeometry>();
    const slotGeoH = new THREE.BoxGeometry(0.034, 0.007, 0.005);
    const slotGeoV = new THREE.BoxGeometry(0.007, 0.034, 0.005);

    function makeNut(radius = 0.055, height = 0.02, mat = matNut): THREE.Group {
        const key = `${radius}_${height}`;
        let headGeo = nutGeoCache.get(key);
        if (!headGeo) {
            headGeo = new THREE.CylinderGeometry(radius, radius, height, 6);
            nutGeoCache.set(key, headGeo);
        }
        const nut = new THREE.Group();
        const head = new THREE.Mesh(headGeo, mat);
        head.rotation.x = Math.PI / 2;
        nut.add(head);
        for (const geo of [slotGeoH, slotGeoV]) {
            const slot = new THREE.Mesh(geo, matSlot);
            slot.position.z = height / 2 + 0.003;
            nut.add(slot);
        }
        return nut;
    }

    const screws = new THREE.Group();
    const nutPositions: [number, number][] = [
        [-0.36, 0.50], [0, 0.50], [0.36, 0.50],
        [-0.50, 0.15], [-0.50, -0.30],
        [0.50, 0.15], [0.50, -0.30],
        [-0.36, -0.58],
    ];
    for (const [x, y] of nutPositions) {
        const nut = makeNut();
        nut.position.set(x, bodyCenterY + y, 0.432);
        screws.add(nut);
    }

    // 右下角松动带锈螺丝（每 4.5s 咔哒晃动）
    const looseNut = makeNut(0.055, 0.030, matNutRust);
    looseNut.position.set(0.36, bodyCenterY - 0.58, 0.456);
    looseNut.rotation.z = 0.35;
    screws.add(looseNut);

    // 屏幕下方缺失螺孔 + 磨损环 + 两片海藻
    const hole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.045, 0.012, 12),
        createToonMaterial(0x1f2730),
    );
    hole.rotation.x = Math.PI / 2;
    hole.position.set(0, bodyCenterY - 0.20, 0.434);
    screws.add(hole);

    const wearRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.052, 0.008, 6, 16),
        createToonMaterial(0x5d6a78),
    );
    wearRing.position.set(0, bodyCenterY - 0.20, 0.441);
    screws.add(wearRing);

    const weedMat = createToonMaterial(0x42b883, {
        transparent: true,
        opacity: 0.94,
        side: THREE.DoubleSide,
    });
    for (const [sx, sy, rot] of [[-0.045, 0.01, 0.6], [0.04, -0.015, -0.5]] as const) {
        const weed = new THREE.Mesh(new THREE.PlaneGeometry(0.036, 0.058), weedMat);
        weed.position.set(sx, bodyCenterY - 0.20 + sy, 0.446);
        weed.rotation.z = rot;
        screws.add(weed);
    }
    swayGroup.add(screws);

    // ---------- 正面凸面观察窗 + 单眼（含眨眼动画） ----------
    const windowBump = new THREE.Mesh(
        new THREE.CylinderGeometry(0.34, 0.36, 0.06, 32),
        createToonMaterial(0x313e4b),
    );
    windowBump.rotation.x = Math.PI / 2;
    windowBump.position.set(0, bodyCenterY + 0.06, 0.426);
    addToonOutline(windowBump, 1.05);
    swayGroup.add(windowBump);

    const eyeRing = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 10, 32), matScreenRing);
    eyeRing.position.set(0, bodyCenterY + 0.06, 0.462);
    swayGroup.add(eyeRing);

    // 单眼外圈能量环：环绕凸面观察窗与单眼的 6 段环形电量指示灯（贴合嵌入，无 Bloom，无 Z-fighting）
    const ENERGY_SEGMENTS = 6;
    const ENERGY_TRACK_COLOR = new THREE.Color(0x1b232c);
    const ENERGY_OFF_COLOR = new THREE.Color(0x252f3a);
    const ENERGY_HIGH_COLOR = new THREE.Color(0x84d9a2); // > 50% 柔和浅薄荷绿
    const ENERGY_MID_COLOR = new THREE.Color(0xf2c166);  // 21% - 50% 柔和暖琥珀黄
    const ENERGY_LOW_COLOR = new THREE.Color(0xe57a70);  // ≤ 20% 柔和珊瑚红

    const energyRingGroup = new THREE.Group();
    energyRingGroup.position.set(0, bodyCenterY + 0.06, 0.4585);
    swayGroup.add(energyRingGroup);

    const energyTrack = new THREE.Mesh(
        new THREE.RingGeometry(0.200, 0.256, 48),
        new THREE.MeshBasicMaterial({ color: ENERGY_TRACK_COLOR }),
    );
    energyRingGroup.add(energyTrack);

    const energySegMats: THREE.MeshBasicMaterial[] = [];
    const segSpan = (Math.PI * 2) / ENERGY_SEGMENTS;
    const segGap = 0.095;
    const segArcLen = segSpan - segGap;
    for (let i = 0; i < ENERGY_SEGMENTS; i++) {
        // 从 12 点钟方向顺时针排布，留极细暗缝呈现复古铁皮仪表刻度感
        const thetaStart = Math.PI / 2 - (i + 1) * segSpan + segGap / 2;
        const segMat = new THREE.MeshBasicMaterial({ color: ENERGY_HIGH_COLOR.clone() });
        const segMesh = new THREE.Mesh(
            new THREE.RingGeometry(0.207, 0.249, 12, 1, thetaStart, segArcLen),
            segMat,
        );
        segMesh.position.z = 0.002;
        energyRingGroup.add(segMesh);
        energySegMats.push(segMat);
    }

    const eyePivot = new THREE.Group();
    eyePivot.position.set(0, bodyCenterY + 0.06, 0.472);
    swayGroup.add(eyePivot);

    const eyeMat = createToonMaterial(0xffca42, {
        emissive: 0xf5a623,
        emissiveIntensity: 0.68,
    });
    const eyeSphere = new THREE.Mesh(new THREE.SphereGeometry(0.185, 24, 24), eyeMat);
    eyePivot.add(eyeSphere);

    const eyeGlint = new THREE.Mesh(
        new THREE.SphereGeometry(0.042, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xfff9e6 }),
    );
    eyeGlint.position.set(-0.06, 0.04, 0.16);
    eyePivot.add(eyeGlint);

    const BASE_EYE_GLOW_SIZE = 1.42;
    const eyeGlow = createGlowSprite('#ffffff', BASE_EYE_GLOW_SIZE);
    const eyeGlowMat = eyeGlow.material as THREE.SpriteMaterial;
    eyeGlowMat.color.setHex(0xffca42);
    eyeGlow.position.set(0, 0, 0.09);
    eyePivot.add(eyeGlow);

    // ---------- 底部三盏灯：左绿(动力) / 中黄(通讯) / 右红(警告) ----------
    const lightPanel = new THREE.Mesh(new RoundedBoxGeometry(0.58, 0.17, 0.04, 2, 0.02), matPanel);
    lightPanel.position.set(0, bodyCenterY - 0.42, 0.44);
    addToonOutline(lightPanel, [1.04, 1.12, 1.15]);
    swayGroup.add(lightPanel);

    const lampGeo = new THREE.SphereGeometry(0.045, 12, 12);
    const lampPowerMat = createToonMaterial(0x4fd48c, { emissive: 0x2fb870, emissiveIntensity: 0.68 });
    const lampCommMat = createToonMaterial(0xd9c26a, { emissive: 0xb8962e, emissiveIntensity: 0.16 });
    const lampWarnMat = createToonMaterial(0xd97d6c, { emissive: 0xb04e3d, emissiveIntensity: 0.12 });

    const lampPower = new THREE.Mesh(lampGeo, lampPowerMat);
    lampPower.position.set(-0.17, bodyCenterY - 0.42, 0.466);
    const lampComm = new THREE.Mesh(lampGeo, lampCommMat);
    lampComm.position.set(0, bodyCenterY - 0.42, 0.466);
    const lampWarn = new THREE.Mesh(lampGeo, lampWarnMat);
    lampWarn.position.set(0.17, bodyCenterY - 0.42, 0.466);
    swayGroup.add(lampPower, lampComm, lampWarn);

    // ---------- 波纹软管双臂 + 末端软胶夹 ----------
    const arms: THREE.Group[] = [];
    const ringGeo = new THREE.TorusGeometry(0.038, 0.013, 8, 16);
    const clampBaseGeo = new THREE.BoxGeometry(0.08, 0.06, 0.08);
    const jawGeo = new THREE.BoxGeometry(0.05, 0.16, 0.03);
    const shoulderGeo = new THREE.SphereGeometry(0.09, 14, 14);

    function buildHoseArm(side: -1 | 1): THREE.Group {
        const arm = new THREE.Group();
        const shoulder = new THREE.Mesh(shoulderGeo, matArmJoint);
        shoulder.position.set(0, 0.03, 0);
        addToonOutline(shoulder, 1.14);
        arm.add(shoulder);

        const pts = [
            [0, 0.04, 0],
            [0.20, -0.05, 0.05],
            [0.35, -0.18, 0.12],
            [0.42, -0.30, 0.18],
        ].map(p => new THREE.Vector3(p[0] * side, p[1], p[2]));
        const curve = new THREE.CatmullRomCurve3(pts);

        const RINGS = 16;
        const tangent = new THREE.Vector3();
        const up = new THREE.Vector3(0, 0, 1);
        for (let i = 0; i < RINGS; i++) {
            const t = i / (RINGS - 1);
            const ring = new THREE.Mesh(ringGeo, matHose);
            ring.position.copy(curve.getPoint(t));
            curve.getTangent(t, tangent);
            ring.quaternion.setFromUnitVectors(up, tangent.clone().normalize());
            arm.add(ring);
        }

        const endP = curve.getPoint(1);
        curve.getTangent(1, tangent);
        const clamp = new THREE.Group();
        clamp.position.copy(endP).addScaledVector(tangent, -0.055);
        clamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent.clone().normalize());

        const clampBase = new THREE.Mesh(clampBaseGeo, matGripper);
        addToonOutline(clampBase, 1.14);
        clamp.add(clampBase);
        for (const sd of [-1, 1] as const) {
            const jaw = new THREE.Mesh(jawGeo, matGripper);
            jaw.position.set(0, 0.10, sd * 0.07);
            jaw.rotation.x = sd * 0.18;
            addToonOutline(jaw, [1.18, 1.08, 1.24]);
            clamp.add(jaw);
        }
        arm.add(clamp);
        arm.position.set(side * 0.60, bodyCenterY - halfH / 3, 0);
        return arm;
    }

    const armL = buildHoseArm(-1);
    const armR = buildHoseArm(1);
    arms.push(armL, armR);
    swayGroup.add(armL, armR);

    // ---------- 伸缩腿（水下收腿 / 陆地伸腿） ----------
    const outerLegGeo = new THREE.CylinderGeometry(0.06, 0.075, 0.34, 12);
    const innerLegGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.30, 12);
    const footGeo = new THREE.CylinderGeometry(0.095, 0.11, 0.03, 16);

    function buildLeg(side: -1 | 1): THREE.Group {
        const leg = new THREE.Group();
        const outer = new THREE.Mesh(outerLegGeo, matLegOuter);
        outer.position.y = -0.17;
        addToonOutline(outer, [1.14, 1.05, 1.14]);
        leg.add(outer);

        const inner = new THREE.Mesh(innerLegGeo, matLegInner);
        inner.position.y = -0.46;
        leg.add(inner);

        const foot = new THREE.Mesh(footGeo, matPanel);
        foot.position.y = -0.62;
        addToonOutline(foot, [1.1, 1.2, 1.1]);
        leg.add(foot);

        leg.position.set(side * 0.30, bodyCenterY - halfH, 0);
        leg.scale.y = 0.35; // 默认水下收腿
        return leg;
    }
    const legL = buildLeg(-1);
    const legR = buildLeg(1);
    swayGroup.add(legL, legR);

    // ---------- 背部空调外机式推进器 ----------
    const propGroup = new THREE.Group();
    propGroup.position.set(0, bodyCenterY + 0.10, -0.47);

    const coverBase = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.04, 24), matPanel);
    coverBase.rotation.x = Math.PI / 2;
    coverBase.position.z = -0.02;
    addToonOutline(coverBase, 1.05);
    propGroup.add(coverBase);

    const grillRing = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.022, 10, 36), matPanel);
    grillRing.position.z = -0.12;
    propGroup.add(grillRing);

    const barGeo = new THREE.BoxGeometry(0.006, 0.58, 0.014);
    for (let i = 0; i < 10; i++) {
        const bar = new THREE.Mesh(barGeo, matPanel);
        bar.rotation.z = (i / 10) * Math.PI * 2;
        bar.position.z = -0.125;
        propGroup.add(bar);
    }

    const grillMid = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.014, 8, 28), matPanel);
    grillMid.position.z = -0.125;
    propGroup.add(grillMid);

    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.07, 12), matPanel);
    axle.rotation.x = Math.PI / 2;
    axle.position.z = -0.045;
    propGroup.add(axle);

    const blades = new THREE.Group();
    const bladeGeo = new THREE.BoxGeometry(0.13, 0.50, 0.02);
    for (const ang of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
        const blade = new THREE.Mesh(bladeGeo, matBlade);
        blade.rotation.z = ang;
        blade.rotation.x = 0.28;
        blades.add(blade);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.06, 10), matArmJoint);
    hub.rotation.x = Math.PI / 2;
    blades.add(hub);
    blades.position.z = -0.07;
    propGroup.add(blades);
    swayGroup.add(propGroup);

    // 居中模型垂直锚点（使 root 原点在塔卡视觉中心附近，便于精准投影到 DOM 框中心）
    swayGroup.position.y = -0.82;
    // 默认正面微侧立体角（约 12°），防误触固定视角
    const BASE_YAW = 0.21;
    root.rotation.y = BASE_YAW;

    let mode: TakaToonMode = 'underwater';
    let targetLegScale = 0.35;
    let targetHover = 0.07;
    let targetPropSpin = 12;
    let isSpeaking = false;
    let isThinking = false;
    let isListening = false;
    let targetBattery = 100;
    let curBattery = 100;
    let batteryOff = false;
    const curEnergyColor = ENERGY_HIGH_COLOR.clone();
    const targetEnergyColor = ENERGY_HIGH_COLOR.clone();
    const workEnergyColor = new THREE.Color();
    let targetLookYaw = 0;
    let targetLookPitch = 0;
    let curLookYaw = 0;
    let curLookPitch = 0;
    let targetListenYaw = 0;
    let targetListenPitch = 0;
    let targetListenRoll = 0;
    let curListenYaw = 0;
    let curListenPitch = 0;
    let curListenRoll = 0;
    let tapLookYaw = 0;
    let tapLookPitch = 0;
    let curTapYaw = 0;
    let curTapPitch = 0;
    let tapHoldTimer = 0;
    let tapFlashTimer = -1;
    let actPrimitive: ToonActPrimitive | null = null;
    let actParam: string | null = null;
    let actTimer = 0;
    let actDur = 0.6;

    let activeMotionId: string | null = null;
    let activeMotionDur = 1.2;
    let activeTiltFallback: 'left' | 'right' | null = null;
    let motionClock = 0;
    let activeLampKey = '';
    let activeLampId: string | null = null;
    let activeLampDur = 1.1;
    let activeEyeColor: string | null = null;
    let lampClock = 0;
    let reactionReducedMotion = false;

    return {
        root,
        applyLook(look: TakaLook) {
            matBody.color.setHex(resolveTakaShellHex(look));
            paintTakaLookCanvas(paintCanvas, look);
            paintTexture.needsUpdate = true;
        },
        setMode(nextMode: TakaToonMode) {
            mode = nextMode;
            if (mode === 'underwater') {
                targetLegScale = 0.35;
                targetHover = 0.07;
                targetPropSpin = 12;
            } else {
                targetLegScale = 1.0;
                targetHover = 0.02;
                targetPropSpin = 0;
            }
        },
        setSpeaking(speaking: boolean) {
            isSpeaking = speaking;
        },
        setThinking(thinking: boolean) {
            isThinking = thinking;
        },
        setBattery(battery: number, off = false) {
            targetBattery = THREE.MathUtils.clamp(Number.isFinite(battery) ? battery : 100, 0, 100);
            batteryOff = off || targetBattery <= 0;
        },
        setReactionState(state: TakaReactionState | null) {
            reactionReducedMotion =
                state?.reducedMotion ??
                (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
            if (!state || (!state.motionId && !state.lampId && !state.eyeColor)) {
                activeMotionId = null;
                activeTiltFallback = null;
                activeLampKey = '';
                activeLampId = null;
                activeEyeColor = null;
                return;
            }
            if (state.motionId !== activeMotionId || state.tiltFallback !== activeTiltFallback) {
                activeMotionId = state.motionId;
                activeMotionDur = state.motionDurSec;
                activeTiltFallback = state.tiltFallback;
                motionClock = 0;
            }
            const nextLampKey = `${state.lampId ?? ''}|${state.eyeColor ?? ''}|${state.lampDurSec}`;
            if (nextLampKey !== activeLampKey) {
                activeLampKey = nextLampKey;
                activeLampId = state.lampId;
                activeLampDur = state.lampDurSec;
                activeEyeColor = state.eyeColor;
                lampClock = 0;
            }
        },
        setLookTarget(dx: number | null, dy = 0) {
            if (dx === null) {
                targetLookYaw = 0;
                targetLookPitch = 0;
                return;
            }
            targetLookYaw = THREE.MathUtils.clamp(dx * 0.22, -0.52, 0.52);
            targetLookPitch = THREE.MathUtils.clamp(-dy * 0.14, -0.26, 0.22);
        },
        setListeningPose(active: boolean, dx = 0, dy = -1) {
            isListening = active;
            if (!active) {
                targetListenYaw = 0;
                targetListenPitch = 0;
                targetListenRoll = 0;
                return;
            }
            // 向话筒方向俯身低头（+X 旋转前倾）+ 横屏右下角时轻微向右偏转 + 好奇歪头约 0.1 rad
            targetListenPitch = THREE.MathUtils.clamp(0.20 + Math.max(0, -dy) * 0.04, 0.18, 0.30);
            targetListenYaw = THREE.MathUtils.clamp(dx * 0.14, -0.22, 0.30);
            targetListenRoll = 0.1;
        },
        triggerTapResponse(dx: number, dy: number) {
            // 轻微偏转约 8°~12°（0.14~0.21 rad），停留 0.8s 后柔和回正
            const rawYaw = THREE.MathUtils.clamp(dx * 0.14, -0.21, 0.21);
            tapLookYaw = Math.abs(rawYaw) < 0.08 ? (dx >= 0 ? 0.14 : -0.14) : rawYaw;
            tapLookPitch = THREE.MathUtils.clamp(-dy * 0.08, -0.14, 0.14);
            tapHoldTimer = 0.8;
            tapFlashTimer = 0;
        },
        playAct(primitive: ToonActPrimitive, param: string | null = null, durMs = 600) {
            actPrimitive = primitive;
            actParam = param;
            actTimer = 0;
            actDur = Math.max(0.32, durMs / 1000);
        },
        update(dt: number, elapsed: number) {
            // 统一 DSL 演出进度（0..1..0 平滑正弦包络）
            let actEnv = 0;
            if (actPrimitive) {
                actTimer += dt;
                if (actTimer >= actDur) {
                    actPrimitive = null;
                    actParam = null;
                } else {
                    actEnv = Math.sin((actTimer / actDur) * Math.PI);
                }
            }

            // 轻点空白处回应计时器更新
            if (tapHoldTimer > 0) {
                tapHoldTimer = Math.max(0, tapHoldTimer - dt);
            }
            if (tapFlashTimer >= 0) {
                tapFlashTimer += dt;
                if (tapFlashTimer > 0.56) tapFlashTimer = -1;
            }

            // 平滑插值转头、轻点回应与倾听姿态
            const lookLerp = Math.min(dt * 8, 1);
            curLookYaw += (targetLookYaw - curLookYaw) * lookLerp;
            curLookPitch += (targetLookPitch - curLookPitch) * lookLerp;
            const listenLerp = Math.min(dt * 7, 1);
            curListenYaw += (targetListenYaw - curListenYaw) * listenLerp;
            curListenPitch += (targetListenPitch - curListenPitch) * listenLerp;
            curListenRoll += (targetListenRoll - curListenRoll) * listenLerp;
            const tapLerp = Math.min(dt * (tapHoldTimer > 0 ? 9 : 4.5), 1);
            curTapYaw += ((tapHoldTimer > 0 ? tapLookYaw : 0) - curTapYaw) * tapLerp;
            curTapPitch += ((tapHoldTimer > 0 ? tapLookPitch : 0) - curTapPitch) * tapLerp;

            motionClock += dt;
            lampClock += dt;
            const pose = evaluateTakaReactionPose(
                activeMotionId,
                motionClock,
                activeMotionDur,
                mode,
                reactionReducedMotion,
            );
            const tiltOffset =
                activeTiltFallback && !reactionReducedMotion && activeMotionId && motionClock < activeMotionDur
                    ? (activeTiltFallback === 'left' ? 0.06 : -0.06) *
                      Math.sin(Math.min(1, motionClock / activeMotionDur) * Math.PI)
                    : 0;

            // 随水流轻缓浮动 + 微侧摇曳 + 话筒倾听 + 轻点目光追随 + DSL 原语 + reaction/story-act 动作融合
            const motionGain = reactionReducedMotion ? 0 : 1;
            const actFloat = actPrimitive === 'move_float' ? actEnv * 0.16 * motionGain : 0;
            const actTilt = actPrimitive === 'head_tilt' ? actEnv * 0.21 * motionGain : 0;
            const actNod = actPrimitive === 'nod_gentle' ? Math.sin(actTimer * 14) * 0.14 * actEnv * motionGain : 0;
            const actScale = actPrimitive === 'body_tense' ? 1 - actEnv * 0.05 * motionGain : 1;

            const hoverOffset = targetHover * Math.sin(elapsed * 1.65) * motionGain + actFloat;
            swayGroup.position.set(pose.dx, -0.82 + hoverOffset + pose.dy, pose.dz);
            swayGroup.scale.set(pose.scaleX * actScale, pose.scaleY * actScale, pose.scaleZ * actScale);
            swayGroup.rotation.z = Math.sin(elapsed * 1.1) * 0.03 * motionGain + curListenRoll * motionGain + actTilt + pose.rotZ + tiltOffset;
            const speakNod = isSpeaking ? Math.sin(elapsed * 7.5) * 0.035 * motionGain : 0;
            swayGroup.rotation.x = speakNod + curLookPitch + curListenPitch * motionGain + curTapPitch + actNod + pose.rotX;
            root.rotation.y = BASE_YAW + Math.sin(elapsed * 0.75) * 0.045 * motionGain + curLookYaw + curListenYaw + curTapYaw + pose.rotY;

            // 软管双臂轻微漂浮摆动 + DSL hand_wave + 演出举臂
            armL.rotation.z = Math.sin(elapsed * 1.4) * 0.05 * motionGain + pose.armLRotZ;
            armR.rotation.z =
                -Math.sin(elapsed * 1.4 + 0.6) * 0.05 * motionGain +
                (actPrimitive === 'hand_wave' ? (0.35 * actEnv + Math.sin(elapsed * 16) * 0.22 * actEnv) * motionGain : 0) +
                pose.armRRotZ;

            // 眼睛眨眼（每 4.8s 眨一次）+ 说话时暖光呼吸增强 + reaction/story-act 眼灯
            const lampPose = evaluateTakaLampPose(
                activeLampId,
                activeEyeColor,
                lampClock,
                activeLampDur,
                reactionReducedMotion,
            );
            const blinkCycle = elapsed % 4.8;
            let blinkScale = 1;
            if (!isThinking && blinkCycle > 4.52 && blinkCycle < 4.76) {
                const p = (blinkCycle - 4.52) / 0.24;
                blinkScale = 1 - Math.sin(p * Math.PI) * 0.88;
            }
            eyePivot.scale.y = blinkScale * lampPose.eyeScaleY;

            // 主眼灯温暖“双闪”脉冲（0..0.16s 第一闪，0.22..0.38s 第二闪）
            let eyeDoubleFlash = 0;
            if (tapFlashTimer >= 0) {
                if (tapFlashTimer < 0.16) {
                    eyeDoubleFlash = Math.sin((tapFlashTimer / 0.16) * Math.PI);
                } else if (tapFlashTimer >= 0.22 && tapFlashTimer < 0.38) {
                    eyeDoubleFlash = Math.sin(((tapFlashTimer - 0.22) / 0.16) * Math.PI);
                }
            }
            const actLampBoost = actPrimitive === 'lamp_glow' ? actEnv * 0.75 : 0;

            if (lampPose.active) {
                const targetColor = lampPose.eyeColor ?? '#ffca42';
                eyeMat.color.set(targetColor);
                eyeMat.emissive.set(lampPose.eyeColor ?? '#f5a623');
                eyeGlowMat.color.set(targetColor);
                eyeMat.emissiveIntensity = lampPose.emissiveIntensity + eyeDoubleFlash * 0.65;
                eyeGlowMat.opacity = Math.min(1, lampPose.glowOpacity + eyeDoubleFlash * 0.25);
                eyeGlow.scale.setScalar(BASE_EYE_GLOW_SIZE * lampPose.glowScale);
            } else {
                const pulseFreq = isSpeaking ? 6.5 : isThinking ? 3.8 : 1.7;
                const pulseAmp = isSpeaking ? 0.35 : 0.22;
                if (actPrimitive === 'lamp_glow' && actParam === 'cool') {
                    eyeMat.color.setHex(0xa8e6ff);
                    eyeMat.emissive.setHex(0x64b8e6);
                    eyeGlowMat.color.setHex(0xa8e6ff);
                } else {
                    eyeMat.color.setHex(0xffca42);
                    eyeMat.emissive.setHex(0xf5a623);
                    eyeGlowMat.color.setHex(0xffca42);
                }
                eyeMat.emissiveIntensity =
                    (isSpeaking ? 1.15 : 0.88) + Math.sin(elapsed * pulseFreq) * pulseAmp + eyeDoubleFlash * 0.95 + actLampBoost;
                eyeGlowMat.opacity = Math.min(
                    1,
                    (isSpeaking ? 0.52 : 0.38) + Math.sin(elapsed * pulseFreq) * 0.14 + eyeDoubleFlash * 0.38 + actLampBoost * 0.4,
                );
                eyeGlow.scale.setScalar(BASE_EYE_GLOW_SIZE);
            }

            // 单眼外圈能量环 6 段：平滑过渡弧段与低饱和配色，≤20% 极轻慢速呼吸
            const desiredBattery = batteryOff ? 0 : targetBattery;
            const batteryLerp = Math.min(dt * 6, 1);
            curBattery += (desiredBattery - curBattery) * batteryLerp;
            if (Math.abs(desiredBattery - curBattery) < 0.05) curBattery = desiredBattery;

            if (curBattery <= 0.1 || batteryOff) {
                targetEnergyColor.copy(ENERGY_OFF_COLOR);
            } else if (curBattery > 50) {
                targetEnergyColor.copy(ENERGY_HIGH_COLOR);
            } else if (curBattery > 20) {
                targetEnergyColor.copy(ENERGY_MID_COLOR);
            } else {
                targetEnergyColor.copy(ENERGY_LOW_COLOR);
            }
            curEnergyColor.lerp(targetEnergyColor, Math.min(dt * 7, 1));

            const isLowBreath = !batteryOff && curBattery > 0.1 && curBattery <= 20;
            const breathGain = isLowBreath && !reactionReducedMotion
                ? 0.56 + 0.44 * (0.5 + 0.5 * Math.sin(elapsed * 2.5))
                : 1;
            const activeSegs = (curBattery / 100) * ENERGY_SEGMENTS;
            for (let i = 0; i < ENERGY_SEGMENTS; i++) {
                const segFill = THREE.MathUtils.clamp(activeSegs - i, 0, 1);
                workEnergyColor.copy(ENERGY_OFF_COLOR).lerp(curEnergyColor, segFill * breathGain);
                energySegMats[i].color.copy(workEnergyColor);
            }

            // 底部三盏灯：绿(动力) / 黄(通讯) / 红(警告)
            // 轻点回应时顺次扫亮（绿 0..0.18s → 黄 0.14..0.34s → 红 0.28..0.48s）
            const sweepPulse = (start: number, dur: number): number => {
                if (tapFlashTimer < start || tapFlashTimer > start + dur) return 0;
                return Math.sin(((tapFlashTimer - start) / dur) * Math.PI);
            };
            const sweepGreen = sweepPulse(0.0, 0.18);
            const sweepYellow = sweepPulse(0.14, 0.20);
            const sweepRed = sweepPulse(0.28, 0.20);

            lampPowerMat.emissiveIntensity = 0.85 + Math.sin(elapsed * 2.2) * 0.25 + sweepGreen * 0.95;
            if (sweepYellow > 0.01) {
                lampCommMat.color.setHex(0xffd24c);
                lampCommMat.emissiveIntensity = 0.45 + sweepYellow * 1.15;
            } else if (isListening) {
                lampCommMat.color.setHex(0xffd24c);
                lampCommMat.emissiveIntensity = 1.05 + Math.sin(elapsed * 5.6) * 0.38;
            } else if (isThinking) {
                lampCommMat.color.setHex(0xd9c26a);
                lampCommMat.emissiveIntensity = 0.95 + Math.sin(elapsed * 5.2) * 0.35;
            } else {
                lampCommMat.color.setHex(0xd9c26a);
                lampCommMat.emissiveIntensity = 0.16;
            }

            if (sweepRed > 0.01) {
                lampWarnMat.color.setHex(0xff7a66);
                lampWarnMat.emissiveIntensity = 0.35 + sweepRed * 1.15;
            } else {
                lampWarnMat.color.setHex(0xd97d6c);
                lampWarnMat.emissiveIntensity = 0.12;
            }

            // 右下角松动带锈螺丝每 4.5 秒“咔哒”晃一下
            const wob = elapsed % 4.5;
            if (wob > 3.7 && wob < 4.0) {
                const k = Math.sin(((wob - 3.7) / 0.3) * Math.PI);
                looseNut.rotation.z = 0.35 + k * 0.14;
                looseNut.position.z = 0.456 + k * 0.012;
            } else {
                looseNut.rotation.z = 0.35;
                looseNut.position.z = 0.456;
            }

            // 腿部平滑伸缩
            const curLeg = legL.scale.y;
            const nextLeg = curLeg + (targetLegScale - curLeg) * Math.min(dt * 4, 1);
            legL.scale.y = legR.scale.y = nextLeg;

            // 背部风扇旋转
            blades.rotation.z += dt * targetPropSpin;
        },
        dispose() {
            paintTexture.dispose();
            (eyeGlow.material as THREE.SpriteMaterial).map?.dispose();
            root.traverse(obj => {
                if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
                    obj.geometry.dispose();
                    if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
                    else obj.material.dispose();
                }
            });
        },
    };
}
