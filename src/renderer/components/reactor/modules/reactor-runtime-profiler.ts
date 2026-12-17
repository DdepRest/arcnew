import * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import {
  FloatRingBuffer,
  RING_CAPACITY,
  buildRuntimeProfilerSnapshot,
  estimateGpuResourceMemoryBytes,
  executeComposerPassDiagnostics,
  nearestRankPercentile,
  type ActiveRenderExclusionReason,
  type EstimateMemoryParams,
  type EstimatedGpuResourceMemory,
  type GpuTimingMode,
  type ProfilerAntialiasingSummary,
  type ProfilerFrameSampleEvent,
  type ProfilerGpuQueryResolvedEvent,
  type ProfilerRendererInfoSnapshot,
  type RuntimeProfilerSampleObservers,
  type RuntimeProfilerSnapshot,
  type TimingDistribution,
} from './reactor-runtime-profiler-metrics';
import {
  ProfilerIntervalTracker,
  dispatchResolvedGpuQuery,
  emitDisjointQueryEvents,
  fanOutGpuQueryObserver,
  type AbortFrameReason,
  type BeginMeasuredFrameContext,
} from './reactor-runtime-profiler-intervals';
import type { ActiveLightCounts, ShadowMapTelemetry } from './reactor-lighting';

export {
  RING_CAPACITY,
  estimateGpuResourceMemoryBytes,
  nearestRankPercentile,
  type ActiveRenderExclusionReason,
  type EstimateMemoryParams, type EstimatedGpuResourceMemory, type GpuTimingMode,
  type ProfilerAntialiasingSummary, type ProfilerFrameSampleEvent, type ProfilerGpuQueryResolvedEvent,
  type ProfilerRendererInfoSnapshot, type RuntimeProfilerDiagnosticCounters,
  type RuntimeProfilerSampleObservers, type RuntimeProfilerSnapshot, type TimingDistribution,
} from './reactor-runtime-profiler-metrics';
export type { AbortFrameReason, BeginMeasuredFrameContext } from './reactor-runtime-profiler-intervals';

export interface RuntimeProfilerTelemetryProviders {
  getShadowTelemetry?: () => ShadowMapTelemetry | null;
  getActiveLightCounts?: () => ActiveLightCounts | null;
  getAntialiasingSummary?: () => ProfilerAntialiasingSummary | null;
}

interface DisjointTimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number; }
interface InFlightQuery { query: WebGLQuery; issuedAtMs: number; label: string | null; mode: GpuTimingMode; }

const MAX_IN_FLIGHT_QUERIES = 6;
const GPU_SAMPLE_MAX_AGE_MS = 1000;

export interface ReactorRuntimeProfiler {
  readonly gpuTimerSupported: boolean;
  getGpuTimingMode: () => GpuTimingMode;
  setGpuTimingMode: (mode: GpuTimingMode) => void;
  setSampleObservers: (observers: RuntimeProfilerSampleObservers | null) => void;
  addSampleObserver: (observers: RuntimeProfilerSampleObservers) => () => void;
  setTelemetryProviders?: (providers: RuntimeProfilerTelemetryProviders | null) => void;
  setGpuQueryIssuancePaused: (paused: boolean) => void;
  isGpuQueryIssuancePaused: () => boolean;
  getInFlightQueryCount: () => number;
  notifyHiddenPeriod: () => void;
  notifySchedulerPaused: () => void;
  notifyPacerThrottled: () => void;
  beginMeasuredFrame: (nowMs: number, context?: BeginMeasuredFrameContext) => void;
  abortMeasuredFrame: (reason?: AbortFrameReason) => void;
  beginFrameGpuQuery: (nowMs: number) => void;
  endFrameGpuQuery: () => void;
  renderComposerWithPassDiagnostics: (composer: EffectComposer, renderer: THREE.WebGLRenderer, nowMs: number, deltaSec?: number) => void;
  endMeasuredFrame: (nowMs: number, cpuUpdateMs: number, cpuSubmitMs: number) => void;
  pollGpuQueries: (nowMs: number) => void;
  runIsolatedMeasurement: <T>(fn: () => T) => T;
  setEstimatedResourceMemory: (estimate: EstimatedGpuResourceMemory | null) => void;
  getSnapshot: (nowMs?: number) => RuntimeProfilerSnapshot;
  handleContextLost: () => void;
  handleContextRestored: () => void;
  reset: () => void;
  dispose: () => void;
}

export function createReactorRuntimeProfiler(
  renderer: THREE.WebGLRenderer,
  options?: { nowMs?: () => number }
): ReactorRuntimeProfiler {
  const getClockMs = options?.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  let gl: WebGL2RenderingContext | null = null;
  let ext: DisjointTimerExt | null = null;
  let timerDisabledByError = false;
  let contextLost = false;
  let isolatedDepth = 0;
  let gpuTimingMode: GpuTimingMode = 'frame';
  let gpuQueryIssuancePaused = false;
  let sampleObservers: RuntimeProfilerSampleObservers | null = null;
  const additiveObservers = new Set<RuntimeProfilerSampleObservers>();
  let telemetryProviders: RuntimeProfilerTelemetryProviders | null = null;
  let activeQueryOpen = false;
  let activeQueryObj: WebGLQuery | null = null;
  let activeQueryLabel: string | null = null;
  let activeQueryMode: GpuTimingMode = 'frame';
  let activeQueryIssuedAtMs = 0;
  const intervalTracker = new ProfilerIntervalTracker();

  const inFlight: InFlightQuery[] = [];
  const rawActiveFrameIntervalRing = new FloatRingBuffer();
  const boundedFrameIntervalRing = new FloatRingBuffer();
  const cpuUpdateRing = new FloatRingBuffer();
  const cpuSubmitRing = new FloatRingBuffer();
  const gpuTimeRing = new FloatRingBuffer();

  let lastGpuTimeMs: number | null = null;
  let lastGpuSampleAtMs: number | null = null;
  let gpuSampleValid = false;
  let diagnosticPassTimingsMs: Record<string, number> = {};
  let passDiagCursor = 0;
  let estimatedMemory: EstimatedGpuResourceMemory | null = null;
  const lastRendererInfo: ProfilerRendererInfoSnapshot = { calls: 0, triangles: 0, points: 0, lines: 0, geometries: 0, textures: 0 };

  const initExtension = () => {
    ext = null; gl = null;
    if (timerDisabledByError) return;
    try {
      const rawGl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
      const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);
      if (rawGl && isWebGL2 && typeof (rawGl as WebGL2RenderingContext).createQuery === 'function') {
        const found = rawGl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerExt | null;
        if (found) { gl = rawGl as WebGL2RenderingContext; ext = found; }
      }
    } catch { ext = null; gl = null; }
  };

  initExtension();
  if (renderer?.info) renderer.info.autoReset = false;

  const canIssueQuery = (): boolean =>
    !timerDisabledByError && !contextLost && !gpuQueryIssuancePaused && isolatedDepth === 0 && gl !== null && ext !== null;

  const closeActiveQuery = (deleteIfPossible: boolean) => {
    if (activeQueryOpen && gl && ext) { try { gl.endQuery(ext.TIME_ELAPSED_EXT); } catch {} }
    if (deleteIfPossible && activeQueryObj && gl) { try { gl.deleteQuery(activeQueryObj); } catch {} }
    activeQueryOpen = false; activeQueryObj = null; activeQueryLabel = null;
  };

  const discardInFlightQueries = () => {
    closeActiveQuery(!contextLost);
    while (inFlight.length > 0) {
      const item = inFlight.pop()!;
      if (gl && !contextLost) { try { gl.deleteQuery(item.query); } catch {} }
    }
  };

  const beginQueryInternal = (label: string | null): boolean => {
    if (!canIssueQuery() || activeQueryOpen || inFlight.length >= MAX_IN_FLIGHT_QUERIES) return false;
    try {
      const q = gl!.createQuery();
      if (!q) return false;
      const issuedAtMs = getClockMs();
      gl!.beginQuery(ext!.TIME_ELAPSED_EXT, q);
      activeQueryOpen = true; activeQueryObj = q; activeQueryLabel = label;
      activeQueryMode = gpuTimingMode; activeQueryIssuedAtMs = issuedAtMs;
      return true;
    } catch {
      timerDisabledByError = true; discardInFlightQueries(); return false;
    }
  };

  const endQueryInternal = () => {
    if (!activeQueryOpen || !activeQueryObj || !gl || !ext) return;
    try {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      inFlight.push({ query: activeQueryObj, issuedAtMs: activeQueryIssuedAtMs, label: activeQueryLabel, mode: activeQueryMode });
    } catch {
      timerDisabledByError = true;
      try { gl.deleteQuery(activeQueryObj); } catch {}
    } finally {
      activeQueryOpen = false; activeQueryObj = null; activeQueryLabel = null;
    }
  };

  const pollGpuQueries = (nowMs: number) => {
    if (!gl || !ext || contextLost || timerDisabledByError || inFlight.length === 0) return;
    try {
      const gpuObs = fanOutGpuQueryObserver(sampleObservers, additiveObservers);
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        const affected = inFlight.slice();
        discardInFlightQueries();
        gpuSampleValid = false;
        emitDisjointQueryEvents(affected, getClockMs(), gpuObs);
        return;
      }
      while (inFlight.length > 0) {
        const head = inFlight[0];
        if (!gl.getQueryParameter(head.query, gl.QUERY_RESULT_AVAILABLE)) break;
        inFlight.shift();
        const ns = Number(gl.getQueryParameter(head.query, gl.QUERY_RESULT));
        try { gl.deleteQuery(head.query); } catch {}
        dispatchResolvedGpuQuery({
          head, ns, resolvedAtMs: getClockMs(), currentMode: gpuTimingMode,
          onValidPass: (label, ms) => { diagnosticPassTimingsMs[label] = ms; },
          onValidFrame: (ms) => { gpuTimeRing.push(ms); lastGpuTimeMs = ms; lastGpuSampleAtMs = nowMs; gpuSampleValid = true; },
          observer: gpuObs,
        });
      }
    } catch {
      timerDisabledByError = true; gpuSampleValid = false; discardInFlightQueries();
    }
  };

  const setGpuTimingMode = (mode: GpuTimingMode) => {
    if (gpuTimingMode === mode) return;
    discardInFlightQueries();
    gpuTimingMode = mode;
    intervalTracker.clearPendingAndAnchor();
    passDiagCursor = 0; gpuSampleValid = false;
    if (mode === 'pass_diagnostic') {
      diagnosticPassTimingsMs = {}; lastGpuTimeMs = null; lastGpuSampleAtMs = null;
    }
  };

  const beginMeasuredFrame = (_nowMs: number, context?: BeginMeasuredFrameContext) => {
    if (gpuTimingMode === 'frame') intervalTracker.markAttemptContext(context);
    if (renderer?.info) {
      renderer.info.autoReset = false;
      if (typeof renderer.info.reset === 'function') renderer.info.reset();
    }
  };

  const abortMeasuredFrame = (reason: AbortFrameReason = 'scheduler_paused') => {
    closeActiveQuery(!contextLost);
    if (gpuTimingMode === 'frame') {
      intervalTracker.recordAbortMeasuredFrame(reason);
      intervalTracker.markAborted(reason);
    }
  };

  const beginFrameGpuQuery = (nowMs: number) => {
    if (gpuTimingMode !== 'frame') return;
    pollGpuQueries(nowMs);
    beginQueryInternal(null);
  };

  const endFrameGpuQuery = () => { if (gpuTimingMode === 'frame') endQueryInternal(); };

  const renderComposerWithPassDiagnostics = (
    composer: EffectComposer, targetRenderer: THREE.WebGLRenderer, nowMs: number, deltaSec = 1 / 60
  ) => {
    pollGpuQueries(nowMs);
    passDiagCursor = executeComposerPassDiagnostics({
      composer, targetRenderer, deltaSec, isPassDiagnosticMode: gpuTimingMode === 'pass_diagnostic',
      availableQuerySlots: MAX_IN_FLIGHT_QUERIES - inFlight.length, passDiagCursor,
      beginPassQuery: (label) => beginQueryInternal(label), endPassQuery: endQueryInternal,
    });
    pollGpuQueries(nowMs);
  };

  const endMeasuredFrame = (nowMs: number, cpuUpdateMs: number, cpuSubmitMs: number) => {
    if (renderer?.info?.render) {
      lastRendererInfo.calls = renderer.info.render.calls;
      lastRendererInfo.triangles = renderer.info.render.triangles;
      lastRendererInfo.points = renderer.info.render.points;
      lastRendererInfo.lines = renderer.info.render.lines;
    }
    if (renderer?.info?.memory) {
      lastRendererInfo.geometries = renderer.info.memory.geometries;
      lastRendererInfo.textures = renderer.info.memory.textures;
    }
    if (gpuTimingMode === 'frame') {
      const interval = intervalTracker.completeFrame(nowMs, rawActiveFrameIntervalRing, boundedFrameIntervalRing);
      cpuUpdateRing.push(cpuUpdateMs);
      cpuSubmitRing.push(cpuSubmitMs);
      const event: ProfilerFrameSampleEvent = {
        nowMs, gpuTimingMode: 'frame',
        rawFrameIntervalMs: interval.rawFrameIntervalMs,
        boundedFrameIntervalMs: interval.boundedFrameIntervalMs,
        frameIntervalMs: interval.boundedFrameIntervalMs,
        activeRenderExclusionReason: interval.activeRenderExclusionReason,
        cpuUpdateMs, cpuSubmitMs, rendererInfo: { ...lastRendererInfo },
      };
      sampleObservers?.onFrameSample?.(event);
      for (const obs of Array.from(additiveObservers)) obs.onFrameSample?.(event);
    }
    pollGpuQueries(nowMs);
  };

  const runIsolatedMeasurement = <T>(fn: () => T): T => {
    const r = renderer?.info?.render;
    const prevAutoReset = r ? renderer.info.autoReset : true;
    const prev = r ? { calls: r.calls, triangles: r.triangles, points: r.points, lines: r.lines, frame: r.frame } : null;
    isolatedDepth++;
    try { return fn(); } finally {
      isolatedDepth = Math.max(0, isolatedDepth - 1);
      if (r && prev) { renderer.info.autoReset = prevAutoReset; Object.assign(r, prev); }
    }
  };

  const getSnapshot = (nowMs = getClockMs()): RuntimeProfilerSnapshot => buildRuntimeProfilerSnapshot({
    gpuTimerSupported: ext !== null && !timerDisabledByError, gpuTimingMode, gpuSampleValid,
    lastGpuTimeMs, lastGpuSampleAtMs, nowMs, gpuSampleMaxAgeMs: GPU_SAMPLE_MAX_AGE_MS,
    rawActiveFrameInterval: rawActiveFrameIntervalRing.summarize(),
    boundedFrameInterval: boundedFrameIntervalRing.summarize(),
    intervalCounters: intervalTracker.getCounters(),
    diagnosticCounters: intervalTracker.getDiagnosticCounters(),
    cpuUpdate: cpuUpdateRing.summarize(), cpuSubmit: cpuSubmitRing.summarize(), gpuTime: gpuTimeRing.summarize(),
    diagnosticPassTimingsMs, rendererInfo: lastRendererInfo, estimatedResourceMemoryBytes: estimatedMemory,
    ...(telemetryProviders?.getShadowTelemetry ? { shadowTelemetry: telemetryProviders.getShadowTelemetry() } : {}),
    ...(telemetryProviders?.getActiveLightCounts ? { activeLightCounts: telemetryProviders.getActiveLightCounts() } : {}),
    ...(telemetryProviders?.getAntialiasingSummary ? { antialiasingSummary: telemetryProviders.getAntialiasingSummary() } : {}),
  });

  const reset = () => {
    discardInFlightQueries();
    rawActiveFrameIntervalRing.clear(); boundedFrameIntervalRing.clear();
    cpuUpdateRing.clear(); cpuSubmitRing.clear(); gpuTimeRing.clear();
    intervalTracker.resetAll();
    lastGpuTimeMs = null; lastGpuSampleAtMs = null; gpuSampleValid = false;
    diagnosticPassTimingsMs = {}; passDiagCursor = 0;
  };

  return {
    get gpuTimerSupported() { return ext !== null && !timerDisabledByError; },
    getGpuTimingMode: () => gpuTimingMode, setGpuTimingMode,
    setSampleObservers: (obs) => { sampleObservers = obs; },
    addSampleObserver: (obs) => {
      additiveObservers.add(obs);
      let removed = false;
      return () => { if (!removed) { removed = true; additiveObservers.delete(obs); } };
    },
    setTelemetryProviders: (providers) => { telemetryProviders = providers; },
    setGpuQueryIssuancePaused: (paused) => { gpuQueryIssuancePaused = Boolean(paused); },
    isGpuQueryIssuancePaused: () => gpuQueryIssuancePaused,
    getInFlightQueryCount: () => inFlight.length,
    notifyHiddenPeriod: () => { if (gpuTimingMode === 'frame') { intervalTracker.pendingCrossedHidden = true; intervalTracker.recordHiddenNotification(); } },
    notifySchedulerPaused: () => { if (gpuTimingMode === 'frame') { intervalTracker.pendingCrossedPaused = true; intervalTracker.recordSchedulerPausedNotification(); } },
    notifyPacerThrottled: () => { if (gpuTimingMode === 'frame') { intervalTracker.pendingCrossedThrottled = true; intervalTracker.recordPacerThrottledNotification(); } },
    beginMeasuredFrame, abortMeasuredFrame, beginFrameGpuQuery, endFrameGpuQuery, renderComposerWithPassDiagnostics,
    endMeasuredFrame, pollGpuQueries, runIsolatedMeasurement,
    setEstimatedResourceMemory: (estimate) => { estimatedMemory = estimate; },
    getSnapshot,
    handleContextLost: () => {
      contextLost = true; discardInFlightQueries(); gpuSampleValid = false;
      if (gpuTimingMode === 'frame') {
        intervalTracker.recordContextLost();
        intervalTracker.markAborted('context_lost');
      }
    },
    handleContextRestored: () => {
      contextLost = false; timerDisabledByError = false; initExtension();
      if (renderer?.info) renderer.info.autoReset = false;
    },
    reset,
    dispose: () => {
      discardInFlightQueries(); sampleObservers = null; additiveObservers.clear();
      telemetryProviders = null; ext = null; gl = null;
    },
  };
}
