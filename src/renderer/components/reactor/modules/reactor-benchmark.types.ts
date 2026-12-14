import type {
  GraphicsConfig,
  GraphicsPmremQuality,
} from '../../../features/settings/logic/graphics-presets';
import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import type { PerformanceMode } from '../../../features/modules/types/performance.types';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { PbrTextureTier, ReactorTextureRegistry, TextureTierReadyStatus } from './reactor-texture-registry';
import type { BottleneckClass } from './reactor-bottleneck-classifier';
import type {
  AdaptiveRuntimeOverrides,
  GraphicsQualityManager,
  IntentionalThrottleReason,
} from './reactor-quality-manager.types';
import type {
  DisplayRefreshSourceKind,
  DisplayRefreshStatus,
} from './reactor-frame-scheduler';
import type {
  EstimatedGpuResourceMemory,
  ReactorRuntimeProfiler,
} from './reactor-runtime-profiler';
import type { WebglRuntimeState } from './reactor-diagnostics-types';

export type BenchmarkSuiteMode = 'quick' | 'full';
export type BenchmarkOfatScope = 'all' | 'extremes';
export type BenchmarkRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
export type BenchmarkPhaseKind = 'ab' | 'ofat' | 'pass_diagnostic';
export type BenchmarkReportFormat = 'json' | 'markdown';

export type BenchmarkSkipReason =
  | 'unsupported_by_gpu'
  | 'ao_pass_unavailable'
  | 'sanitized_by_capabilities'
  | 'matches_baseline'
  | 'baseline_bloom_disabled';

export type BenchmarkMeasurementValidity =
  | 'valid'
  | 'invalid_throttled'
  | 'invalid_schedule_drift'
  | 'invalid_readiness_timeout'
  | 'invalid_no_samples'
  | 'cancelled';

export type BenchmarkCancelReason =
  | 'user_cancelled'
  | 'user_config_changed'
  | 'schedule_drift'
  | 'diagnostic_conflict'
  | 'showcase_activated'
  | 'webgl_context_lost'
  | 'visibility_lost'
  | 'reactor_disposed'
  | 'runtime_error';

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

export interface BenchmarkNumericSummary {
  avg: number | null;
  min: number | null;
  max: number | null;
  p95: number | null;
  p99: number | null;
  sampleCount: number;
  missingReason: string | null;
}

export interface BenchmarkPassTimingSummary {
  passLabel: string;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  p95Ms: number | null;
  sampleCount: number;
  missingReason: string | null;
}

export interface BenchmarkAdaptiveTransition {
  atOffsetMs: number;
  step: number;
  bottleneck: BottleneckClass;
  headroomConfirmed: boolean;
  activeReason: string | null;
  effectiveRenderScale: number;
  effectiveMsaaSamples: GraphicsConfig['msaaSamples'];
  effectiveAoMode: GraphicsConfig['aoMode'];
  effectiveShadowQuality: GraphicsConfig['shadowQuality'];
}

export interface BenchmarkReadinessResult {
  configApplySyncMs: number;
  pmremAppliedThisStep: boolean;
  pmremApplyMs: number | null;
  pmremGenerationMs: number | null;
  pmremCacheHit: boolean | null;
  pmremQualityApplied: GraphicsPmremQuality | null;
  pmremTextureBound: boolean;
  textureTargetTier: PbrTextureTier;
  textureAppliedTier: PbrTextureTier | null;
  textureStatus: TextureTierReadyStatus;
  textureWaitMs: number;
  ready: boolean;
  failureReason: string | null;
}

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

export interface BenchmarkFrameRunResult {
  id: string;
  label: string;
  phase: 'ab' | 'ofat';
  factor?: BenchmarkOfatFactorId;
  requestedValue?: GraphicsConfig[BenchmarkOfatFactorId];
  autoAdjustGraphics: boolean;
  requestedConfig: GraphicsConfig;
  effectiveConfigAtStart: GraphicsConfig;
  effectiveConfigAtEnd: GraphicsConfig;
  validity: BenchmarkMeasurementValidity;
  invalidReason: string | null;
  warmupMs: number;
  measureMs: number;
  actualMeasureMs: number;
  readiness: BenchmarkReadinessResult;
  achievedAppFps: number | null;
  fpsMissingReason: string | null;
  frameIntervalMs: BenchmarkNumericSummary;
  cpuUpdateMs: BenchmarkNumericSummary;
  cpuSubmitMs: BenchmarkNumericSummary;
  gpuTimeMs: BenchmarkNumericSummary;
  gpuTimerSupported: boolean;
  gpuDisjointCount: number;
  gpuInvalidResultCount: number;
  warmupExcludedGpuQueries: number;
  postWindowExcludedGpuQueries: number;
  gpuDrainTimedOut: boolean;
  rendererInfoAvg: {
    calls: number | null;
    triangles: number | null;
    geometries: number | null;
    textures: number | null;
  };
  estimatedResourceMemoryBytes: EstimatedGpuResourceMemory | null;
  adaptiveTransitions: BenchmarkAdaptiveTransition[];
  finalDegradationStep: number;
  finalAdaptiveOverrides: AdaptiveRuntimeOverrides;
  warmupStepConfirmedZero: boolean;
  warmupOverridesConfirmedEmpty: boolean;
  warmupConfigUnchanged: boolean;
  throttledDuringMeasure: boolean;
  throttleReasonsObserved: IntentionalThrottleReason[];
}

export interface BenchmarkPassDiagnosticRunResult {
  id: string;
  label: string;
  sourceCaseId: string;
  requestedConfig: GraphicsConfig;
  effectiveConfig: GraphicsConfig;
  validity: BenchmarkMeasurementValidity;
  invalidReason: string | null;
  warmupMs: number;
  measureMs: number;
  actualMeasureMs: number;
  readiness: BenchmarkReadinessResult;
  enabledPassLabels: string[];
  passes: BenchmarkPassTimingSummary[];
  gpuTimerSupported: boolean;
  gpuDisjointCount: number;
  gpuInvalidResultCount: number;
  warmupExcludedGpuQueries: number;
  postWindowExcludedGpuQueries: number;
  gpuDrainTimedOut: boolean;
}

export interface BenchmarkRestorationReport {
  strategy: 'restored_snapshot' | 'applied_latest_user_state' | 'none';
  ok: boolean;
  errors: string[];
  warnings: string[];
  benchmarkModeCleared: boolean;
  autoAdjustOverrideCleared: boolean;
  gpuTimingModeRestored: boolean;
  gpuQueryIssuanceUnpaused: boolean;
}

export interface BenchmarkAbSummary {
  autoOff: BenchmarkFrameRunResult | null;
  autoOn: BenchmarkFrameRunResult | null;
  fpsDelta: number | null;
  frameTimeP95DeltaMs: number | null;
  gpuTimeAvgDeltaMs: number | null;
  maxDegradationStepObserved: number;
}

export interface BenchmarkReport {
  schemaVersion: 'arc-098-v1';
  reportId: string;
  status: BenchmarkRunStatus;
  mode: BenchmarkSuiteMode;
  ofatScope: BenchmarkOfatScope;
  startedAtIso: string;
  completedAtIso: string;
  totalDurationMs: number;
  buildMeta: {
    version: string;
    commit: string;
    commitSource: string;
  };
  gpuCapabilities: GpuCapabilities;
  initialScheduleEnvironment: BenchmarkScheduleEnvironmentSnapshot;
  finalScheduleEnvironment: BenchmarkScheduleEnvironmentSnapshot;
  scheduleEnvironmentChanges: BenchmarkScheduleChangeEvent[];
  baselineUserState: BenchmarkUserStateSnapshot;
  sanitizedBaseline: GraphicsConfig;
  timings: {
    abWarmupMs: number;
    abMeasureMs: number;
    ofatWarmupMs: number;
    ofatMeasureMs: number;
    passDiagWarmupMs: number;
    passDiagMeasureMs: number;
    readinessTimeoutMs: number;
    gpuDrainTimeoutMs: number;
  };
  ab: BenchmarkAbSummary;
  ofat: {
    totalCatalogSlots: number;
    evaluatedSlots: number;
    executedCount: number;
    skippedCount: number;
    results: BenchmarkFrameRunResult[];
    skipped: BenchmarkSkippedCase[];
  };
  passDiagnostics: BenchmarkPassDiagnosticRunResult[];
  totals: {
    invalidMeasurements: number;
    gpuDisjointCount: number;
    gpuInvalidResultCount: number;
    warmupExcludedGpuQueries: number;
    postWindowExcludedGpuQueries: number;
  };
  cancelReason: BenchmarkCancelReason | null;
  failureReason: string | null;
  warnings: string[];
  restoration: BenchmarkRestorationReport;
}

export interface BenchmarkRunOptions {
  mode?: BenchmarkSuiteMode;
  ofatScope?: BenchmarkOfatScope;
  abWarmupMs?: number;
  abMeasureMs?: number;
  ofatWarmupMs?: number;
  ofatMeasureMs?: number;
  passDiagWarmupMs?: number;
  passDiagMeasureMs?: number;
  readinessTimeoutMs?: number;
  gpuDrainTimeoutMs?: number;
  abortOnScheduleChange?: boolean;
  includePassDiagnostics?: boolean;
  onProgress?: (status: BenchmarkStatusSnapshot) => void;
}

export interface BenchmarkStatusSnapshot {
  status: BenchmarkRunStatus;
  mode: BenchmarkSuiteMode | null;
  currentStepId: string | null;
  currentStepLabel: string | null;
  completedSteps: number;
  totalSteps: number;
  startedAtIso: string | null;
  elapsedMs: number;
  cancelReason: BenchmarkCancelReason | null;
}

export interface BenchmarkCopyResult {
  ok: boolean;
  format: BenchmarkReportFormat;
  method: 'clipboard' | 'execCommand' | 'none';
  error?: string;
}

export interface BenchmarkRunnerDeps {
  qualityManager: GraphicsQualityManager;
  profiler: ReactorRuntimeProfiler;
  textureRegistry: Pick<ReactorTextureRegistry, 'mapRequestedResolutionToTier' | 'whenTierReady'>;
  hasGtaoPass: () => boolean;
  getEnabledPassLabels: () => string[];
  getWebglState: () => WebglRuntimeState;
  isReactorActiveAndVisible: () => boolean;
  getUserState: () => BenchmarkUserStateSnapshot;
  getScheduleEnvironment: () => BenchmarkScheduleEnvironmentSnapshot;
  setBenchmarkAutoAdjustOverride: (override: boolean | null) => void;
  getBenchmarkAutoAdjustOverride: () => boolean | null;
  getDiagnosticLockOwner: () => string | null;
  isStage1RenderLeaseActive: () => boolean;
  isValidationIsolationActive: () => boolean;
  isBottleneckOverrideActive: () => boolean;
  syncAdaptiveTelemetry?: () => void;
  getBuildMeta?: () => { version: string; commit: string; commitSource: string };
  nowMs?: () => number;
  waitMs?: (ms: number, signal?: AbortSignal) => Promise<void>;
  tickMs?: number;
}

export interface ReactorBenchmarkController {
  run: (options?: BenchmarkRunOptions) => Promise<BenchmarkReport>;
  cancel: (reason?: BenchmarkCancelReason) => void;
  getStatus: () => BenchmarkStatusSnapshot;
  getLastReport: () => BenchmarkReport | null;
  formatReport: (format?: BenchmarkReportFormat, report?: BenchmarkReport | null) => string | null;
  copyReport: (format?: BenchmarkReportFormat, report?: BenchmarkReport | null) => Promise<BenchmarkCopyResult>;
  isRunning: () => boolean;
}
