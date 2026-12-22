// 当前加载的故事包（引擎级单例，替代 demo 里硬编码的全局 storyData）
import type { StoryPack } from "./story";
import type { InputLanguage } from "./input-language";

let current: StoryPack | null = null;

/** 输出语言角色表：AI 回复按「本次输出语言」解析台词归属，不能拿当前加载包（界面语言）的
 *  speakers 去匹配另一种语言的台名——英文包装中文回复时「塔卡：」匹配不上，整段塌 narrator。
 *  /api/generate 的响应带输出语言包的 speakers（服务端按 body.lang 选包），客户端在这里登记。
 *  key = 故事 id + 语言：换包即清，绝不跨章串。 */
const outputSpeakers = new Map<string, Record<string, string>>();

export function setPack(p: StoryPack): void {
    if (current && current.id !== p.id) outputSpeakers.clear();
    current = p;
}

export function pack(): StoryPack {
    if (!current) throw new Error("故事包尚未加载");
    return current;
}

/** 登记一次生成响应的输出语言角色表；空表/缺省（旧服务端）不覆盖已有登记。 */
export function registerSpeakers(storyId: string, lang: InputLanguage, speakers?: Record<string, string>): void {
    if (!speakers || !Object.keys(speakers).length) return;
    outputSpeakers.set(storyId + ":" + lang, speakers);
}

/** 解析台词用的角色表：显式输出语言优先用服务端登记的表；未登记（旧服务端/测试 mock）
 *  回退当前包 speakers（旧行为）。无显式语言 = 定稿正文，始终用当前包。 */
export function speakersFor(lang?: InputLanguage): Record<string, string> {
    const p = pack();
    if (!lang) return p.speakers;
    return outputSpeakers.get(p.id + ":" + lang) ?? p.speakers;
}
