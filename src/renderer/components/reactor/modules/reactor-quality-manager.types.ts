import type {
  GraphicsConfig,
  GraphicsPmremQuality,
} from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { ReactorTextureRegistry } from './reactor-texture-registry';
import type { PmremApplyReport } from './reactor-environment';
import type { GpuTimingMode } from './reactor-runtime-profiler';
import type { IntentionalThrottleReason } from './reactor-frame-scheduler';
import type { BottleneckClass } from './reactor-bottleneck-classifier';

export type { IntentionalThrottleReason };

export interface AdaptiveFrameSampleInput {
  fps: number | null;
  threeUpdateTimeMs: number | null;
  nowMs: number;
  autoAdjustGraphics: boolean;
  isDiagnosticActive: boolean;
  isHighComputeLoad: boolean;
  isEcoIdleThrottled: boolean;
  expectedTargetFps: number;
  intentionalThrottleReason: IntentionalThrottleReason;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  gpuSampleValid?: boolean;
  gpuSampleAgeMs?: number | null;
  gpuTimerSupported?: boolean;
  frameIntervalP50Ms?: number | null;
  frameIntervalSampleCount?: number | null;
  frameIntervalP95Ms?: number | null;
  displayRefreshHz?: number | null;
  displayRefreshStatus?: 'known' | 'unknown';
  gpuTimingMode?: GpuTimingMode;
}

export interface AdaptiveRuntimeOverrides {
  renderScale?: number | null;
  bloomResolutionScale?: GraphicsConfig['bloomResolutionScale'] | null;
  gtaoResolutionScale?: number | null;
  shadowQuality?: GraphicsConfig['shadowQuality'] | null;
  aoMode?: GraphicsConfig['aoMode'] | null;
  disableAo?: boolean;
  msaaSamples?: GraphicsConfig['msaaSamples'] | null;
  fxaaEnabled?: boolean | null;
  dofEnabled?: boolean | null;
  volumetricRays?: boolean | null;
  disableVolumetricRays?: boolean;
  dynamicPointLights?: GraphicsConfig['dynamicPointLights'] | null;
  disableExtraLights?: boolean;
  particleDensityCap?: GraphicsConfig['particleDensity'] | null;
}

export interface QualityManagerStateSnapshot {
  baseConfig: GraphicsConfig;
  showcaseOverrideActive: boolean;
  transientDiagnosticConfig: GraphicsConfig | null;
  currentStep: number;
  adaptiveOverrides: AdaptiveRuntimeOverrides;
  lowFpsStreak: number;
  highFpsStreak: number;
  activeReason: string | null;
  remainingWarmupMs: number;
  remainingCooldownMs: number;
  oscillationDamping?: 1 | 2 | 4;
  lastRecoveredFromStep?: number | null;
  msSinceLastRecover?: number | null;
  degradeSustainedMs?: number;
  recoverSustainedMs?: number;
  stableStepMs?: number;
}

export type AdaptiveTelemetryObserverEvent =
  | {
      kind: 'headroom_confirmed' | 'headroom_lost';
      fromStep: number;
      toStep: number;
      bottleneck: BottleneckClass;
      headroomConfirmed: boolean;
      headroomStreak: number;
    }
  | {
      kind: 'step_degraded';
      fromStep: number;
      toStep: number;
      bottleneck: BottleneckClass;
      headroomConfirmed: boolean;
      preResetLowFpsStreak: number;
    }
  | {
      kind: 'step_recovered';
      fromStep: number;
      toStep: number;
      bottleneck: BottleneckClass;
      headroomConfirmed: boolean;
      preResetHighFpsStreak: number;
      timerlessRecoveryEligible: boolean;
    };

export type AdaptiveTelemetryObserver = (event: AdaptiveTelemetryObserverEvent) => void;

export type BenchmarkExitInstruction =
  | { kind: 'restore_snapshot'; snapshot: QualityManagerStateSnapshot }
  | { kind: 'apply_user_state'; baseConfig: GraphicsConfig; showcaseActive: boolean };

export interface GraphicsQualityManager {
  readonly capabilities: GpuCapabilities;
  readonly textureRegistry: ReactorTextureRegistry;
  applyBaseConfig: (rawConfig: GraphicsConfig) => void;
  setShowcaseOverride: (active: boolean) => void;
  setTransientDiagnosticConfig: (config: GraphicsConfig | null) => void;
  getTransientDiagnosticConfig: () => GraphicsConfig | null;
  setBenchmarkBaseConfig: (rawConfig: GraphicsConfig, options?: { adaptiveWarmupMs?: number }) => void;
  isBenchmarkModeActive: () => boolean;
  resetBenchmarkAdaptiveLadder: (warmupMs?: number) => void;
  exitBenchmarkMode: (instruction: BenchmarkExitInstruction) => void;
  getEnvironmentQuality: () => GraphicsPmremQuality | null;
  isEnvironmentQualityCached: (quality: GraphicsPmremQuality) => boolean;
  isEnvironmentTextureBound: () => boolean;
  getLastPmremApplyReport: () => PmremApplyReport | null;
  getQualityManagerSnapshot: () => QualityManagerStateSnapshot;
  restoreQualityManagerSnapshot: (snapshot: QualityManagerStateSnapshot) => void;
  setAdaptiveOverrides: (overrides: AdaptiveRuntimeOverrides) => void;
  getAdaptiveOverrides: () => AdaptiveRuntimeOverrides;
  getEffectiveConfig: () => GraphicsConfig;
  getEffectiveConfigRef: () => Readonly<GraphicsConfig>;
  getRequestedMsaaSamples?: () => number;
  getConfigVersion: () => number;
  getEffectiveRenderScale: () => number;
  getDegradationStep: () => number;
  getBottleneckState: () => {
    kind: BottleneckClass;
    confidence: number;
    headroomConfirmed: boolean;
  };
  setAdaptiveTelemetryObserver?: (observer: AdaptiveTelemetryObserver | null) => void;
  evaluateAdaptiveFrameSample: (sample: AdaptiveFrameSampleInput) => {
    changed: boolean;
    step: number;
    activeReason: string | null;
    bottleneck: BottleneckClass;
    headroomConfirmed: boolean;
  };
  dispose: () => void;
}
