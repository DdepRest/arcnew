import {
  cloneGraphicsConfig,
  type GraphicsConfig,
} from '../../../features/settings/logic/graphics-presets';
import { createAdaptiveTelemetryCollector } from './reactor-benchmark-adaptive-telemetry';
import { configsEqual } from './reactor-benchmark-guards';
import { summarizeNumbers } from './reactor-benchmark-report';
import type {
  BenchmarkAdaptiveTransition,
  BenchmarkCancelReason,
  BenchmarkFrameRunResult,
  BenchmarkPassDiagnosticCasePlan,
  BenchmarkPassDiagnosticRunResult,
  BenchmarkPassTimingSummary,
  BenchmarkReadinessResult,
  BenchmarkRunnerDeps,
} from './reactor-benchmark.types';
import type { IntentionalThrottleReason } from './reactor-quality-manager.types';

export interface BenchmarkStepRuntime {
  deps: BenchmarkRunnerDeps;
  signal: AbortSignal;
  nowMs: () => number;
  waitMs: (ms: number, signal?: AbortSignal) => Promise<void>;
  waitControlled: (durationMs: number) => Promise<void>;
  pollGuards: () => void;
  publishProgress: (stepId: string | null, stepLabel: string | null) => void;
  onStepCompleted: () => void;
  getActiveCancelReason: () => BenchmarkCancelReason | null;
  resetStepScheduleDrift: () => void;
  hadStepScheduleDrift: () => boolean;
  readinessTimeoutMs: number;
  gpuDrainTimeoutMs: number;
}

export async function drainInFlightGpuQueries(rt: BenchmarkStepRuntime): Promise<boolean> {
  const deadline = rt.nowMs() + rt.gpuDrainTimeoutMs;
  while (rt.deps.profiler.getInFlightQueryCount() > 0 && rt.nowMs() < deadline) {
    rt.deps.profiler.pollGpuQueries(rt.nowMs());
    if (rt.deps.profiler.getInFlightQueryCount() === 0) return false;
    await rt.waitMs(Math.min(16, Math.max(1, deadline - rt.nowMs())), rt.signal);
    if (rt.signal.aborted) break;
  }
  rt.deps.profiler.pollGpuQueries(rt.nowMs());
  return rt.deps.profiler.getInFlightQueryCount() > 0;
}

export async function applyConfigAndAwaitReadiness(
  rt: BenchmarkStepRuntime,
  targetConfig: GraphicsConfig
): Promise<BenchmarkReadinessResult> {
  rt.deps.setBenchmarkAutoAdjustOverride(false);
  const beforePmremSeq = rt.deps.qualityManager.getLastPmremApplyReport()?.applySeq ?? 0;
  const t0 = rt.nowMs();
  rt.deps.qualityManager.setBenchmarkBaseConfig(targetConfig, { adaptiveWarmupMs: 0 });
  const configApplySyncMs = Number(Math.max(0, rt.nowMs() - t0).toFixed(3));

  const afterPmrem = rt.deps.qualityManager.getLastPmremApplyReport();
  const pmremAppliedThisStep = afterPmrem !== null && afterPmrem.applySeq > beforePmremSeq;
  const effectiveAfterApply = rt.deps.qualityManager.getEffectiveConfig();
  const targetTier = rt.deps.textureRegistry.mapRequestedResolutionToTier(effectiveAfterApply.textureResolution);

  const texRes = await rt.deps.textureRegistry.whenTierReady(targetTier, {
    timeoutMs: rt.readinessTimeoutMs,
    signal: rt.signal,
  });
  rt.pollGuards();

  const pmremTextureBound = rt.deps.qualityManager.isEnvironmentTextureBound();
  const pmremQualityApplied = rt.deps.qualityManager.getEnvironmentQuality();
  const ready = texRes.status === 'ready' && pmremTextureBound;
  let failureReason: string | null = null;
  if (texRes.status !== 'ready') failureReason = `Texture tier ${targetTier} readiness status: ${texRes.status}`;
  else if (!pmremTextureBound) failureReason = 'PMREM environment texture is not bound to scene.environment';

  return {
    configApplySyncMs,
    pmremAppliedThisStep,
    pmremApplyMs: pmremAppliedThisStep ? Number(afterPmrem.applyMs.toFixed(3)) : null,
    pmremGenerationMs: pmremAppliedThisStep ? Number(afterPmrem.generationMs.toFixed(3)) : null,
    pmremCacheHit: pmremAppliedThisStep ? afterPmrem.cacheHit : null,
    pmremQualityApplied,
    pmremTextureBound,
    textureTargetTier: targetTier,
    textureAppliedTier: texRes.appliedTier,
    textureStatus: texRes.status,
    textureWaitMs: Number(texRes.waitedMs.toFixed(3)),
    ready,
    failureReason,
  };
}

export async function executeFrameStep(
  rt: BenchmarkStepRuntime,
  params: {
    id: string;
    label: string;
    phase: 'ab' | 'ofat';
    factor?: BenchmarkFrameRunResult['factor'];
    requestedValue?: BenchmarkFrameRunResult['requestedValue'];
    targetConfig: GraphicsConfig;
    autoAdjustForMeasure: boolean;
    warmupMs: number;
    measureMs: number;
  }
): Promise<BenchmarkFrameRunResult> {
  rt.publishProgress(params.id, params.label);
  rt.resetStepScheduleDrift();
  rt.deps.profiler.setGpuTimingMode('frame');
  rt.deps.profiler.setGpuQueryIssuancePaused(false);

  // PHASE 1: Baseline/candidate config & resource readiness (adaptive OFF)
  const readiness = await applyConfigAndAwaitReadiness(rt, params.targetConfig);
  const effectiveAfterReadiness = rt.deps.qualityManager.getEffectiveConfig();

  // PHASE 2: Post-readiness reset & complete warmup (adaptive OFF)
  rt.deps.qualityManager.resetBenchmarkAdaptiveLadder(0);
  rt.deps.profiler.reset();
  rt.deps.setBenchmarkAutoAdjustOverride(false);
  await rt.waitControlled(params.warmupMs);

  const warmupStepConfirmedZero = rt.deps.qualityManager.getDegradationStep() === 0;
  const warmupOverridesConfirmedEmpty = Object.keys(rt.deps.qualityManager.getAdaptiveOverrides()).length === 0;
  const effectiveConfigAtStart = rt.deps.qualityManager.getEffectiveConfig();
  const warmupConfigUnchanged = configsEqual(effectiveAfterReadiness, effectiveConfigAtStart);

  // PHASE 3: Measurement window [measureStartMs, measureEndMs]
  const frameIntervals: number[] = [];
  const cpuUpdates: number[] = [];
  const cpuSubmits: number[] = [];
  const gpuTimes: number[] = [];
  const callsList: number[] = [];
  const trisList: number[] = [];
  const geoList: number[] = [];
  const texList: number[] = [];
  const adaptiveTransitions: BenchmarkAdaptiveTransition[] = [];
  const throttleReasonsSet = new Set<IntentionalThrottleReason>();
  let gpuDisjointCount = 0;
  let gpuInvalidResultCount = 0;
  let warmupExcludedGpuQueries = 0;
  let postWindowExcludedGpuQueries = 0;
  let throttledDuringMeasure = false;
  let lastObservedStep = rt.deps.qualityManager.getDegradationStep();

  const measureStartMs = rt.nowMs();
  const scheduledMeasureEndMs = measureStartMs + params.measureMs;
  let measureEndMs: number | null = null;
  rt.deps.qualityManager.resetBenchmarkAdaptiveLadder(0);
  const telemetryCollector = createAdaptiveTelemetryCollector(rt.deps, measureStartMs, rt.nowMs);
  rt.deps.setBenchmarkAutoAdjustOverride(params.autoAdjustForMeasure);

  const checkThrottle = () => {
    const env = rt.deps.getScheduleEnvironment();
    const sub58 = (env.effectiveTargetFps !== null && env.effectiveTargetFps < 58) || env.budgetTargetFps < 58;
    if (env.intentionalThrottleReason !== 'none' || sub58) {
      throttledDuringMeasure = true;
      throttleReasonsSet.add(env.intentionalThrottleReason);
    }
  };

  let adaptiveEndState: ReturnType<typeof telemetryCollector.finish> | null = null;
  let gpuDrainTimedOut = false;
  try {
    if (!rt.signal.aborted) {
      checkThrottle();
      rt.deps.profiler.setSampleObservers({
        onFrameSample: (ev) => {
          if (measureEndMs !== null) return;
          if (ev.frameIntervalMs !== null) frameIntervals.push(ev.frameIntervalMs);
          cpuUpdates.push(ev.cpuUpdateMs);
          cpuSubmits.push(ev.cpuSubmitMs);
          callsList.push(ev.rendererInfo.calls);
          trisList.push(ev.rendererInfo.triangles);
          geoList.push(ev.rendererInfo.geometries);
          texList.push(ev.rendererInfo.textures);
          checkThrottle();
          const curStep = rt.deps.qualityManager.getDegradationStep();
          if (curStep !== lastObservedStep) {
            lastObservedStep = curStep;
            const eff = rt.deps.qualityManager.getEffectiveConfigRef();
            const bn = rt.deps.qualityManager.getBottleneckState();
            adaptiveTransitions.push({
              atOffsetMs: Math.max(0, rt.nowMs() - measureStartMs),
              step: curStep,
              bottleneck: bn.kind,
              headroomConfirmed: bn.headroomConfirmed,
              activeReason: rt.deps.qualityManager.getQualityManagerSnapshot().activeReason,
              effectiveRenderScale: eff.renderScale,
              effectiveMsaaSamples: eff.msaaSamples,
              effectiveAoMode: eff.aoMode,
              effectiveShadowQuality: eff.shadowQuality,
            });
          }
        },
        onGpuQueryResolved: (ev) => {
          if (ev.mode !== 'frame') return;
          if (ev.issuedAtMs < measureStartMs) { warmupExcludedGpuQueries += 1; return; }
          const upperBoundMs = measureEndMs ?? scheduledMeasureEndMs;
          if (ev.issuedAtMs > upperBoundMs) { postWindowExcludedGpuQueries += 1; return; }
          if (ev.valid && ev.durationMs !== null) gpuTimes.push(ev.durationMs);
          else if (ev.invalidReason === 'disjoint') gpuDisjointCount += 1;
          else gpuInvalidResultCount += 1;
        },
      });
      await rt.waitControlled(params.measureMs);
    }

    measureEndMs = Math.min(rt.nowMs(), scheduledMeasureEndMs);
    rt.deps.profiler.setGpuQueryIssuancePaused(true);
    gpuDrainTimedOut = await drainInFlightGpuQueries(rt);
  } finally {
    const endMs = measureEndMs ?? Math.min(rt.nowMs(), scheduledMeasureEndMs);
    adaptiveEndState = telemetryCollector.finish(endMs);
    rt.deps.profiler.setSampleObservers(null);
    rt.deps.profiler.setGpuQueryIssuancePaused(false);
    rt.deps.setBenchmarkAutoAdjustOverride(false);
  }

  const frameIntervalSummary = summarizeNumbers(frameIntervals, 'no_frame_interval_samples');
  const gpuTimerSupported = rt.deps.profiler.gpuTimerSupported;
  const gpuMissing = !gpuTimerSupported
    ? 'gpu_timer_unsupported'
    : gpuDisjointCount > 0 && gpuTimes.length === 0
      ? 'gpu_disjoint'
      : 'no_gpu_samples_in_window';
  const achievedAppFps = frameIntervalSummary.avg && frameIntervalSummary.avg > 0.1
    ? Number((1000 / frameIntervalSummary.avg).toFixed(2))
    : null;

  let validity: BenchmarkFrameRunResult['validity'] = 'valid';
  let invalidReason: string | null = null;
  if (rt.signal.aborted) { validity = 'cancelled'; invalidReason = rt.getActiveCancelReason() ?? 'cancelled'; }
  else if (!readiness.ready) { validity = 'invalid_readiness_timeout'; invalidReason = readiness.failureReason; }
  else if (rt.hadStepScheduleDrift()) { validity = 'invalid_schedule_drift'; invalidReason = 'Schedule environment drifted during measurement'; }
  else if (throttledDuringMeasure) { validity = 'invalid_throttled'; invalidReason = `Intentional throttle or target FPS < 58 (${Array.from(throttleReasonsSet).join(', ')})`; }
  else if (frameIntervalSummary.sampleCount === 0) { validity = 'invalid_no_samples'; invalidReason = 'No frame interval samples collected'; }

  rt.onStepCompleted();
  return {
    id: params.id,
    label: params.label,
    phase: params.phase,
    factor: params.factor,
    requestedValue: params.requestedValue,
    autoAdjustGraphics: params.autoAdjustForMeasure,
    requestedConfig: cloneGraphicsConfig(params.targetConfig),
    effectiveConfigAtStart,
    effectiveConfigAtEnd: rt.deps.qualityManager.getEffectiveConfig(),
    validity,
    invalidReason,
    warmupMs: params.warmupMs,
    measureMs: params.measureMs,
    actualMeasureMs: Number(Math.max(0, measureEndMs - measureStartMs).toFixed(2)),
    readiness,
    achievedAppFps,
    fpsMissingReason: achievedAppFps === null ? 'no_frame_interval_samples' : null,
    frameIntervalMs: frameIntervalSummary,
    cpuUpdateMs: summarizeNumbers(cpuUpdates, 'no_cpu_samples'),
    cpuSubmitMs: summarizeNumbers(cpuSubmits, 'no_cpu_samples'),
    gpuTimeMs: summarizeNumbers(gpuTimes, gpuMissing),
    gpuTimerSupported,
    gpuDisjointCount,
    gpuInvalidResultCount,
    warmupExcludedGpuQueries,
    postWindowExcludedGpuQueries,
    gpuDrainTimedOut,
    rendererInfoAvg: {
      calls: summarizeNumbers(callsList).avg,
      triangles: summarizeNumbers(trisList).avg,
      geometries: summarizeNumbers(geoList).avg,
      textures: summarizeNumbers(texList).avg,
    },
    estimatedResourceMemoryBytes: rt.deps.profiler.getSnapshot(rt.nowMs()).estimatedResourceMemoryBytes,
    adaptiveTransitions,
    finalDegradationStep: rt.deps.qualityManager.getDegradationStep(),
    finalAdaptiveOverrides: rt.deps.qualityManager.getAdaptiveOverrides(),
    warmupStepConfirmedZero,
    warmupOverridesConfirmedEmpty,
    warmupConfigUnchanged,
    throttledDuringMeasure,
    throttleReasonsObserved: Array.from(throttleReasonsSet),
    adaptiveSnapshotAtStart: telemetryCollector.getStartSnapshot(),
    adaptiveSnapshotAtEnd: adaptiveEndState?.endSnapshot,
    adaptiveTelemetryEvents: adaptiveEndState?.events ?? telemetryCollector.getEvents(),
  };
}

export async function executePassDiagnosticStep(
  rt: BenchmarkStepRuntime,
  plan: BenchmarkPassDiagnosticCasePlan,
  warmupMs: number,
  measureMs: number
): Promise<BenchmarkPassDiagnosticRunResult> {
  rt.publishProgress(plan.id, plan.label);
  rt.resetStepScheduleDrift();
  const readiness = await applyConfigAndAwaitReadiness(rt, plan.config);
  const effectiveConfig = rt.deps.qualityManager.getEffectiveConfig();
  const enabledPassLabels = rt.deps.getEnabledPassLabels();

  rt.deps.profiler.setGpuQueryIssuancePaused(false);
  rt.deps.profiler.setGpuTimingMode('pass_diagnostic');
  await rt.waitControlled(warmupMs);

  const perPassSamples = new Map<string, number[]>();
  for (const lbl of enabledPassLabels) perPassSamples.set(lbl, []);
  let gpuDisjointCount = 0;
  let gpuInvalidResultCount = 0;
  let warmupExcludedGpuQueries = 0;
  let postWindowExcludedGpuQueries = 0;

  const measureStartMs = rt.nowMs();
  const scheduledMeasureEndMs = measureStartMs + measureMs;
  let measureEndMs: number | null = null;
  if (!rt.signal.aborted) {
    rt.deps.profiler.setSampleObservers({
      onGpuQueryResolved: (ev) => {
        if (ev.mode !== 'pass_diagnostic' || ev.passLabel === null) return;
        if (ev.issuedAtMs < measureStartMs) { warmupExcludedGpuQueries += 1; return; }
        const upperBoundMs = measureEndMs ?? scheduledMeasureEndMs;
        if (ev.issuedAtMs > upperBoundMs) { postWindowExcludedGpuQueries += 1; return; }
        if (ev.valid && ev.durationMs !== null) {
          const arr = perPassSamples.get(ev.passLabel) ?? [];
          arr.push(ev.durationMs);
          perPassSamples.set(ev.passLabel, arr);
        } else if (ev.invalidReason === 'disjoint') {
          gpuDisjointCount += 1;
        } else {
          gpuInvalidResultCount += 1;
        }
      },
    });
    await rt.waitControlled(measureMs);
  }

  measureEndMs = Math.min(rt.nowMs(), scheduledMeasureEndMs);
  rt.deps.profiler.setGpuQueryIssuancePaused(true);
  const gpuDrainTimedOut = await drainInFlightGpuQueries(rt);
  rt.deps.profiler.setSampleObservers(null);
  rt.deps.profiler.setGpuQueryIssuancePaused(false);
  rt.deps.profiler.setGpuTimingMode('frame');

  const gpuTimerSupported = rt.deps.profiler.gpuTimerSupported;
  const allLabels = Array.from(new Set([...enabledPassLabels, ...Array.from(perPassSamples.keys())]));
  const passes: BenchmarkPassTimingSummary[] = allLabels.map((passLabel) => {
    const samples = perPassSamples.get(passLabel) ?? [];
    const missing = !gpuTimerSupported
      ? 'gpu_timer_unsupported'
      : gpuDisjointCount > 0 && samples.length === 0
        ? 'gpu_disjoint'
        : 'no_pass_samples_in_window';
    const s = summarizeNumbers(samples, missing);
    return { passLabel, avgMs: s.avg, minMs: s.min, maxMs: s.max, p95Ms: s.p95, sampleCount: s.sampleCount, missingReason: s.missingReason };
  });

  let validity: BenchmarkPassDiagnosticRunResult['validity'] = 'valid';
  let invalidReason: string | null = null;
  if (rt.signal.aborted) { validity = 'cancelled'; invalidReason = rt.getActiveCancelReason() ?? 'cancelled'; }
  else if (!readiness.ready) { validity = 'invalid_readiness_timeout'; invalidReason = readiness.failureReason; }
  else if (rt.hadStepScheduleDrift()) { validity = 'invalid_schedule_drift'; invalidReason = 'Schedule drift during pass diagnostic'; }
  else if (!gpuTimerSupported) { validity = 'invalid_no_samples'; invalidReason = 'EXT_disjoint_timer_query_webgl2 unsupported'; }

  rt.onStepCompleted();
  return {
    id: plan.id,
    label: plan.label,
    sourceCaseId: plan.sourceCaseId,
    requestedConfig: cloneGraphicsConfig(plan.config),
    effectiveConfig,
    validity,
    invalidReason,
    warmupMs,
    measureMs,
    actualMeasureMs: Number(Math.max(0, measureEndMs - measureStartMs).toFixed(2)),
    readiness,
    enabledPassLabels,
    passes,
    gpuTimerSupported,
    gpuDisjointCount,
    gpuInvalidResultCount,
    warmupExcludedGpuQueries,
    postWindowExcludedGpuQueries,
    gpuDrainTimedOut,
  };
}
