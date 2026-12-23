import { onMounted, onUnmounted, watch, ref, type Ref } from "vue";
import * as THREE from "three";
import { useUIStore } from "../../stores/ui.store";
import { useSettingsStore } from "../../features/settings/stores/settings.store";
import { useEcoStore } from "../../stores/eco.store";
import { usePerformanceStore } from "../../stores/performance.store";
import { useSystemStore } from "../../stores/system.store";
import { getVoiceState } from "../../composables/useVoice";
import { audioManager } from "../../composables/useAudioManager";
import type { ReactorState } from "../../../shared/types/ui";
import { applyThemeToMaterials, themeAccentHex, clearThemeTextureCache } from "./modules/reactor-theme";
import { clearStaticTextureCache } from "./reactorTextures";

import { createReactorMaterials, type ReactorMaterials } from "./modules/reactor-materials";
import { createReactorLighting, type ReactorLighting } from "./modules/reactor-lighting";
import { createReactorParticles, type ReactorParticles } from "./modules/reactor-particles";
import { createReactorPostFX, type ReactorPostFX } from "./modules/reactor-postfx";
import { buildReactorGeometry, type ReactorGeometryResult } from "./modules/reactor-geometry";
import { createReactorStateDriver, type SceneUpdateResult } from "./modules/reactor-state-driver";
import { computeReactorGtaoWorldBounds } from "./modules/reactor-state-driver-dirty";
import { invalidateGtaoExcludedObjectsForScene } from "./modules/reactor-postfx-scissor";
import {
  detectGpuCapabilities,
  sanitizeConfigForCapabilities,
} from "./modules/reactor-gpu-capabilities";
import { ReactorTextureRegistry } from "./modules/reactor-texture-registry";
import {
  createGraphicsQualityManager,
  type GraphicsQualityManager,
} from "./modules/reactor-quality-manager";
import { createAdaptiveTransitionCapture } from "./modules/reactor-adaptive-transition-capture";
import { resolveEffectiveFxaa } from "./modules/reactor-postfx-shaders";
import {
  createReactorRuntimeProfiler,
  estimateGpuResourceMemoryBytes,
  type ReactorRuntimeProfiler,
  type RuntimeProfilerSnapshot,
} from "./modules/reactor-runtime-profiler";
import {
  createDisplayRefreshSource,
  createFramePacer,
  isJsPacerActivelyThrottling,
  resolveReactorSchedule,
  type ReactorScheduleDecision,
} from "./modules/reactor-frame-scheduler";
import { getDiagnosticLockOwner } from "../../features/settings/logic/diagnostic-execution-lock";
import {
  getActiveDiagnosticFlags,
  recordDiagnosticFrameSample,
} from "../../features/settings/composables/useRenderBottleneckDiag";
import {
  attachStage1Diagnostics,
  DEFAULT_REACTOR_CAMERA,
  type Stage1DiagnosticsController,
} from "./modules/reactor-stage1-diagnostics";
import type {
  DiagnosticFrameSampleEvent,
  ReactorGpuAuditBridge,
  ReactorValidationCapturePort,
} from "./modules/reactor-diagnostics-types";
import type { ReactorBenchmarkController } from "./modules/reactor-benchmark.types";
import { getRuntimeBuildMetadata } from "../../../shared/config/build-metadata";
import {
  registerReactorValidationCapturePort,
  registerReactorGpuAuditBridge,
  recordReactorCompletedFrame,
  cancelAllPendingReactorFrameWaiters,
} from "./modules/reactor-stage1-diagnostics-registry";

let qualityWatcherSuppressionCount = 0;

export function acquireQualityWatcherSuppression(): () => void {
  qualityWatcherSuppressionCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    qualityWatcherSuppressionCount = Math.max(0, qualityWatcherSuppressionCount - 1);
  };
}

export function isQualityWatcherSuppressed(): boolean {
  return qualityWatcherSuppressionCount > 0;
}

export interface ReactorProps {
  state?: ReactorState;
  intensity?: number;
  coreCenter?: { x: number; y: number };
  coreScale?: number;
}

export function useReactor3D(
  container: Ref<HTMLElement | null>,
  reactorWrapperEl: Ref<HTMLElement | null>,
  props: ReactorProps
) {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const systemStore = useSystemStore();
  const performanceStore = usePerformanceStore();

  const isWebglContextLost = ref(false);

  let audioPollInterval: number | null = null;
  let hybridScheduleTimer: ReturnType<typeof setTimeout> | null = null;
  let nextTickWasTimerThrottled = false;

  const displayRefreshSource = createDisplayRefreshSource();
  const framePacer = createFramePacer();
  let cleanupDisplayFreqListener: (() => void) | null = null;

  // Multi-band FFT Frequency Targets
  let bassTarget = 0;
  let midTarget = 0;
  let trebleTarget = 0;
  let currentAudioTarget = 0;
  const reusableAudioTargets = {
    bassTarget: 0,
    midTarget: 0,
    trebleTarget: 0,
    currentAudioTarget: 0,
  };

  let animationFrameId: number | null = null;
  let isPageVisible = !document.hidden;
  let resizeObserver: ResizeObserver | null = null;

  // Scene & Subsystem References
  let scene: THREE.Scene | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let onContextLost: ((event: Event) => void) | null = null;
  let onContextRestored: (() => void) | null = null;
  let materials: ReactorMaterials | null = null;
  let lighting: ReactorLighting | null = null;
  let particles: ReactorParticles | null = null;
  let postfx: ReactorPostFX | null = null;
  let geometry: ReactorGeometryResult | null = null;
  let textureRegistry: ReactorTextureRegistry | null = null;
  let qualityManager: GraphicsQualityManager | null = null;
  let runtimeProfiler: ReactorRuntimeProfiler | null = null;
  let stage1Diagnostics: Stage1DiagnosticsController | null = null;
  let unregisterValidationCapturePort: (() => void) | null = null;
  let unregisterGpuAuditBridge: (() => void) | null = null;
  let cleanupDevDebugBridge: (() => void) | null = null;
  let devBridgeInitGeneration = 0;
  let benchmarkAutoAdjustOverride: boolean | null = null;
  let benchmarkController: ReactorBenchmarkController | null = null;
  let stateDriver: ReturnType<typeof createReactorStateDriver> | null = null;

  let detachProfilerObserver: (() => void) | null = null;
  const diagnosticSampleSubscribers = new Set<(sample: DiagnosticFrameSampleEvent) => void>();
  let lastCompletedParticleCount: number | null = null;
  let runtimeDisposed = false;

  const clock = new THREE.Clock();
  let renderFrameId = 0;
  const reactorCenterScratch = new THREE.Vector3();
  const reactorBaseLocalScratch = new THREE.Vector3();
  const reactorParentScaleScratch = new THREE.Vector3();
  let hasStoredBasePos = false;
  let lastBasePosX = 0;
  let lastBasePosY = 0;
  let lastBasePosZ = 0;
  const REACTOR_GTAO_BOUNDING_RADIUS = 7.2;

  const storeBasePosition = (baseX: number, baseY: number, baseZ: number) => {
    lastBasePosX = baseX;
    lastBasePosY = baseY;
    lastBasePosZ = baseZ;
    hasStoredBasePos = true;
  };

  const updateGtaoScissorForReactor = () => {
    if (!postfx?.updateGtaoScissor || !geometry?.reactorGroup) return;
    if (hasStoredBasePos) {
      reactorBaseLocalScratch.set(lastBasePosX, lastBasePosY, lastBasePosZ);
    } else {
      reactorBaseLocalScratch.copy(geometry.reactorGroup.position);
    }
    const worldRadius = computeReactorGtaoWorldBounds(
      geometry.reactorGroup,
      reactorBaseLocalScratch,
      REACTOR_GTAO_BOUNDING_RADIUS,
      reactorCenterScratch,
      reactorParentScaleScratch
    );
    postfx.updateGtaoScissor(reactorCenterScratch, worldRadius);
  };

  // ==========================================
  // Audio Polling (FFT Multi-Band Decomposition)
  // ==========================================
  const startAudioPolling = () => {
    if (audioPollInterval || !settingsStore.isAudioReactive || !isPageVisible) return;

    audioPollInterval = window.setInterval(() => {
      if (!settingsStore.isAudioReactive) {
        bassTarget = 0;
        midTarget = 0;
        trebleTarget = 0;
        currentAudioTarget = 0;
        return;
      }

      // Priority 1: Check actual TTS sound playing state regardless of reactorState
      const isTtsActive = audioManager.isTtsPlaying();
      const state = props.state || uiStore.reactorState;
      const isMicActive = !isTtsActive && (
        state === "listening" ||
        uiStore.isListening ||
        (uiStore.conversationCountdown != null && uiStore.conversationCountdown > 0)
      );

      // DIAGNOSTIC LOGGING FOR SOURCE SWITCHING
      const currentSource = isTtsActive ? 'tts' : (isMicActive ? 'mic' : 'idle');
      if ((window as any)._lastAudioSourceState !== currentSource) {
        (window as any)._lastAudioSourceState = currentSource;
        console.log(`[Reactor] Audio source switched to: ${currentSource} (isTtsPlaying=${isTtsActive}, state=${state})`);
      }

      if (isTtsActive) {
        // Active TTS audio element stream analysis
        const bands = audioManager.getFrequencyBands('tts');
        bassTarget = bands.bass;
        midTarget = bands.mid;
        trebleTarget = bands.treble;
        currentAudioTarget = bands.total > 0 ? bands.total : (audioManager.currentVolume?.value || 0);
      } else if (isMicActive) {
        // Active microphone stream analysis
        const micBands = audioManager.getFrequencyBands('mic');
        bassTarget = micBands.bass;
        midTarget = micBands.mid;
        trebleTarget = micBands.treble;
        currentAudioTarget = micBands.total;
      } else {
        bassTarget = 0;
        midTarget = 0;
        trebleTarget = 0;
        currentAudioTarget = 0;
      }
    }, 66);
  };

  const stopAudioPolling = () => {
    if (audioPollInterval) {
      window.clearInterval(audioPollInterval);
      audioPollInterval = null;
    }
    bassTarget = 0;
    midTarget = 0;
    trebleTarget = 0;
    currentAudioTarget = 0;
  };

  // Manual Pulse Trigger
  watch(
    () => uiStore.pulseTrigger,
    () => {
      if (stateDriver) stateDriver.triggerPulse();
    }
  );

  // Color Theme updates
  watch(() => settingsStore.reactorColorTheme, (theme) => {
    if (materials) applyThemeToMaterials(theme, materials);
  }, { immediate: true });

  let lastCaptureSchedule: ReactorScheduleDecision | null = null;
  const adaptiveCapture = createAdaptiveTransitionCapture({
    getUserBaseConfig: () => settingsStore.graphicsConfig ?? null,
    getEffectiveConfig: () => qualityManager?.getEffectiveConfigRef() ?? null,
    getRequestedMsaaSamples: () => qualityManager?.getRequestedMsaaSamples?.() ?? settingsStore.graphicsConfig?.msaaSamples ?? null,
    getCapabilities: () => qualityManager?.capabilities ?? null,
    getQualityManagerSnapshot: () => qualityManager?.getQualityManagerSnapshot() ?? null,
    getCurrentStep: () => qualityManager?.getDegradationStep() ?? null,
    getBottleneck: () => qualityManager?.getBottleneckState().kind ?? 'unknown',
    getActiveReason: () => settingsStore.adaptiveRuntimeState.activeReason ?? null,
    getAutoAdjustGraphics: () => (benchmarkAutoAdjustOverride !== null ? benchmarkAutoAdjustOverride : Boolean(settingsStore.autoAdjustGraphics)),
    getGpuTimerSupported: () => runtimeProfiler?.getSnapshot()?.gpuTimerSupported ?? qualityManager?.capabilities.supportsDisjointTimerQuery ?? null,
    getThrottleState: () => ({
      intentionalThrottleReason: lastCaptureSchedule?.intentionalThrottleReason ?? 'none',
      isDiagnosticActive: lastCaptureSchedule?.intentionalThrottleReason === 'diagnostic',
      isBenchmarkModeActive: qualityManager?.isBenchmarkModeActive() ?? false,
    }),
  });
  const captureHandle = {
    start: adaptiveCapture.start, stop: adaptiveCapture.stop, reset: adaptiveCapture.reset,
    isActive: adaptiveCapture.isActive, getReport: adaptiveCapture.getReport, toMarkdown: adaptiveCapture.toMarkdown,
  };
  if (typeof globalThis !== 'undefined') (globalThis as any).__ARC_ADAPTIVE_CAPTURE__ = captureHandle;

  const syncAdaptiveTelemetry = (
    activeReason?: string | null,
    schedule?: ReactorScheduleDecision,
    existingSnap?: RuntimeProfilerSnapshot
  ) => {
    if (!qualityManager) return;
    const caps = qualityManager.capabilities;
    const effCfg = qualityManager.getEffectiveConfigRef();
    const useHalfFloatList =
      effCfg.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer;
    const supportedTiers = useHalfFloatList
      ? (caps.supportedMsaaTiersHalfFloat ?? [])
      : (caps.supportedMsaaTiersUnsignedByte ?? []);
    const formatMaxMsaa =
      supportedTiers.length > 0 ? supportedTiers[supportedTiers.length - 1] : 0;
    const profSnap = existingSnap ?? runtimeProfiler?.getSnapshot();
    const displayState = displayRefreshSource.getCurrent();
    const rafCadence = displayRefreshSource.getObservedRafCadence();
    const bottleneck = qualityManager.getBottleneckState();
    const requestedMsaaSamples =
      postfx?.getAntialiasingState?.()?.requestedMsaaSamples ??
      qualityManager.getRequestedMsaaSamples?.() ??
      effCfg.msaaSamples;

    settingsStore.updateAdaptiveRuntimeState({
      capabilitiesReady: true,
      gpuName: caps.rendererName,
      isSoftwareGl: caps.isSoftwareGl,
      gpuTimerSupported: profSnap ? profSnap.gpuTimerSupported : caps.supportsDisjointTimerQuery,
      maxMsaaSamples: formatMaxMsaa,
      supportedMsaaTiers: [...supportedTiers],
      maxAnisotropy: caps.maxAnisotropy,
      maxTextureSize: caps.maxTextureSize,
      supportsHalfFloatColorBuffer: caps.supportsHalfFloatColorBuffer,
      degradationStep: qualityManager.getDegradationStep(),
      effectiveRenderScale: effCfg.renderScale,
      effectiveMsaaSamples: effCfg.msaaSamples,
      effectiveFxaaEnabled: resolveEffectiveFxaa(
        effCfg.fxaaEnabled,
        effCfg.msaaSamples,
        requestedMsaaSamples
      ),
      bottleneckClass: bottleneck.kind,
      headroomConfirmed: bottleneck.headroomConfirmed,
      displayRefreshStatus: displayState.status,
      displayRefreshHz: displayState.hz,
      displayRefreshSource: displayState.source,
      observedRafHz: rafCadence.hz,
      effectiveTargetFps: schedule ? schedule.effectiveFps : null,
      intentionalThrottleReason: schedule ? schedule.intentionalThrottleReason : 'none',
      gpuFrameTimeMs: profSnap?.gpuSampleValid ? (profSnap.lastGpuTimeMs ?? null) : null,
      gpuTimeMs: profSnap?.lastGpuTimeMs ?? null,
      gpuSampleValid: profSnap?.gpuSampleValid ?? false,
      cpuUpdateMs:
        profSnap?.cpuUpdate.avg !== null && profSnap?.cpuUpdate.avg !== undefined
          ? Number(profSnap.cpuUpdate.avg.toFixed(2))
          : null,
      cpuSubmitMs:
        profSnap?.cpuSubmit.avg !== null && profSnap?.cpuSubmit.avg !== undefined
          ? Number(profSnap.cpuSubmit.avg.toFixed(2))
          : null,
      frameIntervalP95Ms:
        profSnap?.rawActiveFrameInterval.p95 !== null && profSnap?.rawActiveFrameInterval.p95 !== undefined
          ? Number(profSnap.rawActiveFrameInterval.p95.toFixed(2))
          : null,
      frameIntervalP99Ms:
        profSnap?.rawActiveFrameInterval.p99 !== null && profSnap?.rawActiveFrameInterval.p99 !== undefined
          ? Number(profSnap.rawActiveFrameInterval.p99.toFixed(2))
          : null,
      estimatedResourceMemoryBytes: profSnap?.estimatedResourceMemoryBytes?.totalBytes ?? null,
      ...(activeReason !== undefined ? { activeReason } : {}),
    });
  };

  // Granular Graphics Config & Showcase Override via centralized GraphicsQualityManager
  watch(
    () => settingsStore.graphicsConfig,
    (cfg) => {
      if (qualityWatcherSuppressionCount > 0 || !cfg || !qualityManager) return;
      if (benchmarkController?.isRunning()) {
        benchmarkController.cancel('user_config_changed');
        return;
      }
      qualityManager.applyBaseConfig(cfg);
      syncAdaptiveTelemetry(null);
    },
    { deep: true }
  );

  watch(
    () => settingsStore.showcaseActive,
    (active) => {
      if (qualityWatcherSuppressionCount > 0 || !qualityManager) return;
      if (benchmarkController?.isRunning()) {
        benchmarkController.cancel(active ? 'showcase_activated' : 'user_config_changed');
        return;
      }
      qualityManager.setShowcaseOverride(active);
      syncAdaptiveTelemetry(null);
    }
  );

  const ecoStore = useEcoStore();

  watch(() => settingsStore.isAudioReactive, (enabled) => {
    if (enabled && isPageVisible) startAudioPolling();
    else stopAudioPolling();
  });

  const cancelScheduledFrame = () => {
    if (hybridScheduleTimer !== null) {
      clearTimeout(hybridScheduleTimer);
      hybridScheduleTimer = null;
    }
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
  };

  const shouldRenderReactor = () => {
    const docHidden = typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden");
    const hasDiagnosticLease = Boolean(stage1Diagnostics?.isRenderLeaseActive());
    const tabAllowsRender = uiStore.activeTab === 'core' || hasDiagnosticLease;
    return !docHidden && tabAllowsRender && ecoStore.currentEcoState !== 'hidden' && !ecoStore.isHidden && !isWebglContextLost.value;
  };

  const getCurrentSchedule = (): ReactorScheduleDecision => {
    const isDiagnosticActive =
      getDiagnosticLockOwner() !== null ||
      getActiveDiagnosticFlags().overrideActive === true ||
      Boolean(stage1Diagnostics?.isRenderLeaseActive());
    const policy = performanceStore.policy;
    return resolveReactorSchedule({
      isHidden: !shouldRenderReactor(),
      isContextLost: isWebglContextLost.value,
      isDiagnosticActive,
      policyMode: policy.mode,
      policyTargetFps: policy.targetFps,
      isOperatorOverride: performanceStore.isOperatorOverride,
      isEcoIdleThrottled: ecoStore.currentEcoState === 'idle',
      isHighComputeLoad: Boolean(uiStore.isHighComputeLoad),
      userTargetFps: settingsStore.targetFps,
      appliedDisableVsync: Boolean(settingsStore.appliedDisableVsync),
      displayRefreshState: displayRefreshSource.getCurrent(),
    });
  };

  const notifyProfilerOfPause = () => {
    const docHidden = typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden");
    if (docHidden || ecoStore.currentEcoState === 'hidden' || ecoStore.isHidden) {
      runtimeProfiler?.notifyHiddenPeriod();
    } else {
      runtimeProfiler?.notifySchedulerPaused();
    }
  };

  const scheduleNextFrame = (schedule: ReactorScheduleDecision, delayMs: number) => {
    if (schedule.paused) {
      notifyProfilerOfPause();
      cancelScheduledFrame();
      return;
    }
    if (schedule.shouldUseTimerHybrid && delayMs > 4) {
      nextTickWasTimerThrottled = true;
      const sleepMs = Math.max(4, Math.floor(delayMs - 2));
      hybridScheduleTimer = setTimeout(() => {
        hybridScheduleTimer = null;
        if (shouldRenderReactor() && stateDriver) {
          animationFrameId = requestAnimationFrame(animate);
        }
      }, sleepMs);
    } else {
      nextTickWasTimerThrottled = false;
      animationFrameId = requestAnimationFrame(animate);
    }
  };

  // Page Visibility, Focus & UI state: Stop animation loop on hidden state or minimized window, resume immediately on return
  const handleVisibilityChange = () => {
    isPageVisible = shouldRenderReactor();
    if (isPageVisible) {
      clock.getDelta();
      framePacer.reset(performance.now());
      displayRefreshSource.resetObservedRaf();
      startAudioPolling();
      if (renderer) renderer.setAnimationLoop(null);
      if (animationFrameId === null && hybridScheduleTimer === null && renderer && stateDriver) {
        nextTickWasTimerThrottled = false;
        animationFrameId = requestAnimationFrame(animate);
      }
    } else {
      notifyProfilerOfPause();
      benchmarkController?.cancel('visibility_lost');
      stopAudioPolling();
      cancelScheduledFrame();
      if (renderer) {
        renderer.setAnimationLoop(null);
      }
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("blur", handleVisibilityChange);
    window.addEventListener("focus", handleVisibilityChange);
  }
  watch(() => uiStore.activeTab, () => {
    handleVisibilityChange();
  });

  watch(
    [() => ecoStore.currentEcoState, () => ecoStore.isHidden],
    () => {
      handleVisibilityChange();
    }
  );

  watch(isWebglContextLost, (lost) => {
    if (lost) {
      runtimeProfiler?.notifySchedulerPaused();
      stopAudioPolling();
      cancelScheduledFrame();
      if (renderer) {
        renderer.setAnimationLoop(null);
      }
    } else {
      handleVisibilityChange();
    }
  });

  // ==========================================
  // Main Animation Loop (Single Owner of composer.render())
  // ==========================================
  let lastTelemetryPublishMs = 0;

  const animate = (time: number = performance.now()) => {
    animationFrameId = null;
    const nowMs = Number.isFinite(time) && time > 0 ? time : performance.now();
    const wasTimerThrottled = nextTickWasTimerThrottled;
    nextTickWasTimerThrottled = false;

    const schedule = getCurrentSchedule();
    if (schedule.paused || !stateDriver || !renderer || !postfx) {
      notifyProfilerOfPause();
      cancelScheduledFrame();
      return;
    }

    displayRefreshSource.recordRafTimestamp(nowMs, wasTimerThrottled);

    const pace = framePacer.shouldRenderFrame(nowMs, schedule);
    scheduleNextFrame(schedule, pace.nextTimerDelayMs);
    const pacerThrottled = wasTimerThrottled || isJsPacerActivelyThrottling(schedule, pace);
    if (pacerThrottled) {
      runtimeProfiler?.notifyPacerThrottled();
    }
    if (!pace.shouldRender) return;

    const delta = pace.deltaSec;
    runtimeProfiler?.beginMeasuredFrame(nowMs, { crossedJsThrottling: pacerThrottled });

    const tUpdateStart = performance.now();
    const sceneRes = stateDriver.updateScene(delta);
    const cpuUpdateMs = performance.now() - tUpdateStart;
    if (!sceneRes.ok) {
      runtimeProfiler?.abortMeasuredFrame('render_error');
      return;
    }
    storeBasePosition(sceneRes.basePosX, sceneRes.basePosY, sceneRes.basePosZ);

    const diagPreOk = stage1Diagnostics ? stage1Diagnostics.applyPreRenderOverrides() : true;
    if (!diagPreOk) {
      runtimeProfiler?.abortMeasuredFrame('scheduler_paused');
      return;
    }

    if (sceneRes.shadowInvalidationRequired && lighting?.isManualShadowCachingEnabled?.()) {
      lighting.invalidateShadowMap?.(renderer);
    }
    if (sceneRes.reactorTransformChanged) {
      updateGtaoScissorForReactor();
    }

    const gl = renderer.getContext();
    if (gl && typeof gl.isContextLost === "function" && gl.isContextLost()) {
      runtimeProfiler?.abortMeasuredFrame('context_lost');
      return;
    }

    renderFrameId += 1;
    lighting?.recordShadowEligibleFrame?.(renderer);

    const tSubmitStart = performance.now();
    try {
      if (runtimeProfiler && runtimeProfiler.getGpuTimingMode() === 'pass_diagnostic') {
        runtimeProfiler.renderComposerWithPassDiagnostics(postfx.composer, renderer, nowMs, delta);
      } else {
        runtimeProfiler?.beginFrameGpuQuery(nowMs);
        try {
          postfx.composer.render();
        } finally {
          runtimeProfiler?.endFrameGpuQuery();
        }
      }
    } catch (err) {
      console.warn("[Reactor3D] Primary composer.render() failed:", err);
      runtimeProfiler?.abortMeasuredFrame('render_error');
      return;
    }
    const cpuSubmitMs = performance.now() - tSubmitStart;
    lastCompletedParticleCount = sceneRes.activeParticles;
    runtimeProfiler?.endMeasuredFrame(nowMs, cpuUpdateMs, cpuSubmitMs);

    recordReactorCompletedFrame();
    if (import.meta.env?.DEV && typeof window !== "undefined") {
      (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
    }

    if (nowMs - lastTelemetryPublishMs >= 250) {
      lastTelemetryPublishMs = nowMs;
      const effCfg = qualityManager?.getEffectiveConfigRef() ?? settingsStore.graphicsConfig;
      const memTarget = postfx.getMemoryTargetInfo?.();
      if (runtimeProfiler && memTarget) {
        runtimeProfiler.setEstimatedResourceMemory(
          estimateGpuResourceMemoryBytes({
            ...memTarget,
            shadowEnabled: renderer.shadowMap.enabled,
            shadowMapSize: lighting?.getCurrentShadowMapSize?.() ?? 0,
            pmremQuality: effCfg.pmremQuality,
            texturesBytes: textureRegistry?.getEstimatedTextureMemoryBytes() ?? 0,
          })
        );
      }

      const snap = runtimeProfiler?.getSnapshot(nowMs);
      const measuredFps =
        snap?.achievedAppFps !== null && snap?.achievedAppFps !== undefined
          ? Math.round(snap.achievedAppFps)
          : null;
      const measuredFrameTime =
        snap?.rawActiveFrameInterval.avg !== null && snap?.rawActiveFrameInterval.avg !== undefined
          ? parseFloat(snap.rawActiveFrameInterval.avg.toFixed(1))
          : null;
      const measuredThreeTime =
        snap?.cpuUpdate.avg !== null &&
        snap?.cpuUpdate.avg !== undefined &&
        snap?.cpuSubmit.avg !== null &&
        snap?.cpuSubmit.avg !== undefined
          ? parseFloat((snap.cpuUpdate.avg + snap.cpuSubmit.avg).toFixed(1))
          : null;
      const measuredDrawCalls = snap ? snap.rendererInfo.calls : (renderer.info?.render?.calls ?? null);
      const displayState = displayRefreshSource.getCurrent();
      const rafCadence = displayRefreshSource.getObservedRafCadence();

      if (qualityManager && snap) {
        const res = qualityManager.evaluateAdaptiveFrameSample({
          fps: snap.achievedAppFps,
          threeUpdateTimeMs: measuredThreeTime,
          nowMs,
          autoAdjustGraphics:
            benchmarkAutoAdjustOverride !== null
              ? benchmarkAutoAdjustOverride
              : Boolean(settingsStore.autoAdjustGraphics),
          isDiagnosticActive: schedule.intentionalThrottleReason === 'diagnostic',
          isHighComputeLoad: Boolean(uiStore.isHighComputeLoad),
          isEcoIdleThrottled: ecoStore.currentEcoState === 'idle',
          expectedTargetFps: schedule.budgetTargetFps,
          intentionalThrottleReason: schedule.intentionalThrottleReason,
          cpuUpdateMs: snap.cpuUpdate.avg,
          cpuSubmitMs: snap.cpuSubmit.avg,
          gpuTimeMs: snap.lastGpuTimeMs,
          gpuSampleValid: snap.gpuSampleValid,
          gpuSampleAgeMs: snap.gpuSampleAgeMs,
          gpuTimerSupported: snap.gpuTimerSupported,
          frameIntervalP50Ms: snap.rawActiveFrameInterval.p50,
          frameIntervalSampleCount: snap.rawActiveFrameInterval.sampleCount,
          frameIntervalP95Ms: snap.rawActiveFrameInterval.p95,
          displayRefreshHz: displayState.status === 'known' ? displayState.hz : null,
          displayRefreshStatus: displayState.status,
          gpuTimingMode: snap.gpuTimingMode,
        });
        syncAdaptiveTelemetry(res.changed ? res.activeReason : undefined, schedule, snap);
        lastCaptureSchedule = schedule;
        if (adaptiveCapture.isActive()) {
          try {
            adaptiveCapture.recordEvaluation({
              nowMs, currentStep: res.step, bottleneck: res.bottleneck, activeReason: res.activeReason,
              autoAdjustGraphics: benchmarkAutoAdjustOverride !== null ? benchmarkAutoAdjustOverride : Boolean(settingsStore.autoAdjustGraphics),
              intentionalThrottleReason: schedule.intentionalThrottleReason,
              isDiagnosticActive: schedule.intentionalThrottleReason === 'diagnostic',
              isBenchmarkModeActive: qualityManager.isBenchmarkModeActive(),
              fps: snap.achievedAppFps, frameIntervalP50Ms: snap.rawActiveFrameInterval.p50,
              frameIntervalP95Ms: snap.rawActiveFrameInterval.p95, frameIntervalSampleCount: snap.rawActiveFrameInterval.sampleCount,
              cpuUpdateMs: snap.cpuUpdate.avg, cpuSubmitMs: snap.cpuSubmit.avg,
              budgetTargetFps: schedule.budgetTargetFps, effectiveTargetFps: schedule.effectiveFps,
              displayRefreshStatus: displayState.status, displayRefreshHz: displayState.hz,
            });
          } catch {}
        }
      }

      const bottleneck = qualityManager?.getBottleneckState();
      const estMb = snap?.estimatedResourceMemoryBytes
        ? Number((snap.estimatedResourceMemoryBytes.totalBytes / (1024 * 1024)).toFixed(1))
        : null;

      uiStore.updateProfilerStats({
        fps: measuredFps,
        frameTime: measuredFrameTime,
        dpr: parseFloat((renderer.getPixelRatio() || 1).toFixed(2)),
        drawCalls: measuredDrawCalls,
        particleCount: sceneRes.activeParticles,
        threeUpdateTime: measuredThreeTime,
        cpuUpdateMs:
          snap?.cpuUpdate.avg !== null && snap?.cpuUpdate.avg !== undefined
            ? parseFloat(snap.cpuUpdate.avg.toFixed(2))
            : null,
        cpuSubmitMs:
          snap?.cpuSubmit.avg !== null && snap?.cpuSubmit.avg !== undefined
            ? parseFloat(snap.cpuSubmit.avg.toFixed(2))
            : null,
        gpuTimeMs:
          snap?.gpuSampleValid && snap.lastGpuTimeMs !== null
            ? parseFloat(snap.lastGpuTimeMs.toFixed(2))
            : null,
        gpuSampleValid: snap?.gpuSampleValid ?? false,
        frameTimeP95:
          snap?.rawActiveFrameInterval.p95 !== null && snap?.rawActiveFrameInterval.p95 !== undefined
            ? parseFloat(snap.rawActiveFrameInterval.p95.toFixed(1))
            : null,
        frameTimeP99:
          snap?.rawActiveFrameInterval.p99 !== null && snap?.rawActiveFrameInterval.p99 !== undefined
            ? parseFloat(snap.rawActiveFrameInterval.p99.toFixed(1))
            : null,
        bottleneckClass: bottleneck?.kind ?? 'unknown',
        displayRefreshHz: displayState.hz,
        displayRefreshStatus: displayState.status,
        observedRafHz: rafCadence.hz,
        effectiveTargetFps: schedule.effectiveFps,
        estimatedResourceMemoryMb: estMb,
      });

      const cpuLoad = systemStore.isReady ? systemStore.metrics.cpuLoad : null;
      const gpuLoad = systemStore.isReady ? (systemStore.metrics.gpuLoad ?? null) : null;
      recordDiagnosticFrameSample({
        fps: measuredFps,
        frameTime: measuredFrameTime,
        threeUpdateTime: measuredThreeTime,
        drawCalls: measuredDrawCalls,
        particleCount: sceneRes.activeParticles,
        cpuLoad,
        gpuLoad,
        cpuUpdateMs: snap?.cpuUpdate.avg ?? null,
        cpuSubmitMs: snap?.cpuSubmit.avg ?? null,
        gpuTimeMs: snap?.gpuSampleValid ? snap.lastGpuTimeMs : null,
        frameTimeP95: snap?.rawActiveFrameInterval.p95 ?? null,
        frameTimeP99: snap?.rawActiveFrameInterval.p99 ?? null,
      });
    }
  };

  // ==========================================
  // Three.js Cleanup
  // ==========================================
  const cleanUpThree = () => {
    runtimeDisposed = true;
    cancelScheduledFrame();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }

    cancelAllPendingReactorFrameWaiters("Reactor disposed");
    qualityWatcherSuppressionCount = 0;

    benchmarkController?.cancel('reactor_disposed');
    benchmarkController = null;
    benchmarkAutoAdjustOverride = null;

    devBridgeInitGeneration += 1;
    cleanupDevDebugBridge?.();
    cleanupDevDebugBridge = null;

    unregisterValidationCapturePort?.();
    unregisterValidationCapturePort = null;

    unregisterGpuAuditBridge?.();
    unregisterGpuAuditBridge = null;

    detachProfilerObserver?.();
    detachProfilerObserver = null;
    diagnosticSampleSubscribers.clear();
    lastCompletedParticleCount = null;

    runtimeProfiler?.dispose();
    runtimeProfiler = null;

    // Single-owner disposal order:
    // 1. QualityManager (Studio PMREM scene.environment)
    // 2. Materials (THREE.Material instances only)
    // 3. Shared Texture Registries & Static Caches (disposed exactly once)
    // 4. Particles & PostFX render targets / passes
    stage1Diagnostics?.dispose();
    stage1Diagnostics = null;

    qualityManager?.dispose();
    qualityManager = null;

    materials?.dispose();
    materials = null;

    textureRegistry?.disposeAll();
    textureRegistry = null;

    clearStaticTextureCache();
    clearThemeTextureCache();

    particles?.dispose();
    particles = null;

    postfx?.dispose();
    postfx = null;

    lighting?.dispose();
    lighting = null;
    geometry = null;
    stateDriver = null;
    hasStoredBasePos = false;

    if (scene) {
      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposedMats = new Set<THREE.Material>();
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        if (mesh.material) {
          const disposeMatOnly = (m: THREE.Material) => {
            if (!disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          };
          if (Array.isArray(mesh.material)) mesh.material.forEach(disposeMatOnly);
          else disposeMatOnly(mesh.material);
        }
      });
      scene.clear();
      scene = null;
    }

    if (renderer) {
      if (onContextLost && renderer.domElement) {
        renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      }
      if (onContextRestored && renderer.domElement) {
        renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      }
      try {
        renderer.dispose();
      } catch {}
      if (renderer.domElement && renderer.domElement.parentElement) {
        renderer.domElement.parentElement.removeChild(renderer.domElement);
      }
      renderer = null;
    }

    if (container.value) {
      container.value.innerHTML = '';
    }
  };

  // ==========================================
  // Three.js Initialization
  // ==========================================
  const initThree = () => {
    if (!container.value) return;

    cleanUpThree();
    runtimeDisposed = false;

    const width = Math.max(container.value.clientWidth || window.innerWidth, 300);
    const height = Math.max(container.value.clientHeight || window.innerHeight, 300);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, width / height, 0.5, 500);
    camera.position.set(...DEFAULT_REACTOR_CAMERA.position);
    camera.lookAt(...DEFAULT_REACTOR_CAMERA.target);

    // antialias: false on default backbuffer because EffectComposer.renderTarget2 owns MSAA
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: false,
        powerPreference: "high-performance",
        failIfMajorPerformanceCaveat: false,
      });
    } catch (err: any) {
      console.warn("[Reactor3D] WebGLRenderer creation failed:", err?.message || err);
      isWebglContextLost.value = true;
      return;
    }

    // WebGLRenderer successfully created - ensure fallback rings are hidden
    isWebglContextLost.value = false;
    renderer.debug.checkShaderErrors = false;
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    // Step 1: GPU Capability Detection & Telemetry
    const caps = detectGpuCapabilities(renderer);
    const initialSafeConfig = sanitizeConfigForCapabilities(settingsStore.graphicsConfig, caps);

    settingsStore.updateAdaptiveRuntimeState({
      gpuName: caps.rendererName,
      isSoftwareGl: caps.isSoftwareGl,
      gpuTimerSupported: caps.supportsDisjointTimerQuery,
      effectiveRenderScale: initialSafeConfig.renderScale,
    });

    const gpuAuditBridge: ReactorGpuAuditBridge = {
      vendor: caps.vendor,
      renderer: caps.rendererName,
      powerPreference: "high-performance",
      capabilities: caps,
      getEffectiveConfig: () => (qualityManager ? qualityManager.getEffectiveConfig() : null),
      getEffectiveRenderScale: () =>
        qualityManager ? qualityManager.getEffectiveRenderScale() : null,
      getPixelRatio: () => (renderer ? renderer.getPixelRatio() : null),
      getAdaptiveOverrides: () =>
        qualityManager ? qualityManager.getAdaptiveOverrides() : null,
      getWebglState: () => {
        if (isWebglContextLost.value) return "lost";
        const gl = renderer?.getContext?.();
        if (!gl) return "unavailable";
        if (typeof gl.isContextLost === "function" && gl.isContextLost()) return "lost";
        return "available";
      },
      getRuntimeDimensions: () => {
        if (!renderer || !postfx || isWebglContextLost.value) return null;
        const gl = renderer.getContext?.();
        if (!gl || (typeof gl.isContextLost === "function" && gl.isContextLost())) {
          return null;
        }
        const drawingBufferWidth = Number(gl.drawingBufferWidth || 0);
        const drawingBufferHeight = Number(gl.drawingBufferHeight || 0);
        const canvasWidth = Number(
          renderer.domElement?.clientWidth || renderer.domElement?.width || 0
        );
        const canvasHeight = Number(
          renderer.domElement?.clientHeight || renderer.domElement?.height || 0
        );
        const bloomRes = postfx.bloomPass?.resolution;
        const bloomTargetWidth = bloomRes ? Math.round(bloomRes.x) : 0;
        const bloomTargetHeight = bloomRes ? Math.round(bloomRes.y) : 0;
        if (
          drawingBufferWidth <= 0 ||
          drawingBufferHeight <= 0 ||
          canvasWidth <= 0 ||
          canvasHeight <= 0 ||
          bloomTargetWidth <= 0 ||
          bloomTargetHeight <= 0
        ) {
          return null;
        }
        return {
          drawingBufferWidth,
          drawingBufferHeight,
          canvasWidth,
          canvasHeight,
          bloomTargetWidth,
          bloomTargetHeight,
        };
      },
      getInfo: () => ({
        calls: renderer?.info?.render?.calls ?? 0,
        triangles: renderer?.info?.render?.triangles ?? 0,
        points: renderer?.info?.render?.points ?? 0,
        lines: renderer?.info?.render?.lines ?? 0,
        frame: renderer?.info?.render?.frame ?? 0,
        geometries: renderer?.info?.memory?.geometries ?? 0,
        textures: renderer?.info?.memory?.textures ?? 0,
      }),
      getRuntimeProfilerSnapshot: () => (runtimeProfiler ? runtimeProfiler.getSnapshot() : null),
      getDisplayRefreshState: () => displayRefreshSource.getCurrent(),
      getObservedRafCadence: () => displayRefreshSource.getObservedRafCadence(),
      setGpuTimingMode: (mode) => {
        runtimeProfiler?.setGpuTimingMode(mode);
      },
      getEnabledPassLabels: () => (postfx?.getEnabledPassLabels ? postfx.getEnabledPassLabels() : []),
    };

    unregisterGpuAuditBridge = registerReactorGpuAuditBridge(gpuAuditBridge);

    if (typeof window !== "undefined" && import.meta.env?.DEV) {
      (window as any).__reactorGpuAudit = gpuAuditBridge;
      console.log(
        `[Reactor3D] GPU: ${caps.vendor} | ${caps.rendererName} | WebGL2=${caps.isWebGL2} | HalfFloat=${caps.supportsHalfFloatColorBuffer} | maxSamples=${caps.maxSamples} | swGL=${caps.isSoftwareGl}`
      );
    }

    onContextLost = (event: Event) => {
      event.preventDefault();
      console.warn("[Reactor3D] WebGL context lost handled with preventDefault.");
      isWebglContextLost.value = true;
      benchmarkController?.cancel('webgl_context_lost');
      runtimeProfiler?.handleContextLost();
      cancelAllPendingReactorFrameWaiters("WebGL context lost");
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      cancelScheduledFrame();
    };
    onContextRestored = () => {
      console.log("[Reactor3D] WebGL context restored.");
      isWebglContextLost.value = false;
      runtimeProfiler?.handleContextRestored();
      clearStaticTextureCache();
      clearThemeTextureCache();
      initThree();
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost, false);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored, false);

    if (typeof window !== 'undefined' && import.meta.env?.DEV) {
      (window as any).__simulateWebglLoss = () => {
        isWebglContextLost.value = true;
        if (animationFrameId !== null) {
          cancelAnimationFrame(animationFrameId);
          animationFrameId = null;
        }
        if (renderer) renderer.forceContextLoss();
      };
      (window as any).__simulateWebglRestore = () => {
        isWebglContextLost.value = false;
        clearStaticTextureCache();
        clearThemeTextureCache();
        initThree();
      };
    }

    container.value.appendChild(renderer.domElement);

    // Instantiate Subsystems under ONE Graphics Engine
    textureRegistry = new ReactorTextureRegistry();
    const bootstrapAniso = Math.min(initialSafeConfig.anisotropy, caps.maxAnisotropy);
    const bootstrapBundle = textureRegistry.getBootstrapBundle(
      bootstrapAniso,
      initialSafeConfig.trilinearFiltering
    );

    const initialHex = themeAccentHex(settingsStore.reactorColorTheme);
    materials = createReactorMaterials(settingsStore.reactorColorTheme, bootstrapBundle);
    lighting = createReactorLighting(scene, initialHex);

    geometry = buildReactorGeometry(
      scene,
      materials,
      lighting,
      settingsStore.graphicsQuality
    );
    lighting.attachShadowCasterHooks?.(geometry.reactorGroup, () => renderFrameId);

    particles = createReactorParticles(
      scene,
      geometry.reactorGroup,
      materials,
      settingsStore.graphicsQuality
    );

    postfx = createReactorPostFX(
      scene,
      camera,
      renderer,
      width,
      height,
      initialSafeConfig,
      caps
    );

    qualityManager = createGraphicsQualityManager({
      renderer,
      scene,
      materials,
      lighting,
      postfx,
      textureRegistry,
      initialConfig: settingsStore.graphicsConfig,
      capabilities: caps,
    });

    if (settingsStore.showcaseActive) {
      qualityManager.setShowcaseOverride(true);
    }

    hasStoredBasePos = false;
    lighting.invalidateShadowMap?.(renderer);
    updateGtaoScissorForReactor();

    runtimeProfiler = createReactorRuntimeProfiler(renderer);
    runtimeProfiler.setTelemetryProviders?.({
      getShadowTelemetry: () => lighting?.getShadowTelemetry?.() ?? null,
      getActiveLightCounts: () => (scene ? lighting?.getActiveLightCounts?.(scene) ?? null : null),
      getAntialiasingSummary: () => {
        const aa = postfx?.getAntialiasingState?.();
        if (!aa) return null;
        return {
          singleResolveMsaa: Boolean(aa.singleResolveMsaa),
          requestedMsaaSamples: aa.requestedMsaaSamples ?? 0,
          runtimeEffectiveMsaa: aa.runtimeEffectiveMsaa ?? aa.sceneTargetSamples ?? aa.renderTarget2Samples,
          sceneTargetSamples: aa.sceneTargetSamples ?? aa.renderTarget2Samples,
          composerReadSamples: aa.renderTarget1Samples,
          composerWriteSamples: aa.renderTarget2Samples,
        };
      },
    });

    syncAdaptiveTelemetry(null);

    stateDriver = createReactorStateDriver({
      scene,
      camera,
      renderer,
      materials,
      lighting,
      particles,
      postfx,
      geometry,
      getEffectiveConfig: () => qualityManager?.getEffectiveConfig() ?? settingsStore.graphicsConfig,
      getEffectiveConfigRef: () => qualityManager?.getEffectiveConfigRef() ?? settingsStore.graphicsConfig,
      externalTelemetryOwned: true,
      getReactorState: () => props.state || uiStore.reactorState,
      getVoiceState: () => getVoiceState(),
      getIntensity: () => props.intensity,
      getCoreCenter: () => props.coreCenter,
      getCoreScale: () => props.coreScale,
      getSettingsStore: () => settingsStore,
      getSystemStore: () => systemStore,
      getUIStore: () => uiStore,
      getAudioTargets: () => {
        reusableAudioTargets.bassTarget = bassTarget;
        reusableAudioTargets.midTarget = midTarget;
        reusableAudioTargets.trebleTarget = trebleTarget;
        reusableAudioTargets.currentAudioTarget = currentAudioTarget;
        return reusableAudioTargets;
      },
    });

    invalidateGtaoExcludedObjectsForScene(scene);

    stage1Diagnostics = attachStage1Diagnostics({
      scene,
      camera,
      renderer,
      materials,
      lighting,
      postfx,
      textureRegistry,
      profiler: runtimeProfiler,
      onRenderLeaseChange: () => handleVisibilityChange(),
    });

    const activeStage1 = stage1Diagnostics;
    const activeQualityManager = qualityManager;
    const activePostfx = postfx;
    const activeTextureRegistry = textureRegistry;
    const activeLighting = lighting;
    const activeStateDriver = stateDriver;

    if (import.meta.env.DEV) {
      const bridgeGen = ++devBridgeInitGeneration;
      const activeRuntimeProfiler = runtimeProfiler;
      void import("./modules/reactor-stage1-debug-bridge")
        .then(({ attachStage1DevDebugBridge }) => {
          if (bridgeGen !== devBridgeInitGeneration || stage1Diagnostics !== activeStage1) {
            return;
          }
          cleanupDevDebugBridge?.();
          cleanupDevDebugBridge = attachStage1DevDebugBridge(activeStage1);
        })
        .catch((err) => {
          if (bridgeGen !== devBridgeInitGeneration || stage1Diagnostics !== activeStage1) {
            return;
          }
          console.warn("[Reactor3D] DEV debug bridge unavailable:", err);
        });

      let pendingBenchmarkInit: Promise<ReactorBenchmarkController> | null = null;
      const ensureBenchmarkController = (): Promise<ReactorBenchmarkController> => {
        if (benchmarkController) return Promise.resolve(benchmarkController);
        if (!pendingBenchmarkInit) {
          pendingBenchmarkInit = import("./modules/reactor-benchmark-runner").then(
            ({ createReactorBenchmarkRunner }) => {
              if (bridgeGen !== devBridgeInitGeneration || qualityManager !== activeQualityManager) {
                throw new Error("Reactor instance was disposed before benchmark runner initialized");
              }
              if (!benchmarkController) {
                benchmarkController = createReactorBenchmarkRunner({
                  qualityManager: activeQualityManager,
                  profiler: activeRuntimeProfiler,
                  textureRegistry: activeTextureRegistry,
                  hasGtaoPass: () => Boolean(activePostfx.gtaoPass),
                  getEnabledPassLabels: () => activePostfx.getEnabledPassLabels?.() ?? [],
                  getWebglState: () => gpuAuditBridge.getWebglState(),
                  isReactorActiveAndVisible: () => shouldRenderReactor(),
                  getUserState: () => ({
                    graphicsConfig: settingsStore.graphicsConfig,
                    graphicsPreset: settingsStore.graphicsPreset,
                    autoAdjustGraphics: Boolean(settingsStore.autoAdjustGraphics),
                    showcaseActive: Boolean(settingsStore.showcaseActive),
                    targetFps: settingsStore.targetFps,
                    appliedDisableVsync: Boolean(settingsStore.appliedDisableVsync),
                  }),
                  getScheduleEnvironment: () => {
                    const schedule = getCurrentSchedule();
                    const displayState = displayRefreshSource.getCurrent();
                    const policy = performanceStore.policy;
                    return {
                      policyMode: policy.mode,
                      policyTargetFps: policy.targetFps,
                      isOperatorOverride: performanceStore.isOperatorOverride,
                      userTargetFps: settingsStore.targetFps,
                      appliedDisableVsync: Boolean(settingsStore.appliedDisableVsync),
                      displayRefreshStatus: displayState.status,
                      displayRefreshHz: displayState.hz,
                      displayRefreshSource: displayState.source,
                      displayCap: schedule.displayCap,
                      ecoState: ecoStore.currentEcoState,
                      ecoHidden: Boolean(ecoStore.isHidden),
                      isHighComputeLoad: Boolean(uiStore.isHighComputeLoad),
                      activeTab: uiStore.activeTab,
                      pageHidden:
                        typeof document !== "undefined" &&
                        (document.hidden || document.visibilityState === "hidden"),
                      paused: schedule.paused,
                      effectiveTargetFps: schedule.effectiveFps,
                      budgetTargetFps: schedule.budgetTargetFps,
                      intentionalThrottleReason: schedule.intentionalThrottleReason,
                    };
                  },
                  setBenchmarkAutoAdjustOverride: (override) => {
                    benchmarkAutoAdjustOverride = override;
                  },
                  getBenchmarkAutoAdjustOverride: () => benchmarkAutoAdjustOverride,
                  getDiagnosticLockOwner: () => getDiagnosticLockOwner(),
                  isStage1RenderLeaseActive: () => Boolean(activeStage1.isRenderLeaseActive()),
                  isValidationIsolationActive: () => Boolean(activeStage1.isValidationIsolationActive()),
                  isBottleneckOverrideActive: () => getActiveDiagnosticFlags().overrideActive === true,
                  syncAdaptiveTelemetry: () => syncAdaptiveTelemetry(undefined, getCurrentSchedule()),
                  getBuildMeta: () => {
                    const meta = getRuntimeBuildMetadata();
                    return {
                      version: meta.version,
                      commit: meta.commit,
                      commitSource: meta.commitSource,
                    };
                  },
                  getEffectiveDpr: () => activePostfx.getEffectiveDpr?.() ?? null,
                  getDrawingBufferSize: () => {
                    if (!renderer) return null;
                    const size = new THREE.Vector2();
                    renderer.getDrawingBufferSize(size);
                    return {
                      width: Math.max(0, Math.round(size.x)),
                      height: Math.max(0, Math.round(size.y)),
                    };
                  },
                  getRuntimeEnvironment: () => ({
                    os: systemStore.info?.os ?? null,
                    electronVersion: systemStore.info?.electronVersion ?? null,
                    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
                    devicePixelRatio:
                      typeof window !== "undefined" &&
                      Number.isFinite(window.devicePixelRatio) &&
                      window.devicePixelRatio > 0
                        ? window.devicePixelRatio
                        : null,
                  }),
                });
              }
              return benchmarkController;
            }
          ).finally(() => {
            pendingBenchmarkInit = null;
          });
        }
        return pendingBenchmarkInit;
      };

      gpuAuditBridge.runBenchmark = async (options) => {
        const ctrl = await ensureBenchmarkController();
        return ctrl.run(options);
      };
      gpuAuditBridge.cancelBenchmark = (reason) => {
        benchmarkController?.cancel(reason);
      };
      gpuAuditBridge.getBenchmarkStatus = () =>
        benchmarkController?.getStatus() ?? {
          status: 'idle',
          mode: null,
          currentStepId: null,
          currentStepLabel: null,
          completedSteps: 0,
          totalSteps: 0,
          startedAtIso: null,
          elapsedMs: 0,
          cancelReason: null,
        };
      gpuAuditBridge.getLastBenchmarkReport = () => benchmarkController?.getLastReport() ?? null;
      gpuAuditBridge.formatBenchmarkReport = (format, report) =>
        benchmarkController?.formatReport(format, report) ?? null;
      gpuAuditBridge.copyBenchmarkReport = async (format, report) => {
        if (!benchmarkController) {
          return {
            ok: false,
            format: format ?? 'markdown',
            method: 'none',
            error: 'No benchmark report available',
          };
        }
        return benchmarkController.copyReport(format, report);
      };
    }

    const activeRuntimeProfiler = runtimeProfiler;
    const ensureProfilerSampleBridge = () => {
      if (detachProfilerObserver || runtimeDisposed || runtimeProfiler !== activeRuntimeProfiler) return;
      detachProfilerObserver = activeRuntimeProfiler.addSampleObserver({
        onFrameSample: (ev) => {
          if (runtimeDisposed || diagnosticSampleSubscribers.size === 0) return;
          const cpuLoadPercent = systemStore.isReady ? systemStore.metrics.cpuLoad : null;
          const gpuLoadPercent = systemStore.isReady ? (systemStore.metrics.gpuLoad ?? null) : null;
          const sample: DiagnosticFrameSampleEvent = {
            nowMs: ev.nowMs,
            gpuTimingMode: ev.gpuTimingMode,
            rawFrameIntervalMs: ev.rawFrameIntervalMs,
            boundedFrameIntervalMs: ev.boundedFrameIntervalMs,
            activeRenderExclusionReason: ev.activeRenderExclusionReason,
            isRenderSampleValid:
              ev.gpuTimingMode === 'frame' &&
              ev.activeRenderExclusionReason === null &&
              ev.rawFrameIntervalMs !== null &&
              Number.isFinite(ev.rawFrameIntervalMs) &&
              ev.rawFrameIntervalMs > 0,
            cpuUpdateMs: ev.cpuUpdateMs,
            cpuSubmitMs: ev.cpuSubmitMs,
            particleCount: lastCompletedParticleCount,
            drawCalls: ev.rendererInfo.calls,
            cpuLoadPercent,
            gpuLoadPercent,
          };
          for (const listener of Array.from(diagnosticSampleSubscribers)) {
            try { listener(sample); } catch {}
          }
        },
      });
    };

    const validationCapturePort: ReactorValidationCapturePort = {
      acquireValidationRenderGate: () => activeStage1.acquireValidationRenderGate(),
      isValidationRenderGateActive: () => activeStage1.isRenderLeaseActive(),
      acquireQualityWatcherSuppression: () => acquireQualityWatcherSuppression(),
      isQualityWatcherSuppressed: () => isQualityWatcherSuppressed(),
      setTransientDiagnosticConfig: (cfg) => {
        activeQualityManager.setTransientDiagnosticConfig(cfg);
      },
      getTransientDiagnosticConfig: () => activeQualityManager.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => activeQualityManager.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: (snap) => {
        activeQualityManager.restoreQualityManagerSnapshot(snap);
        syncAdaptiveTelemetry(snap.activeReason);
      },
      getEffectiveGraphicsConfig: () => activeQualityManager.getEffectiveConfig(),
      getGpuCapabilities: () => activeQualityManager.capabilities,
      getAntialiasingState: () =>
        activePostfx.getAntialiasingState?.() ?? {
          renderTarget1Samples: 0,
          renderTarget2Samples: 0,
          renderTarget1TextureType: THREE.UnsignedByteType,
          renderTarget2TextureType: THREE.UnsignedByteType,
          fxaaPassEnabled: false,
        },
      getActivePbrTier: () => activeTextureRegistry.getActiveTier(),
      getExpectedPbrTier: (res) => activeTextureRegistry.mapRequestedResolutionToTier(res as any),
      enterValidationSession: () => activeStage1.enterValidationSession(),
      applyValidationStageMode: (mode, grayscale) => activeStage1.applyValidationStageMode(mode, grayscale),
      captureValidationSnapshot: () => activeStage1.captureValidationSnapshot(),
      exitValidationSession: (snap) => activeStage1.exitValidationSession(snap),
      isValidationIsolationActive: () => activeStage1.isValidationIsolationActive(),
      isLazyIsolationHelperAllocated: () => activeStage1.isLazyIsolationHelperAllocated(),
      subscribeDiagnosticFrameSamples: (listener) => {
        if (runtimeDisposed || runtimeProfiler !== activeRuntimeProfiler) return () => {};
        diagnosticSampleSubscribers.add(listener);
        ensureProfilerSampleBridge();
        let removed = false;
        return () => {
          if (removed) return;
          removed = true;
          diagnosticSampleSubscribers.delete(listener);
          if (diagnosticSampleSubscribers.size === 0) {
            detachProfilerObserver?.();
            detachProfilerObserver = null;
          }
        };
      },
      getMemoryTargetInfo: () =>
        activePostfx.getMemoryTargetInfo?.() ?? {
          composerWidth: 0,
          composerHeight: 0,
          composerSamples: 0,
          composerIsHalfFloat: false,
          singleResolveMsaa: false,
          sceneMsaaWidth: 0,
          sceneMsaaHeight: 0,
          sceneMsaaSamples: 0,
          emergencyDepthFallbackActive: false,
          gtaoEnabled: false,
          gtaoWidth: 0,
          gtaoHeight: 0,
          bloomEnabled: false,
          bloomWidth: 0,
          bloomHeight: 0,
          bokehAllocated: false,
        },
      getEffectiveDpr: () => activePostfx.getEffectiveDpr(),
      getDiagnosticFrameSampleSubscriberCount: () => diagnosticSampleSubscribers.size,
      setTransientLightingOverride: (override) => {
        activeLighting.setDiagnosticLightingOverride?.(override);
      },
      getTransientLightingOverride: () => activeLighting.getDiagnosticLightingOverride?.() ?? null,
      setDiagnosticFrozenEnergyState: (state) => {
        activeStateDriver.setDiagnosticFrozenEnergyState(state);
      },
      getDiagnosticFrozenEnergyState: () => activeStateDriver.getDiagnosticFrozenEnergyState(),
      getLightingGroupSnapshot: () => {
        if (!activeLighting.getLightingGroupSnapshot) {
          throw new Error('ReactorLighting.getLightingGroupSnapshot is unavailable');
        }
        return activeLighting.getLightingGroupSnapshot(activeStateDriver.getLightingSceneRefs());
      },
      restoreLightingGroupSnapshot: (snap) => {
        activeLighting.restoreLightingGroupSnapshot?.(snap, activeStateDriver.getLightingSceneRefs());
      },
      captureCurrentLightColor: () => activeStateDriver.captureCurrentLightColor(),
      getPrefersReducedMotion: () => activeStateDriver.getPrefersReducedMotion(),
    };

    unregisterValidationCapturePort = registerReactorValidationCapturePort(validationCapturePort);

    // Resize Observer for Stage
    resizeObserver = new ResizeObserver(() => {
      if (!container.value || !postfx) return;
      const w = Math.max(container.value.clientWidth || window.innerWidth, 300);
      const h = Math.max(container.value.clientHeight || window.innerHeight, 300);
      postfx.updateSize(w, h);
      updateGtaoScissorForReactor();
    });
    resizeObserver.observe(container.value);

    // Diagnostic Scene Traverse (GHOST TRAP v3.1 Scene Children Snapshot)
    const sceneObjects: Array<{ name: string; type: string; visible: boolean; isReactorGeometry: boolean }> = [];
    scene.traverse((obj) => {
      sceneObjects.push({
        name: obj.name || 'unnamed',
        type: obj.type,
        visible: obj.visible,
        isReactorGeometry: Boolean(obj.name && (obj.name.startsWith('arc-') || obj.name.includes('reactor'))),
      });
    });
    if (typeof globalThis !== 'undefined') {
      (globalThis as any).__ARC_SCENE_OBJECTS__ = sceneObjects;
      (globalThis as any).__getArcSceneTraverse = () => sceneObjects;
    }

    // Start Loop
    clock.start();
    animate();
  };

  // Watchdog: ensures canvas visibility state is always synchronized when context is OK
  let watchdogInterval: any = null;
  const startCanvasWatchdog = () => {
    if (watchdogInterval) return;
    watchdogInterval = setInterval(() => {
      if (!isWebglContextLost.value && renderer?.domElement && container.value) {
        if (!container.value.contains(renderer.domElement)) {
          container.value.appendChild(renderer.domElement);
        }
      }
    }, 2000);
  };

  const initNativeDisplayRefresh = () => {
    const api = typeof window !== "undefined" ? (window as any).api : undefined;
    if (!api) return;
    if (typeof api.getDisplayFrequency === "function") {
      void Promise.resolve(api.getDisplayFrequency())
        .then((hz: number | null) => {
          displayRefreshSource.setNativeRefreshHz(hz, 'electron_display');
        })
        .catch(() => {});
    }
    if (typeof api.onDisplayFrequencyChanged === "function") {
      cleanupDisplayFreqListener?.();
      cleanupDisplayFreqListener = api.onDisplayFrequencyChanged((hz: number | null) => {
        displayRefreshSource.setNativeRefreshHz(hz, 'electron_display');
      });
    }
  };

  onMounted(() => {
    initNativeDisplayRefresh();
    handleVisibilityChange();
    initThree();
    startAudioPolling();
    startCanvasWatchdog();
  });

  onUnmounted(() => {
    if (watchdogInterval) {
      clearInterval(watchdogInterval);
      watchdogInterval = null;
    }
    cleanupDisplayFreqListener?.();
    cleanupDisplayFreqListener = null;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handleVisibilityChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", handleVisibilityChange);
      window.removeEventListener("focus", handleVisibilityChange);
    }
    stopAudioPolling();
    if (adaptiveCapture.isActive()) adaptiveCapture.stop('unmounted');
    if (typeof globalThis !== 'undefined' && (globalThis as any).__ARC_ADAPTIVE_CAPTURE__ === captureHandle) {
      delete (globalThis as any).__ARC_ADAPTIVE_CAPTURE__;
    }
    cleanUpThree();
  });

  const triggerPulse = () => {
    stateDriver?.triggerPulse();
  };

  if (typeof globalThis !== 'undefined') {
    (globalThis as any).__isWebglContextLost = isWebglContextLost;
    (globalThis as any).__isReactorRafActive = () => animationFrameId !== null || hybridScheduleTimer !== null;
  }

  return {
    triggerPulse,
    isWebglContextLost,
  };
}
