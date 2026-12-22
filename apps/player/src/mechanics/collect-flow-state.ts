export interface TagSelection {
    readonly values: string[];
    readonly complete: boolean;
    toggle(tag: string): void;
    removeWrong(): string[];
}

export function createTagSelection(pool: string[], correct: string[], pick: number): TagSelection {
    const allowed = new Set(pool);
    const validPick = Math.max(0, Math.min(pool.length, pick));
    const selected = new Set<string>();

    return {
        get values() {
            return Array.from(selected);
        },
        get complete() {
            return selected.size >= validPick;
        },
        toggle(tag: string): void {
            if (!allowed.has(tag)) return;
            if (selected.has(tag)) {
                selected.delete(tag);
            } else if (selected.size < validPick) {
                selected.add(tag);
            }
        },
        removeWrong(): string[] {
            const wrong: string[] = [];
            for (const tag of selected) {
                if (!correct.includes(tag)) {
                    wrong.push(tag);
                }
            }
            for (const tag of wrong) {
                selected.delete(tag);
            }
            return wrong;
        },
    };
}

export interface FlowGuard {
    readonly generation: number;
    next(): number;
    invalidate(): void;
    current(generation: number): boolean;
}

export function createFlowGuard(): FlowGuard {
    let generation = 0;
    let invalidated = false;

    return {
        get generation() {
            return generation;
        },
        next(): number {
            generation++;
            invalidated = false;
            return generation;
        },
        invalidate(): void {
            invalidated = true;
        },
        current(g: number): boolean {
            return !invalidated && g === generation;
        },
    };
}
