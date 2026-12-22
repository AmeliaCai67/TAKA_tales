import {bindGesture} from '../gestures';
import {overlayHolds} from '../overlays';
import {applyRuby,type PinyinAnnotation} from '../ruby-text';
import {setAuthoredText} from '../authored-text';
import {partitionCollectHits} from './collect-hit-regions';
import {InteractionAudio} from './interaction-audio';
import { uiIcon } from "../ui-icons";
// 收集小游戏玩法组件（2026-09 第四章「你好，757」；2026-10-03 mechanic 组件化 Phase 2 对齐契约，
// plan: docs/superpowers/plans/2026-10-03-mechanic-component-architecture.md）
// 职责：收集页整页渲染（横屏/整页/塔卡可拖/拱门边界/像素换装/物化收集/游动路由/兴趣侦测）
//       + 收集闭环入口（同画面观察→贴标签→录入，实现在 collect-flow.ts）。
// 数据全部来自包级 mechanics 声明（decl）：物品/目标数/成就/跳转 + 拱门几何/绕行点/换装件/玻璃罩；
// 宿主（book.ts renderSceneMechanic）只给画布——spread 生命周期、翻页、导航、成就回调经 MechanicCtx 注入。
import { pack } from "../pack";
import { t, lang } from "../i18n";
import { entryUnlocked } from "../codex";
import { preloadedSvg, warmAudio } from "../preload";
import { reportEvent } from "../events";
import { figure, instantiateActor, loadActor, PIECE_BASE } from "../scene-host";
import { createCollectFlow, type FlowCallbacks } from "./collect-flow";
import type { CollectDecl, CollectItem, MechanicCtx, MechanicHandle } from "./types";

/* ===== 拱门边界模型（2026-09-28 pixel-taka，plan: docs/ux/ch4-pixel-taka.md）=====
   背景图金色窗框内缘 ≈ 半椭圆（页面 % 坐标，书台固定 16:9 与图同比例，% 线性对齐）。
   archVal > 1 = 禁入区外（塔卡可达）；≤ 1 = 禁入区内（塔卡永不可达）。
   几何自 decl.bounds 注入（mount 时覆盖）；缺省 = ch04 tunnel-deep.jpg 的拱门椭圆。
   （v2 曾改对角墙带+自绘 SVG，用户否决后回滚椭圆——背景不动，物品全在拱门内按真实关系摆放。） */
const DEFAULT_BOUNDS = { cx: 50, cy: 90, rx: 45, ry: 70 };
const DEFAULT_BYPASS: [number, number][] = [[15, 10], [50, 4], [85, 10]];
let arch = DEFAULT_BOUNDS;
let bypass = DEFAULT_BYPASS;
const archVal = (x: number, y: number): number =>
    ((x - arch.cx) / arch.rx) ** 2 + ((y - arch.cy) / arch.ry) ** 2;
/** 目标点收进墙外：墙内 → 沿「椭圆中心→目标」径向投影回墙线，再外推 2.5% 余量（贴玻璃而非穿墙） */
function clampOutsideArch(x: number, y: number): [number, number] {
    if (archVal(x, y) > 1) return [x, y];
    const dx = x - arch.cx, dy = y - arch.cy;
    const t = 1 / Math.sqrt((dx / arch.rx) ** 2 + (dy / arch.ry) ** 2);
    const bx = arch.cx + dx * t, by = arch.cy + dy * t;
    const k = 1 + 2.5 / Math.max(1, Math.hypot(bx - arch.cx, by - arch.cy));
    return [arch.cx + (bx - arch.cx) * k, arch.cy + (by - arch.cy) * k];
}
/** 收集物的「玻璃锚点」：物品中心（在墙内）径向投影到墙线外——塔卡观察它的对应贴墙位 */
function glassAnchorOf(it: CollectItem): [number, number] { return clampOutsideArch(it.x, it.y); }

/** 直线段是否穿过禁入区：等距采样，任一点 archVal<1 即穿越 */
function crossesArch(x1: number, y1: number, x2: number, y2: number): boolean {
    for (let i = 1; i < 12; i++) {
        const t = i / 12;
        if (archVal(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t) < 1) return true;
    }
    return false;
}
/* 绕行点（禁入区外必合法）：左顶 / 顶 / 右顶（decl.bypass 可覆盖）。
   端点钳制只管落点不管路径——左右穿场时会从拱门正中游过去（用户 2026-09-28 圈出「塔卡不能走到这片区域内」），
   因此长途移动一律路由：同侧穿越→本侧绕行点；左右穿场→左→顶→右三点。 */
function routeOutside(sx: number, sy: number, tx: number, ty: number): [number, number][] {
    if (!crossesArch(sx, sy, tx, ty)) return [[tx, ty]];
    const leftOf = (v: number) => v < arch.cx;
    if (leftOf(sx) === leftOf(tx)) return [leftOf(sx) ? bypass[0] : bypass[2], [tx, ty]];
    return [leftOf(sx) ? bypass[0] : bypass[2], bypass[1], leftOf(tx) ? bypass[0] : bypass[2], [tx, ty]];
}

/** 单段直线游（页内钳制）；路由由 swimTakaTo 负责 */
function swimLeg(taka: HTMLElement, left: HTMLElement, cxPct: number, cyPct: number, durMs: number, isActive: () => boolean): Promise<void> {
    if (!isActive()) return Promise.resolve();
    const tw = (taka.offsetWidth / (left.clientWidth || 1)) * 100;
    const th = (taka.offsetHeight / (left.clientHeight || 1)) * 100;
    const x = Math.max(0, Math.min(100 - tw, cxPct - tw / 2));
    const y = Math.max(4, Math.min(95 - th, cyPct - th / 2));
    taka.style.transition = `left ${durMs}ms ease-in-out, top ${durMs}ms ease-in-out`;
    taka.style.left = x + "%";
    taka.style.top = y + "%";
    return new Promise(res => setTimeout(() => { if (isActive()) taka.style.transition = ""; res(); }, durMs + 40));
}

/** 塔卡游动动画（2026-09-28 点击兜底，spec: collect-ux-drag-and-feedback；pixel-taka 起过拱门闸口+绕行路由）：
 *  目标点先过 clampOutsideArch（永远不落墙内），再算 routeOutside（路径也不穿墙——长途从拱门顶部绕行）。
 *  默认落点略低于目标（offsetY=4% 页高，别压着目标物）；贴玻璃传 0。拖动可随时接管（down 清 transition）。 */
function swimTakaTo(taka: HTMLElement, left: HTMLElement, cxPct: number, cyPct: number, durMs = 1000, offsetY = 4, isActive: () => boolean = () => true): Promise<void> {
    if (!isActive()) return Promise.resolve();
    [cxPct, cyPct] = clampOutsideArch(cxPct, cyPct + offsetY);
    const tw = (taka.offsetWidth / (left.clientWidth || 1)) * 100;
    const th = (taka.offsetHeight / (left.clientHeight || 1)) * 100;
    const sx = (parseFloat(taka.style.left) || 0) + tw / 2;
    const sy = (parseFloat(taka.style.top) || 0) + th / 2;
    const legs = routeOutside(sx, sy, cxPct, cyPct);
    taka.classList.add("px-swim"); // 游动态（非像素模式时无对应样式，无副作用）
    let p: Promise<void> = Promise.resolve();
    const per = durMs / legs.length;
    for (const [lx, ly] of legs) p = p.then(() => swimLeg(taka, left, lx, ly, per, isActive));
    return p.then(() => { if (isActive()) taka.classList.remove("px-swim"); });
}

/** 塔卡在 collect 页内可拖拽（pointer + setPointerCapture，移动端灵敏） */
function makeTakaDraggable(taka: HTMLElement, left: HTMLElement, signal:AbortSignal, active:()=>boolean): () => void {
    let startL=0,startT=0;taka.style.touchAction='none';
    return bindGesture(taka,{signal,active,start(){taka.style.transition='';startL=parseFloat(taka.style.left)||0;startT=parseFloat(taka.style.top)||0;},
        move(sample){const w=left.clientWidth||1,h=left.clientHeight||1;
            const nl=startL+sample.dx/w*100,nt=startT+sample.dy/h*100;
            const tw=taka.offsetWidth/w*100,th=taka.offsetHeight/h*100;
            const [cx,cy]=clampOutsideArch(nl+tw/2,nt+th/2);
            taka.style.left=Math.max(0,Math.min(100-tw,cx-tw/2))+'%';taka.style.top=Math.max(4,Math.min(95-th,cy-th/2))+'%';
        }});
}

/** 收集页挂载（2026-10-03 Phase 2 契约化：宿主已建 spread + 左页画布并翻页，本函数只做玩法本身）。
 *  布局类（collect-mode/collect-active/collect-page）由组件自理——宿主与引擎不认识任何玩法的类名。 */
export function mountCollect(ctx: MechanicCtx): MechanicHandle {
    let disposed = false;
    let takaOrigHtml: string | null = null; // 换装的还原底片（离开 collect 场景恢复普通立绘）
    let detachDrag: (() => void) | null = null; // 塔卡拖拽清理函数（离开 collect 时卸掉旧监听）
    const timers=new Set<ReturnType<typeof setTimeout>>();
    const later=(fn:()=>void,ms:number)=>{const id=setTimeout(()=>{timers.delete(id);if(!disposed)fn();},ms);timers.add(id);return id;};
    const isActive = () => !disposed&&!document.hidden&&!overlayHolds.active;
    const col = ctx.decl as CollectDecl;
    ctx.spread.classList.toggle('station-mode',!!col.station);
    const sound=new InteractionAudio(isActive);
    arch = col.bounds ?? DEFAULT_BOUNDS;   // 几何参数自声明注入（同数据源供闸口/路由/玻璃罩）
    bypass = col.bypass ?? DEFAULT_BYPASS;

    // 布局类挂点：Game Mode 下画布选择器以 #game-shell 为祖先（.collect-mode .collect-item 等），
    // 非 game（fail-soft 旧书页）仍只挂 spread，保持原行为。
    const game = ctx.game;
    game?.setTask(t("collect.task"));
    (game?.root ?? ctx.spread).classList.add("collect-mode");
    if (game) ctx.spread.classList.add("collect-mode");
    document.body.classList.add("collect-active");
    const left = ctx.host;
    left.classList.add("collect-page");
    // HUD 槽位（Game Mode 全屏外壳）：站点抬头浮在画布，任务/继续/操作区进 game 槽位；无 game 时回落旧挂载点。
    const hud = {
        task: game?.slot("task") ?? left,
        actions: game?.slot("actions") ?? ctx.controls,
    };
    const portrait=left.closest('.portrait-art');portrait?.classList.add('collect-mode');

    const checkpoint=ctx.state.read<{observed?:string[]}>();
    const colState = new Set<string>((checkpoint?.observed??[]).filter(id=>col.items.some(item=>item.id===id)));
    const recordedState = new Set<string>();  // 已录入记忆库的物品（2026-09-07 闭环）
    // 恢复：词条已解锁过的物品直接是「已录入」态（断点续玩/重进故事）
    for (const it of col.items) {
        if (it.codexId && entryUnlocked(pack().id, it.codexId)) { colState.add(it.id); recordedState.add(it.id); }
    }
    const flowCb: FlowCallbacks = {
        onRecorded: (item) => {
            recordedState.add(item.id);
            colState.add(item.id);
            renderStation();sound.play("connect");
            const itemBtn = left.querySelector<HTMLElement>(`.collect-item[data-id="${item.id}"]`);
            itemBtn?.classList.add("recorded");
            // 控制台插画在「记下了」时柔和亮一下；缺 actor 也不影响提交。
            const consoleActor = left.querySelector<HTMLElement>('.scene-actor[data-actor="console"]');
            if (consoleActor) {
                consoleActor.classList.add("console-glow");
                later(() => consoleActor.classList.remove("console-glow"), 900);
            }
            // 全部录入 → 成就（2026-09-07 拍板：ch04_remember 触发点从「集满」改为「录满」）
            if (recordedState.size >= col.required) ctx.unlockAchievement(col.achievement || "");
        },
    };

    /* 唯一进度：站点抬头（带标题或纯计数）浮在画布左上 */
    const station=document.createElement('div');station.className='collect-station';
    const stationTarget = game ? left : hud.task;
    stationTarget.appendChild(station);
    function renderStation(){
        const parts: Node[] = [];
        if (col.station) {
            const heading=document.createElement('span');
            setAuthoredText(heading,col,'stationTitle',lang==='en'?'Undersea tunnel observation station':'海底隧道观察站',lang==='zh');
            parts.push(heading);
        }
        const detail=document.createElement('small');
        detail.textContent=lang==='en'?`Seen ${colState.size}/${col.required} · Saved ${recordedState.size}/${col.required}`:`已看 ${colState.size}/${col.required} · 已记下 ${recordedState.size}/${col.required}`;
        parts.push(detail);
        station.replaceChildren(...parts);
    }
    renderStation();
    if(recordedState.size>=col.required)ctx.unlockAchievement(col.achievement||'');

    /* 塔卡：移入左页 + 换装（decl.takaSkin 声明时；ch04 = pixel-taka「老机器接入隧道旧摄像头」监控画质，
       离开由 cleanup 还原）。皮肤解析与 loadActor 同源两级：包 characters 注册 > 引擎内置件。 */
    const taka = figure();
    left.appendChild(taka);
    const tp = ctx.scene.book?.taka || {};
    taka.style.left = (tp.x ?? 28) + "%";
    taka.style.top = (tp.y ?? 52) + "%";
    taka.style.width = (tp.size ?? 30) + "%";
    (taka.querySelector("svg") as SVGSVGElement).style.transform = "";
    if (col.takaSkin) {
        // 同步读 boot 预载暖缓存（引擎内置件已随 splash 预载）；万一未命中则异步补拉，
        // px-mode 守卫防「已离开 collect 才到货」把像素版注回普通立绘
        const rel = pack().characters?.[col.takaSkin];
        const skinUrl = rel ? pack().baseUrl + rel : PIECE_BASE + col.takaSkin + ".svg";
        if (takaOrigHtml === null) takaOrigHtml = taka.innerHTML;
        const warmSkin=preloadedSvg(skinUrl);taka.innerHTML = warmSkin ? instantiateActor(warmSkin) : "";
        if (!taka.innerHTML) void loadActor(col.takaSkin).then(svg => {
            if (!disposed && ctx.host.contains(taka) && svg && taka.classList.contains("px-mode")) taka.innerHTML = svg;
        });
        taka.classList.add("px-mode", "px-idle");
    }

    const tEnter = Date.now(); // 埋点基准：首次成功交互耗时
    reportEvent({ type: "collect_scene_enter" });

    /* 扫描线转场：接入旧摄像头信号（~900ms 自毁） */
    const scanIn = document.createElement("div");
    scanIn.className = "collect-scanin";
    ctx.spread.appendChild(scanIn);
    later(() => scanIn.remove(), 900);

    // 塔卡中心 % 坐标（style.left/top 是左上角；拱门判定/兴趣侦测都用中心）
    const takaCenter = (): [number, number] => {
        const tl = parseFloat(taka.style.left) || 0, tt = parseFloat(taka.style.top) || 0;
        const tw = (taka.offsetWidth / (left.clientWidth || 1)) * 100;
        const th = (taka.offsetHeight / (left.clientHeight || 1)) * 100;
        return [tl + tw / 2, tt + th / 2];
    };

    // 桌面端（fine pointer）：塔卡跟随光标游动，拖拽手势下线（2026-09-28 拍板统一）；
    // 移动端：保留直接拖动 + 点按游哪
    const FINE_POINTER = window.matchMedia("(pointer: fine)").matches;
    if (FINE_POINTER) {
        let lastFollow = 0;
        left.addEventListener("pointermove", (e) => {
            if(!isActive())return;
            const now = Date.now();
            if (now - lastFollow < 90) return; // 节流：跟随=连续重定向
            lastFollow = now;
            const r = left.getBoundingClientRect();
            void swimTakaTo(taka, left,
                ((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100, 380, 0, isActive);
        },{signal:ctx.signal});
    } else {
        detachDrag = makeTakaDraggable(taka, left, ctx.signal, isActive);
    }

    // 首次进入收集页提示（flip-hint 同款漂浮）：仅桌面细指针保留「跟随光标」一次性提示。
    // 触屏不建节点、不写 session key（2026-11-19 Spec C：拖塔卡/点水域自明，长按教学在手机上挡画面）。
    if (FINE_POINTER && !sessionStorage.getItem("taka_collect_hinted")) {
        sessionStorage.setItem("taka_collect_hinted", "1");
        const h = document.createElement("div");
        h.className = "collect-hint";
        h.innerHTML = uiIcon("drag") + t("book.collect_hint_follow");
        left.appendChild(h);
        later(() => h.remove(), 9000);
    }

    /* ===== 2026-09-28 收集 UX（spec: collect-ux-drag-and-feedback）+ 拱门边界（pixel-taka）===== */
    // 水域/墙内点击：点哪游哪；点墙内 = 塔卡贴到最近玻璃位（规则 3：进不去，这不是失败提示）
    left.addEventListener("click", (e) => {
        if(!isActive())return;
        const el = e.target as HTMLElement;
        if (el !== left && !el.classList.contains("decor")) return; // 只接水域/氛围件（物品/塔卡自己有 handler）
        const r = left.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * 100, py = ((e.clientY - r.top) / r.height) * 100;
        reportEvent({ type: "collect_click", payload: { x: +px.toFixed(1), y: +py.toFixed(1), in_arch: archVal(px, py) <= 1 } });
        void swimTakaTo(taka, left, px, py, 900, 4, isActive); // 拱门闸口在 swimTakaTo 内部
    },{signal:ctx.signal});
    // idle 演示：6s 无操作，塔卡自己游向最近未收集物的玻璃位（不收集；任何按下取消且本场景不再演示）
    const demoTimer = later(() => {
        if(!isActive())return;
        const remain = col.items.filter(i => !colState.has(i.id));
        if (!remain.length) return;
        const [tl, tt] = takaCenter();
        const near = remain.reduce((a, b) => {
            const ga = glassAnchorOf(a), gb = glassAnchorOf(b);
            return Math.hypot(ga[0] - tl, ga[1] - tt) < Math.hypot(gb[0] - tl, gb[1] - tt) ? a : b;
        });
        const [gx, gy] = glassAnchorOf(near);
        void swimTakaTo(taka, left, gx, gy, 1600, 0, isActive); // 慢速，演示感
    }, 6000);
    left.addEventListener("pointerdown", () => clearTimeout(demoTimer), { once: true,signal:ctx.signal });
    // 兴趣侦测（规则 4）：塔卡中心靠近某未收集物的玻璃锚点 → 自动兴趣态（灯亮+贴近+物品 halo 增强）
    const INTEREST_R = 14; // 页 % 距离（宽高混合单位，书台 16:9 下近似圆）
    const interestSeen = new Set<string>(); // collect_interest 每物品每场景只报一次
    const interestTimer = setInterval(() => {
        if(!isActive())return;
        const [tx, ty] = takaCenter();
        // 半径内取最近者（2026-09-30 新布局右侧物品聚集，first-match 会抢错——如猫/水稻锚点都在右墙）
        let hotId: string | null = null, best = INTEREST_R;
        for (const it of col.items) {
            if (colState.has(it.id)) continue;
            const [gx, gy] = glassAnchorOf(it);
            const d = Math.hypot(tx - gx, ty - gy);
            if (d < best) { best = d; hotId = it.id; }
        }
        taka.classList.toggle("px-interested", !!hotId);
        left.querySelectorAll(".collect-item").forEach(el =>
            el.classList.toggle("px-interest", (el as HTMLElement).dataset.id === hotId));
        if (hotId && !interestSeen.has(hotId)) {
            interestSeen.add(hotId);
            reportEvent({ type: "collect_interest", payload: { item: hotId } });
        }
    }, 150);
    // 场景离开清理链：演示计时器 + 兴趣侦测 + （移动端）拖拽监听
    const prevDetach = detachDrag;
    detachDrag = () => { clearTimeout(demoTimer); clearInterval(interestTimer); prevDetach?.(); };
    // 收集物音频后台预热：observe+facts 全段暖 HTTP 缓存，弱网下播放链不再等 buffering
    warmAudio(col.items.flatMap(it => {
        const base = pack().baseUrl + (lang === "en" ? "audio-en" : "audio") + "/collect/" + it.id;
        return [
            ...(it.observe || []).map((_, i) => `${base}.observe_${String(i + 1).padStart(2, "0")}.mp3`),
            ...(it.facts || []).map((_, i) => `${base}.fact_${String(i + 1).padStart(2, "0")}.mp3`),
        ];
    }));

    /* 同画面非模态流程宿主：与继续按钮同挂在 actions/controls，互不覆盖 */
    const flowHost = document.createElement("div");
    flowHost.className = "collect-flow-host";
    hud.actions.appendChild(flowHost);

    const flow = createCollectFlow({
        host: flowHost,
        signal: ctx.signal,
        returnFocus: (id) => {
            const btn = left.querySelector<HTMLElement>(`.collect-item[data-id="${id}"]`);
            if (btn && btn.isConnected && !btn.hidden) btn.focus();
        },
        onRecorded: (item, tags) => flowCb.onRecorded(item, tags),
    });
    /* 集满后可点「继续」 */
    const continueEl = document.createElement("button");
    continueEl.className = "collect-continue continue-action";
    continueEl.hidden = true;
    setAuthoredText(continueEl,col,'continue',t("book.collect_continue"),lang==='zh');
    continueEl.insertAdjacentHTML("beforeend", uiIcon("play"));
    continueEl.onclick = () => { flow.close({ restoreFocus: false }); ctx.nav(col.next!, ""); };
    hud.actions.appendChild(continueEl);
    if (colState.size >= col.required) continueEl.hidden = false;  // 恢复态：早已集满

    /* 物化物品 */
    let collectBusy = false; // 游动收集进行中（点击防抖）
    let firstSuccess = false; // 埋点：本场景首次成功交互（collect_first_success）
    col.items.forEach((it) => {
        const btn = document.createElement("button");
        btn.className = "collect-item";
        btn.style.left = it.x + "%";
        btn.style.top = it.y + "%";
        btn.style.width = (it.size ?? 16) + "%";
        btn.dataset.id = it.id;
        btn.dataset.labelAlign = it.x < 25 ? 'start' : it.x > 75 ? 'end' : 'center';
        const halo = document.createElement("span");
        halo.className = "halo";
        btn.appendChild(halo);
        const a = document.createElement("span");
        a.className = "actor";
        void loadActor(it.actor).then(svg => { if (svg && a.isConnected && !disposed) a.innerHTML = svg; });
        btn.appendChild(a);
        if (it.label) {
            const label = document.createElement("span");
            label.className = "label" + (it.y < 40 ? " below" : "");
            // 未观察物品常驻「看看 / Look closer」提示，揭晓后显示真名（2026-11-17 P1-3）
            label.textContent = colState.has(it.id) ? it.label : t("collect.look_closer");
            if(colState.has(it.id))applyRuby(label,it.label,(it as CollectItem & {labelPinyin?:PinyinAnnotation}).labelPinyin,'collect-label');
            btn.appendChild(label);
        }
        // 收集成功统一出口：贴玻璃扫描演出 + 即时音效 + 扫描扩散环 + 灯闪 + 揭晓标签 + 计数 + 同画面贴标签
        const doCollect = () => {
            if (disposed) return;
            if (!firstSuccess) { // 埋点：首次成功交互耗时（自场景进入）
                firstSuccess = true;
                reportEvent({ type: "collect_first_success", payload: { elapsed_ms: Date.now() - tEnter, item: it.id } });
            }
            taka.classList.add("px-scan"); // 贴玻璃扫描（像素塔卡：扫描线扫过全身）
            later(() => taka.classList.remove("px-scan"), 1000);
            colState.add(it.id);ctx.state.write({observed:[...colState]});
            btn.classList.add("collected");
            sound.play("scan"); // 即时音效（WebAudio 合成，零网络）
            const ring = document.createElement("span"); // 扫描扩散环：点击瞬间的视觉反馈
            ring.className = "scan-ring";
            btn.appendChild(ring);
            later(() => ring.remove(), 750);
            const labelEl = btn.querySelector(".label"); // 揭晓真名
            if (labelEl && it.label) { labelEl.textContent = it.label;applyRuby(labelEl as HTMLElement,it.label,(it as CollectItem & {labelPinyin?:PinyinAnnotation}).labelPinyin,'collect-label'); labelEl.classList.add("revealed"); }
            renderStation();
            taka.classList.add("collect-flash"); // 塔卡灯闪，收集反馈
            later(() => taka.classList.remove("collect-flash"), 700);
            if (colState.size >= col.required) {
                continueEl.hidden = false; // 看满即解锁继续（不强制录入——不惩罚跳过）
            }
            flow.open(it, { recorded: false, phase: "tags" });
        };
        btn.onclick = (e) => {
            e.stopPropagation();
            if(!isActive())return;
            if (colState.has(it.id)) { // 已看：直接进入标签/回看
                flow.open(it, { recorded: recordedState.has(it.id), phase: recordedState.has(it.id) ? undefined : "tags" });
                return;
            }
            if (collectBusy) return;
            // 贴玻璃收集（2026-09-28 pixel-taka 规则 5）：塔卡游到该物的玻璃锚点贴上，再扫描收集。
            // 塔卡永远进不了墙内——nearTaka 旧门槛已随拱门边界模型退役。
            collectBusy = true;
            const [gx, gy] = glassAnchorOf(it);
            void swimTakaTo(taka, left, gx, gy, 900, 0, isActive).then(() => {
                collectBusy = false;
                if(!isActive())return;
                if (!colState.has(it.id)) doCollect();
            });
        };
        if (colState.has(it.id)) btn.classList.add("collected");       // 恢复态样式
        if (recordedState.has(it.id)) btn.classList.add("recorded");   // 恢复态：暖黄常亮 ✓
        left.appendChild(btn);
    });

    // 字号/画幅/标签揭晓都会改变标签尺寸。靠近的物品标签向上错开，避免小横屏互相遮住。
    let labelFrame = 0;
    const layoutLabels = () => {
        cancelAnimationFrame(labelFrame);
        labelFrame = requestAnimationFrame(() => {
            if (disposed) return;
            const labels = [...left.querySelectorAll<HTMLElement>('.collect-item > .label')];
            for (const label of labels) label.style.marginBottom = '0px';
            const rows = labels.map(label => ({ label, rect: label.getBoundingClientRect() }))
                .sort((a, b) => b.rect.top - a.rect.top);
            const placed: DOMRect[] = [];
            const top = left.getBoundingClientRect().top + 8;
            for (const { label, rect } of rows) {
                let shift = 0;
                for (const other of placed) {
                    if (rect.left < other.right + 8 && rect.right > other.left - 8 &&
                        rect.bottom - shift > other.top - 8 && rect.top - shift < other.bottom + 8) {
                        shift = Math.min(rect.bottom - other.top + 8, Math.max(0, rect.top - top));
                    }
                }
                label.style.marginBottom = `${shift}px`;
                placed.push(label.getBoundingClientRect());
            }
        });
    };
    const labelObserver = new ResizeObserver(layoutLabels);
    labelObserver.observe(left);
    left.querySelectorAll('.collect-item, .collect-item > .label').forEach(el => labelObserver.observe(el));
    layoutLabels();

    /* 玻璃罩（2026-09-30 横切面世界观）：拱门弧线以下为隧道内部、塔卡永远进不去——
       统一光学处理（淡蓝 tint + 斜向高光 + 内缘细线）让「玻璃那边」一眼可辨。
       形状与 bounds 同一数据源；罩在收集物/演员之上、塔卡之下（z 见 styles.css）。 */
    partitionCollectHits(left,ctx.signal);
    if (col.glass) {
        const glass = document.createElement("div");
        glass.className = "tunnel-glass";
        glass.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="tg-sheen" x1="0" y1="0" x2="0.85" y2="1">
                <stop offset="0" stop-color="rgba(255,255,255,0.15)"/>
                <stop offset="0.45" stop-color="rgba(255,255,255,0.03)"/>
                <stop offset="1" stop-color="rgba(150,205,245,0.12)"/>
            </linearGradient></defs>
            <ellipse cx="${arch.cx}" cy="${arch.cy}" rx="${arch.rx}" ry="${arch.ry}"
                fill="url(#tg-sheen)" stroke="rgba(235,248,255,0.26)" stroke-width="0.5"/>
        </svg>`;
        left.appendChild(glass);
    }

    // 竖屏也保持正向任务提示，不再强制旋转（2026-11-17 P1-3）
    if (ctx.game && window.matchMedia('(orientation: portrait)').matches) {
        ctx.game.setHint(t("collect.task"));
    }

    ctx.onDone(); // collect 节点无打字机文本，直接收尾

    return {
        cleanup: () => {
            if(disposed)return;ctx.state.write({observed:[...colState]});disposed = true;for(const timer of timers)clearTimeout(timer);timers.clear();portrait?.classList.remove('collect-mode');
            sound.cleanup();
            labelObserver.disconnect();
            cancelAnimationFrame(labelFrame);
            if (detachDrag) detachDrag();
            flow.dispose();
            flowHost.remove();
            const f = document.getElementById("taka-figure");
            if (f && f.classList.contains("px-mode") && takaOrigHtml !== null) {
                f.innerHTML = takaOrigHtml; // 还原普通立绘（像素塔卡是 collect 场景的监控画质限定）
                f.classList.remove("px-mode", "px-swim", "px-scan", "px-interested");
            }
            document.body.classList.remove("collect-active");
            ctx.spread.classList.remove("collect-mode","station-mode");
            game?.root.classList.remove("collect-mode","station-mode");
        },
    };
}
// 注册在 registry.ts 显式完成（registerMechanic("collect", mountCollect)）——组件不反向 import 注册表，防模块环
