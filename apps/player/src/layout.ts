import { loadLayoutPref } from './settings';
import { setBookMode, isBookMode } from './engine';
import { uiV2Enabled } from './ui-v2';

// ===== 横屏绘本模式分派 =====
// 2.0/3.0 下已移除设置抽屉的布局切换项，不再读取历史 localStorage.taka_layout，
// 按视口方向严格二选一（横屏 bookMode vs 竖屏 portrait-reader），消除窄横屏死区与遗留 vn 锁死。
// 仅在 ?taka_ui_v2=0 回退 1.x 时保留旧的 700px 宽度阈值与偏好设置。
const BOOK_MIN_WIDTH = 700;
const NO_HINT_KEY = "taka_no_rotate_hint";

export function computeBookMode(): boolean {
    const isPortrait = window.matchMedia('(orientation: portrait)').matches;
    if (uiV2Enabled()) return !isPortrait;
    const pref = loadLayoutPref();
    if (pref === "book") return true;
    if (pref === "vn") return false;
    return window.innerWidth >= BOOK_MIN_WIDTH && !isPortrait;
}

/** 窄屏进故事弹「横屏更佳」（不阻塞；勾选不再提示后永久免打扰） */
function maybeRotateHint(): void {
    if (window.innerWidth >= BOOK_MIN_WIDTH || localStorage.getItem(NO_HINT_KEY)) return;
    const el = document.getElementById("rotate-hint")!;
    el.hidden = false;
    document.getElementById("rh-ok")!.onclick = () => {
        if ((document.getElementById("rh-never") as HTMLInputElement).checked) {
            localStorage.setItem(NO_HINT_KEY, "1");
        }
        el.hidden = true;
    };
}

/** 进故事前判定模式；窄屏顺带提示。每次 pickStory 重判（折叠屏在书架页展开/收起后生效） */
export function applyLayout(offerRotateHint = true): void {
    setBookMode(computeBookMode());
    if (!isBookMode() && offerRotateHint) maybeRotateHint();
}
