import * as THREE from 'three';
import {
  cloneGraphicsConfig,
  SHOWCASE_CONFIG_OVERRIDE,
  type GraphicsAoMode,
  type GraphicsConfig,
  type GraphicsLightTier,
  type GraphicsShadowQuality,
} from '../../../features/settings/logic/graphics-presets';
import {
  detectGpuCapabilities,
  resolveSupportedMsaaForFormat,
  sanitizeConfigForCapabilities,
  type GpuCapabilities,
  type SupportedMsaaTier,
} from './reactor-gpu-capabilities';
import { ReactorTextureRegistry } from './reactor-texture-registry';
import { createReactorStudioEnvironment, type ReactorStudioEnvironment } from './reactor-environment';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorPostFX } from './reactor-postfx';

export type IntentionalThrottleReason = 'none' | 'high_compute_load' | 'eco_idle' | 'user_target_fps_sub60';

export interface AdaptiveFrameSampleInput {
  fps: number; threeUpdateTimeMs: number; nowMs: number; autoAdjustGraphics: boolean;
  isDiagnosticActive: boolean; isHighComputeLoad: boolean; isEcoIdleThrottled: boolean;
  expectedTargetFps: number; intentionalThrottleReason: IntentionalThrottleReason;
}

export interface AdaptiveRuntimeOverrides {
  renderScale?: number | null;
  bloomResolutionScale?: GraphicsConfig['bloomResolutionScale'] | null;
  shadowQuality?: GraphicsConfig['shadowQuality'] | null;
  aoMode?: GraphicsConfig['aoMode'] | null;
  disableAo?: boolean;
  msaaSamples?: GraphicsConfig['msaaSamples'] | null;
  fxaaEnabled?: boolean | null;
  dofEnabled?: boolean | null;
  volumetricRays?: boolean | null;
  disableVolumetricRays?: boolean;
  dynamicPointLights?: GraphicsConfig['dynamicPointLights'] | null;
  disableExtraLights?: boolean;
  particleDensityCap?: GraphicsConfig['particleDensity'] | null;
}

export interface QualityManagerStateSnapshot {
  baseConfig: GraphicsConfig; showcaseOverrideActive: boolean;
  transientDiagnosticConfig: GraphicsConfig | null; currentStep: number;
  adaptiveOverrides: AdaptiveRuntimeOverrides; lowFpsStreak: number; highFpsStreak: number;
  activeReason: string | null; remainingWarmupMs: number; remainingCooldownMs: number;
}

export interface GraphicsQualityManager {
  readonly capabilities: GpuCapabilities;
  readonly textureRegistry: ReactorTextureRegistry;
  applyBaseConfig: (rawConfig: GraphicsConfig) => void;
  setShowcaseOverride: (active: boolean) => void;
  setTransientDiagnosticConfig: (config: GraphicsConfig | null) => void;
  getTransientDiagnosticConfig: () => GraphicsConfig | null;
  getQualityManagerSnapshot: () => QualityManagerStateSnapshot;
  restoreQualityManagerSnapshot: (snapshot: QualityManagerStateSnapshot) => void;
  setAdaptiveOverrides: (overrides: AdaptiveRuntimeOverrides) => void;
  getAdaptiveOverrides: () => AdaptiveRuntimeOverrides;
  getEffectiveConfig: () => GraphicsConfig;
  getEffectiveRenderScale: () => number;
  getDegradationStep: () => number;
  evaluateAdaptiveFrameSample: (sample: AdaptiveFrameSampleInput) => {
    changed: boolean;
    step: number;
    activeReason: string | null;
  };
  dispose: () => void;
}

const BLOOM_SCALES: ReadonlyArray<GraphicsConfig['bloomResolutionScale']> = [0.35, 0.5, 0.65, 0.8, 1.0];
const SHADOW_ORDER: ReadonlyArray<GraphicsShadowQuality> = ['off', 'contact', 'soft1024', 'soft2048'];
const AO_ORDER: ReadonlyArray<GraphicsAoMode> = ['off', 'light', 'gtao'];
const LIGHT_ORDER: ReadonlyArray<GraphicsLightTier> = ['eco', 'standard', 'full'];
const NORMAL_RENDER_SCALES: ReadonlyArray<GraphicsConfig['renderScale']> = [0.85, 0.95, 1.0, 1.15, 1.25];

function stepDownInList<T>(current: T, ordered: ReadonlyArray<T>): T {
  const idx = ordered.indexOf(current);
  return idx <= 0 ? ordered[0] : ordered[idx - 1];
}

function stepDownMsaaOneNotch(
  currentMsaa: SupportedMsaaTier,
  precision: 'halfFloat' | 'unsignedByte',
  caps: GpuCapabilities
): SupportedMsaaTier {
  if (currentMsaa <= 0) return 0;
  const effPrecision = precision === 'halfFloat' && caps.supportsHalfFloatColorBuffer ? 'halfFloat' : 'unsignedByte';
  const explicitList =
    effPrecision === 'halfFloat' ? caps.supportedMsaaTiersHalfFloat : caps.supportedMsaaTiersUnsignedByte;
  const candidates: SupportedMsaaTier[] = Array.isArray(explicitList)
    ? [0, ...explicitList.filter((t) => t === 2 || t === 4 || t === 8 || t === 16)]
    : ([0, 2, 4, 8, 16].filter((t) => t === 0 || t <= caps.maxSamples) as SupportedMsaaTier[]);
  let lower: SupportedMsaaTier = 0;
  for (const tier of candidates) {
    if (tier < currentMsaa && tier > lower) lower = tier;
  }
  return lower;
}

export function buildOverridesForDegradationStep(
  step: number,
  sanitizedBase: GraphicsConfig,
  caps: GpuCapabilities
): AdaptiveRuntimeOverrides {
  if (step <= 0) return {};
  const step1Bloom = stepDownInList(sanitizedBase.bloomResolutionScale, BLOOM_SCALES);
  if (step === 1) return { dofEnabled: false, volumetricRays: false, bloomResolutionScale: step1Bloom };

  const step2Shadow = stepDownInList(sanitizedBase.shadowQuality, SHADOW_ORDER);
  const step2RenderScale: GraphicsConfig['renderScale'] =
    sanitizedBase.renderScale <= 0.85 ? sanitizedBase.renderScale : stepDownInList(sanitizedBase.renderScale, NORMAL_RENDER_SCALES);
  if (step === 2) {
    return { dofEnabled: false, volumetricRays: false, bloomResolutionScale: step1Bloom, shadowQuality: step2Shadow, renderScale: step2RenderScale };
  }

  const step3Ao = stepDownInList(sanitizedBase.aoMode, AO_ORDER);
  const step3Msaa = stepDownMsaaOneNotch(sanitizedBase.msaaSamples, sanitizedBase.colorBufferPrecision, caps);
  if (step === 3) {
    return {
      dofEnabled: false, volumetricRays: false, bloomResolutionScale: step1Bloom, shadowQuality: step2Shadow,
      renderScale: step2RenderScale, aoMode: step3Ao, msaaSamples: step3Msaa, fxaaEnabled: step3Msaa === 0 ? true : undefined,
    };
  }

  const emergencyScale: GraphicsConfig['renderScale'] = sanitizedBase.renderScale < 0.75 ? sanitizedBase.renderScale : 0.75;
  return {
    dofEnabled: false, volumetricRays: false, bloomResolutionScale: 0.35, shadowQuality: 'off', aoMode: 'off',
    renderScale: emergencyScale, msaaSamples: 0, fxaaEnabled: true, dynamicPointLights: 'eco', particleDensityCap: 25,
  };
}

const getNowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function createGraphicsQualityManager(params: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  materials: ReactorMaterials;
  lighting: ReactorLighting;
  postfx: ReactorPostFX;
  textureRegistry: ReactorTextureRegistry;
  initialConfig: GraphicsConfig;
  capabilities?: GpuCapabilities;
  studioEnv?: ReactorStudioEnvironment;
  onCapabilitiesDetected?: (caps: GpuCapabilities) => void;
}): GraphicsQualityManager {
  const { renderer, scene, materials, lighting, postfx, textureRegistry } = params;
  const capabilities = params.capabilities ?? detectGpuCapabilities(renderer);
  params.onCapabilitiesDetected?.(capabilities);

  const studioEnv: ReactorStudioEnvironment = params.studioEnv ?? createReactorStudioEnvironment(renderer, scene);

  let baseConfig: GraphicsConfig = cloneGraphicsConfig(params.initialConfig);
  let showcaseOverrideActive = false;
  let transientDiagnosticConfig: GraphicsConfig | null = null;
  let adaptiveOverrides: AdaptiveRuntimeOverrides = {};
  let effectiveConfig: GraphicsConfig = sanitizeConfigForCapabilities(baseConfig, capabilities);
  let disposed = false;
  let currentStep = 0;
  let lowFpsStreak = 0;
  let highFpsStreak = 0;
  let warmupUntilMs = 0;
  let cooldownUntilMs = 0;
  let activeReason: string | null = null;

  const getSanitizedSource = (): GraphicsConfig => {
    const rawSource =
      transientDiagnosticConfig !== null
        ? cloneGraphicsConfig(transientDiagnosticConfig)
        : showcaseOverrideActive
          ? cloneGraphicsConfig(SHOWCASE_CONFIG_OVERRIDE)
          : baseConfig;
    return sanitizeConfigForCapabilities(rawSource, capabilities);
  };

  const computeEffectiveConfig = (): GraphicsConfig => {
    const safe = getSanitizedSource();
    if (transientDiagnosticConfig !== null) return safe;
    if (adaptiveOverrides.dofEnabled === false) safe.dofEnabled = false;
    if (adaptiveOverrides.volumetricRays === false || adaptiveOverrides.disableVolumetricRays) safe.volumetricRays = false;
    if (adaptiveOverrides.bloomResolutionScale != null && adaptiveOverrides.bloomResolutionScale < safe.bloomResolutionScale) {
      safe.bloomResolutionScale = adaptiveOverrides.bloomResolutionScale;
    }
    if (adaptiveOverrides.shadowQuality != null) {
      const targetIdx = SHADOW_ORDER.indexOf(adaptiveOverrides.shadowQuality);
      if (targetIdx >= 0 && targetIdx < SHADOW_ORDER.indexOf(safe.shadowQuality)) safe.shadowQuality = adaptiveOverrides.shadowQuality;
    }
    if (adaptiveOverrides.renderScale != null && adaptiveOverrides.renderScale < safe.renderScale) {
      safe.renderScale = adaptiveOverrides.renderScale as GraphicsConfig['renderScale'];
    }
    if (adaptiveOverrides.disableAo) safe.aoMode = 'off';
    else if (adaptiveOverrides.aoMode != null) {
      const targetIdx = AO_ORDER.indexOf(adaptiveOverrides.aoMode);
      if (targetIdx >= 0 && targetIdx < AO_ORDER.indexOf(safe.aoMode)) safe.aoMode = adaptiveOverrides.aoMode;
    }
    if (adaptiveOverrides.msaaSamples != null && adaptiveOverrides.msaaSamples < safe.msaaSamples) {
      safe.msaaSamples = resolveSupportedMsaaForFormat(adaptiveOverrides.msaaSamples, safe.colorBufferPrecision, capabilities);
    }
    if (safe.msaaSamples === 0 && adaptiveOverrides.fxaaEnabled === true) safe.fxaaEnabled = true;
    if (adaptiveOverrides.dynamicPointLights != null) {
      const targetIdx = LIGHT_ORDER.indexOf(adaptiveOverrides.dynamicPointLights);
      if (targetIdx >= 0 && targetIdx < LIGHT_ORDER.indexOf(safe.dynamicPointLights)) safe.dynamicPointLights = adaptiveOverrides.dynamicPointLights;
    } else if (adaptiveOverrides.disableExtraLights && safe.dynamicPointLights === 'full') safe.dynamicPointLights = 'standard';
    if (typeof adaptiveOverrides.particleDensityCap === 'number' && safe.particleDensity > adaptiveOverrides.particleDensityCap) {
      safe.particleDensity = adaptiveOverrides.particleDensityCap;
    }
    return safe;
  };

  const applyAllSubsystems = () => {
    if (disposed) return;
    effectiveConfig = computeEffectiveConfig();
    studioEnv.applyQuality(effectiveConfig.pmremQuality);
    const targetTier = textureRegistry.mapRequestedResolutionToTier(effectiveConfig.textureResolution);
    const aniso = Math.min(effectiveConfig.anisotropy, capabilities.maxAnisotropy);
    textureRegistry.requestTier(targetTier, aniso, effectiveConfig.trilinearFiltering, (bundle) => {
      if (!disposed) materials.applyPbrBundle(bundle);
    });
    textureRegistry.updateFiltering(aniso, effectiveConfig.trilinearFiltering);
    materials.applyGraphicsConfig(effectiveConfig, capabilities);
    lighting.applyGraphicsConfig(effectiveConfig, renderer, capabilities);
    postfx.applyGraphicsConfig(effectiveConfig, capabilities);
    postfx.setAdaptiveOverrides({
      renderScale: effectiveConfig.renderScale,
      disableAo: effectiveConfig.aoMode === 'off',
      bloomResolutionScale: effectiveConfig.bloomResolutionScale,
    });
  };

  const resetAdaptiveLadder = () => {
    currentStep = 0;
    lowFpsStreak = 0;
    highFpsStreak = 0;
    activeReason = null;
    adaptiveOverrides = {};
    warmupUntilMs = getNowMs() + 1500;
    cooldownUntilMs = 0;
  };

  resetAdaptiveLadder();
  applyAllSubsystems();

  const applyBaseConfig = (rawConfig: GraphicsConfig) => {
    baseConfig = cloneGraphicsConfig(rawConfig);
    resetAdaptiveLadder();
    applyAllSubsystems();
  };

  const setShowcaseOverride = (active: boolean) => {
    if (showcaseOverrideActive === active) return;
    showcaseOverrideActive = active;
    resetAdaptiveLadder();
    applyAllSubsystems();
  };

  const setTransientDiagnosticConfig = (config: GraphicsConfig | null) => {
    transientDiagnosticConfig = config ? cloneGraphicsConfig(config) : null;
    applyAllSubsystems();
  };

  const getQualityManagerSnapshot = (): QualityManagerStateSnapshot => {
    const now = getNowMs();
    return {
      baseConfig: cloneGraphicsConfig(baseConfig),
      showcaseOverrideActive,
      transientDiagnosticConfig: transientDiagnosticConfig ? cloneGraphicsConfig(transientDiagnosticConfig) : null,
      currentStep,
      adaptiveOverrides: { ...adaptiveOverrides },
      lowFpsStreak,
      highFpsStreak,
      activeReason,
      remainingWarmupMs: Math.max(0, warmupUntilMs - now),
      remainingCooldownMs: Math.max(0, cooldownUntilMs - now),
    };
  };

  const restoreQualityManagerSnapshot = (snapshot: QualityManagerStateSnapshot) => {
    const now = getNowMs();
    baseConfig = cloneGraphicsConfig(snapshot.baseConfig);
    showcaseOverrideActive = Boolean(snapshot.showcaseOverrideActive);
    transientDiagnosticConfig = snapshot.transientDiagnosticConfig ? cloneGraphicsConfig(snapshot.transientDiagnosticConfig) : null;
    currentStep = snapshot.currentStep;
    adaptiveOverrides = { ...snapshot.adaptiveOverrides };
    lowFpsStreak = snapshot.lowFpsStreak;
    highFpsStreak = snapshot.highFpsStreak;
    activeReason = snapshot.activeReason;
    warmupUntilMs = snapshot.remainingWarmupMs > 0 ? now + snapshot.remainingWarmupMs : 0;
    cooldownUntilMs = snapshot.remainingCooldownMs > 0 ? now + snapshot.remainingCooldownMs : 0;
    applyAllSubsystems();
  };

  const setAdaptiveOverrides = (overrides: AdaptiveRuntimeOverrides) => {
    adaptiveOverrides = { ...overrides };
    applyAllSubsystems();
  };

  const evaluateAdaptiveFrameSample = (
    sample: AdaptiveFrameSampleInput
  ): { changed: boolean; step: number; activeReason: string | null } => {
    if (transientDiagnosticConfig !== null) return { changed: false, step: currentStep, activeReason };
    if (!sample.autoAdjustGraphics) {
      lowFpsStreak = 0;
      highFpsStreak = 0;
      if (currentStep !== 0 || Object.keys(adaptiveOverrides).length > 0) {
        currentStep = 0;
        activeReason = null;
        adaptiveOverrides = {};
        applyAllSubsystems();
        return { changed: true, step: 0, activeReason: null };
      }
      return { changed: false, step: currentStep, activeReason };
    }
    const isPaused =
      sample.isDiagnosticActive ||
      sample.isHighComputeLoad ||
      sample.isEcoIdleThrottled ||
      sample.expectedTargetFps < 58 ||
      sample.intentionalThrottleReason !== 'none';
    if (isPaused) {
      lowFpsStreak = 0;
      highFpsStreak = 0;
      return { changed: false, step: currentStep, activeReason };
    }
    if (sample.nowMs < warmupUntilMs || sample.nowMs < cooldownUntilMs) {
      return { changed: false, step: currentStep, activeReason };
    }

    if (sample.fps < 40) {
      lowFpsStreak += 2;
      highFpsStreak = 0;
    } else if (sample.fps < 52) {
      lowFpsStreak += 1;
      highFpsStreak = 0;
    } else if (sample.fps <= 57) {
      lowFpsStreak = Math.max(0, lowFpsStreak - 1);
      highFpsStreak = 0;
    } else if (sample.fps >= 58 && sample.threeUpdateTimeMs <= 11.0) {
      lowFpsStreak = 0;
      if (currentStep > 0) highFpsStreak += 1;
    } else {
      lowFpsStreak = 0;
      highFpsStreak = 0;
    }

    if (lowFpsStreak >= 8 && currentStep < 4) {
      currentStep += 1;
      lowFpsStreak = 0;
      highFpsStreak = 0;
      cooldownUntilMs = sample.nowMs + 2500;
      activeReason = `Авто-адаптация: Ступень ${currentStep}/4 (${Math.round(sample.fps)} FPS)`;
      adaptiveOverrides = buildOverridesForDegradationStep(currentStep, getSanitizedSource(), capabilities);
      applyAllSubsystems();
      return { changed: true, step: currentStep, activeReason };
    }
    if (highFpsStreak >= 24 && currentStep > 0) {
      currentStep -= 1;
      lowFpsStreak = 0;
      highFpsStreak = 0;
      cooldownUntilMs = sample.nowMs + 4000;
      activeReason = currentStep > 0 ? `Авто-адаптация: Ступень ${currentStep}/4` : null;
      adaptiveOverrides = buildOverridesForDegradationStep(currentStep, getSanitizedSource(), capabilities);
      applyAllSubsystems();
      return { changed: true, step: currentStep, activeReason };
    }
    return { changed: false, step: currentStep, activeReason };
  };

  return {
    capabilities,
    textureRegistry,
    applyBaseConfig,
    setShowcaseOverride,
    setTransientDiagnosticConfig,
    getTransientDiagnosticConfig: () => (transientDiagnosticConfig ? cloneGraphicsConfig(transientDiagnosticConfig) : null),
    getQualityManagerSnapshot,
    restoreQualityManagerSnapshot,
    setAdaptiveOverrides,
    getAdaptiveOverrides: () => ({ ...adaptiveOverrides }),
    getEffectiveConfig: () => cloneGraphicsConfig(effectiveConfig),
    getEffectiveRenderScale: () => effectiveConfig.renderScale,
    getDegradationStep: () => currentStep,
    evaluateAdaptiveFrameSample,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      studioEnv.dispose();
    },
  };
}
