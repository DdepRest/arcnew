import { evaluateTimerlessRecoveryEligibility } from './reactor-adaptive-headroom';
import { resolveAutoDprCap } from './reactor-postfx-shaders';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { AdaptiveTelemetryObserverEvent } from './reactor-quality-manager.types';
import type { RuntimeProfilerSnapshot } from './reactor-runtime-profiler';
import type {
  AdaptiveDprSnapshot,
  AdaptiveProfilerSnapshot,
  AdaptiveStepBoundarySnapshot,
  BenchmarkAdaptiveTelemetryEvent,
  BenchmarkScheduleEnvironmentSnapshot,
  TimerlessRecoveryStatus,
} from './reactor-benchmark-telemetry.types';
import type { BenchmarkRunnerDeps } from './reactor-benchmark.types';

const PROFILER_P95_MIN_SAMPLES = 120;

function finitePositiveOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteNonNegativeOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readWindowDevicePixelRatio(): number | null {
  if (typeof window === 'undefined') return null;
  return finitePositiveOrNull(window.devicePixelRatio);
}

export function computeAdaptiveDprSnapshot(params: {
  targetDpr: 'auto' | number;
  devicePixelRatio: number | null;
  renderScale: number;
  capabilities: GpuCapabilities;
  headroomConfirmed: boolean;
  effectiveDpr: number | null;
  drawingBufferSize: { width: number; height: number } | null;
}): AdaptiveDprSnapshot {
  const safeDpr = finitePositiveOrNull(params.devicePixelRatio);
  const autoDprCap =
    params.targetDpr === 'auto' && safeDpr !== null
      ? resolveAutoDprCap(safeDpr, params.capabilities, params.headroomConfirmed)
      : null;

  return {
    targetDpr: params.targetDpr,
    devicePixelRatio: safeDpr,
    renderScale: params.renderScale,
    autoDprCap,
    effectiveDpr: finitePositiveOrNull(params.effectiveDpr),
    drawingBufferWidth: params.drawingBufferSize ? finiteNonNegativeOrNull(params.drawingBufferSize.width) : null,
    drawingBufferHeight: params.drawingBufferSize ? finiteNonNegativeOrNull(params.drawingBufferSize.height) : null,
  };
}

/**
 * Classifies timerless recovery eligibility using budgetTargetFps (the exact
 * target passed as expectedTargetFps to evaluateAdaptiveFrameSample).
 */
export function classifyTimerlessRecoveryStatus(params: {
  gpuTimerSupported: boolean;
  profilerP95Available: boolean;
  profilerP95Ms: number | null;
  achievedAppFps: number | null;
  cpuUpdateAvgMs: number | null;
  cpuSubmitAvgMs: number | null;
  budgetTargetFps: number;
}): TimerlessRecoveryStatus {
  if (params.gpuTimerSupported === true) {
    return 'NOT_APPLICABLE_TIMER_SUPPORTED';
  }
  const hasRequiredTelemetry =
    params.profilerP95Available &&
    finitePositiveOrNull(params.profilerP95Ms) !== null &&
    finitePositiveOrNull(params.achievedAppFps) !== null &&
    finiteNonNegativeOrNull(params.cpuUpdateAvgMs) !== null &&
    finiteNonNegativeOrNull(params.cpuSubmitAvgMs) !== null;

  if (!hasRequiredTelemetry) {
    return 'INCONCLUSIVE';
  }

  return evaluateTimerlessRecoveryEligibility({
    targetFps: params.budgetTargetFps,
    achievedAppFps: params.achievedAppFps,
    frameIntervalP95Ms: params.profilerP95Ms,
    cpuUpdateMs: params.cpuUpdateAvgMs,
    cpuSubmitMs: params.cpuSubmitAvgMs,
    gpuTimerSupported: false,
  })
    ? 'ELIGIBLE'
    : 'NOT_ELIGIBLE';
}

function buildAdaptiveProfilerSnapshot(
  snap: RuntimeProfilerSnapshot,
  scheduleEnv: BenchmarkScheduleEnvironmentSnapshot
): AdaptiveProfilerSnapshot {
  const sampleCount = snap.rawActiveFrameInterval.sampleCount;
  const p95Ms = finitePositiveOrNull(snap.rawActiveFrameInterval.p95);
  const profilerP95Available = sampleCount >= PROFILER_P95_MIN_SAMPLES && p95Ms !== null;
  const achievedAppFps = finitePositiveOrNull(snap.achievedAppFps);
  const cpuUpdateAvgMs = finiteNonNegativeOrNull(snap.cpuUpdate.avg);
  const cpuSubmitAvgMs = finiteNonNegativeOrNull(snap.cpuSubmit.avg);
  const timerlessRecoveryStatus = classifyTimerlessRecoveryStatus({
    gpuTimerSupported: snap.gpuTimerSupported,
    profilerP95Available,
    profilerP95Ms: p95Ms,
    achievedAppFps,
    cpuUpdateAvgMs,
    cpuSubmitAvgMs,
    budgetTargetFps: scheduleEnv.budgetTargetFps,
  });

  return {
    profilerP95SampleCount: sampleCount,
    profilerP95Ms: p95Ms,
    profilerP95Available,
    achievedAppFps,
    cpuUpdateAvgMs,
    cpuSubmitAvgMs,
    gpuTimerSupported: snap.gpuTimerSupported,
    gpuSampleValid: snap.gpuSampleValid,
    gpuSampleAgeMs: finiteNonNegativeOrNull(snap.gpuSampleAgeMs),
    lastGpuTimeMs: finiteNonNegativeOrNull(snap.lastGpuTimeMs),
    budgetTargetFps: scheduleEnv.budgetTargetFps,
    effectiveTargetFps: scheduleEnv.effectiveTargetFps,
    timerlessRecoveryStatus,
  };
}

function readSafeDprState(deps: BenchmarkRunnerDeps, headroomConfirmed: boolean): AdaptiveDprSnapshot {
  const effCfg = deps.qualityManager.getEffectiveConfigRef();
  const runtimeEnv = deps.getRuntimeEnvironment?.();
  const devicePixelRatio = runtimeEnv?.devicePixelRatio ?? readWindowDevicePixelRatio();
  let effectiveDpr: number | null = null;
  let drawingBufferSize: { width: number; height: number } | null = null;
  try { effectiveDpr = deps.getEffectiveDpr?.() ?? null; } catch { effectiveDpr = null; }
  try { drawingBufferSize = deps.getDrawingBufferSize?.() ?? null; } catch { drawingBufferSize = null; }

  return computeAdaptiveDprSnapshot({
    targetDpr: effCfg.targetDpr,
    devicePixelRatio,
    renderScale: effCfg.renderScale,
    capabilities: deps.qualityManager.capabilities,
    headroomConfirmed,
    effectiveDpr,
    drawingBufferSize,
  });
}

export function captureAdaptiveBoundarySnapshot(
  deps: BenchmarkRunnerDeps,
  nowMs: number
): AdaptiveStepBoundarySnapshot {
  const profSnap = deps.profiler.getSnapshot(nowMs);
  const scheduleEnv = deps.getScheduleEnvironment();
  const qmSnap = deps.qualityManager.getQualityManagerSnapshot();
  const bottleneck = deps.qualityManager.getBottleneckState();
  return {
    headroomConfirmed: bottleneck.headroomConfirmed,
    degradationStep: qmSnap.currentStep,
    bottleneck: bottleneck.kind,
    lowFpsStreak: qmSnap.lowFpsStreak,
    highFpsStreak: qmSnap.highFpsStreak,
    profiler: buildAdaptiveProfilerSnapshot(profSnap, scheduleEnv),
    dpr: readSafeDprState(deps, bottleneck.headroomConfirmed),
  };
}

export function enrichAdaptiveTelemetryEvent(
  event: AdaptiveTelemetryObserverEvent,
  deps: BenchmarkRunnerDeps,
  nowMs: number,
  measureStartMs: number
): BenchmarkAdaptiveTelemetryEvent {
  const profSnap = deps.profiler.getSnapshot(nowMs);
  const scheduleEnv = deps.getScheduleEnvironment();
  const profiler = buildAdaptiveProfilerSnapshot(profSnap, scheduleEnv);
  const dpr = readSafeDprState(deps, event.headroomConfirmed);
  return {
    ...event,
    atOffsetMs: Math.max(0, Number((nowMs - measureStartMs).toFixed(2))),
    timerlessRecoveryStatus: profiler.timerlessRecoveryStatus,
    profilerP95SampleCount: profiler.profilerP95SampleCount,
    profilerP95Ms: profiler.profilerP95Ms,
    profilerP95Available: profiler.profilerP95Available,
    budgetTargetFps: profiler.budgetTargetFps,
    effectiveTargetFps: profiler.effectiveTargetFps,
    autoDprCap: dpr.autoDprCap,
    effectiveDpr: dpr.effectiveDpr,
    drawingBufferWidth: dpr.drawingBufferWidth,
    drawingBufferHeight: dpr.drawingBufferHeight,
  };
}

export interface AdaptiveTelemetryCollector {
  getStartSnapshot: () => AdaptiveStepBoundarySnapshot | undefined;
  getEvents: () => BenchmarkAdaptiveTelemetryEvent[];
  finish: (nowMs: number) => {
    endSnapshot: AdaptiveStepBoundarySnapshot | undefined;
    events: BenchmarkAdaptiveTelemetryEvent[];
  };
}

export function createAdaptiveTelemetryCollector(
  deps: BenchmarkRunnerDeps,
  measureStartMs: number,
  nowMs: () => number
): AdaptiveTelemetryCollector {
  const events: BenchmarkAdaptiveTelemetryEvent[] = [];
  let startSnapshot: AdaptiveStepBoundarySnapshot | undefined;
  let detached = false;

  try {
    startSnapshot = captureAdaptiveBoundarySnapshot(deps, measureStartMs);
  } catch {
    startSnapshot = undefined;
  }

  try {
    deps.qualityManager.setAdaptiveTelemetryObserver?.((event) => {
      events.push(enrichAdaptiveTelemetryEvent(event, deps, nowMs(), measureStartMs));
    });
  } catch {
    // Keep benchmark execution resilient if observer attachment fails.
  }

  const detach = () => {
    if (detached) return;
    detached = true;
    try {
      deps.qualityManager.setAdaptiveTelemetryObserver?.(null);
    } catch {
      // Do not propagate observer detach failures during teardown.
    }
  };

  return {
    getStartSnapshot: () => startSnapshot,
    getEvents: () => events,
    finish: (endNowMs: number) => {
      let endSnapshot: AdaptiveStepBoundarySnapshot | undefined;
      try {
        endSnapshot = captureAdaptiveBoundarySnapshot(deps, endNowMs);
      } catch {
        endSnapshot = undefined;
      } finally {
        detach();
      }
      return { endSnapshot, events };
    },
  };
}
