// 场景记忆库热点（2026-12-08）：把 presentation.portrait.scenes.<id>.codexSpots 物化成
// 可点击按钮，并把年龄差分收敛成纯策略函数（Node 原生 node --test 可直接测）。
//
// 分层约定：
// - 本模块不 import 词条卡实现，只调用宿主注入的 onOpenGlossary(entryId)。
// - 纯策略/坐标解析不碰 DOM；物化函数只在浏览器里执行。
// - 坐标体系：竖屏 actors 用安全层（.portrait-characters）百分比，坐标热点用舞台
//   （.portrait-art）百分比；横屏绘本两者共用左页百分比。
import type { AgeBand } from "./age-band";
import type { CodexSpot } from "./story";

export type CodexCardMode = "none" | "lite" | "full";
export type CodexHotspotGlow = "prominent" | "subtle";

export interface CodexCardVariant {
    mode: CodexCardMode;
    /** 3-4 热点卡打开即播「塔卡说」；不自动连播科普。 */
    autoPlayTaka: boolean;
    /** 「听一听」只播塔卡段（3-4 卡片不展示科普）。 */
    takaOnly: boolean;
    /** 科普正文里的 ruby 注音（只有 5-6 完整卡 + 词条带已审核标注时渲染）。 */
    showSciencePinyin: boolean;
    /** lite 卡把科普/来源折进「再了解一点」。 */
    foldScience: boolean;
    showSource: boolean;
}

export interface CodexHotspotRipple {
    /** 外圈由大向内收缩一个周期（毫秒）。 */
    outerMs: number;
    /** 内圈呼吸闪烁一个周期（毫秒）。 */
    innerMs: number;
    /** 外圈最大扩散半径（相对热区直径的倍数）。 */
    spread: number;
}

export interface CodexHotspotPolicy {
    /** 最小热区倍数：3-4 = 1.2（再放大 20%），其余 1。 */
    scale: number;
    glow: CodexHotspotGlow;
    ripple: CodexHotspotRipple;
    card: CodexCardVariant;
}

const NONE_CARD: CodexCardVariant = {
    mode: "none",
    autoPlayTaka: false,
    takaOnly: false,
    showSciencePinyin: false,
    foldScience: false,
    showSource: false,
};

/** 词条卡差分。fromHotspot=true 时 3-4 也允许 lite 卡（codexStyle:none 不拦热点）。 */
export function codexCardVariant(
    band: AgeBand,
    codexStyle: "none" | "lite" | "full",
    fromHotspot = false,
): CodexCardVariant {
    if (!fromHotspot) {
        if (codexStyle === "none") return { ...NONE_CARD };
        return {
            mode: codexStyle,
            autoPlayTaka: false,
            takaOnly: false,
            showSciencePinyin: codexStyle === "full",
            foldScience: codexStyle === "lite",
            showSource: codexStyle === "full",
        };
    }
    if (band === "3-4") {
        return {
            mode: "lite",
            autoPlayTaka: true,
            takaOnly: true,
            showSciencePinyin: false,
            foldScience: false,
            showSource: false,
        };
    }
    if (band === "4-5") {
        // 沿用现网 lite 面板策略：科普折起，但不自动播报。
        return {
            mode: "lite",
            autoPlayTaka: false,
            takaOnly: false,
            showSciencePinyin: false,
            foldScience: true,
            showSource: false,
        };
    }
    return {
        mode: "full",
        autoPlayTaka: false,
        takaOnly: false,
        showSciencePinyin: true,
        foldScience: false,
        showSource: true,
    };
}

/** 热点外观/行为差分：3-4 热区 +20%、水波更大更明显；4-5/5-6 克制细腻。 */
export function hotspotPolicy(band: AgeBand): CodexHotspotPolicy {
    if (band === "3-4") {
        return {
            scale: 1.2,
            glow: "prominent",
            // 3-4：2.2s 一轮，外圈扩散更大，孩子一眼能看出「这里可以点」。
            ripple: { outerMs: 2200, innerMs: 1100, spread: 1.6 },
            card: codexCardVariant(band, "none", true),
        };
    }
    return {
        scale: 1,
        glow: "subtle",
        // 5-6（及 4-5）：3.2s 一轮，收得克制，不抢正文。
        ripple: { outerMs: 3200, innerMs: 1600, spread: 1.32 },
        card: codexCardVariant(band, band === "4-5" ? "lite" : "full", true),
    };
}

export interface ActorAnchor {
    actor: string;
    x: number;
    y: number;
    size?: number;
}

export type CodexSpotLayer = "stage" | "safe";

export interface CodexHotspotPlacement {
    entry: string;
    x: number;
    y: number;
    size: number;
    pages?: string[];
    layer: CodexSpotLayer;
}

/** 把声明坐标落成按钮位置。字符串 actor 优先取竖屏安全层，再退绘本常驻角色。 */
export function resolveCodexSpotPlacements(
    spots: readonly CodexSpot[] | undefined,
    options: {
        portraitActors?: readonly ActorAnchor[];
        bookActors?: readonly ActorAnchor[];
        coordinateLayer?: CodexSpotLayer;
        actorLayer?: CodexSpotLayer;
    } = {},
): CodexHotspotPlacement[] {
    const coordinateLayer = options.coordinateLayer ?? "stage";
    const actorLayer = options.actorLayer ?? "safe";
    const anchors = [...(options.portraitActors ?? []), ...(options.bookActors ?? [])];
    const out: CodexHotspotPlacement[] = [];
    for (const spot of spots ?? []) {
        const pages = spot.pages && spot.pages.length ? [...spot.pages] : undefined;
        if (typeof spot.actor === "string") {
            const anchor = anchors.find(a => a.actor === spot.actor);
            if (!anchor) continue; // 没有可靠落点就不悬空画一个热点
            out.push({
                entry: spot.entry,
                x: anchor.x,
                y: anchor.y,
                size: anchor.size ?? 20,
                pages,
                layer: actorLayer,
            });
            continue;
        }
        out.push({
            entry: spot.entry,
            x: spot.actor.x,
            y: spot.actor.y,
            size: spot.actor.size,
            pages,
            layer: coordinateLayer,
        });
    }
    return out;
}

export interface CodexHotspotEntry {
    id: string;
    name: string;
}

export interface CodexHotspotLayerInput {
    host: HTMLElement;
    placements: readonly CodexHotspotPlacement[];
}

export interface MountCodexHotspotsInput {
    layers: readonly CodexHotspotLayerInput[];
    entries: readonly CodexHotspotEntry[];
    band: AgeBand;
    /** 无页码概念的宿主传 null（全部显示）；需要等翻页就省略（先隐藏带 pages 的热点）。 */
    initialPage?: string | null;
    onOpenGlossary: (entryId: string) => void;
    ariaLabel: (entryName: string) => string;
}

export interface CodexHotspotsHandle {
    /** null = 无页码概念，全部显示；字符串 = 只显示无 pages 或命中该页的热点。 */
    setPage(pageId: string | null): void;
    destroy(): void;
}

interface MountedButton {
    el: HTMLButtonElement;
    pages?: string[];
}

/** 浏览器物化。返回句柄只是 setPage/destroy，不暴露卡片实现。 */
export function mountCodexHotspots(input: MountCodexHotspotsInput): CodexHotspotsHandle {
    const policy = hotspotPolicy(input.band);
    const entries = new Map(input.entries.map(e => [e.id, e]));
    const containers: HTMLElement[] = [];
    const buttons: MountedButton[] = [];
    let pageId: string | null | undefined = input.initialPage;

    const applyPage = (): void => {
        for (const button of buttons) {
            if (!button.pages) { button.el.hidden = false; continue; }
            if (pageId === undefined) { button.el.hidden = true; continue; }
            button.el.hidden = pageId !== null && !button.pages.includes(pageId);
        }
    };

    for (const layer of input.layers) {
        if (!layer.placements.length) continue;
        const box = document.createElement("div");
        box.className = "codex-hotspot-layer";
        box.style.pointerEvents = "none";
        for (const spot of layer.placements) {
            const entry = entries.get(spot.entry);
            if (!entry) continue;
            const button = document.createElement("button");
            button.type = "button";
            button.className = "codex-hotspot";
            button.dataset.entry = spot.entry;
            button.dataset.glow = policy.glow;
            button.style.left = `${spot.x}%`;
            button.style.top = `${spot.y}%`;
            button.style.setProperty("--hs-size", String(spot.size));
            button.style.setProperty("--hs-scale", String(policy.scale));
            button.style.setProperty("--hs-ripple-outer", `${policy.ripple.outerMs}ms`);
            button.style.setProperty("--hs-ripple-inner", `${policy.ripple.innerMs}ms`);
            button.style.setProperty("--hs-ripple-spread", String(policy.ripple.spread));
            button.setAttribute("aria-label", input.ariaLabel(entry.name));
            const glow = document.createElement("span");
            glow.className = "codex-hotspot-glow";
            glow.setAttribute("aria-hidden", "true");
            button.append(glow);
            button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                input.onOpenGlossary(spot.entry);
            });
            box.append(button);
            buttons.push({ el: button, pages: spot.pages });
        }
        if (!box.childElementCount) continue;
        layer.host.append(box);
        containers.push(box);
    }

    applyPage();
    return {
        setPage(next) {
            pageId = next;
            applyPage();
        },
        destroy() {
            for (const box of containers) box.remove();
            containers.length = 0;
            buttons.length = 0;
        },
    };
}
