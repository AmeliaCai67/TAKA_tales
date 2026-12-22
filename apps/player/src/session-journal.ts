/** One run owns its pending events and transport chain, independently of the
 * scene currently on screen. A delayed start/flush cannot attach to a new run. */
export class SessionJournal<Event> {
    private pending: Event[] = [];
    private tail: Promise<void> = Promise.resolve();
    private finishing: Promise<void> | null = null;
    private completed = false;
    private sessionId: Promise<number> | null = null;
    constructor(private start: Promise<number> | (() => Promise<number>),
                private send: (id: number, events: Event[]) => Promise<unknown>,
                private close: (id: number, path: string[], ending: string) => Promise<unknown>) {
        void this.id().catch(() => {});
    }

    private id(): Promise<number> {
        return this.sessionId ??= (typeof this.start === 'function' ? this.start() : this.start).catch(error => {
            this.sessionId = null;
            throw error;
        });
    }

    add(events: readonly Event[]): void {
        if (!this.completed && !this.finishing) this.pending.push(...events);
    }

    flush(): Promise<void> {
        const task = this.tail.catch(() => {}).then(async () => {
            const id = await this.id();
            const events = this.pending.splice(0);
            if (!events.length) return;
            try { await this.send(id, events); }
            catch (error) { this.pending.unshift(...events); throw error; }
        });
        this.tail = task;
        return task;
    }

    finish(path: readonly string[], ending: string): Promise<void> {
        if (this.completed) return Promise.resolve();
        if (this.finishing) return this.finishing;
        const snapshot = [...path];
        this.finishing = this.flush().then(async () => {
            await this.close(await this.id(), snapshot, ending);
            this.completed = true;
        }).finally(() => { this.finishing = null; });
        return this.finishing;
    }
}
