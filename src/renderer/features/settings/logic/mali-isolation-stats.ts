import { nearestRankPercentile } from '../../../components/reactor/modules/reactor-runtime-profiler-metrics';
import type { DiagnosticFrameSampleEvent } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { ReactorPostFxMemoryInfo } from '../../../components/reactor/modules/reactor-postfx';
import type { RuntimeProfilerSnapshot } from '../../../components/reactor/modules/reactor-runtime-profiler';
import type { GraphicsConfig } from './graphics-presets';
import type {
  MaliBottleneckRankingEntry, MaliConfirmatoryResult, MaliPbrReadiness,
  MaliStepKind, MaliStepMeasurement, MaliVariantDefinition, MaliVariantId, MaliVariantScreeningResult,
} from './mali-isolation.types';

export const DEFAULT_MIN_VALID_SAMPLES = 30;
export const DEFAULT_MAX_DRIFT_RATIO = 0.15;

export function computeMean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  const avg = sum / values.length;
  return Number.isFinite(avg) ? avg : null;
}

export function round2(v: number | null): number | null {
  return v !== null && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

export function computeDistributionSummary(
  values: readonly number[],
  options: { minMedianSamples?: number; minP95Samples?: number; minP99Samples?: number } = {}
) {
  const sorted = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return { avg: null, p50: null, iqr: null, p95: null, p99: null, min: null, max: null };
  const minMedian = options.minMedianSamples ?? 5;
  const p50 = nearestRankPercentile(sorted, 0.5, minMedian);
  const q25 = nearestRankPercentile(sorted, 0.25, minMedian);
  const q75 = nearestRankPercentile(sorted, 0.75, minMedian);
  return {
    avg: computeMean(sorted), p50,
    iqr: q25 !== null && q75 !== null ? Math.max(0, q75 - q25) : null,
    p95: nearestRankPercentile(sorted, 0.95, options.minP95Samples ?? 120),
    p99: nearestRankPercentile(sorted, 0.99, options.minP99Samples ?? 300),
    min: sorted[0], max: sorted[sorted.length - 1],
  };
}

export function aggregateStepSamples(params: {
  stepId: string; kind: MaliStepKind; variantId: MaliVariantId | null; label: string;
  appliedConfig: GraphicsConfig; effectiveConfig: GraphicsConfig; effectiveDpr: number;
  effectiveRenderScale: number; drawingBufferWidth: number; drawingBufferHeight: number;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null; enabledPassLabels: string[];
  events: readonly DiagnosticFrameSampleEvent[]; startSnap: RuntimeProfilerSnapshot | null;
  endSnap: RuntimeProfilerSnapshot | null; textureReadiness: MaliPbrReadiness;
  textureWaitMs: number; warmupFrames: number; warmupDurationMs: number;
  measurementElapsedMs: number; minValidSamples?: number; gpuTimerSupported: boolean;
  trianglesLast: number | null; aborted?: boolean;
}): MaliStepMeasurement {
  const minValidSamples = params.minValidSamples ?? DEFAULT_MIN_VALID_SAMPLES;
  const validIntervals: number[] = [];
  const cpuUpdates: number[] = [];
  const cpuSubmits: number[] = [];
  const drawCalls: number[] = [];
  const particleCounts: number[] = [];
  let excludedEventCount = 0, eventHiddenCount = 0, eventDroppedCount = 0, eventThrottledCount = 0, longStallCount = 0;

  for (const ev of params.events) {
    if (ev.activeRenderExclusionReason === 'page_hidden') eventHiddenCount++;
    else if (ev.activeRenderExclusionReason === 'scheduler_paused') eventDroppedCount++;
    else if (ev.activeRenderExclusionReason === 'intentional_throttle') eventThrottledCount++;
    const valid = ev.gpuTimingMode === 'frame' && ev.isRenderSampleValid === true && ev.activeRenderExclusionReason === null &&
      typeof ev.rawFrameIntervalMs === 'number' && Number.isFinite(ev.rawFrameIntervalMs) && ev.rawFrameIntervalMs > 0;
    if (!valid) { excludedEventCount++; continue; }
    const dt = ev.rawFrameIntervalMs as number;
    validIntervals.push(dt);
    if (dt > 50) longStallCount++;
    if (typeof ev.cpuUpdateMs === 'number' && Number.isFinite(ev.cpuUpdateMs)) cpuUpdates.push(ev.cpuUpdateMs);
    if (typeof ev.cpuSubmitMs === 'number' && Number.isFinite(ev.cpuSubmitMs)) cpuSubmits.push(ev.cpuSubmitMs);
    if (typeof ev.drawCalls === 'number' && Number.isFinite(ev.drawCalls)) drawCalls.push(ev.drawCalls);
    if (typeof ev.particleCount === 'number' && Number.isFinite(ev.particleCount)) particleCounts.push(ev.particleCount);
  }

  const snapDelta = (getter: (s: RuntimeProfilerSnapshot) => number): number | null =>
    params.startSnap && params.endSnap ? Math.max(0, getter(params.endSnap) - getter(params.startSnap)) : null;

  const hiddenIntervalCount = snapDelta((s) => s.hiddenIntervalCount) ?? eventHiddenCount;
  const droppedIntervalCount = snapDelta((s) => s.droppedIntervalCount) ?? eventDroppedCount;
  const throttledIntervalCount = snapDelta((s) => s.throttledIntervalCount) ?? eventThrottledCount;
  const allLongStallCount = snapDelta((s) => s.allLongStallCount) ?? longStallCount;
  const activeLongStallCount = snapDelta((s) => s.activeLongStallCount) ?? longStallCount;

  const frameDist = computeDistributionSummary(validIntervals);
  const cpuUpdateDist = computeDistributionSummary(cpuUpdates);
  const cpuSubmitDist = computeDistributionSummary(cpuSubmits);
  const cpuUpdateAvgMs = round2(cpuUpdateDist.avg);
  const cpuSubmitAvgMs = round2(cpuSubmitDist.avg);
  const cpuCombinedAvgMs = cpuUpdateAvgMs !== null && cpuSubmitAvgMs !== null ? round2(cpuUpdateAvgMs + cpuSubmitAvgMs) : null;
  const avgFrameMs = round2(frameDist.avg);
  const unaccountedFrameGapMs = avgFrameMs !== null && cpuCombinedAvgMs !== null ? round2(avgFrameMs - cpuCombinedAvgMs) : null;

  const unreliableReasons: string[] = [];
  if (params.aborted) unreliableReasons.push('aborted');
  if (params.textureReadiness !== 'READY') unreliableReasons.push('pbr_timeout');
  if (validIntervals.length < minValidSamples) unreliableReasons.push(`insufficient_samples (${validIntervals.length}/${minValidSamples})`);
  if (hiddenIntervalCount > 0) unreliableReasons.push(`hidden_intervals (${hiddenIntervalCount})`);
  if (droppedIntervalCount > 0) unreliableReasons.push(`dropped_intervals (${droppedIntervalCount})`);
  if (throttledIntervalCount > 0) unreliableReasons.push(`throttled_intervals (${throttledIntervalCount})`);

  return {
    stepId: params.stepId, kind: params.kind, variantId: params.variantId, label: params.label,
    appliedConfig: params.appliedConfig, effectiveConfig: params.effectiveConfig,
    effectiveDpr: params.effectiveDpr, effectiveRenderScale: params.effectiveRenderScale,
    drawingBufferWidth: params.drawingBufferWidth, drawingBufferHeight: params.drawingBufferHeight,
    memoryTargetInfo: params.memoryTargetInfo, enabledPassLabels: params.enabledPassLabels,
    drawCallsAvg: round2(computeMean(drawCalls)), trianglesLast: params.trianglesLast,
    particleCountAvg: round2(computeMean(particleCounts)), textureReadiness: params.textureReadiness,
    textureWaitMs: Math.max(0, Math.round(params.textureWaitMs)), warmupFrames: params.warmupFrames,
    warmupDurationMs: Math.max(0, Math.round(params.warmupDurationMs)),
    measurementElapsedMs: Math.max(0, Math.round(params.measurementElapsedMs)),
    sampleCount: validIntervals.length, totalEventsObserved: params.events.length, excludedEventCount,
    hiddenIntervalCount, droppedIntervalCount, throttledIntervalCount, allLongStallCount, activeLongStallCount,
    avgFrameMs, p50FrameMs: round2(frameDist.p50), iqrFrameMs: round2(frameDist.iqr),
    p95FrameMs: round2(frameDist.p95), p99FrameMs: round2(frameDist.p99),
    minFrameMs: round2(frameDist.min), maxFrameMs: round2(frameDist.max),
    fpsMedian: frameDist.p50 !== null && frameDist.p50 > 0 ? round2(1000 / frameDist.p50) : null,
    fpsAvg: frameDist.avg !== null && frameDist.avg > 0 ? round2(1000 / frameDist.avg) : null,
    cpuUpdateAvgMs, cpuUpdateP95Ms: round2(cpuUpdateDist.p95), cpuSubmitAvgMs, cpuSubmitP95Ms: round2(cpuSubmitDist.p95),
    cpuCombinedAvgMs, unaccountedFrameGapMs,
    gpuTimeMs: params.gpuTimerSupported ? round2(params.endSnap?.lastGpuTimeMs ?? null) : null,
    gpuTimerSupported: params.gpuTimerSupported, stepReliable: unreliableReasons.length === 0, unreliableReasons,
  };
}

export function evaluatePairedBaselineStats(
  bPre: MaliStepMeasurement, variant: MaliStepMeasurement, bPost: MaliStepMeasurement, maxDriftRatio = DEFAULT_MAX_DRIFT_RATIO
) {
  const reasons: string[] = [];
  if (!bPre.stepReliable) reasons.push(...bPre.unreliableReasons.map((r) => `${bPre.stepId}:${r}`));
  if (!variant.stepReliable) reasons.push(...variant.unreliableReasons.map((r) => `${variant.stepId}:${r}`));
  if (!bPost.stepReliable) reasons.push(...bPost.unreliableReasons.map((r) => `${bPost.stepId}:${r}`));
  if (bPre.p50FrameMs === null || variant.p50FrameMs === null || bPost.p50FrameMs === null) {
    reasons.push('missing_p50_frame_ms');
    return {
      pairedBaselineP50Ms: null, deltaMedianMs: null, deltaPercent: null, fpsBeforeMedian: null, fpsAfterMedian: null,
      deltaFps: null, pairSpreadMs: null, noiseFloorMs: null, significanceThresholdMs: null, baselineDriftRatio: null,
      measurementReliable: false, unreliableReasons: reasons, cpuUpdateDeltaMs: null, cpuSubmitDeltaMs: null,
      unaccountedGapChangeMs: null, drawCallsDelta: null,
    };
  }
  const pairedBaselineP50Ms = round2((bPre.p50FrameMs + bPost.p50FrameMs) / 2)!;
  const deltaMedianMs = round2(pairedBaselineP50Ms - variant.p50FrameMs)!;
  const deltaPercent = pairedBaselineP50Ms > 0 ? round2((deltaMedianMs / pairedBaselineP50Ms) * 100) : null;
  const fpsBeforeMedian = pairedBaselineP50Ms > 0 ? round2(1000 / pairedBaselineP50Ms) : null;
  const fpsAfterMedian = variant.p50FrameMs > 0 ? round2(1000 / variant.p50FrameMs) : null;
  const deltaFps = fpsBeforeMedian !== null && fpsAfterMedian !== null ? round2(fpsAfterMedian - fpsBeforeMedian) : null;
  const pairSpreadMs = round2(Math.abs(bPost.p50FrameMs - bPre.p50FrameMs))!;
  const noiseFloorMs = round2(Math.max(bPre.iqrFrameMs ?? 0, bPost.iqrFrameMs ?? 0, pairSpreadMs))!;
  const significanceThresholdMs = round2(Math.max(noiseFloorMs * 1.5, 0.05 * pairedBaselineP50Ms))!;
  const baselineDriftRatio = bPre.p50FrameMs > 0 ? Math.abs(bPost.p50FrameMs - bPre.p50FrameMs) / bPre.p50FrameMs : 1;
  if (baselineDriftRatio > maxDriftRatio) reasons.push(`baseline_drift (${(baselineDriftRatio * 100).toFixed(1)}% > ${(maxDriftRatio * 100).toFixed(0)}%)`);
  const diffMean = (a: number | null, b: number | null, v: number | null): number | null =>
    a !== null && b !== null && v !== null ? round2((a + b) / 2 - v) : null;
  return {
    pairedBaselineP50Ms, deltaMedianMs, deltaPercent, fpsBeforeMedian, fpsAfterMedian, deltaFps, pairSpreadMs,
    noiseFloorMs, significanceThresholdMs, baselineDriftRatio: round2(baselineDriftRatio),
    measurementReliable: reasons.length === 0, unreliableReasons: reasons,
    cpuUpdateDeltaMs: diffMean(bPre.cpuUpdateAvgMs, bPost.cpuUpdateAvgMs, variant.cpuUpdateAvgMs),
    cpuSubmitDeltaMs: diffMean(bPre.cpuSubmitAvgMs, bPost.cpuSubmitAvgMs, variant.cpuSubmitAvgMs),
    unaccountedGapChangeMs: diffMean(bPre.unaccountedFrameGapMs, bPost.unaccountedFrameGapMs, variant.unaccountedFrameGapMs),
    drawCallsDelta: diffMean(bPre.drawCallsAvg, bPost.drawCallsAvg, variant.drawCallsAvg),
  };
}

export function evaluatePairedScreening(params: {
  variant: MaliVariantDefinition; bPre: MaliStepMeasurement; variantStep: MaliStepMeasurement; bPost: MaliStepMeasurement;
}): MaliVariantScreeningResult {
  const stats = evaluatePairedBaselineStats(params.bPre, params.variantStep, params.bPost);
  const significantCandidate = Boolean(
    stats.measurementReliable && stats.deltaMedianMs !== null && stats.significanceThresholdMs !== null &&
    stats.deltaMedianMs > stats.significanceThresholdMs
  );
  return {
    variantId: params.variant.id, label: params.variant.label, category: params.variant.category,
    parameterSummary: params.variant.parameterSummary, isCoupled: params.variant.isCoupled,
    coupledFactorNote: params.variant.coupledFactorNote, status: stats.measurementReliable ? 'MEASURED' : 'UNRELIABLE',
    skipReason: null, dprProbeDetails: null, baselinePreStepId: params.bPre.stepId,
    variantStepId: params.variantStep.stepId, baselinePostStepId: params.bPost.stepId,
    baselinePreP50Ms: params.bPre.p50FrameMs, baselinePostP50Ms: params.bPost.p50FrameMs,
    pairedBaselineP50Ms: stats.pairedBaselineP50Ms, variantP50Ms: params.variantStep.p50FrameMs,
    deltaMedianMs: stats.deltaMedianMs, deltaPercent: stats.deltaPercent,
    fpsBeforeMedian: stats.fpsBeforeMedian, fpsAfterMedian: stats.fpsAfterMedian, deltaFps: stats.deltaFps,
    pairSpreadMs: stats.pairSpreadMs, noiseFloorMs: stats.noiseFloorMs,
    significanceThresholdMs: stats.significanceThresholdMs, baselineDriftRatio: stats.baselineDriftRatio,
    measurementReliable: stats.measurementReliable, unreliableReasons: stats.unreliableReasons,
    significantCandidate, cpuUpdateDeltaMs: stats.cpuUpdateDeltaMs, cpuSubmitDeltaMs: stats.cpuSubmitDeltaMs,
    unaccountedGapChangeMs: stats.unaccountedGapChangeMs, drawCallsDelta: stats.drawCallsDelta,
    memoryTargetInfo: params.variantStep.memoryTargetInfo,
  };
}

export function selectConfirmatoryCandidates(screeningResults: readonly MaliVariantScreeningResult[], limit = 3): MaliVariantScreeningResult[] {
  const topDescending = screeningResults
    .filter((r) => r.significantCandidate && r.measurementReliable && (r.deltaMedianMs ?? 0) > 0)
    .sort((a, b) => (b.deltaMedianMs ?? 0) - (a.deltaMedianMs ?? 0))
    .slice(0, limit);
  return [...topDescending].reverse();
}

export function evaluateConfirmatoryPair(params: {
  screening: MaliVariantScreeningResult; reverseOrderIndex: number;
  bPre: MaliStepMeasurement; variantStep: MaliStepMeasurement; bPost: MaliStepMeasurement;
}): MaliConfirmatoryResult {
  const stats = evaluatePairedBaselineStats(params.bPre, params.variantStep, params.bPost);
  const sDelta = params.screening.deltaMedianMs;
  const cDelta = stats.deltaMedianMs;
  const sameSign = sDelta !== null && cDelta !== null && sDelta > 0 && cDelta > 0;
  const exceedsNoise = cDelta !== null && stats.significanceThresholdMs !== null && cDelta > stats.significanceThresholdMs;
  const effectConfirmed = Boolean(params.screening.measurementReliable && stats.measurementReliable && sameSign && exceedsNoise);
  let confirmationReason = 'Confirmed: reliable positive speedup above noise floor in both screening and reverse confirmatory runs.';
  if (!params.screening.measurementReliable || !stats.measurementReliable) confirmationReason = `Unreliable measurement (${stats.unreliableReasons.join(', ') || 'screening unreliable'}).`;
  else if (!sameSign) confirmationReason = 'Effect sign did not persist in reverse confirmatory run.';
  else if (!exceedsNoise) confirmationReason = `Confirmatory delta (${cDelta ?? 'n/a'} ms) did not exceed threshold (${stats.significanceThresholdMs ?? 'n/a'} ms).`;
  return {
    variantId: params.screening.variantId, label: params.screening.label, reverseOrderIndex: params.reverseOrderIndex,
    screeningDeltaMedianMs: params.screening.deltaMedianMs, screeningDeltaPercent: params.screening.deltaPercent,
    confirmatoryBaselinePreP50Ms: params.bPre.p50FrameMs, confirmatoryBaselinePostP50Ms: params.bPost.p50FrameMs,
    confirmatoryPairedBaselineP50Ms: stats.pairedBaselineP50Ms, confirmatoryVariantP50Ms: params.variantStep.p50FrameMs,
    confirmatoryDeltaMedianMs: stats.deltaMedianMs, confirmatoryDeltaPercent: stats.deltaPercent,
    confirmatoryNoiseFloorMs: stats.noiseFloorMs, confirmatorySignificanceThresholdMs: stats.significanceThresholdMs,
    confirmatoryBaselineDriftRatio: stats.baselineDriftRatio, measurementReliable: stats.measurementReliable,
    unreliableReasons: stats.unreliableReasons, effectConfirmed, confirmationReason,
    isCoupled: params.screening.isCoupled, coupledFactorNote: params.screening.coupledFactorNote,
  };
}

export function buildRankedConfirmedBottlenecks(
  screeningResults: readonly MaliVariantScreeningResult[], confirmatoryResults: readonly MaliConfirmatoryResult[]
): MaliBottleneckRankingEntry[] {
  const screeningById = new Map(screeningResults.map((s) => [s.variantId, s]));
  return confirmatoryResults
    .filter((c) => c.effectConfirmed)
    .map((c) => {
      const s = screeningById.get(c.variantId);
      return {
        variantId: c.variantId, label: c.label, isCoupled: c.isCoupled, coupledFactorNote: c.coupledFactorNote,
        effectConfirmed: true, screeningDeltaMedianMs: c.screeningDeltaMedianMs,
        screeningDeltaPercent: c.screeningDeltaPercent, confirmatoryDeltaMedianMs: c.confirmatoryDeltaMedianMs,
        confirmatoryDeltaPercent: c.confirmatoryDeltaPercent,
        averagedConfirmedDeltaMs: round2(((c.screeningDeltaMedianMs ?? 0) + (c.confirmatoryDeltaMedianMs ?? 0)) / 2),
        cpuUpdateDeltaMs: s?.cpuUpdateDeltaMs ?? null, cpuSubmitDeltaMs: s?.cpuSubmitDeltaMs ?? null,
        unaccountedGapChangeMs: s?.unaccountedGapChangeMs ?? null, drawCallsDelta: s?.drawCallsDelta ?? null,
      };
    })
    .sort((a, b) => (b.averagedConfirmedDeltaMs ?? 0) - (a.averagedConfirmedDeltaMs ?? 0))
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));
}
