import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import * as THREE from 'three';
import { GRAPHICS_PRESETS, cloneGraphicsConfig, type GraphicsConfig } from '../logic/graphics-presets';
import { createGraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import {
  getPendingReactorFrameWaiterCount,
  registerReactorGpuAuditBridge,
  registerReactorValidationCapturePort,
  recordReactorCompletedFrame,
  resetReactorFrameCounterForTests,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { getDiagnosticLockOwner, releaseDiagnosticExecutionLock } from '../logic/diagnostic-execution-lock';
import { useSettingsStore } from '../stores/settings.store';
import { MALI_ISOLATION_SCHEMA_VERSION } from '../logic/mali-isolation.types';
import { TRANSITION_FRAME_TIMEOUT_MS } from './mali-isolation-step-runner';
import { cancelMaliBottleneckIsolation, runMaliBottleneckIsolation } from './useMaliBottleneckIsolation';

function createMaliCaps(): GpuCapabilities & {
  supportedMsaaTiersHalfFloat: number[];
  supportedMsaaTiersUnsignedByte: number[];
} {
  return {
    vendor: 'ARM',
    rendererName: 'Mali-G57 MC2',
    isWebGL2: true,
    isSoftwareGl: false,
    maxTextureSize: 8192,
    maxAnisotropy: 16,
    maxSamples: 4,
    supportedMsaaTiersHalfFloat: [2, 4],
    supportedMsaaTiersUnsignedByte: [2, 4],
    supportsHalfFloatColorBuffer: true,
    supportsDisjointTimerQuery: false,
    supportsShadows: true,
  };
}

function makeSample(
  rawMs: number | null,
  opts: {
    reason?: 'first_frame_no_prev' | 'non_positive_dt' | 'page_hidden' | 'scheduler_paused' | 'intentional_throttle' | null;
    cpuUpdateMs?: number | null;
    cpuSubmitMs?: number | null;
    drawCalls?: number;
  } = {}
) {
  const reason = opts.reason ?? null;
  const valid = reason === null && rawMs !== null && rawMs > 0;
  return {
    nowMs: performance.now(),
    gpuTimingMode: 'frame' as const,
    rawFrameIntervalMs: rawMs,
    boundedFrameIntervalMs: rawMs !== null ? Math.min(rawMs, 100) : null,
    activeRenderExclusionReason: reason,
    isRenderSampleValid: valid,
    cpuUpdateMs: opts.cpuUpdateMs ?? 5.0,
    cpuSubmitMs: opts.cpuSubmitMs ?? 8.0,
    particleCount: 450,
    drawCalls: opts.drawCalls ?? 150,
    cpuLoadPercent: null,
    gpuLoadPercent: null,
  };
}

function createLocalHarness(opts: {
  effectiveDpr?: (cfg: GraphicsConfig) => number;
  onSetTransientConfig?: (cfg: GraphicsConfig | null) => void;
  onPbrCheck?: (cfg: GraphicsConfig) => void;
  onSubscribe?: (count: number) => void;
  counters?: { allLongStallCount: number; pausedAbortCount: number };
} = {}) {
  const caps = createMaliCaps();
  const qm = createGraphicsQualityManager({
    renderer: {} as THREE.WebGLRenderer,
    scene: new THREE.Scene(),
    materials: { applyPbrBundle: vi.fn(), applyGraphicsConfig: vi.fn() } as any,
    lighting: { applyGraphicsConfig: vi.fn() } as any,
    postfx: { applyGraphicsConfig: vi.fn(), setAdaptiveOverrides: vi.fn() } as any,
    textureRegistry: {
      mapRequestedResolutionToTier: (res: number) => (res <= 512 ? 512 : res <= 1024 ? 1024 : 2048),
      requestTier: vi.fn(),
      updateFiltering: vi.fn(),
    } as any,
    studioEnv: { applyQuality: vi.fn(), getCurrentTexture: () => null, dispose: vi.fn() },
    initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
    capabilities: caps,
  });

  let timingMode: 'frame' | 'pass_diagnostic' = 'frame';
  let subscribeCount = 0;
  const listeners = new Set<(ev: any) => void>();
  const counters = opts.counters ?? { allLongStallCount: 0, pausedAbortCount: 0 };

  const unregBridge = registerReactorGpuAuditBridge({
    vendor: caps.vendor,
    renderer: caps.rendererName,
    powerPreference: 'high-performance',
    capabilities: caps,
    getEffectiveConfig: () => qm.getEffectiveConfig(),
    getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
    getPixelRatio: () => opts.effectiveDpr?.(qm.getEffectiveConfig()) ?? 1.15,
    getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
    getRuntimeDimensions: () => ({
      drawingBufferWidth: 1150,
      drawingBufferHeight: 920,
      canvasWidth: 1000,
      canvasHeight: 800,
      bloomTargetWidth: 575,
      bloomTargetHeight: 460,
    }),
    getWebglState: () => 'available',
    getInfo: () => ({ calls: 150, triangles: 14000, points: 450, lines: 0, frame: 100, geometries: 12, textures: 14 }),
    getRuntimeProfilerSnapshot: () => ({
      gpuTimerSupported: false,
      gpuTimingMode: timingMode,
      gpuSampleValid: false,
      gpuSampleAgeMs: null,
      lastGpuTimeMs: null,
      achievedAppFps: 10,
      rawActiveFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 10 },
      boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 10 },
      allRawIntervalCount: 10,
      allLongStallCount: counters.allLongStallCount,
      hiddenIntervalCount: 0,
      droppedIntervalCount: 0,
      throttledIntervalCount: 0,
      rawFrameIntervalCount: 10,
      activeLongStallCount: counters.allLongStallCount,
      cpuUpdate: { avg: 5, p50: 5, p95: null, p99: null, sampleCount: 10 },
      cpuSubmit: { avg: 8, p50: 8, p95: null, p99: null, sampleCount: 10 },
      gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 },
      diagnosticPassTimingsMs: {},
      rendererInfo: { calls: 150, triangles: 14000, points: 450, lines: 0, geometries: 12, textures: 14 },
      estimatedResourceMemoryBytes: null,
      diagnosticCounters: {
        counterEpoch: 1,
        notifyHiddenPeriodCount: 0,
        notifySchedulerPausedCount: counters.pausedAbortCount,
        notifyPacerThrottledCount: 0,
        abortMeasuredFrameTotal: counters.pausedAbortCount,
        abortMeasuredFrameByReason: {
          scheduler_paused: counters.pausedAbortCount,
          page_hidden: 0,
          context_lost: 0,
          render_error: 0,
        },
        contextLostEventCount: 0,
      },
    }),
    setGpuTimingMode: (m) => { timingMode = m; },
    getEnabledPassLabels: () => ['ArcMsaaScenePass'],
  });

  const unregPort = registerReactorValidationCapturePort({
    acquireValidationRenderGate: () => () => {},
    isValidationRenderGateActive: () => false,
    acquireQualityWatcherSuppression: () => () => {},
    isQualityWatcherSuppressed: () => false,
    setTransientDiagnosticConfig: (cfg) => {
      qm.setTransientDiagnosticConfig(cfg);
      opts.onSetTransientConfig?.(cfg);
    },
    getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
    getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
    restoreQualityManagerSnapshot: (s) => qm.restoreQualityManagerSnapshot(s),
    getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(),
    getGpuCapabilities: () => caps,
    getAntialiasingState: () => ({
      renderTarget1Samples: 0,
      renderTarget2Samples: 0,
      renderTarget1TextureType: THREE.HalfFloatType,
      renderTarget2TextureType: THREE.HalfFloatType,
      fxaaPassEnabled: false,
    }),
    getActivePbrTier: () => {
      opts.onPbrCheck?.(qm.getEffectiveConfig());
      return 2048;
    },
    getExpectedPbrTier: () => 2048,
    enterValidationSession: () => ({} as any),
    applyValidationStageMode: () => {},
    captureValidationSnapshot: () => ({} as any),
    exitValidationSession: () => ({ ok: true, errors: [] }),
    isValidationIsolationActive: () => false,
    isLazyIsolationHelperAllocated: () => false,
    subscribeDiagnosticFrameSamples: (l) => {
      subscribeCount++;
      opts.onSubscribe?.(subscribeCount);
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
    getDiagnosticFrameSampleSubscriberCount: () => listeners.size,
    getEffectiveDpr: () => opts.effectiveDpr?.(qm.getEffectiveConfig()) ?? 1.15,
  });

  const emitFrame = (sample: ReturnType<typeof makeSample>) => {
    for (const l of Array.from(listeners)) l(sample);
    recordReactorCompletedFrame();
  };

  return {
    qm,
    listeners,
    counters,
    getSubscribeCount: () => subscribeCount,
    emitFrame,
    cleanup: () => {
      unregBridge();
      unregPort();
    },
  };
}

describe('ARC-103: Transition Frame Settling & Unified V1 Probe', () => {
  const storeMap = new Map<string, string>();

  beforeEach(() => {
    storeMap.clear();
    vi.stubGlobal('localStorage', {
      get length() { return storeMap.size; },
      clear: () => storeMap.clear(),
      getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
      key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, String(v)); },
      removeItem: (k: string) => { storeMap.delete(k); },
    });
    if (typeof (globalThis as any).window === 'undefined') (globalThis as any).window = globalThis;
    setActivePinia(createPinia());
    useSettingsStore().applyGraphicsPreset('Ultra');
    releaseDiagnosticExecutionLock('mali-isolation-diag');
    resetReactorFrameCounterForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    releaseDiagnosticExecutionLock('mali-isolation-diag');
    resetReactorFrameCounterForTests();
    vi.unstubAllGlobals();
  });

  it('A & B: Delays subscription until transition frame completes and excludes valid transition event from warm-up quota', async () => {
    vi.useFakeTimers();
    const appliedConfigs: Array<GraphicsConfig | null> = [];
    let transitionActive = false;
    let subscribeAtTransition = -1;

    const h = createLocalHarness({
      onSetTransientConfig: (cfg) => {
        appliedConfigs.push(cfg ? cloneGraphicsConfig(cfg) : null);
        if (cfg !== null) transitionActive = true;
      },
    });

    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 3,
      b0WarmupMinMs: 20,
      stepWarmupMinFrames: 3,
      stepWarmupMinMs: 20,
      minValidSamples: 4,
      measureMinMs: 30,
      measureMaxMs: 300,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 500,
      variantIds: ['V11'],
    });

    const completeStep = async (opts: { transitionDelayMs: number; transitionCpuSubmitMs: number; stepFrameMs: number }) => {
      await vi.advanceTimersByTimeAsync(1);
      expect(transitionActive).toBe(true);
      expect(getPendingReactorFrameWaiterCount()).toBe(1);
      expect(h.listeners.size).toBe(0);
      subscribeAtTransition = h.getSubscribeCount();

      await vi.advanceTimersByTimeAsync(opts.transitionDelayMs);
      expect(h.listeners.size).toBe(0);
      expect(h.getSubscribeCount()).toBe(subscribeAtTransition);

      // Valid event delivered BEFORE recordReactorCompletedFrame() on transition frame
      h.emitFrame(makeSample(opts.transitionDelayMs, { cpuSubmitMs: opts.transitionCpuSubmitMs }));
      transitionActive = false;
      await vi.advanceTimersByTimeAsync(0);

      // Subscription must open only after transition frame resolved
      expect(h.getSubscribeCount()).toBe(subscribeAtTransition + 1);
      expect(h.listeners.size).toBe(1);

      // Deliver 2 valid samples (< required 3): warm-up must NOT be finished yet
      h.emitFrame(makeSample(opts.stepFrameMs, { cpuSubmitMs: 7 }));
      await vi.advanceTimersByTimeAsync(15);
      h.emitFrame(makeSample(opts.stepFrameMs, { cpuSubmitMs: 7 }));
      await vi.advanceTimersByTimeAsync(15);
      expect(h.getSubscribeCount()).toBe(subscribeAtTransition + 1); // Still in warm-up!

      // 3rd valid sample completes warm-up -> transitions to measurement subscription
      h.emitFrame(makeSample(opts.stepFrameMs, { cpuSubmitMs: 7 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(h.getSubscribeCount()).toBe(subscribeAtTransition + 2);

      // 4 valid measurement samples over 40ms complete measurement
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(10);
        h.emitFrame(makeSample(opts.stepFrameMs, { cpuSubmitMs: 7 }));
      }
      await vi.advanceTimersByTimeAsync(0);
    };

    try {
      await completeStep({ transitionDelayMs: 4000, transitionCpuSubmitMs: 3980, stepFrameMs: 100 }); // B0
      await completeStep({ transitionDelayMs: 5500, transitionCpuSubmitMs: 5450, stepFrameMs: 100 }); // V11
      await completeStep({ transitionDelayMs: 500, transitionCpuSubmitMs: 10, stepFrameMs: 100 }); // B1
      const report = await runP;
      expect(report?.runState).toBe('completed');
      expect(report?.steps.map((s) => s.stepId)).toEqual(['B0', 'V11', 'B1']);
      const v11 = report!.steps.find((s) => s.stepId === 'V11')!;
      expect(v11.warmupFrames).toBe(3);
      expect(v11.warmupDurationMs).toBeLessThan(1000);
      expect(v11.cpuSubmitAvgMs).toBe(7);
      expect(v11.sampleCount).toBe(4);
      expect(h.listeners.size).toBe(0);
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  const completeNominalStep = async (
    h: ReturnType<typeof createLocalHarness>,
    opts: { warmupFrames?: number; measFrames?: number; frameMs?: number; cpuSubmitMs?: number; transitionDelayMs?: number; transitionSampleMs?: number } = {}
  ) => {
    const warmupFrames = opts.warmupFrames ?? 2;
    const measFrames = opts.measFrames ?? 3;
    const frameMs = opts.frameMs ?? 100;
    const cpuSubmitMs = opts.cpuSubmitMs ?? 8;
    await vi.advanceTimersByTimeAsync(1);
    if (opts.transitionDelayMs) await vi.advanceTimersByTimeAsync(opts.transitionDelayMs);
    h.emitFrame(makeSample(opts.transitionSampleMs ?? frameMs, { cpuSubmitMs }));
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < warmupFrames; i++) {
      await vi.advanceTimersByTimeAsync(10);
      h.emitFrame(makeSample(frameMs, { cpuSubmitMs }));
    }
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < measFrames; i++) {
      await vi.advanceTimersByTimeAsync(10);
      h.emitFrame(makeSample(frameMs, { cpuSubmitMs }));
    }
    await vi.advanceTimersByTimeAsync(0);
  };

  it('C: Rejects with warmup phase, null actualWarmupElapsedMs, and zero events on 15000ms transition event-loop timeout', async () => {
    vi.useFakeTimers();
    let stepApplied: GraphicsConfig | null = null;
    const h = createLocalHarness({
      onSetTransientConfig: (cfg) => { if (cfg) stepApplied = cfg; },
    });

    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 2,
      b0WarmupMinMs: 10,
      stepWarmupMinFrames: 2,
      stepWarmupMinMs: 10,
      minValidSamples: 3,
      measureMinMs: 15,
      measureMaxMs: 200,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 50,
      variantIds: ['V11'],
    });

    try {
      await completeNominalStep(h); // B0
      expect(stepApplied?.glslPlasmaShader).toBe(false); // Now waiting on V11 transition frame
      const subsBeforeV11Wait = h.getSubscribeCount();

      // Advance to 14999ms: still waiting, no sample subscription created
      await vi.advanceTimersByTimeAsync(TRANSITION_FRAME_TIMEOUT_MS - 1);
      expect(getPendingReactorFrameWaiterCount()).toBe(1);
      expect(h.getSubscribeCount()).toBe(subsBeforeV11Wait);

      // Advance remaining 1ms -> 15000ms event-loop timeout fires
      await vi.advanceTimersByTimeAsync(1);
      const report = await runP;

      expect(report?.runState).toBe('failed');
      expect(report?.failedStep?.stepId).toBe('V11');
      expect(report?.failedStep?.failurePhase).toBe('warmup');
      expect(report?.failedStep?.actualWarmupElapsedMs).toBeNull();
      expect(report?.failedStep?.totalEventsObserved).toBe(0);
      expect(report?.failedStep?.errorMessage).toContain(String(TRANSITION_FRAME_TIMEOUT_MS));
      expect(h.getSubscribeCount()).toBe(subsBeforeV11Wait);
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
      expect(report?.restorationStatus).toBe('PASS');
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it('D: Cancels cleanly during transition wait without creating sample subscriptions or leaking waiters', async () => {
    vi.useFakeTimers();
    let inV11 = false;
    const h = createLocalHarness({
      onSetTransientConfig: (cfg) => { inV11 = Boolean(cfg && cfg.glslPlasmaShader === false); },
    });

    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 2,
      b0WarmupMinMs: 10,
      stepWarmupMinFrames: 2,
      stepWarmupMinMs: 10,
      minValidSamples: 3,
      measureMinMs: 15,
      measureMaxMs: 200,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 50,
      variantIds: ['V11'],
    });

    try {
      await completeNominalStep(h); // B0
      expect(inV11).toBe(true);
      expect(getPendingReactorFrameWaiterCount()).toBe(1);
      const subsBeforeCancel = h.getSubscribeCount();

      cancelMaliBottleneckIsolation();
      const report = await runP;

      expect(report?.runState).toBe('cancelled');
      expect(report?.failedStep?.failurePhase).toBe('warmup');
      expect(report?.failedStep?.actualWarmupElapsedMs).toBeNull();
      expect(report?.failedStep?.totalEventsObserved).toBe(0);
      expect(h.getSubscribeCount()).toBe(subsBeforeCancel);
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
      expect(h.listeners.size).toBe(0);
      expect(report?.restorationStatus).toBe('PASS');
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it('E: Unifies V1 unchanged-DPR skip with single config apply and single completed-frame wait', async () => {
    vi.useFakeTimers();
    let v1ConfigCount = 0;
    let v1PbrCount = 0;
    const h = createLocalHarness({
      effectiveDpr: () => 1.15,
      onSetTransientConfig: (cfg) => { if (cfg && cfg.targetDpr === 1.0) v1ConfigCount++; },
      onPbrCheck: (cfg) => { if (cfg.targetDpr === 1.0) v1PbrCount++; },
    });

    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 2,
      b0WarmupMinMs: 10,
      minValidSamples: 3,
      measureMinMs: 15,
      measureMaxMs: 200,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 100,
      variantIds: ['V1'],
    });

    try {
      await completeNominalStep(h); // B0

      // Now in V1 DPR probe: exactly 1 config apply, 1 waiter pending, no warm-up subscription yet
      const subsAfterB0 = h.getSubscribeCount();
      expect(v1ConfigCount).toBe(1);
      expect(v1PbrCount).toBeGreaterThanOrEqual(1);
      expect(getPendingReactorFrameWaiterCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(20);
      h.emitFrame(makeSample(100));
      const report = await runP;

      expect(v1ConfigCount).toBe(1);
      expect(h.getSubscribeCount()).toBe(subsAfterB0); // Zero warm-up/measurement subscription for skipped V1
      expect(report?.schemaVersion).toBe(MALI_ISOLATION_SCHEMA_VERSION);
      expect(report?.runState).toBe('completed');
      expect(report?.steps.map((s) => s.stepId)).toEqual(['B0']);
      expect(report?.screeningResults).toHaveLength(1);
      expect(report?.screeningResults[0].variantId).toBe('V1');
      expect(report?.screeningResults[0].status).toBe('SKIPPED');
      expect(report?.screeningResults[0].skipReason).toBe('effective_dpr_unchanged');
      expect(report?.screeningResults[0].dprProbeDetails).not.toBeNull();
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  it('F: Unifies V1 changed-DPR measurement without second config apply/wait and preserves dprProbeDurationMs', async () => {
    vi.useFakeTimers();
    let v1ConfigCount = 0;
    const h = createLocalHarness({
      effectiveDpr: (cfg) => (cfg.targetDpr === 1.0 ? 1.0 : 1.5),
      onSetTransientConfig: (cfg) => { if (cfg && cfg.targetDpr === 1.0) v1ConfigCount++; },
    });

    // Part 1: Full changed-DPR measurement in single pass
    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 2,
      b0WarmupMinMs: 10,
      stepWarmupMinFrames: 2,
      stepWarmupMinMs: 10,
      minValidSamples: 10,
      measureMinMs: 15,
      measureMaxMs: 200,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 200,
      variantIds: ['V1'],
    });

    try {
      await completeNominalStep(h, { warmupFrames: 2, measFrames: 10 }); // B0

      // V1 single DPR-probe/transition frame
      expect(v1ConfigCount).toBe(1);
      expect(getPendingReactorFrameWaiterCount()).toBe(1);
      const subsBeforeV1Probe = h.getSubscribeCount();

      await vi.advanceTimersByTimeAsync(35);
      h.emitFrame(makeSample(100));
      await vi.advanceTimersByTimeAsync(0);

      // Directly enters V1 warm-up without a 2nd config apply or 2nd frame waiter
      expect(v1ConfigCount).toBe(1);
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
      expect(h.getSubscribeCount()).toBe(subsBeforeV1Probe + 1);

      for (let i = 0; i < 2; i++) {
        await vi.advanceTimersByTimeAsync(10);
        h.emitFrame(makeSample(100));
      }
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(10);
        h.emitFrame(makeSample(100));
      }
      await vi.advanceTimersByTimeAsync(0);

      await completeNominalStep(h, { warmupFrames: 2, measFrames: 10 }); // B1 paired baseline

      const report = await runP;
      expect(v1ConfigCount).toBe(1);
      expect(report?.runState).toBe('completed');
      expect(report?.steps.map((s) => s.stepId)).toEqual(['B0', 'V1', 'B1']);
      expect(report?.screeningResults[0].status).toBe('MEASURED');

      // Part 2: Verify dprProbeDurationMs is preserved on V1 step context when warm-up fails after single probe frame
      v1ConfigCount = 0;
      const failRunP = runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2,
        b0WarmupMinMs: 10,
        stepWarmupMinFrames: 5,
        stepWarmupMinMs: 10,
        minValidSamples: 3,
        measureMinMs: 15,
        measureMaxMs: 200,
        pbrPollIntervalMs: 5,
        frameTimeoutMs: 120,
        variantIds: ['V1'],
      });

      await completeNominalStep(h); // B0

      await vi.advanceTimersByTimeAsync(45);
      h.emitFrame(makeSample(100));
      await vi.advanceTimersByTimeAsync(150); // Warm-up expires with 0 samples
      const failReport = await failRunP;
      expect(v1ConfigCount).toBe(1);
      expect(failReport?.failedStep?.stepId).toBe('V1');
      expect(failReport?.failedStep?.failurePhase).toBe('warmup');
      expect(failReport?.failedStep?.dprProbeDurationMs).toBeGreaterThanOrEqual(45);
    } finally {
      h.cleanup();
    }
  });

  it('G: Preserves V11 end-to-end screening, confirmatory Stage 2, and arc-100-v1 schema with transition exclusion', async () => {
    vi.useFakeTimers();
    let activeIsV11 = false;
    const h = createLocalHarness({
      onSetTransientConfig: (cfg) => { activeIsV11 = Boolean(cfg && cfg.glslPlasmaShader === false); },
    });

    const runP = runMaliBottleneckIsolation({
      b0WarmupMinFrames: 2,
      b0WarmupMinMs: 10,
      stepWarmupMinFrames: 2,
      stepWarmupMinMs: 10,
      minValidSamples: 10,
      measureMinMs: 40,
      measureMaxMs: 400,
      pbrPollIntervalMs: 5,
      frameTimeoutMs: 400,
      variantIds: ['V11'],
    });

    const runStepFrames = async (isVariant: boolean) => {
      await completeNominalStep(h, {
        warmupFrames: 2,
        measFrames: 10,
        frameMs: isVariant ? 25 : 100,
        cpuSubmitMs: isVariant ? 6 : 14,
        transitionDelayMs: isVariant ? 3000 : 20,
        transitionSampleMs: isVariant ? 3000 : 100,
      });
    };

    try {
      await runStepFrames(false); // B0
      expect(activeIsV11).toBe(true);
      await runStepFrames(true);  // V11
      await runStepFrames(false); // B1
      await runStepFrames(false); // Bc0
      await runStepFrames(true);  // Vc1_V11
      await runStepFrames(false); // Bc1

      const report = await runP;
      expect(report?.schemaVersion).toBe(MALI_ISOLATION_SCHEMA_VERSION);
      expect(report?.runState).toBe('completed');
      expect(report?.steps.map((s) => s.stepId)).toEqual(['B0', 'V11', 'B1', 'Bc0', 'Vc1_V11', 'Bc1']);
      const v11Meas = report!.steps.find((s) => s.stepId === 'V11')!;
      expect(v11Meas.cpuSubmitAvgMs).toBe(6);
      expect(report?.screeningResults[0].significantCandidate).toBe(true);
      expect(report?.confirmatoryResults).toHaveLength(1);
      expect(report?.confirmatoryResults[0].effectConfirmed).toBe(true);
      expect(report?.rankedConfirmedBottlenecks.map((b) => b.variantId)).toEqual(['V11']);
    } finally {
      h.cleanup();
    }
  });

  it('H: Separates transition-frame profiler counters from warm-up phaseStartSnap and preserves pre-transition counters on transition failure', async () => {
    vi.useFakeTimers();
    const h = createLocalHarness({ counters: { allLongStallCount: 10, pausedAbortCount: 0 } });

    try {
      // Subcase 1: Transition frame bumps allLongStallCount (+5), then warm-up fails with +2 stalls -> phaseProfilerCounters sees only +2
      const p1 = runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2,
        b0WarmupMinMs: 10,
        stepWarmupMinFrames: 5,
        stepWarmupMinMs: 10,
        minValidSamples: 3,
        measureMinMs: 15,
        measureMaxMs: 200,
        pbrPollIntervalMs: 5,
        frameTimeoutMs: 40,
        variantIds: ['V11'],
      });

      await completeNominalStep(h); // B0 passes cleanly

      // V11 transition frame incurs +5 stalls BEFORE recordReactorCompletedFrame
      h.counters.allLongStallCount += 5;
      h.emitFrame(makeSample(2000));
      await vi.advanceTimersByTimeAsync(0);

      // Warm-up incurs +2 paused aborts / stalls and fails
      h.counters.allLongStallCount += 2;
      h.counters.pausedAbortCount += 2;
      h.emitFrame(makeSample(100, { reason: 'scheduler_paused' }));
      await vi.advanceTimersByTimeAsync(60);

      const r1 = await p1;
      expect(r1?.failedStep?.stepId).toBe('V11');
      expect(r1?.failedStep?.failurePhase).toBe('warmup');
      expect(r1?.failedStep?.phaseProfilerCounters.delta?.allLongStallCount).toBe(2);
      expect(r1?.failedStep?.phaseProfilerCounters.delta?.abortMeasuredFrameTotal).toBe(2);
      expect(r1?.failedStep?.stepProfilerCounters.delta?.allLongStallCount).toBe(7);

      // Subcase 2: Failure DURING transition wait retains pre-transition snapshot & actualWarmupElapsedMs === null
      resetReactorFrameCounterForTests();
      const p2 = runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2,
        b0WarmupMinMs: 10,
        stepWarmupMinFrames: 5,
        stepWarmupMinMs: 10,
        minValidSamples: 3,
        measureMinMs: 15,
        measureMaxMs: 200,
        pbrPollIntervalMs: 5,
        frameTimeoutMs: 40,
        variantIds: ['V11'],
      });

      await completeNominalStep(h); // B0 passes cleanly

      // Stall occurs while waiting for V11 transition frame, then 15000ms timeout hits
      h.counters.allLongStallCount += 3;
      await vi.advanceTimersByTimeAsync(TRANSITION_FRAME_TIMEOUT_MS);

      const r2 = await p2;
      expect(r2?.failedStep?.stepId).toBe('V11');
      expect(r2?.failedStep?.failurePhase).toBe('warmup');
      expect(r2?.failedStep?.actualWarmupElapsedMs).toBeNull();
      expect(r2?.failedStep?.totalEventsObserved).toBe(0);
      expect(r2?.failedStep?.phaseProfilerCounters.delta?.allLongStallCount).toBe(3);
    } finally {
      h.cleanup();
    }
  });
});
