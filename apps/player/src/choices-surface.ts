// 选项 / 继续 / 结局行动的唯一落点：Game Mode 下进 game-actions，否则回落阅读器契约
// （book 布局 → 右页 .book-choices；VN → #choices）。单向依赖 book，禁止 book 反向 import。
import { gameShell } from './game-shell';
import { bookChoicesEl } from './book';

export function choicesSurface(): HTMLElement {
    const game = gameShell();
    if (game) return game.slot('actions');
    return document.body.classList.contains('book-mode')
        ? bookChoicesEl()
        : document.getElementById('choices')!;
}
