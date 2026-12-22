// Ch05 小海獭 Daisy（otter / otter-floating）三渲二（Toon Shading）程序化 3D 模型
// 严格对照 otter.svg、otter-floating.svg 与 DESIGN.md：
// - 暖焦糖棕毛身 (#A48C72) + 暖燕麦肚皮 (#CFC0A5) + 暖纸白奶油脸 (#F4EBD8) + 低位小圆耳 + 胖嘟嘟双胡须垫 + 细胡须 + 宽后蹼与短尾
// - 双形态实时切换：
//   1. 等待态 (otter)：湿爪轻轻抬起蹭脸颊（带一颗晶莹水滴），另一爪收在肚皮前，水润黑豆眼眨眼
//   2. 仰泳态 (otter-floating)：仰躺浮在水面，弯弯笑眼，胸前双爪捧着 3D 珠光转转贝壳随水波轻晃
import * as THREE from 'three';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface OtterToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    setFloating(floating: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

function createOtterGradient(): THREE.DataTexture {
    const data = new Uint8Array([
        186, 198, 206, 255, // 柔和冷青调阴影
        232, 238, 240, 255, // 中间调
        255, 253, 247, 255, // 暖纸亮部
    ]);
    const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

export function buildOtterToonActor(): OtterToonActor {
    const root = new THREE.Group();
    root.name = 'OtterToonRoot';

    const gradientMap = createOtterGradient();
    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });
    const addOutline = (mesh: THREE.Mesh, thickness = 1.05) => {
        const o = new THREE.Mesh(mesh.geometry, outlineMat);
        o.scale.setScalar(thickness);
        mesh.add(o);
        return o;
    };

    const furMat = new THREE.MeshToonMaterial({ color: 0x9e876e, gradientMap });
    const furDarkMat = new THREE.MeshToonMaterial({ color: 0x826e58, gradientMap });
    const bellyMat = new THREE.MeshToonMaterial({ color: 0xcabaa0, gradientMap });
    const creamMat = new THREE.MeshToonMaterial({ color: 0xf4ebd8, gradientMap });
    const muzzleMat = new THREE.MeshToonMaterial({ color: 0xf9f3e6, gradientMap });
    const noseMat = new THREE.MeshToonMaterial({ color: 0x3a4440, gradientMap });
    const eyeDarkMat = new THREE.MeshBasicMaterial({ color: 0x252f36 });
    const eyeHiMat = new THREE.MeshBasicMaterial({ color: 0xfff8ea });
    const whiskerMat = new THREE.MeshBasicMaterial({ color: 0x5c5346 });
    const dropMat = new THREE.MeshToonMaterial({ color: 0xaad2dc, gradientMap });
    const shellMat = new THREE.MeshToonMaterial({ color: 0xdfd3cc, gradientMap });
    const shellRibMat = new THREE.MeshBasicMaterial({ color: 0xf7f2e7 });

    const pivot = new THREE.Group();
    root.add(pivot);

    // 躯干总容器（仰泳态时横向旋转平躺）
    const bodyGroup = new THREE.Group();
    pivot.add(bodyGroup);

    // 1. 圆润紧实的海獭躯干 + 暖燕麦肚皮
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.46, 0.62, 10, 20), furMat);
    torso.scale.set(1.06, 1.0, 0.86);
    torso.position.y = -0.18;
    addOutline(torso, 1.04);
    bodyGroup.add(torso);

    const belly = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.48, 8, 16), bellyMat);
    belly.scale.set(1.0, 1.0, 0.65);
    belly.position.set(0, -0.20, 0.19);
    bodyGroup.add(belly);

    // 2. 短锥尾 + 宽大后脚蹼
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.62, 12), furDarkMat);
    tail.rotation.z = 1.08;
    tail.position.set(0.52, -0.68, -0.12);
    addOutline(tail, 1.07);
    bodyGroup.add(tail);

    const flipperGeo = new THREE.SphereGeometry(0.22, 14, 10);
    flipperGeo.scale(1.25, 0.55, 0.72);
    [-1, 1].forEach((side) => {
        const flip = new THREE.Mesh(flipperGeo, furDarkMat);
        flip.position.set(side * 0.40, -0.74, 0.04);
        flip.rotation.z = side * -0.45;
        addOutline(flip, 1.07);
        bodyGroup.add(flip);
    });

    // 3. 大圆头 + 低位小圆耳 + 奶油圆脸 + 双胡须垫 + 黑褐鼻头 + 细胡须
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.58, 0.06);
    bodyGroup.add(headGroup);

    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.50, 22, 18), furMat);
    skull.scale.set(1.12, 0.94, 0.92);
    addOutline(skull, 1.045);
    headGroup.add(skull);

    // 低位小圆耳
    const earGeo = new THREE.SphereGeometry(0.12, 12, 10);
    [-1, 1].forEach((side) => {
        const ear = new THREE.Mesh(earGeo, furDarkMat);
        ear.position.set(side * 0.48, 0.25, -0.05);
        ear.scale.set(1.0, 1.0, 0.6);
        addOutline(ear, 1.09);
        headGroup.add(ear);
    });

    // 奶油浅色圆脸盘
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.43, 20, 16), creamMat);
    face.scale.set(1.10, 0.92, 0.65);
    face.position.set(0, -0.03, 0.19);
    headGroup.add(face);

    // 两片胖嘟嘟重叠胡须垫（muzzle pads）
    const padGeo = new THREE.SphereGeometry(0.17, 14, 12);
    [-1, 1].forEach((side) => {
        const pad = new THREE.Mesh(padGeo, muzzleMat);
        pad.scale.set(1.15, 0.85, 0.72);
        pad.position.set(side * 0.14, -0.11, 0.40);
        headGroup.add(pad);
    });

    // 标志性菱形圆润小鼻头
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.095, 14, 10), noseMat);
    nose.scale.set(1.25, 0.86, 0.72);
    nose.position.set(0, -0.02, 0.49);
    addOutline(nose, 1.12);
    headGroup.add(nose);

    // 睁眼组（等待态）
    const openEyesGroup = new THREE.Group();
    [-1, 1].forEach((side) => {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), eyeDarkMat);
        eye.position.set(side * 0.22, 0.10, 0.42);
        const hi = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), eyeHiMat);
        hi.position.set(side * 0.22 + 0.014, 0.118, 0.462);
        openEyesGroup.add(eye, hi);
    });
    headGroup.add(openEyesGroup);

    // 弯弯笑眼组（仰泳态）
    const happyEyesGroup = new THREE.Group();
    happyEyesGroup.visible = false;
    [-1, 1].forEach((side) => {
        const arc = new THREE.CatmullRomCurve3([
            new THREE.Vector3(side * 0.28, 0.08, 0.43),
            new THREE.Vector3(side * 0.22, 0.135, 0.45),
            new THREE.Vector3(side * 0.16, 0.08, 0.43),
        ]);
        const mesh = new THREE.Mesh(new THREE.TubeGeometry(arc, 10, 0.016, 6, false), eyeDarkMat);
        happyEyesGroup.add(mesh);
    });
    headGroup.add(happyEyesGroup);

    // 左右三根细胡须
    [-1, 1].forEach((side) => {
        const angles = [0.16, 0.0, -0.18];
        angles.forEach((ang, idx) => {
            const wCurve = new THREE.CatmullRomCurve3([
                new THREE.Vector3(side * 0.22, -0.09 - idx * 0.035, 0.45),
                new THREE.Vector3(side * 0.48, -0.08 + ang * 0.18 - idx * 0.04, 0.42),
                new THREE.Vector3(side * 0.66, -0.11 + ang * 0.30 - idx * 0.06, 0.36),
            ]);
            headGroup.add(new THREE.Mesh(new THREE.TubeGeometry(wCurve, 8, 0.009, 5, false), whiskerMat));
        });
    });

    // 4. 双前爪（等待态：左爪蹭脸+小水滴，右爪抱肚皮；仰泳态：双爪捧贝壳）
    const pawGeo = new THREE.CapsuleGeometry(0.11, 0.26, 6, 12);
    const leftPawPivot = new THREE.Group();
    leftPawPivot.position.set(-0.46, 0.22, 0.26);
    const leftPaw = new THREE.Mesh(pawGeo, furMat);
    leftPaw.rotation.z = -0.35;
    addOutline(leftPaw, 1.08);
    leftPawPivot.add(leftPaw);

    // 湿爪旁的小水滴（otter.svg 细节）
    const waterDrop = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), dropMat);
    waterDrop.scale.set(0.85, 1.35, 0.85);
    waterDrop.position.set(-0.14, 0.08, 0.08);
    leftPawPivot.add(waterDrop);
    bodyGroup.add(leftPawPivot);

    const rightPawPivot = new THREE.Group();
    rightPawPivot.position.set(0.42, -0.04, 0.32);
    const rightPaw = new THREE.Mesh(pawGeo, furMat);
    rightPaw.rotation.z = 1.15;
    addOutline(rightPaw, 1.08);
    rightPawPivot.add(rightPaw);
    bodyGroup.add(rightPawPivot);

    // 5. 3D 珠光转转贝壳（仰泳态捧在肚皮正中）
    const shellGroup = new THREE.Group();
    shellGroup.position.set(0, -0.08, 0.56);
    shellGroup.visible = false;

    const shellShape = new THREE.Shape();
    shellShape.moveTo(-0.08, -0.22);
    shellShape.bezierCurveTo(-0.26, -0.10, -0.34, 0.14, -0.20, 0.24);
    shellShape.quadraticCurveTo(0, 0.32, 0.20, 0.24);
    shellShape.bezierCurveTo(0.34, 0.14, 0.26, -0.10, 0.08, -0.22);
    shellShape.closePath();

    const shellGeo = new THREE.ExtrudeGeometry(shellShape, {
        depth: 0.08,
        bevelEnabled: true,
        bevelThickness: 0.04,
        bevelSize: 0.03,
        bevelSegments: 4,
    });
    shellGeo.translate(0, 0, -0.04);
    const shellMesh = new THREE.Mesh(shellGeo, shellMat);
    addOutline(shellMesh, 1.08);
    shellGroup.add(shellMesh);

    // 扇贝放射条纹
    [-0.14, 0, 0.14].forEach((rx) => {
        const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.008, 0.36, 6), shellRibMat);
        rib.position.set(rx * 0.65, 0.04, 0.07);
        rib.rotation.z = -rx * 1.4;
        shellGroup.add(rib);
    });
    bodyGroup.add(shellGroup);

    let speaking = false;
    let floating = false;
    let blinkTimer = 3.2;
    let blinkProg = 0;

    let actType: ToonActPrimitive | null = null;
    let actRemaining = 0;
    let actDuration = 0.7;

    return {
        root,
        setSpeaking(v: boolean) {
            speaking = v;
        },
        setFloating(v: boolean) {
            floating = v;
            openEyesGroup.visible = !v;
            happyEyesGroup.visible = v;
            shellGroup.visible = v;
            waterDrop.visible = !v;
        },
        playAct(primitive: ToonActPrimitive, durMs = 700) {
            actType = primitive;
            actDuration = Math.max(0.35, durMs / 1000);
            actRemaining = actDuration;
        },
        update(dt: number, elapsed: number) {
            let targetY = Math.sin(elapsed * 1.8) * 0.06;
            let targetBodyRotZ = floating ? Math.PI * 0.44 + Math.sin(elapsed * 1.1) * 0.04 : Math.sin(elapsed * 1.2) * 0.04;
            let targetHeadRotZ = floating ? -0.35 + Math.sin(elapsed * 1.4) * 0.05 : -0.08 + Math.sin(elapsed * 1.5) * 0.05;

            if (floating) {
                // 仰泳态双爪捧贝壳轻晃
                leftPawPivot.position.set(-0.30, -0.02, 0.46);
                leftPawPivot.rotation.z = 0.65 + Math.sin(elapsed * 2.2) * 0.06;
                rightPawPivot.position.set(0.30, -0.02, 0.46);
                rightPawPivot.rotation.z = -0.65 - Math.sin(elapsed * 2.2) * 0.06;
                shellGroup.rotation.z = Math.sin(elapsed * 2.4) * 0.14;
            } else {
                // 等待态湿爪轻蹭脸颊
                leftPawPivot.position.set(-0.44, 0.24 + Math.sin(elapsed * 2.6) * 0.04, 0.28);
                leftPawPivot.rotation.z = Math.sin(elapsed * 2.6) * 0.12;
                rightPawPivot.position.set(0.40, -0.04, 0.34);
                rightPawPivot.rotation.z = Math.sin(elapsed * 1.8) * 0.06;
            }

            if (speaking) {
                targetY += Math.sin(elapsed * 5.2) * 0.025;
                targetHeadRotZ += Math.sin(elapsed * 4.8) * 0.06;
            }

            if (actRemaining > 0 && actType) {
                actRemaining = Math.max(0, actRemaining - dt);
                const p = 1 - actRemaining / actDuration;
                const env = Math.sin(p * Math.PI);
                if (actType === 'head_tilt') targetHeadRotZ += env * 0.24;
                else if (actType === 'move_float') targetY += env * 0.16;
                else if (actType === 'hand_wave') leftPawPivot.rotation.z += env * 0.45;
                if (actRemaining <= 0) actType = null;
            }

            pivot.position.y += (targetY - pivot.position.y) * Math.min(1, dt * 6);
            bodyGroup.rotation.z += (targetBodyRotZ - bodyGroup.rotation.z) * Math.min(1, dt * 5);
            headGroup.rotation.z += (targetHeadRotZ - headGroup.rotation.z) * Math.min(1, dt * 6);

            if (!floating) {
                blinkTimer -= dt;
                if (blinkTimer <= 0 && blinkProg === 0) {
                    blinkProg = 0.001;
                    blinkTimer = 3.0 + Math.random() * 2.8;
                }
                if (blinkProg > 0) {
                    blinkProg += dt * 5.5;
                    if (blinkProg >= 1) {
                        blinkProg = 0;
                        openEyesGroup.scale.y = 1;
                    } else {
                        openEyesGroup.scale.y = Math.max(0.15, 1 - Math.sin(blinkProg * Math.PI) * 0.85);
                    }
                }
            }
        },
        dispose() {
            gradientMap.dispose();
            outlineMat.dispose();
            furMat.dispose();
            furDarkMat.dispose();
            bellyMat.dispose();
            creamMat.dispose();
            muzzleMat.dispose();
            noseMat.dispose();
            eyeDarkMat.dispose();
            eyeHiMat.dispose();
            whiskerMat.dispose();
            dropMat.dispose();
            shellMat.dispose();
            shellRibMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) {
                    (obj as THREE.Mesh).geometry.dispose();
                }
            });
        },
    };
}
