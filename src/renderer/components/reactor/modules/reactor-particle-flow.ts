import * as THREE from 'three';
import type { ReactorParticles } from './reactor-particles';
import {
  R_SQ_CAPTURE_MAX, R_SQ_CAPTURE_MIN, R_SQ_SPARK_FADE_START, R_SQ_SPARK_MAX,
  R_SQ_STREAM_FADE_START, R_SQ_STREAM_MAX_LISTEN, R_SQ_STREAM_MAX_SPEAK,
  captureParticleFlowSnapshot, createParticleFlowSnapshot,
  matchesParticleFlowSnapshot, sinTripleAngle, writePointsMaterialProps,
} from './reactor-particle-math';

export const PARTICLE_LAYER_CAPACITIES = {
  ambientTotal: 140,
  dust: 116,
  bokeh: 24,
  stream: 210,
  sparks: 100,
  total: 450,
} as const;

export interface ParticleLayerActiveCounts {
  dust: number;
  bokeh: number;
  ambientTotal: number;
  stream: number;
  sparks: number;
  total: number;
  dustActive: number;
  bokehActive: number;
  ambientTotalActive: number;
  streamActive: number;
  sparksActive: number;
  totalActive: number;
}

export interface ParticleFlowEnvelopeInput {
  smoothTotal: number;
  smoothBass: number;
  smoothMid: number;
  smoothTreble: number;
}

export interface ParticleFlowFrameInput {
  elapsedTime: number;
  state: string;
  voiceState: string;
  envelope: ParticleFlowEnvelopeInput;
  particleDensity: number;
  coreCenterWorld: { x: number; y: number };
  reducedMotion: boolean;
  accentColor: THREE.Color;
  particleIntensity: number;
  signatureEmission: number;
  signatureParticleFocus: number;
  stageRings: number;
  useLegacyBudget?: boolean;
}

export interface ParticleFlowFrameResult {
  absorbedEnergy: number;
  activeCounts: ParticleLayerActiveCounts;
}

export interface ReactorParticleFlowController {
  updateFrame: (delta: number, input: ParticleFlowFrameInput) => ParticleFlowFrameResult;
}

function makeCounts(dust: number, bokeh: number, ambientTotal: number, stream: number, sparks: number): ParticleLayerActiveCounts {
  const total = ambientTotal + stream + sparks;
  return {
    dust, bokeh, ambientTotal, stream, sparks, total,
    dustActive: dust, bokehActive: bokeh, ambientTotalActive: ambientTotal,
    streamActive: stream, sparksActive: sparks, totalActive: total,
  };
}

function writeCounts(target: ParticleLayerActiveCounts, dust: number, bokeh: number, ambientTotal: number, stream: number, sparks: number): ParticleLayerActiveCounts {
  const total = ambientTotal + stream + sparks;
  target.dust = target.dustActive = dust;
  target.bokeh = target.bokehActive = bokeh;
  target.ambientTotal = target.ambientTotalActive = ambientTotal;
  target.stream = target.streamActive = stream;
  target.sparks = target.sparksActive = sparks;
  target.total = target.totalActive = total;
  return target;
}

const reusableLayerCounts: ParticleLayerActiveCounts = makeCounts(0, 0, 0, 0, 0);

export function computeParticleLayerCounts(effectiveParticleDensity: number, useLegacyBudget = false, out: ParticleLayerActiveCounts = reusableLayerCounts): ParticleLayerActiveCounts {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(effectiveParticleDensity) ? effectiveParticleDensity : 0));
  if (clamped <= 0) return writeCounts(out, 0, 0, 0, 0, 0);
  const ratio = clamped / 100;
  if (useLegacyBudget) {
    const dust = Math.floor(64 * ratio);
    const stream = Math.floor(24 * ratio);
    return writeCounts(out, dust, 0, dust, stream, 0);
  }
  const ambientTotal = Math.floor(PARTICLE_LAYER_CAPACITIES.ambientTotal * ratio);
  const bokeh = Math.floor(PARTICLE_LAYER_CAPACITIES.bokeh * ratio);
  const dust = ambientTotal - bokeh;
  const stream = Math.floor(PARTICLE_LAYER_CAPACITIES.stream * ratio);
  const sparks = Math.floor(PARTICLE_LAYER_CAPACITIES.sparks * ratio);
  return writeCounts(out, dust, bokeh, ambientTotal, stream, sparks);
}

export function evaluateCaptureFade(rLocal: number): number {
  const t = Math.max(0.0, Math.min(1.0, (rLocal - 1.42) / (1.68 - 1.42)));
  return t * t * (3.0 - 2.0 * t);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0.0, Math.min(1.0, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3.0 - 2.0 * t);
}

const contiguousRangeCache = new WeakMap<THREE.BufferAttribute, { start: number; count: number }>();
function markContiguousUpdate(attr: THREE.BufferAttribute | undefined, activeCount: number): void {
  if (!attr || activeCount <= 0) return;
  const elemCount = Math.min(attr.count * attr.itemSize, activeCount * attr.itemSize);
  let range = contiguousRangeCache.get(attr);
  if (!range) { range = { start: 0, count: elemCount }; contiguousRangeCache.set(attr, range); }
  range.start = 0; range.count = elemCount; attr.clearUpdateRanges(); attr.updateRanges.push(range); attr.needsUpdate = true;
}

function updateAmbientPool(
  sys: THREE.Points | null | undefined, activeCount: number, baseSize: number, sizeBoost: number, baseOpacity: number,
  dt: number, elapsedTime: number, cx: number, cy: number, isListening: boolean, motionScale: number,
  smoothTotal: number, smoothMid: number, smoothTreble: number, stageRings: number, accentColor: THREE.Color, rng: () => number
): void {
  if (!sys || activeCount <= 0) return;
  const posAttr = sys.geometry.attributes.position as THREE.BufferAttribute;
  const colAttr = sys.geometry.attributes.color as THREE.BufferAttribute | undefined;
  const positions = posAttr.array as Float32Array;
  const colors = colAttr ? (colAttr.array as Float32Array) : null;
  const phases = sys.userData.phases as Float32Array | undefined;
  const freqs = sys.userData.freqs as Float32Array | undefined;
  const ambR = accentColor.r * 0.94 + 0.06, ambG = accentColor.g * 0.94 + 0.06, ambB = accentColor.b * 0.94 + 0.06;
  const dtMotion = dt * motionScale;
  const pullNum = (0.14 + smoothTotal * 0.28) * motionScale;
  const swirlNum = (0.12 + smoothMid * 0.18) * motionScale;
  const lumAudio = 0.85 + smoothTotal * 0.25 + smoothTreble * 0.25;
  const t36 = elapsedTime * 0.36;
  const t30 = elapsedTime * 0.30;

  for (let i = 0; i < activeCount; i++) {
    const ix = i * 3;
    const phase = phases ? phases[i] : i * 0.73;
    const freq = freqs ? freqs[i] : 0.45;
    let px = positions[ix], py = positions[ix + 1];
    const relX = px - cx, relY = py - cy;
    if (isListening) {
      const rRel = Math.sqrt(relX * relX + relY * relY) || 2.5;
      const invR = 1.0 / rRel;
      const pull = pullNum * invR;
      const swirl = swirlNum * invR;
      px += (-relX * pull - relY * swirl) * dt;
      py += (-relY * pull + relX * swirl) * dt;
    } else {
      px += Math.sin(t36 + phase) * 0.14 * dtMotion;
      py += (0.08 + Math.cos(t30 + phase) * 0.10) * dtMotion;
    }
    if (py > 8.5) py = -8.4; else if (py < -8.5) py = 8.4;
    if (px > 14.7) px = -14.6; else if (px < -14.7) px = 14.6;
    const dx = px - cx, dy = py - cy;
    const rSq = dx * dx + dy * dy;
    let captureFade = 1.0;
    if (rSq <= R_SQ_CAPTURE_MIN) {
      const ang = rng() * Math.PI * 2;
      const nextR = 6.2 + rng() * 6.5;
      px = cx + Math.cos(ang) * nextR;
      py = cy + Math.sin(ang) * nextR;
    } else if (colors && rSq < R_SQ_CAPTURE_MAX) {
      captureFade = evaluateCaptureFade(Math.sqrt(rSq));
    }
    positions[ix] = px; positions[ix + 1] = py;
    if (colors) {
      const edgeX = Math.max(0.0, Math.min(1.0, (14.75 - Math.abs(px)) / 1.15));
      const edgeY = Math.max(0.0, Math.min(1.0, (8.52 - Math.abs(py)) / 0.85));
      const shimmer = 0.48 + 0.52 * (0.5 + 0.5 * Math.sin(elapsedTime * freq + phase));
      const lum = shimmer * edgeX * edgeY * captureFade * lumAudio;
      colors[ix] = ambR * lum; colors[ix + 1] = ambG * lum; colors[ix + 2] = ambB * lum;
    }
  }
  markContiguousUpdate(posAttr, activeCount);
  markContiguousUpdate(colAttr, activeCount);
  writePointsMaterialProps(sys, baseSize + sizeBoost, Math.min(0.88, baseOpacity * stageRings));
}

export function createReactorParticleFlowController(
  target: ReactorParticles | { particles: ReactorParticles; coreMotesObj?: THREE.Points | null; rng?: () => number },
  options?: { rng?: () => number }
): ReactorParticleFlowController {
  const particles: ReactorParticles = 'particles' in target ? target.particles : target;
  const coreMotesObj = 'particles' in target ? target.coreMotesObj ?? null : null;
  const rng = ('particles' in target ? target.rng : undefined) ?? options?.rng ?? Math.random;
  const reusableResult: ParticleFlowFrameResult = { absorbedEnergy: 0.0, activeCounts: makeCounts(0, 0, 0, 0, 0) };
  const prevSnapshot = createParticleFlowSnapshot();
  let lastAbsorbedEnergy = 0.0;

  const updateFrame = (delta: number, input: ParticleFlowFrameInput): ParticleFlowFrameResult => {
    const dt = Math.min(0.1, Math.max(0.0, delta));
    const {
      elapsedTime, state, voiceState, envelope, particleDensity, coreCenterWorld,
      reducedMotion, accentColor, particleIntensity, signatureEmission, signatureParticleFocus, stageRings, useLegacyBudget,
    } = input;

    const ac = reusableResult.activeCounts;
    const rawCounts =
      particles && typeof particles.applyParticleDensity === 'function'
        ? particles.applyParticleDensity(particleDensity, Boolean(useLegacyBudget))
        : computeParticleLayerCounts(particleDensity, Boolean(useLegacyBudget), ac);

    if (rawCounts !== ac) {
      const dust = rawCounts.dustActive ?? 0;
      const bokeh = rawCounts.bokehActive ?? 0;
      const ambientTotal = rawCounts.ambientTotalActive ?? dust + bokeh;
      const stream = rawCounts.streamActive ?? 0;
      const sparks = rawCounts.sparksActive ?? 0;
      writeCounts(ac, dust, bokeh, ambientTotal, stream, sparks);
    }
    reusableResult.absorbedEnergy = 0.0;

    if (coreMotesObj) {
      coreMotesObj.visible = ac.total > 0 && stageRings > 0.001;
      if (coreMotesObj.material instanceof THREE.PointsMaterial) coreMotesObj.material.color.copy(accentColor);
    }
    if (!particles || ac.total <= 0 || stageRings <= 0.001) return reusableResult;

    const { smoothTotal, smoothBass, smoothMid, smoothTreble } = envelope;
    const isListening = state === 'listening' || voiceState === 'LISTENING' || voiceState === 'TRIGGERED';
    const listeningSizeMult = isListening ? 0.90 : 1.0;
    const skipUploads = dt === 0 && matchesParticleFlowSnapshot(prevSnapshot, input, ac);
    if (skipUploads) {
      if (particles.sparksSystem && ac.stream > 0) writePointsMaterialProps(particles.sparksSystem, (0.38 + smoothBass * 0.12) * listeningSizeMult, Math.min(0.96, (0.82 + smoothTotal * 0.14) * stageRings));
      if (particles.energySparksSystem && ac.sparks > 0) writePointsMaterialProps(particles.energySparksSystem, 0.24 + smoothTreble * 0.11, Math.min(0.95, (0.76 + smoothTreble * 0.20) * stageRings));
      if (particles.dustParticles && ac.dust > 0) writePointsMaterialProps(particles.dustParticles, (0.26 + smoothTreble * 0.05) * listeningSizeMult, Math.min(0.88, (0.72 + smoothTotal * 0.12) * stageRings));
      if (particles.bokehSystem && ac.bokeh > 0) writePointsMaterialProps(particles.bokehSystem, (0.76 + smoothBass * 0.14) * listeningSizeMult, Math.min(0.88, (0.42 + smoothBass * 0.10) * stageRings));
      reusableResult.absorbedEnergy = lastAbsorbedEnergy;
      return reusableResult;
    }
    const isProcessing = state === 'processing';
    const isSpeaking = state === 'speaking';
    const isAlert = state === 'alert' || state === 'error';
    const motionScale = reducedMotion ? 0.28 : 1.0;
    let absorbedCount = 0;

    // LAYER 2: MAGNETIC STREAM (210 particles in reactorGroup local space)
    const streamSys = particles.sparksSystem;
    if (streamSys && ac.stream > 0) {
      const posAttr = streamSys.geometry.attributes.position as THREE.BufferAttribute;
      const colAttr = streamSys.geometry.attributes.color as THREE.BufferAttribute | undefined;
      const positions = posAttr.array as Float32Array;
      const colors = colAttr ? (colAttr.array as Float32Array) : null;
      const phases = streamSys.userData.phases as Float32Array | undefined;
      const freqs = streamSys.userData.freqs as Float32Array | undefined;
      const baseR = accentColor.r * 0.96 + 0.04;
      const baseG = accentColor.g * 0.96 + 0.04;
      const baseB = accentColor.b * 0.96 + 0.04;

      const dtMotion = dt * motionScale;
      const streamLumAudio = 0.78 + smoothTotal * 0.52 + smoothBass * 0.42 + smoothMid * 0.32;
      const listenPullBase = (0.64 + smoothTotal * 1.48 + smoothBass * 0.58) * motionScale;
      const listenSwirlBase = 0.48 + smoothMid * 0.88 + smoothTotal * 0.25;
      const listenHeatAudio = 0.45 + smoothTotal * 0.65;
      const procSwirl = (1.15 + smoothTotal * 0.75 + smoothMid * 0.55) * motionScale;
      const speakOutBase = (0.58 + smoothBass * 1.55 + smoothMid * 0.85 + smoothTotal * 0.45) * motionScale;
      const speakSwirl = (0.24 + smoothMid * 0.36) * motionScale;

      for (let i = 0; i < ac.stream; i++) {
        const ix = i * 3;
        const phase = phases ? phases[i] : i * 1.13;
        const freq = freqs ? freqs[i] : 0.72;
        let px = positions[ix], py = positions[ix + 1], pz = positions[ix + 2];
        let rDist = Math.sqrt(px * px + py * py) || 5.8;
        const invR = 1.0 / rDist;
        const rx = px * invR, ry = py * invR;

        if (isListening) {
          const pull = listenPullBase * (0.75 + 1.35 / Math.max(rDist, 1.35));
          const swirl = (listenSwirlBase * Math.pow(2.4 / Math.max(rDist, 1.4), 0.65) + sinTripleAngle(rx, ry) * 0.22) * motionScale;
          px += (-rx * pull - ry * swirl) * dt;
          py += (-ry * pull + rx * swirl) * dt;
          pz += (-pz * 0.85 + Math.sin(elapsedTime * 1.8 + phase) * 0.06) * dtMotion;
          const rSqL = px * px + py * py;
          if (rSqL <= R_SQ_CAPTURE_MIN || rSqL > R_SQ_STREAM_MAX_LISTEN) {
            if (rSqL <= R_SQ_CAPTURE_MIN) absorbedCount++;
            const ang = -Math.PI / 2 + ((i % 3) * Math.PI * 2) / 3 + (rng() - 0.5) * 1.55;
            rDist = 5.6 + rng() * 1.6;
            px = Math.cos(ang) * rDist; py = Math.sin(ang) * rDist; pz = (rng() - 0.5) * 0.65;
          } else {
            rDist = (colors && (rSqL < 21.3444 || rSqL > R_SQ_STREAM_FADE_START)) ? Math.sqrt(rSqL) : 5.0;
          }
        } else if (isProcessing) {
          const radial = (1.85 + ((i % 14) / 14) * 3.15 - rDist) * 1.45 * motionScale;
          px += (rx * radial - ry * procSwirl) * dt;
          py += (ry * radial + rx * procSwirl) * dt;
          pz += Math.sin(elapsedTime * 2.6 + phase) * 0.08 * dtMotion;
          const rSqP = px * px + py * py;
          if (rSqP <= R_SQ_CAPTURE_MIN) { const a = rng() * Math.PI * 2; rDist = 5.6 + rng() * 1.5; px = Math.cos(a) * rDist; py = Math.sin(a) * rDist; }
          else rDist = (colors && (rSqP < R_SQ_CAPTURE_MAX || rSqP > R_SQ_STREAM_FADE_START)) ? Math.sqrt(rSqP) : 3.5;
        } else if (isSpeaking) {
          const out = speakOutBase * Math.max(0.35, Math.min(1.35, 3.8 * invR));
          px += (rx * out - ry * speakSwirl) * dt;
          py += (ry * out + rx * speakSwirl) * dt;
          pz += Math.cos(elapsedTime * 2.2 + phase) * 0.07 * dtMotion;
          const rSqS = px * px + py * py;
          if (rSqS > R_SQ_STREAM_MAX_SPEAK || rSqS <= R_SQ_CAPTURE_MIN) {
            const ang = -Math.PI / 2 + ((i % 3) * Math.PI * 2) / 3 + (rng() - 0.5) * 1.35;
            rDist = 1.68 + rng() * 0.55; px = Math.cos(ang) * rDist; py = Math.sin(ang) * rDist;
          } else {
            rDist = (colors && (rSqS < R_SQ_CAPTURE_MAX || rSqS > R_SQ_STREAM_FADE_START)) ? Math.sqrt(rSqS) : 3.5;
          }
        } else if (isAlert) {
          const tr = Math.sin(elapsedTime * 11.0 + phase) * 0.85 * motionScale;
          const tt = Math.cos(elapsedTime * 13.0 + i * 1.3) * 1.15 * motionScale;
          px += (rx * tr - ry * tt) * dt; py += (ry * tr + rx * tt) * dt;
          const rSqA = px * px + py * py;
          if (rSqA <= R_SQ_CAPTURE_MIN) { const a = rng() * Math.PI * 2; rDist = 5.6 + rng() * 1.5; px = Math.cos(a) * rDist; py = Math.sin(a) * rDist; }
          else rDist = (colors && (rSqA < R_SQ_CAPTURE_MAX || rSqA > R_SQ_STREAM_FADE_START)) ? Math.sqrt(rSqA) : 3.5;
        } else {
          const radial = (1.95 + ((i % 18) / 18) * 4.45 - rDist) * 0.06 * motionScale;
          const orbit = (0.18 + 0.14 * Math.sin(phase)) * motionScale;
          px += (rx * radial - ry * orbit) * dt; py += (ry * radial + rx * orbit) * dt;
          pz += Math.sin(elapsedTime * 0.55 + phase) * 0.04 * dtMotion;
          const rSqI = px * px + py * py;
          if (rSqI <= R_SQ_CAPTURE_MIN) { const a = rng() * Math.PI * 2; rDist = 5.6 + rng() * 1.5; px = Math.cos(a) * rDist; py = Math.sin(a) * rDist; }
          else rDist = (colors && (rSqI < R_SQ_CAPTURE_MAX || rSqI > R_SQ_STREAM_FADE_START)) ? Math.sqrt(rSqI) : 3.5;
        }
        positions[ix] = px; positions[ix + 1] = py; positions[ix + 2] = pz;

        if (colors) {
          const fade = evaluateCaptureFade(rDist) * (1.0 - smoothstep(6.2, 7.2, rDist));
          const wave = 0.5 + 0.5 * Math.sin(elapsedTime * freq + phase);
          const heat = isListening ? 1.0 + (1.0 - Math.min(1.0, (rDist - 1.42) / 3.2)) * listenHeatAudio : 1.0;
          const lum = fade * (0.55 + wave * 0.75) * heat * streamLumAudio;
          const capShift = isListening ? smoothstep(2.8, 1.52, rDist) * 0.28 : 0.0;
          colors[ix] = (baseR + (1.0 - baseR) * capShift) * lum;
          colors[ix + 1] = (baseG + (0.68 - baseG) * capShift) * lum;
          colors[ix + 2] = (baseB + (0.35 - baseB) * capShift) * lum;
        }
      }
      markContiguousUpdate(posAttr, ac.stream);
      markContiguousUpdate(colAttr, ac.stream);
      writePointsMaterialProps(streamSys, (0.38 + smoothBass * 0.12) * listeningSizeMult, Math.min(0.96, (0.82 + smoothTotal * 0.14) * stageRings));
    }

    // LAYER 3: HIGH-ENERGY CORE / CHANNEL SPARKS (100 particles in reactorGroup)
    const sparksSys = particles.energySparksSystem;
    if (sparksSys && ac.sparks > 0) {
      const posAttr = sparksSys.geometry.attributes.position as THREE.BufferAttribute;
      const colAttr = sparksSys.geometry.attributes.color as THREE.BufferAttribute | undefined;
      const positions = posAttr.array as Float32Array;
      const colors = colAttr ? (colAttr.array as Float32Array) : null;
      const phases = sparksSys.userData.phases as Float32Array | undefined;
      const actMult = (0.85 + smoothTreble * 1.85 + smoothMid * 1.10 + smoothTotal * 0.75) * Math.max(0.35, particleIntensity * signatureEmission * signatureParticleFocus) * motionScale;
      const hotR = Math.min(1.0, accentColor.r * 0.85 + 0.15), hotG = Math.min(1.0, accentColor.g * 0.75 + 0.22), hotB = Math.min(1.0, accentColor.b * 0.75 + 0.12);
      const rSpdBase = (0.55 + smoothTreble * 1.35 + smoothMid * 0.75) * actMult;
      const tSpd = (0.85 + smoothTreble * 1.25) * actMult;
      const dtMotion = dt * motionScale;
      const sparkLumAudio = 0.72 + smoothTreble * 1.15 + smoothMid * 0.55;
      for (let i = 0; i < ac.sparks; i++) {
        const ix = i * 3, phase = phases ? phases[i] : i * 0.91;
        let px = positions[ix], py = positions[ix + 1], pz = positions[ix + 2];
        let rDist = Math.sqrt(px * px + py * py) || 1.8;
        const invR = 1.0 / rDist, rx = px * invR, ry = py * invR;
        const rDir = isListening ? -1.0 : isSpeaking ? 1.15 : 0.35 * Math.sin(elapsedTime * 2.4 + phase);
        const rSpd = rSpdBase * rDir;
        px += (rx * rSpd - ry * tSpd) * dt; py += (ry * rSpd + rx * tSpd) * dt;
        pz += Math.sin(elapsedTime * 6.0 + phase) * 0.12 * dtMotion;
        const rSqK = px * px + py * py;
        if (rSqK <= R_SQ_CAPTURE_MIN || rSqK > R_SQ_SPARK_MAX) {
          if (isListening && rSqK <= R_SQ_CAPTURE_MIN) absorbedCount++;
          const ang = -Math.PI / 2 + ((i % 3) * Math.PI * 2) / 3 + (rng() - 0.5) * 0.52;
          rDist = isListening ? 3.2 + rng() * 0.95 : 1.68 + rng() * 1.85;
          px = Math.cos(ang) * rDist; py = Math.sin(ang) * rDist; pz = -0.12 + rng() * 0.36;
        } else {
          rDist = (colors && (rSqK < R_SQ_CAPTURE_MAX || rSqK > R_SQ_SPARK_FADE_START)) ? Math.sqrt(rSqK) : 2.5;
        }
        positions[ix] = px; positions[ix + 1] = py; positions[ix + 2] = pz;
        if (colors) {
          const lum = evaluateCaptureFade(rDist) * (1.0 - smoothstep(3.65, 4.25, rDist)) * (0.55 + 0.45 * Math.sin(elapsedTime * 9.5 + phase)) * sparkLumAudio;
          colors[ix] = hotR * lum; colors[ix + 1] = hotG * lum; colors[ix + 2] = hotB * lum;
        }
      }
      markContiguousUpdate(posAttr, ac.sparks); markContiguousUpdate(colAttr, ac.sparks);
      writePointsMaterialProps(sparksSys, 0.24 + smoothTreble * 0.11, Math.min(0.95, (0.76 + smoothTreble * 0.20) * stageRings));
    }

    // LAYER 1: AMBIENT SPATIAL DUST (116 dust + 24 bokeh = 140 in scene space)
    const cx = coreCenterWorld.x, cy = coreCenterWorld.y;
    updateAmbientPool(particles.dustParticles, ac.dust, 0.26 * listeningSizeMult, (smoothTreble * 0.05) * listeningSizeMult, 0.72 + smoothTotal * 0.12, dt, elapsedTime, cx, cy, isListening, motionScale, smoothTotal, smoothMid, smoothTreble, stageRings, accentColor, rng);
    updateAmbientPool(particles.bokehSystem, ac.bokeh, 0.76 * listeningSizeMult, (smoothBass * 0.14) * listeningSizeMult, 0.42 + smoothBass * 0.10, dt, elapsedTime, cx, cy, isListening, motionScale, smoothTotal, smoothMid, smoothTreble, stageRings, accentColor, rng);
    const baselineFlux = isListening ? 0.16 + smoothTotal * 0.48 + smoothBass * 0.24 : 0.0;
    lastAbsorbedEnergy = Math.min(1.0, baselineFlux + Math.min(1.0, absorbedCount * 0.18));
    reusableResult.absorbedEnergy = lastAbsorbedEnergy;
    captureParticleFlowSnapshot(prevSnapshot, input, ac);
    return reusableResult;
  };
  return { updateFrame };
}
