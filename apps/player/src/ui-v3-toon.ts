// 3.0 三渲二全画幅无边界舞台总开关（无循环依赖叶子模块）
// 默认开启；URL 带 ?taka_ui_v3_toon=0 可回退 2.0 对比验收。

let cachedUiV3Toon: boolean | null = null;

export function uiV3ToonEnabled(): boolean {
    if (cachedUiV3Toon !== null) return cachedUiV3Toon;
    try {
        const override = new URLSearchParams(globalThis.location.search).get('taka_ui_v3_toon');
        if (override === '1' || override === '0') localStorage.setItem('taka_ui_v3_toon', override);
        cachedUiV3Toon = localStorage.getItem('taka_ui_v3_toon') !== '0';
    } catch {
        cachedUiV3Toon = true;
    }
    return cachedUiV3Toon;
}

export function initUiV3Toon(): boolean {
    const on = uiV3ToonEnabled();
    document.documentElement.dataset.uiV3Toon = on ? '1' : '0';
    document.body.classList.toggle('ui-v3-toon', on);
    return on;
}

/** WebGL 挂载失败时关掉本页 3.0：清内存缓存，热点与对白框回到 2.0。 */
export function disableUiV3Toon(): void {
    cachedUiV3Toon = false;
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.uiV3Toon = '0';
    document.body?.classList.remove('ui-v3-toon', 'ui-v3-toon-webgl', 'ui-v3-3d-choices');
}
