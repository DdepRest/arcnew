import type { ReactorState } from '../../../../shared/types/ui';

export type PulsePattern = 'regular' | 'irregular' | 'audio_reactive';
export type AlarmModulationZone = 'lattice' | 'rings' | 'trench';

export interface DustDriftVector {
  x: number;
  y: number;
  z: number;
  pullTowardsCenter: boolean;
}

export interface ZoneFocusMultipliers {
  core: number;
  lattice: number;
  trench: number;
  rings: number;
  particles: number;
}

export interface ReactorSignatureVector {
  glowIntensity: number;
  runnerSpeed: number;
  runnerDirection: number; // 1 = outward, -1 = inward
  particleEmission: number;
  dustDriftVector: DustDriftVector;
  turbineRPM: number;
  pulseRate: number; // in Hz
  pulsePattern: PulsePattern;
  dataNodesActivity: number; // 0..1
  bloomBias: number;
  coreJitter: number; // 0..1
  apertureOpen: number; // 0..1
  zoneFocus: ZoneFocusMultipliers;
}

export const STATE_SIGNATURES: Record<string, ReactorSignatureVector> = {
  idle: {
    glowIntensity: 0.5,
    zoneFocus: { core: 0.4, lattice: 0.10, trench: 0.3, rings: 0.3, particles: 0.5 },
    runnerSpeed: 0.25,
    runnerDirection: 1,
    particleEmission: 0.25,
    dustDriftVector: { x: 0.02, y: 0.03, z: 0.01, pullTowardsCenter: false },
    turbineRPM: 0.35,
    pulseRate: 0.1, // Breathing ~0.1 Hz
    pulsePattern: 'regular',
    dataNodesActivity: 0.05,
    bloomBias: 0.8,
    coreJitter: 0.0,
    apertureOpen: 0.4,
  },
  listening: {
    glowIntensity: 0.88,
    zoneFocus: { core: 1.0, lattice: 1.0, trench: 0.72, rings: 0.45, particles: 0.92 },
    runnerSpeed: 0.85,
    runnerDirection: -1, // INWARD conduit flow
    particleEmission: 0.88,
    dustDriftVector: { x: 0.0, y: 0.0, z: -0.25, pullTowardsCenter: true }, // Inward gravitational pull
    turbineRPM: 0.65,
    pulseRate: 0.8,
    pulsePattern: 'regular',
    dataNodesActivity: 0.15,
    bloomBias: 1.15,
    coreJitter: 0.0,
    apertureOpen: 0.85, // Lenses opened wide
  },
  processing: {
    glowIntensity: 1.2,
    zoneFocus: { core: 1.0, lattice: 0.20, trench: 1.2, rings: 1.0, particles: 0.8 },
    runnerSpeed: 2.2,
    runnerDirection: 1,
    particleEmission: 0.95,
    dustDriftVector: { x: 0.15, y: 0.2, z: 0.05, pullTowardsCenter: false },
    turbineRPM: 3.0, // MAX RPM
    pulseRate: 1.8,
    pulsePattern: 'irregular', // Search rhythm
    dataNodesActivity: 1.0, // Neuro-firing active
    bloomBias: 1.5,
    coreJitter: 0.0,
    apertureOpen: 1.0,
  },
  speaking: {
    glowIntensity: 1.0,
    zoneFocus: { core: 0.9, lattice: 0.15, trench: 0.8, rings: 1.0, particles: 1.85 },
    runnerSpeed: 1.2, // Accelerated by mid frequencies
    runnerDirection: 1, // OUTWARD energy propagation
    particleEmission: 1.25,
    dustDriftVector: { x: 0.05, y: 0.08, z: 0.15, pullTowardsCenter: false },
    turbineRPM: 1.0,
    pulseRate: 1.0,
    pulsePattern: 'audio_reactive', // Strictly driven by speech spectrum
    dataNodesActivity: 0.3,
    bloomBias: 1.25,
    coreJitter: 0.0,
    apertureOpen: 1.3,
  },
  alert: {
    glowIntensity: 1.45,
    zoneFocus: { core: 1.35, lattice: 0.90, trench: 1.25, rings: 1.20, particles: 0.65 },
    runnerSpeed: 0.45,
    runnerDirection: 1,
    particleEmission: 0.35,
    dustDriftVector: { x: 0.08, y: -0.05, z: 0.0, pullTowardsCenter: false },
    turbineRPM: 0.55,
    pulseRate: 3.2,
    pulsePattern: 'irregular',
    dataNodesActivity: 0.25,
    bloomBias: 1.55,
    coreJitter: 0.35,
    apertureOpen: 0.55,
  },
  error: {
    glowIntensity: 1.05,
    zoneFocus: { core: 1.45, lattice: 0.40, trench: 0.65, rings: 0.55, particles: 0.25 },
    runnerSpeed: 0.08,
    runnerDirection: 1,
    particleEmission: 0.06,
    dustDriftVector: { x: 0.08, y: -0.05, z: 0.0, pullTowardsCenter: false },
    turbineRPM: 0.12,
    pulseRate: 1.4,
    pulsePattern: 'irregular',
    dataNodesActivity: 0.0,
    bloomBias: 1.15,
    coreJitter: 0.75,
    apertureOpen: 0.18,
  },
  success: {
    glowIntensity: 2.0,
    zoneFocus: { core: 1.2, lattice: 0.5, trench: 1.0, rings: 1.2, particles: 0.8 },
    runnerSpeed: 1.5,
    runnerDirection: 1,
    particleEmission: 0.8,
    dustDriftVector: { x: 0.0, y: 0.05, z: 0.05, pullTowardsCenter: false },
    turbineRPM: 1.0,
    pulseRate: 0.5,
    pulsePattern: 'regular',
    dataNodesActivity: 0.8,
    bloomBias: 1.6,
    coreJitter: 0.0,
    apertureOpen: 1.0,
  },
};

export function resolveSignatureForState(state: string | ReactorState): ReactorSignatureVector {
  const normalized = (state || 'idle').toLowerCase();
  if (normalized === 'listening') return STATE_SIGNATURES.listening;
  if (
    normalized === 'processing' ||
    normalized === 'route_generation' ||
    normalized === 'loading_llm' ||
    normalized === 'loading_whisper' ||
    normalized === 'rollback_in_progress'
  ) {
    return STATE_SIGNATURES.processing;
  }
  if (normalized === 'speaking') return STATE_SIGNATURES.speaking;
  if (normalized === 'alert') return STATE_SIGNATURES.alert;
  if (normalized === 'error') return STATE_SIGNATURES.error;
  if (normalized === 'success') return STATE_SIGNATURES.success;
  return STATE_SIGNATURES.idle;
}

export function createDefaultSignature(): ReactorSignatureVector {
  return {
    glowIntensity: STATE_SIGNATURES.idle.glowIntensity,
    runnerSpeed: STATE_SIGNATURES.idle.runnerSpeed,
    runnerDirection: STATE_SIGNATURES.idle.runnerDirection,
    particleEmission: STATE_SIGNATURES.idle.particleEmission,
    dustDriftVector: { ...STATE_SIGNATURES.idle.dustDriftVector },
    turbineRPM: STATE_SIGNATURES.idle.turbineRPM,
    pulseRate: STATE_SIGNATURES.idle.pulseRate,
    pulsePattern: STATE_SIGNATURES.idle.pulsePattern,
    dataNodesActivity: STATE_SIGNATURES.idle.dataNodesActivity,
    bloomBias: STATE_SIGNATURES.idle.bloomBias,
    coreJitter: STATE_SIGNATURES.idle.coreJitter,
    apertureOpen: STATE_SIGNATURES.idle.apertureOpen,
    zoneFocus: { ...STATE_SIGNATURES.idle.zoneFocus },
  };
}

export function lerpSignature(
  current: ReactorSignatureVector,
  target: ReactorSignatureVector,
  dt: number,
  isInstant: boolean = false
): void {
  const tau = isInstant ? 0.02 : 0.15;
  const factor = 1.0 - Math.exp(-Math.max(0, dt) / tau);

  current.glowIntensity += (target.glowIntensity - current.glowIntensity) * factor;
  current.runnerSpeed += (target.runnerSpeed - current.runnerSpeed) * factor;
  current.runnerDirection += (target.runnerDirection - current.runnerDirection) * factor;
  current.particleEmission += (target.particleEmission - current.particleEmission) * factor;
  current.turbineRPM += (target.turbineRPM - current.turbineRPM) * factor;
  current.pulseRate += (target.pulseRate - current.pulseRate) * factor;
  current.dataNodesActivity += (target.dataNodesActivity - current.dataNodesActivity) * factor;
  current.bloomBias += (target.bloomBias - current.bloomBias) * factor;
  current.coreJitter += (target.coreJitter - current.coreJitter) * factor;
  current.apertureOpen += (target.apertureOpen - current.apertureOpen) * factor;

  current.zoneFocus.core += (target.zoneFocus.core - current.zoneFocus.core) * factor;
  current.zoneFocus.lattice += (target.zoneFocus.lattice - current.zoneFocus.lattice) * factor;
  current.zoneFocus.trench += (target.zoneFocus.trench - current.zoneFocus.trench) * factor;
  current.zoneFocus.rings += (target.zoneFocus.rings - current.zoneFocus.rings) * factor;
  current.zoneFocus.particles += (target.zoneFocus.particles - current.zoneFocus.particles) * factor;

  current.dustDriftVector.x += (target.dustDriftVector.x - current.dustDriftVector.x) * factor;
  current.dustDriftVector.y += (target.dustDriftVector.y - current.dustDriftVector.y) * factor;
  current.dustDriftVector.z += (target.dustDriftVector.z - current.dustDriftVector.z) * factor;
  current.dustDriftVector.pullTowardsCenter = target.dustDriftVector.pullTowardsCenter;

  current.pulsePattern = target.pulsePattern;
}

export function computeOverloadPulseInjection(
  state: string,
  elapsedTime: number,
  prefersReducedMotion: boolean
): number {
  const norm = (state || 'idle').toLowerCase();
  if (norm !== 'alert' && norm !== 'error') return 0.0;
  const t = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
  if (prefersReducedMotion) {
    return norm === 'alert'
      ? 0.10 + 0.05 * (0.5 + 0.5 * Math.sin(t * 2.2))
      : 0.06 + 0.04 * (0.5 + 0.5 * Math.sin(t * 1.4));
  }
  if (norm === 'alert') {
    const w = 0.5 + 0.5 * Math.sin(t * 3.2 * Math.PI * 2);
    return 0.24 * w * w;
  }
  const w = 0.5 + 0.5 * Math.sin(t * 1.4 * Math.PI * 2);
  return 0.18 * w * w * w;
}

export function computeAlarmZoneModulation(
  state: string,
  elapsedTime: number,
  pulseRate: number,
  zone: AlarmModulationZone,
  prefersReducedMotion: boolean
): number {
  const norm = (state || 'idle').toLowerCase();
  if (norm !== 'alert' && norm !== 'error') return 1.0;
  const t = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
  const zoneOffset = zone === 'lattice' ? 0.0 : zone === 'trench' ? 0.7 : 1.4;
  if (prefersReducedMotion) {
    return norm === 'alert'
      ? 0.92 + 0.08 * Math.sin(t * 2.2 + zoneOffset)
      : 0.74 + 0.06 * Math.sin(t * 1.4 + zoneOffset);
  }
  const rate = Math.max(0.5, Number.isFinite(pulseRate) ? pulseRate : norm === 'alert' ? 3.2 : 1.4);
  const wave = Math.sin(t * rate * Math.PI * 2 + zoneOffset);
  return norm === 'alert' ? 0.96 + 0.24 * wave : 0.64 + 0.18 * wave;
}

export function computeDeterministicCoreJitterOffset(
  elapsedTime: number,
  coreJitter: number,
  axis: 'x' | 'y',
  prefersReducedMotion: boolean
): number {
  if (prefersReducedMotion || !Number.isFinite(coreJitter) || coreJitter <= 0.05) {
    return 0.0;
  }
  const t = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
  const amp = Math.min(1.0, coreJitter) * 0.035;
  return axis === 'x'
    ? amp * (0.65 * Math.sin(t * 17.3) + 0.35 * Math.cos(t * 29.1))
    : amp * (0.65 * Math.cos(t * 19.7) + 0.35 * Math.sin(t * 23.9));
}

export function computeCorePatternBoost(
  state: string,
  pulsePattern: PulsePattern,
  pulseRate: number,
  elapsedTime: number,
  smoothBass: number,
  smoothMid: number,
  smoothTotal: number,
  prefersReducedMotion: boolean
): number {
  const norm = (state || 'idle').toLowerCase();
  const t = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
  const bass = Number.isFinite(smoothBass) ? smoothBass : 0.0;
  const mid = Number.isFinite(smoothMid) ? smoothMid : 0.0;
  const total = Number.isFinite(smoothTotal) ? smoothTotal : 0.0;
  const rate = Math.max(0.05, Number.isFinite(pulseRate) ? pulseRate : 0.1);

  if (norm === 'error') {
    if (prefersReducedMotion) return 0.18 * Math.sin(t * 1.4 * Math.PI * 2);
    const phase = t * Math.max(0.5, rate) * Math.PI * 2;
    return 0.38 * Math.sin(phase) + 0.24 * Math.sin(phase * 2.0 + 0.9) - 0.12;
  }
  if (norm === 'alert') {
    if (prefersReducedMotion) return 0.22 * Math.sin(t * 2.2 * Math.PI * 2);
    const phase = t * Math.max(0.5, rate) * Math.PI * 2;
    return 0.48 * Math.sin(phase) + 0.16 * Math.cos(phase * 1.5);
  }
  if (pulsePattern === 'irregular') {
    const searchPhase = (((t % 1.2) + 1.2) % 1.2) / 1.2;
    const beatAmp = prefersReducedMotion ? 0.55 : 1.4;
    const doubleBeat = searchPhase < 0.12 || (searchPhase > 0.18 && searchPhase < 0.30) ? beatAmp : 0.0;
    const noise =
      Math.sin(t * 3.3 * Math.PI * 2) *
      Math.sin(t * 2.7 * Math.PI * 2) *
      (prefersReducedMotion ? 0.18 : 0.4);
    return noise + doubleBeat;
  }
  if (pulsePattern === 'audio_reactive') {
    return bass * 1.2 + mid * 0.7 + total * 0.5;
  }
  if (norm === 'listening') {
    const micBurst = 0.9 * bass + 0.6 * mid + 0.6 * total;
    return Math.sin(t * Math.PI * 2 * rate) * 0.20 + micBurst;
  }
  const idleMicBoost = 0.9 * bass + 0.6 * mid + 0.7 * total;
  return Math.sin(t * Math.PI * 2 * rate) * 0.22 + idleMicBoost;
}

export function computeConduitRunnerProgress(
  state: string,
  pulsePattern: PulsePattern,
  runnerSpeed: number,
  elapsedTime: number,
  runnerIndex: number,
  smoothMid: number,
  prefersReducedMotion: boolean
): number {
  const norm = (state || 'idle').toLowerCase();
  const t = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
  const idx = Number.isFinite(runnerIndex) ? runnerIndex : 0;
  const offset = ((idx % 3) + 3) % 3 * 0.33;
  const spd = Math.max(0.0, Number.isFinite(runnerSpeed) ? runnerSpeed : 0.25);

  if (norm === 'error') {
    if (prefersReducedMotion) {
      return 0.08 + 0.04 * (0.5 + 0.5 * Math.sin(t * 1.4 + idx * 1.047));
    }
    const waveA = 0.5 + 0.5 * Math.sin(t * 2.8 + idx * 1.047);
    const waveB = 0.65 + 0.35 * Math.cos(t * 1.4 + idx);
    return 0.04 + 0.18 * waveA * waveB;
  }
  if (norm === 'alert') {
    const mod = prefersReducedMotion ? 0.0 : Math.sin(t * 3.2 + idx) * 0.05;
    const raw = (t * spd + mod + offset) % 1.0;
    return raw < 0 ? raw + 1.0 : raw;
  }
  if (norm === 'listening') {
    const raw = (t * spd + offset) % 1.0;
    return 1.0 - (raw < 0 ? raw + 1.0 : raw);
  }
  if (pulsePattern === 'irregular') {
    const raw = (t * spd + offset) % 1.0;
    return raw < 0 ? raw + 1.0 : raw;
  }
  if (pulsePattern === 'audio_reactive') {
    const mid = Math.max(0.0, Number.isFinite(smoothMid) ? smoothMid : 0.0);
    const raw = (t * (spd + mid * 2.5) + offset) % 1.0;
    return raw < 0 ? raw + 1.0 : raw;
  }
  const raw = (t * spd + offset) % 1.0;
  return raw < 0 ? raw + 1.0 : raw;
}
