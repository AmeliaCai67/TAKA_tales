export type PosterRatio = "3:4" | "9:16";
export type PosterLayout = "comic" | "card" | "cover";
export type PosterTheme = "warm" | "eyecare";
export type PosterSkin = "paper" | "street";

export interface ComicPosterPanel {
    kind: "name" | "choice" | "doodle";
    label: string;
    title: string;
    body?: string;
}

export interface ComicPosterData {
    chapterId: string;
    chapterNo: string;
    chapterTitle: string;
    heroLabel: string;
    heroImage?: string;
    /** 有值时主画幅改渲三格小漫画，无图回退到封面。 */
    comicImageUrl?: string;
    /** 街头皮肤右上角贴纸文案，例如 ENDING A · 归乡线 */
    streetBadge?: string;
    lang?: "zh" | "en";
    heroHint: string;
    childName: string;
    naming: string;
    choice: string;
    doodleCaption: string;
    doodleSvg: string;
    /** 孩子涂装的塔卡或后续生图资产。有值时渲染进右下角槽位。 */
    customTakaImageUrl?: string;
    panels: ComicPosterPanel[];
    codex: string[];
    englishWords: string[];
    takaNote: string;
    siteHost: string;
}

export interface ComicPosterMountOptions {
    ratio?: PosterRatio;
    layout?: PosterLayout;
}

export const POSTER_FONT =
    '"LXGW WenKai","STKaiti","KaiTi","Kaiti SC","Songti SC","STSong","PingFang SC",serif';

export function posterSize(ratio: PosterRatio): { width: number; height: number } {
    return ratio === "9:16" ? { width: 1080, height: 1920 } : { width: 1080, height: 1440 };
}

export function isCoverLayout(layout: PosterLayout): boolean {
    return layout === "card" || layout === "cover";
}

export function resolvePosterSkin(layout: PosterLayout, data: ComicPosterData): PosterSkin {
    return layout === "comic" && data.comicImageUrl ? "street" : "paper";
}

export const POSTER_STREET_FONT =
    '"PingFang SC","Hiragino Sans GB","Heiti SC","STHeiti","Microsoft YaHei",sans-serif';
