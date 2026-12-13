import * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import {
  FloatRingBuffer,
  estimateGpuResourceMemoryBytes,
  resolveComposerPassLabels,
  selectDiagnosticTimedPasses,
  type EstimateMemoryParams,
  type EstimatedGpuResourceMemory,
  type GpuTimingMode,
  type RuntimeProfilerSnapshot,
  type TimingDistribution,
} from './reactor-runtime-profiler-metrics';

export {
  estimateGpuResourceMemoryBytes,
  type EstimateMemoryParams,
  type EstimatedGpuResourceMemory,
  type GpuTimingMode,
  type RuntimeProfilerSnapshot,
  type TimingDistribution,
} from './reactor-runtime-profiler-metrics';

interface DisjointTimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number; }
interface InFlightQuery { query: WebGLQuery; issuedAtMs: number; label: string | null; }

const MAX_IN_FLIGHT_QUERIES = 6;
const MAX_VALID_FRAME_INTERVAL_MS = 500;
const GPU_SAMPLE_MAX_AGE_MS = 1000;

export interface ReactorRuntimeProfiler {
  readonly gpuTimerSupported: boolean;
  getGpuTimingMode: () => GpuTimingMode;
  setGpuTimingMode: (mode: GpuTimingMode) => void;
  beginMeasuredFrame: (nowMs: number) => void;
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

export function createReactorRuntimeProfiler(renderer: THREE.WebGLRenderer): ReactorRuntimeProfiler {
  let gl: WebGL2RenderingContext | null = null;
  let ext: DisjointTimerExt | null = null;
  let timerDisabledByError = false;
  let contextLost = false;
  let isolatedDepth = 0;
  let gpuTimingMode: GpuTimingMode = 'frame';
  let activeQueryOpen = false;
  let activeQueryObj: WebGLQuery | null = null;
  let activeQueryLabel: string | null = null;
  let activeQueryIssuedAtMs = 0;
  let lastFrameTimestampMs: number | null = null;

  const inFlight: InFlightQuery[] = [];
  const frameIntervalRing = new FloatRingBuffer();
  const cpuUpdateRing = new FloatRingBuffer();
  const cpuSubmitRing = new FloatRingBuffer();
  const gpuTimeRing = new FloatRingBuffer();

  let lastGpuTimeMs: number | null = null;
  let lastGpuSampleAtMs: number | null = null;
  let gpuSampleValid = false;
  let diagnosticPassTimingsMs: Record<string, number> = {};
  let passDiagCursor = 0;
  let estimatedMemory: EstimatedGpuResourceMemory | null = null;

  const lastRendererInfo = { calls: 0, triangles: 0, points: 0, lines: 0, geometries: 0, textures: 0 };

  const initExtension = () => {
    ext = null;
    gl = null;
    if (timerDisabledByError) return;
    try {
      const rawGl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
      const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);
      if (rawGl && isWebGL2 && typeof (rawGl as WebGL2RenderingContext).createQuery === 'function') {
        const found = rawGl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerExt | null;
        if (found) {
          gl = rawGl as WebGL2RenderingContext;
          ext = found;
        }
      }
    } catch {
      ext = null;
      gl = null;
    }
  };

  initExtension();
  if (renderer?.info) {
    renderer.info.autoReset = false;
  }

  const canIssueQuery = (): boolean =>
    !timerDisabledByError && !contextLost && isolatedDepth === 0 && gl !== null && ext !== null;

  const discardInFlightQueries = () => {
    if (activeQueryOpen && gl && ext) {
      try { gl.endQuery(ext.TIME_ELAPSED_EXT); } catch {}
    }
    if (activeQueryObj && gl) {
      try { gl.deleteQuery(activeQueryObj); } catch {}
    }
    activeQueryOpen = false;
    activeQueryObj = null;
    activeQueryLabel = null;
    while (inFlight.length > 0) {
      const item = inFlight.pop()!;
      if (gl && !contextLost) {
        try { gl.deleteQuery(item.query); } catch {}
      }
    }
  };

  const beginQueryInternal = (nowMs: number, label: string | null): boolean => {
    if (!canIssueQuery() || activeQueryOpen || inFlight.length >= MAX_IN_FLIGHT_QUERIES) return false;
    try {
      const q = gl!.createQuery();
      if (!q) return false;
      gl!.beginQuery(ext!.TIME_ELAPSED_EXT, q);
      activeQueryOpen = true;
      activeQueryObj = q;
      activeQueryLabel = label;
      activeQueryIssuedAtMs = nowMs;
      return true;
    } catch {
      timerDisabledByError = true;
      discardInFlightQueries();
      return false;
    }
  };

  const endQueryInternal = () => {
    if (!activeQueryOpen || !activeQueryObj || !gl || !ext) return;
    try {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      inFlight.push({ query: activeQueryObj, issuedAtMs: activeQueryIssuedAtMs, label: activeQueryLabel });
    } catch {
      timerDisabledByError = true;
      try { gl.deleteQuery(activeQueryObj); } catch {}
    } finally {
      activeQueryOpen = false;
      activeQueryObj = null;
      activeQueryLabel = null;
    }
  };

  const pollGpuQueries = (nowMs: number) => {
    if (!gl || !ext || contextLost || timerDisabledByError || inFlight.length === 0) return;
    try {
      const disjoint = Boolean(gl.getParameter(ext.GPU_DISJOINT_EXT));
      if (disjoint) {
        discardInFlightQueries();
        gpuSampleValid = false;
        return;
      }
      while (inFlight.length > 0) {
        const head = inFlight[0];
        const available = Boolean(gl.getQueryParameter(head.query, gl.QUERY_RESULT_AVAILABLE));
        if (!available) break;
        inFlight.shift();
        const ns = Number(gl.getQueryParameter(head.query, gl.QUERY_RESULT));
        try { gl.deleteQuery(head.query); } catch {}
        if (!Number.isFinite(ns) || ns < 0) continue;
        const ms = ns / 1_000_000;
        if (head.label !== null) {
          diagnosticPassTimingsMs[head.label] = ms;
        } else if (gpuTimingMode === 'frame') {
          gpuTimeRing.push(ms);
          lastGpuTimeMs = ms;
          lastGpuSampleAtMs = nowMs;
          gpuSampleValid = true;
        }
      }
    } catch {
      timerDisabledByError = true;
      gpuSampleValid = false;
      discardInFlightQueries();
    }
  };

  const setGpuTimingMode = (mode: GpuTimingMode) => {
    if (gpuTimingMode === mode) return;
    discardInFlightQueries();
    gpuTimingMode = mode;
    if (mode === 'pass_diagnostic') {
      diagnosticPassTimingsMs = {};
      passDiagCursor = 0;
      lastGpuTimeMs = null;
      lastGpuSampleAtMs = null;
      gpuSampleValid = false;
    } else {
      passDiagCursor = 0;
      gpuSampleValid = false;
    }
  };

  const beginMeasuredFrame = (nowMs: number) => {
    if (lastFrameTimestampMs !== null) {
      const dt = nowMs - lastFrameTimestampMs;
      if (dt > 0.5 && dt <= MAX_VALID_FRAME_INTERVAL_MS) {
        frameIntervalRing.push(dt);
      }
    }
    lastFrameTimestampMs = nowMs;
    if (renderer?.info) {
      renderer.info.autoReset = false;
      if (typeof renderer.info.reset === 'function') renderer.info.reset();
    }
  };

  const beginFrameGpuQuery = (nowMs: number) => {
    if (gpuTimingMode !== 'frame') return;
    pollGpuQueries(nowMs);
    beginQueryInternal(nowMs, null);
  };

  const endFrameGpuQuery = () => {
    if (gpuTimingMode !== 'frame') return;
    endQueryInternal();
  };

  const renderComposerWithPassDiagnostics = (
    composer: EffectComposer,
    targetRenderer: THREE.WebGLRenderer,
    nowMs: number,
    deltaSec = 1 / 60
  ) => {
    pollGpuQueries(nowMs);
    const passes = composer.passes || [];
    const enabledIndices: number[] = [];
    for (let i = 0; i < passes.length; i++) {
      if (passes[i]?.enabled) enabledIndices.push(i);
    }
    const lastEnabledIdx = enabledIndices.length > 0 ? enabledIndices[enabledIndices.length - 1] : -1;
    const labels = resolveComposerPassLabels(passes);
    const selection = gpuTimingMode === 'pass_diagnostic'
      ? selectDiagnosticTimedPasses(enabledIndices, MAX_IN_FLIGHT_QUERIES - inFlight.length, passDiagCursor)
      : { timedIndices: new Set<number>(), nextCursor: passDiagCursor };
    passDiagCursor = selection.nextCursor;
    const safeDelta = Number.isFinite(deltaSec) && deltaSec > 0 ? deltaSec : 1 / 60;
    let maskActive = false;

    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i];
      if (!pass || !pass.enabled) continue;
      const prevRenderToScreen = pass.renderToScreen;
      pass.renderToScreen = composer.renderToScreen && i === lastEnabledIdx;
      const started = selection.timedIndices.has(i) && beginQueryInternal(nowMs, labels[i]);
      try {
        pass.render(targetRenderer, composer.writeBuffer, composer.readBuffer, safeDelta, maskActive);
      } finally {
        if (started) endQueryInternal();
        pass.renderToScreen = prevRenderToScreen;
      }
      if (pass.needsSwap) composer.swapBuffers();
      const ctorName = pass.constructor?.name;
      if (ctorName === 'MaskPass') maskActive = true;
      else if (ctorName === 'ClearMaskPass') maskActive = false;
    }
    pollGpuQueries(nowMs);
  };

  const endMeasuredFrame = (nowMs: number, cpuUpdateMs: number, cpuSubmitMs: number) => {
    cpuUpdateRing.push(cpuUpdateMs);
    cpuSubmitRing.push(cpuSubmitMs);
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
    pollGpuQueries(nowMs);
  };

  const runIsolatedMeasurement = <T>(fn: () => T): T => {
    const r = renderer?.info?.render;
    const prevAutoReset = r ? renderer.info.autoReset : true;
    const prev = r ? { calls: r.calls, triangles: r.triangles, points: r.points, lines: r.lines, frame: r.frame } : null;
    isolatedDepth++;
    try {
      return fn();
    } finally {
      isolatedDepth = Math.max(0, isolatedDepth - 1);
      if (r && prev) {
        renderer.info.autoReset = prevAutoReset;
        Object.assign(r, prev);
      }
    }
  };

  const getSnapshot = (nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()): RuntimeProfilerSnapshot => {
    const frameInterval = frameIntervalRing.summarize();
    const achievedAppFps = frameInterval.avg > 0.1 ? 1000 / frameInterval.avg : 0;
    const sampleAge = lastGpuSampleAtMs !== null ? Math.max(0, nowMs - lastGpuSampleAtMs) : null;
    const isFreshValid =
      gpuTimingMode === 'frame' &&
      gpuSampleValid &&
      lastGpuTimeMs !== null &&
      sampleAge !== null &&
      sampleAge <= GPU_SAMPLE_MAX_AGE_MS;

    return {
      gpuTimerSupported: ext !== null && !timerDisabledByError,
      gpuTimingMode,
      gpuSampleValid: isFreshValid,
      gpuSampleAgeMs: sampleAge,
      lastGpuTimeMs: gpuTimingMode === 'frame' ? lastGpuTimeMs : null,
      achievedAppFps,
      frameInterval,
      cpuUpdate: cpuUpdateRing.summarize(),
      cpuSubmit: cpuSubmitRing.summarize(),
      gpuTime: gpuTimingMode === 'frame' ? gpuTimeRing.summarize() : { avg: 0, p95: 0, p99: 0, sampleCount: 0 },
      diagnosticPassTimingsMs: { ...diagnosticPassTimingsMs },
      rendererInfo: { ...lastRendererInfo },
      estimatedResourceMemoryBytes: estimatedMemory ? { ...estimatedMemory } : null,
    };
  };

  const reset = () => {
    discardInFlightQueries();
    frameIntervalRing.clear();
    cpuUpdateRing.clear();
    cpuSubmitRing.clear();
    gpuTimeRing.clear();
    lastFrameTimestampMs = null;
    lastGpuTimeMs = null;
    lastGpuSampleAtMs = null;
    gpuSampleValid = false;
    diagnosticPassTimingsMs = {};
    passDiagCursor = 0;
  };

  return {
    get gpuTimerSupported() {
      return ext !== null && !timerDisabledByError;
    },
    getGpuTimingMode: () => gpuTimingMode,
    setGpuTimingMode,
    beginMeasuredFrame,
    beginFrameGpuQuery,
    endFrameGpuQuery,
    renderComposerWithPassDiagnostics,
    endMeasuredFrame,
    pollGpuQueries,
    runIsolatedMeasurement,
    setEstimatedResourceMemory: (estimate) => { estimatedMemory = estimate; },
    getSnapshot,
    handleContextLost: () => {
      contextLost = true;
      discardInFlightQueries();
      gpuSampleValid = false;
    },
    handleContextRestored: () => {
      contextLost = false;
      timerDisabledByError = false;
      initExtension();
      if (renderer?.info) renderer.info.autoReset = false;
    },
    reset,
    dispose: () => {
      discardInFlightQueries();
      ext = null;
      gl = null;
    },
  };
}
