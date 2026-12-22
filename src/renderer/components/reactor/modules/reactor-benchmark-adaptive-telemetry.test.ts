import { describe, it, expect, vi } from 'vitest';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import { createGraphicsQualityManager } from './reactor-quality-manager';
import { emitAdaptiveTelemetryEvents } from './reactor-quality-manager-telemetry';
import {
  classifyTimerlessRecoveryStatus,
  computeAdaptiveDprSnapshot,
  createAdaptiveTelemetryCollector,
} from './reactor-benchmark-adaptive-telemetry';
import { createReactorBenchmarkRunner } from './reactor-benchmark-runner';
import { restoreBenchmarkRuntimeState } from './reactor-benchmark-guards';
import { formatBenchmarkReportMarkdown } from './reactor-benchmark-report';
import type { AdaptiveFrameSampleInput, AdaptiveTelemetryObserverEvent } from './reactor-quality-manager.types';
import type { BenchmarkReport, BenchmarkRunnerDeps, BenchmarkStatusSnapshot } from './reactor-benchmark.types';

const DISCRETE_CAPS: GpuCapabilities = {
  isWebGL2: true, vendor: 'NVIDIA', rendererName: 'NVIDIA GeForce RTX 5070', isSoftwareGl: false,
  maxSamples: 8, supportedMsaaTiersHalfFloat: [4, 8], supportedMsaaTiersUnsignedByte: [4, 8],
  maxAnisotropy: 16, maxTextureSize: 16384, supportsHalfFloatColorBuffer: true,
  supportsDisjointTimerQuery: true, supportsShadows: true,
};
const MALI_CAPS: GpuCapabilities = { ...DISCRETE_CAPS, vendor: 'ARM', rendererName: 'Mali-G57 MC2', supportsDisjointTimerQuery: false };

function makeSample(overrides: Partial<AdaptiveFrameSampleInput> = {}): AdaptiveFrameSampleInput {
  return {
    fps: 60, threeUpdateTimeMs: 2.0, nowMs: 100_000, autoAdjustGraphics: true,
    isDiagnosticActive: false, isHighComputeLoad: false, isEcoIdleThrottled: false,
    expectedTargetFps: 60, intentionalThrottleReason: 'none',
    cpuUpdateMs: 1.5, cpuSubmitMs: 1.0, gpuTimeMs: 5.0,
    gpuSampleValid: true, gpuSampleAgeMs: 50, gpuTimerSupported: true,
    frameIntervalP95Ms: 16.8, gpuTimingMode: 'frame',
    ...overrides,
  };
}

function createQm(caps: GpuCapabilities = DISCRETE_CAPS) {
  return createGraphicsQualityManager({
    renderer: {} as any, scene: { environment: null } as any,
    materials: { applyGraphicsConfig: vi.fn(), applyPbrBundle: vi.fn() } as any,
    lighting: { applyGraphicsConfig: vi.fn() } as any,
    postfx: { setAdaptiveOverrides: vi.fn(), applyGraphicsConfig: vi.fn(), setHeadroomConfirmed: vi.fn() } as any,
    textureRegistry: {
      mapRequestedResolutionToTier: () => 1024, requestTier: vi.fn(), updateFiltering: vi.fn(),
      setPinnedForSession: vi.fn(), evictUnusedTiers: vi.fn(),
    } as any,
    studioEnv: {
      applyQuality: vi.fn(), getCurrentTexture: () => null, getCurrentQuality: () => 'high',
      isQualityCached: () => false, getLastApplyReport: () => null, dispose: vi.fn(),
    } as any,
    initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
    capabilities: caps,
  });
}

function createRunnerHarness(opts: {
  caps?: GpuCapabilities;
  gpuTimerSupported?: boolean;
  sampleCount?: number;
  p95Ms?: number | null;
  effectiveDpr?: number | null;
  webglState?: 'available' | 'lost';
  throwOnFinishSnap?: boolean;
} = {}) {
  const qm = createQm(opts.caps ?? DISCRETE_CAPS);
  const attachSpy = vi.fn(qm.setAdaptiveTelemetryObserver!);
  qm.setAdaptiveTelemetryObserver = attachSpy;
  let now = 100_000;
  let autoOverride: boolean | null = null;
  let timingMode: 'frame' | 'pass_diagnostic' = 'frame';
  let paused = false;
  let snapCalls = 0;

  const sampleCount = opts.sampleCount ?? 40;
  const p95Ms = opts.p95Ms === undefined ? (sampleCount >= 120 ? 16.8 : null) : opts.p95Ms;
  const profiler = {
    gpuTimerSupported: opts.gpuTimerSupported ?? true,
    reset: vi.fn(),
    setGpuTimingMode: (m: 'frame' | 'pass_diagnostic') => { timingMode = m; },
    getGpuTimingMode: () => timingMode,
    setGpuQueryIssuancePaused: (p: boolean) => { paused = p; },
    isGpuQueryIssuancePaused: () => paused,
    getInFlightQueryCount: () => 0,
    pollGpuQueries: vi.fn(),
    setSampleObservers: (obs: any) => {
      if (obs?.onFrameSample) {
        obs.onFrameSample({
          nowMs: now, gpuTimingMode: 'frame', rawFrameIntervalMs: 16.6, boundedFrameIntervalMs: 16.6,
          frameIntervalMs: 16.6, activeRenderExclusionReason: null, cpuUpdateMs: 1.5, cpuSubmitMs: 1.0,
          rendererInfo: { calls: 10, triangles: 100, geometries: 5, textures: 3 },
        });
      }
    },
    getSnapshot: () => {
      snapCalls += 1;
      if (opts.throwOnFinishSnap && snapCalls >= 2) throw new Error('snap_boom');
      return {
        gpuTimerSupported: opts.gpuTimerSupported ?? true, gpuTimingMode: timingMode,
        gpuSampleValid: opts.gpuTimerSupported ?? true, gpuSampleAgeMs: 40, lastGpuTimeMs: 5.0,
        achievedAppFps: 60,
        rawActiveFrameInterval: { avg: 16.6, p50: 16.6, p95: p95Ms, p99: null, sampleCount },
        boundedFrameInterval: { avg: 16.6, p50: 16.6, p95: p95Ms, p99: null, sampleCount },
        allRawIntervalCount: sampleCount, allLongStallCount: 0, hiddenIntervalCount: 0,
        droppedIntervalCount: 0, throttledIntervalCount: 0, rawFrameIntervalCount: sampleCount, activeLongStallCount: 0,
        cpuUpdate: { avg: 1.5, p50: 1.5, p95: null, p99: null, sampleCount },
        cpuSubmit: { avg: 1.0, p50: 1.0, p95: null, p99: null, sampleCount },
        gpuTime: { avg: 5.0, p50: 5.0, p95: null, p99: null, sampleCount },
        diagnosticPassTimingsMs: {},
        rendererInfo: { calls: 10, triangles: 100, geometries: 5, textures: 3 },
        estimatedResourceMemoryBytes: null,
      };
    },
  };

  const baseConfig = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
  const deps: BenchmarkRunnerDeps = {
    qualityManager: qm,
    profiler: profiler as any,
    textureRegistry: {
      mapRequestedResolutionToTier: () => 1024,
      whenTierReady: async () => ({ status: 'ready' as const, appliedTier: 1024, waitedMs: 0 }),
    },
    hasGtaoPass: () => true,
    getEnabledPassLabels: () => ['RenderPass'],
    getWebglState: () => opts.webglState ?? 'available',
    isReactorActiveAndVisible: () => true,
    getUserState: () => ({
      graphicsConfig: baseConfig, graphicsPreset: 'Ultra', autoAdjustGraphics: false,
      showcaseActive: false, targetFps: '60', appliedDisableVsync: false,
    }),
    getScheduleEnvironment: () => ({
      policyMode: 'ACTIVE', policyTargetFps: 60, isOperatorOverride: false, userTargetFps: '60',
      appliedDisableVsync: false, displayRefreshStatus: 'known', displayRefreshHz: 60,
      displayRefreshSource: 'electron_display', displayCap: 60, ecoState: 'active', ecoHidden: false,
      isHighComputeLoad: false, activeTab: 'core', pageHidden: false, paused: false,
      effectiveTargetFps: 60, budgetTargetFps: 60, intentionalThrottleReason: 'none',
    }),
    setBenchmarkAutoAdjustOverride: (v) => { autoOverride = v; },
    getBenchmarkAutoAdjustOverride: () => autoOverride,
    getDiagnosticLockOwner: () => null,
    isStage1RenderLeaseActive: () => false,
    isValidationIsolationActive: () => false,
    isBottleneckOverrideActive: () => false,
    getEffectiveDpr: () => (opts.effectiveDpr === undefined ? 1.375 : opts.effectiveDpr),
    getDrawingBufferSize: () => ({ width: 1280, height: 720 }),
    getRuntimeEnvironment: () => ({ os: null, electronVersion: null, userAgent: 'test-agent', devicePixelRatio: 2 }),
    nowMs: () => now,
    waitMs: async (ms) => { now += ms; },
  };
  return { deps, qm, attachSpy };
}

describe('ARC-115 adaptive telemetry observer and discriminated events', () => {
  it('emits headroom_confirmed on Step 0 (action === none) and headroom_lost without irrelevant placeholders', () => {
    const qm = createQm(DISCRETE_CAPS);
    const events: AdaptiveTelemetryObserverEvent[] = [];
    qm.setAdaptiveTelemetryObserver?.((ev) => events.push(ev));

    let t = 100_000;
    for (let i = 0; i < 16; i++) {
      expect(qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t })).changed).toBe(false);
      t += 100;
    }
    expect(events).toHaveLength(1);
    const confirm = events[0];
    expect(confirm.kind).toBe('headroom_confirmed');
    if (confirm.kind === 'headroom_confirmed') {
      expect(confirm.headroomStreak).toBe(16);
      expect('preResetLowFpsStreak' in confirm).toBe(false);
      expect('preResetHighFpsStreak' in confirm).toBe(false);
    }

    qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t, gpuSampleAgeMs: 1500 }));
    expect(events).toHaveLength(2);
    const lost = events[1];
    expect(lost.kind).toBe('headroom_lost');
    if (lost.kind === 'headroom_lost') expect(lost.headroomStreak).toBe(0);
  });

  it('emits typed step_degraded (3500ms) and step_recovered (10000ms) on timerless devices with full ARC-135 contracts', () => {
    const qm = createQm(MALI_CAPS);
    const events: AdaptiveTelemetryObserverEvent[] = [];
    qm.setAdaptiveTelemetryObserver?.((ev) => events.push(ev));

    const timerlessBase: Partial<AdaptiveFrameSampleInput> = {
      expectedTargetFps: 60, cpuUpdateMs: 1.5, cpuSubmitMs: 1.0,
      gpuTimerSupported: false, gpuSampleValid: false, gpuTimeMs: null, gpuSampleAgeMs: null,
      frameIntervalSampleCount: 120, displayRefreshStatus: 'known', displayRefreshHz: 60,
    };
    const degradeInput: Partial<AdaptiveFrameSampleInput> = {
      ...timerlessBase, fps: 12, frameIntervalP50Ms: 83.3, frameIntervalP95Ms: 85,
    };
    const recoverInput: Partial<AdaptiveFrameSampleInput> = {
      ...timerlessBase, fps: 60, frameIntervalP50Ms: 16.6, frameIntervalP95Ms: 16.8,
    };

    // Anchor sample at 100_000 does not accrue elapsed time
    qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeInput, nowMs: 100_000 }));
    for (let ts = 100_250; ts < 103_500; ts += 250) {
      qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeInput, nowMs: ts }));
    }
    expect(events.some((e) => e.kind === 'step_degraded')).toBe(false);

    // Exact 3500 ms boundary emits step_degraded
    qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeInput, nowMs: 103_500 }));
    const deg = events.find((e): e is Extract<AdaptiveTelemetryObserverEvent, { kind: 'step_degraded' }> => e.kind === 'step_degraded');
    expect(deg).toBeDefined();
    expect(deg?.kind).toBe('step_degraded');
    expect(deg?.fromStep).toBe(0);
    expect(deg?.toStep).toBe(1);
    expect(deg?.bottleneck).toBe('gpu-bound');
    expect(deg?.headroomConfirmed).toBe(false);
    expect(deg?.preResetLowFpsStreak).toBe(0);
    expect(deg && 'headroomStreak' in deg).toBe(false);

    // Respect 3500 ms degrade cooldown (103_750..106_750); recovery begins accruing at 107_000 (dtMs = 250 ms)
    for (let ts = 103_750; ts < 116_750; ts += 250) {
      qm.evaluateAdaptiveFrameSample(makeSample({ ...recoverInput, nowMs: ts }));
    }
    expect(events.some((e) => e.kind === 'step_recovered')).toBe(false);

    // Exact 10_000 ms recovery boundary emits step_recovered with full contract
    qm.evaluateAdaptiveFrameSample(makeSample({ ...recoverInput, nowMs: 116_750 }));
    const rec = events.find((e): e is Extract<AdaptiveTelemetryObserverEvent, { kind: 'step_recovered' }> => e.kind === 'step_recovered');
    expect(rec).toBeDefined();
    expect(rec?.kind).toBe('step_recovered');
    expect(rec?.fromStep).toBe(1);
    expect(rec?.toStep).toBe(0);
    expect(rec?.bottleneck).toBe('unknown');
    expect(rec?.headroomConfirmed).toBe(false);
    expect(rec?.preResetHighFpsStreak).toBe(0);
    expect(rec?.timerlessRecoveryEligible).toBe(true);
  });

  it('preserves legacy step_degraded (>= 8) and step_recovered (>= 24) streak telemetry for gpuTimerSupported === true', () => {
    const qm = createQm(DISCRETE_CAPS);
    const events: AdaptiveTelemetryObserverEvent[] = [];
    qm.setAdaptiveTelemetryObserver?.((ev) => events.push(ev));
    let t = 100_000;

    for (let i = 0; i < 4; i++) {
      qm.evaluateAdaptiveFrameSample(makeSample({
        nowMs: t, fps: 12, gpuTimeMs: 25, frameIntervalP95Ms: 85,
        gpuTimerSupported: true, gpuSampleValid: true, gpuSampleAgeMs: 50,
      }));
      t += 100;
    }
    const deg = events.find((e): e is Extract<AdaptiveTelemetryObserverEvent, { kind: 'step_degraded' }> => e.kind === 'step_degraded');
    expect(deg).toBeDefined();
    expect(deg?.fromStep).toBe(0);
    expect(deg?.toStep).toBe(1);
    expect(deg?.bottleneck).toBe('gpu-bound');
    expect(deg?.headroomConfirmed).toBe(false);
    expect(deg?.preResetLowFpsStreak).toBeGreaterThanOrEqual(8);
    expect(deg && 'headroomStreak' in deg).toBe(false);

    t += 2600;
    for (let i = 0; i < 24; i++) {
      qm.evaluateAdaptiveFrameSample(makeSample({
        nowMs: t, fps: 60, gpuTimeMs: 5.0, frameIntervalP95Ms: 16.8,
        gpuTimerSupported: true, gpuSampleValid: true, gpuSampleAgeMs: 50,
      }));
      t += 100;
    }
    const rec = events.find((e): e is Extract<AdaptiveTelemetryObserverEvent, { kind: 'step_recovered' }> => e.kind === 'step_recovered');
    expect(rec).toBeDefined();
    expect(rec?.fromStep).toBe(1);
    expect(rec?.toStep).toBe(0);
    expect(rec?.bottleneck).toBe('unknown');
    expect(rec?.headroomConfirmed).toBe(false);
    expect(rec?.preResetHighFpsStreak).toBeGreaterThanOrEqual(24);
    expect(rec?.timerlessRecoveryEligible).toBe(false);
  });

  it('isolates per-event observer throws so the second simultaneous event is delivered and state is unchanged', () => {
    const received: AdaptiveTelemetryObserverEvent[] = [];
    let calls = 0;
    emitAdaptiveTelemetryEvents((ev) => {
      calls += 1;
      if (calls === 1) throw new Error('observer_first_event_boom');
      received.push(ev);
    }, {
      prevStep: 0, nextStep: 1, prevHeadroomConfirmed: true, bottleneck: 'gpu-bound',
      decision: {
        headroomStreak: 0, headroomConfirmed: false, notifyPostFx: false,
        lowFpsStreak: 0, highFpsStreak: 0, preResetLowFpsStreak: 8, preResetHighFpsStreak: 0,
        timerlessRecoveryEligible: false, action: 'degrade', nextStep: 1, cooldownMs: 2500,
      },
    });
    expect(calls).toBe(2);
    expect(received.map((e) => e.kind)).toEqual(['step_degraded']);

    const qm = createQm(DISCRETE_CAPS);
    let t = 100_000;
    for (let i = 0; i < 16; i++) {
      qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t }));
      t += 100;
    }
    const qmReceived: AdaptiveTelemetryObserverEvent[] = [];
    let qmCalls = 0;
    qm.setAdaptiveTelemetryObserver?.((ev) => {
      qmCalls += 1;
      if (qmCalls === 1) throw new Error('boom');
      qmReceived.push(ev);
    });
    let res = qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t, fps: 12, gpuTimeMs: 25, frameIntervalP95Ms: 85 }));
    for (let i = 0; i < 3; i++) {
      t += 100;
      res = qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t, fps: 12, gpuTimeMs: 25, frameIntervalP95Ms: 85 }));
    }
    expect(res.step).toBe(1);
    expect(res.headroomConfirmed).toBe(false);
    expect(qmCalls).toBe(2);
    expect(qmReceived.map((e) => e.kind)).toEqual(['step_degraded']);
  });
});

describe('ARC-115 timerless classification, DPR snapshot, runner options and Markdown', () => {
  it('classifies all four timerless statuses using budgetTargetFps instead of effectiveTargetFps', () => {
    const base = { achievedAppFps: 60, cpuUpdateAvgMs: 1.5, cpuSubmitAvgMs: 1.0, budgetTargetFps: 60 };
    expect(classifyTimerlessRecoveryStatus({ ...base, gpuTimerSupported: true, profilerP95Available: true, profilerP95Ms: 16.8 })).toBe('NOT_APPLICABLE_TIMER_SUPPORTED');
    expect(classifyTimerlessRecoveryStatus({ ...base, gpuTimerSupported: false, profilerP95Available: false, profilerP95Ms: null })).toBe('INCONCLUSIVE');
    expect(classifyTimerlessRecoveryStatus({ ...base, gpuTimerSupported: false, profilerP95Available: true, profilerP95Ms: 19.6, achievedAppFps: 51 })).toBe('NOT_ELIGIBLE');
    expect(classifyTimerlessRecoveryStatus({ ...base, gpuTimerSupported: false, profilerP95Available: true, profilerP95Ms: 16.9, achievedAppFps: 59 })).toBe('ELIGIBLE');
    expect(classifyTimerlessRecoveryStatus({ ...base, gpuTimerSupported: false, profilerP95Available: true, profilerP95Ms: 16.9, achievedAppFps: 59, budgetTargetFps: 120 })).toBe('NOT_ELIGIBLE');
  });

  it('computes autoDprCap only for targetDpr="auto", returns null for numeric targetDpr, and keeps effectiveDpr from getter', () => {
    const autoSnap = computeAdaptiveDprSnapshot({
      targetDpr: 'auto', devicePixelRatio: 2, renderScale: 1.15, capabilities: DISCRETE_CAPS,
      headroomConfirmed: false, effectiveDpr: 1.4375, drawingBufferSize: { width: 1280, height: 720 },
    });
    expect(autoSnap.autoDprCap).toBe(1.25);
    expect(autoSnap.effectiveDpr).toBe(1.4375);

    const manualSnap = computeAdaptiveDprSnapshot({
      targetDpr: 1.0, devicePixelRatio: 2, renderScale: 1.15, capabilities: DISCRETE_CAPS,
      headroomConfirmed: true, effectiveDpr: 1.15, drawingBufferSize: { width: 1150, height: 720 },
    });
    expect(manualSnap.autoDprCap).toBeNull();
    expect(manualSnap.effectiveDpr).toBe(1.15);
  });

  it('runs strictly 2 steps when includeOfat=false and includePassDiagnostics=false, checking totalSteps via onProgress/getStatus', async () => {
    const h = createRunnerHarness({ gpuTimerSupported: false, sampleCount: 40, p95Ms: null });
    const progress: BenchmarkStatusSnapshot[] = [];
    const runner = createReactorBenchmarkRunner(h.deps);
    const report = await runner.run({
      mode: 'quick', includeOfat: false, includePassDiagnostics: false,
      abWarmupMs: 50, abMeasureMs: 100, onProgress: (s) => progress.push(s),
    });
    expect(progress.every((p) => p.totalSteps === 2)).toBe(true);
    expect(runner.getStatus().totalSteps).toBe(2);
    expect(report.includeOfat).toBe(false);
    expect(report.ofat).toEqual({
      totalCatalogSlots: 0, evaluatedSlots: 0, executedCount: 0, skippedCount: 0, results: [], skipped: [],
    });
    expect(report.ab.autoOn?.adaptiveSnapshotAtStart?.profiler.profilerP95Available).toBe(false);
    expect(report.ab.autoOn?.adaptiveSnapshotAtStart?.profiler.timerlessRecoveryStatus).toBe('INCONCLUSIVE');
    expect(report.ab.autoOn?.adaptiveSnapshotAtStart?.dpr.effectiveDpr).toBe(1.375);

    const md = formatBenchmarkReportMarkdown(report);
    expect(md).toContain('OFAT Matrix (disabled via includeOfat=false)');
    expect(md).toContain('Adaptive Telemetry (ARC-115)');
    expect(md).toContain('available=false');
    expect(h.attachSpy).toHaveBeenLastCalledWith(null);
  });

  it('preserves includeOfat=false on preflight failure and keeps default true behavior when omitted', async () => {
    const hFail = createRunnerHarness({ webglState: 'lost' });
    const preflight = await createReactorBenchmarkRunner(hFail.deps).run({ includeOfat: false });
    expect(preflight.status).toBe('failed');
    expect(preflight.includeOfat).toBe(false);
    expect(preflight.ofat).toEqual({
      totalCatalogSlots: 0, evaluatedSlots: 0, executedCount: 0, skippedCount: 0, results: [], skipped: [],
    });

    const hDefault = createRunnerHarness();
    const defReport = await createReactorBenchmarkRunner(hDefault.deps).run({
      mode: 'quick', includePassDiagnostics: false, abWarmupMs: 10, abMeasureMs: 10, ofatWarmupMs: 10, ofatMeasureMs: 10,
    });
    expect(defReport.includeOfat).toBe(true);
    expect(defReport.ofat.executedCount).toBeGreaterThan(0);
  });

  it('detaches observer on collector finish exception and in restoreBenchmarkRuntimeState, and tolerates historical reports', () => {
    const h = createRunnerHarness({ throwOnFinishSnap: true });
    createAdaptiveTelemetryCollector(h.deps, 100_000, () => 100_100).finish(100_100);
    expect(h.attachSpy).toHaveBeenLastCalledWith(null);

    h.deps.qualityManager.setAdaptiveTelemetryObserver?.(vi.fn());
    const restored = restoreBenchmarkRuntimeState({
      deps: h.deps, initialGpuTimingMode: 'frame',
      initialUserState: h.deps.getUserState(),
      initialQmSnapshot: h.deps.qualityManager.getQualityManagerSnapshot(),
      userConfigChangedExternally: false,
    });
    expect(restored.ok).toBe(true);
    expect(h.attachSpy).toHaveBeenLastCalledWith(null);

    const legacyReport: BenchmarkReport = {
      schemaVersion: 'arc-098-v1', reportId: 'legacy-1', status: 'completed', mode: 'quick', ofatScope: 'extremes',
      startedAtIso: '2026-01-01T00:00:00Z', completedAtIso: '2026-01-01T00:00:01Z', totalDurationMs: 1000,
      buildMeta: { version: '1.0.0', commit: 'abc', commitSource: 'git' }, gpuCapabilities: DISCRETE_CAPS,
      initialScheduleEnvironment: h.deps.getScheduleEnvironment(), finalScheduleEnvironment: h.deps.getScheduleEnvironment(),
      scheduleEnvironmentChanges: [], baselineUserState: h.deps.getUserState(),
      sanitizedBaseline: h.deps.getUserState().graphicsConfig,
      timings: { abWarmupMs: 2000, abMeasureMs: 8000, ofatWarmupMs: 800, ofatMeasureMs: 2000, passDiagWarmupMs: 600, passDiagMeasureMs: 2000, readinessTimeoutMs: 8000, gpuDrainTimeoutMs: 400 },
      ab: { autoOff: null, autoOn: null, fpsDelta: null, frameTimeP95DeltaMs: null, gpuTimeAvgDeltaMs: null, maxDegradationStepObserved: 0 },
      ofat: { totalCatalogSlots: 0, evaluatedSlots: 0, executedCount: 0, skippedCount: 0, results: [], skipped: [] },
      passDiagnostics: [],
      totals: { invalidMeasurements: 0, gpuDisjointCount: 0, gpuInvalidResultCount: 0, warmupExcludedGpuQueries: 0, postWindowExcludedGpuQueries: 0 },
      cancelReason: null, failureReason: null, warnings: [],
      restoration: { strategy: 'restored_snapshot', ok: true, errors: [], warnings: [], benchmarkModeCleared: true, autoAdjustOverrideCleared: true, gpuTimingModeRestored: true, gpuQueryIssuanceUnpaused: true },
    };
    expect(() => formatBenchmarkReportMarkdown(legacyReport)).not.toThrow();
  });
});
