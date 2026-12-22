// 场景渲染共享件（2026-10-03 mechanic 组件化 Phase 1 自 book.ts 抽出，plan: docs/superpowers/plans/2026-10-03-mechanic-component-architecture.md）
// 职责：资产解析（内置件注册表 + 角色懒加载）、共享 DOM 常驻件借用（立绘/聆听条）、
// 四层舞台的逻辑寻址（阅读面 readingSurface、角色克隆 cloneFigureSvg）、VN 归位、左页氛围件。
// book.ts（绘本宿主）与 mechanics/（玩法组件）共同依赖；本模块不依赖两者——单向依赖防循环。
//
// 四层舞台职责映射（2026-11-04 main × pingyin 融合，spec §4；竖屏实现在 portrait-stage.ts，
// 横屏绘本在 book.ts 左页——两者共用本模块提供的节点与资产能力）：
//   BackgroundLayer  手绘背景/环境/非交互装饰——不拦截指针，本模块只提供 decorEl 与资产解析
//   ActorLayer       figure()（#taka-figure）是唯一共享角色资产节点，跨宿主（VN #stage ↔
//                    竖屏 .portrait-characters ↔ 绘本左页）借用挂载；默认不直接响应指针，
//                    角色热区由交互层按实际边界声明（不把监听绑进 SVG 子节点）
//   InteractionLayer 声明过的热区/手势宿主（VN/竖屏 = .vn-touch-host；玩法画布 = mechanic ctx）
//   UILayer          阅读面 readingSurface()（竖屏 #reader-sheet / 其余 #dialog）与顶部控件
import { pack } from "./pack";
import { preloadedSvg } from "./preload";

/* ---------- DOM 常驻件借用（VN ↔ 绘本 ↔ 竖屏舞台切换时来回挂载） ---------- */
export const figure = () => document.getElementById("taka-figure")!;
export const listenBar = () => document.getElementById("listen-bar")!;

let figureCloneId = 0;
/** Each mounted asset owns its paint servers, including two copies of one actor. */
function namespaceSvgIds(svg: SVGSVGElement): SVGSVGElement {
    const prefix = `story-svg-${++figureCloneId}-`;
    const ids = new Map<string, string>();
    for (const el of [svg, ...svg.querySelectorAll('[id]')]) {
        if (!el.id) continue;
        ids.set(el.id, prefix + el.id);el.id = prefix + el.id;
    }
    const references = (value: string) => value.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g,
        (match, _quote, id: string) => ids.has(id) ? `url(#${ids.get(id)})` : match);
    for (const el of [svg, ...svg.querySelectorAll('*')]) {
        for (const attr of Array.from(el.attributes)) {
            let value = references(attr.value);
            if (attr.localName === 'href' && value.startsWith('#') && ids.has(value.slice(1))) value = '#' + ids.get(value.slice(1));
            if (attr.localName === 'aria-labelledby' || attr.localName === 'aria-describedby') value = value.split(/\s+/).map(id=>ids.get(id)??id).join(' ');
            if (value !== attr.value) attr.value = value;
        }
        if (el.tagName.toLowerCase() === 'style') {
            let css=references(el.textContent??'');
            for(const [id,scoped] of ids)css=css.replace(new RegExp(`#${id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?![\\w-])`,'g'),'#'+scoped);
            el.textContent=css;
        }
    }
    return svg;
}
export function instantiateActor(markup: string): string {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') return '';
    return namespaceSvgIds(svg as unknown as SVGSVGElement).outerHTML;
}
export function findSvgPart<T extends Element = Element>(root: ParentNode, rawIdOrSelector: string): T | null {
    const selector = rawIdOrSelector.trim();
    if (!selector) return null;
    const rawId = selector.startsWith('#') ? selector.slice(1) : selector;
    if (/^[A-Za-z_][\w:.-]*$/.test(rawId)) {
        const escaped = globalThis.CSS?.escape ? globalThis.CSS.escape(rawId) : rawId.replace(/([^\w-])/g, '\\$1');
        return root.querySelector<T>(`#${escaped}`) ?? root.querySelector<T>(`[id$="-${escaped}"]`);
    }
    return root.querySelector<T>(selector);
}
/** 角色克隆的唯一合法途径（spec §4.3/§13.1）：克隆必须自带 paint server 与 <use> 目标。
 *  重复的 SVG ID 会解析到文档里隐藏的原件，渐变/机身块会消失；这里给全部内部 id 加前缀，
 *  并同步重写 url(#…) 与 href 引用，保证克隆自包含。同一 SVG 的引用全部在内部闭合，
 *  文档其他位置（含 index.html 的同名滤镜）不引用这些 id，前缀化不影响渲染。 */
export function cloneFigureSvg(): SVGSVGElement {
    const svg = figure().querySelector('svg')!.cloneNode(true) as SVGSVGElement;
    return namespaceSvgIds(svg);
}

/** UILayer 阅读面寻址（点击补完/翻页/玩法说明的挂载面）：
 *  竖屏全屏舞台 = #reader-sheet 浮层卡片（portrait-stage 收编共享阅读节点）；
 *  其余模式 = VN #dialog。竖屏期间 #dialog 整体隐藏（display:none），不可再当挂载面。 */
export function readingSurface(): HTMLElement {
    const sheet = document.getElementById("reader-sheet");
    if (document.body.classList.contains("portrait-reader") && sheet?.isConnected) return sheet;
    return document.getElementById("dialog")!;
}

/** VN 归位：立绘回 #stage，聆听条回 #dialog（choices 之前的原位置）。
 *  竖屏期间 #choices 住在 #reader-sheet 里（不是 #dialog 的子节点），insertBefore 会抛
 *  NotFoundError——ref 不在 #dialog 内时退化为 appendChild，聆听条由 portrait-stage.setScene
 *  下一步收编回卡片，这里只保证它不在竖屏画布/绘本里残留。
 *  --portrait-taka-size 是竖屏页面近景尺寸变量，回 VN 必须摘除，防近景宽度泄漏。 */
export function parkChromeVN(): void {
    const stage = document.getElementById("stage")!;
    if (figure().parentElement !== stage) stage.appendChild(figure());
    const dialog = document.getElementById("dialog")!;
    if (listenBar().parentElement !== dialog) {
        const ref = document.getElementById("choices");
        if (ref && ref.parentElement === dialog) dialog.insertBefore(listenBar(), ref);
        else dialog.appendChild(listenBar());
    }
    const f = figure();
    if (!f) return; // UX-09：玩法期间立绘被移除（缺失降级用例）——无元素即无可恢复
    f.style.left = ""; f.style.top = ""; f.style.width = ""; f.style.transform = "";
    f.style.removeProperty("--portrait-taka-size");
    const figSvg = f.querySelector("svg");
    if (figSvg) figSvg.style.transform = "";
}

/* ---------- 引擎内置件注册表（2026-09-30 全部独立为 public/characters/*.svg，不再内联） ----------
   故事包未注册、但此处登记的 actor 名 → 从引擎内置 characters/ 目录取（跨故事通用小物，如 mic 由引擎自注入）。
   coral-cluster / coral-cluster-right 是竖屏常驻环境的前景装饰珊瑚（背景层职责，不拦截指针，
   见 portrait-stage.ts 的 .portrait-foreground）；它们同时可被交互层以同名 actor 声明为可清理目标，
   装饰与交互在层职责上分离，不靠两份美术加显隐伪装（spec §4.2）。
   加载优先级：故事包 characters 注册表 > 引擎内置件。 */
export const PIECE_BASE = import.meta.env.BASE_URL + "characters/";
export const TAKA_ASSET_URL = PIECE_BASE + "taka.svg";
const TAKA_FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 210" data-taka-fallback="true">
    <defs>
        <clipPath id="tk-shell-clip"><rect x="60" y="45" width="100" height="102" rx="12"/></clipPath>
        <filter id="tk-paint-grain"><feTurbulence type="fractalNoise" baseFrequency=".08" numOctaves="2" seed="13"/></filter>
    </defs>
    <g class="takaBody">
        <circle class="taka-energy-arc" cx="110" cy="105" r="72" fill="none" stroke="currentColor" stroke-width="3"/>
        <g id="tk-shell">
            <rect x="60" y="45" width="100" height="102" rx="12" fill="#91a3a8" stroke="#263b42" stroke-width="4"/>
            <rect x="70" y="55" width="80" height="82" rx="8" fill="#b9c5c7"/>
        </g>
        <circle cx="110" cy="88" r="25" fill="#263b42"/>
        <circle class="eyeGlow" cx="110" cy="88" r="13" fill="#ffd56a"/>
        <circle class="eyeHi" cx="114" cy="83" r="4" fill="#fff4c8"/>
    </g>
</svg>`;
const PIECES = new Set(["taka", "light", "coral", "coral-cluster", "coral-cluster-right", "deep", "shell", "sun", "waves", "screen", "green", "door", "mic", "pixel-taka"]);
/** boot 预载用：引擎内置件全量 URL（含 pixel-taka——换装点同步读暖缓存依赖它先载） */
export const ENGINE_PIECE_URLS: string[] = [...PIECES].map(n => PIECE_BASE + n + ".svg");

/* ---------- 角色 SVG 懒加载缓存（URL → svg 文本；失败 = null，hotspot 退化为光点） ---------- */
const svgCache = new Map<string, string | null>();
async function loadSvgUrl(url: string): Promise<string | null> {
    if (svgCache.has(url)) { const svg=svgCache.get(url);return svg?instantiateActor(svg):null; }
    const warm = preloadedSvg(url); // 预载缓存命中则省一次 304 往返（2026-09-28）
    if (warm !== undefined) { svgCache.set(url, warm); return warm?instantiateActor(warm):null; }
    try {
        const res = await fetch(url);
        const svg = res.ok ? await res.text() : null;
        svgCache.set(url, svg);
        return svg?instantiateActor(svg):null;
    } catch { svgCache.set(url, null); return null; }
}

export async function loadActor(actor: string): Promise<string | null> {
    const rel = pack().characters?.[actor];
    const url = rel ? pack().baseUrl + rel : (PIECES.has(actor) ? PIECE_BASE + actor + ".svg" : null);
    return url ? loadSvgUrl(url) : null;
}

export async function mountTakaFigures(): Promise<void> {
    const hosts = [...document.querySelectorAll<HTMLElement>("[data-taka-asset]")];
    for (const host of hosts) {
        const markup = await loadSvgUrl(TAKA_ASSET_URL);
        if (!host.isConnected) continue;
        host.querySelector(":scope > svg")?.remove();
        host.insertAdjacentHTML("beforeend", markup ?? instantiateActor(TAKA_FALLBACK_SVG));
        host.querySelector(":scope > svg")?.setAttribute("data-taka-source", TAKA_ASSET_URL);
    }
}

/** 左页氛围件（背景层装饰，aria-hidden，不拦截指针） */
export function decorEl(kind: string): HTMLElement {
    const d = document.createElement("div");
    d.className = "decor decor-" + kind;
    d.setAttribute("aria-hidden", "true");
    if (kind === "waves") d.innerHTML = "<i></i><i></i><i></i>";
    if (kind === "bubbles") {
        let html = "";
        for (let i = 0; i < 10; i++) {
            const sz = 6 + Math.round(Math.random() * 14);
            html += `<i style="left:${20 + Math.random() * 55}%;width:${sz}px;height:${sz}px;` +
                    `animation-duration:${5 + Math.random() * 5}s;animation-delay:${Math.random() * 5}s"></i>`;
        }
        d.innerHTML = html;
    }
    return d;
}
