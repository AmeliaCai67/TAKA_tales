// A4（spec: docs/plans/2026-11-13-a4-a5-p0-interaction-spec.md §2.1）：
// 所有输入通道（网页 ASR / 家长代写 / 系统输入法转写）的最终文本统一按字符规则判定语言。
// 纯函数、零依赖：不为输入调用 LLM，默认语言固定 zh（不回退到界面语言）。
export type InputLanguage = "zh" | "en";

/** 短输入与低空格输入不做脚本多数判断——孩子说「hellohello」也是中文语境的一句话。
 *  规则：trim 后 ≤20 字符或普通空格（U+0020）<2 个 → 直接 zh；过双门槛才数汉字 vs 拉丁字母，
 *  多者胜；平局或两者皆无 → zh。标点、数字不参与多数判断。 */
export function detectInputLanguage(text: string): InputLanguage {
    const trimmed = text.trim();
    if (trimmed.length <= 20) return "zh";
    let spaces = 0;
    for (const ch of trimmed) if (ch === " ") spaces++;
    if (spaces < 2) return "zh";
    let han = 0, latin = 0;
    for (const ch of trimmed) {
        if (/\p{Script=Han}/u.test(ch)) han++;
        else if (/[A-Za-z]/u.test(ch)) latin++;
    }
    return latin > han ? "en" : "zh";
}
