// 海鸥（Seagull · ch01 海面场景）三渲二（Toon Shading）实时 3D 角色模型
// 参照 seagull.svg 造型：圆润流线型白灰身体、暖橘色圆锥嘴、黑色小圆眼、尾羽、
// 左右两片带炭灰翼尖的翅膀；带自然双翼扇动 + 随海风轻缓上下滑翔动画。
import * as THREE from 'three';
import { addToonOutline, createToonMaterial } from './toon-materials';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface SeagullToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

/** 生成一片柔和弧形鸟翼（内白灰羽 + 炭灰翼尖） */
function buildWing(
    side: -1 | 1,
    matWing: THREE.MeshToonMaterial,
    matTip: THREE.MeshToonMaterial,
): THREE.Group {
    const pivot = new THREE.Group();

    // 内翼段（圆润扁椭球羽片）
    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12), matWing);
    inner.scale.set(1.25, 0.14, 0.62);
    inner.position.set(side * 0.42, 0.02, -0.02);
    inner.rotation.z = side * 0.12;
    addToonOutline(inner, [1.05, 1.35, 1.08]);
    pivot.add(inner);

    // 外翼段 + 炭灰翼尖
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 10), matTip);
    outer.scale.set(1.32, 0.11, 0.44);
    outer.position.set(side * 0.94, 0.08, -0.08);
    outer.rotation.z = side * 0.22;
    outer.rotation.y = -side * 0.18;
    addToonOutline(outer, [1.06, 1.4, 1.1]);
    pivot.add(outer);

    return pivot;
}

export function buildSeagullToonActor(): SeagullToonActor {
    const root = new THREE.Group();
    const glideGroup = new THREE.Group();
    root.add(glideGroup);

    const matFeather = createToonMaterial(0xf5f2e6);   // 暖云白主羽
    const matWing = createToonMaterial(0xdbe5e8);      // 浅海灰白翼面
    const matTip = createToonMaterial(0x465e6b);       // 炭灰翼尖
    const matTail = createToonMaterial(0xc8d8de);      // 淡海灰尾羽
    const matBeak = createToonMaterial(0xf0a643);      // 暖橘色圆锥嘴
    const matBeakLow = createToonMaterial(0xd98b34);
    const matEye = createToonMaterial(0x283340);

    // --- 1. 圆润流线型白灰身体（朝 +X 方向略带立体偏转飞翔） ---
    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 16), matFeather);
    torso.scale.set(1.42, 0.72, 0.76);
    addToonOutline(torso, [1.05, 1.08, 1.08]);
    glideGroup.add(torso);

    // 头部
    const headGroup = new THREE.Group();
    headGroup.position.set(0.50, 0.18, 0);
    glideGroup.add(headGroup);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 18, 16), matFeather);
    head.scale.set(1.08, 0.96, 0.92);
    addToonOutline(head, 1.09);
    headGroup.add(head);

    // 暖橘色圆锥嘴（上喙 + 可微动下喙）
    const upperBeak = new THREE.Mesh(new THREE.ConeGeometry(0.082, 0.34, 12), matBeak);
    upperBeak.rotation.z = -Math.PI / 2 - 0.08;
    upperBeak.position.set(0.32, -0.01, 0);
    addToonOutline(upperBeak, [1.14, 1.08, 1.14]);
    headGroup.add(upperBeak);

    const lowerBeak = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.24, 10), matBeakLow);
    lowerBeak.rotation.z = -Math.PI / 2 + 0.05;
    lowerBeak.position.set(0.28, -0.06, 0);
    headGroup.add(lowerBeak);

    // 左右黑色小圆眼 + 暖白高光
    const eyeGeo = new THREE.SphereGeometry(0.044, 12, 12);
    const glintGeo = new THREE.SphereGeometry(0.015, 8, 8);
    const glintMat = new THREE.MeshBasicMaterial({ color: 0xfffaf0 });
    for (const sz of [-1, 1] as const) {
        const eye = new THREE.Mesh(eyeGeo, matEye);
        eye.position.set(0.11, 0.05, sz * 0.19);
        headGroup.add(eye);

        const glint = new THREE.Mesh(glintGeo, glintMat);
        glint.position.set(0.135, 0.065, sz * 0.22);
        headGroup.add(glint);
    }

    // --- 2. 扇形尾羽 ---
    const tailGroup = new THREE.Group();
    tailGroup.position.set(-0.56, 0.02, 0);
    glideGroup.add(tailGroup);

    const tailFeatherGeo = new THREE.SphereGeometry(0.22, 12, 10);
    for (const [tz, ry] of [[0, 0], [-0.11, 0.24], [0.11, -0.24]] as const) {
        const tf = new THREE.Mesh(tailFeatherGeo, matTail);
        tf.scale.set(1.45, 0.16, 0.45);
        tf.position.set(-0.14, 0, tz);
        tf.rotation.y = ry;
        addToonOutline(tf, [1.08, 1.38, 1.12]);
        tailGroup.add(tf);
    }

    // --- 3. 左右两片带炭灰翼尖的翅膀 ---
    const wingL = buildWing(-1, matWing, matTip);
    wingL.position.set(0.04, 0.14, -0.22);
    wingL.rotation.y = Math.PI / 2; // 展开沿 -Z 方向
    glideGroup.add(wingL);

    const wingR = buildWing(1, matWing, matTip);
    wingR.position.set(0.04, 0.14, 0.22);
    wingR.rotation.y = Math.PI / 2; // 展开沿 +Z 方向
    glideGroup.add(wingR);

    // 面向画面左下方俯瞰塔卡的优雅滑翔角
    root.rotation.set(0.18, Math.PI * 0.78, -0.06);

    let isSpeaking = false;
    let actPrimitive: ToonActPrimitive | null = null;
    let actTimer = 0;
    let actDur = 0.6;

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
            // 随海风轻缓上下滑翔与柔和滚转 + DSL 动作（head_tilt / move_float / hand_wave）
            const liftAdd = actPrimitive === 'move_float' ? actEnv * 0.18 : 0;
            glideGroup.position.y = Math.sin(elapsed * 1.65) * 0.11 + liftAdd;
            glideGroup.position.x = Math.sin(elapsed * 0.85) * 0.06;
            glideGroup.rotation.z = Math.sin(elapsed * 1.65 - 0.4) * 0.08;
            glideGroup.rotation.x = Math.sin(elapsed * 1.1) * 0.06;

            // 自然双翼扇动（Wing Flap）：hand_wave 时欢快加速扑翼
            const flapSpeed = actPrimitive === 'hand_wave' ? 9.5 : isSpeaking ? 4.8 : 3.2;
            const flap = Math.sin(elapsed * flapSpeed);
            wingL.rotation.x = -0.18 + flap * 0.46;
            wingR.rotation.x = 0.18 - flap * 0.46;

            // 说话时下喙轻微开合 + 头部微点/歪头
            lowerBeak.rotation.z = -Math.PI / 2 + 0.05 + (isSpeaking ? Math.abs(Math.sin(elapsed * 9.5)) * 0.22 : 0);
            headGroup.rotation.z =
                (isSpeaking ? Math.sin(elapsed * 6.2) * 0.06 : 0) +
                (actPrimitive === 'head_tilt' ? actEnv * 0.22 : 0);
        },
        dispose() {
            root.traverse(obj => {
                if (obj instanceof THREE.Mesh) {
                    obj.geometry.dispose();
                    if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
                    else obj.material.dispose();
                }
            });
        },
    };
}
