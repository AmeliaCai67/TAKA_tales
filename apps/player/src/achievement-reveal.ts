import "./achievement-reveal.css";
import { createAchievementCard } from "./achievement-card";
import {
    resolveAchievementMeta,
    type AchievementAnchorLike,
    type AchievementLike,
} from "./achievement-anchors";
import { setOverlayOpen } from "./overlays";
import { t } from "./i18n";
import { ACHIEVEMENT_ANCHORS_WITH_STICKERS } from "./achievement-stickers";

/** 弹层持有舞台的记账名（overlayHolds → 旁白暂停 / 聆听条计时停 / #stage inert / AI 回复 TTS 不抢播） */
const OVERLAY_REASON = "achievement-reveal";

export type AchievementRevealPhase = "flip" | "reveal" | "collect";

export interface AchievementRevealInput {
    achievement: AchievementLike;
    anchors?: Readonly<Record<string, AchievementAnchorLike>>;
    onPlaySound?: (phase: AchievementRevealPhase) => void;
}

export interface AchievementRevealPoint {
    x: number;
    y: number;
}

export type AchievementRevealTarget =
    | HTMLElement
    | AchievementRevealPoint
    | (() => HTMLElement | AchievementRevealPoint | null);

export interface AchievementRevealOptions {
    container?: HTMLElement;
    /** 收进卡册的飞入目标：元素、屏幕坐标或返回它们的函数；缺省飞向右上角 */
    target?: AchievementRevealTarget;
    /** 底部呼吸提示文案 */
    hint?: string;
    onPlaySound?: (phase: AchievementRevealPhase) => void;
    onCollect?: () => void;
    onDismiss?: () => void;
}

export interface AchievementRevealHandle {
    element: HTMLElement;
    /** 播放收进卡册动效（等同点击卡片/蒙层） */
    collect: () => void;
    /** 立即移除弹出层 */
    dismiss: () => void;
}

interface SparkConfig {
    kind: "star" | "dot";
    tone: "gold" | "pearl";
    angleDeg: number;
    radiusFactor: number;
    size: number;
    delayMs: number;
    rotateDeg: number;
}

const ENTER_MS = 120;
const FLIP_MS = 920;
const COLLECT_MS = 460;
const REDUCED_ENTER_MS = 40;
const REDUCED_IN_MS = 240;
const REDUCED_OUT_MS = 220;
const FALLBACK_PAD_MS = 160;
const MAX_TILT_DEG_X = 6;
const MAX_TILT_DEG_Y = 8;
const STAR_PATH =
    "M12 1.4 C 12.9 6.7 17.3 11.1 22.6 12 C 17.3 12.9 12.9 17.3 12 22.6 " +
    "C 11.1 17.3 6.7 12.9 1.4 12 C 6.7 11.1 11.1 6.7 12 1.4 Z";

/** 8 颗四角星 + 4 颗小圆点，暖金/珍珠白交替。 */
const SPARKS: readonly SparkConfig[] = [
    { kind: "star", tone: "gold", angleDeg: -90, radiusFactor: 0.96, size: 22, delayMs: 0, rotateDeg: -24 },
    { kind: "dot", tone: "pearl", angleDeg: -60, radiusFactor: 0.82, size: 6, delayMs: 70, rotateDeg: 0 },
    { kind: "star", tone: "pearl", angleDeg: -30, radiusFactor: 1.0, size: 16, delayMs: 36, rotateDeg: 18 },
    { kind: "star", tone: "gold", angleDeg: 0, radiusFactor: 0.86, size: 14, delayMs: 92, rotateDeg: 32 },
    { kind: "dot", tone: "gold", angleDeg: 30, radiusFactor: 0.94, size: 7, delayMs: 20, rotateDeg: 0 },
    { kind: "star", tone: "gold", angleDeg: 60, radiusFactor: 0.88, size: 18, delayMs: 58, rotateDeg: -16 },
    { kind: "star", tone: "pearl", angleDeg: 90, radiusFactor: 0.84, size: 12, delayMs: 112, rotateDeg: 24 },
    { kind: "dot", tone: "pearl", angleDeg: 120, radiusFactor: 0.96, size: 5, delayMs: 48, rotateDeg: 0 },
    { kind: "star", tone: "gold", angleDeg: 150, radiusFactor: 0.9, size: 20, delayMs: 78, rotateDeg: -28 },
    { kind: "star", tone: "pearl", angleDeg: 180, radiusFactor: 1.02, size: 14, delayMs: 26, rotateDeg: 14 },
    { kind: "star", tone: "gold", angleDeg: 210, radiusFactor: 0.86, size: 16, delayMs: 100, rotateDeg: 22 },
    { kind: "dot", tone: "gold", angleDeg: 240, radiusFactor: 0.9, size: 8, delayMs: 62, rotateDeg: 0 },
];

let revealSeq = 0;
const activeByContainer = new WeakMap<HTMLElement, AchievementRevealHandle>();

function motionQuery(): MediaQueryList | null {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
    return window.matchMedia("(prefers-reduced-motion: reduce)");
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === "string") node.textContent = text;
    return node;
}

function createSparkSvg(): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", STAR_PATH);
    path.setAttribute("fill", "currentColor");
    svg.append(path);
    return svg;
}

function buildSparkles(): HTMLElement {
    const wrap = el("div", "ach-reveal__sparkles");
    wrap.setAttribute("aria-hidden", "true");
    for (const cfg of SPARKS) {
        const item = el(
            "span",
            `ach-reveal__particle ach-reveal__particle--${cfg.kind} ach-reveal__particle--${cfg.tone}`,
        );
        item.style.setProperty("--spark-size", `${cfg.size}px`);
        item.style.setProperty("--spark-delay", `${cfg.delayMs}ms`);
        item.style.setProperty("--spark-rot", `${cfg.rotateDeg}deg`);
        if (cfg.kind === "star") item.append(createSparkSvg());
        wrap.append(item);
    }
    return wrap;
}

function positionSparkles(sparkles: HTMLElement, rect: DOMRect): void {
    const width = typeof window !== "undefined" ? window.innerWidth : 390;
    const height = typeof window !== "undefined" ? window.innerHeight : 844;
    const radiusX = rect.width > 0 ? Math.min(rect.width * 0.82, width * 0.44) : 170;
    const radiusY = rect.height > 0 ? Math.min(rect.height * 0.78, height * 0.44) : 200;
    const nodes = sparkles.children;
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i] as HTMLElement;
        const cfg = SPARKS[i];
        if (!cfg) continue;
        const rad = (cfg.angleDeg * Math.PI) / 180;
        node.style.setProperty("--spark-dx", `${(Math.cos(rad) * radiusX * cfg.radiusFactor).toFixed(1)}px`);
        node.style.setProperty("--spark-dy", `${(Math.sin(rad) * radiusY * cfg.radiusFactor).toFixed(1)}px`);
    }
}

function buildBackFace(): HTMLElement {
    const face = el("div", "ach-reveal__face ach-reveal__face--back");
    face.setAttribute("aria-hidden", "true");

    const back = el("div", "ach-reveal__back");
    const perf = el("span", "ach-reveal__back-perf");
    const frame = el("span", "ach-reveal__back-frame");

    const emblem = el("div", "ach-reveal__back-emblem");
    const star = el("span", "ach-reveal__back-star");
    star.append(createSparkSvg());
    const mark = el("span", "ach-reveal__back-mark", "TAKA");
    const sub = el("span", "ach-reveal__back-sub", t("ach.reveal_back_sub"));
    emblem.append(star, mark, sub);

    back.append(perf, frame, emblem);
    face.append(back);
    return face;
}

export function showAchievementReveal(
    input: AchievementRevealInput,
    options: AchievementRevealOptions = {},
): AchievementRevealHandle | null {
    if (typeof document === "undefined") return null;
    // 容器必须在 #stage 之外（默认 body）：弹层打开期间 #stage 会被置 inert，层内卡片不能被一起冻结
    const container = options.container ?? document.body;
    if (!container) return null;

    const previous = activeByContainer.get(container);
    if (previous) previous.dismiss();

    // 默认锚点表带 3 张真实徽章贴纸；调用方显式传 anchors 时以调用方为准
    const meta = resolveAchievementMeta(
        input.achievement,
        input.anchors ?? ACHIEVEMENT_ANCHORS_WITH_STICKERS,
        t("ach.card_child_line_fallback"),
    );
    const mq = motionQuery();
    const isReduced = () => !!mq?.matches;
    const hintId = `ach-reveal-hint-${++revealSeq}`;

    const layer = el("div", "ach-reveal");
    layer.dataset.stage = "enter";
    layer.dataset.achievementId = meta.id;
    layer.setAttribute("role", "dialog");
    layer.setAttribute("aria-modal", "true");
    layer.setAttribute("aria-label", t("ach.reveal_aria", { name: meta.name }));
    layer.style.setProperty("--ach-reveal-flip-ms", `${FLIP_MS}ms`);
    layer.style.setProperty("--ach-reveal-collect-ms", `${COLLECT_MS}ms`);

    const backdrop = el("div", "ach-reveal__backdrop");
    backdrop.setAttribute("aria-hidden", "true");

    const stage = el("div", "ach-reveal__stage");
    const cardWrap = el("div", "ach-reveal__card-wrap");
    const halo = el("div", "ach-reveal__halo");
    halo.setAttribute("aria-hidden", "true");
    const sparkles = buildSparkles();

    const card = el("div", "ach-reveal__card");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", t("ach.reveal_collect_aria", { name: meta.name }));
    card.setAttribute("aria-describedby", hintId);

    const flipEl = el("div", "ach-reveal__flip");
    const floatEl = el("div", "ach-reveal__float");
    const tiltEl = el("div", "ach-reveal__tilt");

    const frontFace = el("div", "ach-reveal__face ach-reveal__face--front");
    // frontOnly 保持 true：闪卡层里「点任意处 = 收走」，展开家长区会与整层点击冲突
    // （家长锚点改由卡册/成就墙的完整卡承载）。若日后要在此层展示家长区，需先把
    // 折叠头的点击与整层收集动作彻底解耦（卡片侧已 stopPropagation）。
    const cardHandle = createAchievementCard({
        unlocked: true,
        achievement: input.achievement,
        anchors: input.anchors,
        frontOnly: true,
        interactive: false,
    });
    frontFace.append(cardHandle.element);

    const backFace = buildBackFace();
    tiltEl.append(backFace, frontFace);
    floatEl.append(tiltEl);
    flipEl.append(floatEl);
    card.append(flipEl);

    cardWrap.append(halo, sparkles, card);

    const hint = el("p", "ach-reveal__hint", options.hint || t("ach.reveal_hint"));
    hint.id = hintId;

    stage.append(cardWrap, hint);
    layer.append(backdrop, stage);

    let dismissed = false;
    let revealed = false;
    let collecting = false;
    let enterTimer: ReturnType<typeof setTimeout> | null = null;
    let revealTimer: ReturnType<typeof setTimeout> | null = null;
    let collectTimer: ReturnType<typeof setTimeout> | null = null;
    let raf: number | null = null;

    const fireSound = (phase: AchievementRevealPhase) => {
        const play = options.onPlaySound ?? input.onPlaySound;
        if (!play) return;
        try {
            play(phase);
        } catch (error) {
            console.warn("[achievements] onPlaySound 失败:", error);
        }
    };

    const clearTimers = () => {
        if (enterTimer) {
            clearTimeout(enterTimer);
            enterTimer = null;
        }
        if (revealTimer) {
            clearTimeout(revealTimer);
            revealTimer = null;
        }
        if (collectTimer) {
            clearTimeout(collectTimer);
            collectTimer = null;
        }
    };

    const resetTilt = () => {
        if (raf !== null) {
            cancelAnimationFrame(raf);
            raf = null;
        }
        tiltEl.classList.remove("is-tilting");
        tiltEl.style.setProperty("--reveal-tilt-x", "0deg");
        tiltEl.style.setProperty("--reveal-tilt-y", "0deg");
    };

    let flipEnded = false;
    const enterReveal = () => {
        if (dismissed || revealed || collecting || flipEnded) return;
        flipEnded = true;
        revealed = true;
        if (revealTimer) {
            clearTimeout(revealTimer);
            revealTimer = null;
        }
        flipEl.removeEventListener("animationend", onFlipAnimationEnd);
        layer.dataset.stage = "reveal";
        fireSound("reveal");
        card.focus({ preventScroll: true });
    };

    const onFlipAnimationEnd = (event: AnimationEvent) => {
        if (event.target !== flipEl) return;
        enterReveal();
    };

    const startFlip = () => {
        if (dismissed || collecting) return;
        flipEl.addEventListener("animationend", onFlipAnimationEnd);
        layer.dataset.stage = "flip";
        fireSound("flip");
        const wait = isReduced() ? REDUCED_IN_MS : FLIP_MS;
        revealTimer = setTimeout(enterReveal, wait + FALLBACK_PAD_MS);
    };

    const resolveTargetPoint = (): AchievementRevealPoint => {
        const fallback: AchievementRevealPoint = {
            x: typeof window !== "undefined" ? window.innerWidth - 30 : 360,
            y: 38,
        };
        const raw = options.target;
        if (!raw) return fallback;
        let target: HTMLElement | AchievementRevealPoint | null;
        if (typeof raw === "function") {
            try {
                target = raw();
            } catch {
                return fallback;
            }
        } else {
            target = raw;
        }
        if (!target) return fallback;
        if (target instanceof HTMLElement) {
            const rect = target.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            }
            return fallback;
        }
        if (typeof target.x === "number" && typeof target.y === "number") return target;
        return fallback;
    };

    const cleanup = (notifyDismiss: boolean) => {
        if (dismissed) return;
        dismissed = true;
        clearTimers();
        resetTilt();
        flipEl.removeEventListener("animationend", onFlipAnimationEnd);
        layer.removeEventListener("click", onLayerClick);
        layer.removeEventListener("pointermove", onPointerMove);
        layer.removeEventListener("pointerleave", onPointerLeave);
        layer.removeEventListener("pointerup", onPointerUp);
        layer.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("keydown", onKeyDown);
        cardHandle.destroy();
        layer.remove();
        // 唯一出口成对释放：无论用户点收、场景切换 dismiss 还是被新闪卡顶掉，都在这里放开舞台
        setOverlayOpen(OVERLAY_REASON, false);
        if (activeByContainer.get(container)?.element === layer) activeByContainer.delete(container);
        if (previousFocus && document.contains(previousFocus)) {
            try {
                previousFocus.focus({ preventScroll: true });
            } catch {
                /* 焦点恢复失败不影响关闭 */
            }
        }
        if (notifyDismiss) options.onDismiss?.();
    };

    const collect = () => {
        if (dismissed || collecting || !revealed) return;
        if (layer.dataset.stage !== "reveal") return;
        collecting = true;
        clearTimers();
        fireSound("collect");
        options.onCollect?.();
        resetTilt();

        if (isReduced()) {
            layer.dataset.stage = "collect";
            collectTimer = setTimeout(() => cleanup(true), REDUCED_OUT_MS + 40);
            return;
        }

        const rect = card.getBoundingClientRect();
        const target = resolveTargetPoint();
        const fromX = rect.left + rect.width / 2;
        const fromY = rect.top + rect.height / 2;
        const dx = target.x - fromX;
        const dy = target.y - fromY;
        const distance = Math.hypot(dx, dy);
        const bow = Math.min(110, Math.max(30, distance * 0.16));
        const controlX = dx * 0.55;
        const controlY = dy * 0.32 - bow;
        const easeInOutQuad = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
        const sampleArc = (progress: number) => {
            const q = 1 - progress;
            return {
                x: 2 * q * progress * controlX + progress * progress * dx,
                y: 2 * q * progress * controlY + progress * progress * dy,
            };
        };
        // 与 CSS 关键帧 46% / 74% 对齐，保证弧线采样与动画时间一致
        const point1 = sampleArc(easeInOutQuad((46 - 18) / (100 - 18)));
        const point2 = sampleArc(easeInOutQuad((74 - 18) / (100 - 18)));

        layer.style.setProperty("--collect-dx", `${dx.toFixed(1)}px`);
        layer.style.setProperty("--collect-dy", `${dy.toFixed(1)}px`);
        layer.style.setProperty("--collect-mx-1", `${point1.x.toFixed(1)}px`);
        layer.style.setProperty("--collect-my-1", `${point1.y.toFixed(1)}px`);
        layer.style.setProperty("--collect-mx-2", `${point2.x.toFixed(1)}px`);
        layer.style.setProperty("--collect-my-2", `${point2.y.toFixed(1)}px`);
        layer.style.setProperty("--collect-rot", `${dx >= 0 ? 14 : -14}deg`);

        layer.dataset.stage = "collect";
        collectTimer = setTimeout(() => cleanup(true), COLLECT_MS + 60);
    };

    const onLayerClick = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        collect();
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (!layer.isConnected) return;
        const key = event.key;
        if (key !== "Enter" && key !== " " && key !== "Spacebar" && key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        collect();
    };

    const onPointerMove = (event: PointerEvent) => {
        if (dismissed || isReduced() || layer.dataset.stage !== "reveal") return;
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const margin = 24;
        const inside =
            event.clientX >= rect.left - margin &&
            event.clientX <= rect.right + margin &&
            event.clientY >= rect.top - margin &&
            event.clientY <= rect.bottom + margin;
        if (!inside) {
            resetTilt();
            return;
        }
        const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
        if (raf !== null) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
            raf = null;
            if (dismissed || layer.dataset.stage !== "reveal") return;
            tiltEl.style.setProperty("--reveal-tilt-x", `${((0.5 - y) * 2 * MAX_TILT_DEG_X).toFixed(2)}deg`);
            tiltEl.style.setProperty("--reveal-tilt-y", `${((x - 0.5) * 2 * MAX_TILT_DEG_Y).toFixed(2)}deg`);
            tiltEl.classList.add("is-tilting");
        });
    };

    const onPointerLeave = () => resetTilt();
    const onPointerUp = (event: PointerEvent) => {
        if (event.pointerType === "touch" || event.pointerType === "pen") resetTilt();
    };

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    container.append(layer);
    positionSparkles(sparkles, card.getBoundingClientRect());
    // 弹层接管舞台：旁白暂停、聆听条 4 秒计时停、AI 回复 TTS 不抢播、#stage 置 inert（由 overlayHolds 订阅统一联动）
    setOverlayOpen(OVERLAY_REASON, true);

    layer.addEventListener("click", onLayerClick);
    layer.addEventListener("pointermove", onPointerMove, { passive: true });
    layer.addEventListener("pointerleave", onPointerLeave);
    layer.addEventListener("pointerup", onPointerUp);
    layer.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);

    card.focus({ preventScroll: true });

    const handle: AchievementRevealHandle = {
        element: layer,
        collect,
        dismiss: () => cleanup(true),
    };
    activeByContainer.set(container, handle);

    enterTimer = setTimeout(startFlip, isReduced() ? REDUCED_ENTER_MS : ENTER_MS);

    return handle;
}
