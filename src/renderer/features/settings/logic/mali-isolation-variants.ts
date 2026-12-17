import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import { cloneGraphicsConfig, type GraphicsConfig } from './graphics-presets';
import type { DiagnosticFrameSampleEvent, ReactorGpuAuditBridge } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { QualityManagerStateSnapshot } from '../../../components/reactor/modules/reactor-quality-manager';
import type { AbortFrameReason, RuntimeProfilerSnapshot } from '../../../components/reactor/modules/reactor-runtime-profiler';
import type {
  MaliConfigDiffEntry, MaliDiagnosticSampleRecord, MaliDualConfigAudit, MaliExcludedFactorNote,
  MaliFailedStepDiagnostic, MaliInvalidEventBreakdown, MaliInvalidSampleReason, MaliIsolationReport,
  MaliPbrReadiness, MaliProfilerCounterDelta, MaliProfilerCounterValues, MaliStepFailurePhase,
  MaliStepKind, MaliStepMeasurement, MaliVariantDefinition, MaliVariantScreeningResult, RunMaliIsolationOptions,
} from './mali-isolation.types';
import { round2 } from './mali-isolation-stats';

export const FAILED_STEP_RETAINED_HEAD_CAP = 60;
export const FAILED_STEP_RETAINED_TAIL_CAP = 60;
export const FAILED_STEP_RETAINED_EVENT_CAP = FAILED_STEP_RETAINED_HEAD_CAP + FAILED_STEP_RETAINED_TAIL_CAP;

export const MALI_ISOLATION_VARIANTS: readonly MaliVariantDefinition[] = [
  { id: 'V1', label: 'targetDpr = 1.0', category: 'Resolution', parameterSummary: 'targetDpr: 1.0', isCoupled: false, coupledFactorNote: null, configPatch: { targetDpr: 1.0 }, isDprProbe: true },
  { id: 'V2', label: 'renderScale = 0.85', category: 'Resolution', parameterSummary: 'renderScale: 0.85', isCoupled: false, coupledFactorNote: null, configPatch: { renderScale: 0.85 } },
  { id: 'V3', label: 'renderScale = 0.75', category: 'Resolution', parameterSummary: 'renderScale: 0.75', isCoupled: false, coupledFactorNote: null, configPatch: { renderScale: 0.75 } },
  { id: 'V4', label: 'aoMode = off', category: 'PostFX / AO', parameterSummary: 'aoMode: off', isCoupled: false, coupledFactorNote: null, configPatch: { aoMode: 'off' } },
  { id: 'V5', label: 'shadowQuality = off', category: 'Shadows & Lighting', parameterSummary: 'shadowQuality: off', isCoupled: true, coupledFactorNote: 'Coupled: disables shadow map & PCF filtering and switches 5 studio lights from shadowed to standard shading.', configPatch: { shadowQuality: 'off' } },
  { id: 'V6', label: 'volumetricRays = false', category: 'Shader / Volumetrics', parameterSummary: 'volumetricRays: false', isCoupled: false, coupledFactorNote: null, configPatch: { volumetricRays: false } },
  { id: 'V7', label: 'bloomEnabled = false', category: 'PostFX / Bloom', parameterSummary: 'bloomEnabled: false', isCoupled: false, coupledFactorNote: null, configPatch: { bloomEnabled: false } },
  { id: 'V8', label: 'msaaSamples = 0', category: 'Antialiasing', parameterSummary: 'msaaSamples: 0', isCoupled: true, coupledFactorNote: 'Coupled (Single-Resolve MSAA): removes multisampled sceneMsaaTarget & fullscreen CopyShader resolve quad, moving depthBuffer onto composer RT1/RT2; FXAA remains off if fxaaEnabled is false.', configPatch: { msaaSamples: 0 } },
  { id: 'V9', label: 'dynamicPointLights = eco', category: 'Lighting', parameterSummary: 'dynamicPointLights: eco', isCoupled: true, coupledFactorNote: 'Coupled: hides RectAreaLight/chamber/rim/perimeter point lights and switches 5 studio lights to eco mode.', configPatch: { dynamicPointLights: 'eco' } },
  { id: 'V10', label: 'particleDensity = 25', category: 'Geometry / Particles', parameterSummary: 'particleDensity: 25', isCoupled: false, coupledFactorNote: null, configPatch: { particleDensity: 25 } },
  { id: 'V11', label: 'glslPlasmaShader = false', category: 'Core Shader', parameterSummary: 'glslPlasmaShader: false', isCoupled: true, coupledFactorNote: 'Coupled: disables custom core GLSL shaders, adjusts outer shell roughness/metalness, and disables coreSpillLight.', configPatch: { glslPlasmaShader: false } },
] as const;

export const MALI_EXCLUDED_FACTORS: readonly MaliExcludedFactorNote[] = [
  { factor: 'shockwavesEnabled', reason: 'Modifies energyWaveMat opacity scalar only while keeping the mesh draw call active; cannot isolate render-pass cost.' },
  { factor: 'sphericalHarmonics', reason: 'Zero runtime reads in src/renderer/components/reactor/**.' },
] as const;

export function buildMaliVariantConfig(savedConfig: GraphicsConfig, variant: MaliVariantDefinition): GraphicsConfig {
  return { ...cloneGraphicsConfig(savedConfig), ...variant.configPatch };
}

export function computeBaselineFingerprint(cfg: GraphicsConfig): string {
  const keys = Object.keys(cfg).sort() as Array<keyof GraphicsConfig>;
  return keys.map((k) => `${String(k)}=${JSON.stringify(cfg[k])}`).join('|');
}

export function computeDualConfigAudit(params: {
  savedPreset: string; savedConfig: GraphicsConfig; preRunEffectiveConfig: GraphicsConfig; qmSnapshot: QualityManagerStateSnapshot;
}): MaliDualConfigAudit {
  const saved = cloneGraphicsConfig(params.savedConfig);
  const effective = cloneGraphicsConfig(params.preRunEffectiveConfig);
  const diffs: MaliConfigDiffEntry[] = [];
  for (const field of Object.keys(saved) as Array<keyof GraphicsConfig>) {
    if (JSON.stringify(saved[field]) !== JSON.stringify(effective[field])) {
      diffs.push({ field, savedValue: saved[field], effectiveValue: effective[field] });
    }
  }
  const overrides = { ...params.qmSnapshot.adaptiveOverrides };
  const hasAdaptiveOverrideKeys = Object.values(overrides).some((v) => v !== undefined && v !== null);
  return {
    savedPreset: params.savedPreset, savedConfig: saved, preRunEffectiveConfig: effective,
    preRunAdaptiveOverrides: overrides, preRunAdaptiveStep: params.qmSnapshot.currentStep, preRunAdaptiveReason: params.qmSnapshot.activeReason,
    savedVsEffectiveDiffs: diffs, preRunAdaptiveDriftDetected: params.qmSnapshot.currentStep > 0 || hasAdaptiveOverrideKeys || diffs.length > 0,
    baselineFingerprint: computeBaselineFingerprint(saved),
  };
}

export function createEmptyDualConfigAudit(cfg: GraphicsConfig, preset: string): MaliDualConfigAudit {
  const safe = cloneGraphicsConfig(cfg);
  return {
    savedPreset: preset, savedConfig: safe, preRunEffectiveConfig: safe, preRunAdaptiveOverrides: {},
    preRunAdaptiveStep: 0, preRunAdaptiveReason: null, savedVsEffectiveDiffs: [], preRunAdaptiveDriftDetected: false, baselineFingerprint: '',
  };
}

export function buildMaliEnvironmentInfo(
  gpuBridge: ReactorGpuAuditBridge | null,
  initialMode: 'frame' | 'pass_diagnostic' | null,
  runtimeMode: 'frame' | null,
  configuredTargetFps: PerfTargetFps | null = null
) {
  const caps = gpuBridge?.capabilities;
  const disp = gpuBridge?.getDisplayRefreshState?.() ?? null;
  const raf = gpuBridge?.getObservedRafCadence?.() ?? null;
  return {
    gpuVendor: gpuBridge?.vendor ?? 'unavailable', gpuRenderer: gpuBridge?.renderer ?? 'unavailable',
    isWebGL2: Boolean(caps?.isWebGL2), isSoftwareGl: Boolean(caps?.isSoftwareGl),
    maxSamples: caps?.maxSamples ?? 0, maxTextureSize: caps?.maxTextureSize ?? 0, maxAnisotropy: caps?.maxAnisotropy ?? 0,
    supportsHalfFloatColorBuffer: Boolean(caps?.supportsHalfFloatColorBuffer), gpuTimerSupported: Boolean(caps?.supportsDisjointTimerQuery),
    initialGpuTimingMode: initialMode, runtimeGpuTimingModeDuringRun: runtimeMode,
    displayRefreshStatus: disp?.status ?? null, displayRefreshHz: disp?.hz ?? null, observedRafHz: raf?.hz ?? null,
    configuredTargetFps, userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
  };
}

export function createFailedPreflightReport(params: {
  schemaVersion: MaliIsolationReport['schemaVersion']; reportId: string; generatedAtIso: string; totalDurationMs: number;
  abortReason: string; gpuBridge: ReactorGpuAuditBridge | null; initialTimingMode: 'frame' | 'pass_diagnostic' | null;
  savedConfig: GraphicsConfig; savedPreset: string; configuredTargetFps?: PerfTargetFps | null;
}): MaliIsolationReport {
  return {
    schemaVersion: params.schemaVersion, reportId: params.reportId, generatedAtIso: params.generatedAtIso, totalDurationMs: params.totalDurationMs,
    runState: 'failed', outcomeStatus: 'aborted_or_failed', abortReason: params.abortReason,
    environment: buildMaliEnvironmentInfo(params.gpuBridge, params.initialTimingMode, null, params.configuredTargetFps ?? null),
    baselineAudit: createEmptyDualConfigAudit(params.savedConfig, params.savedPreset),
    excludedFactors: [...MALI_EXCLUDED_FACTORS], steps: [], screeningResults: [], confirmatoryCandidates: [],
    confirmatoryResults: [], rankedConfirmedBottlenecks: [], restorationStatus: 'PASS', restorationDurationMs: null,
    restorationSteps: [], restorationErrors: [], warnings: [params.abortReason], failedStep: null,
  };
}

export function createSkippedDprScreeningResult(params: {
  variant: MaliVariantDefinition; baselineTargetDpr: GraphicsConfig['targetDpr']; variantTargetDpr: GraphicsConfig['targetDpr'];
  prevBase: { stepId: string; effectiveDpr: number; drawingBufferWidth: number; drawingBufferHeight: number; p50FrameMs: number | null };
  variantEffectiveDpr: number; variantW: number; variantH: number; areaDeltaPercent: number;
}): MaliVariantScreeningResult {
  const { variant, prevBase } = params;
  return {
    variantId: variant.id, label: variant.label, category: variant.category, parameterSummary: variant.parameterSummary,
    isCoupled: variant.isCoupled, coupledFactorNote: variant.coupledFactorNote, status: 'SKIPPED', skipReason: 'effective_dpr_unchanged',
    dprProbeDetails: {
      baselineTargetDpr: params.baselineTargetDpr, variantTargetDpr: params.variantTargetDpr,
      baselineEffectiveDpr: prevBase.effectiveDpr, variantEffectiveDpr: params.variantEffectiveDpr,
      baselineDrawingBufferWidth: prevBase.drawingBufferWidth, baselineDrawingBufferHeight: prevBase.drawingBufferHeight,
      variantDrawingBufferWidth: params.variantW, variantDrawingBufferHeight: params.variantH, drawingBufferAreaDeltaPercent: params.areaDeltaPercent,
    },
    baselinePreStepId: prevBase.stepId, variantStepId: null, baselinePostStepId: null, baselinePreP50Ms: prevBase.p50FrameMs,
    baselinePostP50Ms: null, pairedBaselineP50Ms: null, variantP50Ms: null, deltaMedianMs: null, deltaPercent: null,
    fpsBeforeMedian: null, fpsAfterMedian: null, deltaFps: null, pairSpreadMs: null, noiseFloorMs: null, significanceThresholdMs: null,
    baselineDriftRatio: null, measurementReliable: false, unreliableReasons: ['effective_dpr_unchanged'], significantCandidate: false,
    cpuUpdateDeltaMs: null, cpuSubmitDeltaMs: null, unaccountedGapChangeMs: null, drawCallsDelta: null, memoryTargetInfo: null,
  };
}

export function createEmptyInvalidEventBreakdown(): MaliInvalidEventBreakdown {
  return {
    non_frame_gpu_timing_mode: 0, first_frame_no_prev: 0, non_positive_dt: 0, page_hidden: 0,
    scheduler_paused: 0, intentional_throttle: 0, invalid_sample_flag: 0, invalid_raw_interval: 0,
  };
}

export function classifyDiagnosticSampleEvent(ev: DiagnosticFrameSampleEvent): { valid: true } | { valid: false; reason: MaliInvalidSampleReason } {
  if (ev.gpuTimingMode !== 'frame') return { valid: false, reason: 'non_frame_gpu_timing_mode' };
  if (ev.activeRenderExclusionReason !== null) return { valid: false, reason: ev.activeRenderExclusionReason };
  if (ev.isRenderSampleValid !== true) return { valid: false, reason: 'invalid_sample_flag' };
  if (typeof ev.rawFrameIntervalMs !== 'number' || !Number.isFinite(ev.rawFrameIntervalMs) || ev.rawFrameIntervalMs <= 0) {
    return { valid: false, reason: 'invalid_raw_interval' };
  }
  return { valid: true };
}

export interface MaliSampleAccumulatorSnapshot {
  totalEventsObserved: number; validEventCount: number; invalidEventCount: number; invalidEventsByReason: MaliInvalidEventBreakdown;
  retainedEventCap: number; retainedEventCount: number; droppedRetainedEventCount: number; eventsTruncated: boolean;
  events: MaliDiagnosticSampleRecord[];
}

export interface MaliSampleAccumulator {
  record: (ev: DiagnosticFrameSampleEvent, receivePerfMs?: number) => { valid: boolean };
  snapshot: () => MaliSampleAccumulatorSnapshot;
}

export function createMaliSampleAccumulator(
  phaseStartPerfMs: number,
  headCap = FAILED_STEP_RETAINED_HEAD_CAP,
  tailCap = FAILED_STEP_RETAINED_TAIL_CAP
): MaliSampleAccumulator {
  let totalEventsObserved = 0, validEventCount = 0, invalidEventCount = 0;
  const invalidEventsByReason = createEmptyInvalidEventBreakdown();
  const head: MaliDiagnosticSampleRecord[] = [];
  const tail: MaliDiagnosticSampleRecord[] = [];
  const retainedCap = Math.max(0, headCap + tailCap);

  return {
    record(ev, receivePerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now()) {
      totalEventsObserved += 1;
      const cls = classifyDiagnosticSampleEvent(ev);
      if ('reason' in cls) { invalidEventCount += 1; invalidEventsByReason[cls.reason] += 1; }
      else validEventCount += 1;

      const rec: MaliDiagnosticSampleRecord = {
        seq: totalEventsObserved, relativeTimestampMs: Math.max(0, Math.round((receivePerfMs - phaseStartPerfMs) * 100) / 100),
        nowMs: ev.nowMs, gpuTimingMode: ev.gpuTimingMode, isRenderSampleValid: ev.isRenderSampleValid,
        activeRenderExclusionReason: ev.activeRenderExclusionReason, rawFrameIntervalMs: ev.rawFrameIntervalMs,
        boundedFrameIntervalMs: ev.boundedFrameIntervalMs, cpuUpdateMs: ev.cpuUpdateMs, cpuSubmitMs: ev.cpuSubmitMs, drawCalls: ev.drawCalls,
      };
      if (head.length < headCap) head.push(rec);
      else if (tailCap > 0) {
        if (tail.length >= tailCap) tail.shift();
        tail.push(rec);
      }
      return { valid: cls.valid };
    },
    snapshot() {
      const events = [...head, ...tail];
      const retainedEventCount = events.length;
      const droppedRetainedEventCount = Math.max(0, totalEventsObserved - retainedEventCount);
      return {
        totalEventsObserved, validEventCount, invalidEventCount, invalidEventsByReason: { ...invalidEventsByReason },
        retainedEventCap: retainedCap, retainedEventCount, droppedRetainedEventCount, eventsTruncated: droppedRetainedEventCount > 0, events,
      };
    },
  };
}

export function toMaliProfilerCounterValues(snap: RuntimeProfilerSnapshot | null): MaliProfilerCounterValues | null {
  if (!snap) return null;
  const dc = snap.diagnosticCounters;
  return {
    counterEpoch: dc ? dc.counterEpoch : null,
    allRawIntervalCount: snap.allRawIntervalCount, allLongStallCount: snap.allLongStallCount,
    hiddenIntervalCount: snap.hiddenIntervalCount, droppedIntervalCount: snap.droppedIntervalCount,
    throttledIntervalCount: snap.throttledIntervalCount, rawFrameIntervalCount: snap.rawFrameIntervalCount,
    activeLongStallCount: snap.activeLongStallCount,
    notifyHiddenPeriodCount: dc ? dc.notifyHiddenPeriodCount : null,
    notifySchedulerPausedCount: dc ? dc.notifySchedulerPausedCount : null,
    notifyPacerThrottledCount: dc ? dc.notifyPacerThrottledCount : null,
    abortMeasuredFrameTotal: dc ? dc.abortMeasuredFrameTotal : null,
    abortMeasuredFrameByReason: dc ? { ...dc.abortMeasuredFrameByReason } : null,
    contextLostEventCount: dc ? dc.contextLostEventCount : null,
  };
}

const ABORT_REASONS: readonly AbortFrameReason[] = ['scheduler_paused', 'page_hidden', 'context_lost', 'render_error'];

export function computeMaliProfilerCounterDelta(
  beforeSnap: RuntimeProfilerSnapshot | null,
  afterSnap: RuntimeProfilerSnapshot | null
): MaliProfilerCounterDelta {
  const before = toMaliProfilerCounterValues(beforeSnap);
  const after = toMaliProfilerCounterValues(afterSnap);
  if (!before || !after) return { deltaValid: false, invalidationReason: 'missing_snapshot', before, after, delta: null };
  if (
    before.counterEpoch === null || after.counterEpoch === null ||
    before.notifyHiddenPeriodCount === null || after.notifyHiddenPeriodCount === null ||
    before.notifySchedulerPausedCount === null || after.notifySchedulerPausedCount === null ||
    before.notifyPacerThrottledCount === null || after.notifyPacerThrottledCount === null ||
    before.abortMeasuredFrameTotal === null || after.abortMeasuredFrameTotal === null ||
    !before.abortMeasuredFrameByReason || !after.abortMeasuredFrameByReason ||
    before.contextLostEventCount === null || after.contextLostEventCount === null
  ) {
    return { deltaValid: false, invalidationReason: 'missing_diagnostic_counters', before, after, delta: null };
  }
  if (before.counterEpoch !== after.counterEpoch) {
    return { deltaValid: false, invalidationReason: 'counter_epoch_mismatch', before, after, delta: null };
  }

  const byReason = {} as Record<AbortFrameReason, number>;
  for (const r of ABORT_REASONS) byReason[r] = after.abortMeasuredFrameByReason[r] - before.abortMeasuredFrameByReason[r];

  const delta: MaliProfilerCounterValues = {
    counterEpoch: after.counterEpoch,
    allRawIntervalCount: after.allRawIntervalCount - before.allRawIntervalCount,
    allLongStallCount: after.allLongStallCount - before.allLongStallCount,
    hiddenIntervalCount: after.hiddenIntervalCount - before.hiddenIntervalCount,
    droppedIntervalCount: after.droppedIntervalCount - before.droppedIntervalCount,
    throttledIntervalCount: after.throttledIntervalCount - before.throttledIntervalCount,
    rawFrameIntervalCount: after.rawFrameIntervalCount - before.rawFrameIntervalCount,
    activeLongStallCount: after.activeLongStallCount - before.activeLongStallCount,
    notifyHiddenPeriodCount: after.notifyHiddenPeriodCount - before.notifyHiddenPeriodCount,
    notifySchedulerPausedCount: after.notifySchedulerPausedCount - before.notifySchedulerPausedCount,
    notifyPacerThrottledCount: after.notifyPacerThrottledCount - before.notifyPacerThrottledCount,
    abortMeasuredFrameTotal: after.abortMeasuredFrameTotal - before.abortMeasuredFrameTotal,
    abortMeasuredFrameByReason: byReason,
    contextLostEventCount: after.contextLostEventCount - before.contextLostEventCount,
  };
  const nums = [
    delta.allRawIntervalCount, delta.allLongStallCount, delta.hiddenIntervalCount, delta.droppedIntervalCount,
    delta.throttledIntervalCount, delta.rawFrameIntervalCount, delta.activeLongStallCount,
    delta.notifyHiddenPeriodCount!, delta.notifySchedulerPausedCount!, delta.notifyPacerThrottledCount!,
    delta.abortMeasuredFrameTotal!, delta.contextLostEventCount!, ...ABORT_REASONS.map((r) => byReason[r]),
  ];
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
    return { deltaValid: false, invalidationReason: 'negative_counter_delta', before, after, delta: null };
  }
  return { deltaValid: true, invalidationReason: null, before, after, delta };
}

function formatCounterDeltaLine(label: string, d: MaliProfilerCounterDelta): string {
  if (!d.deltaValid || !d.delta) {
    return `- ${label}: invalid (${d.invalidationReason ?? 'unknown'}; beforeEpoch=${d.before?.counterEpoch ?? 'null'}, afterEpoch=${d.after?.counterEpoch ?? 'null'})`;
  }
  const v = d.delta;
  const br = v.abortMeasuredFrameByReason!;
  return (
    `- ${label}: abortMeasuredFrame=${v.abortMeasuredFrameTotal} ` +
    `(paused=${br.scheduler_paused}, hidden=${br.page_hidden}, ctxLost=${br.context_lost}, renderErr=${br.render_error}), ` +
    `contextLostEvents=${v.contextLostEventCount}, notify(hidden=${v.notifyHiddenPeriodCount}, paused=${v.notifySchedulerPausedCount}, throttled=${v.notifyPacerThrottledCount}), ` +
    `intervals(raw=${v.rawFrameIntervalCount}, dropped=${v.droppedIntervalCount}, hidden=${v.hiddenIntervalCount}, throttled=${v.throttledIntervalCount})`
  );
}

function formatEventLine(ev: MaliDiagnosticSampleRecord): string {
  return (
    `- #${ev.seq} +${ev.relativeTimestampMs}ms | mode=${ev.gpuTimingMode} | valid=${ev.isRenderSampleValid} | ` +
    `excl=${ev.activeRenderExclusionReason ?? 'none'} | raw=${ev.rawFrameIntervalMs ?? 'null'}ms | ` +
    `cpuU=${ev.cpuUpdateMs ?? 'null'}ms | cpuS=${ev.cpuSubmitMs ?? 'null'}ms | draws=${ev.drawCalls}`
  );
}

function formatFailedStepMarkdown(fs: MaliFailedStepDiagnostic): string[] {
  const nonZeroInvalid = (Object.entries(fs.invalidEventsByReason) as Array<[MaliInvalidSampleReason, number]>)
    .filter(([, count]) => count > 0).map(([reason, count]) => `${reason}=${count}`).join(', ') || 'none';
  const lines: string[] = [
    '', '## Failed Step Diagnostics',
    `- Step: ${fs.stepId} (${fs.kind}${fs.variantId ? `, variant=${fs.variantId}` : ''}) — ${fs.label}`,
    `- Failure Phase: ${fs.failurePhase} | Error: ${fs.errorMessage}`,
    `- Timings: step=${fs.stepElapsedMs} ms, configApply=${fs.configApplyDurationMs ?? 'null'} ms, dprProbe=${fs.dprProbeDurationMs ?? 'null'} ms, pbrWait=${fs.pbrWaitDurationMs ?? 'null'} ms (readiness=${fs.textureReadiness ?? 'null'}), warmup=${fs.actualWarmupElapsedMs ?? 'null'} ms, measurement=${fs.actualMeasurementElapsedMs ?? 'null'} ms`,
    `- Warm-up Target vs Actual: requested=${fs.requestedWarmupFrames} frames / ${fs.requestedWarmupMs} ms (frameTimeout=${fs.frameTimeoutMs} ms), validCollected=${fs.validEventCount}, actualElapsed=${fs.actualWarmupElapsedMs ?? 'null'} ms`,
    `- Events: observed=${fs.totalEventsObserved}, valid=${fs.validEventCount}, invalid=${fs.invalidEventCount} [${nonZeroInvalid}]`,
    formatCounterDeltaLine('Phase Profiler Counters', fs.phaseProfilerCounters),
    formatCounterDeltaLine('Step Profiler Counters', fs.stepProfilerCounters),
  ];
  const evs = fs.events;
  lines.push(`- Retained Events (${fs.retainedEventCount}/${fs.totalEventsObserved}, cap=${fs.retainedEventCap}; complete retained array exported in JSON):`);
  if (evs.length === 0) {
    lines.push('  (no events recorded)');
  } else if (evs.length <= 20) {
    for (const ev of evs) lines.push(`  ${formatEventLine(ev)}`);
  } else {
    for (const ev of evs.slice(0, 10)) lines.push(`  ${formatEventLine(ev)}`);
    lines.push(`  - ... (${evs.length - 20} retained events omitted in Markdown; ${fs.droppedRetainedEventCount} middle events truncated; full ${evs.length}-record array in JSON) ...`);
    for (const ev of evs.slice(-10)) lines.push(`  ${formatEventLine(ev)}`);
  }
  return lines;
}

export function formatMaliReportMarkdown(report: MaliIsolationReport): string {
  const restDurationText = typeof report.restorationDurationMs === 'number' ? ` (${report.restorationDurationMs} ms)` : '';
  const lines: string[] = [
    `# ARC-100 Mali-G57 Bottleneck Isolation Report (${report.schemaVersion})`,
    `- Report ID: ${report.reportId} | Generated: ${report.generatedAtIso}`,
    `- Run State: ${report.runState} (${report.outcomeStatus}) | Restoration: ${report.restorationStatus}${restDurationText}`,
    `- GPU: ${report.environment.gpuRenderer} (WebGL2=${report.environment.isWebGL2}, maxSamples=${report.environment.maxSamples}, timer=${report.environment.gpuTimerSupported}) | Target FPS: ${report.environment.configuredTargetFps ?? 'unknown'}`,
    `- Baseline Preset: ${report.baselineAudit.savedPreset} (adaptiveDrift=${report.baselineAudit.preRunAdaptiveDriftDetected})`,
  ];
  if (report.abortReason) lines.push(`- Abort Reason: ${report.abortReason}`);
  if (report.failedStep) lines.push(...formatFailedStepMarkdown(report.failedStep));
  lines.push('', '## Confirmed Bottlenecks');
  if (report.rankedConfirmedBottlenecks.length === 0) {
    lines.push('No statistically confirmed bottleneck exceeding noise floor.');
  } else {
    for (const item of report.rankedConfirmedBottlenecks) {
      lines.push(
        `${item.rank}. ${item.variantId} (${item.label}): avg delta=${item.averagedConfirmedDeltaMs ?? 'null'} ms ` +
        `[screen=${item.screeningDeltaMedianMs ?? 'null'} ms (${item.screeningDeltaPercent ?? 'null'}%), ` +
        `confirm=${item.confirmatoryDeltaMedianMs ?? 'null'} ms (${item.confirmatoryDeltaPercent ?? 'null'}%)]` +
        (item.isCoupled && item.coupledFactorNote ? ` — ${item.coupledFactorNote}` : '')
      );
    }
  }
  lines.push('', '## Screening Results (B -> V -> B)');
  for (const r of report.screeningResults) {
    lines.push(
      `- ${r.variantId} ${r.label}: status=${r.status}, baseP50=${r.pairedBaselineP50Ms ?? 'null'} ms, ` +
      `varP50=${r.variantP50Ms ?? 'null'} ms, delta=${r.deltaMedianMs ?? 'null'} ms (${r.deltaPercent ?? 'null'}%), ` +
      `threshold=${r.significanceThresholdMs ?? 'null'} ms${r.skipReason ? ` (${r.skipReason})` : ''}`
    );
  }
  return lines.join('\n');
}

export interface MaliStepDiagContext {
  stepId: string; kind: MaliStepKind; variantId: MaliStepMeasurement['variantId']; label: string; isB0: boolean;
  stepStartMs: number; stepStartSnap: RuntimeProfilerSnapshot | null; phase: MaliStepFailurePhase;
  phaseStartSnap: RuntimeProfilerSnapshot | null; configApplyDurationMs: number | null; dprProbeDurationMs: number | null;
  pbrWaitDurationMs: number | null; textureReadiness: MaliPbrReadiness | null;
  actualWarmupElapsedMs: number | null; actualMeasurementElapsedMs: number | null; activeAccumulator: MaliSampleAccumulator | null;
}

export function buildFailedStepDiagnostic(
  ctx: MaliStepDiagContext, err: unknown, gpuBridge: ReactorGpuAuditBridge,
  opts: Required<Omit<RunMaliIsolationOptions, 'variantIds'>>
): MaliFailedStepDiagnostic | null {
  try {
    const endSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const accSnap = ctx.activeAccumulator?.snapshot() ?? createMaliSampleAccumulator(ctx.stepStartMs).snapshot();
    return {
      stepId: ctx.stepId, kind: ctx.kind, variantId: ctx.variantId, label: ctx.label, failurePhase: ctx.phase,
      errorMessage: String((err as any)?.message || err),
      requestedWarmupFrames: ctx.isB0 ? opts.b0WarmupMinFrames : opts.stepWarmupMinFrames,
      requestedWarmupMs: ctx.isB0 ? opts.b0WarmupMinMs : opts.stepWarmupMinMs,
      frameTimeoutMs: opts.frameTimeoutMs, actualWarmupElapsedMs: ctx.actualWarmupElapsedMs,
      actualMeasurementElapsedMs: ctx.actualMeasurementElapsedMs, stepElapsedMs: Math.max(0, round2(performance.now() - ctx.stepStartMs) ?? 0),
      configApplyDurationMs: ctx.configApplyDurationMs, dprProbeDurationMs: ctx.dprProbeDurationMs,
      pbrWaitDurationMs: ctx.pbrWaitDurationMs, textureReadiness: ctx.textureReadiness, ...accSnap,
      phaseProfilerCounters: computeMaliProfilerCounterDelta(ctx.phaseStartSnap, endSnap),
      stepProfilerCounters: computeMaliProfilerCounterDelta(ctx.stepStartSnap, endSnap),
    };
  } catch { return null; }
}

