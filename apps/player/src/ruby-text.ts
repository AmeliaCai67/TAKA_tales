// 共享拼音注音渲染器（2026-10-30 竖屏段落改造 Task 2）
//
// 数据契约：任何需要孩子阅读的定稿中文文案（分页正文、选项、聆听按钮、玩法说明……）
// 都可以携带一份 PinyinAnnotation——与原文按 Unicode 码点逐个对齐的音节数组 + 人工审核标记。
// 渲染器不复制正文、不自动猜拼音：调用方负责把原文放进容器（含换行），
// applyRuby 只在装饰后的容器文本仍与原文逐字一致时才包 <ruby>；任何一道闸不过都不显示注音。

export interface PinyinAnnotation {
    pinyin: Array<string | null>; // 每个码点一项；null = 该字符不注音（标点/数字/英文不强行配置）
    reviewed: boolean;            // 人工校对通过后才允许公开展示注音
}

export type RubyIssue =
    | 'unreviewed'      // 无标注或未审核：合法状态，静默不渲染，不算告警
    | 'length-mismatch' // 标注长度与原文码点数不一致：数据坏了
    | 'text-drift'      // 装饰后容器文本与原文不一致（如装饰改写了正文/换行）：拒绝注音防错位
    | 'coverage-gap';   // 已审核页仍有汉字无音节：渲染继续（裸字兜底），但数据该补

export interface RubyResult {
    applied: boolean;
    issues: RubyIssue[];
}

const isHan = (ch: string) => ch >= '\u4e00' && ch <= '\u9fff';

function warnDev(tag: string, issues: RubyIssue[]): void {
    if (!import.meta.env?.DEV) return;
    const real = issues.filter(i => i !== 'unreviewed');
    if (real.length) console.warn(`[ruby:${tag}] 注音未渲染或不完整: ${real.join(', ')}`);
}

/** 把容器内现有文本节点逐字包成 ruby；原文由调用方预先放入容器。失败时不改动容器。 */
export function applyRuby(root: HTMLElement, text: string,
                          annotation: PinyinAnnotation | null | undefined, tag = 'ruby'): RubyResult {
    const issues: RubyIssue[] = [];
    if (root.matches('button,[role="button"]')) root.setAttribute('aria-label', text);
    if (!annotation || !annotation.reviewed) {
        issues.push('unreviewed');
        return { applied: false, issues };
    }
    if (annotation.pinyin.length !== Array.from(text).length) issues.push('length-mismatch');
    if (root.textContent !== text) issues.push('text-drift');
    if (issues.length) {
        warnDev(tag, issues);
        return { applied: false, issues };
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    let offset = 0;
    let gap = false;
    for (const node of nodes) {
        const fragment = document.createDocumentFragment();
        for (const char of Array.from(node.data)) {
            const syllable = annotation.pinyin[offset++];
            if (!syllable) {
                if (isHan(char)) gap = true;
                fragment.append(document.createTextNode(char));
                continue;
            }
            const ruby = document.createElement('ruby');
            ruby.append(document.createTextNode(char));
            const rt = document.createElement('rt');
            rt.textContent = syllable;
            ruby.append(rt);
            fragment.append(ruby);
        }
        node.replaceWith(fragment);
    }
    if (gap) issues.push('coverage-gap');
    warnDev(tag, issues);
    return { applied: true, issues };
}
