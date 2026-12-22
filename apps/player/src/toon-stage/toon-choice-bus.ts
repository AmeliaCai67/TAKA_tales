// 3.0 Step 2：engine.ts → toon-overlay.ts 的无环轻量选项事件桥
// 将分支选项（场景道具类 / 纯对话思考泡泡类）同步给 Three.js 3D 舞台物化渲染。

export type ToonChoiceKind = 'prop' | 'bubble';

export interface ToonChoiceItem {
    id: string;
    choiceIndex: number;
    label: string;
    icon: string;
    kind: ToonChoiceKind;
    /** 若关联了场景热点，携带原热点坐标与 actor 名以便精准摆放场景道具 */
    actor?: string;
    hotspotX?: number;
    hotspotY?: number;
    onSelect: () => void;
}

let currentChoices: ToonChoiceItem[] = [];
let spokenChoiceIndex: number | null = null;
const listeners = new Set<(items: ToonChoiceItem[]) => void>();
const spokenListeners = new Set<(index: number | null) => void>();

export function setToonChoices(items: ToonChoiceItem[]): void {
    currentChoices = items;
    spokenChoiceIndex = null;
    for (const fn of listeners) fn(currentChoices);
    for (const fn of spokenListeners) fn(null);
}

export function clearToonChoices(): void {
    if (spokenChoiceIndex !== null) {
        spokenChoiceIndex = null;
        for (const fn of spokenListeners) fn(null);
    }
    if (!currentChoices.length) return;
    currentChoices = [];
    for (const fn of listeners) fn(currentChoices);
}

export function getToonChoices(): ToonChoiceItem[] {
    return currentChoices;
}

export function subscribeToonChoices(fn: (items: ToonChoiceItem[]) => void): () => void {
    listeners.add(fn);
    fn(currentChoices);
    return () => {
        listeners.delete(fn);
    };
}

/** TTS 朗读到第 index 个选项时同步通知 3D 玩具点亮（null 表示熄灭） */
export function setSpokenChoiceIndex(index: number | null): void {
    if (spokenChoiceIndex === index) return;
    spokenChoiceIndex = index;
    for (const fn of spokenListeners) fn(spokenChoiceIndex);
}

export function getSpokenChoiceIndex(): number | null {
    return spokenChoiceIndex;
}

export function subscribeSpokenChoice(fn: (index: number | null) => void): () => void {
    spokenListeners.add(fn);
    fn(spokenChoiceIndex);
    return () => {
        spokenListeners.delete(fn);
    };
}
