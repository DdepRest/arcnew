import type { GraphicsConfig } from './graphics-presets';
import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import type { ReactorGpuAuditBridge } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode } from '../../../components/reactor/modules/reactor-runtime-profiler';
import { buildMaliEnvironmentInfo, computeDualConfigAudit } from './mali-isolation-variants';
import {
  LIGHTING_ISOLATION_SCHEMA_VERSION,
  type LightingIsolationReport,
  type LightingVariantScreeningResult,
} from './lighting-isolation.types';
import {
  THRESHOLD_FORMULA_TEXT,
  buildScreeningNotesParts,
  classifyLightingScreeningVerdict,
  computeLightingStage2Counters,
  formatDeltaWithPercent,
  formatDriftPercent,
  formatLightingRoleLabel,
  formatMarkdownCell,
  formatMetric,
  formatNullableBoolean,
  formatReasonsList,
  getNormalizedLightingCollections,
  resolveBaselineNoiseMeta,
} from './lighting-isolation-presentation';

function fmt(v: number | null | undefined, suffix = ''): string {
  return formatMetric(v, suffix, 2);
}

const MARKDOWN_SCREENING_HEADER = [
  '| ID | Group / Role | Status | Base P50 | Variant P50 | Delta ms (%) | Noise | Spread | Threshold | Drift (%) | Reliable | Verdict | Notes |',
  '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |',
];

function formatMarkdownScreeningRow(
  row: Partial<LightingVariantScreeningResult>,
  steps: readonly unknown[]
): string {
  const id = typeof row.lightingVariantId === 'string' && row.lightingVariantId.length > 0
    ? row.lightingVariantId
    : '—';
  const label = typeof row.label === 'string' && row.label.length > 0 ? row.label : '—';
  const roleLabel = formatLightingRoleLabel(row.role);
  const statusBase = typeof row.status === 'string' && row.status.length > 0 ? row.status : '—';
  const statusText = typeof row.skipReason === 'string' && row.skipReason.length > 0
    ? `${statusBase} (${row.skipReason})`
    : statusBase;
  const verdict = classifyLightingScreeningVerdict(row);
  const noiseMeta = resolveBaselineNoiseMeta(steps, row.baselinePreStepId, row.baselinePostStepId);
  const notes = buildScreeningNotesParts(row, noiseMeta).join('; ');

  return [
    formatMarkdownCell(id),
    formatMarkdownCell(`${label} [${roleLabel}]`),
    formatMarkdownCell(statusText),
    formatMarkdownCell(formatMetric(row.pairedBaselineP50Ms, 'ms')),
    formatMarkdownCell(formatMetric(row.variantP50Ms, 'ms')),
    formatMarkdownCell(formatDeltaWithPercent(row.deltaMedianMs, row.deltaPercent)),
    formatMarkdownCell(formatMetric(row.noiseFloorMs, 'ms')),
    formatMarkdownCell(formatMetric(row.pairSpreadMs, 'ms')),
    formatMarkdownCell(formatMetric(row.significanceThresholdMs, 'ms')),
    formatMarkdownCell(formatDriftPercent(row.baselineDriftRatio)),
    formatMarkdownCell(formatNullableBoolean(row.measurementReliable)),
    formatMarkdownCell(verdict),
    formatMarkdownCell(notes),
  ]
    .map((cell) => ` ${cell} `)
    .join('|')
    .replace(/^/, '|')
    .replace(/$/, '|');
}

export function createFailedLightingPreflightReport(params: {
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  abortReason: string;
  gpuBridge: ReactorGpuAuditBridge | null;
  initialTimingMode: GpuTimingMode | null;
  savedConfig: GraphicsConfig;
  savedPreset: string;
  configuredTargetFps: PerfTargetFps | null;
  restorationErrors?: string[];
  warnings?: string[];
}): LightingIsolationReport {
  const baselineAudit = computeDualConfigAudit({
    savedPreset: params.savedPreset,
    savedConfig: params.savedConfig,
    preRunEffectiveConfig: params.savedConfig,
    qmSnapshot: {
      baseConfig: params.savedConfig,
      showcaseOverrideActive: false,
      transientDiagnosticConfig: null,
      currentStep: 0,
      adaptiveOverrides: {},
      lowFpsStreak: 0,
      highFpsStreak: 0,
      activeReason: null,
      remainingWarmupMs: 0,
      remainingCooldownMs: 0,
    },
  });
  const restorationErrors = params.restorationErrors ?? [
    'R1-R8 restoration was not executed because preflight stopped before diagnostic mutations.',
  ];
  return {
    schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION,
    reportId: params.reportId,
    generatedAtIso: params.generatedAtIso,
    totalDurationMs: params.totalDurationMs,
    runState: 'failed',
    outcomeStatus: 'aborted_or_failed',
    abortReason: params.abortReason,
    environment: buildMaliEnvironmentInfo(
      params.gpuBridge,
      params.initialTimingMode,
      null,
      params.configuredTargetFps
    ),
    baselineAudit,
    frozenEnergyState: null,
    inventorySummary: null,
    preRunLightingSnapshot: null,
    steps: [],
    screeningResults: [],
    radiometricControlResults: [],
    coupledControlTriggered: false,
    coupledControlResult: null,
    confirmatoryCandidates: [],
    confirmatoryResults: [],
    rankedConfirmedLightingGroups: [],
    restorationStatus: 'FAIL',
    restorationDurationMs: null,
    restorationSteps: [],
    restorationErrors,
    warnings: params.warnings ?? [params.abortReason, ...restorationErrors],
  };
}

export function formatLightingReportMarkdown(report: LightingIsolationReport): string {
  const col = getNormalizedLightingCollections(report);
  const counters = computeLightingStage2Counters(report);
  const lines: string[] = [];

  lines.push(`# ARC-107 Lighting Isolation Report (${report.schemaVersion})`);
  lines.push('');
  lines.push(`- **Report ID**: \`${report.reportId}\``);
  lines.push(`- **Generated**: ${report.generatedAtIso}`);
  lines.push(`- **Outcome**: \`${report.outcomeStatus}\``);
  lines.push(`- **Restoration**: \`${report.restorationStatus}\``);
  lines.push(`- **GPU**: ${report.environment?.gpuRenderer ?? '—'} (timer=${report.environment?.gpuTimerSupported ? 'available' : 'unavailable'})`);
  lines.push(`- **Preset**: ${report.baselineAudit?.savedPreset ?? '—'} (dynamicPointLights=${report.baselineAudit?.savedConfig?.dynamicPointLights ?? '—'})`);
  lines.push(`- **Threshold Rule**: \`${THRESHOLD_FORMULA_TEXT}\` (max Stage 2 candidates: ${counters.maxCandidates})`);
  lines.push(`- **Прошли скрининг (performance_ofat)**: ${counters.screeningPassedCount}`);
  lines.push(`- **Получили результат Stage 2**: ${counters.stage2ResultCount} (${counters.stage2VariantIds.length > 0 ? counters.stage2VariantIds.join(', ') : '—'})`);
  lines.push(`- **Подтверждены**: ${counters.confirmedCount}`);
  if (report.abortReason) lines.push(`- **Abort Reason**: ${report.abortReason}`);
  if (report.inventorySummary) {
    lines.push(`- **Inventory**: ${report.inventorySummary.totalLightsExpected} lights (${report.inventorySummary.studioLightCount} studio + ${report.inventorySummary.dynamicLightCount} dynamic; ${report.inventorySummary.aliasNote})`);
  }
  lines.push('');

  if (col.rankedConfirmedLightingGroups.length > 0) {
    lines.push('## Confirmed Performance OFAT Lighting Groups');
    lines.push('');
    lines.push('| Rank | Variant | Group | Type | Screen Δ ms | Confirm Δ ms | Avg Δ ms |');
    lines.push('| --- | --- | --- | --- | ---: | ---: | ---: |');
    for (const r of col.rankedConfirmedLightingGroups) {
      lines.push(`| #${formatMetric(r.rank, '', 0)} | ${formatMarkdownCell(String(r.lightingVariantId ?? '—'))} | ${formatMarkdownCell(String(r.targetGroupId ?? '—'))} | ${formatMarkdownCell(String(r.lightType ?? '—'))} (${formatMetric(r.lightCount, '', 0)}) | ${fmt(r.screeningDeltaMedianMs)} | ${fmt(r.confirmatoryDeltaMedianMs)} | ${fmt(r.averagedConfirmedDeltaMs)} |`);
    }
    lines.push('');
  }

  if (col.screeningResults.length > 0) {
    lines.push('## Screening Results (L1–L8 Performance OFAT)');
    lines.push('');
    lines.push(...MARKDOWN_SCREENING_HEADER);
    for (const s of col.screeningResults) {
      lines.push(formatMarkdownScreeningRow(s, col.steps));
    }
    lines.push('');
  }

  if (col.radiometricControlResults.length > 0) {
    lines.push('## Radiometric Controls (L9–L10, Excluded from Ranking)');
    lines.push('');
    lines.push(...MARKDOWN_SCREENING_HEADER);
    for (const c of col.radiometricControlResults) {
      lines.push(formatMarkdownScreeningRow(c, col.steps));
    }
    lines.push('');
  }

  if (col.coupledControlResult) {
    lines.push('## Coupled Control (L_ALL_PERIPH, Excluded from Ranking)');
    lines.push('');
    lines.push(...MARKDOWN_SCREENING_HEADER);
    lines.push(formatMarkdownScreeningRow(col.coupledControlResult, col.steps));
    lines.push('');
  }

  lines.push('## Confirmatory Results (Stage 2)');
  lines.push('');
  if (col.confirmatoryResults.length === 0) {
    lines.push(counters.emptyStage2Message ?? '');
  } else {
    lines.push('| ID / Group | Order | Screen Delta ms (%) | Confirm Base / Var P50 | Confirm Delta ms (%) | Noise | Threshold | Drift (%) | Reliable | Confirmed | Reason | Unreliable Reasons |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |');
    for (const c of col.confirmatoryResults) {
      const id = typeof c.lightingVariantId === 'string' && c.lightingVariantId.length > 0 ? c.lightingVariantId : '—';
      const label = typeof c.label === 'string' && c.label.length > 0 ? c.label : '—';
      const reason = typeof c.confirmationReason === 'string' && c.confirmationReason.length > 0 ? c.confirmationReason : '—';
      lines.push(
        `| ${formatMarkdownCell(`${id} — ${label}`)} | ${formatMetric(c.reverseOrderIndex, '', 0)} | ${formatMarkdownCell(formatDeltaWithPercent(c.screeningDeltaMedianMs, c.screeningDeltaPercent))} | ${formatMarkdownCell(`${formatMetric(c.confirmatoryPairedBaselineP50Ms, 'ms')} / ${formatMetric(c.confirmatoryVariantP50Ms, 'ms')}`)} | ${formatMarkdownCell(formatDeltaWithPercent(c.confirmatoryDeltaMedianMs, c.confirmatoryDeltaPercent))} | ${formatMetric(c.confirmatoryNoiseFloorMs, 'ms')} | ${formatMetric(c.confirmatorySignificanceThresholdMs, 'ms')} | ${formatDriftPercent(c.confirmatoryBaselineDriftRatio)} | ${formatNullableBoolean(c.measurementReliable)} | ${formatNullableBoolean(c.effectConfirmed)} | ${formatMarkdownCell(reason)} | ${formatMarkdownCell(formatReasonsList(c.unreliableReasons))} |`
      );
    }
  }
  lines.push('');

  if (col.warnings.length > 0) {
    lines.push('## Warnings');
    lines.push('');
    for (const w of col.warnings) lines.push(`- ${String(w)}`);
    lines.push('');
  }

  return lines.join('\n');
}
