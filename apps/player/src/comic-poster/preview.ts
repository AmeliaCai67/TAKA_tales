import "./comic-poster.css";
import "./street-poster.css";
import "./preview.css";
import { applyCh01ComicVariant, ch01PreviewVisit, type Ch01PreviewBranch } from "./ch01-comic-variant";
import { downloadComicPoster, exportComicPosterPng } from "./export";
import { COMIC_POSTER_CHAPTERS, comicPosterByChapter } from "./mock";
import { mountComicPoster } from "./render";
import { resolvePosterSkin, type ComicPosterData, type PosterLayout, type PosterRatio, type PosterTheme } from "./types";

function must<T extends Element>(selector: string): T {
    const node = document.querySelector<T>(selector);
    if (!node) throw new Error(`预览页缺少 ${selector}`);
    return node;
}

const chapterSelect = must<HTMLSelectElement>("#chapter");
const branchWrap = must<HTMLElement>("#ch01-branch-wrap");
const branchSelect = must<HTMLSelectElement>("#ch01-branch");
const ratioSelect = must<HTMLSelectElement>("#ratio");
const themeSelect = must<HTMLSelectElement>("#theme");
const layoutSelect = must<HTMLSelectElement>("#layout");
const exportBtn = must<HTMLButtonElement>("#export");
const stage = must<HTMLElement>("#stage");
const status = must<HTMLElement>("#status");
const preview = must<HTMLElement>("#export-preview");
const previewImg = must<HTMLImageElement>("#export-image");

for (const chapter of COMIC_POSTER_CHAPTERS) {
    const option = document.createElement("option");
    option.value = chapter.chapterId;
    option.textContent = `${chapter.chapterNo} · ${chapter.chapterTitle}`;
    chapterSelect.append(option);
}

function currentRatio(): PosterRatio {
    return ratioSelect.value === "9:16" ? "9:16" : "3:4";
}

function currentLayout(): PosterLayout {
    if (layoutSelect.value === "comic") return "comic";
    if (layoutSelect.value === "card") return "card";
    return "cover";
}

function currentTheme(): PosterTheme {
    return themeSelect.value === "eyecare" ? "eyecare" : "warm";
}

function currentBranch(): Ch01PreviewBranch {
    if (branchSelect.value === "ending_b" || branchSelect.value === "dream") return branchSelect.value;
    return "ending_a";
}

function currentPosterData(): ComicPosterData {
    const data = comicPosterByChapter(chapterSelect.value);
    if (data.chapterId !== "ch01" || currentLayout() !== "comic") return data;
    const visit = ch01PreviewVisit(currentBranch());
    return applyCh01ComicVariant(data, visit.visitedSceneKeys, visit.endingId);
}

function syncFromQuery(): void {
    const query = new URLSearchParams(location.search);
    const chapter = query.get("chapter");
    const ratio = query.get("ratio");
    const theme = query.get("theme");
    const layout = query.get("layout");
    const branch = query.get("branch");
    if (chapter && COMIC_POSTER_CHAPTERS.some((item) => item.chapterId === chapter)) chapterSelect.value = chapter;
    if (ratio === "3:4" || ratio === "9:16") ratioSelect.value = ratio;
    if (theme === "warm" || theme === "eyecare") themeSelect.value = theme;
    if (layout === "comic" || layout === "card" || layout === "cover") {
        layoutSelect.value = layout === "card" ? "cover" : layout;
    }
    if (branch === "ending_a" || branch === "ending_b" || branch === "dream") branchSelect.value = branch;
}

function writeQuery(): void {
    const query = new URLSearchParams({
        chapter: chapterSelect.value,
        ratio: currentRatio(),
        theme: currentTheme(),
        layout: currentLayout(),
    });
    if (chapterSelect.value === "ch01") query.set("branch", currentBranch());
    history.replaceState(null, "", `?${query.toString()}`);
}

function render(): void {
    document.documentElement.dataset.theme = currentTheme();
    const layout = currentLayout();
    branchWrap.hidden = chapterSelect.value !== "ch01" || layout !== "comic";
    const data = currentPosterData();
    mountComicPoster(stage, data, { ratio: currentRatio(), layout });
    writeQuery();
    const skin = resolvePosterSkin(layout, data);
    const modeLabel = skin === "street" ? "街头波普" : "暖纸封面";
    const branchLabel = !branchWrap.hidden ? ` · ${branchSelect.selectedOptions[0]?.textContent ?? ""}` : "";
    status.textContent = `${data.chapterTitle} · ${currentRatio()} · ${currentTheme()} · ${modeLabel}${branchLabel}`;
}

async function onExport(): Promise<void> {
    exportBtn.disabled = true;
    status.textContent = "正在导出高清图…";
    try {
        const data = currentPosterData();
        const blob = await exportComicPosterPng(data, {
            ratio: currentRatio(),
            layout: currentLayout(),
            themeRoot: document.documentElement,
        });
        const filename = `taka-${data.chapterId}-${currentRatio().replace(":", "x")}.png`;
        downloadComicPoster(blob, filename);
        preview.hidden = false;
        if (previewImg.src.startsWith("blob:")) URL.revokeObjectURL(previewImg.src);
        previewImg.src = URL.createObjectURL(blob);
        status.textContent = `已导出 ${filename}（${Math.round(blob.size / 1024)} KB）`;
    } catch (error) {
        status.textContent = error instanceof Error ? error.message : "导出失败";
    } finally {
        exportBtn.disabled = false;
    }
}

syncFromQuery();
render();
chapterSelect.addEventListener("change", render);
branchSelect.addEventListener("change", render);
ratioSelect.addEventListener("change", render);
themeSelect.addEventListener("change", render);
layoutSelect.addEventListener("change", render);
exportBtn.addEventListener("click", () => { void onExport(); });
