import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import * as THREE from 'three';
import { GRAPHICS_PRESETS, GRAPHICS_STORAGE_KEYS, cloneGraphicsConfig } from './graphics-presets';
import { createGraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import {
  getPendingReactorFrameWaiterCount,
  registerReactorGpuAuditBridge,
  registerReactorValidationCapturePort,
  recordReactorCompletedFrame,
  resetReactorFrameCounterForTests,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { useUIStore } from '../../../stores/ui.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore } from '../stores/settings.store';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from './diagnostic-execution-lock';
import {
  captureRawGraphicsStorage,
  executeTransactionalRestorationR1ToR8,
} from './unified-gpu-diagnostics-restoration';
import {
  MALI_EXCLUDED_FACTORS,
  MALI_ISOLATION_VARIANTS,
  buildMaliVariantConfig,
  classifyDiagnosticSampleEvent,
  computeDualConfigAudit,
  computeMaliProfilerCounterDelta,
  createMaliSampleAccumulator,
  formatMaliReportMarkdown,
} from './mali-isolation-variants';
import { createReactorRuntimeProfiler } from '../../../components/reactor/modules/reactor-runtime-profiler';
import {
  aggregateStepSamples,
  computeDistributionSummary,
  evaluateConfirmatoryPair,
  evaluatePairedScreening,
  selectConfirmatoryCandidates,
} from './mali-isolation-stats';
import {
  cancelMaliBottleneckIsolation,
  copyMaliReportMarkdown,
  isValidActiveRenderSample,
  runMaliBottleneckIsolation,
} from '../composables/useMaliBottleneckIsolation';

function createMaliCaps(overrides: Partial<GpuCapabilities> = {}): GpuCapabilities & {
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
    ...overrides,
  };
}

function makeSample(
  rawMs: number | null,
  opts: {
    valid?: boolean;
    reason?: 'first_frame_no_prev' | 'non_positive_dt' | 'page_hidden' | 'scheduler_paused' | 'intentional_throttle' | null;
    cpuUpdateMs?: number | null;
    cpuSubmitMs?: number | null;
    drawCalls?: number;
  } = {}
) {
  const reason = opts.reason ?? null;
  const valid = opts.valid ?? (reason === null && rawMs !== null && rawMs > 0);
  return {
    nowMs: performance.now(),
    gpuTimingMode: 'frame' as const,
    rawFrameIntervalMs: rawMs,
    boundedFrameIntervalMs: rawMs !== null ? Math.min(rawMs, 100) : null,
    activeRenderExclusionReason: reason,
    isRenderSampleValid: valid,
    cpuUpdateMs: opts.cpuUpdateMs ?? 6.5,
    cpuSubmitMs: opts.cpuSubmitMs ?? 11.0,
    particleCount: 450,
    drawCalls: opts.drawCalls ?? 158,
    cpuLoadPercent: null,
    gpuLoadPercent: null,
  };
}

describe('ARC-100 Mali-G57 Bottleneck Isolation (Preflight, Stats, Restoration, OFAT Orchestrator)', () => {
  const storeMap = new Map<string, string>();
  let setItemSpy: ReturnType<typeof vi.fn>;
  let removeItemSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    storeMap.clear();
    setItemSpy = vi.fn((k: string, v: string) => { storeMap.set(k, String(v)); });
    removeItemSpy = vi.fn((k: string) => { storeMap.delete(k); });
    vi.stubGlobal('localStorage', {
      get length() { return storeMap.size; },
      clear: () => storeMap.clear(),
      getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
      key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
      setItem: setItemSpy,
      removeItem: removeItemSpy,
    });
    if (typeof (globalThis as any).window === 'undefined') {
      (globalThis as any).window = globalThis;
    }
    setActivePinia(createPinia());
    releaseDiagnosticExecutionLock('mali-isolation-diag');
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    resetReactorFrameCounterForTests();
  });

  afterEach(() => {
    releaseDiagnosticExecutionLock('mali-isolation-diag');
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    vi.unstubAllGlobals();
  });

  it('Category C: Zero-write localStorage restoration & R1/R7/R8 generalized lockOwner and gpuTimingMode checks', () => {
    const settingsStore = useSettingsStore();
    const uiStore = useUIStore();
    const ecoStore = useEcoStore();
    localStorage.setItem(GRAPHICS_STORAGE_KEYS.presetV10, 'Ultra');
    localStorage.setItem(GRAPHICS_STORAGE_KEYS.configV10, JSON.stringify(GRAPHICS_PRESETS.Ultra));
    localStorage.setItem(GRAPHICS_STORAGE_KEYS.userSelectedV10, 'true');
    setItemSpy.mockClear();
    removeItemSpy.mockClear();

    let timingMode: 'frame' | 'pass_diagnostic' = 'frame';
    let subCount = 1;
    const setTimingSpy = vi.fn((m: 'frame' | 'pass_diagnostic') => { timingMode = m; });

    expect(tryAcquireDiagnosticExecutionLock('mali-isolation-diag')).toBe(true);
    const snap = {
      graphicsPreset: settingsStore.graphicsPreset,
      graphicsConfig: cloneGraphicsConfig(settingsStore.graphicsConfig),
      hasUserSelectedGraphicsPreset: settingsStore.hasUserSelectedGraphicsPreset,
      graphicsQuality: settingsStore.graphicsQuality,
      renderScale: settingsStore.renderScale,
      adaptiveRuntimeState: settingsStore.adaptiveRuntimeState,
      rawGraphicsStorage: captureRawGraphicsStorage(),
      showcaseActive: false,
      showcaseRemainingSec: 0,
      showcasePreviousTab: null,
      showcaseEmergencyStopGenAtStart: settingsStore.getShowcaseEmergencyStopGeneration(),
      isShowcasePaused: false,
      qualityManagerSnapshot: {
        baseConfig: cloneGraphicsConfig(settingsStore.graphicsConfig),
        showcaseOverrideActive: false,
        transientDiagnosticConfig: null,
        currentStep: 0,
        adaptiveOverrides: {},
        lowFpsStreak: 0,
        highFpsStreak: 0,
        activeReason: null,
        remainingWarmupMs: 0,
        remainingCooldownMs: 0,
      },
      hadPreRunStage1ManualOverrides: false,
      baselineRawListenerCount: 0,
      baselineSampleSubscriberCount: 0,
      baselinePendingFrameWaiterCount: 0,
      initialGpuTimingMode: 'pass_diagnostic' as const,
      uiActiveTab: uiStore.activeTab,
      activeBottleneckStage: 'auto' as const,
      ecoOverrideActiveAtStart: false,
    };

    const res = executeTransactionalRestorationR1ToR8({
      snapshot: snap,
      capturePort: {
        acquireValidationRenderGate: () => () => {},
        isValidationRenderGateActive: () => false,
        acquireQualityWatcherSuppression: () => () => {},
        isQualityWatcherSuppressed: () => false,
        setTransientDiagnosticConfig: () => {},
        getTransientDiagnosticConfig: () => null,
        getQualityManagerSnapshot: () => snap.qualityManagerSnapshot,
        restoreQualityManagerSnapshot: () => {},
        getEffectiveGraphicsConfig: () => snap.graphicsConfig,
        getGpuCapabilities: () => createMaliCaps(),
        getAntialiasingState: () => ({
          renderTarget1Samples: 0, renderTarget2Samples: 0,
          renderTarget1TextureType: THREE.HalfFloatType, renderTarget2TextureType: THREE.HalfFloatType, fxaaPassEnabled: false,
        }),
        getActivePbrTier: () => 2048,
        getExpectedPbrTier: () => 2048,
        enterValidationSession: () => ({} as any),
        applyValidationStageMode: () => {},
        captureValidationSnapshot: () => ({} as any),
        exitValidationSession: () => ({ ok: true, errors: [] }),
        isValidationIsolationActive: () => false,
        isLazyIsolationHelperAllocated: () => false,
        getDiagnosticFrameSampleSubscriberCount: () => subCount,
      },
      gpuBridge: {
        vendor: 'ARM', renderer: 'Mali-G57 MC2', powerPreference: 'high-performance',
        capabilities: createMaliCaps(),
        getEffectiveConfig: () => snap.graphicsConfig, getEffectiveRenderScale: () => 1.15,
        getPixelRatio: () => 1, getAdaptiveOverrides: () => ({}),
        getRuntimeDimensions: () => null, getWebglState: () => 'available',
        getInfo: () => ({ calls: 0, triangles: 0, points: 0, lines: 0, frame: 0, geometries: 0, textures: 0 }),
        getRuntimeProfilerSnapshot: () => ({ gpuTimingMode: timingMode } as any),
        setGpuTimingMode: setTimingSpy,
      },
      settingsStore,
      uiStore,
      ecoStore,
      getActiveRawListenerCleanup: () => () => { subCount = 0; },
      clearActiveRawListenerCleanup: () => {},
      getActiveValidationSnapshot: () => null,
      clearActiveValidationSnapshot: () => {},
      getReleaseShowcasePauseToken: () => null,
      clearReleaseShowcasePauseToken: () => {},
      getReleaseValidationGate: () => null,
      clearReleaseValidationGate: () => {},
      getReleaseEcoOverride: () => null,
      clearReleaseEcoOverride: () => {},
      lockOwner: 'mali-isolation-diag',
      gpuTimingModeToRestore: 'pass_diagnostic',
      warnings: [],
    });

    expect(res.restorationStatus).toBe('PASS');
    expect(getDiagnosticLockOwner()).toBeNull();
    expect(setTimingSpy).toHaveBeenCalledWith('pass_diagnostic');
    expect(timingMode).toBe('pass_diagnostic');
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(removeItemSpy).not.toHaveBeenCalled();
  });

  it('Category D: Preflight fails cleanly without mutating gpuTimingMode, transientConfig, ecoOverride, or renderGate when profiler snapshot/gpuTimingMode missing', async () => {
    const setTimingSpy = vi.fn();
    const setTransientSpy = vi.fn();
    const acquireGateSpy = vi.fn(() => () => {});
    const ecoStore = useEcoStore();
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: 'ARM', renderer: 'Mali-G57 MC2', powerPreference: 'high-performance',
      capabilities: createMaliCaps(),
      getEffectiveConfig: () => cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
      getEffectiveRenderScale: () => 1.15, getPixelRatio: () => 1, getAdaptiveOverrides: () => ({}),
      getRuntimeDimensions: () => null, getWebglState: () => 'available',
      getInfo: () => ({ calls: 0, triangles: 0, points: 0, lines: 0, frame: 0, geometries: 0, textures: 0 }),
      getRuntimeProfilerSnapshot: () => null, // Missing snapshot!
      setGpuTimingMode: setTimingSpy,
    });
    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: acquireGateSpy,
      isValidationRenderGateActive: () => false,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: setTransientSpy,
      getTransientDiagnosticConfig: () => null,
      getQualityManagerSnapshot: () => ({} as any),
      restoreQualityManagerSnapshot: () => {},
      getEffectiveGraphicsConfig: () => cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
      getGpuCapabilities: () => createMaliCaps(),
      getAntialiasingState: () => ({} as any),
      getActivePbrTier: () => 2048,
      getExpectedPbrTier: () => 2048,
      enterValidationSession: () => ({} as any),
      applyValidationStageMode: () => {},
      captureValidationSnapshot: () => ({} as any),
      exitValidationSession: () => ({ ok: true, errors: [] }),
      isValidationIsolationActive: () => false,
      isLazyIsolationHelperAllocated: () => false,
    });

    try {
      const report = await runMaliBottleneckIsolation();
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.restorationSteps).toEqual([]);
      expect(report?.restorationStatus).toBe('FAIL');
      expect(report?.restorationErrors.join(' ')).toContain('R1-R8 restoration was not executed');
      expect(report?.warnings.join(' ')).toContain('R1-R8 restoration was not executed');
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(setTimingSpy).not.toHaveBeenCalled();
      expect(setTransientSpy).not.toHaveBeenCalled();
      expect(acquireGateSpy).not.toHaveBeenCalled();
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(uiStore.activeTab).toBe('settings');
    } finally {
      unregBridge();
      unregPort();
    }
  });

  it('Category E & F (Pure Stats & Variants): savedConfig OFAT derivation, percentile gates N<120 & N>=300, excluded intervals, coupled notes, and reverse Stage 2 confirmation', () => {
    // 1. Variants derive from savedConfig, not hardcoded Ultra
    const customSaved = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    const v4Def = MALI_ISOLATION_VARIANTS.find((v) => v.id === 'V4')!;
    const built = buildMaliVariantConfig(customSaved, v4Def);
    expect(built.aoMode).toBe('off');
    expect(built.textureResolution).toBe(customSaved.textureResolution);
    expect(built.msaaSamples).toBe(customSaved.msaaSamples);

    expect(MALI_EXCLUDED_FACTORS.map((f) => f.factor)).toEqual(['shockwavesEnabled', 'sphericalHarmonics']);
    expect(MALI_ISOLATION_VARIANTS.filter((v) => v.isCoupled).map((v) => v.id)).toEqual(['V5', 'V8', 'V9', 'V11']);

    // 2. Dual-config audit flags pre-run adaptive drift
    const eff = cloneGraphicsConfig(customSaved);
    eff.aoMode = 'off';
    const audit = computeDualConfigAudit({
      savedPreset: 'Balanced',
      savedConfig: customSaved,
      preRunEffectiveConfig: eff,
      qmSnapshot: {
        baseConfig: customSaved,
        showcaseOverrideActive: false,
        transientDiagnosticConfig: null,
        currentStep: 2,
        adaptiveOverrides: { disableAo: true },
        lowFpsStreak: 0,
        highFpsStreak: 0,
        activeReason: 'gpu-bound-step-2',
        remainingWarmupMs: 0,
        remainingCooldownMs: 0,
      },
    });
    expect(audit.preRunAdaptiveDriftDetected).toBe(true);
    expect(audit.savedVsEffectiveDiffs.some((d) => d.field === 'aoMode')).toBe(true);

    // 3. Percentile gating (exact boundaries 119/120 and 299/300)
    const d119 = computeDistributionSummary(Array.from({ length: 119 }, (_, i) => 50 + i));
    expect(d119.p50).not.toBeNull();
    expect(d119.iqr).not.toBeNull();
    expect(d119.p95).toBeNull();
    expect(d119.p99).toBeNull();

    const d120 = computeDistributionSummary(Array.from({ length: 120 }, (_, i) => 50 + i));
    expect(d120.p95).not.toBeNull();
    expect(d120.p99).toBeNull();

    const d299 = computeDistributionSummary(Array.from({ length: 299 }, (_, i) => 20 + i));
    expect(d299.p95).not.toBeNull();
    expect(d299.p99).toBeNull();

    const d300 = computeDistributionSummary(Array.from({ length: 300 }, (_, i) => 20 + i));
    expect(d300.p95).not.toBeNull();
    expect(d300.p99).not.toBeNull();

    // 4. Excluded samples & gpuTimeMs = null when timer unsupported & unaccountedGap calculation
    const eventsWithExclusions = [
      makeSample(500, { reason: 'page_hidden' }),
      makeSample(300, { valid: false, reason: 'scheduler_paused' }),
      ...Array.from({ length: 30 }, () => makeSample(140, { cpuUpdateMs: 5, cpuSubmitMs: 12 })),
    ];
    const step = aggregateStepSamples({
      stepId: 'B0', kind: 'baseline', variantId: null, label: 'Baseline',
      appliedConfig: GRAPHICS_PRESETS.Ultra, effectiveConfig: GRAPHICS_PRESETS.Ultra,
      effectiveDpr: 1.15, effectiveRenderScale: 1.15, drawingBufferWidth: 1000, drawingBufferHeight: 800,
      memoryTargetInfo: null, enabledPassLabels: [], events: eventsWithExclusions,
      startSnap: null, endSnap: null, textureReadiness: 'READY', textureWaitMs: 0,
      warmupFrames: 8, warmupDurationMs: 1500, measurementElapsedMs: 4200,
      minValidSamples: 30, gpuTimerSupported: false, trianglesLast: 12000,
    });
    expect(step.sampleCount).toBe(30);
    expect(step.excludedEventCount).toBe(2);
    expect(step.p50FrameMs).toBe(140);
    expect(step.cpuUpdateAvgMs).toBe(5);
    expect(step.cpuSubmitAvgMs).toBe(12);
    expect(step.unaccountedFrameGapMs).toBe(123);
    expect(step.gpuTimeMs).toBeNull();
    expect(step.stepReliable).toBe(false); // hiddenIntervalCount=1 & droppedIntervalCount=1

    // 5. Screening significance & reverse Stage 2 selection
    const makeCleanStep = (stepId: string, ms: number, variantId: any = null) =>
      aggregateStepSamples({
        stepId, kind: variantId ? 'variant' : 'baseline', variantId, label: stepId,
        appliedConfig: GRAPHICS_PRESETS.Ultra, effectiveConfig: GRAPHICS_PRESETS.Ultra,
        effectiveDpr: 1.15, effectiveRenderScale: 1.15, drawingBufferWidth: 1000, drawingBufferHeight: 800,
        memoryTargetInfo: null, enabledPassLabels: [],
        events: Array.from({ length: 30 }, () => makeSample(ms)),
        startSnap: null, endSnap: null, textureReadiness: 'READY', textureWaitMs: 0,
        warmupFrames: 6, warmupDurationMs: 1000, measurementElapsedMs: 3600,
        minValidSamples: 30, gpuTimerSupported: false, trianglesLast: 12000,
      });

    const b0 = makeCleanStep('B0', 140);
    const v4 = makeCleanStep('V4', 95, 'V4');
    const b1 = makeCleanStep('B1', 142);
    const v8 = makeCleanStep('V8', 65, 'V8');
    const b2 = makeCleanStep('B2', 140);
    const s4 = evaluatePairedScreening({ variant: MALI_ISOLATION_VARIANTS[3], bPre: b0, variantStep: v4, bPost: b1 });
    const s8 = evaluatePairedScreening({ variant: MALI_ISOLATION_VARIANTS[7], bPre: b1, variantStep: v8, bPost: b2 });
    expect(s4.significantCandidate).toBe(true);
    expect(s8.significantCandidate).toBe(true);

    // Reverse magnitude order: smaller speedup (V4 = ~46ms) before larger speedup (V8 = ~76ms)
    const cands = selectConfirmatoryCandidates([s4, s8], 3);
    expect(cands.map((c) => c.variantId)).toEqual(['V4', 'V8']);

    // Confirmation fails when sign flips
    const v4Flipped = makeCleanStep('Vc1_V4', 150, 'V4');
    const confFlipped = evaluateConfirmatoryPair({ screening: s4, reverseOrderIndex: 1, bPre: b0, variantStep: v4Flipped, bPost: b1 });
    expect(confFlipped.effectConfirmed).toBe(false);

    // Baseline drift > 15% invalidates screening reliability & prevents candidate selection
    const driftedPost = makeCleanStep('B3', 175); // 25% drift vs 140ms
    const sDrifted = evaluatePairedScreening({ variant: MALI_ISOLATION_VARIANTS[3], bPre: b0, variantStep: v4, bPost: driftedPost });
    expect((sDrifted.baselineDriftRatio ?? 0) > 0.15).toBe(true);
    expect(sDrifted.measurementReliable).toBe(false);
    expect(sDrifted.significantCandidate).toBe(false);
    expect(sDrifted.unreliableReasons.some((r) => r.startsWith('baseline_drift'))).toBe(true);
  });

  it('Category E & F (End-to-End Orchestrator): V1 DPR unchanged skip omits duplicate baseline, reverse Stage 2 confirms Top bottleneck, 0-candidate completion works, and cancellation restores state', async () => {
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

    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';

    let timingMode: 'frame' | 'pass_diagnostic' = 'pass_diagnostic';
    let gateCount = 0;
    const listeners = new Set<(ev: any) => void>();
    const appliedHistory: string[] = [];

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(),
      getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1.15,
      getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({ drawingBufferWidth: 1150, drawingBufferHeight: 920, canvasWidth: 1000, canvasHeight: 800, bloomTargetWidth: 575, bloomTargetHeight: 460 }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: qm.getEffectiveConfig().msaaSamples === 0 ? 156 : 158, triangles: 14000, points: 450, lines: 0, frame: 100, geometries: 12, textures: 14 }),
      getRuntimeProfilerSnapshot: () => ({
        gpuTimerSupported: false, gpuTimingMode: timingMode, gpuSampleValid: false, gpuSampleAgeMs: null,
        lastGpuTimeMs: null, achievedAppFps: 7,
        rawActiveFrameInterval: { avg: 140, p50: 140, p95: null, p99: null, sampleCount: 30 },
        boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 30 },
        allRawIntervalCount: 30, allLongStallCount: 30, hiddenIntervalCount: 0, droppedIntervalCount: 0, throttledIntervalCount: 0,
        rawFrameIntervalCount: 30, activeLongStallCount: 30,
        cpuUpdate: { avg: 5, p50: 5, p95: null, p99: null, sampleCount: 30 },
        cpuSubmit: { avg: 12, p50: 12, p95: null, p99: null, sampleCount: 30 },
        gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 },
        diagnosticPassTimingsMs: {}, rendererInfo: { calls: 158, triangles: 14000, points: 450, lines: 0, geometries: 12, textures: 14 },
        estimatedResourceMemoryBytes: null,
      }),
      setGpuTimingMode: (m) => { timingMode = m; },
      getEnabledPassLabels: () => (qm.getEffectiveConfig().aoMode === 'off' ? ['ArcMsaaScenePass', 'UnrealBloomPass'] : ['ArcMsaaScenePass', 'GTAOPass', 'UnrealBloomPass']),
    });

    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => { gateCount++; return () => { gateCount = Math.max(0, gateCount - 1); }; },
      isValidationRenderGateActive: () => gateCount > 0,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => {
        qm.setTransientDiagnosticConfig(cfg);
        if (cfg) appliedHistory.push(`ao=${cfg.aoMode},msaa=${cfg.msaaSamples},dpr=${String(cfg.targetDpr)}`);
      },
      getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: (s) => qm.restoreQualityManagerSnapshot(s),
      getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(),
      getGpuCapabilities: () => caps,
      getAntialiasingState: () => ({ renderTarget1Samples: 0, renderTarget2Samples: 0, renderTarget1TextureType: THREE.HalfFloatType, renderTarget2TextureType: THREE.HalfFloatType, fxaaPassEnabled: false }),
      getActivePbrTier: () => 2048,
      getExpectedPbrTier: () => 2048,
      enterValidationSession: () => ({} as any),
      applyValidationStageMode: () => {},
      captureValidationSnapshot: () => ({} as any),
      exitValidationSession: () => ({ ok: true, errors: [] }),
      isValidationIsolationActive: () => false,
      isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
      getDiagnosticFrameSampleSubscriberCount: () => listeners.size,
      // Keep DPR constant regardless of targetDpr to trigger V1 skip!
      getEffectiveDpr: () => 1.15,
      getMemoryTargetInfo: () => ({
        composerWidth: 1150, composerHeight: 920, composerSamples: 0, composerIsHalfFloat: true,
        singleResolveMsaa: true, sceneMsaaWidth: 1150, sceneMsaaHeight: 920,
        sceneMsaaSamples: qm.getEffectiveConfig().msaaSamples, emergencyDepthFallbackActive: false,
        gtaoEnabled: qm.getEffectiveConfig().aoMode !== 'off', gtaoWidth: 575, gtaoHeight: 460,
        bloomEnabled: qm.getEffectiveConfig().bloomEnabled, bloomWidth: 575, bloomHeight: 460, bokehAllocated: false,
      }),
    });

    let simulateZeroBottlenecks = false;
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      const eff = qm.getEffectiveConfig();
      let rawMs = 140;
      if (!simulateZeroBottlenecks) {
        if (eff.aoMode === 'off') rawMs = 95;
        else if (eff.msaaSamples === 0) rawMs = 70;
      }
      const ev = makeSample(rawMs, { drawCalls: eff.msaaSamples === 0 ? 156 : 158 });
      for (const l of Array.from(listeners)) l(ev);
    }, 2);

    try {
      const fastOpts = {
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 10, measureMinMs: 12, measureMaxMs: 500,
        pbrPollIntervalMs: 2, frameTimeoutMs: 500,
        variantIds: ['V1', 'V4', 'V8'] as ('V1' | 'V4' | 'V8')[],
      };

      // 1. V1 skipped (no duplicate B1), V4 & V8 confirmed in reverse order (V4 then V8), V8 ranked #1
      const report1 = await runMaliBottleneckIsolation(fastOpts);
      expect(report1?.runState).toBe('completed');
      expect(report1?.outcomeStatus).toBe('completed_with_confirmed_bottleneck');
      expect(report1?.restorationStatus).toBe('PASS');
      expect(timingMode).toBe('pass_diagnostic'); // Restored from initial mode
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(listeners.size).toBe(0);
      expect(uiStore.activeTab).toBe('settings');

      const v1Screen = report1?.screeningResults.find((r) => r.variantId === 'V1');
      expect(v1Screen?.status).toBe('SKIPPED');
      expect(v1Screen?.skipReason).toBe('effective_dpr_unchanged');
      expect(report1?.steps.map((s) => s.stepId)).toEqual(['B0', 'V4', 'B1', 'V8', 'B2', 'Bc0', 'Vc1_V4', 'Bc1', 'Vc2_V8', 'Bc2']);
      expect(report1?.confirmatoryCandidates).toEqual(['V4', 'V8']); // Reverse magnitude order!
      expect(report1?.rankedConfirmedBottlenecks.map((b) => b.variantId)).toEqual(['V8', 'V4']);
      expect(report1?.rankedConfirmedBottlenecks[0].isCoupled).toBe(true);

      // 2. Markdown clipboard copy works cleanly
      const writeTextSpy = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { userAgent: 'test-ua', clipboard: { writeText: writeTextSpy } });
      expect(await copyMaliReportMarkdown(report1)).toBe(true);
      expect(writeTextSpy).toHaveBeenCalledTimes(1);
      expect(String(writeTextSpy.mock.calls[0][0])).toContain('arc-100-v1');

      // 3. Zero significant candidates -> normal completion with 'no_significant_bottleneck_confirmed'
      simulateZeroBottlenecks = true;
      const reportZero = await runMaliBottleneckIsolation({ ...fastOpts, variantIds: ['V4'] });
      expect(reportZero?.runState).toBe('completed');
      expect(reportZero?.outcomeStatus).toBe('no_significant_bottleneck_confirmed');
      expect(reportZero?.confirmatoryResults).toHaveLength(0);
      expect(reportZero?.restorationStatus).toBe('PASS');

      // 3. Cancellation mid-run restores everything cleanly
      const cancelPromise = runMaliBottleneckIsolation({
        ...fastOpts,
        measureMinMs: 400,
        measureMaxMs: 1000,
        variantIds: ['V4', 'V8'],
      });
      setTimeout(() => cancelMaliBottleneckIsolation(), 15);
      const reportCancelled = await cancelPromise;
      expect(reportCancelled?.runState).toBe('cancelled');
      expect(reportCancelled?.outcomeStatus).toBe('cancelled');
      expect(reportCancelled?.restorationStatus).toBe('PASS');
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(listeners.size).toBe(0);
      expect(timingMode).toBe('pass_diagnostic');
    } finally {
      clearInterval(pump);
      unregBridge();
      unregPort();
    }
  });

  function registerHarness(overrides: {
    initialTimingMode?: 'frame' | 'pass_diagnostic';
    omitSetTimingMode?: boolean;
    noopTimingSwitch?: boolean;
    omitSubscribeSamples?: boolean;
    throwOnAcquireGate?: boolean;
    throwOnRestoreQm?: boolean;
    throwOnGateActiveCheck?: boolean;
    onSubscribe?: (subscribeCount: number) => void;
    onCreate?: (ctx: { listeners: Set<(ev: any) => void>; qm: ReturnType<typeof createGraphicsQualityManager> }) => void;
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

    let timingMode: 'frame' | 'pass_diagnostic' = overrides.initialTimingMode ?? 'pass_diagnostic';
    let gateCount = 0;
    let subscribeCount = 0;
    const listeners = new Set<(ev: any) => void>();
    const setTimingSpy = vi.fn((m: 'frame' | 'pass_diagnostic') => {
      if (!overrides.noopTimingSwitch) timingMode = m;
    });
    const setTransientSpy = vi.fn((cfg: any) => qm.setTransientDiagnosticConfig(cfg));
    const acquireGateSpy = vi.fn(() => {
      if (overrides.throwOnAcquireGate) throw new Error('Simulated render gate acquisition failure');
      gateCount++;
      return () => { gateCount = Math.max(0, gateCount - 1); };
    });

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(),
      getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1.15,
      getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({ drawingBufferWidth: 1150, drawingBufferHeight: 920, canvasWidth: 1000, canvasHeight: 800, bloomTargetWidth: 575, bloomTargetHeight: 460 }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 158, triangles: 14000, points: 450, lines: 0, frame: 100, geometries: 12, textures: 14 }),
      getRuntimeProfilerSnapshot: () => ({
        gpuTimerSupported: false, gpuTimingMode: timingMode, gpuSampleValid: false, gpuSampleAgeMs: null,
        lastGpuTimeMs: null, achievedAppFps: 7,
        rawActiveFrameInterval: { avg: 140, p50: 140, p95: null, p99: null, sampleCount: 30 },
        boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 30 },
        allRawIntervalCount: 30, allLongStallCount: 30, hiddenIntervalCount: 0, droppedIntervalCount: 0, throttledIntervalCount: 0,
        rawFrameIntervalCount: 30, activeLongStallCount: 30,
        cpuUpdate: { avg: 5, p50: 5, p95: null, p99: null, sampleCount: 30 },
        cpuSubmit: { avg: 12, p50: 12, p95: null, p99: null, sampleCount: 30 },
        gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 },
        diagnosticPassTimingsMs: {}, rendererInfo: { calls: 158, triangles: 14000, points: 450, lines: 0, geometries: 12, textures: 14 },
        estimatedResourceMemoryBytes: null,
      }),
      ...(overrides.omitSetTimingMode ? {} : { setGpuTimingMode: setTimingSpy }),
      getEnabledPassLabels: () => ['ArcMsaaScenePass', 'GTAOPass', 'UnrealBloomPass'],
    });

    const restoreQmSpy = vi.fn((s: any) => {
      if (overrides.throwOnRestoreQm) throw new Error('Simulated QualityManager restoration failure');
      qm.restoreQualityManagerSnapshot(s);
    });

    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: acquireGateSpy,
      isValidationRenderGateActive: () => {
        if (overrides.throwOnGateActiveCheck) throw new Error('Simulated unhandled restoration exception');
        return gateCount > 0;
      },
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: setTransientSpy,
      getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: restoreQmSpy,
      getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(),
      getGpuCapabilities: () => caps,
      getAntialiasingState: () => ({ renderTarget1Samples: 0, renderTarget2Samples: 0, renderTarget1TextureType: THREE.HalfFloatType, renderTarget2TextureType: THREE.HalfFloatType, fxaaPassEnabled: false }),
      getActivePbrTier: () => 2048,
      getExpectedPbrTier: () => 2048,
      enterValidationSession: () => ({} as any),
      applyValidationStageMode: () => {},
      captureValidationSnapshot: () => ({} as any),
      exitValidationSession: () => ({ ok: true, errors: [] }),
      isValidationIsolationActive: () => false,
      isLazyIsolationHelperAllocated: () => false,
      ...(overrides.omitSubscribeSamples
        ? {}
        : {
            subscribeDiagnosticFrameSamples: (l: (ev: any) => void) => {
              subscribeCount++;
              overrides.onSubscribe?.(subscribeCount);
              listeners.add(l);
              return () => { listeners.delete(l); };
            },
          }),
      getDiagnosticFrameSampleSubscriberCount: () => listeners.size,
      getEffectiveDpr: () => 1.15,
    });

    overrides.onCreate?.({ listeners, qm });

    return {
      qm,
      listeners,
      getTimingMode: () => timingMode,
      isGateActive: () => gateCount > 0,
      getSubscribeCount: () => subscribeCount,
      setTimingSpy,
      setTransientSpy,
      acquireGateSpy,
      restoreQmSpy,
      cleanup: () => { unregBridge(); unregPort(); },
    };
  }

  it('Regression 1: Showcase active and initially unpaused remains active and unpaused after diagnostic completion', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    settingsStore.requestShowcaseStart('settings');
    expect(settingsStore.showcaseActive).toBe(true);
    expect(settingsStore.isShowcasePaused).toBe(false);

    const h = registerHarness({ initialTimingMode: 'pass_diagnostic' });
    let sawPausedDuringRun = false;
    const pump = setInterval(() => {
      if (settingsStore.isShowcasePaused) sawPausedDuringRun = true;
      recordReactorCompletedFrame();
      const ev = makeSample(140);
      for (const l of Array.from(h.listeners)) l(ev);
    }, 2);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 300,
        pbrPollIntervalMs: 2, frameTimeoutMs: 300,
        variantIds: ['V4'],
      });
      expect(sawPausedDuringRun).toBe(true);
      expect(report?.runState).toBe('completed');
      expect(report?.restorationStatus).toBe('PASS');
      expect(settingsStore.showcaseActive).toBe(true);
      expect(settingsStore.isShowcasePaused).toBe(false);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(pump);
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      h.cleanup();
    }
  });

  it('Regression 2: Showcase active and pre-paused via external token preserves external pause during and after run', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    settingsStore.requestShowcaseStart('settings');
    const releasePreExistingToken = settingsStore.acquireShowcasePauseToken();
    expect(settingsStore.showcaseActive).toBe(true);
    expect(settingsStore.isShowcasePaused).toBe(true);

    const h = registerHarness({ initialTimingMode: 'frame' });
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      const ev = makeSample(140);
      for (const l of Array.from(h.listeners)) l(ev);
    }, 2);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 300,
        pbrPollIntervalMs: 2, frameTimeoutMs: 300,
        variantIds: ['V4'],
      });
      expect(report?.runState).toBe('completed');
      expect(report?.restorationStatus).toBe('PASS');
      expect(settingsStore.showcaseActive).toBe(true);
      expect(settingsStore.isShowcasePaused).toBe(true);

      releasePreExistingToken();
      expect(settingsStore.isShowcasePaused).toBe(false);
    } finally {
      clearInterval(pump);
      releasePreExistingToken();
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      h.cleanup();
    }
  });

  it('Regression 3a: Setup exception after partial resource acquisition triggers complete R1-R8 restoration', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();
    settingsStore.requestShowcaseStart('settings');

    const h = registerHarness({ initialTimingMode: 'pass_diagnostic', throwOnAcquireGate: true });
    try {
      const report = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.restorationSteps).toHaveLength(8);
      expect(report?.restorationStatus).toBe('PASS');
      expect(h.getTimingMode()).toBe('pass_diagnostic');
      expect(uiStore.activeTab).toBe('settings');
      expect(settingsStore.showcaseActive).toBe(true);
      expect(settingsStore.isShowcasePaused).toBe(false);
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(h.isGateActive()).toBe(false);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      h.cleanup();
    }
  });

  it('Regression 3b: Restoration failure reports restorationStatus FAIL and failed runState while releasing resources', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();

    const h = registerHarness({ initialTimingMode: 'pass_diagnostic', throwOnRestoreQm: true });
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      const ev = makeSample(140);
      for (const l of Array.from(h.listeners)) l(ev);
    }, 2);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 300,
        pbrPollIntervalMs: 2, frameTimeoutMs: 300,
        variantIds: ['V4'],
      });
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.restorationStatus).toBe('FAIL');
      expect(report?.restorationErrors.some((e) => e.includes('QualityManager restoration failure'))).toBe(true);
      expect(h.getTimingMode()).toBe('pass_diagnostic');
      expect(uiStore.activeTab).toBe('settings');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(h.isGateActive()).toBe(false);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(pump);
      h.cleanup();
    }
  });

  it('Regression 3c: Unhandled exception inside executeTransactionalRestorationR1ToR8 reports restorationStatus FAIL and releases all tokens/lock via fallback cleanup', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();
    settingsStore.requestShowcaseStart('settings');

    const h = registerHarness({ initialTimingMode: 'pass_diagnostic', throwOnGateActiveCheck: true });
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      const ev = makeSample(140);
      for (const l of Array.from(h.listeners)) l(ev);
    }, 2);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 300,
        pbrPollIntervalMs: 2, frameTimeoutMs: 300,
        variantIds: ['V4'],
      });
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.restorationStatus).toBe('FAIL');
      expect(report?.restorationErrors.some((e) => e.includes('Simulated unhandled restoration exception'))).toBe(true);
      expect(h.getTimingMode()).toBe('pass_diagnostic');
      expect(uiStore.activeTab).toBe('settings');
      expect(settingsStore.isShowcasePaused).toBe(false);
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(h.isGateActive()).toBe(false);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(pump);
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      h.cleanup();
    }
  });

  it('Regression 4: Preflight fails cleanly without mutating state when subscribeDiagnosticFrameSamples is unavailable', async () => {
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();
    const h = registerHarness({ initialTimingMode: 'frame', omitSubscribeSamples: true });

    try {
      const report = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.abortReason).toContain('subscribeDiagnosticFrameSamples');
      expect(report?.restorationSteps).toEqual([]);
      expect(report?.restorationStatus).toBe('FAIL');
      expect(report?.restorationErrors.join(' ')).toContain('R1-R8 restoration was not executed');
      expect(h.setTimingSpy).not.toHaveBeenCalled();
      expect(h.setTransientSpy).not.toHaveBeenCalled();
      expect(h.acquireGateSpy).not.toHaveBeenCalled();
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(uiStore.activeTab).toBe('settings');
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it('Regression 5: Unavailable setGpuTimingMode fails preflight cleanly, and ineffective mode switch enters restoration with zero measurements', async () => {
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();

    // 5a: pass_diagnostic with missing setGpuTimingMode -> side-effect-free preflight failure
    const hMissing = registerHarness({ initialTimingMode: 'pass_diagnostic', omitSetTimingMode: true });
    try {
      const rMissing = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
      expect(rMissing?.runState).toBe('failed');
      expect(rMissing?.outcomeStatus).toBe('aborted_or_failed');
      expect(rMissing?.abortReason).toContain('setGpuTimingMode');
      expect(rMissing?.restorationSteps).toEqual([]);
      expect(rMissing?.restorationStatus).toBe('FAIL');
      expect(rMissing?.restorationErrors.join(' ')).toContain('R1-R8 restoration was not executed');
      expect(hMissing.setTransientSpy).not.toHaveBeenCalled();
      expect(hMissing.acquireGateSpy).not.toHaveBeenCalled();
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(uiStore.activeTab).toBe('settings');
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      hMissing.cleanup();
    }

    // 5b: pass_diagnostic with no-op setGpuTimingMode -> read-back !== 'frame' enters R1-R8 restoration cleanly
    const hNoop = registerHarness({ initialTimingMode: 'pass_diagnostic', noopTimingSwitch: true });
    try {
      const rNoop = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
      expect(rNoop?.runState).toBe('failed');
      expect(rNoop?.outcomeStatus).toBe('aborted_or_failed');
      expect(rNoop?.steps).toHaveLength(0);
      expect(rNoop?.environment.runtimeGpuTimingModeDuringRun).toBeNull();
      expect(rNoop?.restorationSteps).toHaveLength(8);
      expect(rNoop?.restorationStatus).toBe('PASS');
      expect(hNoop.getTimingMode()).toBe('pass_diagnostic');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(uiStore.activeTab).toBe('settings');
      expect(hNoop.isGateActive()).toBe(false);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      hNoop.cleanup();
    }
  });

  it('Regression 6: Excluded or invalid sample events never count toward warm-up frames; waits for required valid active frame samples', async () => {
    expect(isValidActiveRenderSample(makeSample(140, { reason: 'page_hidden' }))).toBe(false);
    expect(isValidActiveRenderSample(makeSample(140, { reason: 'scheduler_paused' }))).toBe(false);
    expect(isValidActiveRenderSample(makeSample(140, { reason: 'intentional_throttle' }))).toBe(false);
    expect(isValidActiveRenderSample({ ...makeSample(140), gpuTimingMode: 'pass_diagnostic' })).toBe(false);
    expect(isValidActiveRenderSample(makeSample(140, { valid: false }))).toBe(false);
    expect(isValidActiveRenderSample(makeSample(0, { valid: true, reason: null }))).toBe(false);
    expect(isValidActiveRenderSample(makeSample(135))).toBe(true);

    let tick = 0;
    let tickAtB0MeasurementSubscribe = 0;
    const h = registerHarness({
      initialTimingMode: 'frame',
      onSubscribe: (subCount) => {
        if (subCount === 2) tickAtB0MeasurementSubscribe = tick;
      },
    });
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      tick++;
      if (tick <= 2) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { reason: 'page_hidden' }));
      } else if (tick <= 4) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { reason: 'scheduler_paused' }));
      } else if (tick <= 6) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { reason: 'intentional_throttle' }));
      } else if (tick <= 8) {
        for (const l of Array.from(h.listeners)) l({ ...makeSample(140), gpuTimingMode: 'pass_diagnostic' });
      } else if (tick <= 10) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { valid: false }));
      } else if (tick <= 12) {
        for (const l of Array.from(h.listeners)) l(makeSample(0, { valid: true, reason: null }));
      } else {
        for (const l of Array.from(h.listeners)) l(makeSample(135));
      }
    }, 3);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 4, b0WarmupMinMs: 5,
        stepWarmupMinFrames: 2, stepWarmupMinMs: 5,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 600,
        pbrPollIntervalMs: 2, frameTimeoutMs: 600,
        variantIds: ['V4'],
      });
      expect(report?.runState).toBe('completed');
      expect(report?.steps).toHaveLength(3);
      const b0 = report!.steps[0];
      expect(b0.warmupFrames).toBeGreaterThanOrEqual(4);
      expect(tickAtB0MeasurementSubscribe).toBeGreaterThanOrEqual(16); // 12 invalid ticks + >=4 valid active 'frame' ticks
      expect(b0.sampleCount).toBeGreaterThanOrEqual(5);
    } finally {
      clearInterval(pump);
      h.cleanup();
    }
  });

  it('Regression 7: Warm-up timeout aborts step before measurement starts, skips subsequent variants, and executes R1-R8 restoration once', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const ecoStore = useEcoStore();
    settingsStore.requestShowcaseStart('settings');

    const h = registerHarness({ initialTimingMode: 'pass_diagnostic' });
    let tick = 0;
    const pump = setInterval(() => {
      recordReactorCompletedFrame();
      tick++;
      // Emit only 2 valid samples total (below b0WarmupMinFrames=6), mixed with excluded/invalid/non-frame/zero-interval events
      if (tick === 1 || tick === 3) {
        for (const l of Array.from(h.listeners)) l(makeSample(135));
      } else if (tick % 5 === 0) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { reason: 'page_hidden' }));
      } else if (tick % 5 === 2) {
        for (const l of Array.from(h.listeners)) l({ ...makeSample(140), gpuTimingMode: 'pass_diagnostic' });
      } else if (tick % 5 === 4) {
        for (const l of Array.from(h.listeners)) l(makeSample(140, { valid: false }));
      } else {
        for (const l of Array.from(h.listeners)) l(makeSample(0, { valid: true, reason: null }));
      }
    }, 3);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 6, b0WarmupMinMs: 5,
        stepWarmupMinFrames: 4, stepWarmupMinMs: 5,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 100,
        pbrPollIntervalMs: 2, frameTimeoutMs: 30,
        variantIds: ['V4', 'V8'],
      });
      expect(report?.runState).toBe('failed');
      expect(report?.outcomeStatus).toBe('aborted_or_failed');
      expect(report?.abortReason).toContain('Warm-up timed out');
      // Only warm-up on B0 subscribed; measurement subscription was never started and no OFAT variants ran
      expect(h.getSubscribeCount()).toBe(1);
      expect(report?.steps).toEqual([]);
      expect(report?.screeningResults).toEqual([]);
      expect(report?.rankedConfirmedBottlenecks).toEqual([]);
      // R1-R8 executed exactly once and passed cleanly
      expect(report?.restorationSteps).toHaveLength(8);
      expect(report?.restorationStatus).toBe('PASS');
      expect(h.restoreQmSpy).toHaveBeenCalledTimes(1);
      expect(h.setTimingSpy.mock.calls).toEqual([['frame'], ['pass_diagnostic']]);
      expect(h.getTimingMode()).toBe('pass_diagnostic');
      expect(uiStore.activeTab).toBe('settings');
      expect(settingsStore.showcaseActive).toBe(true);
      expect(settingsStore.isShowcasePaused).toBe(false);
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(h.isGateActive()).toBe(false);
      expect(h.listeners.size).toBe(0);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(pump);
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      h.cleanup();
    }
  });

  it('ARC-101a: Enforces strict single-category sample classification, invariants, bounded 120-event retention, and counterEpoch delta validation', () => {
    // Priority order when multiple conditions fail simultaneously
    expect(classifyDiagnosticSampleEvent({
      ...makeSample(0, { valid: false, reason: 'page_hidden' }),
      gpuTimingMode: 'pass_diagnostic',
    })).toEqual({ valid: false, reason: 'non_frame_gpu_timing_mode' });

    expect(classifyDiagnosticSampleEvent(makeSample(0, { valid: false, reason: 'scheduler_paused' })))
      .toEqual({ valid: false, reason: 'scheduler_paused' });

    expect(classifyDiagnosticSampleEvent(makeSample(0, { valid: false, reason: null })))
      .toEqual({ valid: false, reason: 'invalid_sample_flag' });

    expect(classifyDiagnosticSampleEvent(makeSample(0, { valid: true, reason: null })))
      .toEqual({ valid: false, reason: 'invalid_raw_interval' });

    expect(classifyDiagnosticSampleEvent(makeSample(16.6, { valid: true, reason: null })))
      .toEqual({ valid: true });

    // Bounded retention (250 events -> first 60 + last 60 = 120, 130 dropped) & invariants
    const acc = createMaliSampleAccumulator(1000);
    for (let i = 1; i <= 250; i++) {
      if (i % 10 === 1) acc.record({ ...makeSample(140), gpuTimingMode: 'pass_diagnostic' }, 1000 + i);
      else if (i % 10 === 2) acc.record(makeSample(140, { reason: 'page_hidden' }), 1000 + i);
      else if (i % 10 === 3) acc.record(makeSample(140, { reason: 'scheduler_paused' }), 1000 + i);
      else if (i % 10 === 4) acc.record(makeSample(140, { reason: 'intentional_throttle' }), 1000 + i);
      else if (i % 10 === 5) acc.record(makeSample(140, { valid: false }), 1000 + i);
      else if (i % 10 === 6) acc.record(makeSample(-5, { valid: true }), 1000 + i);
      else acc.record(makeSample(135), 1000 + i);
    }
    const accSnap = acc.snapshot();
    expect(accSnap.totalEventsObserved).toBe(250);
    expect(accSnap.validEventCount).toBe(100);
    expect(accSnap.invalidEventCount).toBe(150);
    const reasonSum = Object.values(accSnap.invalidEventsByReason).reduce((a, b) => a + b, 0);
    expect(reasonSum).toBe(accSnap.invalidEventCount);
    expect(accSnap.validEventCount + accSnap.invalidEventCount).toBe(accSnap.totalEventsObserved);
    expect(accSnap.retainedEventCap).toBe(120);
    expect(accSnap.retainedEventCount).toBe(120);
    expect(accSnap.droppedRetainedEventCount).toBe(130);
    expect(accSnap.eventsTruncated).toBe(true);
    expect(accSnap.events.slice(0, 60).map((e) => e.seq)).toEqual(Array.from({ length: 60 }, (_, idx) => idx + 1));
    expect(accSnap.events.slice(60).map((e) => e.seq)).toEqual(Array.from({ length: 60 }, (_, idx) => 191 + idx));

    // Counter delta validation cases
    const baseSnap = {
      gpuTimerSupported: false, gpuTimingMode: 'frame' as const, gpuSampleValid: false, gpuSampleAgeMs: null,
      lastGpuTimeMs: null, achievedAppFps: 10,
      rawActiveFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
      boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
      allRawIntervalCount: 5, allLongStallCount: 1, hiddenIntervalCount: 0, droppedIntervalCount: 1,
      throttledIntervalCount: 0, rawFrameIntervalCount: 4, activeLongStallCount: 1,
      cpuUpdate: { avg: 1, p50: 1, p95: null, p99: null, sampleCount: 1 },
      cpuSubmit: { avg: 2, p50: 2, p95: null, p99: null, sampleCount: 1 },
      gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 },
      diagnosticPassTimingsMs: {}, rendererInfo: { calls: 10, triangles: 100, points: 0, lines: 0, geometries: 1, textures: 1 },
      estimatedResourceMemoryBytes: null,
      diagnosticCounters: {
        counterEpoch: 2, notifyHiddenPeriodCount: 1, notifySchedulerPausedCount: 2, notifyPacerThrottledCount: 0,
        abortMeasuredFrameTotal: 3,
        abortMeasuredFrameByReason: { scheduler_paused: 2, page_hidden: 0, context_lost: 0, render_error: 1 },
        contextLostEventCount: 0,
      },
    };
    const nextSnap = {
      ...baseSnap,
      allRawIntervalCount: 7,
      droppedIntervalCount: 2,
      diagnosticCounters: {
        counterEpoch: 2, notifyHiddenPeriodCount: 2, notifySchedulerPausedCount: 5, notifyPacerThrottledCount: 1,
        abortMeasuredFrameTotal: 6,
        abortMeasuredFrameByReason: { scheduler_paused: 4, page_hidden: 1, context_lost: 0, render_error: 1 },
        contextLostEventCount: 1,
      },
    };

    const validDelta = computeMaliProfilerCounterDelta(baseSnap, nextSnap);
    expect(validDelta.deltaValid).toBe(true);
    expect(validDelta.invalidationReason).toBeNull();
    expect(validDelta.delta?.abortMeasuredFrameTotal).toBe(3);
    expect(validDelta.delta?.abortMeasuredFrameByReason).toEqual({ scheduler_paused: 2, page_hidden: 1, context_lost: 0, render_error: 0 });
    expect(validDelta.delta?.contextLostEventCount).toBe(1);
    expect(validDelta.delta?.notifySchedulerPausedCount).toBe(3);
    expect(validDelta.delta?.droppedIntervalCount).toBe(1);

    expect(computeMaliProfilerCounterDelta(null, nextSnap)).toMatchObject({ deltaValid: false, invalidationReason: 'missing_snapshot', delta: null });
    const noDcSnap = { ...baseSnap };
    delete (noDcSnap as any).diagnosticCounters;
    expect(computeMaliProfilerCounterDelta(noDcSnap, nextSnap)).toMatchObject({ deltaValid: false, invalidationReason: 'missing_diagnostic_counters', delta: null });

    const epochMismatchSnap = { ...nextSnap, diagnosticCounters: { ...nextSnap.diagnosticCounters, counterEpoch: 3 } };
    expect(computeMaliProfilerCounterDelta(baseSnap, epochMismatchSnap)).toMatchObject({ deltaValid: false, invalidationReason: 'counter_epoch_mismatch', delta: null });

    const negSnap = { ...nextSnap, diagnosticCounters: { ...nextSnap.diagnosticCounters, abortMeasuredFrameTotal: 1 } };
    expect(computeMaliProfilerCounterDelta(baseSnap, negSnap)).toMatchObject({ deltaValid: false, invalidationReason: 'negative_counter_delta', delta: null });
  });

  it('ARC-101b: Preserves failedStep on V5 warm-up timeout, captures profiler deltas & restorationDurationMs & configuredTargetFps, and formats Markdown (10+10 and legacy compatibility)', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    settingsStore.targetFps = '120';

    const mockGlRenderer: any = {
      capabilities: { isWebGL2: false },
      getContext: () => null,
      info: { autoReset: true, render: { calls: 0, triangles: 0, points: 0, lines: 0, frame: 0 }, memory: { geometries: 0, textures: 0 }, reset: vi.fn() },
    };
    const profiler = createReactorRuntimeProfiler(mockGlRenderer);
    profiler.setGpuTimingMode('pass_diagnostic');

    const caps = createMaliCaps();
    const qm = createGraphicsQualityManager({
      renderer: {} as THREE.WebGLRenderer, scene: new THREE.Scene(),
      materials: { applyPbrBundle: vi.fn(), applyGraphicsConfig: vi.fn() } as any,
      lighting: { applyGraphicsConfig: vi.fn() } as any,
      postfx: { applyGraphicsConfig: vi.fn(), setAdaptiveOverrides: vi.fn() } as any,
      textureRegistry: { mapRequestedResolutionToTier: () => 2048, requestTier: vi.fn(), updateFiltering: vi.fn() } as any,
      studioEnv: { applyQuality: vi.fn(), getCurrentTexture: () => null, dispose: vi.fn() },
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra), capabilities: caps,
    });

    const listeners = new Set<(ev: any) => void>();
    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(), getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1.15, getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({ drawingBufferWidth: 1150, drawingBufferHeight: 920, canvasWidth: 1000, canvasHeight: 800, bloomTargetWidth: 575, bloomTargetHeight: 460 }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 150, triangles: 14000, points: 450, lines: 0, frame: 100, geometries: 12, textures: 14 }),
      getRuntimeProfilerSnapshot: () => profiler.getSnapshot(),
      setGpuTimingMode: (m) => profiler.setGpuTimingMode(m),
      getEnabledPassLabels: () => ['ArcMsaaScenePass'],
    });
    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => () => {}, isValidationRenderGateActive: () => false,
      acquireQualityWatcherSuppression: () => () => {}, isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => qm.setTransientDiagnosticConfig(cfg),
      getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: (s) => qm.restoreQualityManagerSnapshot(s),
      getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(), getGpuCapabilities: () => caps,
      getAntialiasingState: () => ({ renderTarget1Samples: 0, renderTarget2Samples: 0, renderTarget1TextureType: THREE.HalfFloatType, renderTarget2TextureType: THREE.HalfFloatType, fxaaPassEnabled: false }),
      getActivePbrTier: () => 2048, getExpectedPbrTier: () => 2048,
      enterValidationSession: () => ({} as any), applyValidationStageMode: () => {},
      captureValidationSnapshot: () => ({} as any), exitValidationSession: () => ({ ok: true, errors: [] }),
      isValidationIsolationActive: () => false, isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
      getDiagnosticFrameSampleSubscriberCount: () => listeners.size, getEffectiveDpr: () => 1.15,
    });

    let v5TransitionCompleted = false;
    let v5Events = 0;
    const pump = setInterval(() => {
      const eff = qm.getEffectiveConfig();
      if (eff.shadowQuality === 'off') {
        if (!v5TransitionCompleted) {
          if (listeners.size === 0) {
            v5TransitionCompleted = true;
            recordReactorCompletedFrame();
          }
          return;
        }
        v5Events++;
        // Emit >20 events on V5 warm-up (2 valid + 23 scheduler_paused/aborts) to verify Markdown 10+10 slicing
        if (v5Events <= 2) {
          for (const l of Array.from(listeners)) l(makeSample(120));
        } else if (v5Events <= 25) {
          profiler.notifySchedulerPaused();
          profiler.abortMeasuredFrame('scheduler_paused');
          for (const l of Array.from(listeners)) l(makeSample(120, { reason: 'scheduler_paused' }));
        }
        recordReactorCompletedFrame();
        return;
      }
      for (const l of Array.from(listeners)) l(makeSample(140));
      recordReactorCompletedFrame();
    }, 2);

    try {
      const report = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4, stepWarmupMinFrames: 5, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 10, measureMaxMs: 200,
        pbrPollIntervalMs: 2, frameTimeoutMs: 90, variantIds: ['V4', 'V5'],
      });
      expect(report?.runState).toBe('failed');
      expect(report?.environment.configuredTargetFps).toBe('120');
      expect(typeof report?.restorationDurationMs).toBe('number');
      expect(report?.restorationDurationMs).toBeGreaterThanOrEqual(0);
      expect(report?.restorationStatus).toBe('PASS');
      // B0, V4, B1 completed; V5 failed on warm-up and is NOT in report.steps
      expect(report?.steps.map((s) => s.stepId)).toEqual(['B0', 'V4', 'B1']);
      expect(report?.failedStep).not.toBeNull();
      const fs = report!.failedStep!;
      expect(fs.stepId).toBe('V5');
      expect(fs.variantId).toBe('V5');
      expect(fs.failurePhase).toBe('warmup');
      expect(fs.configApplyDurationMs).toBeGreaterThanOrEqual(0);
      expect(fs.pbrWaitDurationMs).toBeGreaterThanOrEqual(0);
      expect(fs.textureReadiness).toBe('READY');
      expect(fs.requestedWarmupFrames).toBe(5);
      expect(fs.validEventCount).toBe(2);
      expect(fs.invalidEventCount).toBe(23);
      expect(fs.totalEventsObserved).toBe(25);
      expect(fs.invalidEventsByReason.scheduler_paused).toBe(23);
      expect(fs.phaseProfilerCounters.deltaValid).toBe(true);
      expect(fs.phaseProfilerCounters.delta?.abortMeasuredFrameTotal).toBe(23);
      expect(fs.phaseProfilerCounters.delta?.abortMeasuredFrameByReason.scheduler_paused).toBe(23);
      expect(fs.phaseProfilerCounters.delta?.notifySchedulerPausedCount).toBe(23);

      const md = formatMaliReportMarkdown(report!);
      expect(md).toContain('Target FPS: 120');
      expect(md).toContain('## Failed Step Diagnostics');
      expect(md).toContain('5 retained events omitted in Markdown');
      expect(md).toContain('complete retained array exported in JSON');

      // Legacy arc-100-v1 report without new optional fields formats cleanly
      const legacyReport = JSON.parse(JSON.stringify(report));
      delete legacyReport.failedStep;
      delete legacyReport.restorationDurationMs;
      delete legacyReport.environment.configuredTargetFps;
      const legacyMd = formatMaliReportMarkdown(legacyReport);
      expect(legacyMd).toContain('Target FPS: unknown');
      expect(legacyMd).not.toContain('## Failed Step Diagnostics');
    } finally {
      clearInterval(pump);
      unregBridge();
      unregPort();
      profiler.dispose();
    }
  });

  it('ARC-101c: Captures failedStep for measurement cancellation, V1 DPR probe timeout, PBR wait abort, and synchronous config_apply exception', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Ultra');
    settingsStore.targetFps = '60';

    // 1. Measurement interruption (DiagnosticAbortError via cancelMaliBottleneckIsolation)
    const hMeas = registerHarness({ initialTimingMode: 'frame' });
    let pump = setInterval(() => {
      recordReactorCompletedFrame();
      for (const l of Array.from(hMeas.listeners)) l(makeSample(130));
    }, 2);
    try {
      const p = runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4, stepWarmupMinFrames: 2, stepWarmupMinMs: 4,
        minValidSamples: 500, measureMinMs: 500, measureMaxMs: 1000, pbrPollIntervalMs: 2, frameTimeoutMs: 200, variantIds: ['V4'],
      });
      setTimeout(() => cancelMaliBottleneckIsolation(), 20);
      const rCancelled = await p;
      expect(rCancelled?.runState).toBe('cancelled');
      expect(rCancelled?.environment.configuredTargetFps).toBe('60');
      expect(rCancelled?.restorationDurationMs).toBeGreaterThanOrEqual(0);
      expect(rCancelled?.failedStep?.failurePhase).toBe('measurement');
      expect(rCancelled?.failedStep?.totalEventsObserved).toBeGreaterThan(0);
      expect(rCancelled?.failedStep?.actualMeasurementElapsedMs).toBeGreaterThanOrEqual(0);
    } finally {
      clearInterval(pump);
      hMeas.cleanup();
    }

    // 2. V1 DPR probe timeout (B0 completes with frames, pump stops before V1 waits for completed frame)
    const hDpr = registerHarness({ initialTimingMode: 'frame' });
    let allowDprPump = true;
    const dprPump = setInterval(() => {
      if (!allowDprPump) return;
      for (const l of Array.from(hDpr.listeners)) l(makeSample(140));
      recordReactorCompletedFrame();
    }, 2);
    try {
      const origSetCfg = hDpr.qm.setTransientDiagnosticConfig.bind(hDpr.qm);
      vi.spyOn(hDpr.qm, 'setTransientDiagnosticConfig').mockImplementation((cfg) => {
        origSetCfg(cfg);
        if (cfg && cfg.targetDpr === 1.0) allowDprPump = false;
      });
      const rDpr = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2,
        b0WarmupMinMs: 4,
        minValidSamples: 5,
        measureMinMs: 8,
        measureMaxMs: 200,
        pbrPollIntervalMs: 2,
        frameTimeoutMs: 25,
        variantIds: ['V1'],
      });
      expect(rDpr?.runState).toBe('failed');
      expect(rDpr?.steps.map((s) => s.stepId)).toEqual(['B0']);
      expect(rDpr?.failedStep?.stepId).toBe('V1');
      expect(rDpr?.failedStep?.failurePhase).toBe('dpr_probe');
      expect(rDpr?.failedStep?.dprProbeDurationMs).toBeGreaterThanOrEqual(0);
      expect(rDpr?.failedStep?.totalEventsObserved).toBe(0);
      expect(rDpr?.failedStep?.actualWarmupElapsedMs).toBeNull();
      expect(rDpr?.restorationStatus).toBe('PASS');
      expect(getPendingReactorFrameWaiterCount()).toBe(0);
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(dprPump);
      hDpr.cleanup();
    }

    const hV1 = registerHarness({ initialTimingMode: 'frame' });
    let allowPump = true;
    const v1Pump = setInterval(() => {
      if (!allowPump) return;
      recordReactorCompletedFrame();
      for (const l of Array.from(hV1.listeners)) l(makeSample(140));
    }, 2);
    try {
      const origSetCfg = hV1.qm.setTransientDiagnosticConfig.bind(hV1.qm);
      vi.spyOn(hV1.qm, 'setTransientDiagnosticConfig').mockImplementation((cfg) => {
        origSetCfg(cfg);
        if (cfg && cfg.targetDpr === 1.0) allowPump = false;
      });
      const rV1 = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4, minValidSamples: 5, measureMinMs: 8, measureMaxMs: 200,
        pbrPollIntervalMs: 2, frameTimeoutMs: 30, variantIds: ['V1'],
      });
      expect(rV1?.failedStep?.stepId).toBe('V1');
      expect(rV1?.failedStep?.failurePhase).toBe('dpr_probe');
      expect(rV1?.failedStep?.dprProbeDurationMs).toBeGreaterThanOrEqual(0);
      expect(rV1?.failedStep?.totalEventsObserved).toBe(0);
    } finally {
      clearInterval(v1Pump);
      hV1.cleanup();
    }

    // 3. PBR wait interruption
    const caps = createMaliCaps();
    const unregB = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra), getEffectiveRenderScale: () => 1.15,
      getPixelRatio: () => 1, getAdaptiveOverrides: () => ({}), getRuntimeDimensions: () => null, getWebglState: () => 'available',
      getInfo: () => ({ calls: 10, triangles: 10, points: 0, lines: 0, frame: 1, geometries: 1, textures: 1 }),
      getRuntimeProfilerSnapshot: () => ({
        gpuTimerSupported: false, gpuTimingMode: 'frame', gpuSampleValid: false, gpuSampleAgeMs: null, lastGpuTimeMs: null, achievedAppFps: 10,
        rawActiveFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
        boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
        allRawIntervalCount: 0, allLongStallCount: 0, hiddenIntervalCount: 0, droppedIntervalCount: 0, throttledIntervalCount: 0, rawFrameIntervalCount: 0, activeLongStallCount: 0,
        cpuUpdate: { avg: 1, p50: 1, p95: null, p99: null, sampleCount: 1 }, cpuSubmit: { avg: 1, p50: 1, p95: null, p99: null, sampleCount: 1 },
        gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 }, diagnosticPassTimingsMs: {},
        rendererInfo: { calls: 10, triangles: 10, points: 0, lines: 0, geometries: 1, textures: 1 }, estimatedResourceMemoryBytes: null,
      }),
      setGpuTimingMode: () => {},
    });
    let failOnConfig = false;
    const unregP = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => () => {}, isValidationRenderGateActive: () => false,
      acquireQualityWatcherSuppression: () => () => {}, isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => { if (failOnConfig && cfg !== null) throw new Error('Sync config_apply boom'); },
      getTransientDiagnosticConfig: () => null,
      getQualityManagerSnapshot: () => ({ baseConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra), showcaseOverrideActive: false, transientDiagnosticConfig: null, currentStep: 0, adaptiveOverrides: {}, lowFpsStreak: 0, highFpsStreak: 0, activeReason: null, remainingWarmupMs: 0, remainingCooldownMs: 0 }),
      restoreQualityManagerSnapshot: () => {}, getEffectiveGraphicsConfig: () => cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
      getGpuCapabilities: () => caps, getAntialiasingState: () => ({} as any),
      getActivePbrTier: () => 512, getExpectedPbrTier: () => 2048, // Force pbr_wait loop
      enterValidationSession: () => ({} as any), applyValidationStageMode: () => {},
      captureValidationSnapshot: () => ({} as any), exitValidationSession: () => ({ ok: true, errors: [] }),
      isValidationIsolationActive: () => false, isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: () => () => {}, getDiagnosticFrameSampleSubscriberCount: () => 0,
    });
    try {
      const pbrP = runMaliBottleneckIsolation({ pbrPollIntervalMs: 5, pbrTimeoutMs: 500, variantIds: ['V4'] });
      setTimeout(() => cancelMaliBottleneckIsolation(), 18);
      const rPbr = await pbrP;
      expect(rPbr?.failedStep?.failurePhase).toBe('pbr_wait');
      expect(rPbr?.failedStep?.textureReadiness).toBe('TIMEOUT');
      expect(rPbr?.failedStep?.pbrWaitDurationMs).toBeGreaterThanOrEqual(0);
      expect(rPbr?.failedStep?.totalEventsObserved).toBe(0);

      // 4. Synchronous config_apply exception
      failOnConfig = true;
      const rCfg = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
      expect(rCfg?.runState).toBe('failed');
      expect(rCfg?.failedStep?.failurePhase).toBe('config_apply');
      expect(rCfg?.failedStep?.errorMessage).toContain('Sync config_apply boom');
      expect(rCfg?.failedStep?.configApplyDurationMs).toBeGreaterThanOrEqual(0);
      expect(rCfg?.failedStep?.totalEventsObserved).toBe(0);
      expect(rCfg?.restorationStatus).toBe('PASS');
      expect(rCfg?.restorationDurationMs).toBeGreaterThanOrEqual(0);

      // 5. Markdown with <= 20 events prints all retained records without omission marker
      const smallMd = formatMaliReportMarkdown({
        ...rCfg!,
        failedStep: {
          ...rCfg!.failedStep!,
          totalEventsObserved: 3,
          retainedEventCount: 3,
          events: [
            { seq: 1, relativeTimestampMs: 1, nowMs: 1001, gpuTimingMode: 'frame', isRenderSampleValid: true, activeRenderExclusionReason: null, rawFrameIntervalMs: 16.6, boundedFrameIntervalMs: 16.6, cpuUpdateMs: 1, cpuSubmitMs: 2, drawCalls: 10 },
            { seq: 2, relativeTimestampMs: 18, nowMs: 1018, gpuTimingMode: 'frame', isRenderSampleValid: false, activeRenderExclusionReason: 'page_hidden', rawFrameIntervalMs: null, boundedFrameIntervalMs: null, cpuUpdateMs: 1, cpuSubmitMs: 2, drawCalls: 10 },
            { seq: 3, relativeTimestampMs: 35, nowMs: 1035, gpuTimingMode: 'frame', isRenderSampleValid: true, activeRenderExclusionReason: null, rawFrameIntervalMs: 16.7, boundedFrameIntervalMs: 16.7, cpuUpdateMs: 1, cpuSubmitMs: 2, drawCalls: 10 },
          ],
        },
      });
      expect(smallMd).toContain('#1 +1ms');
      expect(smallMd).toContain('#2 +18ms');
      expect(smallMd).toContain('#3 +35ms');
      expect(smallMd).not.toContain('omitted in Markdown');
    } finally {
      unregB();
      unregP();
    }

    // 6. V1 DPR probe succeeds (effectiveDpr changes) then V1 warm-up fails -> dprProbeDurationMs preserved
    const caps2 = createMaliCaps();
    const qm2 = createGraphicsQualityManager({
      renderer: {} as THREE.WebGLRenderer, scene: new THREE.Scene(),
      materials: { applyPbrBundle: vi.fn(), applyGraphicsConfig: vi.fn() } as any,
      lighting: { applyGraphicsConfig: vi.fn() } as any,
      postfx: { applyGraphicsConfig: vi.fn(), setAdaptiveOverrides: vi.fn() } as any,
      textureRegistry: { mapRequestedResolutionToTier: () => 2048, requestTier: vi.fn(), updateFiltering: vi.fn() } as any,
      studioEnv: { applyQuality: vi.fn(), getCurrentTexture: () => null, dispose: vi.fn() },
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra), capabilities: caps2,
    });
    const listeners2 = new Set<(ev: any) => void>();
    const unregB2 = registerReactorGpuAuditBridge({
      vendor: caps2.vendor, renderer: caps2.rendererName, powerPreference: 'high-performance', capabilities: caps2,
      getEffectiveConfig: () => qm2.getEffectiveConfig(), getEffectiveRenderScale: () => qm2.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1, getAdaptiveOverrides: () => ({}), getRuntimeDimensions: () => ({ drawingBufferWidth: 1000, drawingBufferHeight: 800, canvasWidth: 1000, canvasHeight: 800, bloomTargetWidth: 500, bloomTargetHeight: 400 }),
      getWebglState: () => 'available', getInfo: () => ({ calls: 100, triangles: 1000, points: 100, lines: 0, frame: 1, geometries: 1, textures: 1 }),
      getRuntimeProfilerSnapshot: () => ({
        gpuTimerSupported: false, gpuTimingMode: 'frame', gpuSampleValid: false, gpuSampleAgeMs: null, lastGpuTimeMs: null, achievedAppFps: 10,
        rawActiveFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
        boundedFrameInterval: { avg: 100, p50: 100, p95: null, p99: null, sampleCount: 1 },
        allRawIntervalCount: 0, allLongStallCount: 0, hiddenIntervalCount: 0, droppedIntervalCount: 0, throttledIntervalCount: 0, rawFrameIntervalCount: 0, activeLongStallCount: 0,
        cpuUpdate: { avg: 1, p50: 1, p95: null, p99: null, sampleCount: 1 }, cpuSubmit: { avg: 1, p50: 1, p95: null, p99: null, sampleCount: 1 },
        gpuTime: { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 }, diagnosticPassTimingsMs: {},
        rendererInfo: { calls: 100, triangles: 1000, points: 100, lines: 0, geometries: 1, textures: 1 }, estimatedResourceMemoryBytes: null,
      }),
      setGpuTimingMode: () => {},
    });
    const unregP2 = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => () => {}, isValidationRenderGateActive: () => false,
      acquireQualityWatcherSuppression: () => () => {}, isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => qm2.setTransientDiagnosticConfig(cfg), getTransientDiagnosticConfig: () => qm2.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => qm2.getQualityManagerSnapshot(), restoreQualityManagerSnapshot: (s) => qm2.restoreQualityManagerSnapshot(s),
      getEffectiveGraphicsConfig: () => qm2.getEffectiveConfig(), getGpuCapabilities: () => caps2,
      getAntialiasingState: () => ({} as any), getActivePbrTier: () => 2048, getExpectedPbrTier: () => 2048,
      enterValidationSession: () => ({} as any), applyValidationStageMode: () => {}, captureValidationSnapshot: () => ({} as any),
      exitValidationSession: () => ({ ok: true, errors: [] }), isValidationIsolationActive: () => false, isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (l) => { listeners2.add(l); return () => { listeners2.delete(l); }; },
      getDiagnosticFrameSampleSubscriberCount: () => listeners2.size,
      getEffectiveDpr: () => (qm2.getEffectiveConfig().targetDpr === 1.0 ? 1.0 : 1.5),
    });
    const pump2 = setInterval(() => {
      recordReactorCompletedFrame();
      if (qm2.getEffectiveConfig().targetDpr !== 1.0) {
        for (const l of Array.from(listeners2)) l(makeSample(140));
      } else {
        for (const l of Array.from(listeners2)) l(makeSample(140, { reason: 'scheduler_paused' }));
      }
    }, 2);
    try {
      const rV1WarmupFail = await runMaliBottleneckIsolation({
        b0WarmupMinFrames: 2, b0WarmupMinMs: 4, stepWarmupMinFrames: 3, stepWarmupMinMs: 4,
        minValidSamples: 5, measureMinMs: 8, measureMaxMs: 200, pbrPollIntervalMs: 2, frameTimeoutMs: 30, variantIds: ['V1'],
      });
      expect(rV1WarmupFail?.failedStep?.stepId).toBe('V1');
      expect(rV1WarmupFail?.failedStep?.failurePhase).toBe('warmup');
      expect(rV1WarmupFail?.failedStep?.dprProbeDurationMs).toBeGreaterThanOrEqual(0);
    } finally {
      clearInterval(pump2);
      unregB2();
      unregP2();
    }

    // 7. Preflight failure (missing bridge) -> restorationDurationMs is null & configuredTargetFps captured
    settingsStore.targetFps = '144';
    const rPreflight = await runMaliBottleneckIsolation({ variantIds: ['V4'] });
    expect(rPreflight?.runState).toBe('failed');
    expect(rPreflight?.restorationDurationMs).toBeNull();
    expect(rPreflight?.failedStep).toBeNull();
    expect(rPreflight?.environment.configuredTargetFps).toBe('144');
  });
});


