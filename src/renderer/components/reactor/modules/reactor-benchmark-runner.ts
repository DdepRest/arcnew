import { cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import { buildBenchmarkMatrixPlan } from './reactor-benchmark-matrix';
import {
  DEFAULT_BENCHMARK_TIMINGS,
  checkPreflightBlocker,
  configsEqual,
  defaultWaitMs,
  detectScheduleChanges,
  restoreBenchmarkRuntimeState,
} from './reactor-benchmark-guards';
import {
  assembleBenchmarkReport,
  buildPreflightFailureReport,
  copyBenchmarkReportText,
  formatBenchmarkReportJson,
  formatBenchmarkReportMarkdown,
} from './reactor-benchmark-report';
import {
  executeFrameStep,
  executePassDiagnosticStep,
  type BenchmarkStepRuntime,
} from './reactor-benchmark-steps';
import type {
  BenchmarkCancelReason,
  BenchmarkFrameRunResult,
  BenchmarkPassDiagnosticRunResult,
  BenchmarkReport,
  BenchmarkReportFormat,
  BenchmarkRestorationReport,
  BenchmarkRunOptions,
  BenchmarkRunnerDeps,
  BenchmarkScheduleChangeEvent,
  BenchmarkStatusSnapshot,
  BenchmarkSuiteMode,
  BenchmarkUserStateSnapshot,
  ReactorBenchmarkController,
} from './reactor-benchmark.types';

export function createReactorBenchmarkRunner(deps: BenchmarkRunnerDeps): ReactorBenchmarkController {
  const nowMs = deps.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const waitMs = deps.waitMs ?? defaultWaitMs;
  const pollTickMs = Math.max(4, deps.tickMs ?? 50);

  let running = false;
  let activeAbortController: AbortController | null = null;
  let activeCancelReason: BenchmarkCancelReason | null = null;
  let lastReport: BenchmarkReport | null = null;
  let statusState: BenchmarkStatusSnapshot = {
    status: 'idle',
    mode: null,
    currentStepId: null,
    currentStepLabel: null,
    completedSteps: 0,
    totalSteps: 0,
    startedAtIso: null,
    elapsedMs: 0,
    cancelReason: null,
  };

  const cancel = (reason: BenchmarkCancelReason = 'user_cancelled') => {
    if (!running || !activeAbortController) return;
    if (!activeCancelReason) activeCancelReason = reason;
    if (!activeAbortController.signal.aborted) activeAbortController.abort();
  };

  const run = async (options: BenchmarkRunOptions = {}): Promise<BenchmarkReport> => {
    const mode: BenchmarkSuiteMode = options.mode === 'full' ? 'full' : 'quick';
    const ofatScope = options.ofatScope ?? (mode === 'quick' ? 'extremes' : 'all');
    const defaults = DEFAULT_BENCHMARK_TIMINGS[mode];
    const timings = {
      abWarmupMs: options.abWarmupMs ?? defaults.abWarmupMs,
      abMeasureMs: options.abMeasureMs ?? defaults.abMeasureMs,
      ofatWarmupMs: options.ofatWarmupMs ?? defaults.ofatWarmupMs,
      ofatMeasureMs: options.ofatMeasureMs ?? defaults.ofatMeasureMs,
      passDiagWarmupMs: options.passDiagWarmupMs ?? defaults.passDiagWarmupMs,
      passDiagMeasureMs: options.passDiagMeasureMs ?? defaults.passDiagMeasureMs,
      readinessTimeoutMs: options.readinessTimeoutMs ?? 8000,
      gpuDrainTimeoutMs: options.gpuDrainTimeoutMs ?? 400,
    };
    const abortOnScheduleChange = options.abortOnScheduleChange ?? true;
    const includeOfat = options.includeOfat ?? true;
    const includePassDiagnostics = options.includePassDiagnostics ?? true;

    const runStartWallIso = new Date().toISOString();
    const runStartMs = nowMs();
    const reportId = `arc098-${mode}-${Date.now()}`;
    const buildMeta = deps.getBuildMeta?.() ?? { version: 'dev', commit: 'unknown', commitSource: 'dev' };
    let runtimeEnvironment: BenchmarkReport['runtimeEnvironment'];
    try { runtimeEnvironment = deps.getRuntimeEnvironment?.(); } catch { runtimeEnvironment = undefined; }

    const initialUserRaw = deps.getUserState();
    const initialScheduleEnv = deps.getScheduleEnvironment();
    const blocker = checkPreflightBlocker(running, deps, initialUserRaw, initialScheduleEnv.paused);
    if (blocker) {
      const failedReport = buildPreflightFailureReport({
        reportId,
        mode,
        ofatScope,
        includeOfat,
        startedAtIso: runStartWallIso,
        totalDurationMs: nowMs() - runStartMs,
        buildMeta,
        runtimeEnvironment,
        deps,
        timings,
        failureReason: blocker,
      });
      lastReport = failedReport;
      return failedReport;
    }

    const initialUserState: BenchmarkUserStateSnapshot = {
      ...initialUserRaw,
      graphicsConfig: cloneGraphicsConfig(initialUserRaw.graphicsConfig),
    };
    const initialQmSnapshot = deps.qualityManager.getQualityManagerSnapshot();
    const initialGpuTimingMode = deps.profiler.getGpuTimingMode();
    const matrix = buildBenchmarkMatrixPlan({
      baselineConfig: initialUserState.graphicsConfig,
      capabilities: deps.qualityManager.capabilities,
      hasGtaoPass: deps.hasGtaoPass(),
      mode,
      ofatScope,
    });

    const totalSteps = 2 + (includeOfat ? matrix.activeCases.length : 0) + (includePassDiagnostics ? matrix.passDiagnosticCases.length : 0);
    running = true;
    activeCancelReason = null;
    activeAbortController = new AbortController();
    const signal = activeAbortController.signal;

    let completedSteps = 0;
    let userConfigChangedExternally = false;
    let lastScheduleEnv = initialScheduleEnv;
    const scheduleChanges: BenchmarkScheduleChangeEvent[] = [];
    let currentStepHadScheduleDrift = false;
    let abAutoOff: BenchmarkFrameRunResult | null = null;
    let abAutoOn: BenchmarkFrameRunResult | null = null;
    const ofatResults: BenchmarkFrameRunResult[] = [];
    const passDiagResults: BenchmarkPassDiagnosticRunResult[] = [];
    let failureReason: string | null = null;

    const publishProgress = (stepId: string | null, stepLabel: string | null) => {
      statusState = {
        status: activeCancelReason ? 'cancelled' : 'running',
        mode,
        currentStepId: stepId,
        currentStepLabel: stepLabel,
        completedSteps,
        totalSteps,
        startedAtIso: runStartWallIso,
        elapsedMs: Math.max(0, nowMs() - runStartMs),
        cancelReason: activeCancelReason,
      };
      options.onProgress?.({ ...statusState });
    };

    const pollGuards = () => {
      if (signal.aborted) return;
      if (deps.getWebglState() !== 'available') { cancel('webgl_context_lost'); return; }
      if (!deps.isReactorActiveAndVisible()) { cancel('visibility_lost'); return; }
      if (
        deps.getDiagnosticLockOwner() !== null ||
        deps.isStage1RenderLeaseActive() ||
        deps.isValidationIsolationActive() ||
        deps.isBottleneckOverrideActive()
      ) {
        cancel('diagnostic_conflict');
        return;
      }
      const latestUser = deps.getUserState();
      if (latestUser.showcaseActive) { userConfigChangedExternally = true; cancel('showcase_activated'); return; }
      if (!configsEqual(latestUser.graphicsConfig, initialUserState.graphicsConfig)) {
        userConfigChangedExternally = true;
        cancel('user_config_changed');
        return;
      }
      const nextEnv = deps.getScheduleEnvironment();
      const diffs = detectScheduleChanges(lastScheduleEnv, nextEnv, Math.max(0, nowMs() - runStartMs));
      if (diffs.length > 0) {
        lastScheduleEnv = nextEnv;
        for (const diff of diffs) {
          scheduleChanges.push(diff);
          if (diff.affectsSchedule) {
            currentStepHadScheduleDrift = true;
            if (abortOnScheduleChange) { cancel('schedule_drift'); return; }
          }
        }
      }
    };

    const waitControlled = async (durationMs: number): Promise<void> => {
      const target = nowMs() + durationMs;
      while (!signal.aborted && nowMs() < target) {
        pollGuards();
        if (signal.aborted) break;
        const remaining = target - nowMs();
        if (remaining <= 0) break;
        await waitMs(Math.min(pollTickMs, remaining), signal);
      }
      pollGuards();
    };

    const stepRuntime: BenchmarkStepRuntime = {
      deps,
      signal,
      nowMs,
      waitMs,
      waitControlled,
      pollGuards,
      publishProgress,
      onStepCompleted: () => { completedSteps += 1; },
      getActiveCancelReason: () => activeCancelReason,
      resetStepScheduleDrift: () => { currentStepHadScheduleDrift = false; },
      hadStepScheduleDrift: () => currentStepHadScheduleDrift,
      readinessTimeoutMs: timings.readinessTimeoutMs,
      gpuDrainTimeoutMs: timings.gpuDrainTimeoutMs,
    };

    let restoration: BenchmarkRestorationReport = {
      strategy: 'none',
      ok: true,
      errors: [],
      warnings: [],
      benchmarkModeCleared: false,
      autoAdjustOverrideCleared: false,
      gpuTimingModeRestored: false,
      gpuQueryIssuanceUnpaused: false,
    };

    try {
      abAutoOff = await executeFrameStep(stepRuntime, {
        id: 'AB-01',
        label: 'A/B Baseline (Auto OFF)',
        phase: 'ab',
        targetConfig: initialUserState.graphicsConfig,
        autoAdjustForMeasure: false,
        warmupMs: timings.abWarmupMs,
        measureMs: timings.abMeasureMs,
      });

      if (!signal.aborted) {
        abAutoOn = await executeFrameStep(stepRuntime, {
          id: 'AB-02',
          label: 'A/B Baseline (Auto ON)',
          phase: 'ab',
          targetConfig: initialUserState.graphicsConfig,
          autoAdjustForMeasure: true,
          warmupMs: timings.abWarmupMs,
          measureMs: timings.abMeasureMs,
        });
      }

      if (includeOfat) {
        for (const ofatCase of matrix.activeCases) {
          if (signal.aborted) break;
          ofatResults.push(await executeFrameStep(stepRuntime, {
            id: ofatCase.id,
            label: ofatCase.label,
            phase: 'ofat',
            factor: ofatCase.factor,
            requestedValue: ofatCase.requestedValue,
            targetConfig: ofatCase.config,
            autoAdjustForMeasure: false,
            warmupMs: timings.ofatWarmupMs,
            measureMs: timings.ofatMeasureMs,
          }));
        }
      }

      if (includePassDiagnostics && !signal.aborted) {
        for (const passPlan of matrix.passDiagnosticCases) {
          if (signal.aborted) break;
          passDiagResults.push(
            await executePassDiagnosticStep(stepRuntime, passPlan, timings.passDiagWarmupMs, timings.passDiagMeasureMs)
          );
        }
      }
    } catch (err) {
      failureReason = err instanceof Error ? err.message : String(err);
      if (!activeCancelReason) activeCancelReason = 'runtime_error';
    } finally {
      restoration = restoreBenchmarkRuntimeState({
        deps,
        initialGpuTimingMode,
        initialUserState,
        initialQmSnapshot,
        userConfigChangedExternally,
      });
      running = false;
      activeAbortController = null;
    }

    const report = assembleBenchmarkReport({
      reportId,
      mode,
      ofatScope,
      includeOfat,
      startedAtIso: runStartWallIso,
      totalDurationMs: nowMs() - runStartMs,
      buildMeta,
      runtimeEnvironment,
      deps,
      initialScheduleEnvironment: initialScheduleEnv,
      scheduleEnvironmentChanges: scheduleChanges,
      baselineUserState: initialUserState,
      matrix,
      timings,
      abAutoOff,
      abAutoOn,
      ofatResults,
      passDiagnostics: passDiagResults,
      cancelReason: activeCancelReason,
      failureReason,
      warnings: [],
      restoration,
    });

    lastReport = report;
    statusState = {
      status: report.status,
      mode,
      currentStepId: null,
      currentStepLabel: null,
      completedSteps,
      totalSteps,
      startedAtIso: runStartWallIso,
      elapsedMs: report.totalDurationMs,
      cancelReason: activeCancelReason,
    };
    options.onProgress?.({ ...statusState });
    return report;
  };

  const formatReport = (format: BenchmarkReportFormat = 'markdown', report: BenchmarkReport | null = lastReport): string | null => {
    if (!report) return null;
    return format === 'json' ? formatBenchmarkReportJson(report) : formatBenchmarkReportMarkdown(report);
  };

  const copyReport = async (format: BenchmarkReportFormat = 'markdown', report: BenchmarkReport | null = lastReport) => {
    const text = formatReport(format, report);
    if (!text) return { ok: false, format, method: 'none' as const, error: 'No benchmark report available' };
    return copyBenchmarkReportText(text, format);
  };

  return {
    run,
    cancel,
    getStatus: () => ({ ...statusState }),
    getLastReport: () => lastReport,
    formatReport,
    copyReport,
    isRunning: () => running,
  };
}
