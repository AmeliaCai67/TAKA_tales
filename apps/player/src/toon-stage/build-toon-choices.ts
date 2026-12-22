// 3.0 Step 2：3D 三渲二可交互场景道具 + 塔卡头顶扇形思考泡泡徽章工厂
// 所有道具均使用 MeshToonMaterial + 粗深炭灰 BackSide 描边 + 缓慢水波呼吸与微光提示。
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
    addToonOutline,
    createGlowSprite,
    createToonMaterial,
} from './toon-materials';
import type { ToonChoiceItem } from './toon-choice-bus';

export type PropArchetype =
    | 'light-beam'
    | 'coral-branch'
    | 'green-lamp'
    | 'old-screen'
    | 'closed-door'
    | 'rivet-target'
    | 'thought-bubble';

export interface ToonChoiceNode {
    item: ToonChoiceItem;
    archetype: PropArchetype;
    root: THREE.Group;
    hitTargets: THREE.Object3D[];
    baseScale: number;
    phase: number;
    hovered: boolean;
    /** TTS 正在朗读该选项时为 true：点亮暖琥珀金光晕 + 放大微跳 */
    spoken: boolean;
    clickedAt: number;
    update(dt: number, elapsed: number): void;
    dispose(): void;
}

/** 根据选项的 actor / icon / label 语义自动匹配 3D 场景道具或思考泡泡 */
export function resolveChoiceArchetype(item: ToonChoiceItem): PropArchetype {
    const actor = (item.actor ?? '').toLowerCase();
    const icon = (item.icon ?? '').toLowerCase();
    const label = item.label.toLowerCase();

    if (actor.includes('rivet')) return 'rivet-target';
    if (item.kind === 'prop') {
        if (actor === 'sun' || actor === 'light' || icon.includes('swim-up') || icon.includes('sun') || /上去|游上去|海面|光/.test(label)) {
            return 'light-beam';
        }
        if (actor.includes('coral') || icon.includes('coral') || /珊瑚/.test(label)) {
            return 'coral-branch';
        }
        if (actor === 'green' || icon.includes('green') || /绿灯/.test(label)) {
            return 'green-lamp';
        }
        if (actor === 'screen' || icon.includes('screen') || /屏幕/.test(label)) {
            return 'old-screen';
        }
        if (actor === 'door' || icon.includes('door') || /门/.test(label)) {
            return 'closed-door';
        }
    }
    return 'thought-bubble';
}

/** 从根元素实时读取当前亮色主题 CSS 变量（warm / eyecare），保证 3D 选项泡泡与 UI 卡片同色系联动 */
function readChoiceThemeTokens() {
    const isEyecare = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'eyecare';
    const st = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
    const pick = (name: string, fallback: string) => st?.getPropertyValue(name).trim() || fallback;
    return {
        optionBg: pick('--option-bg', isEyecare ? '#EEF4EB' : '#FAF6E8'),
        textPrimary: pick('--text-primary', isEyecare ? '#24332C' : '#283340'),
        accentColor: pick('--accent-color', isEyecare ? '#3F7A54' : '#C47B24'),
        borderColor: pick('--border-color', isEyecare ? 'rgba(36, 51, 44, 0.15)' : 'rgba(40, 51, 64, 0.16)'),
    };
}

/** 泡泡短标签：中文最多 6 字；拉丁文整词保留（≤20 字符），更长的词组加省略号——EN「Keep listening」不再被砍成「Keep l」 */
function compactChoiceLabel(label: string): string {
    const base = label.replace(/[（(].*[）)]/g, '').replace(/\s+/g, ' ').trim();
    if (!base) return '';
    if (/[^\x00-\xff]/.test(base)) return base.slice(0, 6);
    if (base.length <= 20) return base;
    const words = base.split(' ');
    let out = words[0];
    for (let i = 1; i < words.length; i += 1) {
        if ((`${out} ${words[i]}`).length > 20) return `${out} …`;
        out += ` ${words[i]}`;
    }
    return out;
}

/** 按实测宽度缩字号绘制；气泡是圆纸牌，英文长标签靠缩字号而不是挤压变形 */
function drawFittedLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, startSize = 34): void {
    const family = '"PingFang SC", "Hiragino Maru Gothic ProN", "Yuanti SC", sans-serif';
    let size = startSize;
    for (; size > 20; size -= 1.5) {
        ctx.font = `700 ${size}px ${family}`;
        if (ctx.measureText(text).width <= max) break;
    }
    ctx.font = `700 ${size}px ${family}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y, max);
}

/** 在水彩圆纸牌上绘制简明手绘图标 + 清晰短词，统一绑定 --option-bg / --accent-color / --text-primary */
function createBadgeCanvasTexture(
    label: string,
    icon: string,
    _toneIndex: number,
    compact = false,
): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    if (ctx) {
        const theme = readChoiceThemeTokens();
        const pal = {
            bg: theme.optionBg,
            ring: theme.accentColor,
            icon: theme.accentColor,
            ink: theme.textPrimary,
        };

        ctx.clearRect(0, 0, 256, 256);

        // 暖纸 / 深海护眼圆底
        ctx.beginPath();
        ctx.arc(128, 128, 118, 0, Math.PI * 2);
        ctx.fillStyle = pal.bg;
        ctx.fill();
        ctx.lineWidth = 8;
        ctx.strokeStyle = pal.ring;
        ctx.stroke();

        // 内部细边圈（消费 --border-color）
        ctx.beginPath();
        ctx.arc(128, 128, 108, 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = theme.borderColor;
        ctx.stroke();

        // 绘制简明手绘图标
        const iconY = compact ? 104 : 96;
        ctx.save();
        ctx.translate(128, iconY);
        ctx.strokeStyle = pal.icon;
        ctx.fillStyle = pal.icon;
        ctx.lineWidth = 9;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const key = `${icon} ${label}`.toLowerCase();
        if (/ear|接着|继续听|听/.test(key)) {
            // 小耳朵/声波图标
            ctx.beginPath();
            ctx.arc(-8, 0, 26, -Math.PI * 0.75, Math.PI * 0.55);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(12, 0, 14, -Math.PI * 0.4, Math.PI * 0.4);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(24, 0, 28, -Math.PI * 0.35, Math.PI * 0.35);
            ctx.stroke();
        } else if (/book|star|开始|从头|重新/.test(key)) {
            // 小星星/开篇图标
            ctx.beginPath();
            for (let i = 0; i < 10; i++) {
                const a = (Math.PI / 5) * i - Math.PI / 2;
                const r = i % 2 === 0 ? 34 : 16;
                const x = Math.cos(a) * r;
                const y = Math.sin(a) * r;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.fill();
        } else if (/photo|照片/.test(key)) {
            // 相框图标
            ctx.strokeRect(-32, -24, 64, 48);
            ctx.beginPath();
            ctx.arc(-12, -8, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(-26, 18);
            ctx.lineTo(-4, -2);
            ctx.lineTo(12, 10);
            ctx.lineTo(26, -4);
            ctx.stroke();
        } else if (/rivet|gear|铆钉|造/.test(key)) {
            // 铆钉/齿轮图标
            ctx.beginPath();
            ctx.moveTo(-26, -18);
            ctx.lineTo(26, -18);
            ctx.moveTo(0, -18);
            ctx.lineTo(0, 28);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(0, -18, 12, Math.PI, 0);
            ctx.fill();
        } else if (/battery|tired|累|电/.test(key)) {
            // 小电池图标
            ctx.strokeRect(-32, -18, 56, 36);
            ctx.fillRect(24, -8, 10, 16);
            ctx.fillRect(-24, -10, 20, 20);
        } else if (/wind|风/.test(key)) {
            // 三道微风波纹
            ctx.beginPath();
            ctx.moveTo(-34, -12); ctx.quadraticCurveTo(0, -24, 24, -10);
            ctx.moveTo(-30, 4);   ctx.quadraticCurveTo(6, -6, 34, 6);
            ctx.moveTo(-22, 20);  ctx.quadraticCurveTo(2, 12, 22, 20);
            ctx.stroke();
        } else if (/moon|月/.test(key)) {
            ctx.beginPath();
            ctx.arc(4, 0, 28, 0.5, Math.PI * 1.85);
            ctx.stroke();
        } else if (/coral|珊瑚/.test(key)) {
            ctx.beginPath();
            ctx.moveTo(0, 26); ctx.lineTo(0, -24);
            ctx.moveTo(0, 4); ctx.lineTo(-22, -14);
            ctx.moveTo(0, -4); ctx.lineTo(22, -18);
            ctx.stroke();
        } else if (/swim|sun|光|上去/.test(key)) {
            ctx.beginPath();
            ctx.moveTo(0, 26); ctx.lineTo(0, -24);
            ctx.moveTo(-18, -6); ctx.lineTo(0, -24); ctx.lineTo(18, -6);
            ctx.stroke();
        } else {
            // 通用温和对话泡泡图标
            ctx.beginPath();
            ctx.arc(0, -2, 26, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(-9, -2, 4, 0, Math.PI * 2);
            ctx.arc(0, -2, 4, 0, Math.PI * 2);
            ctx.arc(9, -2, 4, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();

        // 底部清晰短标签（中文 ≤6 字；英文整词 + 缩字号，防溢出）
        ctx.fillStyle = pal.ink;
        drawFittedLabel(ctx, compactChoiceLabel(label), 128, 178, 196);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

/** 为场景道具生成极简水彩小名牌 Sprite，随 warm / night 主题 CSS 变量实时换肤 */
function createPropLabelSprite(label: string): THREE.Sprite {
    const theme = readChoiceThemeTokens();
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 84;
    const ctx = c.getContext('2d');
    if (ctx) {
        ctx.clearRect(0, 0, 256, 84);
        ctx.fillStyle = theme.optionBg;
        ctx.strokeStyle = theme.accentColor;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.roundRect(14, 10, 228, 64, 30);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = theme.textPrimary;
        drawFittedLabel(ctx, compactChoiceLabel(label), 128, 43, 200, 32);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: tex,
            transparent: true,
            depthWrite: false,
        }),
    );
    sprite.scale.set(1.25, 0.41, 1);
    return sprite;
}

/** 构造透明点击热区球，扩大儿童手指点击宽容度 */
function createHitSphere(radius: number): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
    });
    return new THREE.Mesh(new THREE.SphereGeometry(radius, 10, 10), mat);
}

/** 1. 海面暖光柱（Ch01「游上去看看」） */
function buildLightBeamProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();

    // 斜垂明快暖阳鹅黄光柱
    const outerCone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.72, 2.5, 20, 1, true),
        new THREE.MeshBasicMaterial({
            color: 0xffe680,
            transparent: true,
            opacity: 0.32,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
    );
    outerCone.rotation.z = -0.18;
    group.add(outerCone);

    const innerCone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.34, 2.3, 16, 1, true),
        new THREE.MeshBasicMaterial({
            color: 0xfff8d4,
            transparent: true,
            opacity: 0.48,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        }),
    );
    innerCone.rotation.z = -0.18;
    group.add(innerCone);

    // 顶部三渲二鹅黄暖阳圆球（带柔和炭灰描边）
    const sunOrb = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 20, 20),
        createToonMaterial(0xffd24c, { emissive: 0xf5a623, emissiveIntensity: 0.58 }),
    );
    sunOrb.position.set(0.2, 0.96, 0.05);
    addToonOutline(sunOrb, 1.12);
    group.add(sunOrb);

    // 漂浮星尘粒子
    const speckMat = new THREE.MeshBasicMaterial({ color: 0xfff8d4 });
    const speckGeo = new THREE.SphereGeometry(0.045, 8, 8);
    for (const [sx, sy, sz] of [[-0.14, 0.25, 0.12], [0.18, -0.18, 0.14], [-0.08, -0.58, 0.1]] as const) {
        const sp = new THREE.Mesh(speckGeo, speckMat);
        sp.position.set(sx, sy, sz);
        group.add(sp);
    }

    const glow = createGlowSprite('#ffd24c', 2.3);
    glow.position.set(0.1, 0.65, 0.1);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, -0.85, 0.25);
    group.add(tag);

    const hit = createHitSphere(0.95);
    hit.position.set(0, 0.1, 0);
    group.add(hit);

    return { group, glow, hit: [hit, sunOrb] };
}

/** 2. 柔化有机 3D 分支珊瑚（无灰底座，圆润胶囊体 + 球头自然从底部生长，暖珊瑚橘粉） */
function buildCoralBranchProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const coralMat = createToonMaterial(0xff846e, { emissive: 0xe85a45, emissiveIntensity: 0.18 });
    const coralLightMat = createToonMaterial(0xffa48c, { emissive: 0xf07860, emissiveIntensity: 0.22 });
    const budMat = createToonMaterial(0xffd27d, { emissive: 0xffb347, emissiveIntensity: 0.45 });

    // 圆润胶囊分支：[x, y, z, radius, length, rotZ, rotX, useLight]
    const capsules: [number, number, number, number, number, number, number, boolean][] = [
        [0, -0.10, 0, 0.115, 0.52, 0.04, 0.05, false],
        [-0.22, 0.06, 0.05, 0.092, 0.44, 0.52, -0.08, false],
        [0.23, 0.02, -0.04, 0.095, 0.46, -0.48, 0.08, false],
        [-0.36, 0.32, 0.08, 0.074, 0.28, 0.78, -0.05, true],
        [0.36, 0.28, 0.04, 0.076, 0.30, -0.72, 0.06, true],
        [-0.04, 0.34, 0.06, 0.080, 0.26, -0.16, 0.12, true],
    ];
    const hitMeshes: THREE.Object3D[] = [];
    for (const [bx, by, bz, rad, len, rz, rx, useLight] of capsules) {
        const cap = new THREE.Mesh(
            new THREE.CapsuleGeometry(rad, len, 8, 14),
            useLight ? coralLightMat : coralMat,
        );
        cap.position.set(bx, by, bz);
        cap.rotation.set(rx, 0, rz);
        addToonOutline(cap, [1.14, 1.07, 1.14]);
        group.add(cap);
        hitMeshes.push(cap);

        // 圆润球头芽孢
        const halfSpan = len / 2 + rad * 0.75;
        const bud = new THREE.Mesh(new THREE.SphereGeometry(rad * 0.92, 12, 12), budMat);
        bud.position.set(
            bx - Math.sin(rz) * halfSpan,
            by + Math.cos(rz) * halfSpan,
            bz,
        );
        addToonOutline(bud, 1.15);
        group.add(bud);
    }

    // 底部柔和有机珊瑚根团（替代生硬灰底座，自然贴合海底）
    for (const [rx, ry, rz, rr] of [[-0.14, -0.44, 0.04, 0.15], [0.12, -0.46, -0.02, 0.14], [0, -0.42, 0.08, 0.16]] as const) {
        const rootBulb = new THREE.Mesh(new THREE.SphereGeometry(rr, 12, 12), coralMat);
        rootBulb.scale.set(1.15, 0.75, 1.0);
        rootBulb.position.set(rx, ry, rz);
        addToonOutline(rootBulb, 1.12);
        group.add(rootBulb);
    }

    const glow = createGlowSprite('#ff9c82', 2.0);
    glow.position.set(0, 0.14, 0.16);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, -0.82, 0.25);
    group.add(tag);

    const hit = createHitSphere(0.86);
    hit.position.set(0, 0.04, 0);
    group.add(hit);
    hitMeshes.push(hit);

    return { group, glow, hit: hitMeshes };
}

/** 3. 闪烁绿灯（Ch03） */
function buildGreenLampProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.24, 14), createToonMaterial(0x6e7e8c));
    base.position.y = -0.34;
    addToonOutline(base, [1.1, 1.14, 1.1]);
    group.add(base);

    const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 18, 18),
        createToonMaterial(0x45cc8a, { emissive: 0x29b06e, emissiveIntensity: 0.68 }),
    );
    dome.position.y = 0.04;
    addToonOutline(dome, 1.1);
    group.add(dome);

    const glow = createGlowSprite('#45cc8a', 1.8);
    glow.position.set(0, 0.06, 0.15);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, -0.78, 0.25);
    group.add(tag);

    const hit = createHitSphere(0.75);
    group.add(hit);
    return { group, glow, hit: [hit, dome] };
}

/** 4. 旧监控屏幕（Ch03） */
function buildOldScreenProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const frame = new THREE.Mesh(new RoundedBoxGeometry(0.88, 0.68, 0.42, 3, 0.06), createToonMaterial(0x7d8e9c));
    addToonOutline(frame, [1.06, 1.08, 1.08]);
    group.add(frame);

    const screen = new THREE.Mesh(
        new RoundedBoxGeometry(0.70, 0.48, 0.04, 2, 0.03),
        createToonMaterial(0x8dbdb2, { emissive: 0x6ea094, emissiveIntensity: 0.42 }),
    );
    screen.position.z = 0.21;
    group.add(screen);

    const glow = createGlowSprite('#8dbdb2', 1.6);
    glow.position.set(0, 0, 0.28);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, -0.68, 0.25);
    group.add(tag);

    const hit = createHitSphere(0.78);
    group.add(hit);
    return { group, glow, hit: [hit, frame] };
}

/** 5. 关着的铁门（Ch03） */
function buildClosedDoorProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const door = new THREE.Mesh(new RoundedBoxGeometry(0.76, 1.08, 0.16, 3, 0.06), createToonMaterial(0x8fa2b0));
    addToonOutline(door, [1.06, 1.04, 1.18]);
    group.add(door);

    const porthole = new THREE.Mesh(
        new THREE.TorusGeometry(0.16, 0.035, 8, 20),
        createToonMaterial(0x5b6a78),
    );
    porthole.position.set(0, 0.24, 0.09);
    group.add(porthole);

    const wheel = new THREE.Mesh(
        new THREE.TorusGeometry(0.12, 0.025, 8, 18),
        createToonMaterial(0xd9b87a),
    );
    wheel.position.set(0.16, -0.1, 0.11);
    group.add(wheel);

    const glow = createGlowSprite('#e6c98a', 1.55);
    glow.position.set(0, 0.05, 0.2);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, -0.82, 0.25);
    group.add(tag);

    const hit = createHitSphere(0.8);
    group.add(hit);
    return { group, glow, hit: [hit, door] };
}

/** 6. 绑定到 3D 小钉本体的交互光环 */
function buildRivetTargetProp(item: ToonChoiceItem): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.85, 0.04, 10, 32),
        new THREE.MeshBasicMaterial({ color: 0xe6c884, transparent: true, opacity: 0.62 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.92;
    group.add(ring);

    const glow = createGlowSprite('#e6c884', 2.0);
    glow.position.set(0, 0.1, 0.25);
    group.add(glow);

    const tag = createPropLabelSprite(item.label);
    tag.position.set(0, 1.18, 0.3);
    group.add(tag);

    const hit = createHitSphere(1.1);
    group.add(hit);
    return { group, glow, hit: [hit] };
}

/** 7. 纯对话类：塔卡头顶扇形漂浮的 3D 三渲二立体思考泡泡徽章（随 warm / night 主题联动） */
function buildThoughtBubbleNode(item: ToonChoiceItem, toneIndex: number): { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] } {
    const group = new THREE.Group();
    const theme = readChoiceThemeTokens();
    const baseHex = new THREE.Color(theme.optionBg).getHex();

    // 立体圆枕形水彩徽章
    const discGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.14, 28);
    discGeo.rotateX(Math.PI / 2);
    const bodyMat = createToonMaterial(baseHex);
    const disc = new THREE.Mesh(discGeo, bodyMat);
    addToonOutline(disc, [1.08, 1.08, 1.24]);
    group.add(disc);

    // 正面高清手绘图标 + 短词贴纸面
    const faceTex = createBadgeCanvasTexture(item.label, item.icon, toneIndex);
    const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.44, 28),
        new THREE.MeshBasicMaterial({ map: faceTex, transparent: true }),
    );
    face.position.z = 0.076;
    group.add(face);

    // 下方 2 颗经典漫画思考小圆泡（带粗炭灰描边）
    const dotMat = createToonMaterial(baseHex);
    const dot1 = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 14), dotMat);
    dot1.position.set(-0.08, -0.56, 0);
    addToonOutline(dot1, 1.2);
    const dot2 = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 12), dotMat);
    dot2.position.set(-0.14, -0.74, 0);
    addToonOutline(dot2, 1.24);
    group.add(dot1, dot2);

    const glow = createGlowSprite(theme.accentColor, 1.45);
    glow.position.set(0, 0, -0.05);
    group.add(glow);

    const hit = createHitSphere(0.52);
    group.add(hit);

    return { group, glow, hit: [hit, disc, face] };
}

export function createToonChoiceNode(item: ToonChoiceItem, index: number): ToonChoiceNode {
    const archetype = resolveChoiceArchetype(item);
    let built: { group: THREE.Group; glow: THREE.Sprite; hit: THREE.Object3D[] };

    switch (archetype) {
        case 'light-beam':
            built = buildLightBeamProp(item);
            break;
        case 'coral-branch':
            built = buildCoralBranchProp(item);
            break;
        case 'green-lamp':
            built = buildGreenLampProp(item);
            break;
        case 'old-screen':
            built = buildOldScreenProp(item);
            break;
        case 'closed-door':
            built = buildClosedDoorProp(item);
            break;
        case 'rivet-target':
            built = buildRivetTargetProp(item);
            break;
        default:
            built = buildThoughtBubbleNode(item, index);
            break;
    }

    const root = new THREE.Group();
    root.add(built.group);
    const phase = index * 1.45;
    let curScaleMul = 1;

    const node: ToonChoiceNode = {
        item,
        archetype,
        root,
        hitTargets: built.hit,
        baseScale: 1,
        phase,
        hovered: false,
        spoken: false,
        clickedAt: 0,
        update(dt: number, elapsed: number) {
            // 缓慢水波悬浮微晃；TTS 念到该选项时欢快微微跳起
            const spokenHop = node.spoken ? Math.abs(Math.sin(elapsed * 6.4)) * 0.09 : 0;
            const bobY = Math.sin(elapsed * 2.0 + phase) * 0.05 + spokenHop;
            const swayZ = Math.sin(elapsed * 1.3 + phase) * 0.04;
            built.group.position.y = bobY;
            built.group.rotation.z = swayZ;
            if (archetype !== 'thought-bubble') {
                built.group.rotation.y = Math.sin(elapsed * 0.9 + phase) * 0.14;
            } else {
                built.group.rotation.y = Math.sin(elapsed * 1.1 + phase) * 0.08;
            }

            // TTS 朗读高亮（1.18x） / 悬停放大（1.14x） / 点击 Q 弹
            let targetMul = node.spoken
                ? 1.18
                : node.hovered
                    ? 1.14
                    : 1.0 + Math.sin(elapsed * 2.4 + phase) * 0.025;
            if (node.clickedAt > 0) {
                const age = (performance.now() - node.clickedAt) / 1000;
                if (age < 0.25) targetMul = 1.24 - age * 0.6;
            }
            curScaleMul += (targetMul - curScaleMul) * Math.min(dt * 12, 1);
            root.scale.setScalar(node.baseScale * curScaleMul);

            // 微光呼吸：TTS 念到该贴纸玩具时暖琥珀金强力点亮
            const gMat = built.glow.material as THREE.SpriteMaterial;
            const baseGlow = node.spoken ? 0.82 : node.hovered ? 0.68 : 0.32;
            gMat.opacity = Math.min(1, baseGlow + Math.sin(elapsed * (node.spoken ? 6.0 : 2.8) + phase) * 0.14);
        },
        dispose() {
            root.traverse(obj => {
                if (obj instanceof THREE.Mesh) {
                    obj.geometry.dispose();
                    if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
                    else {
                        const mat = obj.material as THREE.MeshBasicMaterial | THREE.MeshToonMaterial;
                        mat.map?.dispose();
                        mat.dispose();
                    }
                } else if (obj instanceof THREE.Sprite) {
                    const sm = obj.material as THREE.SpriteMaterial;
                    sm.map?.dispose();
                    sm.dispose();
                }
            });
        },
    };

    // 绑定 userData 供 Raycaster 命中快速反查
    for (const obj of built.hit) {
        obj.userData.toonChoiceNode = node;
    }

    return node;
}
