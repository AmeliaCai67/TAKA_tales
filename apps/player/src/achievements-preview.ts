import { createAchievementCard } from "./achievement-card";
import { showAchievementReveal } from "./achievement-reveal";
import coralStickerUrl from "./assets/achievements/badge-coral.svg";
import whaleStickerUrl from "./assets/achievements/badge-whale.svg";

const ICON_CORAL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21V9.5"/><path d="M12 15.5C12 13 10.5 12 8.6 11 7 10.2 6.2 8.8 6.4 7"/><path d="M12 12.5C12 10.3 13.3 9.4 14.8 8.4 16.2 7.5 16.9 6.2 16.7 4.6"/><path d="M12 18.5C10.6 18.5 9.2 17.9 8.2 16.8"/></svg>`;
const ICON_SHELL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15.5C4 10.8 7.6 7.5 12 7.5S20 10.8 20 15.5"/><path d="M12 7.5V15.5M7.5 9.3L10.2 14.2M16.5 9.3L13.8 14.2"/><path d="M3.5 15.5H20.5"/></svg>`;
const ICON_WHALE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14c1.8-3.6 6.2-5.4 10.2-4 2.2.8 3.9 2.3 5.8 4-1.9 1.7-3.6 3.2-5.8 4-4 1.4-8.4-.4-10.2-4Z"/><path d="M20 14c1-1.2 1.8-2.6 2-4-1.7.4-3 1.4-4 2.8"/><circle cx="8.4" cy="12.6" r="0.7" fill="currentColor" stroke="none"/></svg>`;

const grid = document.getElementById("preview-grid")!;
const statusEl = document.getElementById("preview-status")!;
const themeToggle = document.getElementById("theme-toggle") as HTMLButtonElement;
const simulateBtn = document.getElementById("simulate-badge") as HTMLButtonElement;

function addPreviewItem(caption: string, card: HTMLElement): void {
    const item = document.createElement("section");
    item.className = "preview-item";
    const label = document.createElement("p");
    label.className = "preview-caption";
    label.textContent = caption;
    const mount = document.createElement("div");
    mount.className = "preview-mount";
    mount.append(card);
    item.append(label, mount);
    grid.append(item);
}

addPreviewItem(
    "已解锁 · 典藏光锥 + 家长锚点",
    createAchievementCard({
        unlocked: true,
        achievement: {
            id: "coral_cleaner",
            name: "珊瑚清理者",
            desc: "不需要潜水服吗？",
            icon: ICON_CORAL,
            iconUrl: coralStickerUrl,
            rarity: "rare",
        },
    }).element,
);

addPreviewItem(
    "已解锁 · 旧数据无锚点（温暖小脚印）",
    createAchievementCard({
        unlocked: true,
        achievement: {
            id: "legacy_no_anchor",
            name: "旧版徽章",
            desc: "你耐心等到了天亮。",
            icon: ICON_SHELL,
            iconUrl: whaleStickerUrl,
        },
    }).element,
);

addPreviewItem(
    "未解锁 · 哑光光晕占位 + 获取线索",
    createAchievementCard({
        unlocked: false,
        achievement: {
            id: "ch05_shell_found",
            name: "辞海拾贝",
            desc: "循着一声叮，找回一枚贝壳。",
            icon: ICON_SHELL,
        },
    }).element,
);

themeToggle.addEventListener("click", () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "eyecare" ? "warm" : "eyecare";
    root.dataset.theme = next;
    themeToggle.textContent = next === "eyecare" ? "主题：护眼模式 (eyecare)" : "主题：原版暖纸 (warm)";
    themeToggle.setAttribute("aria-pressed", String(next === "eyecare"));
});

simulateBtn.addEventListener("click", () => {
    const handle = showAchievementReveal(
        {
            achievement: {
                id: "preview_badge",
                icon: ICON_WHALE,
                iconUrl: whaleStickerUrl,
                name: "了不起的 Daisy",
                desc: "你帮大鲸鱼治好了尾巴。",
                childLine: "你帮大鲸鱼治好了尾巴。",
                rarity: "rare",
            },
            onPlaySound: (phase) => {
                const label = phase === "flip" ? "翻转开始" : phase === "reveal" ? "亮卡定格" : "点击收下";
                statusEl.textContent = `onPlaySound → ${phase}（${label}）；点一下卡片或蒙层，把闪卡收进徽章册。`;
                console.info("[preview] onPlaySound hook fired:", phase);
            },
        },
        {
            target: () => {
                const rect = simulateBtn.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            },
            onCollect: () => {
                statusEl.textContent = "闪卡正在飞进徽章册…";
            },
            onDismiss: () => {
                statusEl.textContent = "闪卡已收进徽章册，可再次点击模拟。";
            },
        },
    );
    if (!handle) statusEl.textContent = "当前环境无法挂载天降闪卡弹出层。";
});
