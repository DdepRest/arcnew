import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import type { PerformanceMode } from '../../../features/modules/types/performance.types';
import type { BottleneckClass } from './reactor-bottleneck-classifier';
import type {
  AdaptiveTelemetryObserverEvent,
  IntentionalThrottleReason,
} from './reactor-quality-manager.types';
import type {
  DisplayRefreshSourceKind,
  DisplayRefreshStatus,
} from './reactor-frame-scheduler';

export type BenchmarkOfatScope = 'all' | 'extremes';

export type BenchmarkSkipReason =
  | 'unsupported_by_gpu'
  | 'ao_pass_unavailable'
  | 'sanitized_by_capabilities'
  | 'matches_baseline'
  | 'baseline_bloom_disabled';

export type BenchmarkOfatFactorId =
  | 'renderScale'
  | 'msaaSamples'
  | 'aoMode'
  | 'shadowQuality'
  | 'bloomResolutionScale'
  | 'dynamicPointLights'
  | 'volumetricRays'
  | 'particleDensity'
  | 'textureResolution'
  | 'pmremQuality';

export interface BenchmarkScheduleEnvironmentSnapshot {
  policyMode: PerformanceMode;
  policyTargetFps: number;
  isOperatorOverride: boolean;
  userTargetFps: PerfTargetFps | string;
  appliedDisableVsync: boolean;
  displayRefreshStatus: DisplayRefreshStatus;
  displayRefreshHz: number | null;
  displayRefreshSource: DisplayRefreshSourceKind;
  displayCap: number | null;
  ecoState: string;
  ecoHidden: boolean;
  isHighComputeLoad: boolean;
  activeTab: string;
  pageHidden: boolean;
  paused: boolean;
  effectiveTargetFps: number | null;
  budgetTargetFps: number;
  intentionalThrottleReason: IntentionalThrottleReason;
}

export interface BenchmarkScheduleChangeEvent {
  atOffsetMs: number;
  kind:
    | 'display_refresh_changed'
    | 'display_refresh_source_changed'
    | 'policy_changed'
    | 'vsync_changed'
    | 'eco_or_load_changed'
    | 'visibility_or_tab_changed'
    | 'target_fps_changed';
  affectsSchedule: boolean;
  detail: string;
  before: Partial<BenchmarkScheduleEnvironmentSnapshot>;
  after: Partial<BenchmarkScheduleEnvironmentSnapshot>;
}

export interface BenchmarkUserStateSnapshot {
  graphicsConfig: GraphicsConfig;
  graphicsPreset: string;
  autoAdjustGraphics: boolean;
  showcaseActive: boolean;
  targetFps: PerfTargetFps | string;
  appliedDisableVsync: boolean;
}

export interface BenchmarkOfatCasePlan {
  id: string;
  label: string;
  factor: BenchmarkOfatFactorId;
  requestedValue: GraphicsConfig[BenchmarkOfatFactorId];
  config: GraphicsConfig;
}

export interface BenchmarkSkippedCase {
  id: string;
  label: string;
  factor: BenchmarkOfatFactorId;
  requestedValue: GraphicsConfig[BenchmarkOfatFactorId];
  reason: BenchmarkSkipReason;
  detail: string;
}

export interface BenchmarkPassDiagnosticCasePlan {
  id: string;
  label: string;
  sourceCaseId: string;
  config: GraphicsConfig;
}

export interface BenchmarkMatrixPlan {
  scope: BenchmarkOfatScope;
  totalCatalogSlots: number;
  evaluatedSlots: number;
  sanitizedBaseline: GraphicsConfig;
  activeCases: BenchmarkOfatCasePlan[];
  skippedCases: BenchmarkSkippedCase[];
  passDiagnosticCases: BenchmarkPassDiagnosticCasePlan[];
}

export type TimerlessRecoveryStatus =
  | 'NOT_APPLICABLE_TIMER_SUPPORTED'
  | 'ELIGIBLE'
  | 'NOT_ELIGIBLE'
  | 'INCONCLUSIVE';

export interface AdaptiveDprSnapshot {
  targetDpr: 'auto' | number;
  devicePixelRatio: number | null;
  renderScale: number;
  autoDprCap: number | null;
  effectiveDpr: number | null;
  drawingBufferWidth: number | null;
  drawingBufferHeight: number | null;
}

export interface AdaptiveProfilerSnapshot {
  profilerP95SampleCount: number;
  profilerP95Ms: number | null;
  profilerP95Available: boolean;
  achievedAppFps: number | null;
  cpuUpdateAvgMs: number | null;
  cpuSubmitAvgMs: number | null;
  gpuTimerSupported: boolean;
  gpuSampleValid: boolean;
  gpuSampleAgeMs: number | null;
  lastGpuTimeMs: number | null;
  budgetTargetFps: number;
  effectiveTargetFps: number | null;
  timerlessRecoveryStatus: TimerlessRecoveryStatus;
}

export interface AdaptiveStepBoundarySnapshot {
  headroomConfirmed: boolean;
  degradationStep: number;
  bottleneck: BottleneckClass;
  lowFpsStreak: number;
  highFpsStreak: number;
  profiler: AdaptiveProfilerSnapshot;
  dpr: AdaptiveDprSnapshot;
}

export interface AdaptiveTelemetryEventContext {
  atOffsetMs: number;
  timerlessRecoveryStatus: TimerlessRecoveryStatus;
  profilerP95SampleCount: number;
  profilerP95Ms: number | null;
  profilerP95Available: boolean;
  budgetTargetFps: number;
  effectiveTargetFps: number | null;
  autoDprCap: number | null;
  effectiveDpr: number | null;
  drawingBufferWidth: number | null;
  drawingBufferHeight: number | null;
}

export type BenchmarkAdaptiveTelemetryEvent =
  AdaptiveTelemetryObserverEvent & AdaptiveTelemetryEventContext;

export interface BenchmarkRuntimeEnvironment {
  os: string | null;
  electronVersion: string | null;
  userAgent: string | null;
  devicePixelRatio: number | null;
}
