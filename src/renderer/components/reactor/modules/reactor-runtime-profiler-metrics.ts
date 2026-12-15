import type { ActiveLightCounts, ShadowMapTelemetry } from './reactor-lighting';

export type GpuTimingMode = 'frame' | 'pass_diagnostic';

export interface TimingDistribution { avg: number; p50: number; p95: number; p99: number; sampleCount: number; }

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
  gpuTimingMode: 'frame';
  frameIntervalMs: number | null;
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
  achievedAppFps: number;
  frameInterval: TimingDistribution;
  cpuUpdate: TimingDistribution;
  cpuSubmit: TimingDistribution;
  gpuTime: TimingDistribution;
  diagnosticPassTimingsMs: Record<string, number>;
  rendererInfo: ProfilerRendererInfoSnapshot;
  estimatedResourceMemoryBytes: EstimatedGpuResourceMemory | null;
  shadowTelemetry?: ShadowMapTelemetry | null;
  activeLightCounts?: ActiveLightCounts | null;
  antialiasingSummary?: ProfilerAntialiasingSummary | null;
}

export interface EstimateMemoryParams {
  composerWidth: number; composerHeight: number; composerSamples: number; composerIsHalfFloat: boolean;
  singleResolveMsaa?: boolean;
  gtaoEnabled: boolean; gtaoWidth: number; gtaoHeight: number;
  bloomEnabled: boolean; bloomWidth: number; bloomHeight: number;
  bokehAllocated: boolean; shadowEnabled: boolean; shadowMapSize: number;
  pmremQuality: 'eco' | 'standard' | 'high'; texturesBytes: number;
}

const RING_CAPACITY = 120;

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
    if (n === 0) return { avg: 0, p50: 0, p95: 0, p99: 0, sampleCount: 0 };
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.data[i];
      this.scratch[i] = v;
      sum += v;
    }
    const view = this.scratch.subarray(0, n);
    view.sort();
    const p50Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.5) - 1));
    const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
    const p99Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.99) - 1));
    return { avg: sum / n, p50: view[p50Idx], p95: view[p95Idx], p99: view[p99Idx], sampleCount: n };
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
  frameInterval: TimingDistribution;
  cpuUpdate: TimingDistribution;
  cpuSubmit: TimingDistribution;
  gpuTime: TimingDistribution;
  diagnosticPassTimingsMs: Record<string, number>;
  rendererInfo: ProfilerRendererInfoSnapshot;
  estimatedResourceMemoryBytes: EstimatedGpuResourceMemory | null;
  shadowTelemetry?: ShadowMapTelemetry | null;
  activeLightCounts?: ActiveLightCounts | null;
  antialiasingSummary?: ProfilerAntialiasingSummary | null;
}): RuntimeProfilerSnapshot {
  const achievedAppFps = params.frameInterval.avg > 0.1 ? 1000 / params.frameInterval.avg : 0;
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
    frameInterval: params.frameInterval,
    cpuUpdate: params.cpuUpdate,
    cpuSubmit: params.cpuSubmit,
    gpuTime: params.gpuTimingMode === 'frame' ? params.gpuTime : { avg: 0, p50: 0, p95: 0, p99: 0, sampleCount: 0 },
    diagnosticPassTimingsMs: { ...params.diagnosticPassTimingsMs },
    rendererInfo: { ...params.rendererInfo },
    estimatedResourceMemoryBytes: params.estimatedResourceMemoryBytes ? { ...params.estimatedResourceMemoryBytes } : null,
    ...(params.shadowTelemetry !== undefined ? { shadowTelemetry: params.shadowTelemetry } : {}),
    ...(params.activeLightCounts !== undefined ? { activeLightCounts: params.activeLightCounts } : {}),
    ...(params.antialiasingSummary !== undefined ? { antialiasingSummary: params.antialiasingSummary } : {}),
  };
}

export function emitDisjointQueryEvents(
  affected: ReadonlyArray<{ mode: GpuTimingMode; label: string | null; issuedAtMs: number }>,
  resolvedAtMs: number,
  observer: RuntimeProfilerSampleObservers['onGpuQueryResolved'] | undefined
): void {
  if (!observer) return;
  for (const item of affected) {
    observer({
      mode: item.mode,
      passLabel: item.label,
      issuedAtMs: item.issuedAtMs,
      resolvedAtMs,
      durationMs: null,
      valid: false,
      invalidReason: 'disjoint',
    });
  }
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

export function dispatchResolvedGpuQuery(params: {
  head: { mode: GpuTimingMode; label: string | null; issuedAtMs: number };
  ns: number;
  resolvedAtMs: number;
  currentMode: GpuTimingMode;
  onValidPass: (label: string, ms: number) => void;
  onValidFrame: (ms: number) => void;
  observer: RuntimeProfilerSampleObservers['onGpuQueryResolved'] | undefined;
}): void {
  const { head, ns, resolvedAtMs, currentMode, onValidPass, onValidFrame, observer } = params;
  if (!Number.isFinite(ns) || ns < 0) {
    observer?.({
      mode: head.mode,
      passLabel: head.label,
      issuedAtMs: head.issuedAtMs,
      resolvedAtMs,
      durationMs: null,
      valid: false,
      invalidReason: 'invalid_result',
    });
    return;
  }
  const ms = ns / 1_000_000;
  if (head.mode === 'pass_diagnostic' && head.label !== null) {
    if (currentMode === 'pass_diagnostic') onValidPass(head.label, ms);
    observer?.({
      mode: 'pass_diagnostic',
      passLabel: head.label,
      issuedAtMs: head.issuedAtMs,
      resolvedAtMs,
      durationMs: ms,
      valid: true,
    });
  } else if (head.mode === 'frame') {
    if (currentMode === 'frame') onValidFrame(ms);
    observer?.({
      mode: 'frame',
      passLabel: null,
      issuedAtMs: head.issuedAtMs,
      resolvedAtMs,
      durationMs: ms,
      valid: true,
    });
  }
}

