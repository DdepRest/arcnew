import type {
  AdaptiveCaptureReport,
  AdaptiveCaptureSampleEntry,
  TrackedConfigTuple,
} from '../reactor/modules/reactor-adaptive-transition-capture';

const SAMPLE_TABLE_HEADER =
  '| # | t(ms) | Step | Bottleneck | FPS | P50 | P95 | N | CPU Upd | CPU Sub | Budget | Eff FPS | Reason | Throttle | Diag | Bench | Refresh | Lights/Scale/Shadow/MSAA/FXAA | Base |';
const SAMPLE_TABLE_DIVIDER =
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';

export function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const raw = String(value);
  if (raw.length === 0) return '—';
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\|/g, '\\|');
}

export function formatMetricNumber(value: number | null | undefined, fractionDigits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toFixed(fractionDigits);
}

export function formatTrackedConfig(config: TrackedConfigTuple | null | undefined): string {
  if (!config || typeof config !== 'object') return '—';
  const fxaa = typeof config.effectiveFxaaEnabled === 'boolean' ? String(config.effectiveFxaaEnabled) : '—';
  return `${escapeMarkdownCell(config.dynamicPointLights)}/${escapeMarkdownCell(config.renderScale)}/${escapeMarkdownCell(config.shadowQuality)}/${escapeMarkdownCell(config.msaaSamples)}/${fxaa}`;
}

function formatBool(value: unknown): string {
  return typeof value === 'boolean' ? String(value) : '—';
}

function formatRefresh(sample: AdaptiveCaptureSampleEntry): string {
  if (
    sample.displayRefreshStatus === 'known' &&
    typeof sample.displayRefreshHz === 'number' &&
    Number.isFinite(sample.displayRefreshHz)
  ) {
    return `${Math.round(sample.displayRefreshHz)}Hz (known)`;
  }
  return escapeMarkdownCell(sample.displayRefreshStatus);
}

function finiteOrInf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function formatSampleRow(s: AdaptiveCaptureSampleEntry): string {
  const elapsed =
    typeof s.elapsedMs === 'number' && Number.isFinite(s.elapsedMs)
      ? String(Math.round(Object.is(s.elapsedMs, -0) ? 0 : s.elapsedMs))
      : '—';
  return [
    formatMetricNumber(s.sampleSeq, 0),
    elapsed,
    formatMetricNumber(s.currentStep, 0),
    escapeMarkdownCell(s.bottleneck),
    formatMetricNumber(s.fps, 1),
    formatMetricNumber(s.frameIntervalP50Ms, 1),
    formatMetricNumber(s.frameIntervalP95Ms, 1),
    formatMetricNumber(s.frameIntervalSampleCount, 0),
    formatMetricNumber(s.cpuUpdateMs, 2),
    formatMetricNumber(s.cpuSubmitMs, 2),
    formatMetricNumber(s.budgetTargetFps, 0),
    formatMetricNumber(s.effectiveTargetFps, 0),
    escapeMarkdownCell(s.activeReason),
    escapeMarkdownCell(s.intentionalThrottleReason),
    formatBool(s.isDiagnosticActive),
    formatBool(s.isBenchmarkModeActive),
    formatRefresh(s),
    formatTrackedConfig(s.effectiveConfig),
    formatBool(s.matchesBaseConfig),
  ].reduce((acc, cell) => `${acc} ${cell} |`, '|');
}

export function formatAdaptiveCaptureSamplesMarkdown(report: AdaptiveCaptureReport): string {
  const indexed = report.samples.map((sample, index) => ({ sample, index }));
  indexed.sort((a, b) => {
    const seqDiff = finiteOrInf(a.sample.sampleSeq) - finiteOrInf(b.sample.sampleSeq);
    if (seqDiff !== 0) return seqDiff;
    const elapsedDiff = finiteOrInf(a.sample.elapsedMs) - finiteOrInf(b.sample.elapsedMs);
    if (elapsedDiff !== 0) return elapsedDiff;
    return a.index - b.index;
  });

  const heading = `#### Runtime Samples (${indexed.length} retained / reported ${report.sampleCount}, dropped ${report.droppedSamples})`;
  if (indexed.length === 0) {
    return [heading, 'No runtime samples captured.'].join('\n');
  }

  const lines = [heading, SAMPLE_TABLE_HEADER, SAMPLE_TABLE_DIVIDER];
  for (const item of indexed) {
    lines.push(formatSampleRow(item.sample));
  }
  return lines.join('\n');
}

export function buildFullAdaptiveCaptureMarkdown(
  transitionMarkdown: string,
  report: AdaptiveCaptureReport | null,
): string {
  if (!report) return transitionMarkdown;
  return `${transitionMarkdown}\n\n${formatAdaptiveCaptureSamplesMarkdown(report)}`;
}
