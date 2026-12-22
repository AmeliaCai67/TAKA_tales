import "./achievement-card.css";
import {
    resolveAchievementMeta,
    type AchievementAnchorLike,
    type AchievementLike,
    type ResolvedAchievementMeta,
} from "./achievement-anchors";
import { t } from "./i18n";
import { ACHIEVEMENT_ANCHORS_WITH_STICKERS } from "./achievement-stickers";

export interface AchievementCardOptions {
    unlocked: boolean;
    achievement: AchievementLike;
    /** 未解锁时覆盖获取线索 */
    hint?: string;
    anchors?: Readonly<Record<string, AchievementAnchorLike>>;
    /** 家长细节区默认展开；默认 true，便于章后结算直接展示 */
    parentOpen?: boolean;
    onParentToggle?: (open: boolean) => void;
    /** 只渲染给孩子看的正面（徽章画框 + 标题 + childLine），不渲染家长区与标签 */
    frontOnly?: boolean;
    /** 是否绑定自带的指针微倾角/按压回弹；弹出层自管 3D 时可关闭，默认 true */
    interactive?: boolean;
}

export interface AchievementCardHandle {
    element: HTMLElement;
    setParentOpen: (open: boolean) => void;
    isParentOpen: () => boolean;
    destroy: () => void;
    meta: ResolvedAchievementMeta;
}

const MAX_TILT_DEG = 6;

let cardSeq = 0;

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === "string") node.textContent = text;
    return node;
}

function createTags(meta: ResolvedAchievementMeta): HTMLElement | null {
    if (!meta.keywords.length && !meta.codexIds.length) return null;
    const tags = el("div", "ach-card__tags");
    for (const keyword of meta.keywords) {
        tags.append(el("span", "ach-card__tag ach-card__tag--keyword", `#${keyword}`));
    }
    for (const codexId of meta.codexIds) {
        const pill = el("span", "ach-card__tag ach-card__tag--codex", t("ach.card_codex_tag", { id: codexId }));
        pill.dataset.codexId = codexId;
        tags.append(pill);
    }
    return tags;
}

function prefersReducedMotion(): MediaQueryList | null {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
    return window.matchMedia("(prefers-reduced-motion: reduce)");
}

/** 已解锁态：指针 3D 微倾角 + 流光跟随 + 触屏按压回弹；reduced-motion 时全部关闭。 */
function bindCollectibleMotion(card: HTMLElement): () => void {
    const mq = prefersReducedMotion();
    let reduced = !!mq?.matches;
    let raf: number | null = null;

    const resetTilt = () => {
        if (raf !== null) {
            cancelAnimationFrame(raf);
            raf = null;
        }
        card.classList.remove("is-tilting", "is-pressing");
        card.style.setProperty("--tilt-x", "0deg");
        card.style.setProperty("--tilt-y", "0deg");
        card.style.setProperty("--sheen-x", "-55%");
    };

    const onPointerMove = (event: PointerEvent) => {
        if (reduced || event.pointerType === "touch") return;
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
        if (raf !== null) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
            raf = null;
            const rotateY = (x - 0.5) * 2 * MAX_TILT_DEG;
            const rotateX = (0.5 - y) * 2 * MAX_TILT_DEG;
            card.style.setProperty("--tilt-x", `${rotateX.toFixed(2)}deg`);
            card.style.setProperty("--tilt-y", `${rotateY.toFixed(2)}deg`);
            card.style.setProperty("--sheen-x", `${(-55 + x * 75).toFixed(1)}%`);
            card.classList.add("is-tilting");
        });
    };

    const onPointerDown = (event: PointerEvent) => {
        if (reduced) return;
        if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
        if ((event.target as Element | null)?.closest("button")) return;
        card.classList.add("is-pressing");
    };

    const releasePress = () => {
        card.classList.remove("is-pressing");
    };

    const onPointerLeave = () => {
        releasePress();
        resetTilt();
    };

    const onMotionChange = () => {
        reduced = !!mq?.matches;
        if (reduced) resetTilt();
    };

    card.addEventListener("pointermove", onPointerMove);
    card.addEventListener("pointerdown", onPointerDown);
    card.addEventListener("pointerup", releasePress);
    card.addEventListener("pointercancel", releasePress);
    card.addEventListener("pointerleave", onPointerLeave);
    mq?.addEventListener?.("change", onMotionChange);

    return () => {
        resetTilt();
        card.removeEventListener("pointermove", onPointerMove);
        card.removeEventListener("pointerdown", onPointerDown);
        card.removeEventListener("pointerup", releasePress);
        card.removeEventListener("pointercancel", releasePress);
        card.removeEventListener("pointerleave", onPointerLeave);
        mq?.removeEventListener?.("change", onMotionChange);
    };
}

function buildVisualFrame(meta: ResolvedAchievementMeta, unlocked: boolean): HTMLElement {
    const visual = el("div", "ach-card__visual");
    const stage = el("div", "ach-card__stage");

    if (meta.iconUrl) {
        stage.classList.add("ach-card__stage--image");
        const img = el("img", "ach-card__sticker");
        img.src = meta.iconUrl;
        img.alt = meta.name;
        img.loading = "lazy";
        img.decoding = "async";
        img.draggable = false;
        stage.append(img);
    } else if (meta.icon) {
        // 故事包成就自带内联 <svg>（28/28 都有，且多数无 iconUrl）：没有贴纸图时用它，别落到 ✦ 占位符。
        // 图标是纯装饰，名称已由标题承担，故 aria-hidden；尺寸约束见 achievement-card.css 的 .ach-card__icon。
        const icon = el("span", "ach-card__icon");
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = meta.icon;
        stage.append(icon);
    } else {
        const placeholder = el("div", "ach-card__placeholder");
        placeholder.setAttribute("aria-hidden", "true");
        const symbol = el("span", "ach-card__placeholder-symbol", "✦");
        placeholder.append(symbol);
        stage.append(placeholder);
    }

    if (unlocked) {
        const sheen = el("div", "ach-card__sheen");
        sheen.setAttribute("aria-hidden", "true");
        stage.append(sheen);
    }

    visual.append(stage);
    return visual;
}

export function createAchievementCard(options: AchievementCardOptions): AchievementCardHandle {
    // 默认锚点表带 3 张真实徽章贴纸；调用方显式传 anchors 时以调用方为准
    const meta = resolveAchievementMeta(
        options.achievement,
        options.anchors ?? ACHIEVEMENT_ANCHORS_WITH_STICKERS,
        t("ach.card_child_line_fallback"),
    );
    const card = el("article", `ach-card ${options.unlocked ? "ach-card--unlocked" : "ach-card--locked"}`);
    card.dataset.achievementId = meta.id;
    card.dataset.state = options.unlocked ? "unlocked" : "locked";
    card.dataset.rarity = meta.rarity;

    const id = `ach-card-${++cardSeq}`;
    card.setAttribute("aria-labelledby", `${id}-title`);

    const main = el("div", "ach-card__main");
    main.append(buildVisualFrame(meta, options.unlocked));

    const hero = el("div", "ach-card__hero");
    const title = el("h3", "ach-card__title", meta.name);
    title.id = `${id}-title`;

    if (!options.unlocked) {
        hero.classList.add("ach-card__hero--locked");
        const lockLabel = el("span", "ach-card__lock-label", t("ach.card_locked"));
        const hint = el("p", "ach-card__hint", options.hint || meta.unlockHint);
        hero.append(lockLabel, title, hint);
        main.append(hero);
        card.append(main);
        return {
            element: card,
            setParentOpen: () => {},
            isParentOpen: () => false,
            destroy: () => {},
            meta,
        };
    }

    const childLine = el("p", "ach-card__child-line", meta.childLine);
    hero.append(title, childLine);
    main.append(hero);
    card.append(main);

    if (options.frontOnly) {
        card.classList.add("ach-card--front-only");
        const unbindFront = options.interactive === false ? () => {} : bindCollectibleMotion(card);
        return {
            element: card,
            setParentOpen: () => {},
            isParentOpen: () => false,
            destroy: unbindFront,
            meta,
        };
    }

    const tags = createTags(meta);
    let open = options.parentOpen !== false;
    let toggle: HTMLButtonElement | null = null;
    let body: HTMLElement | null = null;

    if (meta.parentAnchor) {
        const parent = el("div", "ach-card__parent");
        const head = el("button", "ach-card__parent-toggle");
        head.type = "button";
        head.setAttribute("aria-expanded", String(open));
        head.setAttribute("aria-controls", `${id}-parent`);
        const label = el("span", "ach-card__parent-label", t("ach.card_parent_toggle"));
        const chevron = el("span", "ach-card__chevron");
        chevron.setAttribute("aria-hidden", "true");
        head.append(label, chevron);

        body = el("div", "ach-card__parent-body");
        body.id = `${id}-parent`;
        const anchorText = el("p", "ach-card__parent-text", meta.parentAnchor);
        body.append(anchorText);
        if (tags) body.append(tags);
        body.hidden = !open;

        toggle = head;
        head.addEventListener("click", (e) => {
            // 卡片被放进「点任意处即收起/收走」的弹出层时，展开家长区不能冒泡触发外层的收集动作
            e.stopPropagation();
            open = !open;
            body!.hidden = !open;
            toggle!.setAttribute("aria-expanded", String(open));
            options.onParentToggle?.(open);
        });
        parent.append(head, body);
        card.append(parent);
    } else {
        const parent = el("div", "ach-card__parent ach-card__parent--warm");
        parent.append(el("p", "ach-card__footprint", t("ach.card_footprint")));
        if (tags) parent.append(tags);
        card.append(parent);
    }

    const unbindMotion = options.interactive === false ? () => {} : bindCollectibleMotion(card);

    const setParentOpen = (next: boolean) => {
        if (!toggle || !body) return;
        open = next;
        body.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
        options.onParentToggle?.(open);
    };

    return {
        element: card,
        setParentOpen,
        isParentOpen: () => open,
        destroy: unbindMotion,
        meta,
    };
}

export function mountAchievementCard(container: HTMLElement, options: AchievementCardOptions): AchievementCardHandle {
    const handle = createAchievementCard(options);
    container.replaceChildren(handle.element);
    return handle;
}
