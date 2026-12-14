import { describe, it, expect, vi } from 'vitest';
import {
  GRAPHICS_PRESETS,
  cloneGraphicsConfig,
  type GraphicsConfig,
  type GraphicsPmremQuality,
} from '../../../features/settings/logic/graphics-presets';
import { createGraphicsQualityManager } from './reactor-quality-manager';
import { createReactorRuntimeProfiler } from './reactor-runtime-profiler';
import { ReactorTextureRegistry, type PbrTextureTier } from './reactor-texture-registry';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { PmremApplyReport, ReactorStudioEnvironment } from './reactor-environment';
import { createReactorBenchmarkRunner } from './reactor-benchmark-runner';
import {
  copyBenchmarkReportText,
  formatBenchmarkReportJson,
  formatBenchmarkReportMarkdown,
} from './reactor-benchmark-report';
import type {
  BenchmarkRunnerDeps,
  BenchmarkScheduleEnvironmentSnapshot,
  BenchmarkUserStateSnapshot,
} from './reactor-benchmark.types';

function makeCaps(overrides: Partial<GpuCapabilities> = {}): GpuCapabilities {
  return {
    isWebGL2: true,
    maxSamples: 8,
    supportedMsaaTiersUnsignedByte: [0, 2, 4, 8],
    supportedMsaaTiersHalfFloat: [0, 2, 4, 8],
    maxAnisotropy: 16,
    maxTextureSize: 8192,
    supportsHalfFloatColorBuffer: true,
    supportsShadows: true,
    supportsDisjointTimerQuery: true,
    isSoftwareGl: false,
    rendererName: 'NVIDIA GeForce RTX 4060',
    vendor: 'NVIDIA',
    ...overrides,
  };
}

function makeScheduleEnv(
  overrides: Partial<BenchmarkScheduleEnvironmentSnapshot> = {}
): BenchmarkScheduleEnvironmentSnapshot {
  return {
    policyMode: 'ACTIVE',
    policyTargetFps: 60,
    isOperatorOverride: false,
    userTargetFps: 'auto',
    appliedDisableVsync: false,
    displayRefreshStatus: 'known',
    displayRefreshHz: 60,
    displayRefreshSource: 'electron_display',
    displayCap: 60,
    ecoState: 'active',
    ecoHidden: false,
    isHighComputeLoad: false,
    activeTab: 'core',
    pageHidden: false,
    paused: false,
    effectiveTargetFps: 60,
    budgetTargetFps: 60,
    intentionalThrottleReason: 'none',
    ...overrides,
  };
}

function createSyntheticHarness(options?: {
  initialConfig?: GraphicsConfig;
  gpuTimerSupported?: boolean;
  initialSchedule?: Partial<BenchmarkScheduleEnvironmentSnapshot>;
  passLabels?: string[];
  delayTextureReadyMs?: number;
  lowFpsDuringAb?: boolean;
  onTick?: (nowMs: number, state: { autoAdjustOverride: boolean | null; stepTick: number }) => void;
}) {
  let virtualNowMs = Math.max(50_000, Math.ceil(performance.now()) + 10_000);
  let stepTick = 0;

  const ext = options?.gpuTimerSupported === false
    ? null
    : { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
  const glState = {
    disjoint: false,
    resultAvailable: true,
    resultNs: 4_500_000,
    finishCalls: 0,
    querySeq: 0,
  };
  const gl = {
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    getExtension: vi.fn((name: string) => (name === 'EXT_disjoint_timer_query_webgl2' ? ext : null)),
    createQuery: vi.fn(() => ({ id: ++glState.querySeq })),
    beginQuery: vi.fn(),
    endQuery: vi.fn(),
    deleteQuery: vi.fn(),
    getParameter: vi.fn((p: number) => (ext && p === ext.GPU_DISJOINT_EXT ? glState.disjoint : 0)),
    getQueryParameter: vi.fn((_q: any, p: number) => {
      if (p === 0x8867) return glState.resultAvailable;
      if (p === 0x8866) return glState.resultNs;
      return 0;
    }),
    finish: vi.fn(() => {
      glState.finishCalls += 1;
    }),
  };

  let pixelRatio = 1;
  const renderer: any = {
    capabilities: { isWebGL2: true },
    getContext: () => gl,
    setPixelRatio: vi.fn((pr: number) => {
      pixelRatio = pr;
    }),
    getPixelRatio: () => pixelRatio,
    shadowMap: { enabled: true, type: 1, needsUpdate: false, autoUpdate: true },
    info: {
      autoReset: true,
      render: { calls: 24, triangles: 45_000, points: 0, lines: 0, frame: 0 },
      memory: { geometries: 14, textures: 9 },
      reset: vi.fn(),
    },
  };

  // Mock StudioEnvironment with real applySeq & cache tracking
  const envCache = new Set<GraphicsPmremQuality>();
  let envQuality: GraphicsPmremQuality | null = null;
  let envSeq = 0;
  let lastEnvReport: PmremApplyReport | null = null;
  const fakeEnvTex = { isTexture: true } as any;
  const scene: any = { environment: null };

  const studioEnv: ReactorStudioEnvironment = {
    applyQuality: (quality: GraphicsPmremQuality) => {
      const cached = envCache.has(quality);
      const rebound = envQuality !== quality || scene.environment !== fakeEnvTex;
      const genMs = cached ? 0 : 12.4;
      const applyMs = cached ? (rebound ? 0.3 : 0.05) : 13.1;
      envCache.add(quality);
      envQuality = quality;
      scene.environment = fakeEnvTex;
      envSeq += 1;
      lastEnvReport = {
        applySeq: envSeq,
        quality,
        cacheHit: cached,
        rebound,
        applyMs,
        generationMs: genMs,
        appliedAtMs: virtualNowMs,
      };
      return fakeEnvTex;
    },
    getCurrentTexture: () => (envQuality ? fakeEnvTex : null),
    getCurrentQuality: () => envQuality,
    isQualityCached: (q) => envCache.has(q),
    getLastApplyReport: () => (lastEnvReport ? { ...lastEnvReport } : null),
    dispose: vi.fn(),
  };

  // Mock TextureRegistry with configurable async delay
  let appliedTier: PbrTextureTier = 512;
  let requestedTier: PbrTextureTier = 512;
  let tierReadyAtMs = virtualNowMs;
  const textureRegistry: any = {
    mapRequestedResolutionToTier: (res: number): PbrTextureTier => {
      if (res <= 256) return 256;
      if (res <= 512) return 512;
      if (res <= 1024) return 1024;
      return 2048;
    },
    requestTier: vi.fn((tier: PbrTextureTier) => {
      requestedTier = tier;
      if (options?.delayTextureReadyMs && options.delayTextureReadyMs > 0 && appliedTier !== tier) {
        tierReadyAtMs = virtualNowMs + options.delayTextureReadyMs;
      } else {
        appliedTier = tier;
        tierReadyAtMs = virtualNowMs;
      }
    }),
    whenTierReady: vi.fn(async (tier: PbrTextureTier, opts?: { timeoutMs?: number; signal?: AbortSignal }) => {
      const start = virtualNowMs;
      const deadline = start + (opts?.timeoutMs ?? 8000);
      while (appliedTier !== tier) {
        if (opts?.signal?.aborted) {
          return { status: 'aborted' as const, targetTier: tier, appliedTier, waitedMs: virtualNowMs - start };
        }
        if (virtualNowMs >= tierReadyAtMs) {
          appliedTier = tier;
          break;
        }
        if (virtualNowMs >= deadline) {
          return { status: 'timeout' as const, targetTier: tier, appliedTier, waitedMs: virtualNowMs - start };
        }
        await simulateOneTick(25);
      }
      return { status: 'ready' as const, targetTier: tier, appliedTier, waitedMs: virtualNowMs - start };
    }),
    getActiveTier: () => requestedTier,
    getAppliedTier: () => appliedTier,
    updateFiltering: vi.fn(),
  };

  let passLabels = options?.passLabels ?? ['RenderPass', 'GTAOPass', 'UnrealBloomPass', 'OutputPass'];
  const buildComposerPasses = () =>
    passLabels.map((lbl, idx) => ({
      enabled: true,
      needsSwap: idx < passLabels.length - 1,
      renderToScreen: false,
      constructor: { name: lbl.replace(/#\d+$/, '') },
      render: vi.fn(),
    }));

  const postfx: any = {
    gtaoPass: { enabled: true },
    bloomPass: { enabled: true },
    getEnabledPassLabels: () => [...passLabels],
    applyGraphicsConfig: vi.fn(),
    setAdaptiveOverrides: vi.fn(),
    setHeadroomConfirmed: vi.fn(),
    composer: {
      get passes() {
        return buildComposerPasses();
      },
      renderToScreen: true,
      readBuffer: {},
      writeBuffer: {},
      swapBuffers: vi.fn(),
    },
  };

  const lighting: any = { applyGraphicsConfig: vi.fn() };
  const materials: any = {
    applyGraphicsConfig: vi.fn(),
    setShadowInteraction: vi.fn(),
    setEnvMapIntensityScale: vi.fn(),
    applyPbrBundle: vi.fn(),
  };

  const baseConfig = cloneGraphicsConfig(options?.initialConfig ?? GRAPHICS_PRESETS.Balanced);
  const userState: BenchmarkUserStateSnapshot = {
    graphicsConfig: cloneGraphicsConfig(baseConfig),
    graphicsPreset: 'Balanced',
    autoAdjustGraphics: false,
    showcaseActive: false,
    targetFps: 'auto',
    appliedDisableVsync: false,
  };
  const scheduleEnv = makeScheduleEnv(options?.initialSchedule);

  const caps = makeCaps();
  const qualityManager = createGraphicsQualityManager({
    renderer,
    scene,
    materials,
    lighting,
    postfx,
    textureRegistry,
    studioEnv,
    initialConfig: userState.graphicsConfig,
    capabilities: caps,
  });
  const transientSpy = vi.spyOn(qualityManager, 'setTransientDiagnosticConfig');
  const exitSpy = vi.spyOn(qualityManager, 'exitBenchmarkMode');

  const profiler = createReactorRuntimeProfiler(renderer, { nowMs: () => virtualNowMs });
  let autoAdjustOverride: boolean | null = null;
  let webglState: 'available' | 'lost' | 'unavailable' = 'available';
  let visible = true;
  let diagnosticLockOwner: string | null = null;
  let stage1Lease = false;
  let validationIsolation = false;
  let bottleneckOverride = false;

  const simulateOneTick = async (ms: number) => {
    const dt = Math.max(16, ms);
    virtualNowMs += dt;
    stepTick += 1;

    const mode = profiler.getGpuTimingMode();
    profiler.beginMeasuredFrame(virtualNowMs);
    if (mode === 'pass_diagnostic') {
      profiler.renderComposerWithPassDiagnostics(postfx.composer, renderer, virtualNowMs, dt / 1000);
    } else {
      profiler.beginFrameGpuQuery(virtualNowMs);
      profiler.endFrameGpuQuery();
    }
    const frameIntervalMs = options?.lowFpsDuringAb ? 34 : 16.6;
    profiler.endMeasuredFrame(virtualNowMs, 1.4, 1.1);
    profiler.pollGpuQueries(virtualNowMs);

    const effAuto = autoAdjustOverride !== null ? autoAdjustOverride : userState.autoAdjustGraphics;
    if (options?.lowFpsDuringAb) {
      qualityManager.evaluateAdaptiveFrameSample({
        fps: effAuto && qualityManager.getDegradationStep() > 0 ? 58 : 28,
        threeUpdateTimeMs: 4.5,
        nowMs: virtualNowMs,
        autoAdjustGraphics: effAuto,
        isDiagnosticActive: false,
        isHighComputeLoad: false,
        isEcoIdleThrottled: false,
        expectedTargetFps: scheduleEnv.budgetTargetFps,
        intentionalThrottleReason: scheduleEnv.intentionalThrottleReason,
        cpuUpdateMs: 1.4,
        cpuSubmitMs: 1.1,
        gpuTimeMs: 22.0,
        gpuSampleValid: true,
        gpuSampleAgeMs: 0,
        gpuTimerSupported: true,
        frameIntervalP95Ms: frameIntervalMs,
        gpuTimingMode: mode,
      });
    }

    options?.onTick?.(virtualNowMs, { autoAdjustOverride, stepTick });
    await Promise.resolve();
  };

  const deps: BenchmarkRunnerDeps = {
    qualityManager,
    profiler,
    textureRegistry,
    hasGtaoPass: () => Boolean(postfx.gtaoPass),
    getEnabledPassLabels: () => postfx.getEnabledPassLabels(),
    getWebglState: () => webglState,
    isReactorActiveAndVisible: () => visible,
    getUserState: () => userState,
    getScheduleEnvironment: () => ({ ...scheduleEnv }),
    setBenchmarkAutoAdjustOverride: (ov) => {
      autoAdjustOverride = ov;
    },
    getBenchmarkAutoAdjustOverride: () => autoAdjustOverride,
    getDiagnosticLockOwner: () => diagnosticLockOwner,
    isStage1RenderLeaseActive: () => stage1Lease,
    isValidationIsolationActive: () => validationIsolation,
    isBottleneckOverrideActive: () => bottleneckOverride,
    nowMs: () => virtualNowMs,
    waitMs: async (ms, signal) => {
      if (signal?.aborted) return;
      await simulateOneTick(ms);
    },
    tickMs: 50,
  };

  return {
    deps,
    qualityManager,
    profiler,
    glState,
    userState,
    scheduleEnv,
    transientSpy,
    exitSpy,
    setPassLabels: (labels: string[]) => {
      passLabels = labels;
    },
    setWebglState: (s: 'available' | 'lost' | 'unavailable') => {
      webglState = s;
    },
    setVisible: (v: boolean) => {
      visible = v;
    },
    setDiagnosticLockOwner: (o: string | null) => {
      diagnosticLockOwner = o;
    },
    setStage1Lease: (v: boolean) => {
      stage1Lease = v;
    },
    setValidationIsolation: (v: boolean) => {
      validationIsolation = v;
    },
    setBottleneckOverride: (v: boolean) => {
      bottleneckOverride = v;
    },
    getVirtualNowMs: () => virtualNowMs,
    advanceClock: (ms: number) => {
      virtualNowMs += ms;
    },
  };
}

describe('reactor-benchmark-runner (ARC-098)', () => {
  it('enforces equal A/B intervals, 3-phase readiness/warmup isolation even with delayed texture readiness + low FPS, zero user mutations, and atomic snapshot restore', async () => {
    const h = createSyntheticHarness({
      delayTextureReadyMs: 300, // > abWarmupMs (200) to prove readiness delay cannot trigger adaptive before measureStartMs
      lowFpsDuringAb: true,
    });
    const initialUserConfigCopy = cloneGraphicsConfig(h.userState.graphicsConfig);
    const runner = createReactorBenchmarkRunner(h.deps);

    const report = await runner.run({
      mode: 'quick',
      ofatScope: 'extremes',
      abWarmupMs: 200,
      abMeasureMs: 4500, // allow adaptive debounce/sustain window to step down during Phase 3
      ofatWarmupMs: 50,
      ofatMeasureMs: 100,
      passDiagWarmupMs: 50,
      passDiagMeasureMs: 100,
    });

    expect(report.status).toBe('completed');
    expect(report.ab.autoOff).not.toBeNull();
    expect(report.ab.autoOn).not.toBeNull();

    // Equal warmup & measure intervals for AB-01 and AB-02
    expect(report.ab.autoOff!.warmupMs).toBe(report.ab.autoOn!.warmupMs);
    expect(report.ab.autoOff!.measureMs).toBe(report.ab.autoOn!.measureMs);
    expect(report.ab.autoOff!.autoAdjustGraphics).toBe(false);
    expect(report.ab.autoOn!.autoAdjustGraphics).toBe(true);

    // Phase 1+2 isolation invariants confirmed BEFORE Phase 3 measurement starts
    expect(report.ab.autoOff!.warmupStepConfirmedZero).toBe(true);
    expect(report.ab.autoOff!.warmupOverridesConfirmedEmpty).toBe(true);
    expect(report.ab.autoOff!.warmupConfigUnchanged).toBe(true);
    expect(report.ab.autoOn!.warmupStepConfirmedZero).toBe(true);
    expect(report.ab.autoOn!.warmupOverridesConfirmedEmpty).toBe(true);
    expect(report.ab.autoOn!.warmupConfigUnchanged).toBe(true);

    // AB-01 stays at step 0 throughout; AB-02 steps down strictly during Phase 3 measure
    expect(report.ab.autoOff!.finalDegradationStep).toBe(0);
    expect(report.ab.autoOff!.adaptiveTransitions).toHaveLength(0);
    expect(report.ab.autoOn!.finalDegradationStep).toBeGreaterThan(0);
    expect(report.ab.autoOn!.adaptiveTransitions.length).toBeGreaterThan(0);
    expect(report.ab.autoOn!.adaptiveTransitions.every((t) => t.atOffsetMs >= 0)).toBe(true);
    expect(report.ab.maxDegradationStepObserved).toBeGreaterThan(0);

    // Zero user state mutation, zero setTransientDiagnosticConfig, zero gl.finish(), single atomic exitBenchmarkMode
    expect(h.userState.graphicsConfig).toEqual(initialUserConfigCopy);
    expect(h.userState.autoAdjustGraphics).toBe(false);
    expect(h.transientSpy).not.toHaveBeenCalled();
    expect(h.glState.finishCalls).toBe(0);
    expect(h.exitSpy).toHaveBeenCalledTimes(1);
    expect(report.restoration.strategy).toBe('restored_snapshot');
    expect(report.restoration.ok).toBe(true);
    expect(report.restoration.benchmarkModeCleared).toBe(true);
    expect(report.restoration.autoAdjustOverrideCleared).toBe(true);
    expect(report.restoration.gpuTimingModeRestored).toBe(true);
    expect(report.restoration.gpuQueryIssuanceUnpaused).toBe(true);
  });

  it('uses default equal A/B timings for quick (2000/8000) and full (2000/14000)', async () => {
    const hQuick = createSyntheticHarness();
    const rQuick = await createReactorBenchmarkRunner(hQuick.deps).run({
      mode: 'quick',
      includePassDiagnostics: false,
      ofatWarmupMs: 10,
      ofatMeasureMs: 20,
    });
    expect(rQuick.timings.abWarmupMs).toBe(2000);
    expect(rQuick.timings.abMeasureMs).toBe(8000);

    const hFull = createSyntheticHarness();
    const rFull = await createReactorBenchmarkRunner(hFull.deps).run({
      mode: 'full',
      ofatScope: 'extremes',
      includePassDiagnostics: false,
      ofatWarmupMs: 10,
      ofatMeasureMs: 20,
    });
    expect(rFull.timings.abWarmupMs).toBe(2000);
    expect(rFull.timings.abMeasureMs).toBe(14000);
  });

  it('reports PMREM strictly via applySeq guard: cache miss, null on non-PMREM step, and cache hit with generationMs = 0', async () => {
    const h = createSyntheticHarness();
    const runner = createReactorBenchmarkRunner(h.deps);

    const report = await runner.run({
      mode: 'quick',
      ofatScope: 'extremes',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      includePassDiagnostics: false,
    });

    // Non-PMREM OFAT step (renderScale) must NOT leak stale PMREM report
    const rsStep = report.ofat.results.find((r) => r.factor === 'renderScale');
    expect(rsStep).toBeDefined();
    expect(rsStep!.readiness.pmremAppliedThisStep).toBe(false);
    expect(rsStep!.readiness.pmremApplyMs).toBeNull();
    expect(rsStep!.readiness.pmremGenerationMs).toBeNull();
    expect(rsStep!.readiness.pmremCacheHit).toBeNull();

    // First-time PMREM quality change (eco vs Balanced=standard) is a cache miss
    const pmremEco = report.ofat.results.find(
      (r) => r.factor === 'pmremQuality' && r.requestedValue === 'eco'
    );
    expect(pmremEco).toBeDefined();
    expect(pmremEco!.readiness.pmremAppliedThisStep).toBe(true);
    expect(pmremEco!.readiness.pmremCacheHit).toBe(false);
    expect(pmremEco!.readiness.pmremGenerationMs).toBeGreaterThan(0);

    // Run a second time in the same harness: 'eco' is now cached -> pmremCacheHit === true, generationMs === 0
    const report2 = await runner.run({
      mode: 'quick',
      ofatScope: 'extremes',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      includePassDiagnostics: false,
    });
    const pmremEco2 = report2.ofat.results.find(
      (r) => r.factor === 'pmremQuality' && r.requestedValue === 'eco'
    );
    expect(pmremEco2!.readiness.pmremAppliedThisStep).toBe(true);
    expect(pmremEco2!.readiness.pmremCacheHit).toBe(true);
    expect(pmremEco2!.readiness.pmremGenerationMs).toBe(0);
  });

  it('excludes warmup and post-window GPU queries, counts only window disjoints, and drains without gl.finish()', async () => {
    const h = createSyntheticHarness();
    let stepSeen = 0;

    const origWait = h.deps.waitMs!;
    h.deps.waitMs = async (ms, signal) => {
      stepSeen += 1;
      if (stepSeen === 1) {
        // Warmup query kept pending across warmup->measure boundary
        h.glState.resultAvailable = false;
        h.profiler.beginFrameGpuQuery(h.getVirtualNowMs());
        h.profiler.endFrameGpuQuery();
        await origWait(ms, signal);
        h.advanceClock(1); // ensure warmup queries strictly precede measureStartMs
        return;
      } else if (stepSeen === 2) {
        // Resolve the warmup queries with disjoint inside measure window -> must NOT increment window disjoint count
        h.glState.disjoint = true;
        h.glState.resultAvailable = true;
        h.profiler.pollGpuQueries(h.getVirtualNowMs());
        h.glState.disjoint = false;
      } else if (stepSeen === 3) {
        // Issue & resolve 1 genuine in-window disjoint query -> MUST increment gpuDisjointCount to 1
        h.glState.resultAvailable = false;
        h.profiler.beginFrameGpuQuery(h.getVirtualNowMs());
        h.profiler.endFrameGpuQuery();
        h.glState.disjoint = true;
        h.glState.resultAvailable = true;
        h.profiler.pollGpuQueries(h.getVirtualNowMs());
        h.glState.disjoint = false;

        // Simulate a slow CPU frame whose RAF started before measureEndMs, but monotonic clock passed measureEndMs before beginQuery
        const rafNow = h.getVirtualNowMs();
        h.advanceClock(200);
        h.profiler.beginFrameGpuQuery(rafNow);
        h.profiler.endFrameGpuQuery();
        h.profiler.pollGpuQueries(h.getVirtualNowMs());
      }
      await origWait(ms, signal);
    };

    const report = await createReactorBenchmarkRunner(h.deps).run({
      mode: 'quick',
      abWarmupMs: 30,
      abMeasureMs: 120,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      includePassDiagnostics: false,
    });

    expect(report.ab.autoOff!.warmupExcludedGpuQueries).toBeGreaterThanOrEqual(1);
    expect(report.ab.autoOff!.postWindowExcludedGpuQueries).toBeGreaterThanOrEqual(1);
    expect(report.ab.autoOff!.gpuDisjointCount).toBe(1);
    expect(h.glState.finishCalls).toBe(0);
  });

  it('handles dynamic pass_diagnostic pass counts (3 and 7 passes) and missing GPU timer cleanly', async () => {
    const h3 = createSyntheticHarness({
      passLabels: ['RenderPass', 'UnrealBloomPass', 'OutputPass'],
    });
    const r3 = await createReactorBenchmarkRunner(h3.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      passDiagWarmupMs: 20,
      passDiagMeasureMs: 120,
    });
    expect(r3.passDiagnostics.length).toBeGreaterThanOrEqual(1);
    expect(r3.passDiagnostics[0].enabledPassLabels).toEqual(['RenderPass', 'UnrealBloomPass', 'OutputPass']);
    expect(r3.passDiagnostics[0].passes).toHaveLength(3);
    expect(r3.passDiagnostics[0].passes.every((p) => p.avgMs !== null && p.sampleCount > 0)).toBe(true);

    const h7 = createSyntheticHarness({
      passLabels: [
        'RenderPass',
        'GTAOPass',
        'BokehPass',
        'UnrealBloomPass',
        'ShaderPass#4',
        'OutputPass',
        'ShaderPass#6',
      ],
    });
    const r7 = await createReactorBenchmarkRunner(h7.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      passDiagWarmupMs: 20,
      passDiagMeasureMs: 200,
    });
    expect(r7.passDiagnostics[0].enabledPassLabels).toHaveLength(7);
    expect(r7.passDiagnostics[0].passes).toHaveLength(7);

    const hNoTimer = createSyntheticHarness({ gpuTimerSupported: false });
    const rNoTimer = await createReactorBenchmarkRunner(hNoTimer.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      passDiagWarmupMs: 20,
      passDiagMeasureMs: 80,
    });
    expect(rNoTimer.passDiagnostics[0].gpuTimerSupported).toBe(false);
    expect(
      rNoTimer.passDiagnostics[0].passes.every((p) => p.avgMs === null && p.missingReason !== null)
    ).toBe(true);
  });

  it('monitors displayRefresh drift (abort vs mark invalid), ignores displayRefreshSource-only changes, marks throttled steps, and applies latest user state on external change', async () => {
    // 1. displayRefreshSource-only change does NOT abort
    let ticks = 0;
    const hSource = createSyntheticHarness({
      onTick: () => {
        ticks += 1;
        if (ticks === 2) {
          hSource.scheduleEnv.displayRefreshSource = 'native_platform';
        }
      },
    });
    const rSource = await createReactorBenchmarkRunner(hSource.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 80,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      includePassDiagnostics: false,
      abortOnScheduleChange: true,
    });
    expect(rSource.status).toBe('completed');
    expect(
      rSource.scheduleEnvironmentChanges.some(
        (e) => e.kind === 'display_refresh_source_changed' && e.affectsSchedule === false
      )
    ).toBe(true);

    // 2. displayRefreshStatus unknown -> known aborts when abortOnScheduleChange: true
    let driftTicks = 0;
    const hDrift = createSyntheticHarness({
      initialSchedule: { displayRefreshStatus: 'unknown', displayRefreshHz: null, displayCap: null },
      onTick: () => {
        driftTicks += 1;
        if (driftTicks === 2) {
          hDrift.scheduleEnv.displayRefreshStatus = 'known';
          hDrift.scheduleEnv.displayRefreshHz = 144;
          hDrift.scheduleEnv.displayCap = 144;
        }
      },
    });
    const rDriftAbort = await createReactorBenchmarkRunner(hDrift.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 120,
      abortOnScheduleChange: true,
    });
    expect(rDriftAbort.status).toBe('cancelled');
    expect(rDriftAbort.cancelReason).toBe('schedule_drift');
    expect(
      rDriftAbort.scheduleEnvironmentChanges.some((e) => e.kind === 'display_refresh_changed')
    ).toBe(true);

    // 2b. displayRefreshStatus drift with abortOnScheduleChange: false marks invalid_schedule_drift
    let driftTicks2 = 0;
    const hDriftMark = createSyntheticHarness({
      initialSchedule: { displayRefreshStatus: 'unknown', displayRefreshHz: null, displayCap: null },
      onTick: () => {
        driftTicks2 += 1;
        if (driftTicks2 === 2) {
          hDriftMark.scheduleEnv.displayRefreshStatus = 'known';
          hDriftMark.scheduleEnv.displayRefreshHz = 120;
          hDriftMark.scheduleEnv.displayCap = 120;
        }
      },
    });
    const rDriftMark = await createReactorBenchmarkRunner(hDriftMark.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 120,
      ofatWarmupMs: 10,
      ofatMeasureMs: 20,
      includePassDiagnostics: false,
      abortOnScheduleChange: false,
    });
    expect(rDriftMark.status).toBe('completed');
    expect(rDriftMark.ab.autoOff!.validity).toBe('invalid_schedule_drift');

    // 3. Intentional throttle marks invalid_throttled
    const hThrottled = createSyntheticHarness({
      initialSchedule: { budgetTargetFps: 30, intentionalThrottleReason: 'user_target_fps_sub60' },
    });
    const rThrottled = await createReactorBenchmarkRunner(hThrottled.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 60,
      ofatWarmupMs: 10,
      ofatMeasureMs: 20,
      includePassDiagnostics: false,
    });
    expect(rThrottled.ab.autoOff!.validity).toBe('invalid_throttled');

    // 4. External user config change aborts and applies LATEST user state (not stale snapshot)
    let userTicks = 0;
    const hUser = createSyntheticHarness({
      onTick: () => {
        userTicks += 1;
        if (userTicks === 2) {
          hUser.userState.graphicsConfig = {
            ...hUser.userState.graphicsConfig,
            renderScale: 0.75,
          };
        }
      },
    });
    const rUser = await createReactorBenchmarkRunner(hUser.deps).run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 150,
    });
    expect(rUser.status).toBe('cancelled');
    expect(rUser.cancelReason).toBe('user_config_changed');
    expect(rUser.restoration.strategy).toBe('applied_latest_user_state');
    expect(hUser.qualityManager.getEffectiveConfig().renderScale).toBe(0.75);
  });

  it('enforces preflight blockers and produces valid JSON/Markdown reports with clipboard fallback', async () => {
    const h = createSyntheticHarness();
    const runner = createReactorBenchmarkRunner(h.deps);

    h.setDiagnosticLockOwner('stage1-suite');
    const blocked = await runner.run({ mode: 'quick' });
    expect(blocked.status).toBe('failed');
    expect(blocked.failureReason).toContain('stage1-suite');
    h.setDiagnosticLockOwner(null);

    h.setWebglState('lost');
    const lostReport = await runner.run({ mode: 'quick' });
    expect(lostReport.status).toBe('failed');
    expect(lostReport.failureReason).toContain('lost');
    h.setWebglState('available');

    const okReport = await runner.run({
      mode: 'quick',
      abWarmupMs: 20,
      abMeasureMs: 40,
      ofatWarmupMs: 20,
      ofatMeasureMs: 40,
      passDiagWarmupMs: 20,
      passDiagMeasureMs: 60,
    });

    const jsonStr = formatBenchmarkReportJson(okReport);
    expect(JSON.parse(jsonStr).schemaVersion).toBe('arc-098-v1');

    const mdStr = formatBenchmarkReportMarkdown(okReport);
    expect(mdStr).toContain('# A.R.C. Reactor Benchmark Report');
    expect(mdStr).toContain('## A/B');
    expect(mdStr).toContain('## OFAT');
    expect(mdStr).toContain('## Isolated Pass Diagnostics');

    const copyResult = await copyBenchmarkReportText(mdStr, 'markdown');
    expect(copyResult.format).toBe('markdown');
  });

  it('verifies ReactorTextureRegistry.whenTierReady settles after onReady, on immediate supersession, abort, and disposeAll', async () => {
    const prevDocument = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => {},
        }),
      }),
    };

    try {
      const reg = new ReactorTextureRegistry();
      const events: string[] = [];

      // Request tier 256 (procedural) -> resolves strictly AFTER onReady runs
      reg.requestTier(256, 4, true, () => {
        events.push('onReady:256');
      });
      const ready256 = await reg.whenTierReady(256, { timeoutMs: 3000 });
      expect(ready256.status).toBe('ready');
      expect(ready256.appliedTier).toBe(256);
      expect(events).toEqual(['onReady:256']);

      // Already applied tier resolves immediately
      const instant = await reg.whenTierReady(256, { timeoutMs: 100 });
      expect(instant.status).toBe('ready');

      // Supersession settles immediately BEFORE async load completes
      reg.requestTier(512, 4, true, () => {
        events.push('onReady:512-stale');
      });
      const wait512 = reg.whenTierReady(512, { timeoutMs: 3000 });
      reg.requestTier(256, 4, true, () => {
        events.push('onReady:256-second');
      });
      const supersededRes = await wait512;
      expect(supersededRes.status).toBe('superseded');
      expect(events).not.toContain('onReady:512-stale');

      // Aborted waiter settles with 'aborted'
      const ac = new AbortController();
      ac.abort();
      const aborted = await reg.whenTierReady(2048, { timeoutMs: 1000, signal: ac.signal });
      expect(aborted.status).toBe('aborted');

      // Pending waiter settles with 'disposed' on disposeAll()
      const pendingDispose = reg.whenTierReady(2048, { timeoutMs: 5000 });
      reg.disposeAll();
      const disposedRes = await pendingDispose;
      expect(disposedRes.status).toBe('disposed');
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as any).document;
      } else {
        (globalThis as any).document = prevDocument;
      }
    }
  });
});
