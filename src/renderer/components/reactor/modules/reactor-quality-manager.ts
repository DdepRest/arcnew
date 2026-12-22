import * as THREE from 'three';
import {
  cloneGraphicsConfig,
  SHOWCASE_CONFIG_OVERRIDE,
  type GraphicsConfig,
} from '../../../features/settings/logic/graphics-presets';
import {
  detectGpuCapabilities,
  sanitizeConfigForCapabilities,
  type GpuCapabilities,
} from './reactor-gpu-capabilities';
import { ReactorTextureRegistry } from './reactor-texture-registry';
import { createReactorStudioEnvironment, type ReactorStudioEnvironment } from './reactor-environment';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorPostFX } from './reactor-postfx';
import {
  applyAdaptiveOverridesToConfig,
  buildBottleneckAwareOverrides,
  buildLegacyBottleneckFallback,
  classifyBottleneck,
  type BottleneckClass,
} from './reactor-bottleneck-classifier';
import { evaluateAdaptiveSampleDecision } from './reactor-adaptive-headroom';
import {
  buildTimerlessTelemetryDecision, createInitialTimerlessPolicyState, evaluateTimerlessPolicySample,
  extractTimerlessSnapshotFields, resetTimerlessTransientWindows, restoreTimerlessPolicyState,
  type TimerlessPolicyState,
} from './reactor-adaptive-policy';
import { emitAdaptiveTelemetryEvents } from './reactor-quality-manager-telemetry';
import type {
  AdaptiveFrameSampleInput,
  AdaptiveRuntimeOverrides,
  AdaptiveTelemetryObserver,
  AdaptiveTelemetryObserverEvent,
  BenchmarkExitInstruction,
  GraphicsQualityManager,
  IntentionalThrottleReason,
  QualityManagerStateSnapshot,
} from './reactor-quality-manager.types';

export type { AdaptiveFrameSampleInput, AdaptiveRuntimeOverrides, AdaptiveTelemetryObserver, AdaptiveTelemetryObserverEvent, BenchmarkExitInstruction, GraphicsQualityManager, IntentionalThrottleReason, QualityManagerStateSnapshot };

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
  let benchmarkBaseConfig: GraphicsConfig | null = null;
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
  let transientPinned = false;
  let prevPmrem: GraphicsConfig['pmremQuality'] | null = null;
  let prevTexKey = '';
  let adaptiveTelemetryObserver: AdaptiveTelemetryObserver | null = null;
  let timerlessState: TimerlessPolicyState = createInitialTimerlessPolicyState();

  const getRawSource = (): GraphicsConfig =>
    transientDiagnosticConfig !== null
      ? transientDiagnosticConfig
      : benchmarkBaseConfig !== null
        ? benchmarkBaseConfig
        : showcaseOverrideActive
          ? SHOWCASE_CONFIG_OVERRIDE
          : baseConfig;
  const getRequestedMsaaSamples = (): number => getRawSource().msaaSamples;
  const getSanitizedSource = (): GraphicsConfig =>
    sanitizeConfigForCapabilities(cloneGraphicsConfig(getRawSource()), capabilities);
  const computeEffectiveConfig = (): GraphicsConfig => {
    const safe = getSanitizedSource();
    if (transientDiagnosticConfig !== null) return safe;
    return applyAdaptiveOverridesToConfig(safe, adaptiveOverrides, capabilities);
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
        if (!disposed) {
          materials.applyPbrBundle(bundle);
          textureRegistry.evictUnusedTiers?.(materials);
        }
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
    postfx.applyGraphicsConfig(effectiveConfig, capabilities, { requestedMsaaSamples: getRequestedMsaaSamples() });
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
    timerlessState = createInitialTimerlessPolicyState();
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
    const wasActive = transientDiagnosticConfig !== null;
    const nextPinned = config !== null;
    if (nextPinned !== transientPinned) {
      transientPinned = nextPinned;
      textureRegistry.setPinnedForSession?.(nextPinned);
    }
    transientDiagnosticConfig = config ? cloneGraphicsConfig(config) : null;
    if (wasActive !== nextPinned) timerlessState = resetTimerlessTransientWindows(timerlessState);
    applyAllSubsystems(true);
  };

  const setBenchmarkBaseConfig = (rawConfig: GraphicsConfig, options?: { adaptiveWarmupMs?: number }) => {
    benchmarkBaseConfig = cloneGraphicsConfig(rawConfig);
    resetAdaptiveLadder(options?.adaptiveWarmupMs ?? 0);
    applyAllSubsystems(false);
  };

  const applySnapshotState = (snapshot: QualityManagerStateSnapshot, resetHeadroom: boolean) => {
    const now = getNowMs();
    baseConfig = cloneGraphicsConfig(snapshot.baseConfig);
    showcaseOverrideActive = Boolean(snapshot.showcaseOverrideActive);
    transientDiagnosticConfig = snapshot.transientDiagnosticConfig
      ? cloneGraphicsConfig(snapshot.transientDiagnosticConfig)
      : null;
    currentStep = snapshot.currentStep;
    adaptiveOverrides = { ...snapshot.adaptiveOverrides };
    lowFpsStreak = snapshot.lowFpsStreak;
    highFpsStreak = snapshot.highFpsStreak;
    activeReason = snapshot.activeReason;
    warmupUntilMs = snapshot.remainingWarmupMs > 0 ? now + snapshot.remainingWarmupMs : 0;
    cooldownUntilMs = snapshot.remainingCooldownMs > 0 ? now + snapshot.remainingCooldownMs : 0;
    timerlessState = restoreTimerlessPolicyState(snapshot);
    if (resetHeadroom) {
      headroomStreak = 0;
      headroomConfirmed = false;
      postfx.setHeadroomConfirmed?.(false);
    }
  };

  const exitBenchmarkMode = (instruction: BenchmarkExitInstruction) => {
    benchmarkBaseConfig = null;
    if (instruction.kind === 'restore_snapshot') {
      applySnapshotState(instruction.snapshot, true);
    } else {
      baseConfig = cloneGraphicsConfig(instruction.baseConfig);
      showcaseOverrideActive = Boolean(instruction.showcaseActive);
      transientDiagnosticConfig = null;
      resetAdaptiveLadder(1500);
    }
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
      ...extractTimerlessSnapshotFields(timerlessState),
    };
  };

  const restoreQualityManagerSnapshot = (snapshot: QualityManagerStateSnapshot) => {
    applySnapshotState(snapshot, false);
    applyAllSubsystems(true);
  };

  const setAdaptiveOverrides = (overrides: AdaptiveRuntimeOverrides) => {
    adaptiveOverrides = { ...overrides };
    applyAllSubsystems();
  };

  const formatReason = (action: 'degrade' | 'recover', step: number, fps: number): string | null =>
    action === 'degrade'
      ? `Авто-адаптация (${lastBottleneck === 'gpu-bound' ? 'GPU' : lastBottleneck === 'cpu-bound' ? 'CPU' : 'AUTO'}): Ступень ${step}/4 (${Math.round(fps)} FPS)`
      : step > 0 ? `Авто-адаптация: Ступень ${step}/4` : null;

  const evaluateAdaptiveFrameSample = (sample: AdaptiveFrameSampleInput): {
    changed: boolean; step: number; activeReason: string | null; bottleneck: BottleneckClass; headroomConfirmed: boolean;
  } => {
    if (transientDiagnosticConfig !== null) {
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    if (!sample.autoAdjustGraphics) {
      lowFpsStreak = 0; highFpsStreak = 0; headroomStreak = 0;
      timerlessState = createInitialTimerlessPolicyState();
      if (currentStep !== 0 || Object.keys(adaptiveOverrides).length > 0) {
        currentStep = 0; activeReason = null; adaptiveOverrides = {};
        applyAllSubsystems();
        return { changed: true, step: 0, activeReason: null, bottleneck: lastBottleneck, headroomConfirmed };
      }
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const isHidden = typeof document !== 'undefined' && Boolean(document.hidden);
    const isPaused = isHidden || sample.isDiagnosticActive || sample.gpuTimingMode === 'pass_diagnostic' ||
      sample.isHighComputeLoad || sample.isEcoIdleThrottled || sample.expectedTargetFps < 58 ||
      sample.intentionalThrottleReason !== 'none';
    if (isPaused) {
      lowFpsStreak = 0; highFpsStreak = 0; headroomStreak = 0;
      timerlessState = resetTimerlessTransientWindows(timerlessState);
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }
    const isTimerlessStrict = sample.gpuTimerSupported === false;
    const isCooldownActive = sample.nowMs < cooldownUntilMs;
    if (sample.nowMs < warmupUntilMs || (!isTimerlessStrict && isCooldownActive)) {
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const fps = typeof sample.fps === 'number' && Number.isFinite(sample.fps) && sample.fps > 0 ? sample.fps : null;
    if (fps === null) {
      lowFpsStreak = 0; highFpsStreak = 0; headroomStreak = 0;
      timerlessState = resetTimerlessTransientWindows(timerlessState);
      return { changed: false, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const hasSplitTelemetry = sample.cpuUpdateMs !== undefined || sample.cpuSubmitMs !== undefined ||
      sample.gpuTimeMs !== undefined || sample.gpuTimerSupported !== undefined;
    const classification = hasSplitTelemetry
      ? classifyBottleneck({
          targetFps: sample.expectedTargetFps, achievedAppFps: fps, frameIntervalP95Ms: sample.frameIntervalP95Ms ?? null,
          cpuUpdateMs: sample.cpuUpdateMs ?? null, cpuSubmitMs: sample.cpuSubmitMs ?? null, gpuTimeMs: sample.gpuTimeMs ?? null,
          gpuSampleValid: Boolean(sample.gpuSampleValid), gpuSampleAgeMs: sample.gpuSampleAgeMs ?? null,
          gpuTimerSupported: Boolean(sample.gpuTimerSupported),
        })
      : buildLegacyBottleneckFallback(sample.expectedTargetFps, fps, sample.threeUpdateTimeMs);
    lastBottleneck = classification.kind;
    lastBottleneckConfidence = classification.confidence;
    const prevStep = currentStep;
    const prevHeadroomConfirmed = headroomConfirmed;

    if (isTimerlessStrict) {
      const res = evaluateTimerlessPolicySample({
        nowMs: sample.nowMs, fps, expectedTargetFps: sample.expectedTargetFps,
        frameIntervalP50Ms: sample.frameIntervalP50Ms, frameIntervalP95Ms: sample.frameIntervalP95Ms,
        frameIntervalSampleCount: sample.frameIntervalSampleCount, cpuUpdateMs: sample.cpuUpdateMs,
        cpuSubmitMs: sample.cpuSubmitMs, displayRefreshHz: sample.displayRefreshHz,
        displayRefreshStatus: sample.displayRefreshStatus, gpuTimerSupported: sample.gpuTimerSupported,
        bottleneck: lastBottleneck, currentStep, currentOverrides: adaptiveOverrides,
        sanitizedBase: getSanitizedSource(), caps: capabilities, isCooldownActive,
        isDocumentHidden: isHidden, state: timerlessState,
      });
      timerlessState = res.state;
      headroomStreak = 0; headroomConfirmed = false; lowFpsStreak = 0; highFpsStreak = 0;
      if (prevHeadroomConfirmed) postfx.setHeadroomConfirmed?.(false);
      if (res.cooldownMs > 0) cooldownUntilMs = sample.nowMs + res.cooldownMs;
      let changed = false;
      if (res.action !== 'none') {
        changed = true; currentStep = res.nextStep; adaptiveOverrides = res.nextOverrides ?? {};
        activeReason = formatReason(res.action, currentStep, fps);
        applyAllSubsystems();
      }
      const decision = buildTimerlessTelemetryDecision(res, currentStep, prevHeadroomConfirmed);
      try { emitAdaptiveTelemetryEvents(adaptiveTelemetryObserver, { prevStep, nextStep: currentStep, prevHeadroomConfirmed, decision, bottleneck: lastBottleneck }); } catch {}
      return { changed, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
    }

    const decision = evaluateAdaptiveSampleDecision({
      hasSplitTelemetry, targetFps: sample.expectedTargetFps, fps, frameIntervalP95Ms: sample.frameIntervalP95Ms ?? null,
      cpuUpdateMs: sample.cpuUpdateMs ?? null, cpuSubmitMs: sample.cpuSubmitMs ?? null,
      gpuTimerSupported: sample.gpuTimerSupported, overBudget: classification.overBudget,
      strictHeadroomConfirmed: classification.headroomConfirmed, currentStep,
      prevHeadroomStreak: headroomStreak, prevHeadroomConfirmed: headroomConfirmed, prevLowFpsStreak: lowFpsStreak, prevHighFpsStreak: highFpsStreak,
    });
    headroomStreak = decision.headroomStreak; headroomConfirmed = decision.headroomConfirmed;
    lowFpsStreak = decision.lowFpsStreak; highFpsStreak = decision.highFpsStreak;
    if (decision.notifyPostFx !== null) postfx.setHeadroomConfirmed?.(decision.notifyPostFx);

    let changed = false;
    if (decision.action !== 'none') {
      changed = true; currentStep = decision.nextStep; cooldownUntilMs = sample.nowMs + decision.cooldownMs;
      activeReason = formatReason(decision.action, currentStep, fps);
      adaptiveOverrides = buildBottleneckAwareOverrides(currentStep, lastBottleneck, getSanitizedSource(), capabilities);
      applyAllSubsystems();
    }
    try { emitAdaptiveTelemetryEvents(adaptiveTelemetryObserver, { prevStep, nextStep: currentStep, prevHeadroomConfirmed, decision, bottleneck: lastBottleneck }); } catch {}
    return { changed, step: currentStep, activeReason, bottleneck: lastBottleneck, headroomConfirmed };
  };

  return {
    capabilities, textureRegistry, applyBaseConfig, setShowcaseOverride, setTransientDiagnosticConfig,
    getTransientDiagnosticConfig: () => (transientDiagnosticConfig ? cloneGraphicsConfig(transientDiagnosticConfig) : null),
    setBenchmarkBaseConfig,
    isBenchmarkModeActive: () => benchmarkBaseConfig !== null,
    resetBenchmarkAdaptiveLadder: (warmupMs = 0) => resetAdaptiveLadder(warmupMs),
    exitBenchmarkMode,
    getEnvironmentQuality: () => studioEnv.getCurrentQuality?.() ?? prevPmrem,
    isEnvironmentQualityCached: (q) => studioEnv.isQualityCached?.(q) ?? false,
    isEnvironmentTextureBound: () => { const tex = studioEnv.getCurrentTexture(); return tex !== null && scene.environment === tex; },
    getLastPmremApplyReport: () => studioEnv.getLastApplyReport?.() ?? null,
    getQualityManagerSnapshot, restoreQualityManagerSnapshot, setAdaptiveOverrides,
    getAdaptiveOverrides: () => ({ ...adaptiveOverrides }),
    getEffectiveConfig: () => cloneGraphicsConfig(effectiveConfig),
    getEffectiveConfigRef: () => effectiveConfig,
    getRequestedMsaaSamples,
    getConfigVersion: () => configVersion,
    getEffectiveRenderScale: () => effectiveConfig.renderScale,
    getDegradationStep: () => currentStep,
    getBottleneckState: () => ({ kind: lastBottleneck, confidence: lastBottleneckConfidence, headroomConfirmed }),
    setAdaptiveTelemetryObserver: (observer) => { adaptiveTelemetryObserver = observer; },
    evaluateAdaptiveFrameSample,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      adaptiveTelemetryObserver = null;
      if (transientPinned) { transientPinned = false; textureRegistry.setPinnedForSession?.(false); }
      studioEnv.dispose();
    },
  };
}
