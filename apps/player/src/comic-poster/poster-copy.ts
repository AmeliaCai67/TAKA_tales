import type { PosterLang } from "./ch01-comic-resolve";

const COPY = {
    zh: {
        chapter_n: (n: number) => `第 ${n} 章`,
        join_and: "与",
        my_choice: (choice: string) => `我的选择：「${choice}」`,
        child_left: (name: string) => `${name} 留下的`,
        a_child: "一个孩子",
        close: "关闭海报",
        save: "保存照片",
        saving: "生成中…",
        save_to_file: "下载图片",
        save_hint: "可长按图片选「存储图像」存入相册，或点下方下载图片",
        save_downloaded: "图片已下载，可点「下载图片」重新保存，或长按上方图片存储",
        save_failed: "图片生成失败，请重试",
        qr_alt: (host: string) => `${host} 二维码`,
        taka_alt: "涂装塔卡",
        comic_alt: (title: string) => `${title} 三格小漫画`,
        choice_prefix: "我的选择",
    },
    en: {
        chapter_n: (n: number) => `Chapter ${n}`,
        join_and: " & ",
        my_choice: (choice: string) => `My choice: "${choice}"`,
        child_left: (name: string) => `Left by ${name}`,
        a_child: "A child",
        close: "Close poster",
        save: "Save photo",
        saving: "Rendering…",
        save_to_file: "Download PNG",
        save_hint: "Long-press or right-click the image to save it to your photos, or download it below",
        save_downloaded: "Image downloaded. Click Download below to save it again",
        save_failed: "Could not render image. Please retry.",
        qr_alt: (host: string) => `${host} QR code`,
        taka_alt: "Painted TAKA",
        comic_alt: (title: string) => `${title} three-panel comic`,
        choice_prefix: "My choice",
    },
} as const;

export function posterCopy(lang: PosterLang = "zh") {
    return COPY[lang];
}
