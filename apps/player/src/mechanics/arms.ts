import { bindGesture } from '../gestures';
import { readingDelay } from '../overlays';
import { findSvgPart } from '../scene-host';
export type ArmPhase = 'idle' | 'approach' | 'contact' | 'response' | 'rest';
export interface ArmContact {
    actor: string;
    target: [
        number,
        number
    ];
    sourcePart: string;
    shoulder: [
        number,
        number
    ];
    tip: [
        number,
        number
    ];
    response: number;
}
/** A tap on the actual target drives the existing arm mesh. No surrogate prop or drag gesture.
 *  UX-09（P2-7）：pointerdown 即给填色/轻响反馈并起手；源立绘、sourcePart 或目标任一缺失时
 *  走声明 x/y 降级——按钮不隐藏、点击直接 contact+response，无 mesh 动画、无异常。 */
export function mountArmTouch(options: {
    button: HTMLButtonElement;
    host: HTMLElement;
    source(): SVGSVGElement;
    contact: ArmContact;
    active(): boolean;
    onPress(): void;
    onPhase(phase: ArmPhase): void;
    onContact(): void;
    respond(): Promise<void>;
    onRest(): void;
}) {
    const { button, host, contact } = options;
    const life = new AbortController(), reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let revision = 0, disposed = false, busy = false, frame = 0, animation: Animation | undefined, cancelDelay = () => { };
    let source = options.source();
    let original = source ? findSvgPart<SVGGElement>(source, contact.sourcePart) : null;
    let arm = original?.cloneNode(true) as SVGGElement | undefined;
    const oldDisplay = original?.style.display ?? '', oldOverflow = source?.style.overflow ?? '';
    /* UX-09：mount 时的声明位置（interactions x/y）——mesh 定位用 px 覆盖后，降级路径恢复这里 */
    const homeLeft = button.style.left, homeTop = button.style.top;
    const attach = (root: SVGSVGElement): void => {
        arm!.removeAttribute('id');
        arm!.dataset.contactArm = 'true';
        root.querySelector('.tk-art')!.append(arm!);
    };
    if (source && arm && source.querySelector('.tk-art')) {
        attach(source);
        original!.style.display = 'none';
        source.style.overflow = 'visible';
    } else {
        arm = undefined; // 缺源/缺部件/缺容器：无 mesh，降级到声明 x/y 直接接触
    }
    const target = () => host.querySelector<SVGSVGElement>(`.scene-actor[data-actor="${CSS.escape(contact.actor)}"] svg`);
    const point = () => { const matrix = target()?.getScreenCTM(); return matrix ? new DOMPoint(...contact.target).matrixTransform(matrix) : null; };
    const fit = () => {
        if (disposed)
            return;
        const live = options.source();
        if (live !== source) {
            ++revision;
            animation?.cancel();
            cancelDelay();
            busy = false;
            arm?.remove();
            if (original)
                original.style.display = oldDisplay;
            source = live;
            source?.querySelector('[data-contact-arm]')?.remove();
            original = source ? findSvgPart<SVGGElement>(source, contact.sourcePart) : null;
            if (source && original && source.querySelector('.tk-art')) {
                original.style.display = oldDisplay;
                arm = original.cloneNode(true) as SVGGElement;
                attach(source);
                original.style.display = 'none';
                source.style.overflow = 'visible';
            }
            else {
                arm = undefined;
            }
            phase(button.classList.contains('touch-done') ? 'rest' : 'idle');
        }
        /* UX-09：mesh 存活校验——克隆臂/源部件被外部移除（源损坏）时立即降级到声明 x/y */
        const meshLive = !!(arm && arm.isConnected && source && original && source.contains(original) && source.querySelector('.tk-art'));
        const p = meshLive ? point() : null, bounds = host.getBoundingClientRect();
        if (meshLive && p) {
            button.hidden = false;
            button.style.left = `${p.x - bounds.left}px`;
            button.style.top = `${p.y - bounds.top}px`;
        }
        else {
            // 降级：回到 interactions 声明的 x/y（mesh 的 px 定位撤销），按钮保持可见可点
            button.hidden = false;
            button.style.left = homeLeft;
            button.style.top = homeTop;
        }
        frame = requestAnimationFrame(fit);
    };
    const phase = (value: ArmPhase) => {
        button.dataset.armPhase = value;
        if (value === 'contact' || value === 'rest') button.classList.remove('touch-press');
        options.onPhase(value); button.dispatchEvent(new CustomEvent('arm-phase', { bubbles: true, detail: { phase: value } }));
    };
    const approach = async () => {
        if (busy || !options.active())
            return;
        busy = true;
        const meshLive = !!(arm && arm.isConnected && source && original && source.contains(original) && source.querySelector('.tk-art'));
        const p = meshLive ? point() : null;
        const matrix = meshLive ? (arm!.parentElement && (arm!.parentElement as unknown as SVGGraphicsElement).getScreenCTM()) : null;
        if (!meshLive || !p || !matrix) {
            // UX-09 降级：mesh 或目标点不可用——直接接触（完成/持久化在 onContact）并照常回应
            phase('contact');
            options.onContact();
            cancelDelay = readingDelay(() => {
                if (disposed)
                    return;
                phase('response');
                void options.respond().catch(() => { }).then(async () => {
                    if (disposed)
                        return;
                    phase('rest');
                    busy = false;
                    options.onRest();
                });
            }, reduced.matches ? 0 : 420);
            return;
        }
        const mine = ++revision;
        const liveArm = arm!;
        phase('approach');
        const local = p.matrixTransform(matrix.inverse()), [sx, sy] = contact.shoulder, [tx, ty] = contact.tip;
        const ox = tx - sx, oy = ty - sy, len = Math.hypot(ox, oy), ux = ox / len, uy = oy / len;
        const dx = local.x - sx, dy = local.y - sy, newLen = Math.hypot(dx, dy), vx = dx / newLen, vy = dy / newLen, scale = newLen / len;
        // Stretch along the chain; preserve its thickness perpendicular to the chain.
        const a = vx * scale * ux + vy * uy, b = vy * scale * ux - vx * uy, c = vx * scale * uy - vy * ux, d = vy * scale * uy + vx * ux;
        const transform = `matrix(${a},${b},${c},${d},${sx - a * sx - c * sy},${sy - b * sx - d * sy})`;
        if (!reduced.matches) {
            animation = liveArm.animate([{ transform: 'matrix(1,0,0,1,0,0)' }, { transform }], { duration: 480, fill: 'forwards', easing: 'ease-in-out' });
            await animation.finished.catch(() => { });
        }
        if (disposed || mine !== revision)
            return;
        animation?.cancel();
        liveArm.setAttribute('transform', transform);
        button.dataset.contactTransform = transform;
        phase('contact');
        options.onContact();
        cancelDelay = readingDelay(() => {
            if (disposed || mine !== revision)
                return;
            phase('response');
            void options.respond().catch(() => { }).then(async () => {
                if (disposed || mine !== revision)
                    return;
                if (!reduced.matches) {
                    animation = liveArm.animate([{ transform }, { transform: 'matrix(1,0,0,1,0,0)' }], { duration: 280, fill: 'forwards', easing: 'ease-in-out' });
                    await animation.finished.catch(() => { });
                    if (disposed || mine !== revision)
                        return;
                    animation.cancel();
                }
                liveArm.removeAttribute('transform');
                phase('rest');
                busy = false;
                options.onRest();
            });
        }, reduced.matches ? 0 : 420);
    };
    bindGesture(button, {
        signal: life.signal,
        active: () => options.active() && !busy,
        // UX-09：pointerdown 立即给轻响+填色反馈并起手；键盘/合成点击走 tap 起手（busy 防重入）
        start() {
            button.classList.add('touch-press');
            options.onPress();
            void approach();
        },
        end() { button.classList.remove('touch-press'); },
        tap() { void approach(); },
    });
    phase(button.classList.contains('touch-done') ? 'rest' : 'idle');
    fit();
    return { cleanup() { if (disposed)
            return; disposed = true; life.abort(); cancelDelay(); animation?.cancel(); cancelAnimationFrame(frame); arm?.remove(); if (source) { source.style.overflow = oldOverflow; source.querySelector('[data-contact-arm]')?.remove(); } if (original)
            original.style.display = oldDisplay; } };
}
