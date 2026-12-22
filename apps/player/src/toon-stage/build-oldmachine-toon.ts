// 老机器（OldMachine · ch01）三渲二（Toon Shading）实时 3D 角色模型
// 参照 oldmachine.svg 造型：方正铁皮机身、高位双圆暖黄眼灯、正面三角形格栅喇叭、
// 头顶天线与弯管插头、左右共四条细波纹机械臂、底部两只三趾机械爪。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
    addToonOutline,
    createGlowSprite,
    createToonMaterial,
    TOON_INK_COLOR,
} from './toon-materials';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface OldMachineToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

export function buildOldMachineToonActor(): OldMachineToonActor {
    const root = new THREE.Group();
    const swayGroup = new THREE.Group();
    root.add(swayGroup);

    // 与塔卡统一的明快干净油画棒旧金属色板 + #283340 炭灰描边
    const matBody = createToonMaterial(0x8ba9b8);      // 哑光旧蓝灰机身（比塔卡略沉稳）
    const matPanel = createToonMaterial(0x587485);     // 深蓝灰面板/环座
    const matCollar = createToonMaterial(0xa7bcc6);    // 亮金属环箍
    const matHose = createToonMaterial(0xb4c8d2);      // 四条细波纹管
    const matClaw = createToonMaterial(0x4b6373);      // 机械夹与三趾爪
    const matDark = createToonMaterial(0x2d4150);      // 透镜底/格栅底
    const matPin = createToonMaterial(0xd0dce2);       // 弯管插头金属针

    const bodyCenterY = 1.05;
    const BODY_W = 1.24;
    const BODY_H = 1.28;
    const BODY_D = 0.78;
    const frontZ = BODY_D / 2;

    // --- 1. 方正铁皮机身 ---
    const body = new THREE.Mesh(new RoundedBoxGeometry(BODY_W, BODY_H, BODY_D, 4, 0.08), matBody);
    body.position.y = bodyCenterY;
    addToonOutline(body, [1.045, 1.045, 1.058]);
    swayGroup.add(body);

    const bodyEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(body.geometry, 22),
        new THREE.LineBasicMaterial({ color: TOON_INK_COLOR, transparent: true, opacity: 0.28 }),
    );
    bodyEdges.position.copy(body.position);
    swayGroup.add(bodyEdges);

    // 四角小铆钉
    const rivetGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.016, 10);
    for (const [rx, ry] of [[-0.48, 0.48], [0.48, 0.48], [-0.48, -0.48], [0.48, -0.48]] as const) {
        const rv = new THREE.Mesh(rivetGeo, matCollar);
        rv.rotation.x = Math.PI / 2;
        rv.position.set(rx, bodyCenterY + ry, frontZ + 0.008);
        swayGroup.add(rv);
    }

    // --- 2. 高位双圆暖黄眼灯 ---
    const EYE_Y = bodyCenterY + 0.24;
    const eyeMats: THREE.MeshToonMaterial[] = [];
    const eyeGlows: THREE.Sprite[] = [];
    const socketGeo = new THREE.CylinderGeometry(0.185, 0.20, 0.06, 24);
    const bezelGeo = new THREE.TorusGeometry(0.17, 0.024, 10, 24);
    const bulbGeo = new THREE.SphereGeometry(0.125, 20, 20);
    const glintGeo = new THREE.SphereGeometry(0.03, 10, 10);
    const glintMat = new THREE.MeshBasicMaterial({ color: 0xfff9e6 });

    for (const sx of [-0.27, 0.27] as const) {
        const socket = new THREE.Mesh(socketGeo, matDark);
        socket.rotation.x = Math.PI / 2;
        socket.position.set(sx, EYE_Y, frontZ + 0.01);
        addToonOutline(socket, 1.07);
        swayGroup.add(socket);

        const bezel = new THREE.Mesh(bezelGeo, matCollar);
        bezel.position.set(sx, EYE_Y, frontZ + 0.042);
        swayGroup.add(bezel);

        const eMat = createToonMaterial(0xffca48, { emissive: 0xf0a024, emissiveIntensity: 0.6 });
        eyeMats.push(eMat);
        const bulb = new THREE.Mesh(bulbGeo, eMat);
        bulb.position.set(sx, EYE_Y, frontZ + 0.04);
        swayGroup.add(bulb);

        const glint = new THREE.Mesh(glintGeo, glintMat);
        glint.position.set(sx - 0.04, EYE_Y + 0.035, frontZ + 0.145);
        swayGroup.add(glint);

        const glow = createGlowSprite('#ffca48', 0.95);
        glow.position.set(sx, EYE_Y, frontZ + 0.16);
        eyeGlows.push(glow);
        swayGroup.add(glow);
    }

    // --- 3. 正面三角形格栅喇叭 ---
    const speakerGroup = new THREE.Group();
    speakerGroup.position.set(0, bodyCenterY - 0.26, frontZ + 0.02);
    swayGroup.add(speakerGroup);

    // 倒三角外框（3 边圆柱构成圆润三角，内嵌微光格栅板）
    const triOuter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.28, 0.045, 3),
        matPanel,
    );
    triOuter.rotation.x = Math.PI / 2;
    triOuter.rotation.y = Math.PI; // 尖朝下
    addToonOutline(triOuter, [1.08, 1.15, 1.08]);
    speakerGroup.add(triOuter);

    const speakerGlowMat = createToonMaterial(0x3a5263, {
        emissive: 0xf5b841,
        emissiveIntensity: 0.1,
    });
    const triInner = new THREE.Mesh(
        new THREE.CylinderGeometry(0.21, 0.21, 0.048, 3),
        speakerGlowMat,
    );
    triInner.rotation.x = Math.PI / 2;
    triInner.rotation.y = Math.PI;
    triInner.position.z = 0.004;
    speakerGroup.add(triInner);

    // 4 条横向格栅细条
    for (const [gy, gw] of [[0.08, 0.30], [0.02, 0.24], [-0.04, 0.18], [-0.10, 0.11]] as const) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(gw, 0.018, 0.014), matCollar);
        slat.position.set(0, gy, 0.032);
        speakerGroup.add(slat);
    }

    // --- 4. 头顶天线（左）与弯管插头（右） ---
    const topY = bodyCenterY + BODY_H / 2;

    // 左侧短信标天线（独立 pivot 以便水下微晃）
    const antennaPivot = new THREE.Group();
    antennaPivot.position.set(-0.24, topY, 0);
    swayGroup.add(antennaPivot);

    const antCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.08, 12), matCollar);
    antCollar.position.y = 0.04;
    addToonOutline(antCollar, 1.12);
    antennaPivot.add(antCollar);

    const antRod = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.34, 10), matPanel);
    antRod.position.y = 0.24;
    addToonOutline(antRod, [1.22, 1.04, 1.22]);
    antennaPivot.add(antRod);

    const beaconMat = createToonMaterial(0xf5d68a, { emissive: 0xe6b64c, emissiveIntensity: 0.55 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 14), beaconMat);
    beacon.position.y = 0.44;
    addToonOutline(beacon, 1.14);
    antennaPivot.add(beacon);

    // 右侧弯管插头
    const plugGroup = new THREE.Group();
    plugGroup.position.set(0.24, topY, 0);
    swayGroup.add(plugGroup);

    const plugCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.08, 12), matCollar);
    plugCollar.position.y = 0.04;
    addToonOutline(plugCollar, 1.12);
    plugGroup.add(plugCollar);

    const pipeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.06, 0),
        new THREE.Vector3(0.01, 0.26, 0),
        new THREE.Vector3(0.14, 0.36, 0),
        new THREE.Vector3(0.36, 0.36, 0),
    ]);
    const pipeMesh = new THREE.Mesh(new THREE.TubeGeometry(pipeCurve, 16, 0.036, 10, false), matBody);
    addToonOutline(pipeMesh, 1.12);
    plugGroup.add(pipeMesh);

    const plugHead = new THREE.Mesh(new RoundedBoxGeometry(0.16, 0.16, 0.12, 2, 0.03), matPanel);
    plugHead.position.set(0.44, 0.36, 0);
    addToonOutline(plugHead, 1.1);
    plugGroup.add(plugHead);

    const pinGeo = new THREE.BoxGeometry(0.11, 0.032, 0.032);
    for (const py of [0.395, 0.325] as const) {
        const pin = new THREE.Mesh(pinGeo, matPin);
        pin.position.set(0.56, py, 0);
        addToonOutline(pin, [1.1, 1.25, 1.25]);
        plugGroup.add(pin);
    }

    // --- 5. 左右共四条细波纹机械臂 ---
    const armGroups: { group: THREE.Group; phase: number; side: number }[] = [];
    const hoseRingGeo = new THREE.TorusGeometry(0.032, 0.011, 8, 14);
    const mountGeo = new THREE.CylinderGeometry(0.06, 0.065, 0.06, 12);
    const jawGeo = new THREE.BoxGeometry(0.12, 0.032, 0.032);

    function buildFineArm(side: -1 | 1, yOffset: number, lower: boolean, phase: number): THREE.Group {
        const arm = new THREE.Group();
        arm.position.set(side * (BODY_W / 2), bodyCenterY + yOffset, 0);

        const mount = new THREE.Mesh(mountGeo, matCollar);
        mount.rotation.z = Math.PI / 2;
        addToonOutline(mount, 1.14);
        arm.add(mount);

        const pts = lower
            ? [
                new THREE.Vector3(0, 0, 0),
                new THREE.Vector3(side * 0.18, -0.06, 0.04),
                new THREE.Vector3(side * 0.32, -0.22, 0.09),
                new THREE.Vector3(side * 0.44, -0.32, 0.14),
            ]
            : [
                new THREE.Vector3(0, 0, 0),
                new THREE.Vector3(side * 0.18, -0.02, 0.04),
                new THREE.Vector3(side * 0.34, -0.10, 0.08),
                new THREE.Vector3(side * 0.46, -0.14, 0.12),
            ];
        const curve = new THREE.CatmullRomCurve3(pts);
        const tangent = new THREE.Vector3();
        const up = new THREE.Vector3(0, 0, 1);

        const RINGS = 11;
        for (let i = 0; i < RINGS; i++) {
            const t = i / (RINGS - 1);
            const ring = new THREE.Mesh(hoseRingGeo, matHose);
            ring.position.copy(curve.getPoint(t));
            curve.getTangent(t, tangent);
            ring.quaternion.setFromUnitVectors(up, tangent.clone().normalize());
            arm.add(ring);
        }

        // 末端双瓣功能夹
        const endP = curve.getPoint(1);
        const claw = new THREE.Group();
        claw.position.copy(endP);
        const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.05, 10), matCollar);
        cuff.rotation.z = Math.PI / 2;
        claw.add(cuff);
        for (const dy of [-1, 1] as const) {
            const jaw = new THREE.Mesh(jawGeo, matClaw);
            jaw.position.set(side * 0.075, dy * 0.032, 0);
            jaw.rotation.z = side * dy * 0.25;
            addToonOutline(jaw, [1.12, 1.24, 1.24]);
            claw.add(jaw);
        }
        arm.add(claw);
        armGroups.push({ group: arm, phase, side });
        return arm;
    }

    swayGroup.add(
        buildFineArm(-1, 0.08, false, 0),
        buildFineArm(-1, -0.26, true, 1.2),
        buildFineArm(1, 0.08, false, 0.7),
        buildFineArm(1, -0.26, true, 2.0),
    );

    // --- 6. 底部两只三趾机械爪支撑腿 ---
    const legGeo = new THREE.CylinderGeometry(0.058, 0.07, 0.34, 12);
    const ankleGeo = new THREE.SphereGeometry(0.075, 12, 12);
    const toeGeo = new THREE.CapsuleGeometry(0.032, 0.14, 6, 10);
    const botY = bodyCenterY - BODY_H / 2;

    for (const sx of [-0.30, 0.30] as const) {
        const legGroup = new THREE.Group();
        legGroup.position.set(sx, botY, 0);

        const stalk = new THREE.Mesh(legGeo, matPanel);
        stalk.position.y = -0.17;
        addToonOutline(stalk, [1.14, 1.05, 1.14]);
        legGroup.add(stalk);

        const ankle = new THREE.Mesh(ankleGeo, matCollar);
        ankle.position.y = -0.35;
        addToonOutline(ankle, 1.14);
        legGroup.add(ankle);

        // 三趾向外张开（前左、前右、后中）
        const toeAngles = [-0.65, 0.65, Math.PI];
        for (const ang of toeAngles) {
            const toe = new THREE.Mesh(toeGeo, matClaw);
            toe.position.set(Math.sin(ang) * 0.10, -0.40, Math.cos(ang) * 0.10);
            toe.rotation.x = Math.PI / 2 - 0.22;
            toe.rotation.z = -ang;
            addToonOutline(toe, [1.18, 1.1, 1.18]);
            legGroup.add(toe);
        }
        swayGroup.add(legGroup);
    }

    // 居中锚点 + 轻微面向左侧塔卡的立体角（约 -13°）
    swayGroup.position.y = -0.96;
    const BASE_YAW = -0.23;
    root.rotation.y = BASE_YAW;

    let isSpeaking = false;
    let actPrimitive: ToonActPrimitive | null = null;
    let actTimer = 0;
    let actDur = 0.55;

    return {
        root,
        setSpeaking(speaking: boolean) {
            isSpeaking = speaking;
        },
        playAct(primitive: ToonActPrimitive, durMs = 600) {
            actPrimitive = primitive;
            actTimer = 0;
            actDur = Math.max(0.3, durMs / 1000);
        },
        update(dt: number, elapsed: number) {
            let actEnv = 0;
            if (actPrimitive) {
                actTimer += dt;
                if (actTimer >= actDur) actPrimitive = null;
                else actEnv = Math.sin((actTimer / actDur) * Math.PI);
            }
            // 水下轻缓起伏 + 轻微呼吸摆动 + DSL 动作（遵守白名单：仅 lamp_glow / nod_gentle）
            const nodAdd = actPrimitive === 'nod_gentle' ? actEnv * 0.14 : 0;
            swayGroup.position.y = -0.96 + Math.sin(elapsed * 1.35 + 0.9) * 0.055;
            swayGroup.rotation.z = Math.sin(elapsed * 0.95 + 0.5) * 0.025;
            swayGroup.rotation.x = (isSpeaking ? Math.sin(elapsed * 6.8) * 0.028 : 0) + nodAdd;
            root.rotation.y = BASE_YAW + Math.sin(elapsed * 0.65) * 0.04;

            // 头顶天线微晃 + 呼吸信标
            antennaPivot.rotation.z = Math.sin(elapsed * 2.1) * 0.09;
            beaconMat.emissiveIntensity = 0.45 + Math.sin(elapsed * 2.4) * 0.3;

            // 四条细机械臂轻微漂浮摆动
            for (const a of armGroups) {
                a.group.rotation.z = a.side * Math.sin(elapsed * 1.3 + a.phase) * 0.055;
            }

            // 说话态 / DSL lamp_glow：双眼暖光与三角形格栅喇叭同步呼吸微闪
            const pulse = isSpeaking
                ? 0.5 + 0.5 * Math.sin(elapsed * 7.8)
                : 0.5 + 0.5 * Math.sin(elapsed * 1.5);
            const lampBoost = actPrimitive === 'lamp_glow' ? actEnv * 0.65 : 0;
            const eyeEmissive = (isSpeaking ? 0.65 + pulse * 0.55 : 0.48 + pulse * 0.22) + lampBoost;
            const glowOp = Math.min(1, (isSpeaking ? 0.34 + pulse * 0.30 : 0.24 + pulse * 0.12) + lampBoost * 0.35);
            for (const m of eyeMats) m.emissiveIntensity = eyeEmissive;
            for (const g of eyeGlows) (g.material as THREE.SpriteMaterial).opacity = glowOp;

            speakerGlowMat.emissiveIntensity = isSpeaking ? 0.28 + pulse * 0.62 : 0.06;
        },
        dispose() {
            for (const g of eyeGlows) (g.material as THREE.SpriteMaterial).map?.dispose();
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
