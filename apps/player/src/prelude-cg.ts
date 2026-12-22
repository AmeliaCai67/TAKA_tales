// 序章进入的第一幕：全幅开场 CG。
//
// CG 正在隔壁管线制作，文件通常不在包里。这里的契约是「永远能结束」：
//   1. 先试 collage/opening_cg.mp4 → .webm，播到 ended 自然结束；
//   2. 文件缺失、解码失败、加载超时或播放被拒 → 深海色调占位画布 + 可点击跳过，3s 自动结束；
//   3. 任何路径都可以点击跳过，也都有硬上限，不会把序章卡在暗场里。
// 减少动效时不播 CG（占位也不放动画），直接结束。
import { resolveCollageUrl } from "./collage-stage";
import { bindGesture } from "./gestures";
import { OPENING_CG_VERSION, cachedOpeningCgUrl } from "./prelude-cg-cache";

export type CgLabelKey = "cg_playing" | "cg_skip";

export interface OpeningCgOptions {
    signal: AbortSignal;
    baseUrl?: string;
    reducedMotion?: boolean;
    /** 带声音播放（默认开）。进入章节前关掉语音时由调用方传 false。 */
    sound?: boolean;
    /** 占位画布的自动结束时间。缺省 3000ms。 */
    placeholderMs?: number;
    /** 真视频的硬上限，防坏文件挂死。缺省 15000ms。 */
    videoCapMs?: number;
    /** 视频迟迟不 loadeddata 时改走占位。缺省 1500ms。 */
    loadMs?: number;
    schedule?: (ms: number, fn: () => void) => () => void;
    label?: (key: CgLabelKey) => string;
}

export interface OpeningCgHandle {
    root: HTMLElement;
    done: Promise<void>;
    skip: () => void;
    dispose: () => void;
    /** 这次是否走了占位兜底（含视频缺失/失败/超时）。 */
    isPlaceholder: () => boolean;
}

const DEFAULT_TEXT: Record<CgLabelKey, string> = {
    cg_playing: "开场 CG 播放中（点击跳过）",
    cg_skip: "跳过",
};

function defaultSchedule(ms: number, fn: () => void): () => void {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
}

/** 换片时递增：浏览器媒体缓存按 URL 记账，不带版本号会继续放旧片。 */
const CG_VERSION = OPENING_CG_VERSION;

/** 全幅开场 CG。挂进 .portrait-camera，调用方负责在 done 后淡出并摘掉。 */
export function mountOpeningCg(camera: HTMLElement, opts: OpeningCgOptions): OpeningCgHandle {
    const schedule = opts.schedule ?? defaultSchedule;
    const label = (key: CgLabelKey) => opts.label?.(key) || DEFAULT_TEXT[key];
    const timers: (() => void)[] = [];
    let video: HTMLVideoElement | null = null;
    let fallback: HTMLElement | null = null;
    let placeholder = false;
    let ready = false;
    let settled = false;
    let settle: () => void = () => {};
    const done = new Promise<void>((resolve) => { settle = resolve; });

    const root = document.createElement("div");
    root.className = "prelude-cg";

    const later = (ms: number, fn: () => void) => {
        const cancel = schedule(ms, fn);
        timers.push(cancel);
        return cancel;
    };

    const finish = () => {
        if (settled) return;
        settled = true;
        for (const cancel of timers.splice(0)) cancel();
        settle();
    };

    const showFallback = () => {
        if (settled || placeholder) return;
        placeholder = true;
        video?.pause?.();
        if (fallback) fallback.hidden = false;
        root.classList.add("is-placeholder");
        later(opts.placeholderMs ?? 3000, finish);
    };

    // 占位画布：深海渐层 + 缓慢漂移的光斑，纯 CSS 动效（见 pre-sequence.css）。
    fallback = document.createElement("div");
    fallback.className = "prelude-cg-fallback";
    const note = document.createElement("p");
    note.className = "prelude-cg-note";
    note.textContent = label("cg_playing");
    fallback.append(note);
    root.append(fallback);

    const skipButton = document.createElement("button");
    skipButton.type = "button";
    skipButton.className = "prelude-cg-skip";
    skipButton.textContent = label("cg_skip");
    root.append(skipButton);

    const skip = () => finish();
    bindGesture(skipButton, { signal: opts.signal, tap: skip });
    bindGesture(root, { signal: opts.signal, tap: skip });

    camera.append(root);

    if (opts.reducedMotion) {
        // 减少动效：不给全屏动态画面，直接接拖拽。
        showFallback();
        finish();
        if (opts.signal.aborted) finish();
        return handle();
    }

    const mp4 = resolveCollageUrl(`collage/opening_cg.mp4?v=${CG_VERSION}`, opts.baseUrl);
    if (!mp4) {
        showFallback();
        return handle();
    }
    const webm = resolveCollageUrl(`collage/opening_cg.webm?v=${CG_VERSION}`, opts.baseUrl);
    // 启动门展示后预取的开场 CG 已在本地 Cache API/内存里：直接用 Blob URL，绕过网络与代理缓存头。
    const mp4Src = cachedOpeningCgUrl(mp4) ?? mp4;
    const webmSrc = cachedOpeningCgUrl(webm) ?? webm;
    const wantSound = opts.sound !== false;
    video = document.createElement("video");
    video.className = "prelude-cg-video";
    video.muted = !wantSound;
    video.playsInline = true;
    video.preload = "auto";
    // muted 属性只影响自动播放判定，真正静音靠 muted 属性值；有声音时不要写这个属性。
    if (!wantSound) video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("aria-hidden", "true");
    for (const [src, type] of [[mp4Src, "video/mp4"], [webmSrc, "video/webm"]] as const) {
        if (!src) continue;
        const source = document.createElement("source");
        source.src = src;
        source.type = type;
        video.append(source);
    }
    fallback.hidden = true;
    root.prepend(video);

    const begin = () => {
        if (ready || settled || placeholder) return;
        ready = true;
        fallback!.hidden = true;
        // 有声音时先按有声播放；被自动播放策略拦下就退回静音再试一次，
        // 而不是直接掉进占位兜底（画面还是要放的）。
        const attempt = (muted: boolean) => {
            if (!video || settled || placeholder) return;
            video.muted = muted;
            if (muted) video.setAttribute("muted", "");
            const playing = video.play?.();
            if (playing && typeof playing.catch === "function") {
                playing.catch(() => {
                    if (!muted) { attempt(true); return; }
                    showFallback();
                });
            }
        };
        attempt(!wantSound);
    };
    video.addEventListener("loadeddata", begin);
    video.addEventListener("playing", begin);
    video.addEventListener("ended", finish);
    video.addEventListener("error", showFallback);
    // 两个 source 都失败时，部分浏览器只在 video 上报一次 error；超时兜底同一条路。
    later(opts.loadMs ?? 1500, () => { if (!ready) showFallback(); });
    // 硬上限：读到时长后按「片长 + 5s」放宽，别把 30s 的开场 CG 拦腰截断；
    // 元数据迟迟不来时仍用 15s 保底（此时通常早已走 loadMs 的占位兜底）。
    let capCancel = later(opts.videoCapMs ?? 15000, finish);
    video.addEventListener("loadedmetadata", () => {
        if (settled || placeholder) return;
        capCancel();
        const duration = video?.duration ?? 0;
        if (Number.isFinite(duration) && duration > 0) {
            capCancel = later(duration * 1000 + 5000, finish);
        }
    });

    if (opts.signal.aborted) finish();
    else opts.signal.addEventListener("abort", finish, { once: true });

    function handle(): OpeningCgHandle {
        return {
            root,
            done,
            skip,
            isPlaceholder: () => placeholder,
            dispose() {
                finish();
                video?.pause?.();
                if (video) {
                    video.removeAttribute("src");
                    for (const source of Array.from(video.querySelectorAll("source"))) source.remove();
                    video.load?.();
                }
                root.remove();
            },
        };
    }
    return handle();
}
