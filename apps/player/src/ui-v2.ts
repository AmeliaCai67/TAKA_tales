// 2.0 沉浸式绘本体验总开关、2s 长按通用工具与轻量事件桥（无循环依赖叶子模块）
// 默认开启；URL 带 ?taka_ui_v2=0 可临时/持久回退 1.x 对比验收。

const DEFAULT_HOLD_MS = 2000;

let cachedUiV2: boolean | null = null;

export function uiV2Enabled(): boolean {
    if (cachedUiV2 !== null) return cachedUiV2;
    try {
        const override = new URLSearchParams(globalThis.location.search).get("taka_ui_v2");
        if (override === "1" || override === "0") localStorage.setItem("taka_ui_v2", override);
        cachedUiV2 = localStorage.getItem("taka_ui_v2") !== "0";
    } catch {
        cachedUiV2 = true;
    }
    return cachedUiV2;
}

export function initUiV2(): boolean {
    const on = uiV2Enabled();
    document.documentElement.dataset.uiV2 = on ? "1" : "0";
    document.body.classList.toggle("ui-v2", on);
    if (!on) document.body.classList.remove("ui-v2-reader");
    return on;
}

/** 严格限定 2.0 顶栏（返回钮 + 家长锁）仅在真正进入故事阅读器后显示，严禁泄露到唤醒页与书架页 */
export function setUiV2ReaderActive(active: boolean): void {
    if (typeof document === "undefined" || !document.body) return;
    document.body.classList.toggle("ui-v2-reader", uiV2Enabled() && active);
}

/* ===== 通用 2 秒长按轻门槛（与 parent-gate 共用，触屏/桌面/键盘统一判定） ===== */
export interface HoldActionOptions {
    durationMs?: number;
    onStart?: () => void;
    onProgress?: (progress: number) => void;
    onComplete: () => void;
    onCancel?: (shortTap: boolean) => void;
}

export function attachHoldAction(btn: HTMLButtonElement, opts: HoldActionOptions): () => void {
    const duration = opts.durationMs ?? DEFAULT_HOLD_MS;
    const ac = new AbortController();
    const sig = { signal: ac.signal };
    let raf = 0;
    let startedAt = 0;
    let holding = false;
    let completed = false;

    const reset = (notifyCancel: boolean) => {
        if (!holding) return;
        const elapsed = performance.now() - startedAt;
        holding = false;
        cancelAnimationFrame(raf);
        btn.classList.remove("holding", "is-holding");
        opts.onProgress?.(0);
        if (notifyCancel && !completed) opts.onCancel?.(elapsed < 450);
    };
    const tick = () => {
        if (!holding) return;
        const p = Math.min(1, (performance.now() - startedAt) / duration);
        opts.onProgress?.(p);
        if (p >= 1) {
            completed = true;
            holding = false;
            cancelAnimationFrame(raf);
            btn.classList.remove("holding", "is-holding");
            opts.onProgress?.(0);
            opts.onComplete();
            return;
        }
        raf = requestAnimationFrame(tick);
    };
    const begin = () => {
        if (holding || btn.disabled) return;
        holding = true;
        completed = false;
        startedAt = performance.now();
        btn.classList.add("holding", "is-holding");
        opts.onStart?.();
        raf = requestAnimationFrame(tick);
    };

    btn.addEventListener("pointerdown", e => {
        e.preventDefault();
        e.stopPropagation();
        try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        begin();
    }, sig);
    btn.addEventListener("pointerup", e => { e.stopPropagation(); reset(true); }, sig);
    btn.addEventListener("pointercancel", () => reset(false), sig);
    btn.addEventListener("click", e => {
        // 键盘 / 辅助技术合成 click（detail === 0）直接开关家长面板；指针仍只走 2 秒长按。
        if (e.detail === 0 && btn.id === "settings-btn") {
            e.preventDefault();
            e.stopPropagation();
            if (holding) {
                holding = false;
                cancelAnimationFrame(raf);
                btn.classList.remove("holding", "is-holding");
                opts.onProgress?.(0);
            }
            completed = true;
            opts.onComplete();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
    }, sig);
    btn.addEventListener("keydown", e => {
        if (e.repeat) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); begin(); }
    }, sig);
    btn.addEventListener("keyup", e => {
        if (e.key === "Enter" || e.key === " ") reset(true);
    }, sig);
    btn.addEventListener("blur", () => reset(false), sig);

    return () => {
        reset(false);
        ac.abort();
    };
}

/* ===== 家长帮写动作桥接（Step 1：从底部收口至家长面板） ===== */
let parentWriteAction: (() => void) | null = null;

export function registerParentWriteAction(fn: (() => void) | null): void {
    parentWriteAction = fn;
    document.dispatchEvent(new CustomEvent("taka-parent-write-change", { detail: { available: !!fn } }));
}

export function hasParentWriteAction(): boolean {
    return parentWriteAction !== null;
}

export function triggerParentWriteAction(): boolean {
    if (!parentWriteAction) return false;
    parentWriteAction();
    return true;
}

/* ===== 涂色工作台等浮层语音引导桥接（保持无循环依赖叶子结构） ===== */
let uiSpeechActions: { speak: (text: string) => boolean; stop: () => void } | null = null;
/** 非 0 表示当前播放链是 UI 引导语音；故事旁白不占这个 token，停止时不能误掐。 */
let uiSpeechToken = 0;

export function registerUiSpeechActions(actions: { speak: (text: string) => boolean; stop: () => void } | null): void {
    uiSpeechActions = actions;
    uiSpeechToken = 0;
}

export function speakUiText(text: string): boolean {
    if (!uiSpeechActions || !text.trim()) return false;
    const token = ++uiSpeechToken;
    try {
        const started = uiSpeechActions.speak(text);
        if (uiSpeechToken === token && !started) uiSpeechToken = 0;
        return started;
    } catch {
        if (uiSpeechToken === token) uiSpeechToken = 0;
        return false;
    }
}

export function stopUiSpeech(): void {
    const token = uiSpeechToken;
    if (!token) return;
    uiSpeechToken = 0;
    try { uiSpeechActions?.stop(); } catch { /* ignore */ }
}

/* ===== Step 2：点击重听声波反馈 & 单选项「继续」降维到字卡推进 ===== */
const REPLAY_ARROW_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13"/><path d="m13 6 6 6-6 6"/></svg>`;

const replayTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function pulseReplayFeedback(el: HTMLElement | null | undefined): void {
    if (!el || !uiV2Enabled()) return;
    el.classList.remove("ui-v2-replaying");
    void el.offsetWidth;
    el.classList.add("ui-v2-replaying");
    const prev = replayTimers.get(el);
    if (prev) clearTimeout(prev);
    replayTimers.set(el, setTimeout(() => {
        el.classList.remove("ui-v2-replaying");
        replayTimers.delete(el);
    }, 520));
}

let activeCardAdvance: (() => void) | null = null;
let activeAdvanceCard: HTMLElement | null = null;
let prevCardRole: string | null = null;
let prevCardTabIndex: string | null = null;
let prevCardLabel: string | null = null;

export function clearCardAdvance(): void {
    activeCardAdvance = null;
    if (activeAdvanceCard) {
        delete activeAdvanceCard.dataset.advanceReady;
        if (prevCardRole === null) activeAdvanceCard.removeAttribute("role");
        else activeAdvanceCard.setAttribute("role", prevCardRole);
        if (prevCardTabIndex === null) activeAdvanceCard.removeAttribute("tabindex");
        else activeAdvanceCard.setAttribute("tabindex", prevCardTabIndex);
        if (prevCardLabel === null) activeAdvanceCard.removeAttribute("aria-label");
        else activeAdvanceCard.setAttribute("aria-label", prevCardLabel);
        activeAdvanceCard = null;
    }
    document.querySelectorAll<HTMLElement>("[data-advance-ready]").forEach(el => {
        delete el.dataset.advanceReady;
    });
    document.querySelectorAll<HTMLElement>("[data-advance-host]").forEach(el => {
        delete el.dataset.advanceHost;
    });
    document.querySelectorAll<HTMLElement>(".ui-v2-advance-arrow").forEach(el => el.remove());
}

export function setCardAdvance(card: HTMLElement | null, label: string, onAdvance: () => void): void {
    clearCardAdvance();
    if (!card || !uiV2Enabled()) return;
    activeCardAdvance = onAdvance;
    activeAdvanceCard = card;
    prevCardRole = card.getAttribute("role");
    prevCardTabIndex = card.getAttribute("tabindex");
    prevCardLabel = card.getAttribute("aria-label");
    card.dataset.advanceReady = "1";
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.setAttribute("aria-label", label);

    card.dataset.advanceHost = "1";
    const arrow = document.createElement("span");
    arrow.className = "ui-v2-advance-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = REPLAY_ARROW_SVG;
    card.appendChild(arrow);
}

export function triggerCardAdvance(): boolean {
    const fn = activeCardAdvance;
    if (!fn) return false;
    clearCardAdvance();
    fn();
    return true;
}

export function hasCardAdvance(): boolean {
    return activeCardAdvance !== null;
}

/* ===== Step 4：旁白引号规范化、「角色动作：“台词”」分行排版、避头点与跨句引号视觉补齐 ===== */
const CJK_RE = /[\u4e00-\u9fff]/;
const ACTION_DIALOGUE_RE = /^([ \t]*)([^：“”\n]{1,20}：)([ \t]*)(“[\s\S]*)$/u;
const NO_START_PUNCT_RE = /^[，。！？、；：…”’」』）】》〉·~～,.!?;:\])}]$/u;
const NO_END_PUNCT_RE = /^[“‘「『（【《〈(\[{]$/u;

function isNoStartPunctNode(el: HTMLElement): boolean {
    const txt = el.textContent ?? "";
    if (!txt) return false;
    if (el.classList.contains("subtitle-hang")) {
        return Array.from(txt.trim()).every(ch => NO_START_PUNCT_RE.test(ch));
    }
    if (el.classList.contains("stream-char") || el.classList.contains("ui-v2-auto-quote")) {
        return NO_START_PUNCT_RE.test(txt);
    }
    return false;
}

function isNoEndPunctNode(el: HTMLElement): boolean {
    return (el.classList.contains("stream-char") || el.classList.contains("ui-v2-auto-quote"))
        && NO_END_PUNCT_RE.test(el.textContent ?? "");
}

function isInlineKinsokuAtom(el: HTMLElement): boolean {
    return (el.classList.contains("stream-char") && !el.classList.contains("stream-space"))
        || el.classList.contains("codex-link")
        || el.classList.contains("subtitle-hang");
}

function bindUiV2Kinsoku(track: HTMLElement): void {
    const nodes = Array.from(track.children).filter((n): n is HTMLElement => n instanceof HTMLElement);
    let i = 0;
    while (i < nodes.length) {
        const cur = nodes[i];
        if (cur.tagName === "BR" || cur.classList.contains("ui-v2-kinsoku") || cur.classList.contains("stream-space")) {
            i++;
            continue;
        }
        // 开引号等避尾标点：与紧随其后的首个非空白字符（及其尾部避头标点）绑成一组
        if (isNoEndPunctNode(cur)) {
            const group: HTMLElement[] = [cur];
            let j = i + 1;
            while (j < nodes.length && isNoEndPunctNode(nodes[j])) { group.push(nodes[j]); j++; }
            if (j < nodes.length && isInlineKinsokuAtom(nodes[j])) {
                group.push(nodes[j]);
                j++;
                while (j < nodes.length && isNoStartPunctNode(nodes[j])) { group.push(nodes[j]); j++; }
            }
            if (group.length > 1) {
                const wrap = document.createElement("span");
                wrap.className = "ui-v2-kinsoku";
                cur.before(wrap);
                for (const item of group) wrap.append(item);
            }
            i = j;
            continue;
        }
        // 普通字符/词条/注音字符 + 紧随其后的避头标点（如 ，。！？”）
        if (isInlineKinsokuAtom(cur) && i + 1 < nodes.length && isNoStartPunctNode(nodes[i + 1])) {
            const group: HTMLElement[] = [cur];
            let j = i + 1;
            while (j < nodes.length && isNoStartPunctNode(nodes[j])) { group.push(nodes[j]); j++; }
            const wrap = document.createElement("span");
            wrap.className = "ui-v2-kinsoku";
            cur.before(wrap);
            for (const item of group) wrap.append(item);
            i = j;
            continue;
        }
        i++;
    }
}

/** 若流式切句把一对中文双引号拆成两屏（前一屏缺”，后一屏缺“），在渲染层视觉补齐而不破坏拼音/高亮偏移 */
export function balanceUiV2Quotes(line: HTMLElement): void {
    if (!uiV2Enabled() || line.querySelector(".ui-v2-auto-quote")) return;
    const raw = line.textContent ?? "";
    let depth = 0;
    let unmatchedClose = 0;
    for (const ch of raw) {
        if (ch === "“") depth++;
        else if (ch === "”") {
            if (depth > 0) depth--;
            else unmatchedClose++;
        }
    }
    if (unmatchedClose > 0) {
        const open = document.createElement("span");
        open.className = "ui-v2-auto-quote";
        open.setAttribute("aria-hidden", "true");
        open.textContent = "“";
        line.prepend(open);
    }
    if (depth > 0) {
        const close = document.createElement("span");
        close.className = "ui-v2-auto-quote";
        close.setAttribute("aria-hidden", "true");
        close.textContent = "”";
        // 插在尾部纯空白节点之前，避免引号掉到空行之后
        let tail: ChildNode | null = line.lastChild;
        while (tail && tail.nodeType === Node.TEXT_NODE && !(tail.textContent ?? "").trim()) {
            tail = tail.previousSibling;
        }
        if (tail instanceof HTMLElement && tail.classList.contains("ui-v2-kinsoku")) {
            tail.append(close);
        } else if (tail) {
            tail.after(close);
        } else {
            line.append(close);
        }
    }
}

/** 仅对含中文的文本将英文直引号成对转为全角中文引号“”，保持 Unicode 码点数 1:1 不变（不破坏拼音与高亮偏移） */
export function formatUiV2DialogueText(text: string): string {
    if (!text || !text.includes('"') || !CJK_RE.test(text)) return text;
    let open = false;
    let out = "";
    for (const ch of text) {
        if (ch === '"') {
            open = !open;
            out += open ? "“" : "”";
        } else {
            out += ch;
        }
    }
    return out;
}

/** 在逐字拆 span 完成后，对「角色动作：“台词”」插入折行点、绑定避头点与视觉引号闭环 */
export function applyUiV2DialogueLayout(track: HTMLElement, rawText: string): void {
    if (!uiV2Enabled()) return;
    const text = formatUiV2DialogueText(rawText);
    const match = text.match(ACTION_DIALOGUE_RE);
    if (match) {
        const leadChars = Array.from(match[1]).length;
        const prefixChars = Array.from(match[2]).length;
        const gapChars = Array.from(match[3]).length;
        const colonOffset = leadChars + prefixChars - 1;
        const openQuoteOffset = colonOffset + gapChars + 1;

        for (let i = leadChars; i <= colonOffset; i++) {
            track.querySelector<HTMLElement>(`.stream-char[data-offset="${i}"]`)?.classList.add("ui-v2-speaker-cue");
        }
        for (let i = colonOffset + 1; i < openQuoteOffset; i++) {
            track.querySelector<HTMLElement>(`.stream-char[data-offset="${i}"]`)?.classList.add("ui-v2-cue-space");
        }
        const anchor = track.querySelector<HTMLElement>(`.stream-char[data-offset="${openQuoteOffset - 1}"]`)
            ?? track.querySelector<HTMLElement>(`.stream-char[data-offset="${colonOffset}"]`);
        if (anchor) {
            const br = document.createElement("br");
            br.className = "ui-v2-dialogue-break";
            anchor.after(br);
        }
    }
    bindUiV2Kinsoku(track);
    balanceUiV2Quotes(track);
}
