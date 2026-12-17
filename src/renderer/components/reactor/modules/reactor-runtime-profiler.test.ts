import { describe, it, expect, vi } from 'vitest';
import {
  createReactorRuntimeProfiler,
  estimateGpuResourceMemoryBytes,
} from './reactor-runtime-profiler';

function createMockWebGL2Renderer(options?: {
  hasExtension?: boolean;
  disjoint?: boolean;
  resultAvailable?: boolean;
  resultNs?: number;
}) {
  const ext = options?.hasExtension === false
    ? null
    : { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };

  let openQueries = 0;
  let maxConcurrentOpen = 0;
  let querySeq = 0;
  const finish = vi.fn();
  const state = {
    disjoint: options?.disjoint ?? false,
    resultAvailable: options?.resultAvailable ?? true,
    resultNs: options?.resultNs ?? 4_200_000,
    createdQueries: 0,
    deletedQueries: 0,
  };

  const gl = {
    QUERY_RESULT_AVAILABLE: 0x8867,
    QUERY_RESULT: 0x8866,
    getExtension: vi.fn((name: string) => (name === 'EXT_disjoint_timer_query_webgl2' ? ext : null)),
    createQuery: vi.fn(() => {
      state.createdQueries++;
      return { id: ++querySeq };
    }),
    beginQuery: vi.fn(() => {
      openQueries++;
      if (openQueries > maxConcurrentOpen) maxConcurrentOpen = openQueries;
      if (openQueries > 1) throw new Error('Nested TIME_ELAPSED_EXT query is invalid in WebGL2');
    }),
    endQuery: vi.fn(() => {
      openQueries = Math.max(0, openQueries - 1);
    }),
    deleteQuery: vi.fn(() => {
      state.deletedQueries++;
    }),
    getParameter: vi.fn((p: number) => (ext && p === ext.GPU_DISJOINT_EXT ? state.disjoint : 0)),
    getQueryParameter: vi.fn((_q: any, p: number) => {
      if (p === 0x8867) return state.resultAvailable;
      if (p === 0x8866) return state.resultNs;
      return 0;
    }),
    finish,
  };

  const renderer: any = {
    capabilities: { isWebGL2: true },
    getContext: () => gl,
    info: {
      autoReset: true,
      render: { calls: 0, triangles: 0, points: 0, lines: 0, frame: 0 },
      memory: { geometries: 12, textures: 5 },
      reset: vi.fn(function (this: any) {
        this.render.calls = 0;
        this.render.triangles = 0;
        this.render.points = 0;
        this.render.lines = 0;
      }),
    },
  };

  return {
    renderer,
    gl,
    state,
    getMaxConcurrentOpen: () => maxConcurrentOpen,
  };
}

describe('reactor-runtime-profiler (ARC-097)', () => {
  it('enforces bounded query pool (<= 6), non-blocking polling, and never calls gl.finish()', () => {
    const mock = createMockWebGL2Renderer({ resultAvailable: false });
    const profiler = createReactorRuntimeProfiler(mock.renderer);
    expect(profiler.gpuTimerSupported).toBe(true);
    expect(mock.renderer.info.autoReset).toBe(false);

    // Issue 10 frames while GPU never reports QUERY_RESULT_AVAILABLE
    for (let i = 0; i < 10; i++) {
      const t = 1000 + i * 16;
      profiler.beginMeasuredFrame(t);
      profiler.beginFrameGpuQuery(t);
      profiler.endFrameGpuQuery();
      profiler.endMeasuredFrame(t, 1.2, 0.8);
    }

    expect(mock.state.createdQueries).toBe(6);
    expect(mock.gl.finish).not.toHaveBeenCalled();
    expect(profiler.getSnapshot(1200).gpuSampleValid).toBe(false);

    // Once results become available, pool drains and produces valid ms
    mock.state.resultAvailable = true;
    mock.state.resultNs = 5_500_000;
    profiler.pollGpuQueries(1250);
    const snap = profiler.getSnapshot(1250);
    expect(snap.gpuSampleValid).toBe(true);
    expect(snap.lastGpuTimeMs).toBeCloseTo(5.5, 2);
    expect(mock.state.deletedQueries).toBe(6);
  });

  it('discards queries on GPU_DISJOINT_EXT and context loss/restore', () => {
    const mock = createMockWebGL2Renderer({ resultAvailable: false });
    const profiler = createReactorRuntimeProfiler(mock.renderer);

    profiler.beginMeasuredFrame(100);
    profiler.beginFrameGpuQuery(100);
    profiler.endFrameGpuQuery();
    profiler.endMeasuredFrame(100, 1.0, 0.5);

    mock.state.disjoint = true;
    profiler.pollGpuQueries(116);
    expect(profiler.getSnapshot(116).gpuSampleValid).toBe(false);
    expect(mock.state.deletedQueries).toBe(1);

    // Context loss discards & blocks queries until restore
    mock.state.disjoint = false;
    profiler.handleContextLost();
    profiler.beginFrameGpuQuery(132);
    expect(mock.state.createdQueries).toBe(1);

    profiler.handleContextRestored();
    mock.state.resultAvailable = true;
    profiler.beginFrameGpuQuery(148);
    profiler.endFrameGpuQuery();
    profiler.pollGpuQueries(164);
    expect(profiler.getSnapshot(164).gpuSampleValid).toBe(true);
  });

  it('enforces mutually exclusive frame vs pass_diagnostic modes with zero nested TIME_ELAPSED_EXT queries', () => {
    const mock = createMockWebGL2Renderer({ resultAvailable: true, resultNs: 2_000_000 });
    const profiler = createReactorRuntimeProfiler(mock.renderer);

    profiler.beginMeasuredFrame(100);
    profiler.beginFrameGpuQuery(100);
    profiler.endFrameGpuQuery();
    profiler.endMeasuredFrame(100, 1.0, 0.5);
    expect(profiler.getSnapshot(100).gpuSampleValid).toBe(true);

    // Switch to pass_diagnostic -> frame GPU telemetry invalidated
    profiler.setGpuTimingMode('pass_diagnostic');
    expect(profiler.getSnapshot(116).gpuSampleValid).toBe(false);
    expect(profiler.getSnapshot(116).lastGpuTimeMs).toBeNull();

    // Frame query API must be a no-op in pass_diagnostic mode
    profiler.beginFrameGpuQuery(116);
    const passA = { enabled: true, needsSwap: true, renderToScreen: false, constructor: { name: 'RenderPass' }, render: vi.fn() };
    const passB = { enabled: true, needsSwap: false, renderToScreen: false, constructor: { name: 'BloomPass' }, render: vi.fn() };
    const composer: any = {
      passes: [passA, passB],
      renderToScreen: true,
      readBuffer: {},
      writeBuffer: {},
      swapBuffers: vi.fn(),
    };

    profiler.renderComposerWithPassDiagnostics(composer, mock.renderer, 116);
    expect(mock.getMaxConcurrentOpen()).toBe(1);
    const diagSnap = profiler.getSnapshot(116);
    expect(diagSnap.gpuSampleValid).toBe(false);
    expect(diagSnap.diagnosticPassTimingsMs.RenderPass).toBeCloseTo(2.0, 2);
    expect(diagSnap.diagnosticPassTimingsMs.BloomPass).toBeCloseTo(2.0, 2);

    // Return to frame mode resumes cleanly
    profiler.setGpuTimingMode('frame');
    profiler.beginFrameGpuQuery(132);
    profiler.endFrameGpuQuery();
    profiler.pollGpuQueries(148);
    expect(profiler.getSnapshot(148).gpuSampleValid).toBe(true);
  });

  it('enforces >=120/>=300 p95/p99 thresholds, retains >500ms stalls in rawActiveFrameInterval while excluding them from boundedFrameInterval, and isolates renderer.info', () => {
    const mock = createMockWebGL2Renderer({ hasExtension: false });
    const profiler = createReactorRuntimeProfiler(mock.renderer);

    let t = 1000;
    for (let i = 0; i < 20; i++) {
      profiler.beginMeasuredFrame(t);
      mock.renderer.info.render.calls = 15;
      profiler.endMeasuredFrame(t, 1.5, 0.9);
      t += i === 18 ? 40 : 16;
    }
    // < 120 samples => p95 and p99 must be null (no premature percentiles)
    const smallSnap = profiler.getSnapshot(t);
    expect(smallSnap.rawActiveFrameInterval.p95).toBeNull();
    expect(smallSnap.rawActiveFrameInterval.p99).toBeNull();
    expect(smallSnap.boundedFrameInterval.sampleCount).toBe(19);

    // Inject >500ms active stall gap -> retained in rawActiveFrameInterval, excluded from boundedFrameInterval
    t += 900;
    profiler.beginMeasuredFrame(t);
    profiler.endMeasuredFrame(t, 1.5, 0.9);
    const stallSnap = profiler.getSnapshot(t);
    expect(stallSnap.rawActiveFrameInterval.sampleCount).toBe(20);
    expect(stallSnap.rawActiveFrameInterval.avg!).toBeGreaterThan(55);
    expect(stallSnap.activeLongStallCount).toBe(1);
    expect(stallSnap.boundedFrameInterval.sampleCount).toBe(19);
    expect(stallSnap.boundedFrameInterval.avg!).toBeLessThan(20);

    // Feed up to 300 active frames to verify p95 (>=120) and p99 (>=300) nearest-rank outputs
    for (let i = 0; i < 285; i++) {
      t += i % 50 === 0 ? 45 : 16;
      profiler.beginMeasuredFrame(t);
      profiler.endMeasuredFrame(t, 1.5, 0.9);
    }
    const fullSnap = profiler.getSnapshot(t);
    expect(fullSnap.boundedFrameInterval.p95).toBeGreaterThanOrEqual(16);
    expect(fullSnap.boundedFrameInterval.p99).toBeGreaterThanOrEqual(45);
    expect(fullSnap.boundedFrameInterval.p99).toBeLessThan(100);
    expect(fullSnap.rawActiveFrameInterval.p95).not.toBeNull();
    expect(fullSnap.rawActiveFrameInterval.p99).not.toBeNull();

    // runIsolatedMeasurement must save and restore renderer.info counters
    mock.renderer.info.render.calls = 18;
    profiler.runIsolatedMeasurement(() => {
      mock.renderer.info.render.calls = 999;
    });
    expect(mock.renderer.info.render.calls).toBe(18);
  });

  it('estimates GPU resource memory with bokehAllocated = false contributing 0 bytes', () => {
    const withoutBokeh = estimateGpuResourceMemoryBytes({
      composerWidth: 1920,
      composerHeight: 1080,
      composerSamples: 4,
      composerIsHalfFloat: true,
      gtaoEnabled: true,
      gtaoWidth: 960,
      gtaoHeight: 540,
      bloomEnabled: true,
      bloomWidth: 960,
      bloomHeight: 540,
      bokehAllocated: false,
      shadowEnabled: true,
      shadowMapSize: 1024,
      pmremQuality: 'high',
      texturesBytes: 4 * 1024 * 1024,
    });
    expect(withoutBokeh.isEstimate).toBe(true);
    expect(withoutBokeh.bokehTargetBytes).toBe(0);
    expect(withoutBokeh.totalBytes).toBeGreaterThan(0);

    const withBokeh = estimateGpuResourceMemoryBytes({
      composerWidth: 1920,
      composerHeight: 1080,
      composerSamples: 4,
      composerIsHalfFloat: true,
      gtaoEnabled: true,
      gtaoWidth: 960,
      gtaoHeight: 540,
      bloomEnabled: true,
      bloomWidth: 960,
      bloomHeight: 540,
      bokehAllocated: true,
      shadowEnabled: true,
      shadowMapSize: 1024,
      pmremQuality: 'high',
      texturesBytes: 4 * 1024 * 1024,
    });
    expect(withBokeh.bokehTargetBytes).toBeGreaterThan(0);
    expect(withBokeh.totalBytes).toBeGreaterThan(withoutBokeh.totalBytes);
  });

  it('recovers GPU frame timer cleanly when composer.render() throws inside try/finally', () => {
    const mock = createMockWebGL2Renderer({ resultAvailable: true, resultNs: 3_100_000 });
    const profiler = createReactorRuntimeProfiler(mock.renderer);

    // Simulate useReactor3D render block throwing on frame 1
    expect(() => {
      profiler.beginFrameGpuQuery(100);
      try {
        throw new Error('Simulated WebGL draw error');
      } finally {
        profiler.endFrameGpuQuery();
      }
    }).toThrow('Simulated WebGL draw error');

    expect(mock.gl.beginQuery).toHaveBeenCalledTimes(1);
    expect(mock.gl.endQuery).toHaveBeenCalledTimes(1);

    // Subsequent frame must open and resolve a valid GPU sample without leaking activeQueryOpen
    profiler.beginFrameGpuQuery(116);
    profiler.endFrameGpuQuery();
    profiler.pollGpuQueries(132);

    expect(mock.gl.beginQuery).toHaveBeenCalledTimes(2);
    expect(mock.gl.endQuery).toHaveBeenCalledTimes(2);
    expect(mock.getMaxConcurrentOpen()).toBe(1);
    const snap = profiler.getSnapshot(132);
    expect(snap.gpuSampleValid).toBe(true);
    expect(snap.lastGpuTimeMs).toBeCloseTo(3.1, 2);
  });

  it('measures all 7 enabled passes across diagnostic windows with <= 6 in-flight queries, real deltaSec, and disambiguated ShaderPass labels', () => {
    const mock = createMockWebGL2Renderer({ resultAvailable: false, resultNs: 1_500_000 });
    const profiler = createReactorRuntimeProfiler(mock.renderer);
    profiler.setGpuTimingMode('pass_diagnostic');

    const observedRenderToScreen: boolean[] = [];
    const observedDeltas: number[] = [];
    const makePass = (ctorName: string, needsSwap: boolean) => ({
      enabled: true,
      needsSwap,
      renderToScreen: false,
      constructor: { name: ctorName },
      render: vi.fn(function (this: any, _r: any, _wb: any, _rb: any, dt: number) {
        observedRenderToScreen.push(this.renderToScreen);
        observedDeltas.push(dt);
      }),
    });

    const passes = [
      makePass('RenderPass', true),
      makePass('GTAOPass', false),
      makePass('BokehPass', true),
      makePass('UnrealBloomPass', true),
      makePass('ShaderPass', true), // ColorGradingVignetteShader
      makePass('OutputPass', true),
      makePass('ShaderPass', false), // FXAAShader (7th pass)
    ];

    const composer: any = {
      passes,
      renderToScreen: true,
      readBuffer: {},
      writeBuffer: {},
      swapBuffers: vi.fn(),
    };

    // Frame 1: queries stay in-flight (async GPU). Pool must cap at 6 while all 7 passes still render.
    profiler.renderComposerWithPassDiagnostics(composer, mock.renderer, 100, 0.025);
    expect(mock.state.createdQueries).toBe(6);
    expect(mock.getMaxConcurrentOpen()).toBe(1);
    expect(composer.swapBuffers).toHaveBeenCalledTimes(5);
    expect(observedRenderToScreen).toEqual([false, false, false, false, false, false, true]);
    expect(observedDeltas).toEqual([0.025, 0.025, 0.025, 0.025, 0.025, 0.025, 0.025]);

    // Frame 2 while still pending: 0 new queries issued, pool never exceeds 6
    profiler.renderComposerWithPassDiagnostics(composer, mock.renderer, 125, 0.025);
    expect(mock.state.createdQueries).toBe(6);

    // Frame 3: GPU results become available -> Frame 1 queries (passes 0..5) drain, cursor starts at pass 6 (7th pass)
    mock.state.resultAvailable = true;
    mock.state.resultNs = 1_250_000;
    profiler.renderComposerWithPassDiagnostics(composer, mock.renderer, 150, 0.033);
    profiler.pollGpuQueries(166);

    const timings = profiler.getSnapshot(166).diagnosticPassTimingsMs;
    expect(Object.keys(timings).sort()).toEqual([
      'BokehPass',
      'GTAOPass',
      'OutputPass',
      'RenderPass',
      'ShaderPass#4',
      'ShaderPass#6',
      'UnrealBloomPass',
    ]);
    for (const key of Object.keys(timings)) {
      expect(timings[key]).toBeCloseTo(1.25, 2);
    }
    expect(mock.getMaxConcurrentOpen()).toBe(1);
  });

  it('isolates pass_diagnostic from normal frame/CPU rings, resets frame anchor on mode switch, and stamps issuedAtMs with monotonic clock', () => {
    let monoMs = 1000;
    const mock = createMockWebGL2Renderer({ resultAvailable: false, resultNs: 2_500_000 });
    const profiler = createReactorRuntimeProfiler(mock.renderer, { nowMs: () => monoMs });

    const frameEvents: number[] = [];
    const gpuEvents: Array<{ mode: string; passLabel: string | null; issuedAtMs: number; valid: boolean }> = [];
    profiler.setSampleObservers({
      onFrameSample: (ev) => frameEvents.push(ev.nowMs),
      onGpuQueryResolved: (ev) =>
        gpuEvents.push({ mode: ev.mode, passLabel: ev.passLabel, issuedAtMs: ev.issuedAtMs, valid: ev.valid }),
    });

    // Normal frame 1 & 2 -> emits frame samples and captures monotonic issuedAtMs right before beginQuery
    monoMs = 1010;
    profiler.beginMeasuredFrame(500); // intentionally different RAF timestamp (500 vs mono 1010)
    monoMs = 1018;
    profiler.beginFrameGpuQuery(500);
    profiler.endFrameGpuQuery();
    profiler.endMeasuredFrame(500, 1.0, 0.5);

    monoMs = 1026;
    profiler.beginMeasuredFrame(516);
    profiler.endMeasuredFrame(516, 1.1, 0.6);
    expect(frameEvents).toEqual([500, 516]);
    expect(profiler.getSnapshot(516).rawActiveFrameInterval.sampleCount).toBe(1);

    // Pause issuance -> no new queries created
    profiler.setGpuQueryIssuancePaused(true);
    expect(profiler.isGpuQueryIssuancePaused()).toBe(true);
    expect(profiler.getInFlightQueryCount()).toBe(1);
    profiler.beginFrameGpuQuery(532);
    profiler.endFrameGpuQuery();
    expect(mock.state.createdQueries).toBe(1);
    profiler.setGpuQueryIssuancePaused(false);

    // Resolve frame query and verify issuedAtMs === 1018 (monotonic clock right before beginQuery, NOT RAF 500)
    mock.state.resultAvailable = true;
    monoMs = 1040;
    profiler.pollGpuQueries(532);
    expect(gpuEvents).toHaveLength(1);
    expect(gpuEvents[0]).toEqual({ mode: 'frame', passLabel: null, issuedAtMs: 1018, valid: true });

    // Switch to pass_diagnostic -> normal rings must NOT receive samples and onFrameSample must NOT fire
    profiler.setGpuTimingMode('pass_diagnostic');
    const frameCountBefore = profiler.getSnapshot(600).rawActiveFrameInterval.sampleCount;
    const cpuCountBefore = profiler.getSnapshot(600).cpuUpdate.sampleCount;
    monoMs = 2000;
    profiler.beginMeasuredFrame(600);
    const passA = { enabled: true, needsSwap: false, renderToScreen: false, constructor: { name: 'RenderPass' }, render: vi.fn() };
    const composer: any = {
      passes: [passA],
      renderToScreen: true,
      readBuffer: {},
      writeBuffer: {},
      swapBuffers: vi.fn(),
    };
    profiler.renderComposerWithPassDiagnostics(composer, mock.renderer, 600, 0.016);
    profiler.endMeasuredFrame(600, 9.9, 9.9);
    expect(frameEvents).toEqual([500, 516]);
    expect(profiler.getSnapshot(600).rawActiveFrameInterval.sampleCount).toBe(frameCountBefore);
    expect(profiler.getSnapshot(600).cpuUpdate.sampleCount).toBe(cpuCountBefore);

    // Switch back to frame -> frame anchor reset means first frame produces NO cross-mode interval
    profiler.setGpuTimingMode('frame');
    profiler.beginMeasuredFrame(650);
    profiler.endMeasuredFrame(650, 1.0, 0.5);
    expect(profiler.getSnapshot(650).rawActiveFrameInterval.sampleCount).toBe(frameCountBefore);
    expect(frameEvents).toEqual([500, 516, 650]);

    // Second frame after return DOES record normal 16ms interval (666 - 650)
    profiler.beginMeasuredFrame(666);
    profiler.endMeasuredFrame(666, 1.0, 0.5);
    expect(profiler.getSnapshot(666).rawActiveFrameInterval.sampleCount).toBe(frameCountBefore + 1);
    expect(profiler.getSnapshot(666).rawActiveFrameInterval.avg).toBeCloseTo(16, 1);
  });

  it('tracks successful-frame timestamp anchor across aborted attempts, enforces 7 disjoint counters, and fans out addSampleObserver', () => {
    const mock = createMockWebGL2Renderer({ hasExtension: false });
    const profiler = createReactorRuntimeProfiler(mock.renderer);
    const seenA: Array<{ raw: number | null; bounded: number | null; reason: string | null }> = [];
    const seenB: number[] = [];
    const unsubA = profiler.addSampleObserver({
      onFrameSample: (ev) => seenA.push({ raw: ev.rawFrameIntervalMs, bounded: ev.boundedFrameIntervalMs, reason: ev.activeRenderExclusionReason }),
    });
    const unsubB = profiler.addSampleObserver({ onFrameSample: (ev) => seenB.push(ev.nowMs) });

    // Frame 1 succeeds at t=1000 (anchor = 1000)
    profiler.beginMeasuredFrame(1000);
    profiler.endMeasuredFrame(1000, 1, 1);

    // Aborted frame at t=1016 must NOT overwrite successful anchor (1000)
    profiler.beginMeasuredFrame(1016);
    profiler.abortMeasuredFrame('scheduler_paused');

    // Frame 2 succeeds at t=1510: 1510 - 1000 = 510ms (>500 => allLongStallCount=1), whereas 1510 - 1016 = 494ms would NOT!
    profiler.beginMeasuredFrame(1510);
    profiler.endMeasuredFrame(1510, 1, 1);

    // Hidden period spanning 690ms (2200 - 1510 > 500ms) increments hiddenIntervalCount & allLongStallCount without adding active stall
    profiler.notifyHiddenPeriod();
    profiler.beginMeasuredFrame(2200);
    profiler.endMeasuredFrame(2200, 1, 1);
    profiler.beginMeasuredFrame(2216);
    profiler.endMeasuredFrame(2216, 1, 1);

    // Intentional JS throttling across pacer boundary increments throttledIntervalCount
    profiler.notifyPacerThrottled();
    profiler.beginMeasuredFrame(2249, { crossedJsThrottling: true });
    profiler.endMeasuredFrame(2249, 1, 1);

    // Long active stall (700ms) -> activeLongStallCount + allLongStallCount
    profiler.beginMeasuredFrame(2949);
    profiler.endMeasuredFrame(2949, 1, 1);

    unsubA();
    profiler.beginMeasuredFrame(2965);
    profiler.endMeasuredFrame(2965, 1, 1);
    expect(seenB).toHaveLength(7);
    expect(seenA).toHaveLength(6);
    unsubB();

    const snap = profiler.getSnapshot(2965);
    expect(snap.droppedIntervalCount).toBe(1);
    expect(snap.hiddenIntervalCount).toBe(1);
    expect(snap.throttledIntervalCount).toBe(1);
    expect(snap.rawFrameIntervalCount).toBe(3);
    expect(snap.activeLongStallCount).toBe(1);
    expect(snap.allLongStallCount).toBe(3); // 510ms dropped + 690ms hidden + 700ms active
    expect(
      snap.hiddenIntervalCount + snap.droppedIntervalCount + snap.throttledIntervalCount + snap.rawFrameIntervalCount
    ).toBe(snap.allRawIntervalCount);
    expect(seenA[1]).toEqual({ raw: null, bounded: null, reason: 'scheduler_paused' });
    expect(seenA[2]).toEqual({ raw: null, bounded: null, reason: 'page_hidden' });
    expect(seenA[3]).toEqual({ raw: 16, bounded: 16, reason: null });
    expect(seenA[4]).toEqual({ raw: null, bounded: null, reason: 'intentional_throttle' });
    expect(seenA[5]).toEqual({ raw: 700, bounded: null, reason: null });

    profiler.dispose();
  });

  it('ARC-101: tracks separate notify, abortMeasuredFrame, and handleContextLost counters with mode isolation and counterEpoch reset semantics', () => {
    const mock = createMockWebGL2Renderer({ hasExtension: false });
    const profiler = createReactorRuntimeProfiler(mock.renderer);

    // 1. Repeated notify* and abortMeasuredFrame calls with 0 completed frames
    profiler.notifyHiddenPeriod();
    profiler.notifyHiddenPeriod();
    profiler.notifySchedulerPaused();
    profiler.notifyPacerThrottled();
    profiler.notifyPacerThrottled();
    profiler.notifyPacerThrottled();

    profiler.abortMeasuredFrame('scheduler_paused');
    profiler.abortMeasuredFrame('page_hidden');
    profiler.abortMeasuredFrame('context_lost');
    profiler.abortMeasuredFrame('render_error');
    profiler.abortMeasuredFrame('render_error');

    // handleContextLost is tracked separately from abortMeasuredFrame('context_lost')
    profiler.handleContextLost();
    profiler.handleContextRestored();

    const snap1 = profiler.getSnapshot(1000);
    expect(snap1.rawFrameIntervalCount).toBe(0);
    expect(snap1.droppedIntervalCount).toBe(0);
    expect(snap1.diagnosticCounters).toEqual({
      counterEpoch: 0,
      notifyHiddenPeriodCount: 2,
      notifySchedulerPausedCount: 1,
      notifyPacerThrottledCount: 3,
      abortMeasuredFrameTotal: 5,
      abortMeasuredFrameByReason: {
        scheduler_paused: 1,
        page_hidden: 1,
        context_lost: 1,
        render_error: 2,
      },
      contextLostEventCount: 1,
    });

    // Defensive copy: mutating snapshot nested object must not affect profiler state
    snap1.diagnosticCounters!.abortMeasuredFrameByReason.render_error = 999;
    expect(profiler.getSnapshot(1001).diagnosticCounters!.abortMeasuredFrameByReason.render_error).toBe(2);

    // 2. pass_diagnostic mode does NOT increment counters, and switching modes preserves counters & counterEpoch
    profiler.setGpuTimingMode('pass_diagnostic');
    profiler.notifyHiddenPeriod();
    profiler.notifySchedulerPaused();
    profiler.notifyPacerThrottled();
    profiler.abortMeasuredFrame('scheduler_paused');
    profiler.handleContextLost();
    profiler.handleContextRestored();
    profiler.setGpuTimingMode('frame');

    const snapAfterSwitch = profiler.getSnapshot(1050);
    expect(snapAfterSwitch.diagnosticCounters).toEqual({
      counterEpoch: 0,
      notifyHiddenPeriodCount: 2,
      notifySchedulerPausedCount: 1,
      notifyPacerThrottledCount: 3,
      abortMeasuredFrameTotal: 5,
      abortMeasuredFrameByReason: {
        scheduler_paused: 1,
        page_hidden: 1,
        context_lost: 1,
        render_error: 2,
      },
      contextLostEventCount: 1,
    });

    // 3. reset() clears all cumulative counters and increments counterEpoch
    profiler.reset();
    const snapAfterReset = profiler.getSnapshot(1100);
    expect(snapAfterReset.diagnosticCounters).toEqual({
      counterEpoch: 1,
      notifyHiddenPeriodCount: 0,
      notifySchedulerPausedCount: 0,
      notifyPacerThrottledCount: 0,
      abortMeasuredFrameTotal: 0,
      abortMeasuredFrameByReason: {
        scheduler_paused: 0,
        page_hidden: 0,
        context_lost: 0,
        render_error: 0,
      },
      contextLostEventCount: 0,
    });

    profiler.dispose();
  });
});



