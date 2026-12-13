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
} from './reactor-gpu-capabilities';
import { ReactorTextureRegistry } from './reactor-texture-registry';
import { createReactorStudioEnvironment, type ReactorStudioEnvironment } from './reactor-environment';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorPostFX } from './reactor-postfx';
import {
  buildBottleneckAwareOverrides,
  classifyBottleneck,
  type BottleneckClass,
} from './reactor-bottleneck-classifier';
import type {
  AdaptiveFrameSampleInput,
  AdaptiveRuntimeOverrides,
  GraphicsQualityManager,
  IntentionalThrottleReason,
  QualityManagerStateSnapshot,
} from './reactor-quality-manager.types';

export type {
  AdaptiveFrameSampleInput,
  AdaptiveRuntimeOverrides,
  GraphicsQualityManager,
  IntentionalThrottleReason,
  QualityManagerStateSnapshot,
};

const SHADOW_ORDER: ReadonlyArray<GraphicsShadowQuality> = ['off', 'contact', 'soft1024', 'soft2048'];
const AO_ORDER: ReadonlyArray<GraphicsAoMode> = ['off', 'light', 'gtao'];
const LIGHT_ORDER: ReadonlyArray<GraphicsLightTier> = ['eco', 'standard', 'full'];

export function buildOverridesForDegradationStep(
  step: number,
  sanitizedBase: GraphicsConfig,
  caps: GpuCapabilities
): AdaptiveRuntimeOverrides {
  return buildBottleneckAwareOverrides(step, 'mixed', sanitizedBase, caps);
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
  let configVersion = 1;
  let disposed = false;
  let currentStep = 0;
  let lowFpsStreak = 0;
  let highFpsStreak = 0;
  let headroomStreak = 0;
  let headroomConfirmed = false;
  let lastBottleneck: BottleneckClass = 'unknown';
  let lastBottleneckConfidence = 0;
  let warmupUntilMs = 0;
  let cooldownUntilMs = 0;
  let activeReason: string | null = null;

  let prevPmrem: GraphicsConfig['pmremQuality'] | null = null;
  let prevTexKey = '';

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

  const applyAllSubsystems = (forceAll = false) => {
    if (disposed) return;
    effectiveConfig = computeEffectiveConfig();
    configVersion++;

    if (forceAll || prevPmrem !== effectiveConfig.pmremQuality) {
      studioEnv.applyQuality(effectiveConfig.pmremQuality);
      prevPmrem = effectiveConfig.pmremQuality;
    }

    const targetTier = textureRegistry.mapRequestedResolutionToTier(effectiveConfig.textureResolution);
    const aniso = Math.min(effectiveConfig.anisotropy, capabilities.maxAnisotropy);
    const texKey = `${targetTier}:${aniso}:${effectiveConfig.trilinearFiltering ? 1 : 0}`;
    if (forceAll || texKey !== prevTexKey) {
      prevTexKey = texKey;
      textureRegistry.requestTier(targetTier, aniso, effectiveConfig.trilinearFiltering, (bundle) => {
        if (!disposed) materials.applyPbrBundle(bundle);
      });
      textureRegistry.updateFiltering(aniso, effectiveConfig.trilinearFiltering);
    }

    materials.applyGraphicsConfig(effectiveConfig, capabilities);
    lighting.applyGraphicsConfig(effectiveConfig, renderer, capabilities);
    postfx.setAdaptiveOverrides({
      renderScale: effectiveConfig.renderScale,
      disableAo: effectiveConfig.aoMode === 'off',
      bloomResolutionScale: effectiveConfig.bloomResolutionScale,
      gtaoResolutionScale: adaptiveOverrides.gtaoResolutionScale ?? null,
    });
    postfx.applyGraphicsConfig(effectiveConfig, capabilities);
  };

  const resetAdaptiveLadder = (warmupMs = 3000) => {
    currentStep = 0;
    lowFpsStreak = 0;
    highFpsStreak = 0;
    headroomStreak = 0;
    headroomConfirmed = false;
    activeReason = null;
    adaptiveOverrides = {};
    warmupUntilMs = getNowMs() + warmupMs;
    cooldownUntilMs = 0;
    postfx.setHeadroomConfirmed?.(false);
  };

  resetAdaptiveLadder(3000);
  applyAllSubsystems(true);

  const applyBaseConfig = (rawConfig: GraphicsConfig) => {
    baseConfig = cloneGraphicsConfig(rawConfig);
    resetAdaptiveLadder(1500);
    applyAllSubsystems();
  };

  const setShowcaseOverride = (active: boolean) => {
    if (showcaseOverrideActive === active) return;
    showcaseOverrideActive = active;
    resetAdaptiveLadder(1500);
    applyAllSubsystems();
  };

  const setTransientDiagnosticConfig = (config: GraphicsConfig | null) => {
    transientDiagnosticConfig = config ? cloneGraphicsConfig(config) : null;
    applyAllSubsystems(true);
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
    applyAllSubsystems(true);
  };

  const setAdaptiveOverrides = (overrides: AdaptiveRuntimeOverrides) => {
    adaptiveOverrides = { ...overrides };
    applyAllSubsystems();
  };

  const evaluateAdaptiveFrameSample = (
    sample: AdaptiveFrameSampleInput
  ): {
    changed: boolean;
    step: number;
    activeReason: string | null;
    bottleneck: BottleneckClass;
    headroomConfirmed: boolean;
  } => {
    if (transientDiagnosticConfig !== null) {
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    if (!sample.autoAdjustGraphics) {
      lowFpsStreak = 0;
      highFpsStreak = 0;
      headroomStreak = 0;
      if (currentStep !== 0 || Object.keys(adaptiveOverrides).length > 0) {
        currentStep = 0;
        activeReason = null;
        adaptiveOverrides = {};
        applyAllSubsystems();
        return { changed: true, step: 0, activeReason: null, bottleneck: lastBottleneck, headroomConfirmed };
      }
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const isPaused =
      sample.isDiagnosticActive ||
      sample.gpuTimingMode === 'pass_diagnostic' ||
      sample.isHighComputeLoad ||
      sample.isEcoIdleThrottled ||
      sample.expectedTargetFps < 58 ||
      sample.intentionalThrottleReason !== 'none';
    if (isPaused) {
      lowFpsStreak = 0;
      highFpsStreak = 0;
      headroomStreak = 0;
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    if (sample.nowMs < warmupUntilMs || sample.nowMs < cooldownUntilMs) {
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const hasSplitTelemetry =
      sample.cpuUpdateMs !== undefined ||
      sample.cpuSubmitMs !== undefined ||
      sample.gpuTimeMs !== undefined ||
      sample.gpuTimerSupported !== undefined;

    const classification = hasSplitTelemetry
      ? classifyBottleneck({
          targetFps: sample.expectedTargetFps,
          achievedAppFps: sample.fps,
          frameIntervalP95Ms: sample.frameIntervalP95Ms ?? (sample.fps > 0.1 ? 1000 / sample.fps : 16.67),
          cpuUpdateMs: sample.cpuUpdateMs ?? 0,
          cpuSubmitMs: sample.cpuSubmitMs ?? 0,
          gpuTimeMs: sample.gpuTimeMs ?? null,
          gpuSampleValid: Boolean(sample.gpuSampleValid),
          gpuSampleAgeMs: sample.gpuSampleAgeMs ?? null,
          gpuTimerSupported: Boolean(sample.gpuTimerSupported),
        })
      : {
          kind: 'unknown' as BottleneckClass,
          confidence: 0.4,
          frameBudgetMs: 1000 / Math.max(24, sample.expectedTargetFps || 60),
          totalCpuMs: sample.threeUpdateTimeMs,
          overBudget: sample.fps < sample.expectedTargetFps * 0.87,
          headroomConfirmed: sample.fps >= sample.expectedTargetFps * 0.96,
          reason: 'Legacy unsplit telemetry sample',
        };
    lastBottleneck = classification.kind;
    lastBottleneckConfidence = classification.confidence;

    // Confirmed live headroom allows auto DPR cap up to 1.5x on discrete GPUs
    if (currentStep === 0 && classification.headroomConfirmed) {
      headroomStreak++;
      if (!headroomConfirmed && headroomStreak >= 16) {
        headroomConfirmed = true;
        postfx.setHeadroomConfirmed?.(true);
      }
    } else if (classification.overBudget) {
      headroomStreak = 0;
      if (headroomConfirmed) {
        headroomConfirmed = false;
        postfx.setHeadroomConfirmed?.(false);
      }
    }

    const fpsRatio = sample.expectedTargetFps > 0 ? sample.fps / sample.expectedTargetFps : 1;
    if (fpsRatio < 0.68 || sample.fps < 40) {
      lowFpsStreak += 2;
      highFpsStreak = 0;
    } else if (classification.overBudget || fpsRatio < 0.87) {
      lowFpsStreak += 1;
      highFpsStreak = 0;
    } else if (fpsRatio < 0.95) {
      lowFpsStreak = Math.max(0, lowFpsStreak - 1);
      highFpsStreak = 0;
    } else if (classification.headroomConfirmed) {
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
      const tag = lastBottleneck === 'gpu-bound' ? 'GPU' : lastBottleneck === 'cpu-bound' ? 'CPU' : 'AUTO';
      activeReason = `Авто-адаптация (${tag}): Ступень ${currentStep}/4 (${Math.round(sample.fps)} FPS)`;
      adaptiveOverrides = buildBottleneckAwareOverrides(currentStep, lastBottleneck, getSanitizedSource(), capabilities);
      applyAllSubsystems();
      return { changed: true, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    if (highFpsStreak >= 24 && currentStep > 0) {
      currentStep -= 1;
      lowFpsStreak = 0;
      highFpsStreak = 0;
      cooldownUntilMs = sample.nowMs + 4000;
      activeReason = currentStep > 0 ? `Авто-адаптация: Ступень ${currentStep}/4` : null;
      adaptiveOverrides = buildBottleneckAwareOverrides(currentStep, lastBottleneck, getSanitizedSource(), capabilities);
      applyAllSubsystems();
      return { changed: true, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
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
    getEffectiveConfigRef: () => effectiveConfig,
    getConfigVersion: () => configVersion,
    getEffectiveRenderScale: () => effectiveConfig.renderScale,
    getDegradationStep: () => currentStep,
    getBottleneckState: () => ({ kind: lastBottleneck, confidence: lastBottleneckConfidence, headroomConfirmed }),
    evaluateAdaptiveFrameSample,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      studioEnv.dispose();
    },
  };
}
