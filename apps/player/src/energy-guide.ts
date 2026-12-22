// 首次电量说明（A6）：非模态小气泡，锚定能源 HUD。
// 每个孩子／游客全局只自动出现一次（taka_energy_guide_v1_${childId ?? 'guest'}）；
// 非模态：无 scrim、不 inert、不 setOverlayOpen、不暂停故事音频、不抢键盘焦点、不朗读。
// 存储不可用时退化为页面会话内去重（seenThisSession），不因此阻断故事。
import { session } from './session';
import { readingDelay } from './overlays';
import { t } from './i18n';

const KEY_PREFIX = 'taka_energy_guide_v1';
const VISIBLE_MS = 8000; // 8 秒可见时间；readingDelay 只计可见、未被系统浮层占用的时间
const seenThisSession = new Set<string>();

let bubble: HTMLElement | null = null;
let stopTimer: (() => void) | null = null;
let events: AbortController | null = null;

function keyFor(): string {
    return `${KEY_PREFIX}_${session.childId ?? 'guest'}`;
}

/** 切场景／回书架／切孩子／模块 dispose 的统一清理：DOM、计时器与监听器 */
export function disposeEnergyGuide(): void {
    stopTimer?.();
    stopTimer = null;
    events?.abort();
    events = null;
    bubble?.remove();
    bubble = null;
}

function position(): void {
    const el = bubble;
    if (!el || !el.isConnected) return;
    const hud = document.getElementById('core-ico');
    const hudRect = hud?.getBoundingClientRect();
    if (!hudRect || !hudRect.width) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const margin = 12;
    // 优先出现在 HUD 下方；空间不足时夹取到视口内（320px 竖屏／短横屏均不横向溢出）
    let left = Math.max(margin, Math.min(window.innerWidth - w - margin, hudRect.left + hudRect.width / 2 - w / 2));
    const top = Math.max(margin, Math.min(window.innerHeight - h - margin, hudRect.bottom + 8));
    // 横屏 HUD 下方就是收音机的字号和正文；有空间时放到面板左侧。
    const panel = document.querySelector('.book-radio:not(.turned) .radio-panel')?.getBoundingClientRect();
    if (panel?.width && panel.left - w - 8 >= margin) left = Math.min(left, panel.left - w - 8);
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
}

/** 开场场景 updateBatteryHUD() 后由引擎调用；只在气泡实际挂载并可见后才写 seen */
export function maybeShowEnergyGuide(): void {
    disposeEnergyGuide();
    const key = keyFor();
    let seen = seenThisSession.has(key);
    try { seen ||= localStorage.getItem(key) === '1'; } catch { /* session memory still works */ }
    if (seen) return;
    // 下一任务才尝试挂载，让本轮布局和横屏提示的 MutationObserver 先完成。
    // readingDelay 等待浮层关闭／页面回到前台；场景清理会取消这次等待。
    stopTimer = readingDelay(() => {
        stopTimer = null;
        if (key !== keyFor()) return; // 等待期间切孩子，不向新身份展示旧请求
        showEnergyGuide(key);
    }, 0);
}

function ensureEnergyRingInitialized(): void {
    // 首次说明锚定 HUD；若外圈尚未被 engine/main 写入，先兜底为 100% 可见态。
    const arc = document.querySelector('#taka-figure .taka-energy-arc') as SVGCircleElement | null;
    const coverArc = document.querySelector('[data-taka-asset="cover"] .taka-energy-arc') as SVGCircleElement | null;
    if (arc && !arc.getAttribute('stroke-dasharray')) arc.setAttribute('stroke-dasharray', '100 100');
    if (coverArc && !coverArc.getAttribute('stroke-dasharray')) coverArc.setAttribute('stroke-dasharray', '100 100');
}

function showEnergyGuide(key: string): void {
    ensureEnergyRingInitialized();
    const hudRect = document.getElementById('core-ico')?.getBoundingClientRect();
    if (!hudRect || !hudRect.width) return; // HUD 不可见：不挂载、不记 seen
    const el = document.createElement('div');
    el.className = 'energy-guide';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    const text = document.createElement('p');
    text.className = 'energy-guide-text';
    text.textContent = t('engine.energy_guide'); // textContent，不进对话记录、不生成音频
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'energy-guide-dismiss';
    dismiss.textContent = t('engine.energy_guide_dismiss');
    el.append(text, dismiss);
    document.body.append(el);
    bubble = el;
    if (!el.offsetWidth || !el.offsetHeight) { disposeEnergyGuide(); return; } // 实际可见才消耗
    seenThisSession.add(key);
    try { localStorage.setItem(key, '1'); } catch { /* session only */ }
    events = new AbortController();
    dismiss.addEventListener('click', e => {
        e.stopPropagation(); // 非模态：不吞故事区域的点击语义
        disposeEnergyGuide();
    }, { signal: events.signal });
    window.addEventListener('resize', position, { signal: events.signal });
    window.addEventListener('scroll', position, { capture: true, signal: events.signal });
    position();
    stopTimer = readingDelay(disposeEnergyGuide, VISIBLE_MS);
}
