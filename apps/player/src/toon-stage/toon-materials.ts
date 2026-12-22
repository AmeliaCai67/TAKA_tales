// 3.0 三渲二（Toon Shading）材质工厂、手绘墨线描边与涂色 CanvasTexture 烘焙
import * as THREE from 'three';
import { SHELL_PALETTE, MAX_MARK_GROUPS, type TakaLook } from '../taka-look';

/** 柔和深海蓝灰/炭灰手绘墨线色（拒绝纯黑矢量框） */
export const TOON_INK_COLOR = 0x283340;

let cachedGradientMap: THREE.DataTexture | null = null;

/**
 * 3 阶通透赛璐璐渐变贴图（NearestFilter 无插值）：
 * 暗部偏冷青蓝通透阴影，不压成灰褐色，对齐油画棒海底背景的明快浓度。
 */
export function getWarmToonGradientMap(): THREE.DataTexture {
    if (cachedGradientMap) return cachedGradientMap;
    const data = new Uint8Array([
        190, 214, 232, 255, // 冷青蓝通透暗阶（不发灰发褐）
        228, 238, 244, 255, // 明快中阶
        255, 253, 246, 255, // 暖纸亮阶
    ]);
    const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    cachedGradientMap = tex;
    return tex;
}

export interface ToonMatOptions {
    emissive?: number;
    emissiveIntensity?: number;
    side?: THREE.Side;
    transparent?: boolean;
    opacity?: number;
    map?: THREE.Texture | null;
}

export function createToonMaterial(color: number, opts: ToonMatOptions = {}): THREE.MeshToonMaterial {
    return new THREE.MeshToonMaterial({
        color,
        gradientMap: getWarmToonGradientMap(),
        emissive: opts.emissive !== undefined ? new THREE.Color(opts.emissive) : undefined,
        emissiveIntensity: opts.emissiveIntensity ?? 1,
        side: opts.side ?? THREE.FrontSide,
        transparent: opts.transparent ?? false,
        opacity: opts.opacity ?? 1,
        map: opts.map ?? null,
    });
}

let cachedOutlineMat: THREE.MeshBasicMaterial | null = null;

export function getToonOutlineMaterial(): THREE.MeshBasicMaterial {
    if (cachedOutlineMat) return cachedOutlineMat;
    cachedOutlineMat = new THREE.MeshBasicMaterial({
        color: TOON_INK_COLOR,
        transparent: true,
        opacity: 0.85,
        side: THREE.BackSide,
    });
    return cachedOutlineMat;
}

/**
 * 为指定 Mesh 添加反面外扩（BackSide）手绘炭灰描边。
 * scaleX/Y/Z 允许对非正方体按各轴近似均匀外扩，避免扁盒描边粗细不均。
 */
export function addToonOutline(
    target: THREE.Mesh,
    scale: number | [number, number, number] = 1.045,
): THREE.Mesh {
    const outline = new THREE.Mesh(target.geometry, getToonOutlineMaterial());
    if (Array.isArray(scale)) {
        outline.scale.set(scale[0], scale[1], scale[2]);
    } else {
        outline.scale.setScalar(scale);
    }
    outline.renderOrder = -1;
    target.add(outline);
    return outline;
}

/** 生成柔和径向发光 Sprite（用于塔卡/小钉眼部暖光） */
export function createGlowSprite(hexColor: string, size: number): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    if (ctx) {
        const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
        g.addColorStop(0, hexColor + 'b0');
        g.addColorStop(0.45, hexColor + '44');
        g.addColorStop(1, hexColor + '00');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: tex,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            opacity: 0.42,
        }),
    );
    sprite.scale.set(size, size, 1);
    return sprite;
}

/** 解析涂色外壳对应的明快油画棒三渲二主机身色 */
export function resolveTakaShellHex(look: TakaLook): number {
    if (look.shellColor === 'original') return 0xa5c4d9; // 清亮天青蓝铁皮，干净不发闷
    const p = SHELL_PALETTE[look.shellColor];
    if (!p) return 0xa5c4d9;
    return new THREE.Color(p.mid).getHex();
}

/**
 * 将 TakaLook（底色 + 最多 24 组涂鸦笔触）烘焙到离线 CanvasTexture，
 * 供 3D 塔卡正面机身面板实时穿戴。
 */
export function paintTakaLookCanvas(canvas: HTMLCanvasElement, look: TakaLook): void {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    // 1. 底色渐变（明快温润油画棒原色）
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (look.shellColor === 'original') {
        grad.addColorStop(0, '#cde0ec');
        grad.addColorStop(0.55, '#a5c4d9');
        grad.addColorStop(1, '#7fa6c2');
    } else {
        const p = SHELL_PALETTE[look.shellColor]!;
        grad.addColorStop(0, p.top);
        grad.addColorStop(0.55, p.mid);
        grad.addColorStop(1, p.bottom);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 2. 轻量水彩纸感细微笔触斑块（增加绘本手绘温度）
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = '#fff9ec';
    ctx.beginPath();
    ctx.ellipse(w * 0.28, h * 0.22, w * 0.34, h * 0.22, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2d3b46';
    ctx.beginPath();
    ctx.ellipse(w * 0.78, h * 0.84, w * 0.32, h * 0.2, 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 3. 孩子在暖纸画室喷绘/涂鸦的 marks（与 taka-look.ts 确定性伪随机一致）
    const marks = look.marks.slice(0, MAX_MARK_GROUPS);
    for (const mark of marks) {
        const cx = mark.x * w;
        const cy = mark.y * h;
        const fill = SHELL_PALETTE[mark.color]?.spray ?? '#fff6cc';

        let seed = (Math.round(mark.x * 10000 + mark.y * 20000 + mark.rotation * 100) >>> 0) || 1;
        const random = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((mark.rotation * Math.PI) / 180);
        ctx.fillStyle = fill;

        const scaleUnit = w / 100; // 对齐 2D SHELL_RECT.w = 100 的视觉比例
        for (let i = 0; i < 4; i++) {
            const ox = (random() - 0.5) * 6 * scaleUnit;
            const oy = (random() - 0.5) * 6 * scaleUnit;
            const radius = (1.5 + random() * 2.5) * scaleUnit;
            ctx.globalAlpha = 0.72 + random() * 0.26;

            ctx.save();
            ctx.translate(ox, oy);
            if (mark.shape === 'dot') {
                ctx.beginPath();
                ctx.arc(0, 0, radius, 0, Math.PI * 2);
                ctx.fill();
            } else if (mark.shape === 'star') {
                ctx.beginPath();
                for (let pt = 0; pt < 10; pt++) {
                    const angle = (Math.PI / 5) * pt - Math.PI / 2;
                    const r = pt % 2 === 0 ? radius * 1.45 : radius * 0.72;
                    const px = Math.cos(angle) * r;
                    const py = Math.sin(angle) * r;
                    if (pt === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
                ctx.closePath();
                ctx.fill();
            } else {
                const rw = radius * 2.8;
                const rh = radius;
                const rr = radius / 2;
                ctx.beginPath();
                ctx.roundRect(-rw / 2, -rh / 2, rw, rh, rr);
                ctx.fill();
            }
            ctx.restore();
        }
        ctx.restore();
    }
}
