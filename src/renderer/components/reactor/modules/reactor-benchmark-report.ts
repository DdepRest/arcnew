import { cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import {
  formatAdaptiveTelemetryMarkdownSection,
  formatOfatMarkdownSection,
} from './reactor-benchmark-adaptive-report';
import type {
  BenchmarkCancelReason,
  BenchmarkCopyResult,
  BenchmarkFrameRunResult,
  BenchmarkMatrixPlan,
  BenchmarkNumericSummary,
  BenchmarkOfatScope,
  BenchmarkPassDiagnosticRunResult,
  BenchmarkReport,
  BenchmarkReportFormat,
  BenchmarkRestorationReport,
  BenchmarkRunnerDeps,
  BenchmarkScheduleChangeEvent,
  BenchmarkScheduleEnvironmentSnapshot,
  BenchmarkSuiteMode,
  BenchmarkUserStateSnapshot,
} from './reactor-benchmark.types';

export function summarizeNumbers(
  values: ReadonlyArray<number>,
  missingReason: string | null = 'no_samples'
): BenchmarkNumericSummary {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const n = clean.length;
  if (n === 0) {
    return {
      avg: null,
      min: null,
      max: null,
      p95: null,
      p99: null,
      sampleCount: 0,
      missingReason,
    };
  }
  const sorted = clean.slice().sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
  const p99Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.99) - 1));
  return {
    avg: Number((sum / n).toFixed(3)),
    min: Number(sorted[0].toFixed(3)),
    max: Number(sorted[n - 1].toFixed(3)),
    p95: Number(sorted[p95Idx].toFixed(3)),
    p99: Number(sorted[p99Idx].toFixed(3)),
    sampleCount: n,
    missingReason: null,
  };
}

function fmtNum(val: number | null | undefined, digits = 2, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'null';
  return `${val.toFixed(digits)}${suffix}`;
}

function fmtPmrem(run: BenchmarkFrameRunResult | BenchmarkPassDiagnosticRunResult): string {
  const r = run.readiness;
  if (!r.pmremAppliedThisStep) return `not applied (bound=${r.pmremTextureBound ? 'yes' : 'no'})`;
  return `hit=${r.pmremCacheHit ? 'yes' : 'no'}, gen=${fmtNum(r.pmremGenerationMs, 2, 'ms')}, apply=${fmtNum(r.pmremApplyMs, 2, 'ms')}`;
}

function formatFrameRunRow(run: BenchmarkFrameRunResult): string {
  return [
    `| ${run.id}`,
    run.label,
    run.validity,
    fmtNum(run.achievedAppFps, 1),
    fmtNum(run.frameIntervalMs.avg, 2),
    fmtNum(run.frameIntervalMs.p95, 2),
    fmtNum(run.frameIntervalMs.p99, 2),
    fmtNum(run.cpuUpdateMs.avg, 2),
    fmtNum(run.cpuSubmitMs.avg, 2),
    run.gpuTimeMs.avg !== null ? fmtNum(run.gpuTimeMs.avg, 2) : `null (${run.gpuTimeMs.missingReason ?? 'n/a'})`,
    run.gpuTimeMs.p95 !== null ? fmtNum(run.gpuTimeMs.p95, 2) : 'null',
    fmtNum(run.readiness.configApplySyncMs, 2),
    fmtPmrem(run),
    `${run.readiness.textureStatus}/${run.readiness.textureAppliedTier ?? 'null'} (${fmtNum(run.readiness.textureWaitMs, 1, 'ms')}) |`,
  ].join(' | ');
}

export function formatBenchmarkReportJson(report: BenchmarkReport): string {
  return JSON.stringify(report, null, 2);
}

export function formatBenchmarkReportMarkdown(report: BenchmarkReport): string {
  const lines: string[] = [];
  const caps = report.gpuCapabilities;
  const env = report.initialScheduleEnvironment;

  lines.push(`# A.R.C. Reactor Benchmark Report (${report.reportId})`);
  lines.push('');
  lines.push(`- **Schema**: \`${report.schemaVersion}\` | **Status**: \`${report.status}\` | **Mode**: \`${report.mode}\` (\`ofatScope=${report.ofatScope}\`)`);
  lines.push(`- **Started**: ${report.startedAtIso} | **Completed**: ${report.completedAtIso} | **Duration**: ${fmtNum(report.totalDurationMs, 0, ' ms')}`);
  lines.push(`- **Build**: v${report.buildMeta.version} (\`${report.buildMeta.commit}\`, source=\`${report.buildMeta.commitSource}\`)`);
  if (report.cancelReason) lines.push(`- **Cancel Reason**: \`${report.cancelReason}\``);
  if (report.failureReason) lines.push(`- **Failure Reason**: ${report.failureReason}`);
  lines.push('');

  lines.push('## GPU Capabilities');
  lines.push(`- **GPU**: ${caps.vendor} — ${caps.rendererName} (WebGL2=${caps.isWebGL2}, swGL=${caps.isSoftwareGl})`);
  lines.push(`- **HalfFloat**: ${caps.supportsHalfFloatColorBuffer} | **DisjointTimer**: ${caps.supportsDisjointTimerQuery} | **Shadows**: ${caps.supportsShadows}`);
  lines.push(`- **MSAA HalfFloat**: [${(caps.supportedMsaaTiersHalfFloat ?? []).join(', ')}] | **MSAA U8**: [${(caps.supportedMsaaTiersUnsignedByte ?? []).join(', ')}] | **maxAniso**: ${caps.maxAnisotropy} | **maxTex**: ${caps.maxTextureSize}`);
  lines.push('');

  lines.push('## Display & Schedule Environment');
  lines.push(`- **Policy**: mode=\`${env.policyMode}\`, targetFps=${env.policyTargetFps}, operatorOverride=${env.isOperatorOverride}`);
  lines.push(`- **User Target**: targetFps=\`${env.userTargetFps}\`, appliedDisableVsync=${env.appliedDisableVsync}, effectiveTargetFps=${env.effectiveTargetFps ?? 'uncapped'}, budgetTargetFps=${env.budgetTargetFps}`);
  lines.push(`- **Display Refresh**: status=\`${env.displayRefreshStatus}\`, hz=${env.displayRefreshHz ?? 'null'}, source=\`${env.displayRefreshSource}\`, displayCap=${env.displayCap ?? 'null'}`);
  lines.push(`- **State**: eco=\`${env.ecoState}\`, ecoHidden=${env.ecoHidden}, highComputeLoad=${env.isHighComputeLoad}, tab=\`${env.activeTab}\`, pageHidden=${env.pageHidden}, throttle=\`${env.intentionalThrottleReason}\``);
  lines.push(`- **Schedule Changes Observed**: ${report.scheduleEnvironmentChanges.length}`);
  for (const ch of report.scheduleEnvironmentChanges) {
    lines.push(`  - [+${fmtNum(ch.atOffsetMs, 0, 'ms')}] \`${ch.kind}\` (affectsSchedule=${ch.affectsSchedule}): ${ch.detail}`);
  }
  lines.push('');

  lines.push('## Baseline Configuration');
  lines.push(`- **User Preset**: \`${report.baselineUserState.graphicsPreset}\` | **User autoAdjustGraphics**: ${report.baselineUserState.autoAdjustGraphics} | **Showcase**: ${report.baselineUserState.showcaseActive}`);
  const b = report.sanitizedBaseline;
  lines.push(`- **Sanitized Baseline**: scale=${b.renderScale}, msaa=${b.msaaSamples}x, fxaa=${b.fxaaEnabled}, ao=${b.aoMode}, shadow=${b.shadowQuality}, bloom=${b.bloomEnabled ? b.bloomResolutionScale : 'off'}, lights=${b.dynamicPointLights}, vol=${b.volumetricRays}, particles=${b.particleDensity}, tex=${b.textureResolution}, pmrem=${b.pmremQuality}, precision=${b.colorBufferPrecision}`);
  lines.push('');

  lines.push('## A/B Comparison (Auto Adjust OFF vs ON)');
  lines.push(`- **Windows**: warmup=${report.timings.abWarmupMs}ms, measure=${report.timings.abMeasureMs}ms (identical for AB-01 and AB-02)`);
  lines.push(`- **Deltas (ON - OFF)**: FPS=${fmtNum(report.ab.fpsDelta, 2)}, FrameP95=${fmtNum(report.ab.frameTimeP95DeltaMs, 2, 'ms')}, GpuAvg=${fmtNum(report.ab.gpuTimeAvgDeltaMs, 2, 'ms')}, MaxAdaptiveStep=${report.ab.maxDegradationStepObserved}`);
  lines.push('');
  lines.push('| ID | Label | Validity | FPS | FrameAvg | FrameP95 | FrameP99 | CpuUp | CpuSub | GpuAvg | GpuP95 | ConfigApplyMs | PMREM | Texture |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|');
  if (report.ab.autoOff) lines.push(formatFrameRunRow(report.ab.autoOff));
  if (report.ab.autoOn) lines.push(formatFrameRunRow(report.ab.autoOn));
  lines.push('');

  const transitions = report.ab.autoOn?.adaptiveTransitions ?? [];
  if (transitions.length > 0) {
    lines.push('### AB-02 Adaptive Transitions');
    for (const tr of transitions) {
      lines.push(`- [+${fmtNum(tr.atOffsetMs, 0, 'ms')}] step=${tr.step}, bottleneck=\`${tr.bottleneck}\`, headroom=${tr.headroomConfirmed}, scale=${tr.effectiveRenderScale}, msaa=${tr.effectiveMsaaSamples}x, ao=${tr.effectiveAoMode}, shadow=${tr.effectiveShadowQuality}${tr.activeReason ? ` — ${tr.activeReason}` : ''}`);
    }
    lines.push('');
  }

  lines.push(...formatAdaptiveTelemetryMarkdownSection(report));
  lines.push(...formatOfatMarkdownSection(report, formatFrameRunRow));

  lines.push('## Isolated Pass Diagnostics (`pass_diagnostic`)');
  if (report.passDiagnostics.length === 0) {
    lines.push('- None executed.');
  } else {
    for (const pd of report.passDiagnostics) {
      lines.push(`### ${pd.id} — ${pd.label} (\`${pd.validity}\`)`);
      lines.push(`- Enabled passes (${pd.enabledPassLabels.length}): \`${pd.enabledPassLabels.join(', ')}\` | Disjoint: ${pd.gpuDisjointCount} | WarmupExcluded: ${pd.warmupExcludedGpuQueries} | PostWindowExcluded: ${pd.postWindowExcludedGpuQueries}`);
      lines.push('| Pass | Avg (ms) | Min (ms) | Max (ms) | P95 (ms) | Samples | Missing Reason |');
      lines.push('|---|---:|---:|---:|---:|---:|---|');
      for (const p of pd.passes) {
        lines.push(`| ${p.passLabel} | ${fmtNum(p.avgMs, 3)} | ${fmtNum(p.minMs, 3)} | ${fmtNum(p.maxMs, 3)} | ${fmtNum(p.p95Ms, 3)} | ${p.sampleCount} | ${p.missingReason ?? '-'} |`);
      }
      lines.push('');
    }
  }

  lines.push('## Integrity, Exclusions & Restoration');
  lines.push(`- **Totals**: invalidMeasurements=${report.totals.invalidMeasurements}, gpuDisjoint=${report.totals.gpuDisjointCount}, gpuInvalidResult=${report.totals.gpuInvalidResultCount}, warmupExcludedGpuQueries=${report.totals.warmupExcludedGpuQueries}, postWindowExcludedGpuQueries=${report.totals.postWindowExcludedGpuQueries}`);
  lines.push(`- **Restoration**: strategy=\`${report.restoration.strategy}\`, ok=${report.restoration.ok}, benchmarkModeCleared=${report.restoration.benchmarkModeCleared}, autoAdjustOverrideCleared=${report.restoration.autoAdjustOverrideCleared}, gpuTimingModeRestored=${report.restoration.gpuTimingModeRestored}, gpuQueryIssuanceUnpaused=${report.restoration.gpuQueryIssuanceUnpaused}`);
  if (report.restoration.errors.length > 0) {
    lines.push(`- **Restoration Errors**: ${report.restoration.errors.join('; ')}`);
  }
  if (report.warnings.length > 0) {
    lines.push(`- **Warnings**: ${report.warnings.join('; ')}`);
  }

  return lines.join('\n');
}

export async function copyBenchmarkReportText(
  text: string,
  format: BenchmarkReportFormat
): Promise<BenchmarkCopyResult> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, format, method: 'clipboard' };
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== 'undefined' && document.body && typeof document.execCommand === 'function') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    try {
      textarea.select();
      const copied = document.execCommand('copy');
      return copied
        ? { ok: true, format, method: 'execCommand' }
        : { ok: false, format, method: 'execCommand', error: 'document.execCommand("copy") returned false' };
    } catch (err) {
      return {
        ok: false,
        format,
        method: 'execCommand',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      document.body.removeChild(textarea);
    }
  }

  return {
    ok: false,
    format,
    method: 'none',
    error: 'Clipboard API and document.execCommand are unavailable',
  };
}

export function buildPreflightFailureReport(params: {
  reportId: string;
  mode: BenchmarkSuiteMode;
  ofatScope: BenchmarkOfatScope;
  includeOfat?: boolean;
  startedAtIso: string;
  totalDurationMs: number;
  buildMeta: BenchmarkReport['buildMeta'];
  runtimeEnvironment?: BenchmarkReport['runtimeEnvironment'];
  deps: BenchmarkRunnerDeps;
  timings: BenchmarkReport['timings'];
  failureReason: string;
}): BenchmarkReport {
  const envNow = params.deps.getScheduleEnvironment();
  const userNow = params.deps.getUserState();
  return {
    schemaVersion: 'arc-098-v1',
    reportId: params.reportId,
    status: 'failed',
    mode: params.mode,
    ofatScope: params.ofatScope,
    ...(params.includeOfat !== undefined ? { includeOfat: params.includeOfat } : {}),
    startedAtIso: params.startedAtIso,
    completedAtIso: new Date().toISOString(),
    totalDurationMs: Number(Math.max(0, params.totalDurationMs).toFixed(2)),
    buildMeta: params.buildMeta,
    ...(params.runtimeEnvironment !== undefined ? { runtimeEnvironment: params.runtimeEnvironment } : {}),
    gpuCapabilities: { ...params.deps.qualityManager.capabilities },
    initialScheduleEnvironment: envNow,
    finalScheduleEnvironment: envNow,
    scheduleEnvironmentChanges: [],
    baselineUserState: { ...userNow, graphicsConfig: cloneGraphicsConfig(userNow.graphicsConfig) },
    sanitizedBaseline: cloneGraphicsConfig(params.deps.qualityManager.getEffectiveConfig()),
    timings: params.timings,
    ab: { autoOff: null, autoOn: null, fpsDelta: null, frameTimeP95DeltaMs: null, gpuTimeAvgDeltaMs: null, maxDegradationStepObserved: 0 },
    ofat: { totalCatalogSlots: 0, evaluatedSlots: 0, executedCount: 0, skippedCount: 0, results: [], skipped: [] },
    passDiagnostics: [],
    totals: { invalidMeasurements: 0, gpuDisjointCount: 0, gpuInvalidResultCount: 0, warmupExcludedGpuQueries: 0, postWindowExcludedGpuQueries: 0 },
    cancelReason: null,
    failureReason: params.failureReason,
    warnings: [],
    restoration: {
      strategy: 'none',
      ok: true,
      errors: [],
      warnings: [],
      benchmarkModeCleared: !params.deps.qualityManager.isBenchmarkModeActive(),
      autoAdjustOverrideCleared: params.deps.getBenchmarkAutoAdjustOverride() === null,
      gpuTimingModeRestored: true,
      gpuQueryIssuanceUnpaused: !params.deps.profiler.isGpuQueryIssuancePaused(),
    },
  };
}

export function assembleBenchmarkReport(params: {
  reportId: string;
  mode: BenchmarkSuiteMode;
  ofatScope: BenchmarkOfatScope;
  includeOfat?: boolean;
  startedAtIso: string;
  totalDurationMs: number;
  buildMeta: BenchmarkReport['buildMeta'];
  runtimeEnvironment?: BenchmarkReport['runtimeEnvironment'];
  deps: BenchmarkRunnerDeps;
  initialScheduleEnvironment: BenchmarkScheduleEnvironmentSnapshot;
  scheduleEnvironmentChanges: BenchmarkScheduleChangeEvent[];
  baselineUserState: BenchmarkUserStateSnapshot;
  matrix: BenchmarkMatrixPlan;
  timings: BenchmarkReport['timings'];
  abAutoOff: BenchmarkFrameRunResult | null;
  abAutoOn: BenchmarkFrameRunResult | null;
  ofatResults: BenchmarkFrameRunResult[];
  passDiagnostics: BenchmarkPassDiagnosticRunResult[];
  cancelReason: BenchmarkCancelReason | null;
  failureReason: string | null;
  warnings: string[];
  restoration: BenchmarkRestorationReport;
}): BenchmarkReport {
  const includeOfat = params.includeOfat ?? true;
  const allFrameRuns = [params.abAutoOff, params.abAutoOn, ...params.ofatResults].filter(
    (r): r is BenchmarkFrameRunResult => r !== null
  );
  const sumAll = (pickFrame: (r: BenchmarkFrameRunResult) => number, pickPass: (r: BenchmarkPassDiagnosticRunResult) => number) =>
    allFrameRuns.reduce((s, r) => s + pickFrame(r), 0) + params.passDiagnostics.reduce((s, r) => s + pickPass(r), 0);

  const invalidMeasurements =
    allFrameRuns.filter((r) => r.validity !== 'valid').length +
    params.passDiagnostics.filter((r) => r.validity !== 'valid').length;
  const status: BenchmarkReport['status'] = params.failureReason
    ? 'failed'
    : params.cancelReason
      ? 'cancelled'
      : 'completed';

  return {
    schemaVersion: 'arc-098-v1',
    reportId: params.reportId,
    status,
    mode: params.mode,
    ofatScope: params.ofatScope,
    includeOfat,
    startedAtIso: params.startedAtIso,
    completedAtIso: new Date().toISOString(),
    totalDurationMs: Number(Math.max(0, params.totalDurationMs).toFixed(2)),
    buildMeta: params.buildMeta,
    ...(params.runtimeEnvironment !== undefined ? { runtimeEnvironment: params.runtimeEnvironment } : {}),
    gpuCapabilities: { ...params.deps.qualityManager.capabilities },
    initialScheduleEnvironment: params.initialScheduleEnvironment,
    finalScheduleEnvironment: params.deps.getScheduleEnvironment(),
    scheduleEnvironmentChanges: params.scheduleEnvironmentChanges,
    baselineUserState: params.baselineUserState,
    sanitizedBaseline: params.matrix.sanitizedBaseline,
    timings: params.timings,
    ab: {
      autoOff: params.abAutoOff,
      autoOn: params.abAutoOn,
      fpsDelta:
        params.abAutoOff?.achievedAppFps != null && params.abAutoOn?.achievedAppFps != null
          ? Number((params.abAutoOn.achievedAppFps - params.abAutoOff.achievedAppFps).toFixed(2))
          : null,
      frameTimeP95DeltaMs:
        params.abAutoOff?.frameIntervalMs.p95 != null && params.abAutoOn?.frameIntervalMs.p95 != null
          ? Number((params.abAutoOn.frameIntervalMs.p95 - params.abAutoOff.frameIntervalMs.p95).toFixed(3))
          : null,
      gpuTimeAvgDeltaMs:
        params.abAutoOff?.gpuTimeMs.avg != null && params.abAutoOn?.gpuTimeMs.avg != null
          ? Number((params.abAutoOn.gpuTimeMs.avg - params.abAutoOff.gpuTimeMs.avg).toFixed(3))
          : null,
      maxDegradationStepObserved: Math.max(
        params.abAutoOn?.finalDegradationStep ?? 0,
        ...(params.abAutoOn?.adaptiveTransitions.map((t) => t.step) ?? [0])
      ),
    },
    ofat: includeOfat
      ? {
          totalCatalogSlots: params.matrix.totalCatalogSlots,
          evaluatedSlots: params.matrix.evaluatedSlots,
          executedCount: params.ofatResults.length,
          skippedCount: params.matrix.skippedCases.length,
          results: params.ofatResults,
          skipped: params.matrix.skippedCases,
        }
      : {
          totalCatalogSlots: 0,
          evaluatedSlots: 0,
          executedCount: 0,
          skippedCount: 0,
          results: [],
          skipped: [],
        },
    passDiagnostics: params.passDiagnostics,
    totals: {
      invalidMeasurements,
      gpuDisjointCount: sumAll((r) => r.gpuDisjointCount, (r) => r.gpuDisjointCount),
      gpuInvalidResultCount: sumAll((r) => r.gpuInvalidResultCount, (r) => r.gpuInvalidResultCount),
      warmupExcludedGpuQueries: sumAll((r) => r.warmupExcludedGpuQueries, (r) => r.warmupExcludedGpuQueries),
      postWindowExcludedGpuQueries: sumAll((r) => r.postWindowExcludedGpuQueries, (r) => r.postWindowExcludedGpuQueries),
    },
    cancelReason: params.cancelReason,
    failureReason: params.failureReason,
    warnings: [...params.warnings, ...params.restoration.warnings],
    restoration: params.restoration,
  };
}
