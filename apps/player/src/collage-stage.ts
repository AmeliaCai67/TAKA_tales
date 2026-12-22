import { pack } from "./pack";

function ensureLayer(camera: HTMLElement, className: string): HTMLElement {
    const found = camera.querySelector<HTMLElement>("." + className);
    if (found) return found;
    const layer = document.createElement("div");
    layer.className = className;
    layer.setAttribute("aria-hidden", "true");
    camera.append(layer);
    return layer;
}

/** 相机内的拼贴道具层和颗粒层。已有同名节点时直接复用。 */
export function mountCollageLayers(camera: HTMLElement): { props: HTMLElement; grain: HTMLElement } {
    return {
        props: ensureLayer(camera, "collage-props"),
        grain: ensureLayer(camera, "collage-grain"),
    };
}

/** 拼贴图片相对故事包根。没有已加载的包、也没有显式 baseUrl 时返回 null，调用方留色块。 */
export function resolveCollageUrl(file: string, baseUrl?: string): string | null {
    let base = baseUrl;
    if (base == null) {
        try { base = pack().baseUrl; } catch { return null; }
    }
    if (!base) return null;
    return base + file;
}
