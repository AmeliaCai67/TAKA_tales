// Voice input capability states shared by free-input, settings and engine.
// Kept in a tiny leaf module to avoid import cycles between free-input and settings.
export type VoiceCapability = 'available' | 'denied' | 'unsupported' | 'service-error';
