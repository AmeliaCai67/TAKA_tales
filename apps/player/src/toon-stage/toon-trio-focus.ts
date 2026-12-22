export type TrioRole = 'taka' | 'otter' | 'rivet';
export type TrioPartnerRole = 'otter' | 'rivet';

export interface TrioFocusMemory {
    focusSpeaker: TrioRole;
    lastNonTakaPartner: TrioPartnerRole;
}

export interface TrioBasePose {
    sx: number;
    sy: number;
    pxH: number;
}

export interface TrioSlotTarget {
    sx: number;
    sy: number;
    pxH: number;
    z: number;
}

export interface TrioSlotInput {
    isLandscape: boolean;
    memory: TrioFocusMemory;
    base: Record<TrioRole, TrioBasePose>;
    vw: number;
    vh: number;
}

export const INITIAL_TRIO_MEMORY: TrioFocusMemory = {
    focusSpeaker: 'otter',
    lastNonTakaPartner: 'otter',
};

const SPEAKER_ROLES = new Set<TrioRole>(['taka', 'otter', 'rivet']);

export function trioFocusEnabled(): boolean {
    try {
        const param = new URLSearchParams(globalThis.location.search).get('taka_trio_focus');
        if (param === '0') { localStorage.setItem('taka_trio_focus', '0'); return false; }
        if (param === '1') { localStorage.setItem('taka_trio_focus', '1'); return true; }
        return localStorage.getItem('taka_trio_focus') !== '0';
    } catch {
        return true;
    }
}

export function updateTrioFocusMemory(prev: TrioFocusMemory, speakingRole: TrioRole | null): TrioFocusMemory {
    if (!speakingRole || !SPEAKER_ROLES.has(speakingRole)) return prev;
    const partner: TrioPartnerRole = speakingRole === 'taka' ? prev.lastNonTakaPartner : speakingRole;
    if (speakingRole === prev.focusSpeaker && partner === prev.lastNonTakaPartner) return prev;
    return { focusSpeaker: speakingRole, lastNonTakaPartner: partner };
}

export function trioSlotTargets(input: TrioSlotInput): Record<TrioRole, TrioSlotTarget> {
    const { isLandscape, memory, base, vw, vh } = input;
    if (isLandscape) {
        if (memory.focusSpeaker === 'otter') {
            return {
                otter: { sx: vw * 0.61, sy: vh * 0.44, pxH: base.otter.pxH * 1.06, z: -0.58 },
                taka: { sx: vw * 0.21, sy: vh * 0.53, pxH: base.taka.pxH * 0.86, z: 0 },
                rivet: { sx: vw * 0.84, sy: vh * 0.46, pxH: base.rivet.pxH * 0.85, z: -0.85 },
            };
        }
        if (memory.focusSpeaker === 'rivet') {
            return {
                rivet: { sx: vw * 0.79, sy: vh * 0.45, pxH: base.rivet.pxH * 1.06, z: -0.58 },
                otter: { sx: vw * 0.52, sy: vh * 0.37, pxH: base.otter.pxH * 0.86, z: -1.15 },
                taka: { sx: vw * 0.21, sy: vh * 0.53, pxH: base.taka.pxH * 0.84, z: 0 },
            };
        }
        return {
            taka: { sx: vw * 0.27, sy: vh * 0.50, pxH: base.taka.pxH * 1.06, z: 0 },
            otter: { sx: vw * 0.59, sy: vh * 0.36, pxH: base.otter.pxH * 0.88, z: -1.1 },
            rivet: { sx: vw * 0.84, sy: vh * 0.46, pxH: base.rivet.pxH * 0.84, z: -0.85 },
        };
    }

    const exitPose = (role: TrioRole): TrioSlotTarget => ({
        sx: vw * 1.38,
        sy: vh * 0.22,
        pxH: base[role].pxH * 0.62,
        z: -1.4,
    });

    const takaSpeakPose = { sx: vw * 0.31, sy: vh * 0.50, pxH: base.taka.pxH * 1.06, z: 0 };
    const takaSupportPose = { sx: vw * 0.24, sy: vh * 0.51, pxH: base.taka.pxH * 0.72, z: 0 };

    if (memory.focusSpeaker === 'taka') {
        const partnerPose = (p: TrioPartnerRole): TrioSlotTarget => ({
            sx: vw * 0.74, sy: vh * 0.33, pxH: base[p].pxH * 0.92, z: -0.8,
        });
        if (memory.lastNonTakaPartner === 'otter') {
            return { taka: takaSpeakPose, otter: partnerPose('otter'), rivet: exitPose('rivet') };
        }
        return { taka: takaSpeakPose, otter: exitPose('otter'), rivet: partnerPose('rivet') };
    }

    const npcFocusPose = (p: TrioPartnerRole): TrioSlotTarget => ({
        sx: vw * 0.68, sy: vh * 0.33, pxH: base[p].pxH * 1.06, z: -0.58,
    });
    if (memory.focusSpeaker === 'otter') {
        return { taka: takaSupportPose, otter: npcFocusPose('otter'), rivet: exitPose('rivet') };
    }
    return { taka: takaSupportPose, otter: exitPose('otter'), rivet: npcFocusPose('rivet') };
}

export function lerpTrioPose(prev: TrioSlotTarget, target: TrioSlotTarget, alpha: number): TrioSlotTarget {
    const a = Math.max(0, Math.min(1, alpha));
    return {
        sx: prev.sx + (target.sx - prev.sx) * a,
        sy: prev.sy + (target.sy - prev.sy) * a,
        pxH: prev.pxH + (target.pxH - prev.pxH) * a,
        z: prev.z + (target.z - prev.z) * a,
    };
}
