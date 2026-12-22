// 声明式互动舞台（scene.interactions，不走 mechanic registry）：
// 触点与 hotspot 都挂 game-canvas，于是 x/y 直接是 image 空间百分比。
// 不 import book（book 已经 import 本模块，会形成模块环）；hotspot 挂载由 book.ts 注入回调。
import type { Scene } from './story';
import { mountSceneTouches } from './mechanics/scene-touches';
import type { GameShell } from './game-shell';

export interface InteractionStage {
    /** 触点句柄：book.ts 把它登记为 activeTouches，waitForSceneInteractions 依此等待/兜底。 */
    touches: ReturnType<typeof mountSceneTouches>;
    /** A5（spec §3.2）：故事选项热区延后物化——旁白呈现完成（或已听过/静音兜底）才挂，
     *  之前不存在于 DOM（不提前挂透明热区）。幂等；destroy 后空操作。 */
    revealHotspots(): void;
    destroy(): void;
}

export function mountInteractionStage(input: {
    scene: Scene;
    key: string;
    shell: GameShell;
    /** 由 book.ts 注入：把 book.hotspots 物化到给定宿主（舞台关掉纸签偏移与钳制） */
    hotspots: (host: HTMLElement) => void;
}): InteractionStage {
    const { scene, key, shell, hotspots } = input;
    const touches = mountSceneTouches(scene, key, shell.canvas, shell);
    let hotspotsRevealed = false;
    const revealHotspots = () => {
        if (destroyed || hotspotsRevealed) return;
        hotspotsRevealed = true;
        hotspots(shell.canvas);
    };
    /* game-canvas 继承 game-overlay 的 pointer-events:none：空白画幅点不到宿主，
       探照灯 focus() 收不到 pointerdown/pointermove——舞台上恢复命中（等价 journey/collect 模式的 .game-canvas{pointer-events:auto}）。 */
    shell.canvas.style.pointerEvents = 'auto';
    let destroyed = false;
    return {
        touches,
        revealHotspots,
        destroy() {
            if (destroyed) return;
            destroyed = true;
            touches.cleanup();
            shell.canvas.style.removeProperty('pointer-events');
            shell.canvas.style.removeProperty('--touch-light-x');
            shell.canvas.style.removeProperty('--touch-light-y');
            shell.canvas.classList.remove('touch-lit');
            shell.canvas.querySelectorAll('.hotspot').forEach(el => el.remove());
        },
    };
}
