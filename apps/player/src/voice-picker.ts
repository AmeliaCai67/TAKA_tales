// 声线选择的临时开关（2026-12-08）：声线还在调整，本包暂不开放。
// 默认关；?taka_voice_picker=1 打开并记住，=0 关掉。
// 关闭时设置面板与换装工作台都不出选声线入口，播放也回落默认经典声线。
export function voicePickerEnabled(): boolean {
    try {
        const params = new URLSearchParams(globalThis.location.search);
        const raw = params.get("taka_voice_picker");
        if (raw === "1" || raw === "0") {
            localStorage.setItem("taka_voice_picker", raw);
            return raw === "1";
        }
        return localStorage.getItem("taka_voice_picker") === "1";
    } catch {
        return false;
    }
}
