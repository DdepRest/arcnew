import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import * as THREE from 'three';
import { GRAPHICS_PRESETS, GRAPHICS_STORAGE_KEYS, cloneGraphicsConfig } from './graphics-presets';
import { createGraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import {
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
  computeDualConfigAudit,
} from './mali-isolation-variants';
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
});
