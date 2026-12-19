import { MAX_LIGHTING_CONFIRMATORY_CANDIDATES } from './lighting-isolation-stats';
import type {
  LightingConfirmatoryResult,
  LightingIsolationReport,
  LightingRankingEntry,
  LightingStepMeasurement,
  LightingVariantScreeningResult,
} from './lighting-isolation.types';

export type LightingRoleCategory = 'performance_ofat' | 'control' | 'unknown';

export type LightingScreeningVerdict =
  | 'skipped'
  | 'aborted'
  | 'unreliable'
  | 'reliability_unknown'
  | 'no_delta_data'
  | 'verdict_data_missing'
  | 'candidate'
  | 'non_positive_delta'
  | 'no_threshold_data'
  | 'no_speedup'
  | 'below_threshold'
  | 'not_selected'
  | 'control_only (excluded)'
  | 'role_unknown';

export interface LightingBaselineNoiseMeta {
  preIqr: string;
  preSamples: string;
  postIqr: string;
  postSamples: string;
}

export interface LightingStage2Counters {
  maxCandidates: number;
  screeningPassedCount: number;
  stage2ResultCount: number;
  stage2VariantIds: string[];
  confirmedCount: number;
  emptyStage2Message: string | null;
}

export const STAGE2_EMPTY_NOT_REQUIRED_PREFIX = 'Stage 2 не требовался';
export const STAGE2_EMPTY_INCOMPLETE_MESSAGE = 'Нет завершённых результатов Stage 2';
export const ROLE_UNKNOWN_LABEL = 'role_unknown / Роль не определена';
export const CONTROL_ONLY_LABEL = 'control_only (excluded)';
export const THRESHOLD_FORMULA_TEXT = 'max(noiseFloor * 1.5, 5% * baseP50)';

export function asArray<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [];
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatMetric(
  value: number | null | undefined,
  suffix = '',
  digits = 2
): string {
  if (!isFiniteNumber(value)) return '—';
  const text = digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
  return suffix ? `${text} ${suffix}` : text;
}

export function formatDriftPercent(ratio: number | null | undefined): string {
  if (!isFiniteNumber(ratio)) return '—';
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatDeltaWithPercent(
  deltaMs: number | null | undefined,
  deltaPercent: number | null | undefined
): string {
  if (!isFiniteNumber(deltaMs) && !isFiniteNumber(deltaPercent)) return '—';
  const msText = isFiniteNumber(deltaMs) ? `${deltaMs.toFixed(2)} ms` : '—';
  const pctText = isFiniteNumber(deltaPercent) ? `${deltaPercent.toFixed(2)}%` : '—';
  return `${msText} (${pctText})`;
}

export function formatNullableBoolean(value: unknown): string {
  if (typeof value !== 'boolean') return '—';
  return value ? 'true' : 'false';
}

export function classifyLightingRole(role: unknown): LightingRoleCategory {
  if (role === 'performance_ofat') return 'performance_ofat';
  if (role === 'radiometric_control' || role === 'coupled_control') return 'control';
  return 'unknown';
}

export function formatLightingRoleLabel(role: unknown): string {
  const category = classifyLightingRole(role);
  if (category === 'performance_ofat') return 'performance_ofat';
  if (category === 'control') return `${String(role)} (${CONTROL_ONLY_LABEL})`;
  return ROLE_UNKNOWN_LABEL;
}

/**
 * Classifies a screening row strictly following ARC-114 Step 2 precedence.
 * Presentation-only; does not alter runtime ARC-107 classification.
 */
export function classifyLightingScreeningVerdict(
  row: Partial<LightingVariantScreeningResult> | null | undefined
): LightingScreeningVerdict {
  const roleCategory = classifyLightingRole(row?.role);
  if (roleCategory === 'control') {
    return CONTROL_ONLY_LABEL;
  }
  if (roleCategory === 'unknown') {
    if (row?.status === 'SKIPPED') return 'skipped';
    if (row?.status === 'ABORTED') return 'aborted';
    return 'role_unknown';
  }

  // Strictly ordered evaluation for role === 'performance_ofat':
  if (row?.status === 'SKIPPED') return 'skipped';
  if (row?.status === 'ABORTED') return 'aborted';
  if (row?.measurementReliable === false) return 'unreliable';
  if (typeof row?.measurementReliable !== 'boolean') return 'reliability_unknown';
  if (!isFiniteNumber(row?.deltaMedianMs)) return 'no_delta_data';
  if (typeof row?.significantCandidate !== 'boolean') return 'verdict_data_missing';
  if (row.significantCandidate === true && row.deltaMedianMs > 0) return 'candidate';
  if (row.significantCandidate === true && row.deltaMedianMs <= 0) return 'non_positive_delta';
  if (row.significantCandidate === false && !isFiniteNumber(row?.significanceThresholdMs)) {
    return 'no_threshold_data';
  }
  if (row.significantCandidate === false && row.deltaMedianMs <= 0) return 'no_speedup';
  if (
    row.significantCandidate === false &&
    row.deltaMedianMs <= (row.significanceThresholdMs as number)
  ) {
    return 'below_threshold';
  }
  return 'not_selected';
}

export function isScreeningPassedPerformanceOfat(
  row: Partial<LightingVariantScreeningResult> | null | undefined
): boolean {
  return (
    row?.role === 'performance_ofat' &&
    row?.measurementReliable === true &&
    row?.significantCandidate === true &&
    isFiniteNumber(row?.deltaMedianMs) &&
    row.deltaMedianMs > 0
  );
}

/**
 * Computes independent screening and Stage 2 counters strictly from source collections.
 * Never derives screening-passed count from confirmatoryCandidates.length.
 */
export function computeLightingStage2Counters(
  report: Partial<LightingIsolationReport> | null | undefined
): LightingStage2Counters {
  const screeningRows = asArray<Partial<LightingVariantScreeningResult>>(report?.screeningResults);
  const confirmatoryRows = asArray<Partial<LightingConfirmatoryResult>>(report?.confirmatoryResults);

  const screeningPassedCount = screeningRows.filter((row) =>
    isScreeningPassedPerformanceOfat(row)
  ).length;
  const stage2ResultCount = confirmatoryRows.length;
  const stage2VariantIds = confirmatoryRows.map((row) =>
    typeof row?.lightingVariantId === 'string' && row.lightingVariantId.length > 0
      ? row.lightingVariantId
      : '—'
  );
  const confirmedCount = confirmatoryRows.filter((row) => row?.effectConfirmed === true).length;

  let emptyStage2Message: string | null = null;
  if (stage2ResultCount === 0) {
    if (screeningPassedCount === 0) {
      emptyStage2Message = `${STAGE2_EMPTY_NOT_REQUIRED_PREFIX} (прошли скрининг: 0, получили результат Stage 2: 0, подтверждены: 0)`;
    } else {
      emptyStage2Message = `${STAGE2_EMPTY_INCOMPLETE_MESSAGE} (прошли скрининг: ${screeningPassedCount}, получили результат Stage 2: 0, подтверждены: 0)`;
    }
  }

  return {
    maxCandidates: MAX_LIGHTING_CONFIRMATORY_CANDIDATES,
    screeningPassedCount,
    stage2ResultCount,
    stage2VariantIds,
    confirmedCount,
    emptyStage2Message,
  };
}

export function resolveBaselineNoiseMeta(
  stepsInput: unknown,
  baselinePreStepId: string | null | undefined,
  baselinePostStepId: string | null | undefined
): LightingBaselineNoiseMeta {
  const steps = asArray<Partial<LightingStepMeasurement>>(stepsInput);
  const findStep = (id: string | null | undefined): Partial<LightingStepMeasurement> | undefined => {
    if (typeof id !== 'string' || id.length === 0) return undefined;
    return steps.find((s) => s?.stepId === id);
  };
  const preStep = findStep(baselinePreStepId);
  const postStep = findStep(baselinePostStepId);
  return {
    preIqr: formatMetric(preStep?.iqrFrameMs, 'ms'),
    preSamples: formatMetric(preStep?.sampleCount, '', 0),
    postIqr: formatMetric(postStep?.iqrFrameMs, 'ms'),
    postSamples: formatMetric(postStep?.sampleCount, '', 0),
  };
}

export function buildScreeningNotesParts(
  row: Partial<LightingVariantScreeningResult> | null | undefined,
  noiseMeta: LightingBaselineNoiseMeta
): string[] {
  const parts: string[] = [
    `bPre(IQR=${noiseMeta.preIqr}, n=${noiseMeta.preSamples})`,
    `bPost(IQR=${noiseMeta.postIqr}, n=${noiseMeta.postSamples})`,
  ];
  if (typeof row?.skipReason === 'string' && row.skipReason.length > 0) {
    parts.push(`skipReason=${row.skipReason}`);
  }
  const reasons = asArray<unknown>(row?.unreliableReasons)
    .filter((item): item is string => typeof item === 'string' && item.length > 0);
  if (reasons.length > 0) {
    parts.push(`unreliableReasons=${reasons.join(', ')}`);
  }
  return parts;
}

export function getNormalizedLightingCollections(
  report: Partial<LightingIsolationReport> | null | undefined
) {
  const coupledRaw = report?.coupledControlResult;
  return {
    steps: asArray<Partial<LightingStepMeasurement>>(report?.steps),
    screeningResults: asArray<Partial<LightingVariantScreeningResult>>(report?.screeningResults),
    radiometricControlResults: asArray<Partial<LightingVariantScreeningResult>>(
      report?.radiometricControlResults
    ),
    coupledControlResult: isRecordObject(coupledRaw)
      ? (coupledRaw as Partial<LightingVariantScreeningResult>)
      : null,
    confirmatoryCandidates: asArray<unknown>(report?.confirmatoryCandidates),
    confirmatoryResults: asArray<Partial<LightingConfirmatoryResult>>(report?.confirmatoryResults),
    rankedConfirmedLightingGroups: asArray<Partial<LightingRankingEntry>>(
      report?.rankedConfirmedLightingGroups
    ),
    warnings: asArray<unknown>(report?.warnings),
  };
}

export function formatMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatReasonsList(value: unknown): string {
  const reasons = asArray<unknown>(value).filter(
    (item): item is string => typeof item === 'string' && item.length > 0
  );
  return reasons.length > 0 ? reasons.join(', ') : '—';
}
