// 小钉（RIVET · ch03）三渲二（Toon Shading）实时 3D 角色模型
// 完整保留 experiments/3d/rivet_3d.html 的全部程序化几何体与叙事细节：
// 高瘦箱体、高位小圆眼+呼吸灯效、胸口六位七段数码管跳动计数屏、铆钉装饰与空铆钉孔、
// 链条双臂+三瓣爪、行李箱四轮+十字辐条、背部喷气口+三束火焰。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
    addToonOutline,
    createGlowSprite,
    createToonMaterial,
    TOON_INK_COLOR,
} from './toon-materials';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export type RivetToonMode = 'standby' | 'frenzy' | 'calm';

export interface RivetToonActor {
    root: THREE.Group;
    setMode(mode: RivetToonMode): void;
    /** Ch03 rivetPhoto 情感高潮态：胸口贴上 3D 立体暖纸拍立得旧照片 */
    setHoldingPhoto(holding: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

const SEGMAP: Record<number, string> = {
    0: 'abcdef',
    1: 'bc',
    2: 'abdeg',
    3: 'abcdg',
    4: 'bcfg',
    5: 'acdfg',
    6: 'acdefg',
    7: 'abc',
    8: 'abcdefg',
    9: 'abcdfg',
};

interface DigitRig {
    group: THREE.Group;
    segs: Record<string, THREE.MeshToonMaterial>;
}

export function buildRivetToonActor(): RivetToonActor {
    const root = new THREE.Group();
    const shakeGroup = new THREE.Group();
    root.add(shakeGroup);

    // 明快干净海蓝灰油画棒色板（小钉：比塔卡更新亮）
    const matBody = createToonMaterial(0xb5cde0);
    const matPanel = createToonMaterial(0x617d96);
    const matDark = createToonMaterial(0x2f4356);
    const matChain = createToonMaterial(0x98b3c9);
    const matClaw = createToonMaterial(0x7c98b0);
    const matWheelF = createToonMaterial(0x4c6275);
    const matWheelR = createToonMaterial(0x3c5061);
    const matSpoke = createToonMaterial(0x8ea8bf);

    // --- 身体：高瘦箱体 + BackSide 手绘描边 ---
    const BODY_W = 0.95;
    const BODY_H = 1.5;
    const BODY_D = 0.68;
    const bodyCenterY = 1.15;
    const halfH = BODY_H / 2;
    const frontZ = BODY_D / 2;

    const body = new THREE.Mesh(new RoundedBoxGeometry(BODY_W, BODY_H, BODY_D, 4, 0.07), matBody);
    body.position.y = bodyCenterY;
    addToonOutline(body, [1.05, 1.036, 1.06]);
    shakeGroup.add(body);

    const bodyEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(body.geometry, 22),
        new THREE.LineBasicMaterial({ color: TOON_INK_COLOR, transparent: true, opacity: 0.32 }),
    );
    bodyEdges.position.copy(body.position);
    shakeGroup.add(bodyEdges);

    // ---------- 高位小圆眼 + 呼吸灯效 ----------
    const EYE_Y = bodyCenterY + 0.41;
    const eyeSocket = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.155, 0.05, 28), matDark);
    eyeSocket.rotation.x = Math.PI / 2;
    eyeSocket.position.set(0, EYE_Y, frontZ - 0.005);
    addToonOutline(eyeSocket, 1.08);
    shakeGroup.add(eyeSocket);

    const eyeRing = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.012, 8, 28), matPanel);
    eyeRing.position.set(0, EYE_Y, frontZ + 0.022);
    shakeGroup.add(eyeRing);

    const eyePivot = new THREE.Group();
    eyePivot.position.set(0, EYE_Y, frontZ + 0.03);
    shakeGroup.add(eyePivot);

    const eyeMat = createToonMaterial(0xffcb45, { emissive: 0xf5a623, emissiveIntensity: 0.7 });
    const eyeSphere = new THREE.Mesh(new THREE.SphereGeometry(0.092, 22, 22), eyeMat);
    eyePivot.add(eyeSphere);

    const eyeGlint = new THREE.Mesh(
        new THREE.SphereGeometry(0.025, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xfff9e6 }),
    );
    eyeGlint.position.set(-0.032, 0.028, 0.08);
    eyePivot.add(eyeGlint);

    const eyeGlow = createGlowSprite('#ffcb45', 0.9);
    eyeGlow.position.set(0, 0, 0.05);
    eyePivot.add(eyeGlow);

    // ---------- 胸口计数屏：六位七段荧光数码管 ----------
    const SCREEN_Y = bodyCenterY - 0.11;
    const screenBezel = new THREE.Mesh(new RoundedBoxGeometry(0.73, 0.44, 0.03, 2, 0.012), matPanel);
    screenBezel.position.set(0, SCREEN_Y, frontZ + 0.005);
    addToonOutline(screenBezel, [1.03, 1.05, 1.2]);
    shakeGroup.add(screenBezel);

    const screenMat = createToonMaterial(0x1b232d, { emissive: 0xff6a3d, emissiveIntensity: 0 });
    const screenPlate = new THREE.Mesh(new RoundedBoxGeometry(0.67, 0.39, 0.03, 2, 0.012), screenMat);
    screenPlate.position.set(0, SCREEN_Y, frontZ + 0.018);
    shakeGroup.add(screenPlate);

    const segGeoH = new THREE.BoxGeometry(0.075, 0.014, 0.005);
    const segGeoV = new THREE.BoxGeometry(0.014, 0.062, 0.005);

    function makeDigit(): DigitRig {
        const group = new THREE.Group();
        const segs: Record<string, THREE.MeshToonMaterial> = {};
        const mk = (name: string, geo: THREE.BoxGeometry, x: number, y: number) => {
            const mat = createToonMaterial(0x3a2e14, { emissive: 0xffc224, emissiveIntensity: 0.06 });
            const m = new THREE.Mesh(geo, mat);
            m.position.set(x, y, 0);
            segs[name] = mat;
            group.add(m);
        };
        mk('a', segGeoH, 0, 0.078);
        mk('g', segGeoH, 0, 0);
        mk('d', segGeoH, 0, -0.078);
        mk('f', segGeoV, -0.0395, 0.0395);
        mk('b', segGeoV, 0.0395, 0.0395);
        mk('e', segGeoV, -0.0395, -0.0395);
        mk('c', segGeoV, 0.0395, -0.0395);
        return { group, segs };
    }

    const DIGIT_PITCH = 0.102;
    const digits: DigitRig[] = [];
    for (let i = 0; i < 6; i++) {
        const d = makeDigit();
        d.group.position.set((i - 2.5) * DIGIT_PITCH, SCREEN_Y, frontZ + 0.036);
        d.group.scale.set(1.0, 1.25, 1);
        shakeGroup.add(d.group);
        digits.push(d);
    }

    let mode: RivetToonMode = 'standby';
    let rvN = 999847;
    let tickAccum = 0;

    function renderCount(): void {
        const frenzy = mode === 'frenzy';
        const s = String(rvN % 1000000).padStart(6, '0');
        const activeHex = frenzy ? 0xff6e4a : 0xffcb45;
        for (let i = 0; i < 6; i++) {
            const on = SEGMAP[Number(s[i])] ?? '';
            for (const k of 'abcdefg') {
                const mat = digits[i].segs[k];
                const lit = on.includes(k);
                mat.emissive.setHex(activeHex);
                mat.emissiveIntensity = lit ? (frenzy ? 1.15 : 0.88) : 0.04;
                mat.color.setHex(lit ? activeHex : 0x3b3528);
            }
        }
    }
    renderCount();

    // ---------- 铆钉装饰 & 2 个空铆钉孔 ----------
    const dotGeo = new THREE.CylinderGeometry(0.021, 0.021, 0.014, 14);
    const dotCenterGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.005, 10);
    function bodyDot(fx: number, fy: number): void {
        const grp = new THREE.Group();
        const dot = new THREE.Mesh(dotGeo, matClaw);
        dot.rotation.x = Math.PI / 2;
        const center = new THREE.Mesh(dotCenterGeo, matDark);
        center.rotation.x = Math.PI / 2;
        center.position.z = 0.006;
        grp.add(dot, center);
        grp.position.set((fx - 0.5) * BODY_W, bodyCenterY + halfH - fy * BODY_H, frontZ + 0.006);
        shakeGroup.add(grp);
    }
    bodyDot(0.10, 0.075); bodyDot(0.90, 0.075);
    bodyDot(0.10, 0.43);  bodyDot(0.90, 0.43);
    bodyDot(0.10, 0.93);  bodyDot(0.50, 0.955);

    const holeGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.012, 14);
    const holeRimGeo = new THREE.TorusGeometry(0.024, 0.004, 6, 14);
    function bodyHole(fx: number, fy: number): void {
        const grp = new THREE.Group();
        const hole = new THREE.Mesh(holeGeo, matDark);
        hole.rotation.x = Math.PI / 2;
        const rim = new THREE.Mesh(holeRimGeo, matPanel);
        rim.position.z = 0.004;
        grp.add(hole, rim);
        grp.position.set((fx - 0.5) * BODY_W, bodyCenterY + halfH - fy * BODY_H, frontZ + 0.004);
        shakeGroup.add(grp);
    }
    bodyHole(0.5, 0.793);
    bodyHole(0.9, 0.93);

    // ---------- 链条双臂 + 三瓣爪 ----------
    const prongGeo = new THREE.CylinderGeometry(0.011, 0.008, 0.13, 8);
    const linkGeo = new THREE.TorusGeometry(0.048, 0.014, 8, 16);
    const mountGeo = new THREE.BoxGeometry(0.09, 0.12, 0.1);
    const hubGeo = new THREE.SphereGeometry(0.032, 12, 12);

    function makeProng(dx: number, dy: number): THREE.Mesh {
        const len = 0.13;
        const p = new THREE.Mesh(prongGeo, matClaw);
        const n = new THREE.Vector3(dx, dy, 0.12).normalize();
        p.position.copy(n.clone().multiplyScalar(len / 2));
        p.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
        return p;
    }

    function buildArm(side: -1 | 1): { arm: THREE.Group; claw: THREE.Group } {
        const arm = new THREE.Group();
        const mount = new THREE.Mesh(mountGeo, matPanel);
        mount.position.set(side * 0.03, 0, 0);
        addToonOutline(mount, 1.12);
        arm.add(mount);

        const linkPos: [number, number, number][] = [
            [0.10, -0.02, 0],
            [0.175, -0.115, 0.006],
            [0.225, -0.215, 0.012],
        ];
        for (const [x, y, z] of linkPos) {
            const link = new THREE.Mesh(linkGeo, matChain);
            link.position.set(side * x, y, z);
            arm.add(link);
        }

        const claw = new THREE.Group();
        claw.position.set(side * 0.27, -0.265, 0.016);
        const hub = new THREE.Mesh(hubGeo, matClaw);
        addToonOutline(hub, 1.15);
        claw.add(hub);
        claw.add(makeProng(side * 0.72, -0.65));
        claw.add(makeProng(side * 0.99, -0.08));
        claw.add(makeProng(side * 0.75, 0.72));
        arm.add(claw);

        arm.position.set(side * BODY_W / 2, bodyCenterY - 0.13, 0);
        return { arm, claw };
    }

    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);
    shakeGroup.add(leftArm.arm, rightArm.arm);

    // ---------- 行李箱四轮 + 十字辐条 ----------
    const wheelGroups: THREE.Group[] = [];
    const tireGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.07, 18);
    const spokeGeo = new THREE.BoxGeometry(0.008, 0.2, 0.016);
    const forkGeo = new THREE.BoxGeometry(0.05, 0.28, 0.075);

    for (const x of [-0.34, 0.34]) {
        for (const z of [-0.26, 0.26]) {
            const fork = new THREE.Mesh(forkGeo, matPanel);
            fork.position.set(x, 0.26, z);
            shakeGroup.add(fork);

            const wg = new THREE.Group();
            const tire = new THREE.Mesh(tireGeo, z > 0 ? matWheelF : matWheelR);
            tire.rotation.z = Math.PI / 2;
            addToonOutline(tire, [1.1, 1.15, 1.1]);
            wg.add(tire);
            for (const ry of [0, Math.PI / 2]) {
                const spoke = new THREE.Mesh(spokeGeo, matSpoke);
                spoke.rotation.x = ry;
                spoke.position.x = x > 0 ? 0.038 : -0.038;
                wg.add(spoke);
            }
            wg.position.set(x, 0.16, z);
            shakeGroup.add(wg);
            wheelGroups.push(wg);
        }
    }

    // ---------- 背部喷气口 + 三束火焰 ----------
    const JET_Y = bodyCenterY + 0.05;
    const jetRing = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.125, 0.05, 22), matPanel);
    jetRing.rotation.x = Math.PI / 2;
    jetRing.position.set(0, JET_Y, -frontZ - 0.02);
    shakeGroup.add(jetRing);

    const jetHole = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.014, 22), matDark);
    jetHole.rotation.x = Math.PI / 2;
    jetHole.position.set(0, JET_Y, -frontZ - 0.048);
    shakeGroup.add(jetHole);

    const flameGroup = new THREE.Group();
    flameGroup.position.set(0, JET_Y, -frontZ - 0.055);
    shakeGroup.add(flameGroup);

    function makeFlame(len: number, r: number, opacity: number): THREE.Mesh {
        const geo = new THREE.ConeGeometry(r, len, 12);
        geo.translate(0, -len / 2, 0);
        const m = new THREE.Mesh(
            geo,
            new THREE.MeshBasicMaterial({
                color: 0xe8c27d,
                transparent: true,
                opacity: opacity * 0.78,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
            }),
        );
        m.rotation.x = Math.PI / 2;
        flameGroup.add(m);
        return m;
    }

    const flameMain = makeFlame(0.34, 0.06, 0.85);
    const flameSideL = makeFlame(0.18, 0.034, 0.6);
    const flameSideR = makeFlame(0.18, 0.034, 0.6);
    flameSideL.position.x = -0.1;
    flameSideR.position.x = 0.1;

    // ---------- 胸口下方立体旧照片（对照 rivet-photo.svg：贴在 7 段数码管下方中央，微倾 4°，绝不遮挡数码管） ----------
    const photoGroup = new THREE.Group();
    const PHOTO_Y = bodyCenterY + halfH - 0.82 * BODY_H;
    photoGroup.position.set(0, PHOTO_Y, frontZ + 0.045);
    photoGroup.rotation.z = 0.07; // 对应 SVG rotate(-4deg) 的左手视觉斜贴感
    photoGroup.visible = false;
    shakeGroup.add(photoGroup);

    const photoCard = new THREE.Mesh(
        new RoundedBoxGeometry(0.46, 0.36, 0.020, 2, 0.012),
        createToonMaterial(0xf7f2e7),
    );
    addToonOutline(photoCard, [1.06, 1.06, 1.3]);
    photoGroup.add(photoCard);

    const photoCanvas = document.createElement('canvas');
    photoCanvas.width = 160;
    photoCanvas.height = 124;
    const pctx = photoCanvas.getContext('2d');
    if (pctx) {
        // 绘本感温暖旧照片画面（柔和晴空 + 暖阳 + 海边牵手剪影）
        const sky = pctx.createLinearGradient(0, 0, 0, 124);
        sky.addColorStop(0, '#c8e2ee');
        sky.addColorStop(0.62, '#f5efd5');
        sky.addColorStop(1, '#8fb8cc');
        pctx.fillStyle = sky;
        pctx.fillRect(0, 0, 160, 124);
        pctx.fillStyle = '#f2b84b';
        pctx.beginPath();
        pctx.arc(122, 32, 15, 0, Math.PI * 2);
        pctx.fill();
        pctx.fillStyle = '#283340';
        pctx.beginPath();
        pctx.arc(62, 66, 10, 0, Math.PI * 2);
        pctx.arc(96, 72, 8, 0, Math.PI * 2);
        pctx.fill();
        pctx.fillRect(54, 76, 16, 26);
        pctx.fillRect(89, 80, 14, 22);
        pctx.strokeStyle = '#283340';
        pctx.lineWidth = 3.5;
        pctx.lineCap = 'round';
        pctx.beginPath();
        pctx.moveTo(69, 84);
        pctx.lineTo(90, 86);
        pctx.stroke();
    }
    const photoTex = new THREE.CanvasTexture(photoCanvas);
    photoTex.colorSpace = THREE.SRGBColorSpace;
    const photoFace = new THREE.Mesh(
        new THREE.PlaneGeometry(0.40, 0.30),
        new THREE.MeshBasicMaterial({ map: photoTex }),
    );
    photoFace.position.set(0, 0, 0.012);
    photoGroup.add(photoFace);

    // 顶部一颗小铆钉把照片“别”在胸口
    const pin = new THREE.Mesh(dotGeo, matClaw);
    pin.rotation.x = Math.PI / 2;
    pin.position.set(0, 0.16, 0.015);
    photoGroup.add(pin);

    // 居中视觉锚点 + 正面微侧立体角（略向内面向塔卡，约 -12°）
    shakeGroup.position.y = -1.0;
    const BASE_YAW = -0.21;
    root.rotation.y = BASE_YAW;

    let wheelSpin = 0;
    let actPrimitive: ToonActPrimitive | null = null;
    let actTimer = 0;
    let actDur = 0.55;

    return {
        root,
        setMode(nextMode: RivetToonMode) {
            if (mode === nextMode) return;
            mode = nextMode;
            screenMat.emissiveIntensity = mode === 'frenzy' ? 0.18 : 0;
            renderCount();
        },
        setHoldingPhoto(holding: boolean) {
            photoGroup.visible = holding;
        },
        playAct(primitive: ToonActPrimitive, durMs = 600) {
            actPrimitive = primitive;
            actTimer = 0;
            actDur = Math.max(0.3, durMs / 1000);
        },
        update(dt: number, elapsed: number) {
            const frenzy = mode === 'frenzy';
            const calm = mode === 'calm';
            let actPulse = 0;
            if (actPrimitive) {
                actTimer += dt;
                if (actTimer >= actDur) actPrimitive = null;
                else actPulse = Math.sin((actTimer / actDur) * Math.PI);
            }

            // 数码管跳动（每 120ms 步进一次）
            tickAccum += dt;
            if (tickAccum >= 0.12) {
                tickAccum -= 0.12;
                if (frenzy) {
                    rvN += 3 + Math.floor(Math.random() * 7);
                    renderCount();
                } else if (calm) {
                    if (Math.random() < 0.05) { rvN += 1; renderCount(); }
                } else if (Math.random() < 0.16) {
                    rvN += 1;
                    renderCount();
                }
            }

            // 平衡车式轻晃（发疯时高频抖动）+ DSL 原语叠加
            const tiltAdd = actPrimitive === 'head_tilt' ? actPulse * 0.18 : 0;
            const nodAdd = actPrimitive === 'nod_gentle' ? actPulse * 0.16 : 0;
            if (frenzy) {
                shakeGroup.position.x = (Math.random() - 0.5) * 0.032;
                shakeGroup.position.y = -1.0 + (Math.random() - 0.5) * 0.02;
                shakeGroup.rotation.z = (Math.random() - 0.5) * 0.048 + tiltAdd;
            } else {
                shakeGroup.position.set(0, -1.0 + Math.sin(elapsed * 1.4) * 0.028, 0);
                shakeGroup.rotation.z = Math.sin(elapsed * (calm ? 0.7 : 1.35)) * (calm ? 0.012 : 0.024) + tiltAdd;
            }
            shakeGroup.rotation.x = nodAdd;
            root.rotation.y = BASE_YAW + Math.sin(elapsed * 0.65) * 0.04;

            // 挥手 DSL 动作驱动右臂轻扬
            rightArm.arm.rotation.z = actPrimitive === 'hand_wave' ? Math.sin(elapsed * 14) * 0.25 * actPulse : 0;

            // 高位小圆眼呼吸灯效 + 偶尔眨眼
            const blinkCycle = (elapsed + 1.9) % 5.4;
            let blinkScale = 1;
            if (!frenzy && blinkCycle > 5.15 && blinkCycle < 5.36) {
                const p = (blinkCycle - 5.15) / 0.21;
                blinkScale = 1 - Math.sin(p * Math.PI) * 0.85;
            }
            eyePivot.scale.y = blinkScale;

            const glowMat = eyeGlow.material as THREE.SpriteMaterial;
            if (frenzy) {
                eyeMat.emissiveIntensity = 1.25 + Math.sin(elapsed * 9) * 0.35;
                glowMat.opacity = 0.45 + Math.sin(elapsed * 9) * 0.14;
            } else if (calm) {
                eyeMat.emissiveIntensity = 0.8 + Math.sin(elapsed * 0.9) * 0.18;
                glowMat.opacity = 0.3 + Math.sin(elapsed * 0.9) * 0.08;
            } else {
                eyeMat.emissiveIntensity = 0.98 + Math.sin(elapsed * 1.7) * 0.24;
                glowMat.opacity = 0.36 + Math.sin(elapsed * 1.7) * 0.1;
            }

            // 三瓣爪微张合
            const clawSwing = frenzy ? Math.sin(elapsed * 16) * 0.16 : Math.sin(elapsed * 1.15) * 0.045;
            leftArm.claw.rotation.z = clawSwing;
            rightArm.claw.rotation.z = -clawSwing;

            // 轮子在发疯态转动
            const targetSpin = frenzy ? 12 : 0;
            wheelSpin += (targetSpin - wheelSpin) * Math.min(dt * 5, 1);
            for (const wg of wheelGroups) wg.rotation.x -= dt * wheelSpin;

            // 背部喷焰闪烁
            const flick = frenzy
                ? 1.25 + Math.random() * 0.45
                : calm
                    ? 0.72 + Math.random() * 0.12
                    : 0.86 + Math.random() * 0.25;
            flameMain.scale.y = flick;
            flameSideL.scale.y = flameSideR.scale.y = flick * 0.85;
        },
        dispose() {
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
