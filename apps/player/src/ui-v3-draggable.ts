// 3.0 横屏对白框全屏自由拖动控制器（带视口边界防丢限制 + 拖拽/点击阈值分离防幼儿误触）
import { uiV3ToonEnabled } from './ui-v3-toon';

const DRAG_THRESHOLD_PX = 10;
const VIEWPORT_MARGIN_PX = 14;

/** 会话级记忆用户拖动后的位置，翻页时保持顺手落点 */
let savedPos: { left: number; top: number } | null = null;

function clampPosition(el: HTMLElement, left: number, top: number): { left: number; top: number } {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();
    const w = Math.max(rect.width, 160);
    const h = Math.max(rect.height, 80);
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, vw - w - VIEWPORT_MARGIN_PX);
    const maxTop = Math.max(VIEWPORT_MARGIN_PX + 56, vh - h - VIEWPORT_MARGIN_PX);
    return {
        left: Math.min(Math.max(VIEWPORT_MARGIN_PX, left), maxLeft),
        top: Math.min(Math.max(VIEWPORT_MARGIN_PX + 56, top), maxTop),
    };
}

function applySavedPosition(el: HTMLElement): void {
    if (!savedPos) return;
    const clamped = clampPosition(el, savedPos.left, savedPos.top);
    savedPos = clamped;
    el.style.left = `${Math.round(clamped.left)}px`;
    el.style.top = `${Math.round(clamped.top)}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.dataset.dragged = '1';
}

/**
 * 为横屏 `.book-radio-caption` 附加全屏自由拖动能力：
 * - 移动距离 <= 10px：放行原有 click（触发重听或单选项推进）
 * - 移动距离 > 10px：进入拖拽态并吞掉本次松手后的 click，防止误触
 */
export function attachDraggableCaption(caption: HTMLElement): () => void {
    if (!uiV3ToonEnabled()) return () => {};

    const ac = new AbortController();
    const sig = { signal: ac.signal };

    // 恢复同会话内拖动位置
    if (savedPos) {
        requestAnimationFrame(() => {
            if (caption.isConnected) applySavedPosition(caption);
        });
    }

    let activePointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;
    let dragging = false;
    let suppressClickUntil = 0;

    caption.addEventListener('pointerdown', (e) => {
        if (!document.body.classList.contains('book-mode')) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if ((e.target as Element | null)?.closest('.codex-link, a, button')) return;
        if (activePointerId !== null) return;

        const rect = caption.getBoundingClientRect();
        activePointerId = e.pointerId;
        startX = e.clientX;
        startY = e.clientY;
        originLeft = rect.left;
        originTop = rect.top;
        dragging = false;

        try {
            caption.setPointerCapture(e.pointerId);
        } catch {
            /* synthetic events */
        }
    }, sig);

    caption.addEventListener('pointermove', (e) => {
        if (activePointerId !== e.pointerId) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!dragging) {
            if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
            dragging = true;
            caption.classList.add('is-dragging');
            caption.dataset.dragged = '1';
        }

        e.preventDefault();
        const next = clampPosition(caption, originLeft + dx, originTop + dy);
        savedPos = next;
        caption.style.left = `${Math.round(next.left)}px`;
        caption.style.top = `${Math.round(next.top)}px`;
        caption.style.right = 'auto';
        caption.style.bottom = 'auto';
    }, sig);

    const endDrag = (e: PointerEvent) => {
        if (activePointerId !== e.pointerId) return;
        activePointerId = null;
        if (dragging) {
            dragging = false;
            caption.classList.remove('is-dragging');
            suppressClickUntil = performance.now() + 260;
        }
        try {
            if (caption.hasPointerCapture(e.pointerId)) caption.releasePointerCapture(e.pointerId);
        } catch {
            /* ignore */
        }
    };

    caption.addEventListener('pointerup', endDrag, sig);
    caption.addEventListener('pointercancel', endDrag, sig);

    // 捕获阶段拦截拖拽松手后的误触 click
    caption.addEventListener('click', (e) => {
        if (performance.now() < suppressClickUntil) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, { capture: true, signal: ac.signal });

    let lastPortrait = typeof window.matchMedia === 'function'
        ? window.matchMedia('(orientation: portrait)').matches
        : false;
    window.addEventListener('resize', () => {
        const nextPortrait = typeof window.matchMedia === 'function'
            ? window.matchMedia('(orientation: portrait)').matches
            : false;
        if (nextPortrait !== lastPortrait) {
            lastPortrait = nextPortrait;
            savedPos = null;
            if (caption.isConnected) {
                caption.style.left = '';
                caption.style.top = '';
                caption.style.right = '';
                caption.style.bottom = '';
                delete caption.dataset.dragged;
            }
            return;
        }
        if (caption.isConnected && savedPos) applySavedPosition(caption);
    }, sig);

    return () => {
        ac.abort();
    };
}
