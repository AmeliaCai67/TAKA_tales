import { exportComicPosterPng } from "./export";
import { posterCopy } from "./poster-copy";
import type { ComicPosterData, PosterLayout, PosterRatio } from "./types";

export interface PosterSaveOptions {
    ratio: PosterRatio;
    layout: PosterLayout;
}

const SHARE_TIMEOUT_MS = 20_000;

function isAbortError(err: unknown): boolean {
    return err instanceof DOMException && err.name === "AbortError";
}

function coarsePointer(): boolean {
    try {
        return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    } catch {
        return false;
    }
}

async function sharePosterFile(file: File, title: string): Promise<"shared" | "cancelled" | "fallback"> {
    if (!coarsePointer() || typeof navigator.share !== "function" || typeof navigator.canShare !== "function") {
        return "fallback";
    }
    if (!navigator.canShare({ files: [file] })) return "fallback";
    let timer = 0;
    try {
        await Promise.race([
            navigator.share({ files: [file], title }),
            new Promise<never>((_, reject) => {
                timer = window.setTimeout(() => reject(new Error("share timeout")), SHARE_TIMEOUT_MS);
            }),
        ]);
        return "shared";
    } catch (err) {
        return isAbortError(err) ? "cancelled" : "fallback";
    } finally {
        window.clearTimeout(timer);
    }
}

export function attachChapterPosterSave(
    overlay: HTMLElement,
    data: ComicPosterData,
    options: PosterSaveOptions,
): void {
    const c = posterCopy(data.lang === "en" ? "en" : "zh");
    const closeBtn = overlay.querySelector<HTMLButtonElement>(".comic-poster-close");
    if (!closeBtn || overlay.querySelector(".comic-poster-save")) return;

    const actions = document.createElement("div");
    actions.className = "comic-poster-actions";
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "comic-poster-save";
    saveBtn.textContent = c.save;
    closeBtn.before(actions);
    actions.append(saveBtn, closeBtn);

    const panel = document.createElement("div");
    panel.className = "comic-poster-save-panel";
    panel.hidden = true;
    panel.setAttribute("role", "group");

    const previewImg = document.createElement("img");
    previewImg.className = "comic-poster-save-preview";
    previewImg.alt = data.chapterTitle;

    const hint = document.createElement("p");
    hint.className = "comic-poster-save-hint";
    hint.textContent = c.save_hint;

    const row = document.createElement("div");
    row.className = "comic-poster-save-row";
    const downloadLink = document.createElement("a");
    downloadLink.className = "comic-poster-download";
    downloadLink.textContent = c.save_to_file;
    const hidePanelBtn = document.createElement("button");
    hidePanelBtn.type = "button";
    hidePanelBtn.className = "comic-poster-save-dismiss";
    hidePanelBtn.textContent = "×";
    hidePanelBtn.setAttribute("aria-label", c.close);
    hidePanelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        panel.hidden = true;
    });
    row.append(downloadLink, hidePanelBtn);
    panel.append(previewImg, hint, row);
    panel.addEventListener("click", (e) => e.stopPropagation());
    overlay.append(panel);

    let previewUrl: string | null = null;
    const clearPreviewUrl = () => {
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }
    };

    let warmBlob: Blob | null = null;
    const warmTimer = window.setTimeout(() => {
        void exportComicPosterPng(data, { ratio: options.ratio, layout: options.layout, themeRoot: document.documentElement })
            .then((blob) => { warmBlob = blob; })
            .catch(() => {});
    }, 150);

    const showFallback = (blob: Blob, filename: string, downloaded = false) => {
        clearPreviewUrl();
        previewUrl = URL.createObjectURL(blob);
        previewImg.src = previewUrl;
        downloadLink.href = previewUrl;
        downloadLink.download = filename;
        hint.textContent = downloaded ? c.save_downloaded : c.save_hint;
        panel.hidden = false;
    };

    const showError = () => {
        hint.textContent = c.save_failed;
        panel.hidden = false;
    };

    saveBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        saveBtn.textContent = c.saving;
        try {
            const blob = warmBlob ?? await exportComicPosterPng(data, {
                ratio: options.ratio,
                layout: options.layout,
                themeRoot: document.documentElement,
            });
            const filename = `taka-${data.chapterId || "poster"}-${options.ratio.replace(":", "x")}.png`;
            const file = new File([blob], filename, { type: "image/png" });
            const result = await sharePosterFile(file, data.chapterTitle);
            if (result === "cancelled" || result === "shared") return;
            showFallback(blob, filename, true);
            downloadLink.click();
        } catch {
            showError();
        } finally {
            if (saveBtn.isConnected) {
                saveBtn.disabled = false;
                saveBtn.textContent = c.save;
            }
        }
    });

    const prevRemove = overlay.remove.bind(overlay);
    overlay.remove = () => {
        clearTimeout(warmTimer);
        clearPreviewUrl();
        prevRemove();
    };
}
