// Scene-local voice discovery and daily hint. P0-2（spec §5.2）：只在网页语音入口真实可见时
// 挂载（调用方 gate 在 voiceCapable）；引导解释 slide 单模式，不宣传打字退路；20s 打字救援已删除。
import { reportEvent } from './events';
import { t } from './i18n';
import type { Scene } from './story';
interface DiscoveryContext {
    scene: Scene; box: HTMLElement; fab: HTMLElement;
    bookMode: boolean; inlineGuide: boolean; sceneKey: string;
}
export function mountVoiceDiscovery(ctx: DiscoveryContext): { dispose(): void; dismiss(silent?: boolean): void } {
    const { scene, box, fab, bookMode, inlineGuide, sceneKey: currentSceneKey } = ctx;
    const cleanupTasks: (() => void)[] = [];
    let dismissGuide: ((silent?: boolean) => void) | null = null;
    const solo = !(scene.choices && scene.choices.length); // 专属场景：话筒是唯一推进通路
    const guided = localStorage.getItem("taka_voice_guided") === "1";
    // 漏斗顶层：曝光（进 freeInput 场景且语音滑条真实可见）。
    reportEvent({ type: "voice_fab_shown", scene_key: currentSceneKey,
                       payload: { solo, book: bookMode, guided, hotspot: false } });
    // 每日一次的首次引导（VN/竖屏/绘本的真实滑条都在选项区内）。
    const today = new Date().toLocaleDateString("sv"); // YYYY-MM-DD 本地日
    if (!guided && localStorage.getItem("taka_voice_guide_day") !== today) {
        localStorage.setItem("taka_voice_guide_day", today);
        reportEvent({ type: "voice_guide_shown", scene_key: currentSceneKey });
        fab.classList.add("guiding");
        const bubble = document.createElement("div");
        bubble.className = "mic-guide-bubble";
        const main = document.createElement("div");
        main.textContent = t(solo ? "engine.voice_guide_solo" : "engine.voice_guide");
        const sub = document.createElement("div");
        sub.className = "mgb-sub";
        sub.textContent = t("engine.voice_guide_sub");
        bubble.append(main, sub);
        document.body.appendChild(bubble);
        if (inlineGuide) {
            // VN/竖屏/绘本的真实滑条都在选项区内，引导气泡也放在面板内跟随布局
            bubble.classList.add('guide-inline');
            box.appendChild(bubble);
        }
        const dismiss = (silent?: boolean) => {
            if (!bubble.isConnected) return;
            bubble.classList.add("bye");
            setTimeout(() => bubble.remove(), 400);
            fab.classList.remove("guiding");
            if (!silent) reportEvent({ type: "voice_guide_dismissed", scene_key: currentSceneKey });
        };
        dismissGuide = dismiss;
        const t8 = setTimeout(() => dismiss(), 8000);
        const onDocDown = () => dismiss();
        const tArm = setTimeout(() => document.addEventListener("pointerdown", onDocDown, { once: true }), 300); // 延迟武装，防当前点击即触发
        cleanupTasks.push(() => { clearTimeout(t8); clearTimeout(tArm); document.removeEventListener("pointerdown", onDocDown); bubble.remove(); });
        // 旧 onboarding/voice-guide.mp3 已过时：本包停止播放，不新增 TTS 请求。
    }

    return {
        dispose() { cleanupTasks.forEach(fn => fn()); fab.classList.remove('awaiting', 'guiding'); },
        dismiss(silent) { dismissGuide?.(silent); },
    };
}
