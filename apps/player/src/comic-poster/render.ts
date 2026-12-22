import "./comic-poster.css";
import "./street-poster.css";
import qrUrl from "./taka-link-qr.svg?url";
import { setOverlayOpen } from "../overlays";
import { lang as uiLang } from "../i18n";
import { posterCopy } from "./poster-copy";
import { resolvePosterSkin, type ComicPosterData, type ComicPosterMountOptions, type PosterLayout, type PosterRatio } from "./types";

const FALLBACK_ROCKET = `
<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M60 14c14 16 16 38 10 56H50c-6-18-4-40 10-56z" fill="none" stroke="currentColor" stroke-width="3"/>
  <circle cx="60" cy="46" r="6" fill="none" stroke="currentColor" stroke-width="3"/>
  <path d="M50 70L34 92h20M70 70l16 22H66" fill="none" stroke="currentColor" stroke-width="3"/>
  <path d="M54 92c2 10 10 10 12 0" fill="none" stroke="currentColor" stroke-width="3"/>
</svg>`;

const OVERLAY_REASON = "chapter-poster";
let overlayEl: HTMLElement | null = null;

function posterLang(data?: ComicPosterData): "zh" | "en" {
    return data?.lang ?? uiLang;
}

function copy(data?: ComicPosterData) {
    return posterCopy(posterLang(data));
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function chapterEyebrow(data: ComicPosterData): string {
    const n = Number(data.chapterId.replace(/\D/g, "")) || 1;
    return `TAKA TALES · ${copy(data).chapter_n(n)}`;
}

export function stampLines(data: ComicPosterData): [string, string] {
    return [
        data.englishWords.slice(0, 2).join(" · "),
        data.codex.slice(0, 2).join(copy(data).join_and),
    ];
}

export function traceNaming(data: ComicPosterData): string {
    return data.naming;
}

export function traceChoice(data: ComicPosterData): string {
    if (data.choice.startsWith(copy(data).choice_prefix)) return data.choice;
    return copy(data).my_choice(data.choice);
}

function heroNode(data: ComicPosterData): HTMLElement {
    const figure = el("figure", "cp-hero");
    const comicUrl = data.comicImageUrl;
    if (comicUrl) {
        figure.classList.add("cp-hero-comic");
        const img = el("img");
        img.src = comicUrl;
        img.alt = copy(data).comic_alt(data.chapterTitle);
        figure.append(img);
        return figure;
    }
    if (data.heroImage) {
        const img = el("img");
        img.src = data.heroImage;
        img.alt = data.heroLabel;
        figure.append(img);
    } else {
        const fallback = el("div", "cp-hero-fallback");
        fallback.innerHTML = FALLBACK_ROCKET;
        figure.append(fallback);
    }
    return figure;
}

function tracesNode(data: ComicPosterData, layout: PosterLayout): HTMLElement {
    const body = el("section", "cp-traces");
    const copyCol = el("div", "cp-lines");
    if (layout === "card" || layout === "cover") {
        copyCol.append(el("p", "cp-line-kicker", copy(data).child_left(data.childName)));
    }
    copyCol.append(
        el("p", "cp-line", traceNaming(data)),
        el("p", "cp-line", traceChoice(data)),
    );
    body.append(copyCol, takaSlotNode(data));
    return body;
}

function takaSlotNode(data: ComicPosterData): HTMLElement {
    const slot = el("div", "cp-doodle cp-taka-slot");
    slot.dataset.slot = "custom-taka";
    if (data.customTakaImageUrl) {
        const img = el("img");
        img.src = data.customTakaImageUrl;
        img.alt = copy(data).taka_alt;
        slot.append(img);
        slot.dataset.filled = "true";
    } else {
        slot.dataset.filled = "false";
        slot.setAttribute("aria-hidden", "true");
    }
    return slot;
}

function stampNode(data: ComicPosterData, skin: "paper" | "street"): HTMLElement {
    const [words, codex] = stampLines(data);
    const stamp = el("aside", "cp-stamp");
    if (skin === "street") {
        stamp.append(
            el("p", "cp-stamp-words", data.streetBadge ?? words.toUpperCase()),
            el("p", "cp-stamp-codex", words.toUpperCase()),
        );
        return stamp;
    }
    stamp.append(el("p", "cp-stamp-words", words), el("p", "cp-stamp-codex", codex));
    return stamp;
}

function footNode(data: ComicPosterData): HTMLElement {
    const foot = el("footer", "cp-foot");
    foot.append(el("p", "cp-note", data.takaNote));
    const qr = el("div", "cp-qr");
    const img = el("img");
    img.src = qrUrl;
    img.alt = copy(data).qr_alt(data.siteHost);
    qr.append(img);
    foot.append(qr);
    return foot;
}

export function renderComicPoster(
    data: ComicPosterData,
    options: ComicPosterMountOptions = {},
): HTMLElement {
    const ratio: PosterRatio = options.ratio ?? "3:4";
    const layout: PosterLayout = options.layout ?? "cover";
    const skin = resolvePosterSkin(layout, data);
    const root = el("article", skin === "street" ? "comic-poster poster--street" : "comic-poster poster--paper");
    root.dataset.ratio = ratio;
    root.dataset.layout = layout;
    root.dataset.skin = skin;
    root.dataset.chapter = data.chapterId;
    if (data.comicImageUrl) root.dataset.comic = "true";
    root.setAttribute("aria-label", data.chapterTitle);

    const plate = el("div", "cp-plate");
    const head = el("header", "cp-head");
    head.append(
        el("p", "cp-kicker", chapterEyebrow(data)),
        el("h1", "cp-title", data.chapterTitle),
        stampNode(data, skin),
    );
    plate.append(head, heroNode(data), tracesNode(data, layout), footNode(data));
    root.append(plate);
    return root;
}

export function mountComicPoster(
    host: HTMLElement,
    data: ComicPosterData,
    options: ComicPosterMountOptions = {},
): HTMLElement {
    const poster = renderComicPoster(data, options);
    host.replaceChildren(poster);
    return poster;
}

export function closeChapterPoster(): void {
    if (overlayEl) {
        overlayEl.remove();
        overlayEl = null;
    }
    setOverlayOpen(OVERLAY_REASON, false);
}

export function openChapterPoster(
    data: ComicPosterData,
    options: ComicPosterMountOptions = {},
): HTMLElement {
    closeChapterPoster();
    const overlay = el("div", "comic-poster-overlay");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", data.chapterTitle);
    const close = el("button", "comic-poster-close", copy(data).close);
    close.type = "button";
    close.addEventListener("click", () => closeChapterPoster());
    overlay.append(close, renderComicPoster(data, options));
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeChapterPoster();
    });
    const onKey = (event: KeyboardEvent) => {
        if (event.key === "Escape") closeChapterPoster();
    };
    document.addEventListener("keydown", onKey);
    overlay.dataset.escapeBound = "true";
    const previousRemove = overlay.remove.bind(overlay);
    overlay.remove = () => {
        document.removeEventListener("keydown", onKey);
        previousRemove();
    };
    document.body.append(overlay);
    overlayEl = overlay;
    setOverlayOpen(OVERLAY_REASON, true);
    close.focus();
    return overlay;
}

export { qrUrl as comicPosterQrUrl, FALLBACK_ROCKET as comicPosterRocketSvg };
