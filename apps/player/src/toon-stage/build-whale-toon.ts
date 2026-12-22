// Ch02 抹香鲸（Whale）三渲二（Toon Shading）程序化 3D 模型
// - 轮廓与叙事细节对齐 whale.svg 与 DESIGN.md，且在大屏/小屏放大下零穿模、零浮空黑线
// - 柔和嘴线、腹侧浅雾蓝过渡、手绘水彩波光、以及尾柄腹侧的长划痕（受伤态 / 伤愈态）均通过 1024×512 高清手绘贴图精准映射到鲸身表面
// - 彻底杜绝 3D 管线穿胸鳍（“黑胡子”）与 Z 轴穿模
import * as THREE from 'three';
import type { ToonActPrimitive } from './toon-dsl-bridge';

export interface WhaleToonActor {
    root: THREE.Group;
    setSpeaking(speaking: boolean): void;
    setHealed(healed: boolean): void;
    playAct(primitive: ToonActPrimitive, durMs?: number): void;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

/** 3 阶通透冷青蓝赛璐璐色带（对齐 DESIGN.md 15%~20% 明度差） */
function createWhaleToonGradient(): THREE.DataTexture {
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

/**
 * 在精确对应 whale.svg 坐标空间的 1024×512 画布上绘制抹香鲸皮肤贴图：
 * - uvBounds 记录了 bodyGeo 实际包围盒在 SVG 空间的范围，确保嘴线、呼吸孔、尾柄伤口 1:1 严丝合缝贴在正确解剖位置
 */
interface SvgUvBounds {
    minSvgX: number;
    maxSvgX: number;
    minSvgY: number;
    maxSvgY: number;
}

function createWhaleSkinTexture(bounds: SvgUvBounds, healed: boolean): THREE.CanvasTexture {
    const W = 1024;
    const H = 512;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    const toPxX = (svgX: number) => ((svgX - bounds.minSvgX) / (bounds.maxSvgX - bounds.minSvgX)) * W;
    // Canvas Y 向下，SVG Y 也向下，直接正映射（UV v=1 对应 minSvgY 顶部，v=0 对应 maxSvgY 底部）
    const toPxY = (svgY: number) => ((svgY - bounds.minSvgY) / (bounds.maxSvgY - bounds.minSvgY)) * H;

    // 1. 深海鲸蓝灰垂向柔和渐变（通透明快，呼应 DESIGN.md，无脏灰死黑）
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0.0, '#44667E');
    grad.addColorStop(0.48, '#587C95');
    grad.addColorStop(0.80, '#7297AF');
    grad.addColorStop(1.0, '#98BACF');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 2. 腹侧浅雾蓝柔光带（对照 whale.svg 腹部弧面）
    ctx.save();
    ctx.fillStyle = 'rgba(210, 232, 240, 0.16)';
    ctx.beginPath();
    ctx.moveTo(toPxX(22), toPxY(108));
    ctx.bezierCurveTo(toPxX(65), toPxY(133), toPxX(158), toPxY(142), toPxX(249), toPxY(121));
    ctx.bezierCurveTo(toPxX(201), toPxY(150), toPxX(94), toPxY(148), toPxX(34), toPxY(126));
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 3. 鲸背柔和日光水波笔触（极轻柔、不抢戏）
    ctx.save();
    ctx.strokeStyle = 'rgba(232, 245, 250, 0.16)';
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(toPxX(34), toPxY(60));
    ctx.quadraticCurveTo(toPxX(98), toPxY(49), toPxX(162), toPxY(55));
    ctx.stroke();

    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(232, 245, 250, 0.12)';
    ctx.beginPath();
    ctx.moveTo(toPxX(170), toPxY(56));
    ctx.quadraticCurveTo(toPxX(218), toPxY(58), toPxX(244), toPxY(66));
    ctx.stroke();
    ctx.restore();

    // 4. 柔和纤细的嘴缝线与呼吸孔（画在皮肤表面，纤细温润，绝不是粗黑胡子，也不会穿透胸鳍）
    ctx.save();
    ctx.strokeStyle = 'rgba(40, 51, 64, 0.58)';
    ctx.lineWidth = 5.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(toPxX(14), toPxY(112));
    ctx.bezierCurveTo(toPxX(46), toPxY(121), toPxX(78), toPxY(126), toPxX(106), toPxY(128));
    ctx.stroke();

    // 额头呼吸孔小弧线
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(toPxX(26), toPxY(55));
    ctx.quadraticCurveTo(toPxX(32), toPxY(53), toPxX(38), toPxY(55));
    ctx.stroke();
    ctx.restore();

    // 5. 核心叙事资产：1:1 复刻 whale.svg .wh-wound 尾巴底下的长划痕 / 伤愈浅疤
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (!healed) {
        // 5a. 受伤态（海底尖铁塔划的浅伤，无流血，多层次绘本质感，一眼清晰！）
        // 底层陶土灰褐柔边晕染带
        ctx.fillStyle = 'rgba(166, 134, 114, 0.55)';
        ctx.beginPath();
        ctx.moveTo(toPxX(246), toPxY(120.5));
        ctx.bezierCurveTo(toPxX(261), toPxY(116), toPxX(277), toPxY(109.5), toPxX(291), toPxY(103.5));
        ctx.bezierCurveTo(toPxX(296), toPxY(101.5), toPxX(300), toPxY(101.2), toPxX(303), toPxY(102.8));
        ctx.bezierCurveTo(toPxX(301), toPxY(106.0), toPxX(296), toPxY(107.2), toPxX(290), toPxY(109.0));
        ctx.bezierCurveTo(toPxX(277), toPxY(115.0), toPxX(262), toPxY(121.5), toPxX(247), toPxY(125.0));
        ctx.bezierCurveTo(toPxX(245), toPxY(123.2), toPxX(245), toPxY(121.6), toPxX(246), toPxY(120.5));
        ctx.closePath();
        ctx.fill();

        // 主长划痕（深陶土褐，清晰连贯直达尾柄关节）
        ctx.strokeStyle = 'rgba(92, 69, 57, 0.92)';
        ctx.lineWidth = 8.5;
        ctx.beginPath();
        ctx.moveTo(toPxX(247), toPxY(121.4));
        ctx.bezierCurveTo(toPxX(262), toPxY(116.8), toPxX(278), toPxY(109.8), toPxX(292), toPxY(103.8));
        ctx.bezierCurveTo(toPxX(296.5), toPxY(102.0), toPxX(300), toPxY(101.6), toPxX(302), toPxY(102.8));
        ctx.stroke();

        // 平行次级细划痕
        ctx.strokeStyle = 'rgba(112, 87, 74, 0.65)';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(toPxX(256), toPxY(123.5));
        ctx.bezierCurveTo(toPxX(270), toPxY(118.2), toPxX(284), toPxY(112.2), toPxX(296), toPxY(107.2));
        ctx.stroke();

        // 上缘浅色翻边高光（立体浅伤触感）
        ctx.strokeStyle = 'rgba(232, 212, 198, 0.72)';
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(toPxX(249), toPxY(118.6));
        ctx.bezierCurveTo(toPxX(264), toPxY(114.0), toPxX(280), toPxY(107.2), toPxX(294), toPxY(102.0));
        ctx.stroke();

        // 三道细短浅斜刻痕（呼应尖铁划过的绘本细节）
        ctx.strokeStyle = 'rgba(92, 69, 57, 0.62)';
        ctx.lineWidth = 3.2;
        const nicks: Array<[number, number, number, number]> = [
            [260, 117.2, 263.5, 120.8],
            [273, 113.0, 276.8, 116.8],
            [285, 107.4, 288.5, 110.8],
        ];
        for (const [x1, y1, x2, y2] of nicks) {
            ctx.beginPath();
            ctx.moveTo(toPxX(x1), toPxY(y1));
            ctx.lineTo(toPxX(x2), toPxY(y2));
            ctx.stroke();
        }
    } else {
        // 5b. 伤愈态（body.whale-healed）：平复后的温柔浅银白愈合疤痕 + 极轻柔鼠尾草薄荷舒缓光晕
        ctx.strokeStyle = 'rgba(94, 194, 157, 0.34)';
        ctx.lineWidth = 14;
        ctx.beginPath();
        ctx.moveTo(toPxX(250), toPxY(120.8));
        ctx.bezierCurveTo(toPxX(265), toPxY(116.0), toPxX(280), toPxY(109.5), toPxX(296), toPxY(103.5));
        ctx.stroke();

        ctx.strokeStyle = 'rgba(214, 232, 240, 0.80)';
        ctx.lineWidth = 5.5;
        ctx.beginPath();
        ctx.moveTo(toPxX(250), toPxY(120.8));
        ctx.bezierCurveTo(toPxX(265), toPxY(116.0), toPxX(280), toPxY(109.5), toPxX(296), toPxY(103.5));
        ctx.stroke();
    }
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
}

/**
 * 将 whale.svg 坐标系 (viewBox 0 0 340 200) 映射到 3D 世界坐标：
 * 中心点 (165, 98)，缩放因子 0.0148 → 总长约 5.0 单位、高约 1.65 单位
 */
const SVG_CX = 165;
const SVG_CY = 98;
const SVG_SCALE = 0.0148;
function sx(x: number): number {
    return (x - SVG_CX) * SVG_SCALE;
}
function sy(y: number): number {
    return (SVG_CY - y) * SVG_SCALE;
}

export function buildWhaleToonActor(): WhaleToonActor {
    const root = new THREE.Group();
    root.name = 'WhaleToonRoot';

    const gradientMap = createWhaleToonGradient();

    const outlineMat = new THREE.MeshBasicMaterial({
        color: 0x283340,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
    });

    const addOutline = (mesh: THREE.Mesh, thickness = 1.03) => {
        const o = new THREE.Mesh(mesh.geometry, outlineMat);
        o.scale.setScalar(thickness);
        mesh.add(o);
        return o;
    };

    const finMat = new THREE.MeshToonMaterial({ color: 0x4b6e85, gradientMap });
    const eyeDarkMat = new THREE.MeshBasicMaterial({ color: 0x1e2934 });
    const eyeHiMat = new THREE.MeshBasicMaterial({ color: 0xeaf4f8 });

    const pivot = new THREE.Group();
    pivot.rotation.y = 0.14;
    root.add(pivot);

    // 1. 抹香鲸主体（1:1 复刻 whale.svg 轮廓 + 顺滑收窄尾柄 + 饱满圆角 3D 倒角挤压）
    const bodyShape = new THREE.Shape();
    bodyShape.moveTo(sx(20), sy(58));
    bodyShape.bezierCurveTo(sx(40), sy(46), sx(80), sy(44), sx(120), sy(46));
    bodyShape.bezierCurveTo(sx(175), sy(48), sx(228), sy(52), sx(252), sy(61));
    // 背部双驼峰（dorsal hump + knuckles）
    bodyShape.bezierCurveTo(sx(256), sy(62), sx(258), sy(65), sx(260), sy(68));
    bodyShape.bezierCurveTo(sx(263), sy(64), sx(267), sy(66), sx(269), sy(72));
    // 顺滑收窄至尾柄，圆润尖收进尾鳍内部，绝无断尾切痕
    bodyShape.bezierCurveTo(sx(283), sy(83), sx(294), sy(91), sx(307), sy(96));
    bodyShape.quadraticCurveTo(sx(312), sy(98), sx(307), sy(101));
    bodyShape.bezierCurveTo(sx(295), sy(108), sx(283), sy(117), sx(264), sy(127));
    bodyShape.bezierCurveTo(sx(216), sy(145), sx(150), sy(148), sx(100), sy(140));
    bodyShape.lineTo(sx(34), sy(128));
    // 方正饱满的抹香鲸钝额头
    bodyShape.bezierCurveTo(sx(18), sy(122), sx(10), sy(108), sx(9), sy(92));
    bodyShape.bezierCurveTo(sx(8), sy(76), sx(12), sy(64), sx(20), sy(58));

    const bodyDepth = 0.34;
    const bodyBevel = 0.24;
    const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
        depth: bodyDepth,
        bevelEnabled: true,
        bevelThickness: bodyBevel,
        bevelSize: 0.09,
        bevelSegments: 8,
        curveSegments: 28,
    });
    bodyGeo.translate(0, 0, -bodyDepth / 2);
    bodyGeo.computeBoundingBox();
    const bb = bodyGeo.boundingBox!;
    const posAttr = bodyGeo.attributes.position;
    const uvAttr = bodyGeo.attributes.uv;
    const spanX = Math.max(0.001, bb.max.x - bb.min.x);
    const spanY = Math.max(0.001, bb.max.y - bb.min.y);
    for (let i = 0; i < posAttr.count; i++) {
        const u = (posAttr.getX(i) - bb.min.x) / spanX;
        const v = (posAttr.getY(i) - bb.min.y) / spanY;
        uvAttr.setXY(i, u, v);
    }
    uvAttr.needsUpdate = true;

    // 精确反推 bodyGeo 包围盒在 SVG 空间的起止坐标，供贴图 1:1 精准绘制嘴线与伤口
    const uvBounds: SvgUvBounds = {
        minSvgX: bb.min.x / SVG_SCALE + SVG_CX,
        maxSvgX: bb.max.x / SVG_SCALE + SVG_CX,
        minSvgY: SVG_CY - bb.max.y / SVG_SCALE,
        maxSvgY: SVG_CY - bb.min.y / SVG_SCALE,
    };

    const skinWoundedTex = createWhaleSkinTexture(uvBounds, false);
    const skinHealedTex = createWhaleSkinTexture(uvBounds, true);

    const bodyMat = new THREE.MeshToonMaterial({
        color: 0xffffff,
        map: skinWoundedTex,
        gradientMap,
    });

    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    addOutline(bodyMesh, 1.022);
    pivot.add(bodyMesh);

    const surfaceZ = bodyDepth / 2 + bodyBevel;

    // 2. 沉静深邃的鲸眼（位于额头靠下、嘴角上方，对照 whale.svg cx=52, cy=103）
    const eyePivot = new THREE.Group();
    eyePivot.position.set(sx(52), sy(103), surfaceZ + 0.014);
    const eyeBall = new THREE.Mesh(new THREE.SphereGeometry(0.078, 16, 12), eyeDarkMat);
    eyeBall.scale.set(1, 1, 0.42);
    const eyeSpec = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), eyeHiMat);
    eyeSpec.position.set(0.022, 0.024, 0.032);
    eyePivot.add(eyeBall, eyeSpec);
    pivot.add(eyePivot);

    // 3. 立体胸鳍（对照 whale.svg，自然贴在腹侧下方，绝不与嘴线穿插）
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.bezierCurveTo(-0.08, -0.22, -0.24, -0.36, -0.44, -0.44);
    finShape.bezierCurveTo(-0.26, -0.22, -0.18, -0.08, -0.14, 0.04);
    finShape.closePath();

    const finGeo = new THREE.ExtrudeGeometry(finShape, {
        depth: 0.06,
        bevelEnabled: true,
        bevelThickness: 0.038,
        bevelSize: 0.028,
        bevelSegments: 4,
    });
    finGeo.translate(0, 0, -0.03);

    const finPivot = new THREE.Group();
    finPivot.position.set(sx(116), sy(128), surfaceZ * 0.88);
    const finMesh = new THREE.Mesh(finGeo, finMat);
    finMesh.rotation.y = -0.16;
    addOutline(finMesh, 1.07);
    finPivot.add(finMesh);
    pivot.add(finPivot);

    const farFinPivot = new THREE.Group();
    farFinPivot.position.set(sx(112), sy(132), -surfaceZ * 0.78);
    const farFinMesh = new THREE.Mesh(finGeo, finMat);
    farFinMesh.scale.setScalar(0.86);
    farFinMesh.rotation.y = 0.24;
    addOutline(farFinMesh, 1.07);
    farFinPivot.add(farFinMesh);
    pivot.add(farFinPivot);

    // 4. 宽大有力的燕尾鳍（根部平滑嵌入尾柄内部，浑然一体绝无断尾切痕）
    const tailPivot = new THREE.Group();
    tailPivot.position.set(sx(298), sy(98.5), 0);

    const tx = (x: number) => (x - 298) * SVG_SCALE;
    const ty = (y: number) => (98.5 - y) * SVG_SCALE;

    const tailShape = new THREE.Shape();
    tailShape.moveTo(tx(292), ty(93));
    tailShape.quadraticCurveTo(tx(305), ty(88), tx(335), ty(65));
    tailShape.bezierCurveTo(tx(342), ty(61), tx(344), ty(68), tx(339), ty(76));
    tailShape.bezierCurveTo(tx(332), ty(89), tx(324), ty(95), tx(318), ty(99));
    tailShape.bezierCurveTo(tx(324), ty(105), tx(333), ty(115), tx(338), ty(124));
    tailShape.bezierCurveTo(tx(341), ty(130), tx(337), ty(133), tx(331), ty(128));
    tailShape.quadraticCurveTo(tx(305), ty(108), tx(292), ty(104));
    tailShape.closePath();

    const tailGeo = new THREE.ExtrudeGeometry(tailShape, {
        depth: 0.12,
        bevelEnabled: true,
        bevelThickness: 0.065,
        bevelSize: 0.04,
        bevelSegments: 5,
    });
    tailGeo.translate(0, 0, -0.06);
    const tailMesh = new THREE.Mesh(tailGeo, finMat);
    addOutline(tailMesh, 1.05);
    tailPivot.add(tailMesh);
    pivot.add(tailPivot);

    let speaking = false;
    let isHealed = false;
    let blinkTimer = 3.8;
    let blinkProgress = 0;

    let actType: ToonActPrimitive | null = null;
    let actRemaining = 0;
    let actDuration = 0.8;

    return {
        root,
        setSpeaking(v: boolean) {
            speaking = v;
        },
        setHealed(healed: boolean) {
            if (isHealed === healed) return;
            isHealed = healed;
            bodyMat.map = healed ? skinHealedTex : skinWoundedTex;
            bodyMat.needsUpdate = true;
        },
        playAct(primitive: ToonActPrimitive, durMs = 900) {
            if (primitive === 'nod_gentle' || primitive === 'move_float' || primitive === 'lamp_glow') {
                actType = primitive;
                actDuration = Math.max(0.4, durMs / 1000);
                actRemaining = actDuration;
            }
        },
        update(dt: number, elapsed: number) {
            let targetY = Math.sin(elapsed * 0.72) * 0.065;
            let targetRotZ = Math.sin(elapsed * 0.55) * 0.025;
            let targetRotY = 0.14 + Math.sin(elapsed * 0.35) * 0.03;

            tailPivot.rotation.z = Math.sin(elapsed * 1.85) * 0.08;
            tailPivot.rotation.y = Math.sin(elapsed * 1.2) * 0.08;
            finPivot.rotation.z = Math.sin(elapsed * 1.5) * 0.13;
            farFinPivot.rotation.z = -Math.sin(elapsed * 1.5) * 0.09;

            if (speaking) {
                targetY += Math.sin(elapsed * 2.2) * 0.025;
                targetRotZ += Math.sin(elapsed * 2.0) * 0.016;
            }

            if (actRemaining > 0 && actType) {
                actRemaining = Math.max(0, actRemaining - dt);
                const p = 1 - actRemaining / actDuration;
                const env = Math.sin(p * Math.PI);
                if (actType === 'nod_gentle') {
                    targetRotZ += env * 0.09;
                } else if (actType === 'move_float') {
                    targetY += env * 0.16;
                    tailPivot.rotation.z += Math.sin(p * Math.PI * 2) * 0.12;
                }
                if (actRemaining <= 0) actType = null;
            }

            pivot.position.y += (targetY - pivot.position.y) * Math.min(1, dt * 4);
            pivot.rotation.z += (targetRotZ - pivot.rotation.z) * Math.min(1, dt * 4);
            pivot.rotation.y += (targetRotY - pivot.rotation.y) * Math.min(1, dt * 4);

            blinkTimer -= dt;
            if (blinkTimer <= 0 && blinkProgress === 0) {
                blinkProgress = 0.001;
                blinkTimer = 4.2 + Math.random() * 3.5;
            }
            if (blinkProgress > 0) {
                blinkProgress += dt * 4.5;
                if (blinkProgress >= 1) {
                    blinkProgress = 0;
                    eyePivot.scale.y = 1;
                } else {
                    eyePivot.scale.y = Math.max(0.14, 1 - Math.sin(blinkProgress * Math.PI) * 0.88);
                }
            }
        },
        dispose() {
            gradientMap.dispose();
            skinWoundedTex.dispose();
            skinHealedTex.dispose();
            outlineMat.dispose();
            bodyMat.dispose();
            finMat.dispose();
            eyeDarkMat.dispose();
            eyeHiMat.dispose();
            root.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) {
                    (obj as THREE.Mesh).geometry.dispose();
                }
            });
        },
    };
}
