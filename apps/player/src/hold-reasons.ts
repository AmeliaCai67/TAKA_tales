/** Idempotent reason ownership: only first-open and last-close change playback. */
export class HoldReasons {
    private reasons = new Set<string>();
    private listeners = new Set<(held: boolean) => void>();
    get active(): boolean { return this.reasons.size > 0; }
    set(reason: string, open: boolean): void {
        const before = this.active;
        if (open) this.reasons.add(reason); else this.reasons.delete(reason);
        if (before !== this.active) for (const fn of this.listeners) fn(this.active);
    }
    subscribe(fn: (held: boolean) => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }
}
