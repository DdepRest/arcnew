import type { TabName } from '../../../../shared/types/ui';
import type { QualityManagerStateSnapshot } from '../../../components/reactor/modules/reactor-quality-manager';
import type {
  ReactorGpuAuditBridge,
  ReactorValidationCapturePort,
  Stage1ManualOverrideSnapshot,
} from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode } from '../../../components/reactor/modules/reactor-runtime-profiler';
import type { ReactorLightingGroupSnapshot } from '../../../components/reactor/modules/reactor-lighting-diag-override';
import type { DiagnosticLockOwner } from './diagnostic-execution-lock';
import type { DiagnosticStageMode } from '../composables/useRenderBottleneckDiag';
import type {
  AdaptiveRuntimeState,
  DiagnosticStoreRestorationPayload,
  GraphicsRenderScale,
  LegacyGraphicsQuality,
} from '../stores/settings.store';
import type { GraphicsConfig, GraphicsPreset } from './graphics-presets';
import type {
  UnifiedDiagnosticPhaseId,
  UnifiedRestorationStepResult,
} from '../../../../shared/diagnostics/unified-gpu-report-types';

export * from '../../../../shared/diagnostics/unified-gpu-report-types';

export interface RawGraphicsStorageSnapshot {
  presetV10: string | null;
  configV10: string | null;
  userSelectedV10: string | null;
}

export interface UserDiagnosticStateSnapshot {
  graphicsPreset: GraphicsPreset;
  graphicsConfig: GraphicsConfig;
  hasUserSelectedGraphicsPreset: boolean;
  graphicsQuality: LegacyGraphicsQuality;
  renderScale: GraphicsRenderScale;
  adaptiveRuntimeState: AdaptiveRuntimeState;
  rawGraphicsStorage: RawGraphicsStorageSnapshot;
  showcaseActive: boolean;
  showcaseRemainingSec: number;
  showcasePreviousTab: TabName | null;
  showcaseEmergencyStopGenAtStart: number;
  isShowcasePaused: boolean;
  qualityManagerSnapshot: QualityManagerStateSnapshot;
  hadPreRunStage1ManualOverrides: boolean;
  baselineRawListenerCount: number;
  baselineSampleSubscriberCount: number;
  baselinePendingFrameWaiterCount: number;
  initialGpuTimingMode?: GpuTimingMode | null;
  uiActiveTab: TabName;
  activeBottleneckStage: DiagnosticStageMode;
  ecoOverrideActiveAtStart: boolean;
}

export interface UnifiedDiagnosticProgressState {
  currentPhaseId: UnifiedDiagnosticPhaseId | null;
  currentStepLabel: string;
  progressPercent: number;
  elapsedMs: number;
}

export interface RunUnifiedDiagnosticsOptions {
  lightingPreset?: GraphicsPreset;
  presetPostPbrFrames?: number;
  presetStabilizationMs?: number;
  presetMeasurementMs?: number;
  lightingSettleFrames?: number;
  pbrTimeoutMs?: number;
  pbrPollIntervalMs?: number;
  frameTimeoutMs?: number;
  presetSettleFrames?: number;
  presetSampleFrames?: number;
}

export interface RestorationSettingsStorePort {
  graphicsPreset: string;
  graphicsConfig: GraphicsConfig;
  hasUserSelectedGraphicsPreset: boolean;
  graphicsQuality: string;
  renderScale: number;
  adaptiveRuntimeState: AdaptiveRuntimeState;
  showcaseActive: boolean;
  showcaseRemainingSec: number;
  showcasePreviousTab: TabName | null;
  isShowcasePaused: boolean;
  getShowcaseEmergencyStopGeneration: () => number;
  restoreDiagnosticStateSnapshot: (payload: DiagnosticStoreRestorationPayload) => void;
  updateAdaptiveRuntimeState: (patch: Partial<AdaptiveRuntimeState>) => void;
}

export interface RestorationUiStorePort {
  activeTab: TabName;
}

export interface TransactionalRestorationContext {
  snapshot: UserDiagnosticStateSnapshot | null;
  capturePort: ReactorValidationCapturePort | null;
  gpuBridge: ReactorGpuAuditBridge | null;
  settingsStore: RestorationSettingsStorePort;
  uiStore: RestorationUiStorePort;
  ecoStore: { isDiagnosticEcoOverrideActive: boolean };
  getActiveRawListenerCleanup: () => (() => void) | null;
  clearActiveRawListenerCleanup: () => void;
  getActiveValidationSnapshot: () => Stage1ManualOverrideSnapshot | null;
  clearActiveValidationSnapshot: () => void;
  getReleaseShowcasePauseToken: () => (() => void) | null;
  clearReleaseShowcasePauseToken: () => void;
  getReleaseValidationGate: () => (() => void) | null;
  clearReleaseValidationGate: () => void;
  getReleaseEcoOverride: () => (() => void) | null;
  clearReleaseEcoOverride: () => void;
  lockOwner?: DiagnosticLockOwner;
  gpuTimingModeToRestore?: GpuTimingMode | null;
  preRunLightingSnapshot?: ReactorLightingGroupSnapshot | null;
  warnings: string[];
}

export interface TransactionalRestorationOutcome {
  restorationSteps: UnifiedRestorationStepResult[];
  restorationErrors: string[];
  restorationStatus: 'PASS' | 'FAIL';
  safetyOverrideReason: string | null;
}
