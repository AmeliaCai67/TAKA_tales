// 第四章收集同画面非模态流程：贴标签 → 记下了，观察与补充材料按需查看。
// 与故事画面共存，不打开抽屉/overlay，不创建聊天卡/控制台页签/AI 问答。
import { audioBase, playSrc, stopCollectAudio } from "./collect-audio";
import { uiIcon } from "../ui-icons";
import { pack } from "../pack";
import { t } from "../i18n";
import { recordCollectEntry } from "../codex";
import { createTagSelection, createFlowGuard } from "./collect-flow-state";
import type { CollectItem } from "./types";

export interface FlowCallbacks {
    summary?: () => string;
    onRecorded: (item: CollectItem, tags: string[]) => void;
}

export interface CollectFlowController {
    open(item: CollectItem, options?: { recorded?: boolean; phase?: "observe" | "tags" }): void;
    close(options?: { restoreFocus?: boolean }): void;
    dispose(): void;
}

export interface CreateCollectFlowInput {
    host: HTMLElement;
    signal: AbortSignal;
    returnFocus: (itemId: string) => void;
    onRecorded: (item: CollectItem, tags: string[]) => void;
}

const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function createCollectFlow(input: CreateCollectFlowInput): CollectFlowController {
    const { host, signal, returnFocus, onRecorded } = input;
    const guard = createFlowGuard();
    const ac = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
        const id = setTimeout(() => { timers.delete(id); if (!ac.signal.aborted) fn(); }, ms);
        timers.add(id);
        return id;
    };
    const current = (g: number) => guard.current(g);

    if (!signal.aborted) signal.addEventListener("abort", () => dispose(), { once: true });

    let root: HTMLElement | null = null;
    let currentItem: CollectItem | null = null;
    let recorded = false;
    let phase: "observe" | "tags" | "recorded" = "observe";
    let lineIndex = 0;
    let commitLocked = false;
    let factsLayer: HTMLElement | null = null;
    let factsReturnFocus: HTMLElement | null = null;
    function stopAudio(): void {
        stopCollectAudio();
    }

    function clearTimers(): void {
        for (const id of timers) clearTimeout(id);
        timers.clear();
    }

    /** 6 秒仅限制启动/卡顿等待；正常旁白（包括慢速）自然结束，切换仍立即取消。 */
    async function playCollectAudio(src: string, narration: boolean, g: number): Promise<void> {
        if (!current(g)) return;
        stopAudio();
        await playSrc(src, narration, { waitBudgetMs: 6000 });
    }

    function dispose(): void {
        if (ac.signal.aborted) return;
        closeFacts(false);
        ac.abort();
        guard.invalidate();
        clearTimers();
        stopAudio();
        root?.remove();
        root = null;
        currentItem = null;
    }

    function close(options: { restoreFocus?: boolean } = {}): void {
        const item = currentItem;
        closeFacts(false);
        stopAudio();
        guard.next();
        clearTimers();
        root?.remove();
        root = null;
        currentItem = null;
        if (options.restoreFocus !== false && item) returnFocus(item.id);
    }

    function setPhase(p: "observe" | "tags" | "recorded"): void {
        phase = p;
        if (root) root.dataset.phase = p;
    }

    function closeFacts(restoreFocus = true): void {
        factsLayer?.remove();
        factsLayer = null;
        document.getElementById("stage")?.removeAttribute("inert");
        if (restoreFocus && factsReturnFocus?.isConnected) factsReturnFocus.focus();
        factsReturnFocus = null;
    }

    function openFacts(): void {
        if (!currentItem) return;
        closeFacts(false);
        stopAudio();
        factsReturnFocus = document.activeElement as HTMLElement | null;
        factsLayer = buildSupplement(currentItem);
        document.body.appendChild(factsLayer);
        factsLayer.querySelector<HTMLElement>(".cf-facts-close")?.focus();
        document.getElementById("stage")?.setAttribute("inert", "");
    }

    function buildFacts(item: CollectItem): HTMLElement {
        const section = document.createElement("section");
        section.className = "cf-facts";
        const head = document.createElement("header");
        head.className = "cf-facts-head";
        const title = document.createElement("h2");
        title.textContent = t("collect.facts_title");
        const close = document.createElement("button");
        close.className = "cf-facts-close";
        close.setAttribute("aria-label", t("codex.close"));
        close.textContent = "✕";
        close.addEventListener("click", () => closeFacts(), { signal: ac.signal });
        head.append(title, close);
        section.appendChild(head);
        const list = document.createElement("div");
        list.className = "cf-fact-list";
        (item.facts || []).forEach((f, i) => {
            const row = document.createElement("div");
            row.className = "cf-fact";
            row.innerHTML = `<button class="cf-fact-play" data-i="${i}" aria-label="${t("codex.listen")}">${uiIcon("play")}</button><span class="cf-fact-text">${esc(f)}</span>`;
            row.querySelector(".cf-fact-play")!.addEventListener("click", () => {
                if (current(guard.generation)) void playCollectAudio(`${audioBase()}collect/${item.id}.fact_${String(i + 1).padStart(2, "0")}.mp3`, true, guard.generation);
            }, { signal: ac.signal });
            list.appendChild(row);
        });
        section.appendChild(list);
        return section;
    }

    function appendLine(body: HTMLElement, line: { who: string; line: string }, autoScroll = true): HTMLElement {
        const row = document.createElement("div");
        row.className = "cf-line cf-who-" + line.who;
        row.innerHTML = `<span class="cf-line-who">${esc(t("collect.who." + line.who))}</span><span class="cf-line-text">${esc(line.line)}</span>`;
        body.appendChild(row);
        if (autoScroll) body.scrollTop = body.scrollHeight;
        return row;
    }

    async function playObserveLine(item: CollectItem, idx: number, g: number): Promise<void> {
        const src = `${audioBase()}collect/${item.id}.observe_${String(idx + 1).padStart(2, "0")}.mp3`;
        await playCollectAudio(src, true, g);
    }

    function renderObserve(item: CollectItem, phase: HTMLElement, options: { readonly?: boolean } = {}): void {
        const { readonly = false } = options;
        const lines = item.observe || [];
        const linesEl = document.createElement("div");
        linesEl.className = "cf-lines";
        linesEl.setAttribute("aria-live", "polite");
        phase.appendChild(linesEl);

        lineIndex = 0;
        if (lines.length) appendLine(linesEl, lines[0], !readonly);
        if (lines.length) {
            const actions = document.createElement("div");
            actions.className = "cf-observe-actions";
            const nextBtn = document.createElement("button");
            nextBtn.className = "cf-next";
            nextBtn.textContent = t("collect.next_line");
            const listenAgain = document.createElement("button");
            listenAgain.className = "cf-listen-again";
            listenAgain.textContent = t("collect.listen_again");
            actions.append(nextBtn, listenAgain);
            if (!readonly) {
                const toTags = document.createElement("button");
                toTags.className = "cf-to-tags";
                toTags.textContent = t("collect.to_tags");
                actions.appendChild(toTags);
                toTags.addEventListener("click", () => {
                    stopAudio();
                    openTags(item);
                }, { signal: ac.signal });
            }
            phase.appendChild(actions);

            const g = guard.generation;
            const advance = () => {
                if (!current(g) || lineIndex + 1 >= lines.length) return;
                lineIndex++;
                appendLine(linesEl, lines[lineIndex]);
                if (lineIndex + 1 >= lines.length) nextBtn.disabled = true;
                void playObserveLine(item, lineIndex, g);
            };
            nextBtn.addEventListener("click", advance, { signal: ac.signal });
            listenAgain.addEventListener("click", () => {
                if (current(g)) void playObserveLine(item, lineIndex, g);
            }, { signal: ac.signal });
            if (lines.length <= 1) nextBtn.disabled = true;
            if (!readonly) void playObserveLine(item, 0, g);
        } else if (!readonly) {
            openTags(item);
        }
    }

    function renderRecorded(body: HTMLElement): void {
        const wrap = document.createElement("div");
        wrap.className = "cf-recorded";
        wrap.innerHTML = `<div class="cf-recorded-mark">✓</div><div class="cf-recorded-text">${t("collect.tags_recorded")}</div>`;
        body.appendChild(wrap);
    }

    function buildSupplement(item: CollectItem): HTMLElement {
        const layer = document.createElement("div");
        layer.className = "cf-facts-layer";
        const aside = document.createElement("aside");
        aside.className = "cf-supplement";
        aside.setAttribute("role", "dialog");
        aside.setAttribute("aria-modal", "true");
        aside.setAttribute("aria-label", t("collect.facts_title"));
        aside.appendChild(buildFacts(item));
        if (item.meowSfx) aside.appendChild(buildMeow(item));
        layer.appendChild(aside);
        layer.addEventListener("click", event => { if (event.target === layer) closeFacts(); }, { signal: ac.signal });
        return layer;
    }

    function openObserve(item: CollectItem): void {
        if (!root) return;
        if (!item.observe?.length) { openTags(item); return; }
        stopAudio();
        clearTimers();
        const body = root.querySelector<HTMLElement>(".cf-phase")!;
        const moveFocus = body.contains(document.activeElement);
        body.replaceChildren();
        setPhase("observe");
        renderObserve(item, body);
        if (moveFocus) body.querySelector<HTMLElement>(".cf-next:not(:disabled), .cf-listen-again")?.focus();
    }

    function openTags(item: CollectItem): void {
        setPhase("tags");
        if (!root) return;
        stopAudio();
        clearTimers();
        const phase = root.querySelector(".cf-phase") as HTMLElement;
        const moveFocus = phase.contains(document.activeElement);
        phase.innerHTML = "";
        const tagsDecl = item.tags;
        const recordable = !!item.codexId && !!tagsDecl && tagsDecl.pick > 0 && (tagsDecl.pool?.length || 0) >= tagsDecl.pick;
        if (!recordable) {
            const err = document.createElement("p");
            err.className = "cf-tags-tip";
            err.textContent = t("collect.look_elsewhere");
            const back = document.createElement("button");
            back.className = "cf-look-elsewhere";
            back.textContent = t("collect.look_elsewhere");
            back.addEventListener("click", () => close({ restoreFocus: true }), { signal: ac.signal });
            phase.append(err, back);
            if (moveFocus) back.focus();
            return;
        }
        const selection = createTagSelection(tagsDecl.pool, tagsDecl.correct || [], tagsDecl.pick);
        const tip = document.createElement("p");
        tip.className = "cf-tags-tip";
        const feedback = document.createElement("div");
        feedback.className = "cf-tags-feedback";
        feedback.hidden = true;
        const chipsWrap = document.createElement("div");
        chipsWrap.className = "cf-chips";
        const chipEls: HTMLElement[] = [];
        for (const tag of tagsDecl.pool) {
            const chip = document.createElement("button");
            chip.className = "cf-chip";
            chip.dataset.tag = tag;
            chip.textContent = tag;
            chip.setAttribute("aria-pressed", "false");
            chip.addEventListener("click", () => {
                selection.toggle(tag);
                updateChips();
            }, { signal: ac.signal });
            chipsWrap.appendChild(chip);
            chipEls.push(chip);
        }
        const submit = document.createElement("button");
        submit.className = "cf-tags-submit";
        submit.textContent = t("collect.tags_submit");
        submit.disabled = true;
        const elsewhere = document.createElement("button");
        elsewhere.className = "cf-look-elsewhere";
        elsewhere.textContent = t("collect.look_elsewhere");
        elsewhere.addEventListener("click", () => close({ restoreFocus: true }), { signal: ac.signal });

        const g = guard.generation;
        const updateChips = () => {
            if (!current(g)) return;
            const vals = selection.values;
            for (const chip of chipEls) {
                const on = vals.includes(chip.dataset.tag!);
                chip.classList.toggle("on", on);
                chip.setAttribute("aria-pressed", String(on));
            }
            submit.disabled = !selection.complete;
            const remaining = Math.max(0, tagsDecl.pick - vals.length);
            tip.textContent = remaining > 0 ? t("collect.tags_need_more", { n: remaining }) : t("collect.tags_tip", { n: tagsDecl.pick });
            feedback.hidden = true;
        };
        submit.addEventListener("click", () => {
            if (!current(g) || commitLocked || recorded) return;
            const selected = selection.values;
            const allRight = selected.length === tagsDecl.pick && selected.every(x => (tagsDecl.correct || []).includes(x));
            feedback.hidden = false;
            if (allRight) {
                const moveFocus = phase.contains(document.activeElement);
                commitLocked = true;
                feedback.className = "cf-tags-feedback ok";
                feedback.textContent = t("collect.tags_right");
                submit.disabled = true;
                for (const chip of chipEls) (chip as HTMLButtonElement).disabled = true;
                if (item.codexId) recordCollectEntry(pack().id, item.codexId, selected);
                onRecorded(item, selected);
                recorded = true;
                openRecorded(item);
                if (moveFocus) returnFocus(item.id);
            } else {
                feedback.className = "cf-tags-feedback no";
                const pool = t("collect.tags_wrong_pool").split("|");
                feedback.textContent = pool[Math.floor(Math.random() * pool.length)];
                const wrong = selection.removeWrong();
                for (const chip of chipEls) {
                    if (wrong.includes(chip.dataset.tag!)) {
                        chip.classList.add("shake");
                        later(() => {
                            if (!current(g)) return;
                            // The latest selection alone owns on/aria-pressed; a child may have reselected it.
                            chip.classList.remove("shake");
                        }, 650);
                    }
                }
                // 错误反馈必须保持可见，不再调用会隐藏 feedback 的 updateChips()
                const vals = selection.values;
                for (const chip of chipEls) {
                    const on = vals.includes(chip.dataset.tag!);
                    chip.classList.toggle("on", on);
                    chip.setAttribute("aria-pressed", String(on));
                }
                submit.disabled = !selection.complete;
                const remaining = Math.max(0, tagsDecl.pick - vals.length);
                tip.textContent = remaining > 0 ? t("collect.tags_need_more", { n: remaining }) : t("collect.tags_tip", { n: tagsDecl.pick });
            }
        }, { signal: ac.signal });

        const actions = document.createElement("div");
        actions.className = "cf-tags-actions";
        actions.append(submit, elsewhere);
        if (item.observe?.length) {
            const review = document.createElement("button");
            review.className = "cf-look-again";
            review.textContent = t("collect.look_again");
            review.addEventListener("click", () => openObserve(item), { signal: ac.signal });
            actions.appendChild(review);
        }
        phase.append(tip, chipsWrap, feedback, actions);
        updateChips();
        if (moveFocus) chipEls[0]?.focus();
    }

    /** 录入后/重开时不重复标签或展开观察；补充材料与回放都按需打开。 */
    function renderRecordedBody(item: CollectItem, phaseEl: HTMLElement, showObserve = false): void {
        phaseEl.innerHTML = "";
        phaseEl.scrollTop = 0;
        renderRecorded(phaseEl);
        if (showObserve) {
            renderObserve(item, phaseEl, { readonly: true });
            return;
        }
        const actions = document.createElement("div");
        actions.className = "cf-observe-actions";
        const listenAgain = document.createElement("button");
        listenAgain.className = "cf-listen-again";
        listenAgain.textContent = t("collect.look_again");
        listenAgain.addEventListener("click", () => renderRecordedBody(item, phaseEl, true), { signal: ac.signal });
        actions.appendChild(listenAgain);
        phaseEl.appendChild(actions);
    }

    function openRecorded(item: CollectItem): void {
        setPhase("recorded");
        if (!root) return;
        const phase = root.querySelector(".cf-phase") as HTMLElement;
        renderRecordedBody(item, phase);
    }

    function buildMeow(item: CollectItem): HTMLElement {
        const wrap = document.createElement("div");
        wrap.className = "cf-meow-wrap";
        const btn = document.createElement("button");
        btn.className = "cf-meow";
        btn.innerHTML = `${uiIcon("sound")}${t("collect.meow")}`;
        btn.addEventListener("click", () => {
            if (current(guard.generation)) void playCollectAudio(pack().baseUrl + "audio/" + item.meowSfx!, false, guard.generation);
        }, { signal: ac.signal });
        wrap.appendChild(btn);
        if (item.meowLicense) {
            const attr = document.createElement("div");
            attr.className = "cf-attr";
            attr.textContent = `${t("collect.meow_attr")}: ${item.meowLicense.title} · ${item.meowLicense.author} · ${item.meowLicense.license}`;
            wrap.appendChild(attr);
        }
        return wrap;
    }

    function open(item: CollectItem, options: { recorded?: boolean; phase?: "observe" | "tags" } = {}): void {
        // 切换物品时先停掉旧实例
        closeFacts(false);
        stopAudio();
        guard.next();
        clearTimers();
        root?.remove();

        recorded = !!options.recorded;
        commitLocked = false;
        currentItem = item;
        phase = options.phase || (recorded ? "recorded" : "tags");

        root = document.createElement("section");
        root.className = "collect-flow";
        root.dataset.phase = phase;
        root.dataset.item = item.id;
        root.setAttribute("aria-label", item.label || t("collect.who.taka"));

        const head = document.createElement("header");
        head.className = "cf-head";
        const title = document.createElement("h3");
        title.className = "cf-title";
        title.textContent = item.label || "";
        const factsBtn = document.createElement("button");
        factsBtn.className = "cf-facts-open";
        factsBtn.textContent = t("collect.facts_title");
        factsBtn.setAttribute("aria-haspopup", "dialog");
        factsBtn.addEventListener("click", openFacts, { signal: ac.signal });
        const closeBtn = document.createElement("button");
        closeBtn.className = "cf-close";
        closeBtn.setAttribute("aria-label", t("codex.close"));
        closeBtn.textContent = "✕";
        closeBtn.addEventListener("click", () => close({ restoreFocus: true }), { signal: ac.signal });
        head.append(title, factsBtn, closeBtn);

        const body = document.createElement("div");
        body.className = "cf-body";
        const phaseEl = document.createElement("div");
        phaseEl.className = "cf-phase";
        body.appendChild(phaseEl);
        root.appendChild(head);
        root.appendChild(body);

        if (recorded) {
            renderRecordedBody(item, phaseEl);
        } else if (phase === "tags") {
            openTags(item);
        } else {
            openObserve(item);
        }

        host.appendChild(root);
    }

    // Escape 先关闭补充面板；Tab 在面板内循环。其余时候关闭当前流程并还原焦点。
    const onKeydown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && factsLayer) {
            e.preventDefault();
            closeFacts();
            return;
        }
        if (e.key === "Tab" && factsLayer) {
            const buttons = [...factsLayer.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
            return;
        }
        if (e.key === "Escape" && root && currentItem) {
            e.preventDefault();
            close({ restoreFocus: true });
        }
    };
    window.addEventListener("keydown", onKeydown, { signal: ac.signal });

    return { open, close, dispose };
}
