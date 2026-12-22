// Collect dialogs own their media element and cancel every pending playback on exit.
import { acquireAudio } from '../audioPriority';
import { speechPref } from '../settings';
import { pack } from '../pack';
import { lang } from '../i18n';
import { isVoiceRecording, onVoiceRecordingChange } from '../voice-recording';

let generation = 0;
let currentAudio: HTMLAudioElement | null = null;
let currentNarration = false;
let finishCurrent: (() => void) | null = null;
let releaseAudio: (() => void) | null = null;

export function stopCollectAudio(): void {
    generation++;
    finishCurrent?.();
    finishCurrent = null;
    releaseAudio?.();
    releaseAudio = null;
}
export function audioBase(): string {
    return pack().baseUrl + (lang === 'en' ? 'audio-en/' : 'audio/');
}
export function playSrc(src: string, narration = true, options: { waitBudgetMs?: number } = {}): Promise<void> {
    if (isVoiceRecording()) return Promise.resolve(); // 录音优先：收集对话不再起播
    finishCurrent?.();
    releaseAudio?.();
    const audio = new Audio(src);
    currentAudio = audio;
    currentNarration = narration;
    audio.volume = speechPref.volume;
    audio.playbackRate = narration ? speechPref.rate : 1;
    return new Promise(resolve => {
        let settled = false;
        let waitingTimer: ReturnType<typeof setTimeout> | null = null;
        const clearWaiting = () => {
            if (waitingTimer !== null) clearTimeout(waitingTimer);
            waitingTimer = null;
        };
        // Six seconds is a startup / buffering budget, never a narration-length limit.
        // Keep the existing 120s last-resort safety net for broken media implementations.
        const wait = () => {
            if (settled || waitingTimer !== null || !options.waitBudgetMs) return;
            waitingTimer = setTimeout(finish, options.waitBudgetMs);
        };
        const stalled = () => { if (audio.readyState < 3) wait(); };
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearWaiting();
            audio.removeEventListener('playing', clearWaiting);
            audio.removeEventListener('waiting', wait);
            audio.removeEventListener('stalled', stalled);
            audio.onended = audio.onerror = null;
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
            if (finishCurrent === finish) finishCurrent = null;
            if (currentAudio === audio) currentAudio = null;
            resolve();
        };
        const timer = setTimeout(finish, 120000);
        finishCurrent = finish;
        audio.onended = audio.onerror = finish;
        audio.addEventListener('playing', clearWaiting);
        audio.addEventListener('waiting', wait);
        audio.addEventListener('stalled', stalled);
        wait();
        releaseAudio = acquireAudio('codex', () => { if (!settled) audio.pause(); }, () => {
            if (!settled) void audio.play().catch(finish);
        });
        void audio.play().catch(finish);
    });
}
document.addEventListener('taka-volume-change', () => { if (currentAudio) currentAudio.volume = speechPref.volume; });
document.addEventListener('taka-rate-change', () => { if (currentAudio && currentNarration) currentAudio.playbackRate = speechPref.rate; });
// 录音优先：进入录音状态立即停掉收集对话的播放。
onVoiceRecordingChange(active => { if (active) stopCollectAudio(); });
