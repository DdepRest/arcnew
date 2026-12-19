import type { GraphicsConfig } from './graphics-presets';
import type { ReactorPostFxMemoryInfo } from '../../../components/reactor/modules/reactor-postfx';
import type {
  ReactorFrozenEnergyState,
  ReactorLightingDiagOverride,
  ReactorLightingGroupId,
  ReactorLightingGroupSnapshot,
} from '../../../components/reactor/modules/reactor-lighting-diag-override';
import type {
  MaliDualConfigAudit,
  MaliIsolationEnvironmentInfo,
  MaliPbrReadiness,
  MaliRunState,
  MaliStepKind,
} from './mali-isolation.types';
import type { UnifiedRestorationStepResult } from './unified-gpu-diagnostics.types';

export const LIGHTING_ISOLATION_SCHEMA_VERSION = 'arc-107-v1' as const;

export type LightingVariantId =
  | 'L1'
  | 'L2'
  | 'L3'
  | 'L4'
  | 'L5'
  | 'L6'
  | 'L7'
  | 'L8'
  | 'L9'
  | 'L10'
  | 'L_ALL_PERIPH';

export type LightingVariantRole =
  | 'performance_ofat'
  | 'radiometric_control'
  | 'coupled_control';

export type LightingReportOutcomeStatus =
  | 'completed_with_confirmed_lighting_bottleneck'
  | 'no_significant_lighting_bottleneck_confirmed'
  | 'aborted_or_failed'
  | 'cancelled';

export interface LightingVariantDefinition {
  id: LightingVariantId;
  label: string;
  targetGroupId: ReactorLightingGroupId | 'studio_lights' | 'peripheral_bundle';
  lightType: string;
  lightCount: number;
  role: LightingVariantRole;
  isCoupled: boolean;
  coupledFactorNote: string | null;
  requiresRectAreaCapability?: boolean;
  override: ReactorLightingDiagOverride;
}

export interface LightingPinFingerprint {
  effectiveConfig: GraphicsConfig;
  effectiveDpr: number;
  effectiveRenderScale: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null;
  enabledPassLabels: string[];
}

export interface LightingStepMeasurement {
  stepId: string;
  kind: MaliStepKind;
  lightingVariantId: LightingVariantId | null;
  role: LightingVariantRole | 'baseline';
  label: string;
  overrideApplied: ReactorLightingDiagOverride | null;
  appliedConfig: GraphicsConfig;
  effectiveConfig: GraphicsConfig;
  effectiveDpr: number;
  effectiveRenderScale: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  memoryTargetInfo: ReactorPostFxMemoryInfo | null;
  enabledPassLabels: string[];
  lightingSnapshot: ReactorLightingGroupSnapshot | null;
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
}

export interface LightingVariantScreeningResult {
  lightingVariantId: LightingVariantId;
  label: string;
  targetGroupId: LightingVariantDefinition['targetGroupId'];
  lightType: string;
  lightCount: number;
  role: LightingVariantRole;
  isCoupled: boolean;
  coupledFactorNote: string | null;
  status: 'MEASURED' | 'SKIPPED' | 'UNRELIABLE' | 'ABORTED';
  skipReason: string | null;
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
}

export interface LightingConfirmatoryResult {
  lightingVariantId: LightingVariantId;
  label: string;
  role: LightingVariantRole;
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
}

export interface LightingRankingEntry {
  rank: number;
  lightingVariantId: LightingVariantId;
  label: string;
  targetGroupId: LightingVariantDefinition['targetGroupId'];
  lightType: string;
  lightCount: number;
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

export interface LightingIsolationProgressState {
  runState: MaliRunState;
  phaseLabel: string;
  currentStepId: string | null;
  currentStepIndex: number;
  totalStepsPlanned: number;
  progressPercent: number;
  elapsedMs: number;
  stageNumber: 1 | 2 | null;
  stageLabel: string;
  estimatedRemainingMs: number | null;
}

export interface LightingInventorySummary {
  totalLightsExpected: 21;
  studioLightCount: 5;
  dynamicLightCount: 16;
  aliasNote: string;
  groups: Record<ReactorLightingGroupId, { totalCount: number; enabledCount: number }>;
  studioLightsEnabledCount: number;
}

export interface LightingIsolationReport {
  schemaVersion: typeof LIGHTING_ISOLATION_SCHEMA_VERSION;
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  runState: MaliRunState;
  outcomeStatus: LightingReportOutcomeStatus;
  abortReason: string | null;
  environment: MaliIsolationEnvironmentInfo;
  baselineAudit: MaliDualConfigAudit;
  frozenEnergyState: ReactorFrozenEnergyState | null;
  inventorySummary: LightingInventorySummary | null;
  preRunLightingSnapshot: ReactorLightingGroupSnapshot | null;
  steps: LightingStepMeasurement[];
  screeningResults: LightingVariantScreeningResult[];
  radiometricControlResults: LightingVariantScreeningResult[];
  coupledControlTriggered: boolean;
  coupledControlResult: LightingVariantScreeningResult | null;
  confirmatoryCandidates: LightingVariantId[];
  confirmatoryResults: LightingConfirmatoryResult[];
  rankedConfirmedLightingGroups: LightingRankingEntry[];
  restorationStatus: 'PASS' | 'FAIL';
  restorationDurationMs: number | null;
  restorationSteps: UnifiedRestorationStepResult[];
  restorationErrors: string[];
  warnings: string[];
}

export interface RunLightingIsolationOptions {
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
  variantIds?: LightingVariantId[];
}
