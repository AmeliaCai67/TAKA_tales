/** Overlapping transparent rectangles share input along their centre bisector.
 *  Each target also gets at least a 44×44 CSS px hit area around its centre,
 *  so small actors like the bee stay tappable without enlarging the artwork.
 *  The clip-path keeps the partition so the cat/grass edges do not steal each other. */
export function partitionCollectHits(host: HTMLElement, signal: AbortSignal): void {
    const MIN_HIT = 44;
    const buttons = [...host.querySelectorAll<HTMLElement>('.collect-item')];
    const targets = buttons.map(button => {
        const hit = document.createElement('span');
        hit.className = 'collect-hit';
        hit.setAttribute('aria-hidden', 'true');
        hit.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:max(100%,44px);height:max(100%,44px);pointer-events:auto;z-index:3;';
        button.append(hit);
        return hit;
    });
    const fit = () => {
        if (signal.aborted) return;
        const rawRects = buttons.map(b => b.getBoundingClientRect());
        for (const [i, r] of rawRects.entries()) {
            if (!r.width || !r.height) continue;
            const cx = r.x + r.width / 2;
            const cy = r.y + r.height / 2;
            const w = Math.max(r.width, MIN_HIT);
            const h = Math.max(r.height, MIN_HIT);
            const R = {
                left: cx - w / 2,
                top: cy - h / 2,
                right: cx + w / 2,
                bottom: cy + h / 2,
                width: w,
                height: h,
            };
            let points = [[R.left, R.top], [R.right, R.top], [R.right, R.bottom], [R.left, R.bottom]];
            for (const [j, other] of rawRects.entries()) {
                if (i === j || !other.width || !other.height) continue;
                const ox = other.x + other.width / 2;
                const oy = other.y + other.height / 2;
                const nx = ox - cx;
                const ny = oy - cy;
                if (!nx && !ny) continue;
                const limit = (ox * ox + oy * oy - cx * cx - cy * cy) / 2;
                const clipped: number[][] = [];
                for (const [k, a] of points.entries()) {
                    const b = points[(k + 1) % points.length];
                    const da = nx * a[0] + ny * a[1] - limit;
                    const db = nx * b[0] + ny * b[1] - limit;
                    if (da <= 0) clipped.push(a);
                    if ((da <= 0) !== (db <= 0)) {
                        const t = da / (da - db);
                        clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                    }
                }
                points = clipped;
            }
            targets[i].style.clipPath = 'polygon(' + points.map(([x, y]) =>
                `${(x - R.left) / R.width * 100}% ${(y - R.top) / R.height * 100}%`
            ).join(',') + ')';
        }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    buttons.forEach(b => observer.observe(b));
    fit();
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}
