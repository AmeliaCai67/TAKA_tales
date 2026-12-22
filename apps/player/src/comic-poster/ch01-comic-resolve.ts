export type Ch01EndingId = "ending_a" | "ending_b";
export type Ch01ComicVariantId = "dream" | "homecoming" | "sunset_bond";
export type Ch01PreviewBranch = "ending_a" | "ending_b" | "dream";
export type PosterLang = "zh" | "en";

export interface Ch01ComicMatch {
    id: Ch01ComicVariantId;
    imageFile: "ch01-comic-dream-wind.png" | "ch01-comic-homecoming.png" | "ch01-comic-sunset-bond.png";
    noteKey: "poster.note_dream" | "poster.note_homecoming" | "poster.note_sunset";
    note: string;
    englishWords: string[];
    codex: string[];
}

const NOTES: Record<PosterLang, Record<Ch01ComicVariantId, string>> = {
    zh: {
        dream: "「睡了一觉，还是想看看上面。」",
        homecoming: "「原来风声，是这个样子。」",
        sunset_bond: "「电用完了，但风声完整。」",
    },
    en: {
        dream: "\"I slept, and I still want to see above.\"",
        homecoming: "\"So this is what the wind sounds like.\"",
        sunset_bond: "\"The power is gone, but the wind is whole.\"",
    },
};

const MATCHES: Record<Ch01ComicVariantId, Omit<Ch01ComicMatch, "note">> = {
    dream: {
        id: "dream",
        imageFile: "ch01-comic-dream-wind.png",
        noteKey: "poster.note_dream",
        englishWords: ["dream", "wind"],
        codex: ["梦境", "珊瑚"],
    },
    homecoming: {
        id: "homecoming",
        imageFile: "ch01-comic-homecoming.png",
        noteKey: "poster.note_homecoming",
        englishWords: ["wind", "seagull"],
        codex: ["海鸥", "风"],
    },
    sunset_bond: {
        id: "sunset_bond",
        imageFile: "ch01-comic-sunset-bond.png",
        noteKey: "poster.note_sunset",
        englishWords: ["sunset", "seagull"],
        codex: ["日落", "海鸥"],
    },
};

const CODEX_EN: Record<Ch01ComicVariantId, string[]> = {
    dream: ["Dream", "Coral"],
    homecoming: ["Seagull", "Wind"],
    sunset_bond: ["Sunset", "Seagull"],
};

export function resolveCh01ComicVariant(
    visitedSceneKeys: string[],
    endingId: Ch01EndingId,
    lang: PosterLang = "zh",
): Ch01ComicMatch {
    const id: Ch01ComicVariantId =
        visitedSceneKeys.includes("dream") || visitedSceneKeys.includes("clean_branch")
            ? "dream"
            : endingId === "ending_a"
                ? "homecoming"
                : "sunset_bond";
    const match = MATCHES[id];
    return {
        ...match,
        note: NOTES[lang][id],
        codex: lang === "en" ? CODEX_EN[id] : match.codex,
    };
}

export function ch01PreviewVisit(branch: Ch01PreviewBranch): {
    visitedSceneKeys: string[];
    endingId: Ch01EndingId;
} {
    if (branch === "dream") return { visitedSceneKeys: ["clean_branch", "dream"], endingId: "ending_a" };
    if (branch === "ending_b") return { visitedSceneKeys: ["ending_b"], endingId: "ending_b" };
    return { visitedSceneKeys: ["ending_a"], endingId: "ending_a" };
}
