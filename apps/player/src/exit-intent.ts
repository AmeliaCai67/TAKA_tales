// P0-1（spec §4.3）语音退出意图的本地匹配：不调模型，不审计为生成。
// 只吃最终转写（调用方负责：interim 片段不进这里）；规范化后做短语包含匹配，
// 命中位紧邻否定词的算否定句（「我不想回去了」不得误触发，spec §4.3）。
const ZH_PHRASES = [
    "我们回去吧", "回去吧", "回去了", "我要回去",
    "不想看了", "不想听了", "不想玩了", "不玩了", "先这样吧",
    "我要睡觉了", "睡觉了", "明天再看",
];
const EN_PHRASES = [
    "go back", "go home", "back to the shelf",
    "time for bed", "bedtime", "go to sleep", "sleep now",
    "see you tomorrow", "that's enough", "that's all for today", "stop reading",
];

/** 中文：去空白与标点后匹配；命中位前 2 字内出现 不/没/别/勿 视为否定。 */
function matchZh(raw: string): boolean {
    const text = raw.replace(/[\s，。！？、；：,.!?;:'’"“”…—\-_（）()~《》]/g, "");
    for (const phrase of ZH_PHRASES) {
        let i = text.indexOf(phrase);
        while (i !== -1) {
            const prev = text.slice(Math.max(0, i - 2), i);
            if (!/[不没别勿]/.test(prev)) return true;
            i = text.indexOf(phrase, i + 1);
        }
    }
    return false;
}

/** 英文：小写、保留撇号，按空格边界匹配；命中前窗内出现 not/n't/never/no 视为否定。 */
function matchEn(raw: string): boolean {
    const text = " " + raw.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z'\s]/g, " ").replace(/\s+/g, " ").trim() + " ";
    for (const phrase of EN_PHRASES) {
        const needle = ` ${phrase} `;
        let i = text.indexOf(needle);
        while (i !== -1) {
            const prev = text.slice(Math.max(0, i - 16), i);
            if (!/(not|n't|never|\bno\s)/.test(prev)) return true;
            i = text.indexOf(needle, i + 1);
        }
    }
    return false;
}

/** 最终转写是否表达明确退出意图（「我们回去吧」/ "Let's go back" 一类）。 */
export function matchesExitIntent(raw: string): boolean {
    if (!raw.trim()) return false;
    return matchZh(raw) || matchEn(raw);
}
