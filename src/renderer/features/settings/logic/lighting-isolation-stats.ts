import type { DiagnosticFrameSampleEvent } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { ReactorPostFxMemoryInfo } from '../../../components/reactor/modules/reactor-postfx';
import type { RuntimeProfilerSnapshot } from '../../../components/reactor/modules/reactor-runtime-profiler';
import type {
  ReactorLightingDiagOverride,
  ReactorLightingGroupSnapshot,
} from '../../../components/reactor/modules/reactor-lighting-diag-override';
import type { GraphicsConfig } from './graphics-presets';
import type { MaliPbrReadiness, MaliStepKind, MaliStepMeasurement } from './mali-isolation.types';
import {
  DEFAULT_MAX_DRIFT_RATIO,
  aggregateStepSamples,
  evaluatePairedBaselineStats,
  round2,
} from './mali-isolation-stats';
import type {
  LightingConfirmatoryResult,
  LightingRankingEntry,
  LightingStepMeasurement,
  LightingVariantDefinition,
  LightingVariantId,
  LightingVariantRole,
  LightingVariantScreeningResult,
} from './lighting-isolation.types';

export const MAX_LIGHTING_CONFIRMATORY_CANDIDATES = 3 as const;

export function aggregateLightingStepSamples(params: {
  stepId: string;
  kind: MaliStepKind;
  lightingVariantId: LightingVariantId | null;
  role: LightingVariantRole | 'baseline';
  label: string;
  overrideApplied: ReactorLightingDiagOverride | null;
  appliedConfig: GraphicsConfig;
  effectiveConfig: GraphicsConfig;
  effectiveDpr: number;
  effectiveRenderScale: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null;
  enabledPassLabels: string[];
  lightingSnapshot: ReactorLightingGroupSnapshot | null;
  events: readonly DiagnosticFrameSampleEvent[];
  startSnap: RuntimeProfilerSnapshot | null;
  endSnap: RuntimeProfilerSnapshot | null;
  textureReadiness: MaliPbrReadiness;
  textureWaitMs: number;
  warmupFrames: number;
  warmupDurationMs: number;
  measurementElapsedMs: number;
  minValidSamples: number;
  gpuTimerSupported: boolean;
  trianglesLast: number | null;
  aborted?: boolean;
}): LightingStepMeasurement {
  const base = aggregateStepSamples({
    stepId: params.stepId,
    kind: params.kind,
    variantId: null,
    label: params.label,
    appliedConfig: params.appliedConfig,
    effectiveConfig: params.effectiveConfig,
    effectiveDpr: params.effectiveDpr,
    effectiveRenderScale: params.effectiveRenderScale,
    drawingBufferWidth: params.drawingBufferWidth,
    drawingBufferHeight: params.drawingBufferHeight,
    memoryTargetInfo: params.memoryTargetInfo,
    enabledPassLabels: params.enabledPassLabels,
    events: params.events,
    startSnap: params.startSnap,
    endSnap: params.endSnap,
    textureReadiness: params.textureReadiness,
    textureWaitMs: params.textureWaitMs,
    warmupFrames: params.warmupFrames,
    warmupDurationMs: params.warmupDurationMs,
    measurementElapsedMs: params.measurementElapsedMs,
    minValidSamples: params.minValidSamples,
    gpuTimerSupported: params.gpuTimerSupported,
    trianglesLast: params.trianglesLast,
    aborted: params.aborted,
  });

  return {
    stepId: base.stepId,
    kind: base.kind,
    lightingVariantId: params.lightingVariantId,
    role: params.role,
    label: base.label,
    overrideApplied: params.overrideApplied,
    appliedConfig: base.appliedConfig,
    effectiveConfig: base.effectiveConfig,
    effectiveDpr: base.effectiveDpr,
    effectiveRenderScale: base.effectiveRenderScale,
    drawingBufferWidth: base.drawingBufferWidth,
    drawingBufferHeight: base.drawingBufferHeight,
    memoryTargetInfo: base.memoryTargetInfo,
    enabledPassLabels: base.enabledPassLabels,
    lightingSnapshot: params.lightingSnapshot,
    drawCallsAvg: base.drawCallsAvg,
    trianglesLast: base.trianglesLast,
    particleCountAvg: base.particleCountAvg,
    textureReadiness: base.textureReadiness,
    textureWaitMs: base.textureWaitMs,
    warmupFrames: base.warmupFrames,
    warmupDurationMs: base.warmupDurationMs,
    measurementElapsedMs: base.measurementElapsedMs,
    sampleCount: base.sampleCount,
    totalEventsObserved: base.totalEventsObserved,
    excludedEventCount: base.excludedEventCount,
    hiddenIntervalCount: base.hiddenIntervalCount,
    droppedIntervalCount: base.droppedIntervalCount,
    throttledIntervalCount: base.throttledIntervalCount,
    allLongStallCount: base.allLongStallCount,
    activeLongStallCount: base.activeLongStallCount,
    avgFrameMs: base.avgFrameMs,
    p50FrameMs: base.p50FrameMs,
    iqrFrameMs: base.iqrFrameMs,
    p95FrameMs: base.p95FrameMs,
    p99FrameMs: base.p99FrameMs,
    minFrameMs: base.minFrameMs,
    maxFrameMs: base.maxFrameMs,
    fpsMedian: base.fpsMedian,
    fpsAvg: base.fpsAvg,
    cpuUpdateAvgMs: base.cpuUpdateAvgMs,
    cpuUpdateP95Ms: base.cpuUpdateP95Ms,
    cpuSubmitAvgMs: base.cpuSubmitAvgMs,
    cpuSubmitP95Ms: base.cpuSubmitP95Ms,
    cpuCombinedAvgMs: base.cpuCombinedAvgMs,
    unaccountedFrameGapMs: base.unaccountedFrameGapMs,
    gpuTimeMs: base.gpuTimeMs,
    gpuTimerSupported: base.gpuTimerSupported,
    stepReliable: base.stepReliable,
    unreliableReasons: base.unreliableReasons,
  };
}

function toMaliStepAdapter(step: LightingStepMeasurement): MaliStepMeasurement {
  return {
    ...step,
    variantId: null,
  };
}

export function evaluateLightingPairedScreening(params: {
  variant: LightingVariantDefinition;
  bPre: LightingStepMeasurement;
  variantStep: LightingStepMeasurement;
  bPost: LightingStepMeasurement;
  maxDriftRatio?: number;
}): LightingVariantScreeningResult {
  const stats = evaluatePairedBaselineStats(
    toMaliStepAdapter(params.bPre),
    toMaliStepAdapter(params.variantStep),
    toMaliStepAdapter(params.bPost),
    params.maxDriftRatio ?? DEFAULT_MAX_DRIFT_RATIO
  );
  const significantCandidate = Boolean(
    stats.measurementReliable &&
      stats.deltaMedianMs !== null &&
      stats.significanceThresholdMs !== null &&
      stats.deltaMedianMs > stats.significanceThresholdMs
  );
  return {
    lightingVariantId: params.variant.id,
    label: params.variant.label,
    targetGroupId: params.variant.targetGroupId,
    lightType: params.variant.lightType,
    lightCount: params.variant.lightCount,
    role: params.variant.role,
    isCoupled: params.variant.isCoupled,
    coupledFactorNote: params.variant.coupledFactorNote,
    status: stats.measurementReliable ? 'MEASURED' : 'UNRELIABLE',
    skipReason: null,
    baselinePreStepId: params.bPre.stepId,
    variantStepId: params.variantStep.stepId,
    baselinePostStepId: params.bPost.stepId,
    baselinePreP50Ms: params.bPre.p50FrameMs,
    baselinePostP50Ms: params.bPost.p50FrameMs,
    pairedBaselineP50Ms: stats.pairedBaselineP50Ms,
    variantP50Ms: params.variantStep.p50FrameMs,
    deltaMedianMs: stats.deltaMedianMs,
    deltaPercent: stats.deltaPercent,
    fpsBeforeMedian: stats.fpsBeforeMedian,
    fpsAfterMedian: stats.fpsAfterMedian,
    deltaFps: stats.deltaFps,
    pairSpreadMs: stats.pairSpreadMs,
    noiseFloorMs: stats.noiseFloorMs,
    significanceThresholdMs: stats.significanceThresholdMs,
    baselineDriftRatio: stats.baselineDriftRatio,
    measurementReliable: stats.measurementReliable,
    unreliableReasons: stats.unreliableReasons,
    significantCandidate,
    cpuUpdateDeltaMs: stats.cpuUpdateDeltaMs,
    cpuSubmitDeltaMs: stats.cpuSubmitDeltaMs,
    unaccountedGapChangeMs: stats.unaccountedGapChangeMs,
    drawCallsDelta: stats.drawCallsDelta,
  };
}

export function createSkippedLightingScreeningResult(params: {
  variant: LightingVariantDefinition;
  baselinePreStepId: string;
  skipReason: string;
}): LightingVariantScreeningResult {
  return {
    lightingVariantId: params.variant.id,
    label: params.variant.label,
    targetGroupId: params.variant.targetGroupId,
    lightType: params.variant.lightType,
    lightCount: params.variant.lightCount,
    role: params.variant.role,
    isCoupled: params.variant.isCoupled,
    coupledFactorNote: params.variant.coupledFactorNote,
    status: 'SKIPPED',
    skipReason: params.skipReason,
    baselinePreStepId: params.baselinePreStepId,
    variantStepId: null,
    baselinePostStepId: null,
    baselinePreP50Ms: null,
    baselinePostP50Ms: null,
    pairedBaselineP50Ms: null,
    variantP50Ms: null,
    deltaMedianMs: null,
    deltaPercent: null,
    fpsBeforeMedian: null,
    fpsAfterMedian: null,
    deltaFps: null,
    pairSpreadMs: null,
    noiseFloorMs: null,
    significanceThresholdMs: null,
    baselineDriftRatio: null,
    measurementReliable: false,
    unreliableReasons: [],
    significantCandidate: false,
    cpuUpdateDeltaMs: null,
    cpuSubmitDeltaMs: null,
    unaccountedGapChangeMs: null,
    drawCallsDelta: null,
  };
}

export function selectLightingConfirmatoryCandidates(
  screeningResults: readonly LightingVariantScreeningResult[],
  limit: number = MAX_LIGHTING_CONFIRMATORY_CANDIDATES
): LightingVariantScreeningResult[] {
  const safeLimit = Number.isFinite(limit)
    ? Math.min(MAX_LIGHTING_CONFIRMATORY_CANDIDATES, Math.max(0, Math.floor(limit)))
    : MAX_LIGHTING_CONFIRMATORY_CANDIDATES;
  if (safeLimit === 0) return [];
  const topDescending = screeningResults
    .filter(
      (r) =>
        r.role === 'performance_ofat' &&
        r.measurementReliable === true &&
        r.significantCandidate === true &&
        (r.deltaMedianMs ?? 0) > 0
    )
    .sort((a, b) => (b.deltaMedianMs ?? 0) - (a.deltaMedianMs ?? 0))
    .slice(0, safeLimit);
  return [...topDescending].reverse();
}

export function evaluateLightingConfirmatoryPair(params: {
  screening: LightingVariantScreeningResult;
  reverseOrderIndex: number;
  bPre: LightingStepMeasurement;
  variantStep: LightingStepMeasurement;
  bPost: LightingStepMeasurement;
  maxDriftRatio?: number;
}): LightingConfirmatoryResult {
  const stats = evaluatePairedBaselineStats(
    toMaliStepAdapter(params.bPre),
    toMaliStepAdapter(params.variantStep),
    toMaliStepAdapter(params.bPost),
    params.maxDriftRatio ?? DEFAULT_MAX_DRIFT_RATIO
  );
  const sDelta = params.screening.deltaMedianMs;
  const cDelta = stats.deltaMedianMs;
  const sameSign = sDelta !== null && cDelta !== null && sDelta > 0 && cDelta > 0;
  const exceedsNoise =
    cDelta !== null &&
    stats.significanceThresholdMs !== null &&
    cDelta > stats.significanceThresholdMs;
  const effectConfirmed = Boolean(
    params.screening.measurementReliable && stats.measurementReliable && sameSign && exceedsNoise
  );
  let confirmationReason =
    'Confirmed: reliable positive speedup above noise floor in both screening and reverse confirmatory runs.';
  if (!params.screening.measurementReliable || !stats.measurementReliable) {
    confirmationReason = `Unreliable measurement (${stats.unreliableReasons.join(', ') || 'screening unreliable'}).`;
  } else if (!sameSign) {
    confirmationReason = 'Effect sign did not persist in reverse confirmatory run.';
  } else if (!exceedsNoise) {
    confirmationReason = `Confirmatory delta (${cDelta ?? 'n/a'} ms) did not exceed threshold (${stats.significanceThresholdMs ?? 'n/a'} ms).`;
  }
  return {
    lightingVariantId: params.screening.lightingVariantId,
    label: params.screening.label,
    role: params.screening.role,
    reverseOrderIndex: params.reverseOrderIndex,
    screeningDeltaMedianMs: params.screening.deltaMedianMs,
    screeningDeltaPercent: params.screening.deltaPercent,
    confirmatoryBaselinePreP50Ms: params.bPre.p50FrameMs,
    confirmatoryBaselinePostP50Ms: params.bPost.p50FrameMs,
    confirmatoryPairedBaselineP50Ms: stats.pairedBaselineP50Ms,
    confirmatoryVariantP50Ms: params.variantStep.p50FrameMs,
    confirmatoryDeltaMedianMs: stats.deltaMedianMs,
    confirmatoryDeltaPercent: stats.deltaPercent,
    confirmatoryNoiseFloorMs: stats.noiseFloorMs,
    confirmatorySignificanceThresholdMs: stats.significanceThresholdMs,
    confirmatoryBaselineDriftRatio: stats.baselineDriftRatio,
    measurementReliable: stats.measurementReliable,
    unreliableReasons: stats.unreliableReasons,
    effectConfirmed,
    confirmationReason,
  };
}

export function buildRankedConfirmedLightingGroups(
  screeningResults: readonly LightingVariantScreeningResult[],
  confirmatoryResults: readonly LightingConfirmatoryResult[]
): LightingRankingEntry[] {
  const screeningById = new Map(screeningResults.map((s) => [s.lightingVariantId, s]));
  return confirmatoryResults
    .filter((c) => c.effectConfirmed && c.role === 'performance_ofat')
    .map((c) => {
      const s = screeningById.get(c.lightingVariantId);
      return {
        lightingVariantId: c.lightingVariantId,
        label: c.label,
        targetGroupId: s?.targetGroupId ?? 'studio_lights',
        lightType: s?.lightType ?? 'unknown',
        lightCount: s?.lightCount ?? 0,
        screeningDeltaMedianMs: c.screeningDeltaMedianMs,
        screeningDeltaPercent: c.screeningDeltaPercent,
        confirmatoryDeltaMedianMs: c.confirmatoryDeltaMedianMs,
        confirmatoryDeltaPercent: c.confirmatoryDeltaPercent,
        averagedConfirmedDeltaMs: round2(
          ((c.screeningDeltaMedianMs ?? 0) + (c.confirmatoryDeltaMedianMs ?? 0)) / 2
        ),
        cpuUpdateDeltaMs: s?.cpuUpdateDeltaMs ?? null,
        cpuSubmitDeltaMs: s?.cpuSubmitDeltaMs ?? null,
        unaccountedGapChangeMs: s?.unaccountedGapChangeMs ?? null,
        drawCallsDelta: s?.drawCallsDelta ?? null,
      };
    })
    .sort((a, b) => (b.averagedConfirmedDeltaMs ?? 0) - (a.averagedConfirmedDeltaMs ?? 0))
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));
}
