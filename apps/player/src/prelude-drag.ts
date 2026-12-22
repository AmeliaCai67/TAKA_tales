// 序章第一幕的第二步：把塔卡变成可拖拽角色，等孩子把它带到珊瑚旁边。
//
// 只做几何与指针：拖动范围限制在角色安全带里（.portrait-characters，CSS 已按阅读卡高度
// 收过底边），靠近珊瑚热区时回调 onNear；顺带放 3 处海底杂物，碰到就晃一下消散。
// 不读故事数据、不碰正文音频；旁的模块只通过 onNear 知道「孩子动了手」。
import { bindGesture } from "./gestures";
import { playBubbleTap } from "./sfx";

export interface Point { x: number; y: number }
export interface Box { x: number; y: number; width: number; height: number }

export interface PreludeDragOptions {
    layer: HTMLElement;
    /** 杂物挂这里（默认 layer）。珊瑚前景在 layer 之上，杂物要盖住珊瑚才看得见。 */
    camera?: HTMLElement;
    figure: HTMLElement;
    signal: AbortSignal;
    coral?: HTMLElement | null;
    hintText?: string;
    reducedMotion?: boolean;
    /** 孩子把塔卡带进珊瑚热区（膨胀珊瑚盒后）。只回调一次。 */
    onNear: () => void;
    /** 宣发录制：停顿后自动把塔卡拖过去。缺省关。 */
    auto?: boolean;
    autoDelayMs?: number;
    autoMs?: number;
    schedule?: (ms: number, fn: () => void) => () => void;
}

export interface PreludeDragHandle {
    /** 引导容器（虚线轨迹 + 文案）。 */
    readonly hint: HTMLElement | null;
    readonly debris: HTMLElement[];
    readonly center: Point;
    /** 把塔卡中心放到 layer 坐标系里的 (x, y)（px）。 */
    moveTo(x: number, y: number): void;
    /** 收起引导，但保留拖拽。 */
    hideHint(): void;
    /** 停掉拖拽与引导；不动塔卡当前位姿（收束动画由调用方负责）。 */
    clear(): void;
    /** clear + 摘掉杂物与所有监听。 */
    dispose(): void;
}

/** 珊瑚热区在视觉上是「丛」而不是像素点，适当放宽幼儿触控容错半径。 */
const CORAL_MARGIN = 46;
const CORAL_RELEASE_BONUS = 24;
const DEBRIS_SPOTS: ReadonlyArray<readonly [number, number]> = [
    [0.26, 0.3],
    [0.66, 0.52],
    [0.44, 0.76],
];
/** 杂物按「塔卡身体碰到」判定：中心距之外再加上角色半宽/半高，珊瑚深处的点也够得到。 */
const DEBRIS_REACH_X = 10;
const DEBRIS_REACH_Y = 8;
const DRAG_PAD = 10;

function defaultSchedule(ms: number, fn: () => void): () => void {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
}

function rect(el: HTMLElement | null | undefined): { left: number; top: number; width: number; height: number } {
    const box = el?.getBoundingClientRect?.();
    if (box && (box.width || box.height)) {
        return { left: box.left, top: box.top, width: box.width, height: box.height };
    }
    return { left: 0, top: 0, width: el?.clientWidth ?? 0, height: el?.clientHeight ?? 0 };
}

/** layer 的本地坐标系：左上角为 0,0。 */
export function layerBox(layer: HTMLElement): Box {
    const box = rect(layer);
    return { x: 0, y: 0, width: box.width, height: box.height };
}

/** 元素盒子换到 layer 本地坐标。 */
export function localBox(el: HTMLElement | null | undefined, layer: HTMLElement): Box | null {
    if (!el) return null;
    const outer = rect(layer);
    const inner = rect(el);
    if (!inner.width && !inner.height) return null;
    return { x: inner.left - outer.left, y: inner.top - outer.top, width: inner.width, height: inner.height };
}

/** 中心点收进盒子内，四周按半宽/半高 + 余量留白；盒子比角色还小时居中。 */
export function clampCenter(point: Point, box: Box, halfW: number, halfH: number, pad = DRAG_PAD): Point {
    const minX = box.x + halfW + pad;
    const maxX = box.x + box.width - halfW - pad;
    const minY = box.y + halfH + pad;
    const maxY = box.y + box.height - halfH - pad;
    return {
        x: maxX < minX ? box.x + box.width / 2 : Math.min(maxX, Math.max(minX, point.x)),
        y: maxY < minY ? box.y + box.height / 2 : Math.min(maxY, Math.max(minY, point.y)),
    };
}

export function inflate(box: Box, pad: number): Box {
    return { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 };
}

export function inside(point: Point, box: Box): boolean {
    return point.x >= box.x && point.x <= box.x + box.width
        && point.y >= box.y && point.y <= box.y + box.height;
}

function numberOr(value: string | undefined, fallback: number): number {
    const parsed = Number.parseFloat(value ?? "");
    return Number.isFinite(parsed) ? parsed : fallback;
}

/** 塔卡是 absolute + translate(-50%,-50%)：left/top 就是中心。 */
export function mountPreludeDrag(figure: HTMLElement, opts: PreludeDragOptions): PreludeDragHandle {
    const schedule = opts.schedule ?? defaultSchedule;
    const box = layerBox(opts.layer);
    const figureBox = rect(figure);
    const halfW = (figureBox.width || box.width * 0.19) / 2;
    const halfH = (figureBox.height || box.height * 0.3) / 2;
    let center: Point = clampCenter({
        x: numberOr(figure.style.left, box.width / 2),
        y: numberOr(figure.style.top, box.height / 2),
    }, box, halfW, halfH);
    let stopped = false;
    let hinted = true;
    let nearFired = false;
    let hint: HTMLElement | null = null;
    let trail: HTMLElement | null = null;
    const debris: HTMLElement[] = [];
    const cleared = new Set<HTMLElement>();
    const timers: (() => void)[] = [];

    const resolveCoralBox = (): Box => {
        const live = localBox(opts.coral, opts.layer);
        if (live && live.width > 8 && live.height > 8) return live;
        const curLayer = layerBox(opts.layer);
        return {
            x: curLayer.width * 0.04,
            y: curLayer.height * 0.62,
            width: curLayer.width * 0.34,
            height: curLayer.height * 0.34,
        };
    };
    const coral = resolveCoralBox();

    figure.classList.add("is-prelude-draggable");
    figure.style.pointerEvents = "auto";
    figure.style.touchAction = "none";
    figure.style.transition = "none"; // 指针跟手，不要 0.32s 的位姿过渡
    const place = () => {
        figure.style.left = `${center.x}px`;
        figure.style.top = `${center.y}px`;
    };
    place();

    const clearDebris = (node: HTMLElement) => {
        if (cleared.has(node)) return;
        cleared.add(node);
        node.classList.add("is-cleared");
        timers.push(schedule(520, () => node.remove()));
    };

    const hitsCoral = (bonusPad = 0): boolean => {
        const target = resolveCoralBox();
        const hot = inflate(target, CORAL_MARGIN + bonusPad);
        // 用塔卡包围盒与膨胀后的珊瑚热区做相交判定（不再要求塔卡中心点进入珊瑚内部，
        // 避免角色放大或珊瑚贴底边时 center 被 clamp 顶住而永远无法触发 onNear）
        const figLeft = center.x - halfW;
        const figRight = center.x + halfW;
        const figTop = center.y - halfH;
        const figBottom = center.y + halfH;
        return figRight >= hot.x && figLeft <= hot.x + hot.width
            && figBottom >= hot.y && figTop <= hot.y + hot.height;
    };

    const probe = (onRelease = false) => {
        if (!nearFired && hitsCoral(onRelease ? CORAL_RELEASE_BONUS : 0)) {
            nearFired = true;
            playBubbleTap();
            hideHint();
            opts.onNear();
        }
        const liveCoral = resolveCoralBox();
        for (const node of debris) {
            if (cleared.has(node)) continue;
            const index = Number(node.dataset.debrisIndex ?? 0);
            const spot = DEBRIS_SPOTS[index] ?? DEBRIS_SPOTS[0];
            const at = {
                x: liveCoral.x + liveCoral.width * spot[0],
                y: liveCoral.y + liveCoral.height * spot[1],
            };
            // 身体接触即算碰到：角色盒与杂物点重叠（再给一点边缘余量）。
            if (Math.abs(center.x - at.x) <= halfW + DEBRIS_REACH_X
                && Math.abs(center.y - at.y) <= halfH + DEBRIS_REACH_Y) clearDebris(node);
        }
    };

    const moveTo = (x: number, y: number) => {
        if (stopped) return;
        const curBox = layerBox(opts.layer);
        center = clampCenter({ x, y }, curBox.width && curBox.height ? curBox : box, halfW, halfH);
        place();
        probe(false);
    };

    // PointerSample 的 dx/dy 是从按下点累计的位移，不是相邻两次的增量：
    // 每次 move 都要从「按下时的中心」重新算，否则会把位移反复叠加到钳制边界。
    let dragOrigin: Point | null = null;
    const stopInput = bindGesture(figure, {
        signal: opts.signal,
        start: () => {
            if (stopped) return false;
            dragOrigin = { x: center.x, y: center.y };
            figure.dataset.takaDragging = "1";
            return true;
        },
        move: sample => {
            if (!dragOrigin) return;
            moveTo(dragOrigin.x + sample.dx, dragOrigin.y + sample.dy);
        },
        end: () => {
            dragOrigin = null;
            delete figure.dataset.takaDragging;
            if (!stopped) probe(true);
        },
        cancel: () => {
            dragOrigin = null;
            delete figure.dataset.takaDragging;
        },
    });
    if (opts.signal.aborted) stopped = true;

    // 引导：从塔卡中心指向珊瑚中心的虚线，加一句短提示。
    const hintText = opts.hintText ?? "";
    const dx = coral.x + coral.width / 2 - center.x;
    const dy = coral.y + coral.height / 2 - center.y;
    const length = Math.hypot(dx, dy);
    if (!opts.reducedMotion) {
        hint = document.createElement("div");
        hint.className = "prelude-hint";
        hint.setAttribute("aria-hidden", "true");
        trail = document.createElement("i");
        trail.className = "prelude-hint-trail";
        trail.style.left = `${center.x}px`;
        trail.style.top = `${center.y}px`;
        trail.style.width = `${Math.max(0, length - Math.max(halfW, halfH))}px`;
        trail.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
        hint.append(trail);
        if (hintText) {
            const text = document.createElement("p");
            text.className = "prelude-hint-text";
            text.textContent = hintText;
            text.style.left = `${center.x + dx * 0.52}px`;
            text.style.top = `${center.y + dy * 0.52}px`;
            hint.append(text);
        }
        opts.layer.append(hint);
    }

    // 海底杂物：落在珊瑚丛里，塔卡碾过就晃一下消散；不设卡关。
    // 挂在外层画布上：珊瑚前景（z5）盖角色层（z4），杂物要压在珊瑚之上才可见。
    const debrisHost = opts.camera ?? opts.layer;
    const hostRect = rect(debrisHost);
    const layerRect = rect(opts.layer);
    const offsetX = layerRect.left - hostRect.left;
    const offsetY = layerRect.top - hostRect.top;
    DEBRIS_SPOTS.forEach(([fx, fy], index) => {
        const node = document.createElement("i");
        node.className = "prelude-debris";
        node.dataset.debrisIndex = String(index);
        node.setAttribute("aria-hidden", "true");
        node.style.left = `${offsetX + coral.x + coral.width * fx}px`;
        node.style.top = `${offsetY + coral.y + coral.height * fy}px`;
        debrisHost.append(node);
        debris.push(node);
    });

    if (opts.auto) {
        const autoMs = opts.autoMs ?? 900;
        timers.push(schedule(opts.autoDelayMs ?? 1200, () => {
            if (stopped) return;
            const target = { x: coral.x + coral.width / 2, y: coral.y + coral.height / 2 };
            if (typeof figure.animate !== "function") { moveTo(target.x, target.y); return; }
            const animation = figure.animate([
                { left: `${center.x}px`, top: `${center.y}px` },
                { left: `${target.x}px`, top: `${target.y}px` },
            ], { duration: autoMs, easing: "ease-in-out" });
            const land = () => { if (!stopped) moveTo(target.x, target.y); };
            const finished = (animation as Animation | undefined)?.finished;
            if (finished?.then) void finished.then(land).catch(land);
            else land();
        }));
    }

    const hideHint = () => {        if (!hinted) return;
        hinted = false;
        hint?.remove();
        hint = null;
        trail = null;
    };

    const clear = () => {
        if (stopped) return;
        stopped = true;
        for (const cancel of timers.splice(0)) cancel();
        stopInput();
        hideHint();
        figure.classList.remove("is-prelude-draggable");
        delete figure.dataset.takaDragging;
        figure.style.pointerEvents = "none";
        figure.style.touchAction = "";
        figure.style.transition = "";
    };

    return {
        hint,
        debris,
        get center() { return center; },
        moveTo,
        hideHint,
        clear,
        dispose() {
            clear();
            for (const node of debris) node.remove();
            debris.length = 0;
        },
    };
}
