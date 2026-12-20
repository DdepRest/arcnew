import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type {
  BenchmarkRestorationReport,
  BenchmarkRunnerDeps,
  BenchmarkScheduleChangeEvent,
  BenchmarkScheduleEnvironmentSnapshot,
  BenchmarkSuiteMode,
  BenchmarkUserStateSnapshot,
} from './reactor-benchmark.types';
import type { QualityManagerStateSnapshot } from './reactor-quality-manager.types';
import type { GpuTimingMode } from './reactor-runtime-profiler';

export const DEFAULT_BENCHMARK_TIMINGS: Record<BenchmarkSuiteMode, {
  abWarmupMs: number;
  abMeasureMs: number;
  ofatWarmupMs: number;
  ofatMeasureMs: number;
  passDiagWarmupMs: number;
  passDiagMeasureMs: number;
}> = {
  quick: {
    abWarmupMs: 2000,
    abMeasureMs: 8000,
    ofatWarmupMs: 800,
    ofatMeasureMs: 2000,
    passDiagWarmupMs: 600,
    passDiagMeasureMs: 2000,
  },
  full: {
    abWarmupMs: 2000,
    abMeasureMs: 14000,
    ofatWarmupMs: 1500,
    ofatMeasureMs: 4000,
    passDiagWarmupMs: 1000,
    passDiagMeasureMs: 3000,
  },
};

export function configsEqual(a: GraphicsConfig, b: GraphicsConfig): boolean {
  const keys = Object.keys(a) as Array<keyof GraphicsConfig>;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function defaultWaitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function checkPreflightBlocker(
  running: boolean,
  deps: BenchmarkRunnerDeps,
  userState: BenchmarkUserStateSnapshot,
  schedulePaused: boolean
): string | null {
  if (running) return 'Another benchmark run is already active';
  if (deps.getWebglState() !== 'available') return `WebGL state is ${deps.getWebglState()}`;
  if (!deps.isReactorActiveAndVisible()) return 'Reactor is hidden or inactive';
  if (deps.getDiagnosticLockOwner() !== null) return `Diagnostic lock held by ${deps.getDiagnosticLockOwner()}`;
  if (deps.isStage1RenderLeaseActive()) return 'Stage 1 diagnostic render lease is active';
  if (deps.isValidationIsolationActive()) return 'Validation isolation is active';
  if (deps.isBottleneckOverrideActive()) return 'Bottleneck diagnostic override is active';
  if (userState.showcaseActive) return 'Showcase mode is active';
  if (schedulePaused) return 'Reactor schedule is currently paused';
  return null;
}

export function detectScheduleChanges(
  prev: BenchmarkScheduleEnvironmentSnapshot,
  next: BenchmarkScheduleEnvironmentSnapshot,
  atOffsetMs: number
): BenchmarkScheduleChangeEvent[] {
  const events: BenchmarkScheduleChangeEvent[] = [];
  if (
    prev.displayRefreshStatus !== next.displayRefreshStatus ||
    prev.displayRefreshHz !== next.displayRefreshHz ||
    prev.displayCap !== next.displayCap
  ) {
    events.push({
      atOffsetMs,
      kind: 'display_refresh_changed',
      affectsSchedule: true,
      detail: `displayRefresh ${prev.displayRefreshStatus}/${prev.displayRefreshHz ?? 'null'}(cap=${prev.displayCap ?? 'null'}) -> ${next.displayRefreshStatus}/${next.displayRefreshHz ?? 'null'}(cap=${next.displayCap ?? 'null'})`,
      before: { displayRefreshStatus: prev.displayRefreshStatus, displayRefreshHz: prev.displayRefreshHz, displayRefreshSource: prev.displayRefreshSource, displayCap: prev.displayCap },
      after: { displayRefreshStatus: next.displayRefreshStatus, displayRefreshHz: next.displayRefreshHz, displayRefreshSource: next.displayRefreshSource, displayCap: next.displayCap },
    });
  } else if (prev.displayRefreshSource !== next.displayRefreshSource) {
    events.push({
      atOffsetMs,
      kind: 'display_refresh_source_changed',
      affectsSchedule: false,
      detail: `displayRefreshSource ${prev.displayRefreshSource} -> ${next.displayRefreshSource} (status/hz/cap unchanged)`,
      before: { displayRefreshSource: prev.displayRefreshSource },
      after: { displayRefreshSource: next.displayRefreshSource },
    });
  }
  if (prev.policyMode !== next.policyMode || prev.policyTargetFps !== next.policyTargetFps || prev.isOperatorOverride !== next.isOperatorOverride) {
    events.push({
      atOffsetMs,
      kind: 'policy_changed',
      affectsSchedule: true,
      detail: `policy ${prev.policyMode}/${prev.policyTargetFps}(op=${prev.isOperatorOverride}) -> ${next.policyMode}/${next.policyTargetFps}(op=${next.isOperatorOverride})`,
      before: { policyMode: prev.policyMode, policyTargetFps: prev.policyTargetFps, isOperatorOverride: prev.isOperatorOverride },
      after: { policyMode: next.policyMode, policyTargetFps: next.policyTargetFps, isOperatorOverride: next.isOperatorOverride },
    });
  }
  if (prev.appliedDisableVsync !== next.appliedDisableVsync) {
    events.push({
      atOffsetMs,
      kind: 'vsync_changed',
      affectsSchedule: true,
      detail: `appliedDisableVsync ${prev.appliedDisableVsync} -> ${next.appliedDisableVsync}`,
      before: { appliedDisableVsync: prev.appliedDisableVsync },
      after: { appliedDisableVsync: next.appliedDisableVsync },
    });
  }
  if (prev.userTargetFps !== next.userTargetFps) {
    events.push({
      atOffsetMs,
      kind: 'target_fps_changed',
      affectsSchedule: true,
      detail: `userTargetFps ${prev.userTargetFps} -> ${next.userTargetFps}`,
      before: { userTargetFps: prev.userTargetFps },
      after: { userTargetFps: next.userTargetFps },
    });
  }
  if (prev.ecoState !== next.ecoState || prev.ecoHidden !== next.ecoHidden || prev.isHighComputeLoad !== next.isHighComputeLoad) {
    events.push({
      atOffsetMs,
      kind: 'eco_or_load_changed',
      affectsSchedule: true,
      detail: `eco/load ${prev.ecoState}/${prev.ecoHidden}/${prev.isHighComputeLoad} -> ${next.ecoState}/${next.ecoHidden}/${next.isHighComputeLoad}`,
      before: { ecoState: prev.ecoState, ecoHidden: prev.ecoHidden, isHighComputeLoad: prev.isHighComputeLoad },
      after: { ecoState: next.ecoState, ecoHidden: next.ecoHidden, isHighComputeLoad: next.isHighComputeLoad },
    });
  }
  if (prev.activeTab !== next.activeTab || prev.pageHidden !== next.pageHidden) {
    events.push({
      atOffsetMs,
      kind: 'visibility_or_tab_changed',
      affectsSchedule: true,
      detail: `visibility/tab ${prev.activeTab}/${prev.pageHidden} -> ${next.activeTab}/${next.pageHidden}`,
      before: { activeTab: prev.activeTab, pageHidden: prev.pageHidden },
      after: { activeTab: next.activeTab, pageHidden: next.pageHidden },
    });
  }
  return events;
}

export function restoreBenchmarkRuntimeState(params: {
  deps: BenchmarkRunnerDeps;
  initialGpuTimingMode: GpuTimingMode;
  initialUserState: BenchmarkUserStateSnapshot;
  initialQmSnapshot: QualityManagerStateSnapshot;
  userConfigChangedExternally: boolean;
}): BenchmarkRestorationReport {
  const { deps, initialGpuTimingMode, initialUserState, initialQmSnapshot, userConfigChangedExternally } = params;
  const errors: string[] = [];
  const warnings: string[] = [];
  let strategy: BenchmarkRestorationReport['strategy'] = 'none';

  try { deps.qualityManager.setAdaptiveTelemetryObserver?.(null); } catch (e) { errors.push(String(e)); }
  try { deps.profiler.setSampleObservers(null); } catch (e) { errors.push(String(e)); }
  try { deps.profiler.setGpuQueryIssuancePaused(false); } catch (e) { errors.push(String(e)); }
  try { deps.profiler.setGpuTimingMode(initialGpuTimingMode); } catch (e) { errors.push(String(e)); }
  try { deps.setBenchmarkAutoAdjustOverride(null); } catch (e) { errors.push(String(e)); }

  try {
    const latestUser = deps.getUserState();
    const userChanged =
      userConfigChangedExternally ||
      latestUser.showcaseActive !== initialUserState.showcaseActive ||
      !configsEqual(latestUser.graphicsConfig, initialUserState.graphicsConfig);
    if (userChanged) {
      strategy = 'applied_latest_user_state';
      deps.qualityManager.exitBenchmarkMode({
        kind: 'apply_user_state',
        baseConfig: latestUser.graphicsConfig,
        showcaseActive: latestUser.showcaseActive,
      });
      warnings.push('External user configuration change detected; applied latest user state instead of stale snapshot');
    } else {
      strategy = 'restored_snapshot';
      deps.qualityManager.exitBenchmarkMode({
        kind: 'restore_snapshot',
        snapshot: initialQmSnapshot,
      });
    }
    deps.syncAdaptiveTelemetry?.();
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }

  return {
    strategy,
    ok: errors.length === 0,
    errors,
    warnings,
    benchmarkModeCleared: !deps.qualityManager.isBenchmarkModeActive(),
    autoAdjustOverrideCleared: deps.getBenchmarkAutoAdjustOverride() === null,
    gpuTimingModeRestored: deps.profiler.getGpuTimingMode() === initialGpuTimingMode,
    gpuQueryIssuanceUnpaused: !deps.profiler.isGpuQueryIssuancePaused(),
  };
}
