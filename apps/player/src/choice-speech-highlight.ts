// 选项朗读联动高亮（plan: docs/plans/2026-11-28-choice-speech-highlight-plan.md）
// 职责只有两件：
//   1. 在朗读开始那一刻按实际屏幕位置规划「左/右」「上/下」或「第几个」；
//   2. 把「正在读」的 class 打到对应的 .choice-btn / .hotspot 上。
// 播放代际、暂停/倍速、失败清理由 speech.ts 的播放链负责；本模块不持有计时器，
// 也不按字数估算——高亮只跟着真实 cue 的 playing/ended 走。

import { setSpokenChoiceIndex } from "./toon-stage/toon-choice-bus.ts";

export interface ChoiceRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

export type ChoiceLayout = "single" | "side-by-side" | "stacked" | "ordinal";
export type ChoicePlacement = "left" | "right" | "top" | "bottom" | "ordinal";

export interface ChoiceSpeechStep {
    /** 原始 scene.choices 下标（高亮映射用） */
    index: number;
    placement: ChoicePlacement;
    /** 口播次序（1 起） */
    ordinal: number;
}

export interface ChoiceSpeechPlan {
    layout: ChoiceLayout;
    /** 口播顺序：左右/上下按视觉位置排序，次序词按数据顺序 */
    steps: ChoiceSpeechStep[];
}

const MIN_VISIBLE = 4;

function usable(rect: ChoiceRect | null | undefined): rect is ChoiceRect {
    return !!rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)
        && rect.width >= MIN_VISIBLE && rect.height >= MIN_VISIBLE;
}

function center(rect: ChoiceRect): { x: number; y: number } {
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
}

/** 两项布局判定：中心距在某一轴显著占优，且另一轴仍有重叠，才敢说方位。
 *  斜向错位、回行、尺寸极端不一致都退回次序词，避免把「左边」说给纵向项。 */
function twoItemLayout(a: ChoiceRect, b: ChoiceRect): "side-by-side" | "stacked" | "ordinal" {
    const ca = center(a), cb = center(b);
    const dx = Math.abs(cb.x - ca.x);
    const dy = Math.abs(cb.y - ca.y);
    const minW = Math.min(a.width, b.width);
    const minH = Math.min(a.height, b.height);
    const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (dx >= Math.max(8, dy * 1.4) && overlapY >= minH * 0.5) return "side-by-side";
    if (dy >= Math.max(8, dx * 1.4) && overlapX >= minW * 0.5) return "stacked";
    return "ordinal";
}

/** rects 与 scene.choices 同下标；缺失/隐藏的项按 null 传入。
 *  只有全部两项都有真实矩形时才判左右/上下；三项及以上一律次序词。 */
export function planChoiceSpeech(rects: readonly (ChoiceRect | null | undefined)[]): ChoiceSpeechPlan {
    const count = rects.length;
    if (count <= 1) {
        return { layout: "single", steps: count ? [{ index: 0, placement: "ordinal", ordinal: 1 }] : [] };
    }
    if (count === 2 && usable(rects[0]) && usable(rects[1])) {
        const a = rects[0], b = rects[1];
        const layout = twoItemLayout(a, b);
        if (layout === "side-by-side") {
            const first = center(a).x <= center(b).x ? 0 : 1;
            const second = 1 - first;
            return { layout, steps: [
                { index: first, placement: "left", ordinal: 1 },
                { index: second, placement: "right", ordinal: 2 },
            ] };
        }
        if (layout === "stacked") {
            const first = center(a).y <= center(b).y ? 0 : 1;
            const second = 1 - first;
            return { layout, steps: [
                { index: first, placement: "top", ordinal: 1 },
                { index: second, placement: "bottom", ordinal: 2 },
            ] };
        }
    }
    return {
        layout: "ordinal",
        steps: Array.from({ length: count }, (_, index) => ({ index, placement: "ordinal", ordinal: index + 1 })),
    };
}

/* ===== DOM 侧：只认显式标了 data-choice-index 的故事选项 =====
 * 续玩/继续/下一章/传输键/家长帮写都不会带这个属性；额外再用选择器排除一次，
 * 防止以后有人给这些控件补属性时误高亮。 */

const TARGET_SELECTOR = ".choice-btn[data-choice-index], .hotspot[data-choice-index]";

function isEligibleTarget(el: Element): el is HTMLElement {
    if (!el.matches(".choice-btn, .hotspot")) return false;
    if (el.closest(".reader-transport")) return false;
    if (el.classList.contains("continue-action")
        || el.classList.contains("next-chapter")
        || el.classList.contains("game-shelf")
        || el.classList.contains("parent-write-entry")) return false;
    if (el.closest(".parent-write-row, .choice-input")) return false;
    return true;
}

function targetsFor(index: number): HTMLElement[] {
    if (typeof document === "undefined") return [];
    return [...document.querySelectorAll<HTMLElement>(TARGET_SELECTOR)]
        .filter(el => el.dataset.choiceIndex === String(index) && isEligibleTarget(el));
}

function rectOf(el: HTMLElement): ChoiceRect | null {
    const r = el.getBoundingClientRect();
    if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width < MIN_VISIBLE || r.height < MIN_VISIBLE) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

/** 每个选项取第一个可见目标（按钮或 hotspot）的矩形；没有物化/尺寸为 0 时返回 null。 */
export function collectChoiceRects(count: number): (ChoiceRect | null)[] {
    return Array.from({ length: count }, (_, index) => {
        for (const el of targetsFor(index)) {
            const rect = rectOf(el);
            if (rect) return rect;
        }
        return null;
    });
}

/** 只点亮当前项；同一选项若同时存在按钮与 hotspot，两者一起亮；同步点亮 3D 立体玩具。 */
export function highlightChoice(index: number): void {
    if (typeof document === "undefined") return;
    clearChoiceHighlight();
    for (const el of targetsFor(index)) el.classList.add("is-spoken");
    setSpokenChoiceIndex(index);
}

export function clearChoiceHighlight(): void {
    if (typeof document === "undefined") return;
    document.querySelectorAll<HTMLElement>(".choice-btn.is-spoken, .hotspot.is-spoken, .choice-btn.is-linked-hover, .hotspot.is-linked-hover")
        .forEach(el => el.classList.remove("is-spoken", "is-linked-hover"));
    setSpokenChoiceIndex(null);
}

let linkedHoverWired = false;
let activeHoverIndex: string | null = null;

function setLinkedHover(index: string | null): void {
    if (typeof document === "undefined") return;
    if (activeHoverIndex === index) return;
    activeHoverIndex = index;
    document.querySelectorAll<HTMLElement>(".choice-btn.is-linked-hover, .hotspot.is-linked-hover")
        .forEach(el => el.classList.remove("is-linked-hover"));
    if (index === null) return;
    const numeric = Number(index);
    if (!Number.isInteger(numeric) || numeric < 0) return;
    for (const el of targetsFor(numeric)) el.classList.add("is-linked-hover");
}

/** Step 6：悬停或聚焦任意卡牌 / 舞台热点时，同步点亮同 data-choice-index 的另一端 */
export function initChoiceLinkHover(): void {
    if (typeof document === "undefined" || linkedHoverWired) return;
    linkedHoverWired = true;
    const resolveIdx = (target: EventTarget | null): string | null => {
        if (!(target instanceof Element)) return null;
        const hit = target.closest<HTMLElement>(TARGET_SELECTOR);
        if (!hit || !isEligibleTarget(hit)) return null;
        return hit.dataset.choiceIndex ?? null;
    };
    document.addEventListener("pointerover", e => {
        setLinkedHover(resolveIdx(e.target));
    });
    document.addEventListener("pointerout", e => {
        const current = resolveIdx(e.target);
        if (current === null) return;
        const next = resolveIdx(e.relatedTarget);
        if (next !== current) setLinkedHover(next);
    });
    document.addEventListener("focusin", e => {
        setLinkedHover(resolveIdx(e.target));
    });
    document.addEventListener("focusout", e => {
        const next = resolveIdx(e.relatedTarget);
        setLinkedHover(next);
    });
}
