import type { GraphicsConfig } from './graphics-presets';
import type { PerfTargetFps } from '../../../../shared/config/perf-config';
import type { ReactorPostFxMemoryInfo } from '../../../components/reactor/modules/reactor-postfx';
import type { AdaptiveRuntimeOverrides } from '../../../components/reactor/modules/reactor-quality-manager';
import type {
  AbortFrameReason,
  ActiveRenderExclusionReason,
  GpuTimingMode,
} from '../../../components/reactor/modules/reactor-runtime-profiler';
import type { UnifiedRestorationStepResult } from './unified-gpu-diagnostics.types';

export const MALI_ISOLATION_SCHEMA_VERSION = 'arc-100-v1' as const;

export type MaliVariantId =
  | 'V1'
  | 'V2'
  | 'V3'
  | 'V4'
  | 'V5'
  | 'V6'
  | 'V7'
  | 'V8'
  | 'V9'
  | 'V10'
  | 'V11';

export type MaliRunState = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';

export type MaliReportOutcomeStatus =
  | 'completed_with_confirmed_bottleneck'
  | 'no_significant_bottleneck_confirmed'
  | 'aborted_or_failed'
  | 'cancelled';

export type MaliStepKind =
  | 'baseline'
  | 'variant'
  | 'confirmatory_baseline'
  | 'confirmatory_variant';

export type MaliPbrReadiness = 'READY' | 'TIMEOUT';

export interface MaliVariantDefinition {
  id: MaliVariantId;
  label: string;
  category: string;
  parameterSummary: string;
  isCoupled: boolean;
  coupledFactorNote: string | null;
  configPatch: Partial<GraphicsConfig>;
  isDprProbe?: boolean;
}

export interface MaliExcludedFactorNote {
  factor: string;
  reason: string;
}

export interface MaliConfigDiffEntry {
  field: keyof GraphicsConfig;
  savedValue: unknown;
  effectiveValue: unknown;
}

export interface MaliDualConfigAudit {
  savedPreset: string;
  savedConfig: GraphicsConfig;
  preRunEffectiveConfig: GraphicsConfig;
  preRunAdaptiveOverrides: AdaptiveRuntimeOverrides;
  preRunAdaptiveStep: number;
  preRunAdaptiveReason: string | null;
  savedVsEffectiveDiffs: MaliConfigDiffEntry[];
  preRunAdaptiveDriftDetected: boolean;
  baselineFingerprint: string;
}

export interface MaliDprSkipDetails {
  baselineTargetDpr: GraphicsConfig['targetDpr'];
  variantTargetDpr: GraphicsConfig['targetDpr'];
  baselineEffectiveDpr: number;
  variantEffectiveDpr: number;
  baselineDrawingBufferWidth: number;
  baselineDrawingBufferHeight: number;
  variantDrawingBufferWidth: number;
  variantDrawingBufferHeight: number;
  drawingBufferAreaDeltaPercent: number;
}

export interface MaliStepMeasurement {
  stepId: string;
  kind: MaliStepKind;
  variantId: MaliVariantId | null;
  label: string;
  appliedConfig: GraphicsConfig;
  effectiveConfig: GraphicsConfig;
  effectiveDpr: number;
  effectiveRenderScale: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null;
  enabledPassLabels: string[];
  drawCallsAvg: number | null;
  trianglesLast: number | null;
  particleCountAvg: number | null;
  textureReadiness: MaliPbrReadiness;
  textureWaitMs: number;
  warmupFrames: number;
  warmupDurationMs: number;
  measurementElapsedMs: number;
  sampleCount: number;
  totalEventsObserved: number;
  excludedEventCount: number;
  hiddenIntervalCount: number;
  droppedIntervalCount: number;
  throttledIntervalCount: number;
  allLongStallCount: number;
  activeLongStallCount: number;
  avgFrameMs: number | null;
  p50FrameMs: number | null;
  iqrFrameMs: number | null;
  p95FrameMs: number | null;
  p99FrameMs: number | null;
  minFrameMs: number | null;
  maxFrameMs: number | null;
  fpsMedian: number | null;
  fpsAvg: number | null;
  cpuUpdateAvgMs: number | null;
  cpuUpdateP95Ms: number | null;
  cpuSubmitAvgMs: number | null;
  cpuSubmitP95Ms: number | null;
  cpuCombinedAvgMs: number | null;
  unaccountedFrameGapMs: number | null;
  gpuTimeMs: number | null;
  gpuTimerSupported: boolean;
  stepReliable: boolean;
  unreliableReasons: string[];
  skipped?: boolean;
  skipReason?: string | null;
}

export interface MaliVariantScreeningResult {
  variantId: MaliVariantId;
  label: string;
  category: string;
  parameterSummary: string;
  isCoupled: boolean;
  coupledFactorNote: string | null;
  status: 'MEASURED' | 'SKIPPED' | 'UNRELIABLE' | 'ABORTED';
  skipReason: string | null;
  dprProbeDetails: MaliDprSkipDetails | null;
  baselinePreStepId: string;
  variantStepId: string | null;
  baselinePostStepId: string | null;
  baselinePreP50Ms: number | null;
  baselinePostP50Ms: number | null;
  pairedBaselineP50Ms: number | null;
  variantP50Ms: number | null;
  deltaMedianMs: number | null;
  deltaPercent: number | null;
  fpsBeforeMedian: number | null;
  fpsAfterMedian: number | null;
  deltaFps: number | null;
  pairSpreadMs: number | null;
  noiseFloorMs: number | null;
  significanceThresholdMs: number | null;
  baselineDriftRatio: number | null;
  measurementReliable: boolean;
  unreliableReasons: string[];
  significantCandidate: boolean;
  cpuUpdateDeltaMs: number | null;
  cpuSubmitDeltaMs: number | null;
  unaccountedGapChangeMs: number | null;
  drawCallsDelta: number | null;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null;
}

export interface MaliConfirmatoryResult {
  variantId: MaliVariantId;
  label: string;
  reverseOrderIndex: number;
  screeningDeltaMedianMs: number | null;
  screeningDeltaPercent: number | null;
  confirmatoryBaselinePreP50Ms: number | null;
  confirmatoryBaselinePostP50Ms: number | null;
  confirmatoryPairedBaselineP50Ms: number | null;
  confirmatoryVariantP50Ms: number | null;
  confirmatoryDeltaMedianMs: number | null;
  confirmatoryDeltaPercent: number | null;
  confirmatoryNoiseFloorMs: number | null;
  confirmatorySignificanceThresholdMs: number | null;
  confirmatoryBaselineDriftRatio: number | null;
  measurementReliable: boolean;
  unreliableReasons: string[];
  effectConfirmed: boolean;
  confirmationReason: string;
  isCoupled: boolean;
  coupledFactorNote: string | null;
}

export interface MaliBottleneckRankingEntry {
  rank: number;
  variantId: MaliVariantId;
  label: string;
  isCoupled: boolean;
  coupledFactorNote: string | null;
  effectConfirmed: boolean;
  screeningDeltaMedianMs: number | null;
  screeningDeltaPercent: number | null;
  confirmatoryDeltaMedianMs: number | null;
  confirmatoryDeltaPercent: number | null;
  averagedConfirmedDeltaMs: number | null;
  cpuUpdateDeltaMs: number | null;
  cpuSubmitDeltaMs: number | null;
  unaccountedGapChangeMs: number | null;
  drawCallsDelta: number | null;
}

export type MaliStepFailurePhase =
  | 'config_apply'
  | 'dpr_probe'
  | 'pbr_wait'
  | 'warmup'
  | 'measurement';

export type MaliInvalidSampleReason =
  | Exclude<ActiveRenderExclusionReason, null>
  | 'non_frame_gpu_timing_mode'
  | 'invalid_sample_flag'
  | 'invalid_raw_interval';

export type MaliInvalidEventBreakdown = Record<MaliInvalidSampleReason, number>;

export interface MaliDiagnosticSampleRecord {
  seq: number;
  relativeTimestampMs: number;
  nowMs: number;
  gpuTimingMode: GpuTimingMode;
  isRenderSampleValid: boolean;
  activeRenderExclusionReason: ActiveRenderExclusionReason;
  rawFrameIntervalMs: number | null;
  boundedFrameIntervalMs: number | null;
  cpuUpdateMs: number | null;
  cpuSubmitMs: number | null;
  drawCalls: number;
}

export interface MaliProfilerCounterValues {
  counterEpoch: number | null;
  allRawIntervalCount: number;
  allLongStallCount: number;
  hiddenIntervalCount: number;
  droppedIntervalCount: number;
  throttledIntervalCount: number;
  rawFrameIntervalCount: number;
  activeLongStallCount: number;
  notifyHiddenPeriodCount: number | null;
  notifySchedulerPausedCount: number | null;
  notifyPacerThrottledCount: number | null;
  abortMeasuredFrameTotal: number | null;
  abortMeasuredFrameByReason: Record<AbortFrameReason, number> | null;
  contextLostEventCount: number | null;
}

export type MaliProfilerDeltaInvalidationReason =
  | 'missing_snapshot'
  | 'missing_diagnostic_counters'
  | 'counter_epoch_mismatch'
  | 'negative_counter_delta';

export interface MaliProfilerCounterDelta {
  deltaValid: boolean;
  invalidationReason: MaliProfilerDeltaInvalidationReason | null;
  before: MaliProfilerCounterValues | null;
  after: MaliProfilerCounterValues | null;
  delta: MaliProfilerCounterValues | null;
}

export interface MaliFailedStepDiagnostic {
  stepId: string;
  kind: MaliStepKind;
  variantId: MaliVariantId | null;
  label: string;
  failurePhase: MaliStepFailurePhase;
  errorMessage: string;
  requestedWarmupFrames: number;
  requestedWarmupMs: number;
  frameTimeoutMs: number;
  actualWarmupElapsedMs: number | null;
  actualMeasurementElapsedMs: number | null;
  stepElapsedMs: number;
  configApplyDurationMs: number | null;
  dprProbeDurationMs: number | null;
  pbrWaitDurationMs: number | null;
  textureReadiness: MaliPbrReadiness | null;
  totalEventsObserved: number;
  validEventCount: number;
  invalidEventCount: number;
  invalidEventsByReason: MaliInvalidEventBreakdown;
  retainedEventCap: number;
  retainedEventCount: number;
  droppedRetainedEventCount: number;
  eventsTruncated: boolean;
  events: MaliDiagnosticSampleRecord[];
  phaseProfilerCounters: MaliProfilerCounterDelta;
  stepProfilerCounters: MaliProfilerCounterDelta;
}

export interface MaliIsolationEnvironmentInfo {
  gpuVendor: string;
  gpuRenderer: string;
  isWebGL2: boolean;
  isSoftwareGl: boolean;
  maxSamples: number;
  maxTextureSize: number;
  maxAnisotropy: number;
  supportsHalfFloatColorBuffer: boolean;
  gpuTimerSupported: boolean;
  initialGpuTimingMode: GpuTimingMode | null;
  runtimeGpuTimingModeDuringRun: 'frame' | null;
  displayRefreshStatus: string | null;
  displayRefreshHz: number | null;
  observedRafHz: number | null;
  configuredTargetFps?: PerfTargetFps | null;
  userAgent: string | null;
}

export interface MaliIsolationProgressState {
  runState: MaliRunState;
  phaseLabel: string;
  currentStepId: string | null;
  currentStepIndex: number;
  totalStepsPlanned: number;
  progressPercent: number;
  elapsedMs: number;
  stageNumber?: 1 | 2 | null;
  stageLabel?: string;
  estimatedRemainingMs?: number | null;
}

export interface MaliIsolationReport {
  schemaVersion: typeof MALI_ISOLATION_SCHEMA_VERSION;
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  runState: MaliRunState;
  outcomeStatus: MaliReportOutcomeStatus;
  abortReason: string | null;
  environment: MaliIsolationEnvironmentInfo;
  baselineAudit: MaliDualConfigAudit;
  excludedFactors: MaliExcludedFactorNote[];
  steps: MaliStepMeasurement[];
  screeningResults: MaliVariantScreeningResult[];
  confirmatoryCandidates: MaliVariantId[];
  confirmatoryResults: MaliConfirmatoryResult[];
  rankedConfirmedBottlenecks: MaliBottleneckRankingEntry[];
  restorationStatus: 'PASS' | 'FAIL';
  restorationDurationMs?: number | null;
  restorationSteps: UnifiedRestorationStepResult[];
  restorationErrors: string[];
  warnings: string[];
  failedStep?: MaliFailedStepDiagnostic | null;
}

export interface RunMaliIsolationOptions {
  b0WarmupMinFrames?: number;
  b0WarmupMinMs?: number;
  stepWarmupMinFrames?: number;
  stepWarmupMinMs?: number;
  minValidSamples?: number;
  measureMinMs?: number;
  measureMaxMs?: number;
  pbrTimeoutMs?: number;
  pbrPollIntervalMs?: number;
  frameTimeoutMs?: number;
  variantIds?: MaliVariantId[];
}
