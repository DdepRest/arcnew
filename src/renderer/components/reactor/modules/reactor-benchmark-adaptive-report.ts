import type {
  AdaptiveStepBoundarySnapshot,
  BenchmarkAdaptiveTelemetryEvent,
  BenchmarkFrameRunResult,
  BenchmarkReport,
} from './reactor-benchmark.types';

function fmtOptNum(val: number | null | undefined, digits = 2, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'null';
  return `${val.toFixed(digits)}${suffix}`;
}

function fmtBoundarySnapshot(label: string, snap?: AdaptiveStepBoundarySnapshot): string[] {
  if (!snap) return [];
  const p = snap.profiler;
  const d = snap.dpr;
  return [
    `- **${label}**: step=${snap.degradationStep}, bottleneck=\`${snap.bottleneck}\`, headroom=${snap.headroomConfirmed}, streaks(low=${snap.lowFpsStreak}, high=${snap.highFpsStreak})`,
    `  - Profiler P95 (live): p95=${fmtOptNum(p.profilerP95Ms, 2, 'ms')}, samples=${p.profilerP95SampleCount}, available=${p.profilerP95Available}, timerless=\`${p.timerlessRecoveryStatus}\`, budgetTargetFps=${p.budgetTargetFps}, effectiveTargetFps=${p.effectiveTargetFps ?? 'uncapped'}`,
    `  - DPR: target=\`${String(d.targetDpr)}\`, winDpr=${fmtOptNum(d.devicePixelRatio, 2)}, scale=${fmtOptNum(d.renderScale, 2)}, autoDprCap=${fmtOptNum(d.autoDprCap, 2)}, effectiveDpr=${fmtOptNum(d.effectiveDpr, 4)}, buffer=${d.drawingBufferWidth ?? 'null'}x${d.drawingBufferHeight ?? 'null'}`,
  ];
}

function formatTelemetryEventLine(ev: BenchmarkAdaptiveTelemetryEvent): string {
  let specific = '';
  if (ev.kind === 'headroom_confirmed' || ev.kind === 'headroom_lost') {
    specific = `headroomStreak=${ev.headroomStreak}`;
  } else if (ev.kind === 'step_degraded') {
    specific = `preResetLowFpsStreak=${ev.preResetLowFpsStreak}`;
  } else if (ev.kind === 'step_recovered') {
    specific = `preResetHighFpsStreak=${ev.preResetHighFpsStreak}, timerlessRecoveryEligible=${ev.timerlessRecoveryEligible}`;
  }

  return `- [+${fmtOptNum(ev.atOffsetMs, 0, 'ms')}] \`${ev.kind}\` step=${ev.fromStep}->${ev.toStep}, bottleneck=\`${ev.bottleneck}\`, headroom=${ev.headroomConfirmed}, ${specific}, timerless=\`${ev.timerlessRecoveryStatus}\`, profP95=${fmtOptNum(ev.profilerP95Ms, 2, 'ms')} (n=${ev.profilerP95SampleCount}, avail=${ev.profilerP95Available}), budgetFps=${ev.budgetTargetFps}, effFps=${ev.effectiveTargetFps ?? 'uncapped'}, autoDprCap=${fmtOptNum(ev.autoDprCap, 2)}, effectiveDpr=${fmtOptNum(ev.effectiveDpr, 4)}, buffer=${ev.drawingBufferWidth ?? 'null'}x${ev.drawingBufferHeight ?? 'null'}`;
}

function formatFrameAdaptiveBlock(run: BenchmarkFrameRunResult): string[] {
  const hasAny =
    run.adaptiveSnapshotAtStart !== undefined ||
    run.adaptiveSnapshotAtEnd !== undefined ||
    (run.adaptiveTelemetryEvents !== undefined && run.adaptiveTelemetryEvents.length > 0);
  if (!hasAny) return [];

  const out: string[] = [];
  out.push(`### ${run.id} — ${run.label}`);
  out.push(
    `- **Report Window Stats (ARC-098)**: frameIntervalMs.p95=${fmtOptNum(run.frameIntervalMs.p95, 2, 'ms')}, frameIntervalMs.sampleCount=${run.frameIntervalMs.sampleCount} *(separate from live profiler P95)*`
  );
  out.push(...fmtBoundarySnapshot('Start Boundary', run.adaptiveSnapshotAtStart));
  out.push(...fmtBoundarySnapshot('End Boundary', run.adaptiveSnapshotAtEnd));

  const events = run.adaptiveTelemetryEvents ?? [];
  if (events.length === 0) {
    out.push('- **Telemetry Events**: none');
  } else {
    out.push(`- **Telemetry Events (${events.length})**:`);
    for (const ev of events) {
      out.push(`  ${formatTelemetryEventLine(ev)}`);
    }
  }
  out.push('');
  return out;
}

export function formatAdaptiveTelemetryMarkdownSection(report: BenchmarkReport): string[] {
  const runs = [report.ab.autoOff, report.ab.autoOn].filter(
    (r): r is BenchmarkFrameRunResult => r !== null
  );
  const blocks = runs.flatMap((r) => formatFrameAdaptiveBlock(r));
  const env = report.runtimeEnvironment;

  if (blocks.length === 0 && !env) return [];

  const lines: string[] = ['## Adaptive Telemetry (ARC-115)'];
  if (env) {
    lines.push(
      `- **Runtime Env**: os=${env.os ?? 'null'}, electron=${env.electronVersion ?? 'null'}, devicePixelRatio=${fmtOptNum(env.devicePixelRatio, 2)}, userAgent=${env.userAgent ?? 'null'}`
    );
    lines.push('');
  }
  if (blocks.length > 0) {
    lines.push(...blocks);
  }
  return lines;
}

export function formatDisabledOfatMarkdownSection(): string[] {
  return [
    '## OFAT Matrix (disabled via includeOfat=false)',
    '- OFAT execution was explicitly disabled (`includeOfat=false`); no OFAT cases were scheduled or marked as skipped.',
    '',
  ];
}

export function formatOfatMarkdownSection(
  report: BenchmarkReport,
  formatFrameRunRow: (run: BenchmarkFrameRunResult) => string
): string[] {
  if (report.includeOfat === false) {
    return formatDisabledOfatMarkdownSection();
  }
  const lines: string[] = [
    `## OFAT Matrix (${report.ofat.executedCount} executed / ${report.ofat.skippedCount} skipped / ${report.ofat.totalCatalogSlots} catalog slots)`,
    '| ID | Label | Validity | FPS | FrameAvg | FrameP95 | FrameP99 | CpuUp | CpuSub | GpuAvg | GpuP95 | ConfigApplyMs | PMREM | Texture |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|',
    ...report.ofat.results.map(formatFrameRunRow),
    '',
  ];
  if (report.ofat.skipped.length > 0) {
    lines.push('### Skipped OFAT Cases');
    for (const sk of report.ofat.skipped) {
      lines.push(`- \`${sk.id}\` (\`${sk.reason}\`): ${sk.detail}`);
    }
    lines.push('');
  }
  return lines;
}
