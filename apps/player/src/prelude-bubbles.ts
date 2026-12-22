// 序章收束：旁白念到「想去海面上看看」时，从塔卡上方浮起几颗气泡。
// 纯 CSS 关键帧，不排时间轴；减少动效时一颗不放。
export interface BubbleOptions {
    reducedMotion?: boolean;
    count?: number;
}

/** at 是 .portrait-camera 本地坐标（px）。返回整组节点，调用方负责在换场景时摘掉。 */
export function burstBubbles(camera: HTMLElement, at: { x: number; y: number }, opts: BubbleOptions = {}): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "prelude-bubbles";
    wrap.setAttribute("aria-hidden", "true");
    wrap.style.left = `${at.x}px`;
    wrap.style.top = `${at.y}px`;
    if (!opts.reducedMotion) {
        const count = opts.count ?? 6;
        for (let index = 0; index < count; index += 1) {
            const bubble = document.createElement("i");
            bubble.className = "prelude-bubble";
            bubble.style.animationDelay = `${(index * 130).toString()}ms`;
            bubble.style.animationDuration = `${(1900 + (index % 3) * 340).toString()}ms`;
            wrap.append(bubble);
        }
    }
    camera.append(wrap);
    return wrap;
}
