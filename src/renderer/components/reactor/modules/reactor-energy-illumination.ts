import * as THREE from 'three';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorPostFX } from './reactor-postfx';
import type { ZoneFocusMultipliers } from './reactor-signatures';
import { exponentialSmooth } from '../reactorMetrics';
import {
  mapBaseBloomStrength,
  mapBloomRadius,
  mapBloomThreshold,
} from './reactor-postfx-shaders';
import {
  updateCoreVolumetricRays,
  type VolumetricRaysUpdateParams,
} from './reactor-volumetric-rays';
import type { CorePlasmaDynamicEnergyInput } from './reactor-core-plasma';
import { CORE_SPILL_WARM_TINT_FACTOR, CORE_SPILL_WARM_TINT_HEX, isLightingGroupEnabled, type ReactorRgbColor } from './reactor-lighting-diag-override';

export interface RawAudioTargets {
  bassTarget: number;
  midTarget: number;
  trebleTarget: number;
  currentAudioTarget: number;
}

export interface AudioEnvelopeState {
  smoothTotal: number;
  smoothBass: number;
  smoothMid: number;
  smoothTreble: number;
  coreEnergyReservoir: number;
}

export interface EnergyIlluminationSceneRefs {
  coreSpillLight: THREE.PointLight | null;
  vertexLights: THREE.PointLight[];
  outerClampLights: THREE.PointLight[];
  volumetricRaysMesh: THREE.Mesh | null;
}

export interface EnergyIlluminationFrameInput {
  elapsedTime: number;
  state: string;
  envelope: AudioEnvelopeState;
  absorbedEnergy: number;
  effectiveConfig?: GraphicsConfig;
  isGlowActive: boolean;
  masterGlow: number;
  stageCenter: number;
  stageTrench: number;
  stageRings: number;
  stageOuter: number;
  coreIntensity: number;
  bloomStrengthVisual: number;
  glowIntensity: number;
  coreJitter: number;
  zoneFocus: ZoneFocusMultipliers;
  manualPulseValue: number;
  ramPulseMult: number;
  reducedMotion: boolean;
  enablePerimeterLightOverride?: boolean;
  freezeReservoir?: boolean;
  lightColorOverride?: ReactorRgbColor;
}

export interface ReactorEnergyIlluminationController {
  stepAudioEnvelope: (
    delta: number,
    rawTargets: RawAudioTargets | null | undefined,
    isAudioReactive?: boolean
  ) => AudioEnvelopeState;
  updateEnergy: (delta: number, input: EnergyIlluminationFrameInput) => void;
  getEnvelopeState: () => AudioEnvelopeState;
}

const NOISE_FLOOR = 0.025;
const AUDIO_ATTACK_RATE = 16.6;
const AUDIO_RELEASE_RATE = 4.0;
const RESERVOIR_CHARGE_RATE = 9.5;
const RESERVOIR_DECAY_RATE = 2.4;
const LIGHT_INTENSITY_EPS = 1e-4;
const BLOOM_EPS = 1e-4;

function gateNoiseFloor(rawVal: unknown): number {
  const v = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0.0;
  return v <= NOISE_FLOOR ? 0.0 : Math.min(1.0, (v - NOISE_FLOOR) / (1.0 - NOISE_FLOOR));
}

function smoothBand(prev: number, target: number, dt: number): number {
  const rate = target > prev ? AUDIO_ATTACK_RATE : AUDIO_RELEASE_RATE;
  return exponentialSmooth(prev, target, rate, dt) || 0.0;
}

function pickBandDriver(idx: number, smoothBass: number, smoothMid: number, smoothTreble: number): number {
  const slot = idx % 3;
  return slot === 0 ? smoothBass : slot === 1 ? smoothMid : smoothTreble;
}

function updatePointLight(
  light: THREE.Light | null | undefined,
  tierEnabled: boolean,
  glowActive: boolean,
  color: THREE.Color,
  targetIntensity: number,
  lerpAlpha: number
): void {
  if (!light) return;
  const shouldBeVisible = tierEnabled && glowActive;
  if (light.visible !== shouldBeVisible) light.visible = shouldBeVisible;
  if (!shouldBeVisible) {
    if (light.intensity !== 0.0) light.intensity = 0.0;
    return;
  }
  if (light.color.r !== color.r || light.color.g !== color.g || light.color.b !== color.b) {
    light.color.copy(color);
  }
  const nextIntensity = light.intensity + (targetIntensity - light.intensity) * lerpAlpha;
  if (Math.abs(targetIntensity) <= LIGHT_INTENSITY_EPS && Math.abs(nextIntensity) <= LIGHT_INTENSITY_EPS) {
    if (light.intensity !== 0.0) light.intensity = 0.0;
  } else if (Math.abs(targetIntensity - light.intensity) > LIGHT_INTENSITY_EPS) {
    light.intensity = nextIntensity;
  }
}

export function createReactorEnergyIlluminationController(params: {
  materials: ReactorMaterials;
  lighting: ReactorLighting;
  postfx: ReactorPostFX;
  sceneRefs?: EnergyIlluminationSceneRefs;
  coreSpillLight?: THREE.PointLight | null;
  volumetricRaysMesh?: THREE.Mesh | null;
  vertexLights?: THREE.PointLight[];
  outerClampLights?: THREE.PointLight[];
}): ReactorEnergyIlluminationController {
  const { materials, lighting, postfx } = params;
  const sceneRefs: EnergyIlluminationSceneRefs = params.sceneRefs ?? {
    coreSpillLight: params.coreSpillLight ?? null,
    volumetricRaysMesh: params.volumetricRaysMesh ?? null,
    vertexLights: params.vertexLights ?? [],
    outerClampLights: params.outerClampLights ?? [],
  };

  const envelopeState: AudioEnvelopeState = {
    smoothTotal: 0.0,
    smoothBass: 0.0,
    smoothMid: 0.0,
    smoothTreble: 0.0,
    coreEnergyReservoir: 0.0,
  };

  const warmSpillTint = new THREE.Color(CORE_SPILL_WARM_TINT_HEX);
  const spillColorWork = new THREE.Color();
  const frozenLightColorWork = new THREE.Color();
  let lastSpillR = Number.NaN;
  let lastSpillG = Number.NaN;
  let lastSpillB = Number.NaN;

  const reusablePlasmaEnergyInput: CorePlasmaDynamicEnergyInput = {
    time: 0.0,
    audioLevel: 0.0,
    emissiveGain: 0.0,
    hotGain: 0.0,
    envelopeGain: 0.0,
    vortexGain: 0.0,
  };

  const reusableVolumetricRaysParams: VolumetricRaysUpdateParams = {
    enabled: false,
    color: materials.currentColor,
    intensity: 0.0,
    time: 0.0,
    midLevel: 0.0,
  };

  const stepAudioEnvelope = (
    delta: number,
    rawTargets: RawAudioTargets | null | undefined,
    isAudioReactive = true
  ): AudioEnvelopeState => {
    const dt = Math.min(0.1, Math.max(0.0, delta));
    const bRaw = isAudioReactive ? gateNoiseFloor(rawTargets?.bassTarget) : 0.0;
    const mRaw = isAudioReactive ? gateNoiseFloor(rawTargets?.midTarget) : 0.0;
    const tRaw = isAudioReactive ? gateNoiseFloor(rawTargets?.trebleTarget) : 0.0;
    const totRaw = isAudioReactive ? gateNoiseFloor(rawTargets?.currentAudioTarget) : 0.0;

    envelopeState.smoothBass = smoothBand(envelopeState.smoothBass, bRaw, dt);
    envelopeState.smoothMid = smoothBand(envelopeState.smoothMid, mRaw, dt);
    envelopeState.smoothTreble = smoothBand(envelopeState.smoothTreble, tRaw, dt);
    envelopeState.smoothTotal = smoothBand(envelopeState.smoothTotal, totRaw, dt);
    return envelopeState;
  };

  const updateEnergy = (delta: number, input: EnergyIlluminationFrameInput): void => {
    const dt = Math.min(0.1, Math.max(0.0, delta));
    const {
      elapsedTime,
      state,
      envelope,
      absorbedEnergy,
      effectiveConfig: gfx,
      isGlowActive,
      masterGlow,
      stageCenter,
      stageTrench,
      stageRings,
      stageOuter,
      coreIntensity,
      bloomStrengthVisual,
      glowIntensity,
      coreJitter,
      zoneFocus,
      manualPulseValue,
      ramPulseMult,
      reducedMotion,
      enablePerimeterLightOverride,
    } = input;

    const { smoothTotal, smoothBass, smoothMid, smoothTreble } = envelope;
    const colorOv = input.lightColorOverride;
    const activeColor = colorOv ? frozenLightColorWork.setRGB(colorOv.r, colorOv.g, colorOv.b) : materials.currentColor;
    const diagOv = lighting.getDiagnosticLightingOverride?.() ?? null;

    // 1. Core Energy Reservoir (voice envelope + absorbed magnetic particles)
    const absorbedClamped = Math.max(0, Math.min(1, absorbedEnergy));
    const reservoirTarget = isGlowActive ? Math.min(1.0, smoothTotal * 0.55 + smoothBass * 0.25 + absorbedClamped * 0.45 + manualPulseValue * 0.35) : 0.0;
    const prevRes = envelope.coreEnergyReservoir || 0.0;
    const reservoir = input.freezeReservoir ? prevRes : (exponentialSmooth(prevRes, reservoirTarget, reservoirTarget > prevRes ? RESERVOIR_CHARGE_RATE : RESERVOIR_DECAY_RATE, dt) || 0.0);
    if (!input.freezeReservoir) envelope.coreEnergyReservoir = reservoir;

    // 2. Central Plasma Dynamic Shader Uniforms (Level A > Level B hierarchy)
    const isCinePlasma =
      gfx?.glslPlasmaShader !== false && (gfx?.dynamicPointLights === 'full' || gfx?.pmremQuality === 'high');
    if (typeof materials.updateCorePlasmaEnergy === 'function') {
      reusablePlasmaEnergyInput.time = elapsedTime;
      reusablePlasmaEnergyInput.audioLevel = smoothTotal;
      reusablePlasmaEnergyInput.emissiveGain = isGlowActive
        ? Math.min(2.25, ((isCinePlasma ? 1.82 : 1.56) + reservoir * 0.34 + smoothBass * 0.22 + coreIntensity * 0.14) * stageCenter)
        : 0.0;
      reusablePlasmaEnergyInput.hotGain = isGlowActive
        ? Math.min(1.75, ((isCinePlasma ? 1.32 : 1.22) + smoothBass * 0.26 + reservoir * 0.20 + manualPulseValue * 0.15) * stageCenter)
        : 0.0;
      reusablePlasmaEnergyInput.envelopeGain = isGlowActive
        ? Math.min(1.62, ((isCinePlasma ? 1.24 : 1.08) + reservoir * 0.24 + smoothTotal * 0.22) * stageCenter)
        : 0.0;
      reusablePlasmaEnergyInput.vortexGain = isGlowActive
        ? Math.min(1.52, ((isCinePlasma ? 1.12 : 0.98) + smoothTreble * 0.28 + smoothMid * 0.18 + reservoir * 0.16) * stageTrench)
        : 0.0;
      materials.updateCorePlasmaEnergy(reusablePlasmaEnergyInput);
    }

    // 3. Coordinated Dynamic Reactor Illumination across Eco / Balanced / Cinematic
    const lightTier = gfx?.dynamicPointLights ?? 'standard';
    const isEco = lightTier === 'eco';
    const isFull = lightTier === 'full';
    const lerpAlpha = Math.min(1.0, dt * 12.0 || 0.22);

    const maxCore = isEco ? 1.28 : isFull ? 2.55 : 2.20;
    const baseCore = isEco ? 0.82 : isFull ? 1.62 : 1.38;
    const targetCore = Math.min(
      maxCore,
      (baseCore + reservoir * 0.42 + smoothBass * 0.34 + smoothTotal * 0.24 + coreIntensity * 0.20) * stageCenter
    );
    updatePointLight(lighting.coreLight, isLightingGroupEnabled(diagOv, 'coreLight'), isGlowActive, activeColor, targetCore, lerpAlpha);

    const spillTierEnabled = !isEco && gfx?.glslPlasmaShader !== false && isLightingGroupEnabled(diagOv, 'coreSpillLight');
    if (activeColor.r !== lastSpillR || activeColor.g !== lastSpillG || activeColor.b !== lastSpillB) {
      spillColorWork.copy(activeColor).lerp(warmSpillTint, CORE_SPILL_WARM_TINT_FACTOR);
      lastSpillR = activeColor.r;
      lastSpillG = activeColor.g;
      lastSpillB = activeColor.b;
    }
    const isCineSpill = isFull || gfx?.pmremQuality === 'high';
    const targetSpill = Math.min(
      isCineSpill ? 3.25 : 2.60,
      ((isCineSpill ? 2.05 : 1.62) + coreIntensity * 0.38 + reservoir * 0.48 + smoothBass * 0.34 + smoothTotal * 0.26) * stageCenter
    );
    updatePointLight(sceneRefs.coreSpillLight, spillTierEnabled, isGlowActive, spillColorWork, targetSpill, lerpAlpha);

    const targetChamber = Math.min(
      isFull ? 2.35 : 1.98,
      ((isFull ? 1.42 : 1.18) + reservoir * 0.36 + smoothMid * 0.32 + smoothBass * 0.24) * stageTrench
    );
    updatePointLight(lighting.innerChamberLight, !isEco && isLightingGroupEnabled(diagOv, 'innerChamberLight'), isGlowActive, activeColor, targetChamber, lerpAlpha);

    const targetRim = Math.min(
      isFull ? 1.28 : 1.10,
      ((isFull ? 0.74 : 0.64) + smoothBass * 0.34 + reservoir * 0.18) * stageRings
    );
    updatePointLight(lighting.rimLight, !isEco && isLightingGroupEnabled(diagOv, 'rimLight'), isGlowActive, activeColor, targetRim, lerpAlpha);

    const showStandardLights = diagOv !== null ? !isEco : (enablePerimeterLightOverride !== undefined ? enablePerimeterLightOverride : !isEco);
    const trenchFocus = Math.max(0.45, zoneFocus?.trench ?? 0.72);
    const trenchEnabled = showStandardLights && isLightingGroupEnabled(diagOv, 'trenchLights');
    const trenchRectEnabled = isFull && lighting.isTrenchRectLightsAllowed() && isLightingGroupEnabled(diagOv, 'trenchRectLights');
    const vertexEnabled = showStandardLights && isLightingGroupEnabled(diagOv, 'vertexLights');
    const clampEnabled = showStandardLights && isLightingGroupEnabled(diagOv, 'outerClampLights');

    const trenchLights = lighting.trenchLights;
    if (trenchLights) {
      for (let idx = 0; idx < trenchLights.length; idx++) {
        const bandVal = pickBandDriver(idx, smoothBass, smoothMid, smoothTreble) || 0.0;
        const targetTrench = Math.min(isFull ? 2.15 : 1.65, ((isFull ? 1.16 : 0.86) + bandVal * 0.50 + reservoir * 0.32 + smoothTotal * 0.22) * (0.75 + 0.25 * trenchFocus) * stageTrench);
        updatePointLight(trenchLights[idx], trenchEnabled, isGlowActive, activeColor, targetTrench, lerpAlpha);
      }
    }

    const trenchRectLights = lighting.trenchRectLights;
    if (trenchRectLights) {
      for (let idx = 0; idx < trenchRectLights.length; idx++) {
        const bandVal = pickBandDriver(idx, smoothBass, smoothMid, smoothTreble) || 0.0;
        const targetRect = Math.min(3.15, (1.68 + bandVal * 0.82 + reservoir * 0.46 + smoothTotal * 0.30) * stageTrench);
        updatePointLight(trenchRectLights[idx], trenchRectEnabled, isGlowActive, activeColor, targetRect, lerpAlpha);
      }
    }

    const glowFactor = stageOuter * Math.max(0.65, glowIntensity);
    for (let i = 0; i < 3; i++) {
      const targetV = Math.min(isFull ? 1.50 : 1.15, ((isFull ? 0.74 : 0.54) + smoothMid * 0.38 + reservoir * 0.28 + coreIntensity * 0.18) * glowFactor);
      updatePointLight(sceneRefs.vertexLights[i], vertexEnabled, isGlowActive, activeColor, targetV, lerpAlpha);
      const targetC = Math.min(isFull ? 1.45 : 1.05, ((isFull ? 0.70 : 0.48) + smoothTreble * 0.36 + smoothBass * 0.26 + reservoir * 0.24 + coreIntensity * 0.16) * glowFactor);
      updatePointLight(sceneRefs.outerClampLights[i], clampEnabled, isGlowActive, activeColor, targetC, lerpAlpha);
    }

    // 4. Localized Aperture Volumetric Rays
    const raysEnabled = Boolean(gfx?.volumetricRays) && isGlowActive;
    reusableVolumetricRaysParams.enabled = raysEnabled;
    reusableVolumetricRaysParams.color = activeColor;
    reusableVolumetricRaysParams.intensity = raysEnabled
      ? (0.58 + coreIntensity * 0.28 + reservoir * 0.32 + smoothBass * 0.20) * stageCenter
      : 0.0;
    reusableVolumetricRaysParams.time = elapsedTime;
    reusableVolumetricRaysParams.midLevel = smoothMid;
    updateCoreVolumetricRays(sceneRefs.volumetricRaysMesh, reusableVolumetricRaysParams);

    // 5. Single-Owner Bloom Parameter Mapping & Dynamic Strength Modulation (ARC-067)
    if (gfx && typeof gfx.bloomThreshold === 'number') {
      const nextThreshold = mapBloomThreshold(gfx.bloomThreshold);
      if (postfx.bloomPass.threshold !== nextThreshold) {
        postfx.bloomPass.threshold = nextThreshold;
      }
    }

    if (gfx && typeof gfx.bloomRadius === 'number') {
      const nextRadius = mapBloomRadius(gfx.bloomRadius);
      if (postfx.bloomPass.radius !== nextRadius) {
        postfx.bloomPass.radius = nextRadius;
      }
    }

    const baseStrength = mapBaseBloomStrength(gfx ? gfx.bloomStrength : 100);
    const maxStrength = Math.min(0.46, baseStrength * 1.42);
    let targetBloom =
      (baseStrength +
        (bloomStrengthVisual * 0.04 + reservoir * 0.05 + smoothTotal * 0.04 + manualPulseValue * 0.04) *
          (baseStrength / 0.24)) *
      (0.96 + (ramPulseMult - 1.0) * 0.08) *
      masterGlow;

    if (state === 'speaking') targetBloom *= 1.0 + 0.12 * smoothMid + 0.08 * smoothBass;
    else if (state === 'listening') targetBloom *= 1.0 + 0.10 * reservoir + 0.08 * smoothTotal;
    if (coreJitter > 0.2 && !reducedMotion) targetBloom *= 0.94 + Math.sin(elapsedTime * 19.0) * 0.06;

    targetBloom = Math.max(0.0, Math.min(maxStrength, targetBloom));
    const currentBloom = postfx.bloomPass.strength;
    const nextBloom = currentBloom + (targetBloom - currentBloom) * lerpAlpha;
    if (Math.abs(targetBloom) <= BLOOM_EPS && Math.abs(nextBloom) <= BLOOM_EPS) {
      if (currentBloom !== 0.0) postfx.bloomPass.strength = 0.0;
    } else if (Math.abs(targetBloom - currentBloom) > BLOOM_EPS) {
      postfx.bloomPass.strength = nextBloom;
    }
  };

  return {
    stepAudioEnvelope,
    updateEnergy,
    getEnvelopeState: () => envelopeState,
  };
}
