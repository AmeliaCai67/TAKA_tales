// Small interface marks share the player icon family's rounded, currentColor strokes.
import headphones from '../../../assets/icons/headphones.svg?raw';
import tap from '../../../assets/icons/tap-ripple.svg?raw';
import drag from '../../../assets/icons/drag-ripple.svg?raw';
import pen from '../../../assets/icons/story-pen.svg?raw';
import spark from '../../../assets/icons/story-spark.svg?raw';
import choice from '../../../assets/icons/story-choice.svg?raw';
import play from '../../../assets/icons/play.svg?raw';
import stop from '../../../assets/icons/stop.svg?raw';
import { ICON_SOUND_ON } from './icons';

// 竖屏播放条（Apple Music 式三键层级）专用传输图标：与全家桶同语言（24 viewBox / currentColor 描边）。
const prev = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5.5 8 12l7 6.5"/></svg>';
const next = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5.5l7 6.5-7 6.5"/></svg>';
const pause = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5.5v13"/><path d="M15 5.5v13"/></svg>';
const replay = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4v6h6"/><path d="M4.51 15a9 9 0 1 0 2.13-9.36L2.5 10"/></svg>';

const marks = { headphones, tap, drag, pen, spark, choice, play, stop, prev, next, pause, replay, sound: ICON_SOUND_ON };
export function uiIcon(name: keyof typeof marks): string {
    return `<span class="ui-icon" aria-hidden="true">${marks[name]}</span>`;
}
