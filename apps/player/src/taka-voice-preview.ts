// 塔卡声线静态试听控制器：互斥播放、页面隐藏停止、录音优先静音、暖光 pulse 回调。
import { resolveTakaVoice, type TakaVoiceId } from "./taka-voices";
import { isVoiceRecording, onVoiceRecordingChange } from "./voice-recording";

export type AudioFactory = (url: string) => HTMLAudioElement;

export interface VoicePreviewController {
    play(voiceId: TakaVoiceId): void;
    stop(): void;
    dispose(): void;
    readonly isPlaying: boolean;
    readonly currentVoiceId: TakaVoiceId | null;
}

export interface VoicePreviewOptions {
    audioFactory?: AudioFactory;
    onPulse?: (active: boolean) => void;
}

function defaultAudioFactory(url: string): HTMLAudioElement {
    return new Audio(url);
}

export function createVoicePreview(options: VoicePreviewOptions = {}): VoicePreviewController {
    const audioFactory = options.audioFactory ?? defaultAudioFactory;
    const onPulse = options.onPulse;

    let current: HTMLAudioElement | null = null;
    let currentVoiceId: TakaVoiceId | null = null;
    let disposed = false;

    function cleanupAudio(audio: HTMLAudioElement): void {
        try {
            audio.pause();
            audio.currentTime = 0;
        } catch {
            // 某些浏览器在音频未加载时调用 pause 会抛错，忽略。
        }
        audio.onended = null;
        audio.onerror = null;
    }

    function stop(): void {
        if (!current) return;
        const audio = current;
        current = null;
        currentVoiceId = null;
        cleanupAudio(audio);
        onPulse?.(false);
    }

    function play(voiceId: TakaVoiceId): void {
        if (disposed || isVoiceRecording()) return;
        if (currentVoiceId === voiceId && current && !current.paused) return;
        stop();
        const option = resolveTakaVoice(voiceId);
        const audio = audioFactory(option.previewAudioUrl);
        current = audio;
        currentVoiceId = voiceId;
        audio.onended = () => stop();
        audio.onerror = () => stop();
        const promise = audio.play();
        if (promise) {
            promise.catch(() => stop());
        }
        onPulse?.(true);
    }

    function handleVisibility(): void {
        if (document.hidden) stop();
    }

    document.addEventListener("visibilitychange", handleVisibility);
    const unsubscribeRecording = onVoiceRecordingChange(active => {
        if (active) stop();
    });

    return {
        play,
        stop,
        dispose(): void {
            if (disposed) return;
            disposed = true;
            stop();
            unsubscribeRecording();
            document.removeEventListener("visibilitychange", handleVisibility);
        },
        get isPlaying(): boolean {
            return !!current && !current.paused;
        },
        get currentVoiceId(): TakaVoiceId | null {
            return currentVoiceId;
        },
    };
}
