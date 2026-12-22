import type { ComicPosterData } from "./types";

const doodle = (inner: string) =>
    `<svg viewBox="0 0 120 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;

function panels(naming: string, choice: string, doodleCaption: string): ComicPosterData["panels"] {
    return [
        { kind: "name", label: "命名", title: naming, body: "孩子留下的名字" },
        { kind: "choice", label: "选择", title: choice, body: "这一章孩子决定的路" },
        { kind: "doodle", label: "涂鸦", title: doodleCaption, body: "手绘槽位" },
    ];
}

export const COMIC_POSTER_CHAPTERS: ComicPosterData[] = [
    {
        chapterId: "ch01",
        chapterNo: "第一章",
        chapterTitle: "第一次听见风声",
        heroLabel: "海鸥与太阳",
        heroImage: "./stories/ch01-wind/cover.jpg",
        heroHint: "海鸥 · 太阳",
        childName: "阿禾",
        naming: "风的名字：「轻轻」",
        choice: "一起上去吧",
        doodleCaption: "海面上的小太阳",
        doodleSvg: doodle(
            '<circle cx="86" cy="22" r="12" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<path d="M18 52c10-8 22-8 32 0s22 8 32 0 22-8 28 0" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<path d="M30 34c8-10 18-8 22 0" fill="none" stroke="currentColor" stroke-width="2"/>',
        ),
        panels: panels("风的名字：「轻轻」", "一起上去吧", "海面上的小太阳"),
        codex: ["海鸥", "珊瑚"],
        englishWords: ["wind", "seagull"],
        takaNote: "风从海面过来。我们听见了。",
        siteHost: "takatales.com",
    },
    {
        chapterId: "ch02",
        chapterNo: "第二章",
        chapterTitle: "抹香鲸",
        heroLabel: "鲸鱼",
        heroImage: "./stories/ch02-whale/cover.jpg",
        heroHint: "抹香鲸",
        childName: "阿禾",
        naming: "鲸歌的名字：「远远」",
        choice: "先听完这首歌",
        doodleCaption: "一条慢慢游的鲸",
        doodleSvg: doodle(
            '<path d="M18 46c16-18 48-22 70-8 8 6 10 14 4 18-18 8-50 6-70-4-6-3-8-4-4-6z" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<path d="M88 40c8-8 16-8 20-2" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="40" cy="42" r="2" fill="currentColor"/>',
        ),
        panels: panels("鲸歌的名字：「远远」", "先听完这首歌", "一条慢慢游的鲸"),
        codex: ["抹香鲸", "彩虹"],
        englishWords: ["whale", "song"],
        takaNote: "鲸在深处唱歌。我们听见了。",
        siteHost: "takatales.com",
    },
    {
        chapterId: "ch03",
        chapterNo: "第三章",
        chapterTitle: "造铆钉的机器人",
        heroLabel: "小钉",
        heroImage: "./stories/ch03-rivet/cover.jpg",
        heroHint: "小钉",
        childName: "阿禾",
        naming: "它的名字：「小钉」",
        choice: "留下来帮它看灯",
        doodleCaption: "一颗亮着的铆钉",
        doodleSvg: doodle(
            '<rect x="46" y="18" width="28" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<path d="M60 36v26" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="60" cy="66" r="6" fill="none" stroke="currentColor" stroke-width="2"/>',
        ),
        panels: panels("它的名字：「小钉」", "留下来帮它看灯", "一颗亮着的铆钉"),
        codex: ["铆钉"],
        englishWords: ["rivet", "light"],
        takaNote: "小钉还在。灯还亮着。",
        siteHost: "takatales.com",
    },
    {
        chapterId: "ch04",
        chapterNo: "第四章",
        chapterTitle: "你好，757",
        heroLabel: "海底隧道",
        heroImage: "./stories/ch04-hello757/cover.jpg",
        heroHint: "海底隧道",
        childName: "阿禾",
        naming: "灯的名字：「一盏盏」",
        choice: "沿着灯光走过去",
        doodleCaption: "隧道里的一排灯",
        doodleSvg: doodle(
            '<path d="M16 58c20-28 68-28 88 0" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="36" cy="40" r="3" fill="currentColor"/>' +
            '<circle cx="60" cy="34" r="3" fill="currentColor"/>' +
            '<circle cx="84" cy="40" r="3" fill="currentColor"/>',
        ),
        panels: panels("灯的名字：「一盏盏」", "沿着灯光走过去", "隧道里的一排灯"),
        codex: ["农场的猫", "蜜蜂和蝴蝶"],
        englishWords: ["tunnel", "light"],
        takaNote: "隧道很长。灯一盏一盏亮。",
        siteHost: "takatales.com",
    },
    {
        chapterId: "ch05",
        chapterNo: "第五章",
        chapterTitle: "迷路的小海獭",
        heroLabel: "专属名小海獭",
        heroImage: "./stories/ch05-lost-otter/cover.jpg",
        heroHint: "小海獭 · 豆豆",
        childName: "阿禾",
        naming: "海獭的名字：「豆豆」",
        choice: "先找到它，再一起回家",
        doodleCaption: "抱着贝壳的豆豆",
        doodleSvg: doodle(
            '<ellipse cx="58" cy="46" rx="22" ry="16" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="50" cy="42" r="2" fill="currentColor"/>' +
            '<circle cx="64" cy="42" r="2" fill="currentColor"/>' +
            '<path d="M78 50c10 2 16 10 10 16" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="86" cy="62" r="5" fill="none" stroke="currentColor" stroke-width="2"/>',
        ),
        panels: panels("海獭的名字：「豆豆」", "先找到它，再一起回家", "抱着贝壳的豆豆"),
        codex: ["加冰机", "大食堂"],
        englishWords: ["otter", "name"],
        takaNote: "它有名字了。名字是孩子给的。",
        siteHost: "takatales.com",
    },
    {
        chapterId: "ch06",
        chapterNo: "第六章",
        chapterTitle: "去看火箭",
        heroLabel: "火箭",
        heroHint: "火箭 · 占位主图",
        childName: "阿禾",
        naming: "火箭的名字：「慢慢」",
        choice: "先看看天，再决定点火",
        doodleCaption: "还没点火的火箭",
        doodleSvg: doodle(
            '<path d="M60 12c10 12 12 28 8 42H52c-4-14-2-30 8-42z" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<path d="M52 54l-10 12h16M68 54l10 12H62" fill="none" stroke="currentColor" stroke-width="2"/>' +
            '<circle cx="60" cy="34" r="4" fill="none" stroke="currentColor" stroke-width="2"/>',
        ),
        panels: panels("火箭的名字：「慢慢」", "先看看天，再决定点火", "还没点火的火箭"),
        codex: ["火箭"],
        englishWords: ["rocket", "sky"],
        takaNote: "火箭还没点火。我们先看看天。",
        siteHost: "takatales.com",
    },
];

export function comicPosterByChapter(chapterId: string): ComicPosterData {
    return COMIC_POSTER_CHAPTERS.find((item) => item.chapterId === chapterId) ?? COMIC_POSTER_CHAPTERS[0];
}
