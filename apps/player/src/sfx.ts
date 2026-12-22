// Approved sound study v6. Short decorative cues never acquire story/codex audio focus.
import waterUrl from '../../../assets/audio/taka-bubbles.wav';
import clickUrl from '../../../assets/audio/taka-key-click.wav';
import confirmUrl from '../../../assets/audio/taka-confirm.wav';
import { isVoiceRecording, onVoiceRecordingChange } from './voice-recording';
import { uiV2Enabled } from './ui-v2';

type Cue = 'water' | 'click' | 'confirm';
const KEY = 'taka_sfx';
let enabled = true;
try { enabled = JSON.parse(localStorage.getItem(KEY) || '{}').on !== false; } catch { /* defaults */ }
let volume = () => 1;
let narrating = () => false;
let context: AudioContext | null = null;
let resuming: Promise<void> | null = null;
let initialized = false, foreground = true, epoch = 0, waterRun = 0;
let lastClick = -Infinity, lastConfirm = -Infinity;
const buffers = new Map<Cue, Promise<AudioBuffer | null>>();
const bytes = new Map<Cue, Promise<ArrayBuffer | null>>();
const active = new Map<Cue, { source: AudioBufferSourceNode; gain: GainNode }>();
const tickets: Record<Cue, number> = { water: 0, click: 0, confirm: 0 };
const level: Record<Cue, number> = { water: .65 * .65 * .75, click: .65 * .8, confirm: .65 };

export function soundEffectsOn(): boolean { return enabled; }
export function setSoundEffects(on: boolean): void {
    enabled = on;
    try { localStorage.setItem(KEY, JSON.stringify({ on })); } catch { /* private mode */ }
    if (!on) stopSoundEffects();
    document.dispatchEvent(new Event('taka-sfx-change'));
}
function canPlay(): boolean { return enabled && foreground && !document.hidden && volume() > 0 && !isVoiceRecording(); }
function cueVolume(cue: Cue): number { return level[cue] * volume() * (narrating() ? .45 : 1); }
function stopCue(cue: Cue): void {
    tickets[cue]++;
    const voice = active.get(cue);
    if (!voice || !context) return;
    active.delete(cue);
    const now = context.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
    voice.gain.gain.linearRampToValueAtTime(0, now + .025);
    try { voice.source.stop(now + .03); } catch { /* already ended */ }
}
function stopSoundEffects(): void {
    epoch++; waterRun++;
    (['water', 'click', 'confirm'] as const).forEach(stopCue);
}
// 录音优先：进入录音状态立即停掉所有装饰音，录音期间不再起播（canPlay 同步拦截）。
onVoiceRecordingChange(active => { if (active) stopSoundEffects(); });
/** Call in a genuine gesture. Cold resource loading remains silent. */
export function unlockSoundEffects(): void {
    if (!canPlay()) return;
    try {
        const Constructor = window.AudioContext || window.webkitAudioContext;
        if (!Constructor) return;
        context ??= new Constructor();
        resuming = context.resume().catch(() => {});
        // Decode behind the gesture so later clicks do not wait for a network fetch.
        for (const cue of ['water', 'click', 'confirm'] as const) void decoded(cue);
    } catch { /* no sound must never block a control */ }
}
function decoded(cue: Cue): Promise<AudioBuffer | null> {
    if (!context) return Promise.resolve(null);
    let pending = buffers.get(cue);
    if (!pending) {
        const ctx = context;
        pending = (bytes.get(cue) || Promise.resolve(null)).then(data => data ? ctx.decodeAudioData(data.slice(0)) : null).catch(() => null);
        buffers.set(cue, pending);
    }
    return pending;
}
async function play(cue: Cue): Promise<void> {
    if (!canPlay() || !context) return;
    const now = performance.now();
    if (cue === 'click') {
        if (now - lastClick < 110 || active.has('confirm')) return;
        lastClick = now;
    } else if (cue === 'confirm') {
        if (now - lastConfirm < 350) return;
        lastConfirm = now; stopCue('click');
    }
    stopCue(cue);
    const ticket = tickets[cue], generation = epoch;
    await resuming;
    const buffer = await decoded(cue);
    if (!buffer || generation !== epoch || ticket !== tickets[cue] || (cue !== 'water' && performance.now() - now > 350) || !canPlay() || context.state !== 'running') return;
    try {
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffer; gain.gain.value = cueVolume(cue);
        source.connect(gain); gain.connect(context.destination);
        const voice = { source, gain }; active.set(cue, voice);
        source.onended = () => { if (active.get(cue) === voice) active.delete(cue); source.disconnect(); gain.disconnect(); };
        source.start();
    } catch { /* rejected playback leaves the story untouched */ }
}
function playClick(): void { void play('click'); }
export function playConfirm(): void { void play('confirm'); }

/** 2.0 绘本选项卡牌点击：清脆轻量水滴声（复用水声门禁，绝不抢占语音/旁白焦点） */
export function playBubbleTap(): void {
    if (!canPlay() || !context) return;
    const now = performance.now();
    if (now - lastClick < 95) return;
    try {
        if (context.state === 'suspended') void context.resume().catch(() => {});
        if (context.state !== 'running') { void play('click'); return; }
        lastClick = now;
        const t0 = context.currentTime;
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(560, t0);
        osc.frequency.exponentialRampToValueAtTime(1140, t0 + 0.058);
        const peak = Math.max(0.02, Math.min(0.28, cueVolume('click') * 0.55));
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(peak, t0 + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);
        osc.connect(gain);
        gain.connect(context.destination);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
        osc.start(t0);
        osc.stop(t0 + 0.09);
    } catch {
        void play('click');
    }
}
/** 3.0 舞台轻点回应：低音量、温暖可爱的短促电子双音/水泡回应（严格尊重静音与 300ms 节流） */
let lastTakaChirp = 0;
export function playTakaAckChirp(): void {
    if (!canPlay() || !context) return;
    const now = performance.now();
    if (now - lastTakaChirp < 300) return;
    try {
        if (context.state === 'suspended') void context.resume().catch(() => {});
        if (context.state !== 'running') return;
        lastTakaChirp = now;
        const t0 = context.currentTime;
        const peak = Math.max(0.015, Math.min(0.16, cueVolume('click') * 0.36));

        // 第一声柔和暖音 + 第二声轻扬回应音（短促可爱不打断旁白）
        const notes: [number, number, number, number][] = [
            [0, 0.055, 520, 620],
            [0.062, 0.065, 680, 820],
        ];
        for (const [offset, dur, fStart, fEnd] of notes) {
            const osc = context.createOscillator();
            const gain = context.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(fStart, t0 + offset);
            osc.frequency.exponentialRampToValueAtTime(fEnd, t0 + offset + dur);
            gain.gain.setValueAtTime(0.0001, t0 + offset);
            gain.gain.linearRampToValueAtTime(peak, t0 + offset + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + dur);
            osc.connect(gain);
            gain.connect(context.destination);
            osc.onended = () => { osc.disconnect(); gain.disconnect(); };
            osc.start(t0 + offset);
            osc.stop(t0 + offset + dur + 0.008);
        }
    } catch {
        /* 音频被浏览器策略拦截时静默降级 */
    }
}
/** 3.0 统一演出拟声音效（复用单例 AudioContext + canPlay() 门禁，杜绝 iOS Safari 多上下文静音） */
export type DslSfxPrimitive = 'sfx_beep' | 'sfx_creak' | 'sfx_pipe_ding' | 'sfx_water_wind';
let lastDslSfx = 0;
export function playDslSfx(primitive: DslSfxPrimitive): void {
    if (!canPlay() || !context) return;
    const now = performance.now();
    if (now - lastDslSfx < 120) return;
    try {
        if (context.state === 'suspended') void context.resume().catch(() => {});
        if (context.state !== 'running') return;
        lastDslSfx = now;
        const t0 = context.currentTime;
        const osc = context.createOscillator();
        const gain = context.createGain();
        const baseVol = Math.max(0.02, Math.min(0.22, cueVolume('click') * 0.45));

        if (primitive === 'sfx_pipe_ding') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(1046.5, t0);
            osc.frequency.exponentialRampToValueAtTime(1568, t0 + 0.06);
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.exponentialRampToValueAtTime(baseVol, t0 + 0.018);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.42);
            osc.start(t0);
            osc.stop(t0 + 0.44);
        } else if (primitive === 'sfx_beep') {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(780, t0);
            osc.frequency.exponentialRampToValueAtTime(1046, t0 + 0.075);
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.exponentialRampToValueAtTime(baseVol * 0.72, t0 + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
            osc.start(t0);
            osc.stop(t0 + 0.22);
        } else if (primitive === 'sfx_creak') {
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(185, t0);
            osc.frequency.linearRampToValueAtTime(142, t0 + 0.32);
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.exponentialRampToValueAtTime(baseVol * 0.3, t0 + 0.04);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
            osc.start(t0);
            osc.stop(t0 + 0.36);
        } else {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(132, t0);
            osc.frequency.linearRampToValueAtTime(98, t0 + 0.95);
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.exponentialRampToValueAtTime(baseVol * 0.38, t0 + 0.22);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.0);
            osc.start(t0);
            osc.stop(t0 + 1.02);
        }
        osc.connect(gain);
        gain.connect(context.destination);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    } catch {
        /* 音频受限时静默降级 */
    }
}
/** Cancelable loading cue: short loads stay silent; long waits have natural gaps. */
export function loadingSound(delay = 300, repeat = true): () => void {
    stopCue('water');
    const run = ++waterRun;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
        if (run !== waterRun || !canPlay() || !context) return;
        void play('water');
        if (repeat) timer = setTimeout(tick, 4100);
    };
    timer = setTimeout(tick, delay);
    return () => { clearTimeout(timer); if (run === waterRun) { waterRun++; stopCue('water'); } };
}

// Explicit action inventory: decorative art, text completion, typing and mic controls stay silent.
const CLICK_ACTIONS = [
    '#settings-btn', '#settings-close', '#reader-back', '#exit-to-shelf', '#lang-toggle', '#speech-btn', '#sfx-btn', '#sp-toshelf', '#sp-logout',
    '.shell-tools > summary', '.rd-advanced > summary', '.shell-tool-menu button', '.shell-collections button',
    '.st-actions [data-act="parent"]', '.rd-library button', '.shelf-card', '#shelf-child-btn', '#shelf-child-menu button',
    '.theme-trigger', '[data-theme-option]', '[data-select-option]', '.choice-btn', '.hotspot:not(.mic-hotspot)',
    '.cp-tile', '.cc-tts', '.cc-close', '.codex-link',
    '.aw-tab', '#aw-close', '.ar-row-main', '.ar-dl', '.ar-back', '.pg-export', '#archive-close', '.jd-close',
    '#pm-close', '#pm-guest', '#pm-send', '#pm-login', '#pm-add', '#pm-logout', '.pm-child',
].join(',');
export function initSoundEffects(options: { volume: () => number; narrating: () => boolean }): void {
    volume = options.volume; narrating = options.narrating;
    if (initialized) return;
    initialized = true;
    for (const [cue, url] of Object.entries({ water: waterUrl, click: clickUrl, confirm: confirmUrl })) {
        bytes.set(cue as Cue, fetch(url).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null));
    }
    const gesture = (e: Event) => { if (e.isTrusted) { foreground = true; unlockSoundEffects(); } };
    document.addEventListener('pointerdown', gesture, true);
    document.addEventListener('keydown', gesture, true);
    document.addEventListener('click', e => {
        // App adapters relay .click() to hidden controls; never double-sound those relays.
        if (!e.isTrusted || !(e.target instanceof Element)) return;
        gesture(e);
        const target = e.target.closest<HTMLElement>(CLICK_ACTIONS);
        if (target && !target.matches(':disabled,[aria-disabled="true"]') && !target.closest('[inert]')) {
            if (uiV2Enabled() && (target.classList.contains('choice-btn') || target.classList.contains('hotspot'))) playBubbleTap();
            else playClick();
        }
    }, true);
    const refresh = () => { active.forEach((v, cue) => v.gain.gain.setTargetAtTime(cueVolume(cue), context!.currentTime, .02)); };
    document.addEventListener('taka-volume-change', refresh);
    document.addEventListener('taka-narration-change', refresh);
    window.addEventListener('blur', () => { foreground = false; stopSoundEffects(); });
    window.addEventListener('focus', () => { foreground = true; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopSoundEffects(); });
    window.addEventListener('pagehide', e => {
        stopSoundEffects();
        // A cached page keeps its JS instance. Suspend so the next real touch can resume it.
        if (e.persisted) void context?.suspend().catch(() => {});
        else void context?.close().catch(() => {});
    });
    window.addEventListener('pageshow', () => { foreground = !document.hidden; });
}
