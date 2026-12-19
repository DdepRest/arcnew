import type { GraphicsConfig } from './graphics-presets';
import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import type { ReactorGpuAuditBridge } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode } from '../../../components/reactor/modules/reactor-runtime-profiler';
import { buildMaliEnvironmentInfo, computeDualConfigAudit } from './mali-isolation-variants';
import {
  LIGHTING_ISOLATION_SCHEMA_VERSION,
  type LightingIsolationReport,
} from './lighting-isolation.types';

function fmt(v: number | null | undefined, suffix = ''): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)}${suffix}` : '—';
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
  const lines: string[] = [];
  lines.push(`# ARC-107 Lighting Isolation Report (${report.schemaVersion})`);
  lines.push('');
  lines.push(`- **Report ID**: \`${report.reportId}\``);
  lines.push(`- **Generated**: ${report.generatedAtIso}`);
  lines.push(`- **Outcome**: \`${report.outcomeStatus}\``);
  lines.push(`- **Restoration**: \`${report.restorationStatus}\``);
  lines.push(`- **GPU**: ${report.environment.gpuRenderer} (timer=${report.environment.gpuTimerSupported ? 'available' : 'unavailable'})`);
  lines.push(`- **Preset**: ${report.baselineAudit.savedPreset} (dynamicPointLights=${report.baselineAudit.savedConfig.dynamicPointLights})`);
  if (report.abortReason) lines.push(`- **Abort Reason**: ${report.abortReason}`);
  if (report.inventorySummary) {
    lines.push(`- **Inventory**: ${report.inventorySummary.totalLightsExpected} lights (${report.inventorySummary.studioLightCount} studio + ${report.inventorySummary.dynamicLightCount} dynamic; ${report.inventorySummary.aliasNote})`);
  }
  lines.push('');

  if (report.rankedConfirmedLightingGroups.length > 0) {
    lines.push('## Confirmed Performance OFAT Lighting Groups');
    lines.push('');
    lines.push('| Rank | Variant | Group | Type | Screen Δ ms | Confirm Δ ms | Avg Δ ms |');
    lines.push('| --- | --- | --- | --- | ---: | ---: | ---: |');
    for (const r of report.rankedConfirmedLightingGroups) {
      lines.push(`| #${r.rank} | ${r.lightingVariantId} | ${r.targetGroupId} | ${r.lightType} (${r.lightCount}) | ${fmt(r.screeningDeltaMedianMs)} | ${fmt(r.confirmatoryDeltaMedianMs)} | ${fmt(r.averagedConfirmedDeltaMs)} |`);
    }
    lines.push('');
  }

  if (report.screeningResults.length > 0) {
    lines.push('## Screening Results (L1–L8 Performance OFAT)');
    lines.push('');
    lines.push('| ID | Group | Status | Base P50 | Var P50 | Δ ms (%) | Threshold |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: |');
    for (const s of report.screeningResults) {
      lines.push(`| ${s.lightingVariantId} | ${s.label} | ${s.status}${s.skipReason ? ` (${s.skipReason})` : ''} | ${fmt(s.pairedBaselineP50Ms)} | ${fmt(s.variantP50Ms)} | ${fmt(s.deltaMedianMs)} (${fmt(s.deltaPercent, '%')}) | ${fmt(s.significanceThresholdMs)} |`);
    }
    lines.push('');
  }

  if (report.radiometricControlResults.length > 0) {
    lines.push('## Radiometric Controls (L9–L10, Excluded from Ranking)');
    lines.push('');
    for (const c of report.radiometricControlResults) {
      lines.push(`- **${c.lightingVariantId}** (${c.label}): status=${c.status}, Δ=${fmt(c.deltaMedianMs, ' ms')} (${fmt(c.deltaPercent, '%')})`);
    }
    lines.push('');
  }

  if (report.coupledControlResult) {
    const c = report.coupledControlResult;
    lines.push('## Coupled Control (L_ALL_PERIPH, Excluded from Ranking)');
    lines.push('');
    lines.push(`- status=${c.status}, Δ=${fmt(c.deltaMedianMs, ' ms')} (${fmt(c.deltaPercent, '%')}), threshold=${fmt(c.significanceThresholdMs, ' ms')}`);
    lines.push('');
  }

  if (report.warnings.length > 0) {
    lines.push('## Warnings');
    lines.push('');
    for (const w of report.warnings) lines.push(`- ${w}`);
    lines.push('');
  }

  return lines.join('\n');
}
