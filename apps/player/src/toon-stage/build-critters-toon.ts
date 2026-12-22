// Ch04 & Ch05 动物配角三渲二（Toon Shading）程序化 3D 模型合集：
// - CatToonActor（Ch04 奶油焦糖三花小猫，对照 cat.svg）
// - BeeToonActor（Ch04 粉花丛中的暖琥珀小蜜蜂与粉紫蝴蝶，对照 bee.svg）
// - LobsterToonActor（Ch05 暖珊瑚陶土小龙虾，对照 lobster.svg）
// 全部严格遵循 DESIGN.md（#283340 0.85 炭灰描边 + 3 阶冷青蓝通透阴影 + 绘本矿物质原色）
import * as THREE from 'three';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface SimpleToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

function createCritterGradient(): THREE.DataTexture {
    const data = new Uint8Array([
        184, 200, 212, 255,
        232, 240, 244, 255,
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

function makeOutlineHelper(outlineMat: THREE.Material) {
    return (mesh: THREE.Mesh, thickness = 1.06) => {
        const o = new THREE.Mesh(mesh.geometry, outlineMat);
        o.scale.setScalar(thickness);
        mesh.add(o);
        return o;
    };
}

/** Ch04 奶油焦糖小猫（对照 cat.svg：坐姿奶油白机身 + 焦糖棕斑耳 + 举起小前爪 + 优雅翘尾） */
export function buildCatToonActor(): SimpleToonActor {
    const root = new THREE.Group();
    root.name = 'CatToonRoot';

    const gradientMap = createCritterGradient();
    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });
    const addOutline = makeOutlineHelper(outlineMat);

    const creamMat = new THREE.MeshToonMaterial({ color: 0xf7efdd, gradientMap });
    const brownMat = new THREE.MeshToonMaterial({ color: 0x986738, gradientMap });
    const pinkEarMat = new THREE.MeshToonMaterial({ color: 0xe39e7a, gradientMap });
    const noseMat = new THREE.MeshBasicMaterial({ color: 0xe88a9a });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x2c2520 });
    const hiMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    const pivot = new THREE.Group();
    pivot.rotation.y = -0.22;
    root.add(pivot);

    // 坐姿圆润猫身 + 背部焦糖棕斑块
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 16), creamMat);
    body.scale.set(1.15, 0.96, 0.88);
    body.position.set(-0.08, -0.18, 0);
    addOutline(body, 1.05);
    pivot.add(body);

    const spot = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), brownMat);
    spot.scale.set(1.2, 0.5, 0.9);
    spot.position.set(-0.14, 0.14, 0.08);
    pivot.add(spot);

    // 两条前腿 + 举起的小肉垫前爪
    [-0.08, 0.12].forEach((zOff) => {
        const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.28, 6, 10), creamMat);
        leg.position.set(0.22, -0.34, zOff);
        addOutline(leg, 1.08);
        pivot.add(leg);
    });

    const raisedPawPivot = new THREE.Group();
    raisedPawPivot.position.set(0.32, -0.06, 0.18);
    const raisedPaw = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.20, 6, 10), creamMat);
    raisedPaw.rotation.z = -1.1;
    raisedPaw.position.set(0.10, 0.06, 0);
    addOutline(raisedPaw, 1.08);
    raisedPawPivot.add(raisedPaw);
    pivot.add(raisedPawPivot);

    // 圆润猫头 + 一棕一白尖耳 + 小粉鼻 + 眼睛
    const headPivot = new THREE.Group();
    headPivot.position.set(0.24, 0.34, 0.04);
    pivot.add(headPivot);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.30, 20, 16), creamMat);
    head.scale.set(1.04, 0.96, 0.95);
    addOutline(head, 1.055);
    headPivot.add(head);

    const browPatch = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 10), brownMat);
    browPatch.scale.set(1.2, 0.55, 0.9);
    browPatch.position.set(-0.04, 0.22, 0.08);
    headPivot.add(browPatch);

    const earGeo = new THREE.ConeGeometry(0.11, 0.22, 4);
    const leftEar = new THREE.Mesh(earGeo, brownMat);
    leftEar.position.set(-0.16, 0.29, -0.02);
    leftEar.rotation.z = 0.24;
    addOutline(leftEar, 1.10);
    headPivot.add(leftEar);

    const rightEar = new THREE.Mesh(earGeo, creamMat);
    rightEar.position.set(0.16, 0.29, 0.04);
    rightEar.rotation.z = -0.24;
    addOutline(rightEar, 1.10);
    const innerEar = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.13, 4), pinkEarMat);
    innerEar.position.set(0.16, 0.28, 0.08);
    innerEar.rotation.z = -0.24;
    headPivot.add(rightEar, innerEar);

    [-0.10, 0.10].forEach((ex) => {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.042, 10, 8), eyeMat);
        eye.position.set(ex + 0.06, 0.02, 0.26);
        const hi = new THREE.Mesh(new THREE.SphereGeometry(0.015, 8, 6), hiMat);
        hi.position.set(ex + 0.072, 0.036, 0.295);
        headPivot.add(eye, hi);
    });

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), noseMat);
    nose.scale.set(1.2, 0.8, 0.8);
    nose.position.set(0.08, -0.05, 0.29);
    headPivot.add(nose);

    // 优雅上翘长尾
    const tailPivot = new THREE.Group();
    tailPivot.position.set(-0.44, -0.28, -0.04);
    const tailCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(-0.24, 0.12, -0.04),
        new THREE.Vector3(-0.34, 0.42, -0.02),
        new THREE.Vector3(-0.18, 0.62, 0.04),
    ]);
    const tailMesh = new THREE.Mesh(new THREE.TubeGeometry(tailCurve, 18, 0.068, 10, false), creamMat);
    addOutline(tailMesh, 1.10);
    tailPivot.add(tailMesh);
    pivot.add(tailPivot);

    let speaking = false;
    let actRemaining = 0;

    return {
        root,
        setSpeaking(v: boolean) {
            speaking = v;
        },
        playAct(_primitive: ToonActPrimitive, durMs = 650) {
            actRemaining = Math.max(0.35, durMs / 1000);
        },
        update(dt: number, elapsed: number) {
            tailPivot.rotation.z = Math.sin(elapsed * 2.2) * 0.14;
            headPivot.rotation.z = Math.sin(elapsed * 1.4) * 0.06;
            raisedPawPivot.rotation.z = Math.sin(elapsed * 2.8) * 0.12 + (speaking ? Math.sin(elapsed * 8) * 0.14 : 0);
            if (actRemaining > 0) {
                actRemaining = Math.max(0, actRemaining - dt);
                pivot.position.y = Math.sin(actRemaining * 8) * 0.06;
            } else {
                pivot.position.y *= Math.max(0, 1 - dt * 6);
            }
        },
        dispose() {
            gradientMap.dispose();
            outlineMat.dispose();
            creamMat.dispose();
            brownMat.dispose();
            pinkEarMat.dispose();
            noseMat.dispose();
            eyeMat.dispose();
            hiMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).geometry.dispose();
            });
        },
    };
}

/** Ch04 粉花丛 + 小蜜蜂与粉紫蝴蝶（对照 bee.svg） */
export function buildBeeToonActor(): SimpleToonActor {
    const root = new THREE.Group();
    root.name = 'BeeToonRoot';

    const gradientMap = createCritterGradient();
    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });
    const addOutline = makeOutlineHelper(outlineMat);

    const stemMat = new THREE.MeshToonMaterial({ color: 0x5ec29d, gradientMap });
    const petalMat = new THREE.MeshToonMaterial({ color: 0xe6a8b8, gradientMap });
    const amberMat = new THREE.MeshToonMaterial({ color: 0xf2b84b, gradientMap });
    const stripeMat = new THREE.MeshToonMaterial({ color: 0x2d3e4a, gradientMap });
    const wingMat = new THREE.MeshToonMaterial({
        color: 0xeef6f4,
        transparent: true,
        opacity: 0.78,
        gradientMap,
        side: THREE.DoubleSide,
    });
    const butterflyMat = new THREE.MeshToonMaterial({ color: 0xd48ea4, gradientMap, side: THREE.DoubleSide });
    const butterflyLowMat = new THREE.MeshToonMaterial({ color: 0xeab8c4, gradientMap, side: THREE.DoubleSide });

    const pivot = new THREE.Group();
    root.add(pivot);

    // 两株鼠尾草绿茎粉色小花
    const buildFlower = (x: number, h: number, scale: number) => {
        const fg = new THREE.Group();
        fg.position.set(x, -0.58, 0);
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, h, 8), stemMat);
        stem.position.y = h / 2;
        addOutline(stem, 1.15);
        fg.add(stem);

        const head = new THREE.Group();
        head.position.set(0, h, 0.02);
        head.scale.setScalar(scale);
        const petalGeo = new THREE.SphereGeometry(0.11, 10, 8);
        petalGeo.scale(1, 1, 0.45);
        for (let i = 0; i < 4; i++) {
            const a = (i * Math.PI) / 2;
            const p = new THREE.Mesh(petalGeo, petalMat);
            p.position.set(Math.cos(a) * 0.11, Math.sin(a) * 0.11, 0);
            addOutline(p, 1.12);
            head.add(p);
        }
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), amberMat);
        core.position.z = 0.03;
        head.add(core);
        fg.add(head);
        return fg;
    };
    pivot.add(buildFlower(-0.34, 0.58, 1.0), buildFlower(0.04, 0.40, 0.8));

    // 胖嘟嘟暖琥珀小蜜蜂
    const beeGroup = new THREE.Group();
    beeGroup.position.set(0.32, 0.14, 0.12);
    const beeBody = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), amberMat);
    beeBody.scale.set(1.3, 0.92, 0.92);
    addOutline(beeBody, 1.08);
    beeGroup.add(beeBody);

    [-0.08, 0.02, 0.11].forEach((sx) => {
        const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.026, 8, 18), stripeMat);
        stripe.rotation.y = Math.PI / 2;
        stripe.position.x = sx;
        beeGroup.add(stripe);
    });
    const beeHead = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), stripeMat);
    beeHead.position.set(0.22, 0.03, 0);
    beeGroup.add(beeHead);

    const wingGeo = new THREE.SphereGeometry(0.12, 10, 8);
    wingGeo.scale(1.2, 0.72, 0.18);
    const beeWingL = new THREE.Mesh(wingGeo, wingMat);
    beeWingL.position.set(-0.02, 0.17, 0.09);
    const beeWingR = new THREE.Mesh(wingGeo, wingMat);
    beeWingR.position.set(-0.02, 0.17, -0.09);
    beeGroup.add(beeWingL, beeWingR);
    pivot.add(beeGroup);

    // 柔粉紫小蝴蝶
    const bflyGroup = new THREE.Group();
    bflyGroup.position.set(-0.22, 0.44, 0.08);
    const bflyBody = new THREE.Mesh(new THREE.CapsuleGeometry(0.035, 0.22, 6, 8), stripeMat);
    bflyGroup.add(bflyBody);

    const bflyWingL = new THREE.Group();
    const bflyWingR = new THREE.Group();
    const upperWGeo = new THREE.SphereGeometry(0.15, 12, 8);
    upperWGeo.scale(1.1, 1.25, 0.16);
    const lowerWGeo = new THREE.SphereGeometry(0.10, 10, 8);
    lowerWGeo.scale(1.0, 1.1, 0.16);

    const lwU = new THREE.Mesh(upperWGeo, butterflyMat);
    lwU.position.set(-0.15, 0.08, 0);
    addOutline(lwU, 1.10);
    const lwL = new THREE.Mesh(lowerWGeo, butterflyLowMat);
    lwL.position.set(-0.12, -0.10, 0);
    addOutline(lwL, 1.10);
    bflyWingL.add(lwU, lwL);

    const rwU = new THREE.Mesh(upperWGeo, butterflyMat);
    rwU.position.set(0.15, 0.08, 0);
    addOutline(rwU, 1.10);
    const rwL = new THREE.Mesh(lowerWGeo, butterflyLowMat);
    rwL.position.set(0.12, -0.10, 0);
    addOutline(rwL, 1.10);
    bflyWingR.add(rwU, rwL);

    bflyGroup.add(bflyWingL, bflyWingR);
    pivot.add(bflyGroup);

    return {
        root,
        setSpeaking() {},
        playAct() {},
        update(_dt: number, elapsed: number) {
            beeGroup.position.x = 0.30 + Math.cos(elapsed * 2.2) * 0.10;
            beeGroup.position.y = 0.16 + Math.sin(elapsed * 3.4) * 0.08;
            beeWingL.rotation.x = Math.sin(elapsed * 28) * 0.55;
            beeWingR.rotation.x = -Math.sin(elapsed * 28) * 0.55;

            bflyGroup.position.y = 0.44 + Math.sin(elapsed * 2.4 + 1) * 0.08;
            const flap = 0.35 + Math.sin(elapsed * 8.5) * 0.45;
            bflyWingL.rotation.y = flap;
            bflyWingR.rotation.y = -flap;
        },
        dispose() {
            gradientMap.dispose();
            outlineMat.dispose();
            stemMat.dispose();
            petalMat.dispose();
            amberMat.dispose();
            stripeMat.dispose();
            wingMat.dispose();
            butterflyMat.dispose();
            butterflyLowMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).geometry.dispose();
            });
        },
    };
}

/** Ch05 深海暖珊瑚小龙虾（对照 lobster.svg：暖珊瑚陶土虾身 + 蓝灰背甲 + 一对举起的大钳子） */
export function buildLobsterToonActor(): SimpleToonActor {
    const root = new THREE.Group();
    root.name = 'LobsterToonRoot';

    const gradientMap = createCritterGradient();
    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });
    const addOutline = makeOutlineHelper(outlineMat);

    const shellCoralMat = new THREE.MeshToonMaterial({ color: 0xda9876, gradientMap });
    const armorBlueMat = new THREE.MeshToonMaterial({ color: 0x678196, gradientMap });
    const tailBrownMat = new THREE.MeshToonMaterial({ color: 0xb08468, gradientMap });
    const eyeDarkMat = new THREE.MeshBasicMaterial({ color: 0x183044 });
    const mouthWarmMat = new THREE.MeshBasicMaterial({ color: 0xf0d6b8 });

    const pivot = new THREE.Group();
    root.add(pivot);

    // 饱满虾身 + 蓝灰肩背小甲壳
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.50, 8, 16), shellCoralMat);
    body.scale.set(1.0, 1.0, 0.82);
    addOutline(body, 1.06);
    pivot.add(body);

    const armor = new THREE.Mesh(new THREE.SphereGeometry(0.30, 14, 12), armorBlueMat);
    armor.scale.set(1.12, 0.85, 0.90);
    armor.position.set(0, 0.16, -0.02);
    addOutline(armor, 1.06);
    pivot.add(armor);

    // 圆豆双眸 + 小笑嘴
    [-0.11, 0.11].forEach((ex) => {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), eyeDarkMat);
        eye.position.set(ex, 0.08, 0.25);
        pivot.add(eye);
    });
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.035, 0.04), mouthWarmMat);
    mouth.position.set(0, -0.10, 0.25);
    pivot.add(mouth);

    // 一对举起的卡通大钳子
    const buildClaw = (side: -1 | 1): THREE.Group => {
        const cg = new THREE.Group();
        cg.position.set(side * 0.34, 0.18, 0.08);
        const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.24, 6, 10), shellCoralMat);
        arm.rotation.z = side * -0.55;
        arm.position.set(side * 0.10, 0.12, 0);
        addOutline(arm, 1.09);
        cg.add(arm);

        const pincerL = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.18, 6, 10), shellCoralMat);
        pincerL.position.set(side * 0.20, 0.34, 0);
        pincerL.rotation.z = side * 0.22;
        addOutline(pincerL, 1.09);

        const pincerR = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.15, 6, 10), shellCoralMat);
        pincerR.position.set(side * 0.34, 0.30, 0);
        pincerR.rotation.z = side * -0.35;
        addOutline(pincerR, 1.09);

        cg.add(pincerL, pincerR);
        return cg;
    };
    const leftClaw = buildClaw(-1);
    const rightClaw = buildClaw(1);
    pivot.add(leftClaw, rightClaw);

    // 小扇尾
    const tailFan = new THREE.Mesh(new THREE.SphereGeometry(0.20, 12, 10), tailBrownMat);
    tailFan.scale.set(1.4, 0.45, 0.55);
    tailFan.position.set(0, -0.52, 0);
    addOutline(tailFan, 1.08);
    pivot.add(tailFan);

    let speaking = false;
    let actRemaining = 0;

    return {
        root,
        setSpeaking(v: boolean) {
            speaking = v;
        },
        playAct(_primitive: ToonActPrimitive, durMs = 650) {
            actRemaining = Math.max(0.35, durMs / 1000);
        },
        update(dt: number, elapsed: number) {
            const snip = Math.sin(elapsed * (speaking ? 7.5 : 2.6)) * 0.16;
            leftClaw.rotation.z = snip;
            rightClaw.rotation.z = -snip;
            pivot.position.y = Math.sin(elapsed * 1.8) * 0.04;
            if (actRemaining > 0) {
                actRemaining = Math.max(0, actRemaining - dt);
                pivot.rotation.z = Math.sin(actRemaining * 14) * 0.10;
            } else {
                pivot.rotation.z *= Math.max(0, 1 - dt * 6);
            }
        },
        dispose() {
            gradientMap.dispose();
            outlineMat.dispose();
            shellCoralMat.dispose();
            armorBlueMat.dispose();
            tailBrownMat.dispose();
            eyeDarkMat.dispose();
            mouthWarmMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).geometry.dispose();
            });
        },
    };
}
