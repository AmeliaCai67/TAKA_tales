// Ch02 & Ch04 757 深水机器人（r757）三渲二（Toon Shading）程序化 3D 模型
// 严格对照 r757.svg 与 DESIGN.md：
// - 加厚方正深水蓝灰铁盒机身 + 顶眉护檐 + 暖琥珀深水探照单眼 + 可升降深水护目面罩（visor-down）
// - 胸口三盏方灯（左绿 #5EC29D 常亮）+ 波纹软管双臂与双指夹钳 + 液压伸缩重型双腿
// - 3 阶冷青蓝通透阴影 gradientMap + #283340（0.85）炭灰描边
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface R757ToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    setVisorDown(down: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

function createR757Gradient(): THREE.DataTexture {
    const data = new Uint8Array([
        178, 200, 214, 255,
        228, 239, 245, 255,
        255, 253, 248, 255,
    ]);
    const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

export function buildR757ToonActor(): R757ToonActor {
    const root = new THREE.Group();
    root.name = 'R757ToonRoot';

    const gradientMap = createR757Gradient();
    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });
    const addOutline = (mesh: THREE.Mesh, thickness = 1.04) => {
        const o = new THREE.Mesh(mesh.geometry, outlineMat);
        o.scale.setScalar(thickness);
        mesh.add(o);
        return o;
    };

    const bodyMat = new THREE.MeshToonMaterial({ color: 0x7390a2, gradientMap });
    const darkMetalMat = new THREE.MeshToonMaterial({ color: 0x455a68, gradientMap });
    const deepSlateMat = new THREE.MeshToonMaterial({ color: 0x2b3a47, gradientMap });
    const hoseMat = new THREE.MeshToonMaterial({ color: 0xaec2ce, gradientMap });
    const eyeAmberMat = new THREE.MeshBasicMaterial({ color: 0xf2b84b });
    const eyeHiMat = new THREE.MeshBasicMaterial({ color: 0xfff8e6 });
    const lampGreenMat = new THREE.MeshBasicMaterial({ color: 0x5ec29d });
    const lampOffMat = new THREE.MeshToonMaterial({ color: 0x8094a2, gradientMap });
    const visorMat = new THREE.MeshToonMaterial({
        color: 0x8cc3de,
        transparent: true,
        opacity: 0.42,
        gradientMap,
        side: THREE.DoubleSide,
    });

    const pivot = new THREE.Group();
    pivot.rotation.y = -0.18; // 偏左侧微朝向塔卡
    root.add(pivot);

    // 1. 加厚方正深水机身（对标 r757.svg rect 100x103）
    const body = new THREE.Mesh(new RoundedBoxGeometry(1.18, 1.22, 0.72, 4, 0.11), bodyMat);
    body.position.y = 0.24;
    addOutline(body, 1.035);
    pivot.add(body);

    // 2. 深水镜头座 + 暖琥珀深水大眼 + 防撞眉檐
    const lensRing = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.14, 28), deepSlateMat);
    lensRing.rotation.x = Math.PI / 2;
    lensRing.position.set(0, 0.36, 0.36);
    addOutline(lensRing, 1.06);
    pivot.add(lensRing);

    const eyeSphere = new THREE.Mesh(new THREE.SphereGeometry(0.21, 22, 16), eyeAmberMat);
    eyeSphere.scale.set(1, 1, 0.65);
    eyeSphere.position.set(0, 0.36, 0.41);
    pivot.add(eyeSphere);

    const eyeHi = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), eyeHiMat);
    eyeHi.position.set(-0.075, 0.43, 0.52);
    pivot.add(eyeHi);

    // 标志性圆弧顶眉防撞护檐
    const browCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.30, 0.56, 0.45),
        new THREE.Vector3(-0.16, 0.72, 0.48),
        new THREE.Vector3(0, 0.78, 0.50),
        new THREE.Vector3(0.16, 0.72, 0.48),
        new THREE.Vector3(0.30, 0.56, 0.45),
    ]);
    const browMesh = new THREE.Mesh(new THREE.TubeGeometry(browCurve, 18, 0.055, 10, false), deepSlateMat);
    addOutline(browMesh, 1.15);
    pivot.add(browMesh);

    // 可升降深水护目面罩（visor-down 时下拉罩住镜头）
    const visorGroup = new THREE.Group();
    const visorGeo = new THREE.CylinderGeometry(0.42, 0.38, 0.66, 20, 1, true, -Math.PI * 0.36, Math.PI * 0.72);
    const visorMesh = new THREE.Mesh(visorGeo, visorMat);
    visorMesh.position.set(0, 0.36, 0.16);
    visorGroup.add(visorMesh);
    visorGroup.position.y = 0.72;
    visorGroup.visible = false;
    pivot.add(visorGroup);

    // 3. 胸口三盏方形指示灯（左绿亮，中右灰）
    const lampGeo = new THREE.BoxGeometry(0.095, 0.095, 0.05);
    [-0.14, 0, 0.14].forEach((lx, i) => {
        const lamp = new THREE.Mesh(lampGeo, i === 0 ? lampGreenMat : lampOffMat);
        lamp.position.set(lx, -0.18, 0.365);
        addOutline(lamp, 1.12);
        pivot.add(lamp);
    });

    // 4. 左右波纹软管机械臂 + 双指工业夹钳
    const buildArm = (side: -1 | 1): THREE.Group => {
        const armPivot = new THREE.Group();
        armPivot.position.set(side * 0.60, 0.02, 0.02);

        const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 12), darkMetalMat);
        addOutline(shoulder, 1.10);
        armPivot.add(shoulder);

        const ringGeo = new THREE.TorusGeometry(0.068, 0.028, 8, 16);
        const pts: Array<[number, number, number]> = [
            [side * 0.10, -0.07, 0.03],
            [side * 0.18, -0.16, 0.06],
            [side * 0.25, -0.26, 0.08],
            [side * 0.30, -0.36, 0.08],
            [side * 0.33, -0.46, 0.06],
        ];
        pts.forEach(([x, y, z], idx) => {
            const ring = new THREE.Mesh(ringGeo, hoseMat);
            ring.position.set(x, y, z);
            ring.rotation.x = Math.PI / 2;
            ring.rotation.y = side * (0.28 + idx * 0.08);
            addOutline(ring, 1.12);
            armPivot.add(ring);
        });

        const wrist = new THREE.Mesh(new RoundedBoxGeometry(0.13, 0.09, 0.11, 2, 0.02), darkMetalMat);
        wrist.position.set(side * 0.35, -0.54, 0.06);
        addOutline(wrist, 1.10);
        armPivot.add(wrist);

        // 双指钳爪
        const jawGeo = new THREE.BoxGeometry(0.038, 0.14, 0.055);
        [-1, 1].forEach((dir) => {
            const jaw = new THREE.Mesh(jawGeo, deepSlateMat);
            jaw.position.set(side * 0.35 + dir * 0.055, -0.64, 0.06);
            jaw.rotation.z = -dir * 0.32;
            addOutline(jaw, 1.14);
            armPivot.add(jaw);
        });

        return armPivot;
    };

    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);
    pivot.add(leftArm, rightArm);

    // 5. 底部液压伸缩双腿 + 重型深水脚盘
    [-0.29, 0.29].forEach((lx) => {
        const thigh = new THREE.Mesh(new RoundedBoxGeometry(0.18, 0.22, 0.18, 2, 0.03), darkMetalMat);
        thigh.position.set(lx, -0.46, 0);
        addOutline(thigh, 1.08);
        pivot.add(thigh);

        const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.24, 14), deepSlateMat);
        shin.position.set(lx, -0.66, 0);
        addOutline(shin, 1.10);
        pivot.add(shin);

        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.09, 18), deepSlateMat);
        foot.position.set(lx, -0.79, 0.02);
        addOutline(foot, 1.08);
        pivot.add(foot);
    });

    let speaking = false;
    let visorDown = false;
    let visorY = 0.72;
    let actType: ToonActPrimitive | null = null;
    let actRemaining = 0;
    let actDuration = 0.7;

    return {
        root,
        setSpeaking(v: boolean) {
            speaking = v;
        },
        setVisorDown(down: boolean) {
            visorDown = down;
            if (down) visorGroup.visible = true;
        },
        playAct(primitive: ToonActPrimitive, durMs = 700) {
            actType = primitive;
            actDuration = Math.max(0.35, durMs / 1000);
            actRemaining = actDuration;
        },
        update(dt: number, elapsed: number) {
            let targetY = Math.sin(elapsed * 1.45) * 0.05;
            let targetRotX = 0;
            let targetRotZ = Math.sin(elapsed * 0.9) * 0.025;
            let eyeScale = 1 + Math.sin(elapsed * 2.2) * 0.04;

            leftArm.rotation.z = Math.sin(elapsed * 1.3) * 0.07;
            rightArm.rotation.z = -Math.sin(elapsed * 1.3) * 0.07;

            if (speaking) {
                eyeScale = 1.08 + Math.sin(elapsed * 9) * 0.08;
                targetY += Math.sin(elapsed * 4.5) * 0.02;
            }

            // 护目面罩平滑升降
            const desiredVisorY = visorDown ? 0 : 0.72;
            visorY += (desiredVisorY - visorY) * Math.min(1, dt * 6);
            visorGroup.position.y = visorY;
            if (!visorDown && visorY > 0.68) visorGroup.visible = false;

            if (actRemaining > 0 && actType) {
                actRemaining = Math.max(0, actRemaining - dt);
                const p = 1 - actRemaining / actDuration;
                const env = Math.sin(p * Math.PI);
                if (actType === 'nod_gentle') targetRotX += env * 0.22;
                else if (actType === 'head_tilt') targetRotZ += env * 0.16;
                else if (actType === 'move_float') targetY += env * 0.14;
                else if (actType === 'hand_wave') rightArm.rotation.z -= env * 0.55;
                else if (actType === 'lamp_glow') eyeScale += env * 0.16;
                if (actRemaining <= 0) actType = null;
            }

            pivot.position.y += (targetY - pivot.position.y) * Math.min(1, dt * 6);
            pivot.rotation.x += (targetRotX - pivot.rotation.x) * Math.min(1, dt * 6);
            pivot.rotation.z += (targetRotZ - pivot.rotation.z) * Math.min(1, dt * 6);
            eyeSphere.scale.set(eyeScale, eyeScale, 0.65);
        },
        dispose() {
            gradientMap.dispose();
            outlineMat.dispose();
            bodyMat.dispose();
            darkMetalMat.dispose();
            deepSlateMat.dispose();
            hoseMat.dispose();
            eyeAmberMat.dispose();
            eyeHiMat.dispose();
            lampGreenMat.dispose();
            lampOffMat.dispose();
            visorMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) {
                    (obj as THREE.Mesh).geometry.dispose();
                }
            });
        },
    };
}
