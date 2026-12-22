import dreamWindUrl from "./assets/ch01-comic-dream-wind.png?url";
import homecomingUrl from "./assets/ch01-comic-homecoming.png?url";
import sunsetBondUrl from "./assets/ch01-comic-sunset-bond.png?url";
import {
    resolveCh01ComicVariant,
    type Ch01ComicMatch,
    type Ch01EndingId,
    type PosterLang,
} from "./ch01-comic-resolve";
import type { ComicPosterData } from "./types";

export {
    ch01PreviewVisit,
    resolveCh01ComicVariant,
    type Ch01ComicMatch,
    type Ch01ComicVariantId,
    type Ch01EndingId,
    type Ch01PreviewBranch,
    type PosterLang,
} from "./ch01-comic-resolve";

const IMAGE_URLS: Record<Ch01ComicMatch["imageFile"], string> = {
    "ch01-comic-dream-wind.png": dreamWindUrl,
    "ch01-comic-homecoming.png": homecomingUrl,
    "ch01-comic-sunset-bond.png": sunsetBondUrl,
};

export interface Ch01ComicVariant extends Ch01ComicMatch {
    imageUrl: string;
}

export function resolveCh01ComicVariantWithUrl(
    visitedSceneKeys: string[],
    endingId: Ch01EndingId,
    lang: PosterLang = "zh",
): Ch01ComicVariant {
    const match = resolveCh01ComicVariant(visitedSceneKeys, endingId, lang);
    return { ...match, imageUrl: IMAGE_URLS[match.imageFile] };
}

export function applyCh01ComicVariant(
    data: ComicPosterData,
    visitedSceneKeys: string[],
    endingId: Ch01EndingId,
    lang: PosterLang = "zh",
): ComicPosterData {
    const variant = resolveCh01ComicVariantWithUrl(visitedSceneKeys, endingId, lang);
    return {
        ...data,
        comicImageUrl: variant.imageUrl,
        takaNote: variant.note,
        englishWords: variant.englishWords,
        codex: variant.codex,
        heroLabel: variant.id,
        streetBadge: streetBadgeFor(variant.id, lang),
        lang,
    };
}

function streetBadgeFor(id: Ch01ComicMatch["id"], lang: PosterLang): string {
    if (id === "dream") return lang === "en" ? "DREAM · Hidden dream" : "DREAM · 梦境彩蛋";
    if (id === "sunset_bond") return lang === "en" ? "ENDING B · Sunset bond" : "ENDING B · 日落羁绊";
    return lang === "en" ? "ENDING A · Homecoming" : "ENDING A · 归乡线";
}
