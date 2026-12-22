import { artRatio, containRect, DEFAULT_ART_RATIO, LAYOUT_VERSION } from './game-geometry';
import { pack } from './pack';
import { playbackHolds } from './overlays';
import { mountNarrativeView } from './game-narrative-view';
import type { VerticalPage } from './story';
import { resolveStoryText } from './story-state';
import type { Scene } from './story';
import { lang } from './i18n';

export type GameSurface = 'book' | 'portrait';

export type GameSlot = 'narrative' | 'task' | 'progress' | 'status' | 'actions' | 'overlay';

export interface GameDrawerOptions {
    label: string;
    tone?: 'chat' | 'console' | 'naming' | 'ai';
    onClose?: () => void;
}

export interface GameShell {
    readonly root: HTMLElement;
    readonly frame: HTMLElement;
    readonly canvas: HTMLElement;
    readonly overlay: HTMLElement;
    readonly surface: GameSurface;
    readonly layoutVersion: number;
    setArt(rel: string | undefined, opts?: { fade?: boolean }): void;
    slot(name: GameSlot): HTMLElement;
    readonly narration: ReturnType<typeof mountNarrativeView>;
    setNarrative(text: string, unit?: VerticalPage): void;
    showFullText(content: HTMLElement): () => void;
    setTask(text: string): void;
    /** Legacy hint storage; the visible instruction now belongs to task. */
    setHint(text: string): void;
    setProgress(text: string, ratio?: number): void;
    setStatus(text: string): void;
    openDrawer(content: HTMLElement, options: GameDrawerOptions): () => void;
    closeDrawer(): void;
    destroy(): void;
}

let current: GameShell | null = null;

export function gameShell(): GameShell | null { return current; }

/** 交互舞台判定：mechanic 或任意非 torch 触点。torch-only 对话留在阅读面，不看 advance。 */
export function isInteractionStage(scene: Scene): boolean {
    const interactions = scene.interactions ?? [];
    return !!scene.mechanic || interactions.some(interaction => interaction.kind !== 'torch');
}

export function mountGameShell(input: {
    scene: Scene;
    sceneKey: string;
    surface: GameSurface;
    art?: string;
}): GameShell {
    current?.destroy();

    const root = document.createElement('div');
    root.id = 'game-shell';
    root.className = 'game-shell';
    root.dataset.surface = input.surface;
    root.dataset.scene = input.sceneKey;
    root.dataset.ending = String(!!input.scene.ending);
    root.innerHTML = `
        <div class="game-backdrop" aria-hidden="true"></div>
        <div class="game-content" data-game-content>
            <div class="game-frame">
                <div class="game-overlay">
                    <div class="game-canvas"><div class="game-art" aria-hidden="true"></div></div>
                </div>
            </div>
            <section class="game-dock" aria-label="${lang === 'en' ? 'Story and actions' : '故事与操作'}">
                <section class="game-narrative-area">
                    <div class="game-narrative-reading"><div class="game-narrative" data-game-narrative aria-live="polite" tabindex="-1"></div></div>
                    <div class="game-narrative-tools">
                        <div class="game-transport">
                            <button class="game-button" data-narrative-prev type="button" aria-label="${lang === 'en' ? 'Previous line' : '上一句'}">‹</button>
                            <button class="game-button" data-narrative-pause type="button" aria-label="${lang === 'en' ? 'Play narration' : '播放旁白'}"><svg class="game-play-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 11 7-11 7Z"/></svg><svg class="game-pause-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg></button>
                            <button class="game-button" data-narrative-next type="button" aria-label="${lang === 'en' ? 'Next line' : '下一句'}">›</button>
                            <span class="game-narrative-position" data-narrative-position aria-hidden="true"></span>
                        </div>
                        <button class="game-button" data-full-text type="button">${lang === 'en' ? 'Full story' : '查看全文'} <span aria-hidden="true">↗</span></button>
                    </div>
                </section>
                <div class="game-hud" data-game-hud>
                    <div class="game-prompt">
                        <div class="game-task" data-game-task tabindex="-1"></div>
                        <div class="game-status" data-game-status role="status" aria-live="polite"></div>
                    </div>
                    <div class="game-progress" data-game-progress role="progressbar" aria-valuemin="0" aria-valuemax="100"></div>
                    <div class="game-actions" data-game-actions></div>
                </div>
            </section>
            <button class="game-hint" data-game-hint hidden><span class="game-hint-label"></span></button>
        </div>
        <div class="game-scrim" data-game-scrim hidden></div>
        <aside class="game-drawer" data-game-drawer role="dialog" aria-modal="true" hidden></aside>`;
    document.getElementById('stage')!.append(root);

    const frame = root.querySelector<HTMLElement>('.game-frame')!;
    const canvas = root.querySelector<HTMLElement>('.game-canvas')!;
    const artLayer = canvas.querySelector<HTMLElement>('.game-art')!;
    const overlay = root.querySelector<HTMLElement>('.game-overlay')!;
    const backdrop = root.querySelector<HTMLElement>('.game-backdrop')!;
    const hint = root.querySelector<HTMLElement>('.game-hint')!;
    const hintLabel = root.querySelector<HTMLElement>('.game-hint-label')!;
    const drawer = root.querySelector<HTMLElement>('[data-game-drawer]')!;
    const scrim = root.querySelector<HTMLElement>('[data-game-scrim]')!;

    document.body.classList.add('game-active');
    document.body.dataset.gameSurface = input.surface;

    let ratio = DEFAULT_ART_RATIO;
    root.tabIndex = -1;
    const focusFallback = () => {
        const task = root.querySelector<HTMLElement>('[data-game-task]');
        (task?.getClientRects().length ? task : root).focus();
    };

    const focusKeyOf = (el: Element | null): string | null => {
        if (!el || !root.contains(el)) return null;
        if (el === root.querySelector('[data-game-task]')) return 'task';
        if (el === hint) return 'hint';
        return (el as HTMLElement).dataset.touch || (el as HTMLElement).dataset.id || (el as HTMLElement).dataset.actor || null;
    };
    const restoreFocus = (key: string | null) => {
        if (!key) return;
        let target: HTMLElement | null = null;
        if (key === 'task') target = root.querySelector<HTMLElement>('[data-game-task]');
        else if (key === 'hint') target = hint;
        else target = root.querySelector<HTMLElement>(`[data-touch="${key}"], [data-id="${key}"], [data-actor="${key}"]`);
        if (target && target.isConnected && !target.hidden) target.focus();
        else focusFallback();
    };
    const fit = () => {
        if (!root.isConnected) return;
        const prevFocus = focusKeyOf(document.activeElement);
        const sideHud = window.matchMedia('(orientation: landscape) and (min-width: 700px) and (max-height: 600px)').matches;
        // UX-03（P1-9）：一行指令型玩法（otter kind h 落 data-activity-compact）——
        // dock 只装指令与动作钮，画布预留改用紧凑值（实际 dock 高度或等效常量），
        // 且构图比钳到竖向 3:4：原画 4:3 在 360 宽下 contain 高度恒为 270px，
        // 不改构图比永远到不了舞台 ≥55% 的目标。原画在画布内 cover 裁切（CSS）。
        const compact = root.dataset.activityCompact === 'true';
        // 紧凑预留 = 实际 dock 高度 + 底部呼吸位，下限 240（等效紧凑常量，内容未挂载时兜底）。
        // dock 为 absolute 定位、高度只由内容决定，测量不与画幅互相反馈；
        // 玩法内容挂载后 otter.ts 会再触发 resize 走一次本函数（内容挂载后的再次 fit）。
        const compactReserve = Math.max(240,
            compact ? Math.ceil(root.querySelector<HTMLElement>('.game-dock')?.getBoundingClientRect().height ?? 0) + 48 : 0);
        // Fixed layout tokens: narrative and controls never participate in art measurement.
        // 2026-11-19 collect 短横屏（宽<700 矮横屏，如 640×360 / 200% 的 1280×720）：手机档
        // 364px 预留是竖屏口径，innerHeight-364-56 在 360 高下为负，画布被 containRect 压成
        // 2×1px、收集物不可真点（真机验收反馈）。collect 走 120px 紧凑预留，与 collect.css
        // 「(max-width:699)&landscape&(max-height:470) 放开 dock min-height/阅读带」配对；
        // 其它场景与其它视口的预留一字不动（主会话拍板 2026-11-19）。
        const shortLandscapeCollect = !compact && !sideHud && window.innerWidth < 700 &&
            !!input.scene.mechanic && pack().mechanics?.[input.scene.mechanic]?.type === 'collect' &&
            window.matchMedia('(orientation: landscape) and (max-height: 470px)').matches;
        const reserve = compact ? compactReserve
            : sideHud ? 12
            : shortLandscapeCollect ? 120
            : (window.innerWidth < 700 ? (input.scene.ending ? 388 : 364) : 312);
        const topReserve = 56;
        const sideWidth = Math.min(360, Math.max(320, window.innerWidth * .34));
        const availableWidth = sideHud ? window.innerWidth - sideWidth - 36 : window.innerWidth;
        root.style.setProperty('--game-chrome-size', `${reserve}px`);
        root.style.setProperty('--game-side-size', `${sideWidth}px`);
        const rect = containRect(Math.max(1, availableWidth), Math.max(1, window.innerHeight - reserve - topReserve), compact ? Math.min(ratio, .75) : ratio);
        if (sideHud) rect.left += 12;
        rect.top += topReserve;
        styleFrame(rect);
        root.style.setProperty('--game-safe-bottom', `${reserve}px`);
        root.style.setProperty('--game-art-ratio', String(ratio));
        if (prevFocus && focusKeyOf(document.activeElement) !== prevFocus) restoreFocus(prevFocus);
    };
    const styleFrame = (rect: { left: number; top: number; width: number; height: number }) => {
        frame.style.left = `${rect.left}px`;
        frame.style.top = `${rect.top}px`;
        frame.style.width = `${rect.width}px`;
        frame.style.height = `${rect.height}px`;
    };

    let artRevision = 0;
    const setArt: GameShell['setArt'] = (rel, opts) => {
        const revision = ++artRevision;
        const url = rel ? pack().baseUrl + rel : '';
        const background = url ? `url("${url}")` : 'none';
        artLayer.style.backgroundImage = background;
        backdrop.style.backgroundImage = background;
        if (opts?.fade) artLayer.dataset.fade = 'edges';
        else delete artLayer.dataset.fade;

        // 换图时同步重算 contain；旧图片的异步结果不能覆盖新图比例。
        delete root.dataset.artSettled;
        ratio = DEFAULT_ART_RATIO;
        fit();
        if (url) {
            void artRatio(url).then(value => {
                if (revision !== artRevision || !root.isConnected) return;
                ratio = value;
                fit();
                root.dataset.artSettled = 'true';
            });
        } else {
            root.dataset.artSettled = 'true';
        }
    };

    // ---- 模态抽屉 ----
    let drawerReturn: HTMLElement | null = null;
    let drawerOnClose: (() => void) | null = null;
    let lastPointerTarget: HTMLElement | null = null;
    root.addEventListener('pointerdown', (e) => {
        const t = e.target;
        if (!(t instanceof Element) || !root.contains(t)) return;
        // WebKit/Safari 点击原生 button 不聚焦（activeElement 仍是 body）：抽屉回焦的
        // 兜底必须落回控件本体，否则对图标/文字 span 调 focus() 静默无效。
        // 按 focusKeyOf 的语义用 closest() 归位到真正可聚焦的触发控件；无控件则存 null
        // （关闭时回到可见 task，缺失时回到舞台）。
        lastPointerTarget = t.closest<HTMLElement>('button, [tabindex], [data-touch], [data-id], [data-actor]');
    });
    root.addEventListener('keydown', () => { lastPointerTarget = null; });

    const setDrawerChrome = (open: boolean) => {
        const content = root.querySelector<HTMLElement>('[data-game-content]')!;
        content.inert = open;
        for (const el of [document.getElementById('reader-back'), document.querySelector<HTMLElement>('#stage > .hud')]) {
            if (el) el.inert = open;
        }
        document.body.classList.toggle('game-drawer-open', open);
        playbackHolds.set('game-drawer', open);
    };

    const closeDrawer = () => {
        if (drawer.hidden) return;
        drawer.hidden = true;
        scrim.hidden = true;
        drawer.replaceChildren();
        drawer.removeAttribute('aria-label');
        delete drawer.dataset.tone;
        setDrawerChrome(false);
        const onClose = drawerOnClose;
        drawerOnClose = null;
        const ret = drawerReturn;
        drawerReturn = null;
        onClose?.();
        if (ret && ret.isConnected && !ret.hidden) {
            ret.focus();
        } else {
            focusFallback();
        }
    };

    const openDrawer = (content: HTMLElement, options: GameDrawerOptions): (() => void) => {
        closeDrawer();
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        // Safari does not focus a clicked button. Preserve the actual pointer
        // opener even when the stage or another control still owns focus.
        drawerReturn = lastPointerTarget?.isConnected ? lastPointerTarget : active && root.contains(active) ? active : null;
        drawerOnClose = options.onClose ?? null;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'game-drawer-close';
        closeBtn.setAttribute('aria-label', lang === 'en' ? 'Close' : '关闭');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', closeDrawer);
        const header = document.createElement('header');
        header.className = 'game-drawer-header';
        const title = document.createElement('h2');
        title.className = 'game-drawer-title';
        title.textContent = options.label;
        header.append(title, closeBtn);
        const body = document.createElement('div');
        body.className = 'game-drawer-body';
        body.append(content);
        drawer.replaceChildren(header, body);
        drawer.dataset.tone = options.tone ?? 'generic';
        drawer.setAttribute('aria-label', options.label);
        drawer.hidden = false;
        scrim.hidden = false;
        setDrawerChrome(true);
        drawer.tabIndex = -1;
        const focusable = drawer.querySelector<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        queueMicrotask(() => (focusable ?? drawer).focus());
        return closeDrawer;
    };

    scrim.addEventListener('click', closeDrawer);
    // 全局焦点（如 body）下 root 监听收不到按键：window 兜底关抽屉。
    // 只响应本 shell 打开的抽屉；设置面板等 overlay 已 preventDefault 的 Escape 不再二次处理。
    const onWindowKeydown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || drawer.hidden || e.defaultPrevented) return;
        e.preventDefault();
        closeDrawer();
    };
    window.addEventListener('keydown', onWindowKeydown);
    root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !drawer.hidden) { e.preventDefault(); closeDrawer(); return; }
        if (e.key !== 'Tab' || drawer.hidden) return;
        const items = [...drawer.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])',
        )].filter(el => el.getClientRects().length);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    const slots: Record<GameSlot, HTMLElement> = {
        narrative: root.querySelector<HTMLElement>('[data-game-narrative]')!,
        task: root.querySelector<HTMLElement>('[data-game-task]')!,
        progress: root.querySelector<HTMLElement>('[data-game-progress]')!,
        status: root.querySelector<HTMLElement>('[data-game-status]')!,
        actions: root.querySelector<HTMLElement>('[data-game-actions]')!,
        overlay,
    };

    const feedback = new MutationObserver(() => { root.dataset.feedback = String(!!slots.status.textContent?.trim()); });
    feedback.observe(slots.status, {childList:true,subtree:true,characterData:true});
    root.dataset.feedback='false';
    const narration = mountNarrativeView(root);
    narration.set('');
    const shell: GameShell = {
        narration,
        setNarrative: (text, unit) => narration.set(text, unit),
        showFullText: content => openDrawer(content, { label: lang === 'en' ? 'Full story' : '查看全文', tone: 'chat' }),
        root, frame, canvas, overlay, surface: input.surface,
        layoutVersion: LAYOUT_VERSION,
        setArt,
        slot: name => slots[name],
        setTask(text) {
            slots.task.textContent = text;
            hintLabel.textContent = text;
        },
        setHint(text) { hintLabel.textContent = text; },
        setProgress(text, progressRatio) {
            slots.progress.textContent = text;
            if (typeof progressRatio === 'number') {
                slots.progress.setAttribute('aria-valuenow', String(Math.round(progressRatio)));
            } else {
                slots.progress.removeAttribute('aria-valuenow');
            }
        },
        setStatus(text) { slots.status.textContent = text; },
        openDrawer,
        closeDrawer,
        destroy() {
            if (current !== shell) return;
            closeDrawer();
            current = null;
            narration.destroy();feedback.disconnect();
            root.remove();
            document.body.classList.remove('game-active', 'game-drawer-open');
            delete document.body.dataset.gameSurface;
        },
    };
    current = shell;

    // Mechanics supply the current action; story text belongs to narration.
    shell.setTask('');
    const fullText = root.querySelector<HTMLButtonElement>('[data-full-text]')!;
    fullText.hidden = !input.scene.text?.trim() || /^【.*】$/.test(input.scene.text.trim());
    fullText.onclick = () => {
        const body = document.createElement('div'); body.className = 'game-full-text';
        body.textContent = resolveStoryText(input.scene.text); shell.showFullText(body);
    };

    const activePointers = new Set<number>();
    let pendingFit = false;
    const onPointerDown = (e: PointerEvent) => { activePointers.add(e.pointerId); };
    const onPointerRelease = (e: PointerEvent) => {
        activePointers.delete(e.pointerId);
        if (!activePointers.size && pendingFit) { pendingFit = false; fit(); }
    };
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    window.addEventListener('pointerup', onPointerRelease, { capture: true });
    window.addEventListener('pointercancel', onPointerRelease, { capture: true });
    const onResize = () => { if (activePointers.size) pendingFit = true; else fit(); };
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    root.addEventListener('game-shell:destroy', () => {
        window.removeEventListener('resize', onResize);
        window.removeEventListener('keydown', onWindowKeydown);
        window.visualViewport?.removeEventListener('resize', onResize);
        window.removeEventListener('pointerdown', onPointerDown, { capture: true });
        window.removeEventListener('pointerup', onPointerRelease, { capture: true });
        window.removeEventListener('pointercancel', onPointerRelease, { capture: true });

    }, { once: true });
    const originalDestroy = shell.destroy;
    shell.destroy = () => {
        root.dispatchEvent(new Event('game-shell:destroy'));
        originalDestroy.call(shell);
    };

    shell.setArt(input.art ?? input.scene.book?.art ?? input.scene.background, { fade: input.scene.book?.artFade });
    return shell;
}

export function destroyGameShell(): void { current?.destroy(); }
