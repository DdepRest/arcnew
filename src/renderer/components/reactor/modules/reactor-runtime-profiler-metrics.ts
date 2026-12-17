import type { ActiveLightCounts, ShadowMapTelemetry } from './reactor-lighting';

export type GpuTimingMode = 'frame' | 'pass_diagnostic';

export type AbortFrameReason =
  | 'scheduler_paused'
  | 'page_hidden'
  | 'context_lost'
  | 'render_error';

export interface RuntimeProfilerDiagnosticCounters {
  counterEpoch: number;
  notifyHiddenPeriodCount: number;
  notifySchedulerPausedCount: number;
  notifyPacerThrottledCount: number;
  abortMeasuredFrameTotal: number;
  abortMeasuredFrameByReason: Record<AbortFrameReason, number>;
  contextLostEventCount: number;
}

export type ActiveRenderExclusionReason =
  | null
  | 'first_frame_no_prev'
  | 'non_positive_dt'
  | 'page_hidden'
  | 'scheduler_paused'
  | 'intentional_throttle';

export interface TimingDistribution {
  avg: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  sampleCount: number;
}

export interface ProfilerAntialiasingSummary {
  singleResolveMsaa: boolean;
  requestedMsaaSamples: number;
  runtimeEffectiveMsaa: number;
  sceneTargetSamples: number;
  composerReadSamples: number;
  composerWriteSamples: number;
}

export interface EstimatedGpuResourceMemory {
  isEstimate: true;
  totalBytes: number;
  renderTargetsBytes: number;
  composerTargetsBytes: number;
  gtaoTargetsBytes: number;
  bloomChainBytes: number;
  bokehTargetBytes: number;
  shadowMapBytes: number;
  environmentBytes: number;
  texturesBytes: number;
}

export interface ProfilerRendererInfoSnapshot {
  calls: number;
  triangles: number;
  points: number;
  lines: number;
  geometries: number;
  textures: number;
}

export interface ProfilerFrameSampleEvent {
  nowMs: number;
  gpuTimingMode: GpuTimingMode;
  rawFrameIntervalMs: number | null;
  boundedFrameIntervalMs: number | null;
  frameIntervalMs: number | null;
  activeRenderExclusionReason: ActiveRenderExclusionReason;
  cpuUpdateMs: number;
  cpuSubmitMs: number;
  rendererInfo: ProfilerRendererInfoSnapshot;
}

export interface ProfilerGpuQueryResolvedEvent {
  mode: GpuTimingMode;
  passLabel: string | null;
  issuedAtMs: number;
  resolvedAtMs: number;
  durationMs: number | null;
  valid: boolean;
  invalidReason?: 'disjoint' | 'invalid_result';
}

export interface RuntimeProfilerSampleObservers {
  onFrameSample?: (event: ProfilerFrameSampleEvent) => void;
  onGpuQueryResolved?: (event: ProfilerGpuQueryResolvedEvent) => void;
}

export interface RuntimeProfilerSnapshot {
  gpuTimerSupported: boolean;
  gpuTimingMode: GpuTimingMode;
  gpuSampleValid: boolean;
  gpuSampleAgeMs: number | null;
  lastGpuTimeMs: number | null;
  achievedAppFps: number | null;
  rawActiveFrameInterval: TimingDistribution;
  boundedFrameInterval: TimingDistribution;
  allRawIntervalCount: number;
  allLongStallCount: number;
  hiddenIntervalCount: number;
  droppedIntervalCount: number;
  throttledIntervalCount: number;
  rawFrameIntervalCount: number;
  activeLongStallCount: number;
  cpuUpdate: TimingDistribution;
  cpuSubmit: TimingDistribution;
  gpuTime: TimingDistribution;
  diagnosticPassTimingsMs: Record<string, number>;
  rendererInfo: ProfilerRendererInfoSnapshot;
  estimatedResourceMemoryBytes: EstimatedGpuResourceMemory | null;
  shadowTelemetry?: ShadowMapTelemetry | null;
  activeLightCounts?: ActiveLightCounts | null;
  antialiasingSummary?: ProfilerAntialiasingSummary | null;
  diagnosticCounters?: RuntimeProfilerDiagnosticCounters;
}

export interface EstimateMemoryParams {
  composerWidth: number; composerHeight: number; composerSamples: number; composerIsHalfFloat: boolean;
  singleResolveMsaa?: boolean;
  gtaoEnabled: boolean; gtaoWidth: number; gtaoHeight: number;
  bloomEnabled: boolean; bloomWidth: number; bloomHeight: number;
  bokehAllocated: boolean; shadowEnabled: boolean; shadowMapSize: number;
  pmremQuality: 'eco' | 'standard' | 'high'; texturesBytes: number;
}

export const RING_CAPACITY = 300;

export function nearestRankPercentile(
  sortedAsc: ArrayLike<number>,
  p: number,
  minSamples?: number
): number | null {
  const n = sortedAsc.length;
  const required = minSamples ?? (p >= 0.985 ? 300 : p >= 0.945 ? 120 : 1);
  if (n === 0 || n < required) return null;
  const idx = Math.min(n - 1, Math.max(0, Math.ceil(n * p) - 1));
  const val = sortedAsc[idx];
  return Number.isFinite(val) ? val : null;
}

export class FloatRingBuffer {
  private readonly data = new Float64Array(RING_CAPACITY);
  private readonly scratch = new Float64Array(RING_CAPACITY);
  private writeIndex = 0;
  private count = 0;

  push(value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    this.data[this.writeIndex] = value;
    this.writeIndex = (this.writeIndex + 1) % RING_CAPACITY;
    if (this.count < RING_CAPACITY) this.count++;
  }

  clear(): void {
    this.writeIndex = 0;
    this.count = 0;
  }

  getCount(): number {
    return this.count;
  }

  summarize(): TimingDistribution {
    const n = this.count;
    if (n === 0) return { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 };
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.data[i];
      this.scratch[i] = v;
      sum += v;
    }
    const view = this.scratch.subarray(0, n);
    view.sort();
    return {
      avg: sum / n,
      p50: nearestRankPercentile(view, 0.5, 1),
      p95: nearestRankPercentile(view, 0.95, 120),
      p99: nearestRankPercentile(view, 0.99, 300),
      sampleCount: n,
    };
  }
}

export function estimateGpuResourceMemoryBytes(params: EstimateMemoryParams): EstimatedGpuResourceMemory {
  const colorBpp = params.composerIsHalfFloat ? 8 : 4;
  const depthStencilBpp = 4;
  const sampleMul = Math.max(1, params.composerSamples || 1);
  const composerPixels = Math.max(0, params.composerWidth) * Math.max(0, params.composerHeight);
  // Single-resolve MSAA: 1 multisampled scene target (color+depth) + 2 zero-sample color-only composer targets
  const composerTargetsBytes = params.singleResolveMsaa
    ? composerPixels * (colorBpp + depthStencilBpp) * sampleMul + composerPixels * colorBpp * 2
    : composerPixels * (colorBpp + depthStencilBpp) * sampleMul * 2;

  const gtaoPixels = params.gtaoEnabled ? Math.max(0, params.gtaoWidth) * Math.max(0, params.gtaoHeight) : 0;
  const gtaoTargetsBytes = gtaoPixels * (4 + 8 + 4);
  const bloomPixels = params.bloomEnabled ? Math.max(0, params.bloomWidth) * Math.max(0, params.bloomHeight) : 0;
  const bloomChainBytes = Math.round(bloomPixels * colorBpp * 2 * 1.333);
  const bokehTargetBytes = params.bokehAllocated ? composerPixels * (4 + 4) : 0;
  const shadowMapBytes = params.shadowEnabled && params.shadowMapSize > 0 ? params.shadowMapSize * params.shadowMapSize * 4 : 0;
  const pmremFace = params.pmremQuality === 'high' ? 256 : params.pmremQuality === 'standard' ? 128 : 64;
  const environmentBytes = pmremFace * pmremFace * 6 * 8;
  const texturesBytes = Math.max(0, Math.round(params.texturesBytes || 0));
  const renderTargetsBytes = composerTargetsBytes + gtaoTargetsBytes + bloomChainBytes + bokehTargetBytes + shadowMapBytes;

  return {
    isEstimate: true,
    totalBytes: renderTargetsBytes + environmentBytes + texturesBytes,
    renderTargetsBytes,
    composerTargetsBytes, gtaoTargetsBytes, bloomChainBytes, bokehTargetBytes, shadowMapBytes,
    environmentBytes, texturesBytes,
  };
}

export function resolveComposerPassLabels(
  passes: ReadonlyArray<object | null | undefined>
): string[] {
  const baseNames = passes.map((pass, idx) => {
    const rawName = pass && 'name' in pass ? (pass as { name?: unknown }).name : undefined;
    const customName = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : null;
    const ctorName = pass?.constructor?.name;
    return customName || ctorName || `Pass_${idx}`;
  });
  const counts = new Map<string, number>();
  for (const name of baseNames) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return baseNames.map((name, idx) => ((counts.get(name) ?? 0) > 1 ? `${name}#${idx}` : name));
}

export function selectDiagnosticTimedPasses(
  enabledIndices: ReadonlyArray<number>,
  availableSlots: number,
  cursor: number
): { timedIndices: Set<number>; nextCursor: number } {
  const timedIndices = new Set<number>();
  const count = enabledIndices.length;
  if (count === 0) return { timedIndices, nextCursor: 0 };
  const safeCursor = ((cursor % count) + count) % count;
  const pickCount = Math.min(Math.max(0, availableSlots), count);
  for (let k = 0; k < pickCount; k++) {
    timedIndices.add(enabledIndices[(safeCursor + k) % count]);
  }
  return {
    timedIndices,
    nextCursor: (safeCursor + pickCount) % count,
  };
}

export function buildRuntimeProfilerSnapshot(params: {
  gpuTimerSupported: boolean;
  gpuTimingMode: GpuTimingMode;
  gpuSampleValid: boolean;
  lastGpuTimeMs: number | null;
  lastGpuSampleAtMs: number | null;
  nowMs: number;
  gpuSampleMaxAgeMs: number;
  rawActiveFrameInterval: TimingDistribution;
  boundedFrameInterval: TimingDistribution;
  intervalCounters: {
    allRawIntervalCount: number;
    allLongStallCount: number;
    hiddenIntervalCount: number;
    droppedIntervalCount: number;
    throttledIntervalCount: number;
    rawFrameIntervalCount: number;
    activeLongStallCount: number;
  };
  cpuUpdate: TimingDistribution;
  cpuSubmit: TimingDistribution;
  gpuTime: TimingDistribution;
  diagnosticPassTimingsMs: Record<string, number>;
  rendererInfo: ProfilerRendererInfoSnapshot;
  estimatedResourceMemoryBytes: EstimatedGpuResourceMemory | null;
  shadowTelemetry?: ShadowMapTelemetry | null;
  activeLightCounts?: ActiveLightCounts | null;
  antialiasingSummary?: ProfilerAntialiasingSummary | null;
  diagnosticCounters?: RuntimeProfilerDiagnosticCounters;
}): RuntimeProfilerSnapshot {
  const rawAvg = params.rawActiveFrameInterval.avg;
  const achievedAppFps = rawAvg !== null && rawAvg > 0.1 ? 1000 / rawAvg : null;
  const sampleAge = params.lastGpuSampleAtMs !== null ? Math.max(0, params.nowMs - params.lastGpuSampleAtMs) : null;
  const isFreshValid =
    params.gpuTimingMode === 'frame' &&
    params.gpuSampleValid &&
    params.lastGpuTimeMs !== null &&
    sampleAge !== null &&
    sampleAge <= params.gpuSampleMaxAgeMs;

  return {
    gpuTimerSupported: params.gpuTimerSupported,
    gpuTimingMode: params.gpuTimingMode,
    gpuSampleValid: isFreshValid,
    gpuSampleAgeMs: sampleAge,
    lastGpuTimeMs: params.gpuTimingMode === 'frame' ? params.lastGpuTimeMs : null,
    achievedAppFps,
    rawActiveFrameInterval: params.rawActiveFrameInterval,
    boundedFrameInterval: params.boundedFrameInterval,
    ...params.intervalCounters,
    cpuUpdate: params.cpuUpdate,
    cpuSubmit: params.cpuSubmit,
    gpuTime:
      params.gpuTimingMode === 'frame'
        ? params.gpuTime
        : { avg: null, p50: null, p95: null, p99: null, sampleCount: 0 },
    diagnosticPassTimingsMs: { ...params.diagnosticPassTimingsMs },
    rendererInfo: { ...params.rendererInfo },
    estimatedResourceMemoryBytes: params.estimatedResourceMemoryBytes ? { ...params.estimatedResourceMemoryBytes } : null,
    ...(params.shadowTelemetry !== undefined ? { shadowTelemetry: params.shadowTelemetry } : {}),
    ...(params.activeLightCounts !== undefined ? { activeLightCounts: params.activeLightCounts } : {}),
    ...(params.antialiasingSummary !== undefined ? { antialiasingSummary: params.antialiasingSummary } : {}),
    ...(params.diagnosticCounters !== undefined
      ? {
          diagnosticCounters: {
            ...params.diagnosticCounters,
            abortMeasuredFrameByReason: { ...params.diagnosticCounters.abortMeasuredFrameByReason },
          },
        }
      : {}),
  };
}

export function executeComposerPassDiagnostics(params: {
  composer: {
    passes?: Array<{
      enabled?: boolean;
      renderToScreen?: boolean;
      needsSwap?: boolean;
      constructor?: { name?: string };
      render: (...args: any[]) => void;
    }>;
    renderToScreen?: boolean;
    writeBuffer?: unknown;
    readBuffer?: unknown;
    swapBuffers: () => void;
  };
  targetRenderer: unknown;
  deltaSec: number;
  isPassDiagnosticMode: boolean;
  availableQuerySlots: number;
  passDiagCursor: number;
  beginPassQuery: (label: string) => boolean;
  endPassQuery: () => void;
}): number {
  const passes = params.composer.passes || [];
  const enabledIndices: number[] = [];
  for (let i = 0; i < passes.length; i++) {
    if (passes[i]?.enabled) enabledIndices.push(i);
  }
  const lastEnabledIdx = enabledIndices.length > 0 ? enabledIndices[enabledIndices.length - 1] : -1;
  const labels = resolveComposerPassLabels(passes);
  const selection = params.isPassDiagnosticMode
    ? selectDiagnosticTimedPasses(enabledIndices, params.availableQuerySlots, params.passDiagCursor)
    : { timedIndices: new Set<number>(), nextCursor: params.passDiagCursor };

  const safeDelta = Number.isFinite(params.deltaSec) && params.deltaSec > 0 ? params.deltaSec : 1 / 60;
  let maskActive = false;

  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (!pass || !pass.enabled) continue;
    const prevRenderToScreen = pass.renderToScreen;
    pass.renderToScreen = Boolean(params.composer.renderToScreen) && i === lastEnabledIdx;
    const started = selection.timedIndices.has(i) && params.beginPassQuery(labels[i]);
    try {
      pass.render(params.targetRenderer, params.composer.writeBuffer, params.composer.readBuffer, safeDelta, maskActive);
    } finally {
      if (started) params.endPassQuery();
      pass.renderToScreen = prevRenderToScreen;
    }
    if (pass.needsSwap) params.composer.swapBuffers();
    const ctorName = pass.constructor?.name;
    if (ctorName === 'MaskPass') maskActive = true;
    else if (ctorName === 'ClearMaskPass') maskActive = false;
  }

  return selection.nextCursor;
}

