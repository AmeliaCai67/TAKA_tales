// 全屏 Game Mode 的几何基线：交互画幅按原画比例 contain，坐标统一 image 空间 0–100。
// 本模块不做任何 0.58 / 0.66 之类的内容比例假设——比例只来自原画 naturalWidth/naturalHeight。
export interface GameRect { left: number; top: number; width: number; height: number }

export const DEFAULT_ART_RATIO = 16 / 9;
export const LAYOUT_VERSION = 2;

const ratios = new Map<string, number>();

export function containRect(viewW: number, viewH: number, ratio: number): GameRect {
    const width = Math.min(viewW, viewH * ratio);
    const height = width / ratio;
    return { left: (viewW - width) / 2, top: (viewH - height) / 2, width, height };
}

/** 原画真实比例；加载失败回退 16:9（不阻塞舞台出现）。 */
export function artRatio(url: string): Promise<number> {
    const cached = ratios.get(url);
    if (cached) return Promise.resolve(cached);
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
            const ratio = img.naturalWidth && img.naturalHeight
                ? img.naturalWidth / img.naturalHeight
                : DEFAULT_ART_RATIO;
            ratios.set(url, ratio);
            resolve(ratio);
        };
        img.onerror = () => resolve(DEFAULT_ART_RATIO);
        img.src = url;
    });
}
