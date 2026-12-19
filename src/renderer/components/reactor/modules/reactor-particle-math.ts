import * as THREE from 'three';
import type {
  ParticleFlowFrameInput,
  ParticleLayerActiveCounts,
} from './reactor-particle-flow';

export const R_SQ_CAPTURE_MIN = 1.42 * 1.42;
export const R_SQ_CAPTURE_MAX = 1.68 * 1.68;
export const R_SQ_STREAM_FADE_START = 6.2 * 6.2;
export const R_SQ_STREAM_FADE_END = 7.2 * 7.2;
export const R_SQ_STREAM_MAX_LISTEN = 7.6 * 7.6;
export const R_SQ_STREAM_MAX_SPEAK = 6.8 * 6.8;
export const R_SQ_SPARK_FADE_START = 3.65 * 3.65;
export const R_SQ_SPARK_MAX = 4.25 * 4.25;

export const PARTICLE_MATERIAL_EPS = 1e-4;

/**
 * Exact algebraic identity for sin(3 * atan2(py, px)) given unit vector (rx, ry):
 * sin(3θ) = 3 * cos²(θ) * sin(θ) - sin³(θ) = ry * (3 * rx² - ry²).
 */
export function sinTripleAngle(rx: number, ry: number): number {
  return ry * (3.0 * rx * rx - ry * ry);
}

export function writePointsMaterialProps(
  sys: THREE.Points,
  nextSize: number,
  nextOpacity: number
): void {
  if (!(sys.material instanceof THREE.PointsMaterial)) return;
  if (Math.abs(sys.material.size - nextSize) > PARTICLE_MATERIAL_EPS) {
    sys.material.size = nextSize;
  }
  if (Math.abs(sys.material.opacity - nextOpacity) > PARTICLE_MATERIAL_EPS) {
    sys.material.opacity = nextOpacity;
  }
}

export interface ParticleFlowInputSnapshot {
  valid: boolean;
  elapsedTime: number;
  state: string;
  voiceState: string;
  smoothTotal: number;
  smoothBass: number;
  smoothMid: number;
  smoothTreble: number;
  particleDensity: number;
  coreCenterX: number;
  coreCenterY: number;
  reducedMotion: boolean;
  accentR: number;
  accentG: number;
  accentB: number;
  particleIntensity: number;
  signatureEmission: number;
  signatureParticleFocus: number;
  stageRings: number;
  useLegacyBudget: boolean;
  acDust: number;
  acBokeh: number;
  acStream: number;
  acSparks: number;
}

export function createParticleFlowSnapshot(): ParticleFlowInputSnapshot {
  return {
    valid: false,
    elapsedTime: 0,
    state: '',
    voiceState: '',
    smoothTotal: 0,
    smoothBass: 0,
    smoothMid: 0,
    smoothTreble: 0,
    particleDensity: 0,
    coreCenterX: 0,
    coreCenterY: 0,
    reducedMotion: false,
    accentR: 0,
    accentG: 0,
    accentB: 0,
    particleIntensity: 0,
    signatureEmission: 0,
    signatureParticleFocus: 0,
    stageRings: 0,
    useLegacyBudget: false,
    acDust: 0,
    acBokeh: 0,
    acStream: 0,
    acSparks: 0,
  };
}

export function matchesParticleFlowSnapshot(
  snap: ParticleFlowInputSnapshot,
  input: ParticleFlowFrameInput,
  ac: ParticleLayerActiveCounts
): boolean {
  if (!snap.valid) return false;
  const env = input.envelope;
  const cc = input.coreCenterWorld;
  const col = input.accentColor;
  return (
    snap.elapsedTime === input.elapsedTime &&
    snap.state === input.state &&
    snap.voiceState === input.voiceState &&
    snap.smoothTotal === env.smoothTotal &&
    snap.smoothBass === env.smoothBass &&
    snap.smoothMid === env.smoothMid &&
    snap.smoothTreble === env.smoothTreble &&
    snap.particleDensity === input.particleDensity &&
    snap.coreCenterX === cc.x &&
    snap.coreCenterY === cc.y &&
    snap.reducedMotion === input.reducedMotion &&
    snap.accentR === col.r &&
    snap.accentG === col.g &&
    snap.accentB === col.b &&
    snap.particleIntensity === input.particleIntensity &&
    snap.signatureEmission === input.signatureEmission &&
    snap.signatureParticleFocus === input.signatureParticleFocus &&
    snap.stageRings === input.stageRings &&
    snap.useLegacyBudget === Boolean(input.useLegacyBudget) &&
    snap.acDust === ac.dust &&
    snap.acBokeh === ac.bokeh &&
    snap.acStream === ac.stream &&
    snap.acSparks === ac.sparks
  );
}

export function captureParticleFlowSnapshot(
  snap: ParticleFlowInputSnapshot,
  input: ParticleFlowFrameInput,
  ac: ParticleLayerActiveCounts
): void {
  const env = input.envelope;
  const cc = input.coreCenterWorld;
  const col = input.accentColor;
  snap.valid = true;
  snap.elapsedTime = input.elapsedTime;
  snap.state = input.state;
  snap.voiceState = input.voiceState;
  snap.smoothTotal = env.smoothTotal;
  snap.smoothBass = env.smoothBass;
  snap.smoothMid = env.smoothMid;
  snap.smoothTreble = env.smoothTreble;
  snap.particleDensity = input.particleDensity;
  snap.coreCenterX = cc.x;
  snap.coreCenterY = cc.y;
  snap.reducedMotion = input.reducedMotion;
  snap.accentR = col.r;
  snap.accentG = col.g;
  snap.accentB = col.b;
  snap.particleIntensity = input.particleIntensity;
  snap.signatureEmission = input.signatureEmission;
  snap.signatureParticleFocus = input.signatureParticleFocus;
  snap.stageRings = input.stageRings;
  snap.useLegacyBudget = Boolean(input.useLegacyBudget);
  snap.acDust = ac.dust;
  snap.acBokeh = ac.bokeh;
  snap.acStream = ac.stream;
  snap.acSparks = ac.sparks;
}
