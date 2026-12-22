import { chapterEyebrow, comicPosterQrUrl, comicPosterRocketSvg, stampLines, traceChoice, traceNaming } from "./render";
import { posterCopy } from "./poster-copy";
import {
    POSTER_FONT,
    POSTER_STREET_FONT,
    posterSize,
    resolvePosterSkin,
    type ComicPosterData,
    type PosterLayout,
    type PosterRatio,
} from "./types";

export interface ComicPosterExportOptions {
    ratio?: PosterRatio;
    layout?: PosterLayout;
    themeRoot?: HTMLElement;
}

interface ThemePaint {
    surface: string;
    card: string;
    text: string;
    muted: string;
    accent: string;
    accentSoft: string;
    border: string;
}

const POSTER_SERIF = '"Songti SC","STSong","Source Han Serif SC","Noto Serif SC",serif';
const QR_MODULES = 33;

function readTheme(root: HTMLElement): ThemePaint {
    const style = getComputedStyle(root);
    const read = (name: string) => style.getPropertyValue(name).trim();
    return {
        surface: read("--surface-bg") || read("--ui-panel"),
        card: read("--card-bg") || read("--ui-panel-strong"),
        text: read("--text-primary") || read("--ui-text"),
        muted: read("--text-muted") || read("--ui-muted"),
        accent: read("--accent-color") || read("--ui-accent"),
        accentSoft: read("--accent-soft") || read("--ui-rim"),
        border: read("--border-color") || read("--ui-line"),
    };
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

async function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
    if (!src) return null;
    const remote = /^https?:\/\//i.test(src);
    if (!remote) return loadImage(src);
    try {
        const response = await fetch(src, { mode: "cors" });
        if (!response.ok) return null;
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const img = await loadImage(url);
        URL.revokeObjectURL(url);
        return img;
    } catch {
        return null;
    }
}

function svgImage(svg: string, color: string): Promise<HTMLImageElement | null> {
    const painted = svg.replace(/currentColor/g, color);
    return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(painted)}`);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const rows: string[] = [];
    let row = "";
    for (const char of Array.from(text)) {
        const next = row + char;
        if (row && ctx.measureText(next).width > maxWidth) {
            rows.push(row);
            row = char;
        } else {
            row = next;
        }
    }
    if (row) rows.push(row);
    return rows;
}

function drawContain(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    x: number,
    y: number,
    w: number,
    h: number,
): void {
    const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawCover(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    x: number,
    y: number,
    w: number,
    h: number,
): void {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}

function drawQr(
    ctx: CanvasRenderingContext2D,
    qr: HTMLImageElement,
    x: number,
    y: number,
    box: number,
): void {
    const inner = Math.max(QR_MODULES, box - 16);
    const scale = Math.max(1, Math.floor(inner / QR_MODULES));
    const size = scale * QR_MODULES;
    const dx = Math.round(x + (box - size) / 2);
    const dy = Math.round(y + (box - size) / 2);
    const previous = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(qr, dx, dy, size, size);
    ctx.imageSmoothingEnabled = previous;
}

function fillFittedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
): void {
    ctx.fillText(text, x, y, maxWidth);
}

export async function exportComicPosterPng(
    data: ComicPosterData,
    options: ComicPosterExportOptions = {},
): Promise<Blob> {
    const ratio = options.ratio ?? "3:4";
    const layout = options.layout ?? "cover";
    const themeRoot = options.themeRoot ?? document.documentElement;
    const theme = readTheme(themeRoot);
    if (!theme.surface || !theme.card || !theme.text) {
        throw new Error("海报主题变量未就绪");
    }

    await document.fonts.ready;
    if (resolvePosterSkin(layout, data) === "street") {
        return exportStreetPosterPng(data, ratio, themeRoot);
    }
    const { width, height } = posterSize(ratio);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const heroSrc = data.comicImageUrl || data.heroImage;
    const [hero, qr, taka, rocket] = await Promise.all([
        heroSrc ? loadImageSafe(heroSrc) : Promise.resolve(null),
        loadImage(comicPosterQrUrl),
        data.customTakaImageUrl ? loadImageSafe(data.customTakaImageUrl) : Promise.resolve(null),
        heroSrc ? Promise.resolve(null) : svgImage(comicPosterRocketSvg, theme.accent),
    ]);

    ctx.fillStyle = theme.card;
    ctx.fillRect(0, 0, width, height);

    const padX = 78;
    let y = ratio === "9:16" ? 108 : 86;

    ctx.fillStyle = theme.muted;
    ctx.font = `28px ${POSTER_SERIF}`;
    ctx.fillText(chapterEyebrow(data), padX, y);
    y += ratio === "9:16" ? 78 : 70;

    ctx.fillStyle = theme.text;
    ctx.font = `500 72px ${POSTER_SERIF}`;
    const titleRows = wrapText(ctx, data.chapterTitle, width - padX * 2 - 220);
    titleRows.forEach((row, i) => ctx.fillText(row, padX, y + i * 84));
    y += titleRows.length * 84 + (ratio === "9:16" ? 36 : 28);

    const [stampWords, stampCodex] = stampLines(data);
    ctx.save();
    ctx.translate(width - 168, 118);
    ctx.rotate((-6 * Math.PI) / 180);
    ctx.globalAlpha = 0.82;
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(-78, -42, 156, 84);
    ctx.fillStyle = theme.accent;
    ctx.textAlign = "center";
    ctx.font = `24px ${POSTER_FONT}`;
    ctx.fillText(stampWords, 0, -4);
    ctx.font = `22px ${POSTER_FONT}`;
    ctx.fillText(stampCodex, 0, 26);
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";

    const footH = ratio === "9:16" ? 168 : 148;
    const tracesH = ratio === "9:16" ? 250 : 210;
    const heroX = 30;
    const heroW = width - 60;
    const heroH = height - y - tracesH - footH;
    ctx.fillStyle = data.comicImageUrl ? theme.card : theme.accentSoft;
    ctx.fillRect(heroX, y, heroW, heroH);
    if (hero && data.comicImageUrl) {
        const inset = 12;
        drawContain(ctx, hero, heroX + inset, y + inset, heroW - inset * 2, heroH - inset * 2);
    } else if (hero) drawCover(ctx, hero, heroX, y, heroW, heroH);
    else if (rocket) ctx.drawImage(rocket, heroX + heroW * 0.31, y + heroH * 0.22, heroW * 0.38, heroH * 0.5);
    y += heroH + 36;

    ctx.strokeStyle = theme.muted;
    ctx.globalAlpha = 0.38;
    ctx.setLineDash([7, 9]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(width - padX, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    y += 52;

    if (layout === "card" || layout === "cover") {
        ctx.fillStyle = theme.muted;
        ctx.font = `24px ${POSTER_FONT}`;
        ctx.fillText(posterCopy(data.lang ?? "zh").child_left(data.childName), padX, y);
        y += 46;
    }

    ctx.fillStyle = theme.text;
    ctx.font = `36px ${POSTER_FONT}`;
    wrapText(ctx, traceNaming(data), width * 0.56).slice(0, 2).forEach((row, n) => {
        ctx.fillText(row, padX, y + n * 48);
    });
    y += 58;
    wrapText(ctx, traceChoice(data), width * 0.56).slice(0, 2).forEach((row, n) => {
        ctx.fillText(row, padX, y + n * 48);
    });

    if (taka) {
        const slotW = 250;
        const slotH = 168;
        const slotX = width - padX - slotW;
        const slotY = y - 118;
        const scale = Math.min(slotW / taka.naturalWidth, slotH / taka.naturalHeight);
        const dw = taka.naturalWidth * scale;
        const dh = taka.naturalHeight * scale;
        ctx.drawImage(taka, slotX + (slotW - dw) / 2, slotY + (slotH - dh) / 2, dw, dh);
    }

    const noteY = height - 78;
    ctx.fillStyle = theme.text;
    ctx.font = `32px ${POSTER_SERIF}`;
    wrapText(ctx, data.takaNote, width - padX * 2 - 150).slice(0, 2).forEach((row, n) => {
        ctx.fillText(row, padX, noteY + n * 40);
    });

    if (qr) {
        const qrBox = 108;
        drawQr(ctx, qr, width - padX - qrBox, height - 56 - qrBox, qrBox);
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("海报导出失败");
    return blob;
}

function streetPalette(themeRoot: HTMLElement) {
    const eyecare = themeRoot.dataset.theme === "eyecare" || themeRoot.dataset.theme === "forest-light";
    return eyecare
        ? { cobalt: "#2f6a48", pink: "#c45b78", green: "#3d8f62", ink: "#24352c", paper: "#f6faf3" }
        : { cobalt: "#1740D8", pink: "#FF4081", green: "#2EBD32", ink: "#111111", paper: "#FFFFFF" };
}

function hardRect(
    ctx: CanvasRenderingContext2D,
    palette: ReturnType<typeof streetPalette>,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    shadow = 8,
): void {
    ctx.fillStyle = palette.ink;
    ctx.fillRect(x + shadow, y + shadow, w, h);
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 6;
    ctx.strokeRect(x, y, w, h);
}

async function exportStreetPosterPng(
    data: ComicPosterData,
    ratio: PosterRatio,
    themeRoot: HTMLElement,
): Promise<Blob> {
    const palette = streetPalette(themeRoot);
    const { width, height } = posterSize(ratio);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const [comic, qr] = await Promise.all([
        data.comicImageUrl ? loadImageSafe(data.comicImageUrl) : Promise.resolve(null),
        loadImage(comicPosterQrUrl),
    ]);

    ctx.fillStyle = palette.cobalt;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "rgba(255,255,255,0.10)";
    for (let y = 0; y < height; y += 8) {
        for (let x = (y / 8) % 2 === 0 ? 0 : 4; x < width; x += 8) {
            ctx.fillRect(x, y, 1.4, 1.4);
        }
    }

    const padX = 48;
    ctx.fillStyle = palette.paper;
    ctx.font = `800 26px ${POSTER_STREET_FONT}`;
    ctx.fillText(chapterEyebrow(data), padX, ratio === "9:16" ? 78 : 68);

    const title = data.chapterTitle;
    const titleY = ratio === "9:16" ? 150 : 142;
    ctx.font = ratio === "9:16" ? `900 60px ${POSTER_STREET_FONT}` : `900 68px ${POSTER_STREET_FONT}`;
    ctx.fillStyle = palette.ink;
    ctx.fillText(title, padX + 6, titleY + 6);
    ctx.fillStyle = palette.paper;
    ctx.fillText(title, padX, titleY);

    const badge = data.streetBadge ?? "WIND · SEAGULL";
    const badgeSub = data.englishWords.slice(0, 2).join(" · ").toUpperCase();
    ctx.save();
    ctx.translate(width - 210, 108);
    ctx.rotate((-6 * Math.PI) / 180);
    hardRect(ctx, palette, -118, -46, 236, 92, palette.paper, 6);
    ctx.fillStyle = palette.green;
    ctx.fillRect(-118, 34, 236, 12);
    ctx.fillStyle = palette.ink;
    ctx.textAlign = "center";
    ctx.font = `800 22px ${POSTER_STREET_FONT}`;
    fillFittedText(ctx, badge, 0, -6, 210);
    ctx.font = `800 20px ${POSTER_STREET_FONT}`;
    fillFittedText(ctx, badgeSub, 0, 24, 210);
    ctx.restore();
    ctx.textAlign = "left";

    const noteH = 62;
    const noteY = height - 118;
    const stickerH = 56;
    const stickerGap = 16;
    const sticker2Y = noteY - stickerGap - stickerH;
    const sticker1Y = sticker2Y - stickerGap - stickerH;
    const footTop = sticker1Y - 24;

    const heroX = 48;
    const heroY = ratio === "9:16" ? 196 : 176;
    const heroW = width - 96;
    const heroH = Math.max(320, footTop - heroY);
    if (comic) {
        const scale = Math.min(heroW / comic.naturalWidth, heroH / comic.naturalHeight);
        const dw = comic.naturalWidth * scale;
        const dh = comic.naturalHeight * scale;
        const dx = heroX + (heroW - dw) / 2;
        const dy = heroY + (heroH - dh) / 2;
        ctx.drawImage(comic, dx, dy, dw, dh);
    }

    const stickers = [traceNaming(data), traceChoice(data)];
    const stickerYs = [sticker1Y, sticker2Y];
    stickers.forEach((text, i) => {
        ctx.font = `800 30px ${POSTER_STREET_FONT}`;
        const maxText = width - 220;
        const rows = wrapText(ctx, text, maxText - 36).slice(0, 2);
        const tw = Math.min(maxText, Math.max(...rows.map((row) => ctx.measureText(row).width)) + 36);
        const boxH = rows.length > 1 ? 78 : stickerH;
        hardRect(ctx, palette, padX, stickerYs[i], tw, boxH, palette.paper, 6);
        ctx.fillStyle = palette.ink;
        rows.forEach((row, n) => fillFittedText(ctx, row, padX + 18, stickerYs[i] + 38 + n * 28, tw - 36));
    });

    ctx.font = `800 30px ${POSTER_STREET_FONT}`;
    const noteRows = wrapText(ctx, data.takaNote, width - 240).slice(0, 2);
    const noteW = Math.min(width - 220, Math.max(...noteRows.map((row) => ctx.measureText(row).width)) + 36);
    hardRect(ctx, palette, padX, noteY, noteW, noteRows.length > 1 ? 86 : noteH, palette.pink, 6);
    ctx.fillStyle = palette.paper;
    noteRows.forEach((row, n) => fillFittedText(ctx, row, padX + 18, noteY + 42 + n * 28, noteW - 36));

    const qrBox = 132;
    const qrX = width - padX - qrBox;
    const qrY = height - 48 - qrBox;
    hardRect(ctx, palette, qrX, qrY, qrBox, qrBox, palette.paper, 6);
    if (qr) drawQr(ctx, qr, qrX, qrY, qrBox);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("海报导出失败");
    return blob;
}

export function downloadComicPoster(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
