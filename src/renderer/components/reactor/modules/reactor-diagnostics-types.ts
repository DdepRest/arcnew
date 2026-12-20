import type { GraphicsConfig, GraphicsLightTier } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { AdaptiveRuntimeOverrides, QualityManagerStateSnapshot } from './reactor-quality-manager';
import type { Stage1DiagnosticMode } from './reactor-neutral-only-diagnostic';
import type { PbrTextureTier } from './reactor-texture-registry';
import type {
  ReactorPostFxAntialiasingState,
  ReactorPostFxMemoryInfo,
} from './reactor-postfx';
import type {
  ActiveRenderExclusionReason,
  GpuTimingMode,
  RuntimeProfilerSnapshot,
} from './reactor-runtime-profiler';
import type { DisplayRefreshState, ObservedRafCadence } from './reactor-frame-scheduler';
import type {
  BenchmarkCancelReason,
  BenchmarkCopyResult,
  BenchmarkReport,
  BenchmarkReportFormat,
  BenchmarkRunOptions,
  BenchmarkStatusSnapshot,
} from './reactor-benchmark.types';
import type {
  ReactorFrozenEnergyState,
  ReactorLightingDiagOverride,
  ReactorLightingGroupSnapshot,
  ReactorRgbColor,
} from './reactor-lighting-diag-override';

export type { Stage1DiagnosticMode };
export type Stage1ViewPreset = 'default' | 'front' | 'oblique' | 'chamber' | 'materials';

export type DiagnosticStageStatus = 'PENDING' | 'PASS' | 'FAIL' | 'CONFIG_DRIFT' | 'SKIPPED';
export type DiagnosticReportStatus = 'PASS' | 'PARTIAL' | 'FAIL';
export type WebglRuntimeState = 'available' | 'lost' | 'unavailable';

export interface DiagnosticFrameSampleEvent {
  nowMs: number;
  gpuTimingMode: GpuTimingMode;
  rawFrameIntervalMs: number | null;
  boundedFrameIntervalMs: number | null;
  activeRenderExclusionReason: ActiveRenderExclusionReason;
  isRenderSampleValid: boolean;
  cpuUpdateMs: number | null;
  cpuSubmitMs: number | null;
  particleCount: number | null;
  drawCalls: number;
  cpuLoadPercent: number | null;
  gpuLoadPercent: number | null;
}

export interface ReactorValidationCapturePort {
  acquireValidationRenderGate: () => () => void;
  isValidationRenderGateActive: () => boolean;
  acquireQualityWatcherSuppression: () => () => void;
  isQualityWatcherSuppressed: () => boolean;
  setTransientDiagnosticConfig: (config: GraphicsConfig | null) => void;
  getTransientDiagnosticConfig: () => GraphicsConfig | null;
  getQualityManagerSnapshot: () => QualityManagerStateSnapshot;
  restoreQualityManagerSnapshot: (snapshot: QualityManagerStateSnapshot) => void;
  getEffectiveGraphicsConfig: () => GraphicsConfig;
  getGpuCapabilities: () => GpuCapabilities;
  getAntialiasingState: () => ReactorPostFxAntialiasingState;
  getActivePbrTier: () => PbrTextureTier;
  getExpectedPbrTier: (requestedResolution: number) => PbrTextureTier;
  enterValidationSession: () => Stage1ManualOverrideSnapshot;
  applyValidationStageMode: (mode: Stage1DiagnosticMode, grayscale: boolean) => void;
  captureValidationSnapshot: () => Stage1CapturedFrameSnapshot;
  exitValidationSession: (snapshot: Stage1ManualOverrideSnapshot) => Stage1RestorationResult;
  isValidationIsolationActive: () => boolean;
  isLazyIsolationHelperAllocated: () => boolean;
  subscribeDiagnosticFrameSamples?: (
    listener: (sample: DiagnosticFrameSampleEvent) => void
  ) => () => void;
  getMemoryTargetInfo?: () => ReactorPostFxMemoryInfo;
  getEffectiveDpr?: () => number;
  getDiagnosticFrameSampleSubscriberCount?: () => number;
  setTransientLightingOverride?: (override: ReactorLightingDiagOverride | null) => void;
  getTransientLightingOverride?: () => ReactorLightingDiagOverride | null;
  setDiagnosticFrozenEnergyState?: (state: ReactorFrozenEnergyState | null) => void;
  getDiagnosticFrozenEnergyState?: () => ReactorFrozenEnergyState | null;
  getLightingGroupSnapshot?: () => ReactorLightingGroupSnapshot | null;
  restoreLightingGroupSnapshot?: (snapshot: ReactorLightingGroupSnapshot) => void;
  captureCurrentLightColor?: () => ReactorRgbColor | null;
  getPrefersReducedMotion?: () => boolean;
}

export interface Stage1ManualOverrideSnapshot {
  activeView: Stage1ViewPreset;
  bloomOverride: boolean | null;
  neutralStudioEnabled: boolean;
  swatchesVisible: boolean;
  diagnosticMode: Stage1DiagnosticMode;
  grayscaleEnabled: boolean;
}

export interface Stage1RestorationResult {
  ok: boolean;
  errors: string[];
}

export interface Stage1LightCounts {
  directionalTotal: number;
  directionalActive: number;
  hemisphereTotal: number;
  hemisphereActive: number;
  spotTotal: number;
  spotActive: number;
  pointTotal: number;
  pointActive: number;
  rectAreaTotal: number;
  rectAreaActive: number;
}

export interface Stage1PbrAuditEntry {
  name: string;
  metalness: number;
  roughness: number;
  envMapIntensity: number;
  hasMap: boolean;
  mapColorSpace: string | null;
  hasNormalMap: boolean;
  hasRoughnessMap: boolean;
  roughnessColorSpace: string | null;
  hasAoMap: boolean;
}

export interface Stage1SceneStats {
  rendererRender: {
    sceneCalls: number;
    sceneTriangles: number;
    scenePoints: number;
    sceneLines: number;
    composerTotalCalls: number;
    composerTotalTriangles: number;
  };
  totalMeshes: number;
  instancedMeshes: number;
  totalInstances: number;
  pointLights: number;
  lights: Stage1LightCounts;
  rendererMemory: {
    geometries: number;
    textures: number;
  };
  textureStats: {
    activeTier: PbrTextureTier;
    cachedTiers: PbrTextureTier[];
    hybridAssetsUsed: boolean;
  };
  hasSceneEnvironment: boolean;
  pbrAudit: Stage1PbrAuditEntry[];
}

export interface Stage1CanvasInfo {
  cssWidth: number;
  cssHeight: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  windowDpr: number;
  rendererPixelRatio: number;
  effectiveDpr: number;
  effectiveRenderScale: number;
}

export interface Stage1CapturedFrameSnapshot {
  ok: boolean;
  screenshotDataUrl: string | null;
  failureReason: string | null;
  diagnosticMode: Stage1DiagnosticMode;
  grayscaleEnabled: boolean;
  bloomPassEnabled: boolean;
  bloomPassStrength: number;
  canvasInfo: Stage1CanvasInfo;
  sceneStats: Stage1SceneStats;
}

/**
 * Public DevTools bridge (`window.__reactorStage1Debug`).
 * Does NOT expose internal automation or render-lease methods.
 */
export interface ReactorStage1DebugBridge {
  setView: (preset: Stage1ViewPreset) => Stage1ViewPreset;
  setBloomOverride: (enabled: boolean | null) => boolean | null;
  setNeutralStudioMode: (
    enabled: boolean,
    showSwatches?: boolean
  ) => { neutralStudioEnabled: boolean; swatchesVisible: boolean };
  setDiagnosticMode: (mode: Stage1DiagnosticMode) => Stage1DiagnosticMode;
  getDiagnosticMode: () => Stage1DiagnosticMode;
  setNeutralOnlyLightingMode: (enabled: boolean) => boolean;
  setGrayscaleMode: (enabled: boolean) => boolean;
  isGrayscaleMode: () => boolean;
  getSceneStats: () => Stage1SceneStats;
  reset: () => void;
}

/**
 * Internal-only controller registered in module-scoped `reactor-stage1-diagnostics-registry.ts`.
 * Never exposed on `window`.
 */
export interface Stage1AutomationController {
  acquireRenderLease: () => () => void;
  releaseRenderLease: () => void;
  isRenderLeaseActive: () => boolean;
  getOverrideSnapshot: () => Stage1ManualOverrideSnapshot;
  beginAutomatedRun: () => Stage1ManualOverrideSnapshot;
  applyAutomatedStageMode: (mode: Stage1DiagnosticMode, grayscale: boolean) => void;
  captureStageSnapshot: () => Stage1CapturedFrameSnapshot;
  restoreAutomatedRun: (snapshot: Stage1ManualOverrideSnapshot) => Stage1RestorationResult;
}

export interface ReactorRuntimeDimensions {
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  bloomTargetWidth: number;
  bloomTargetHeight: number;
}

export interface ReactorGpuAuditBridge {
  vendor: string;
  renderer: string;
  powerPreference: string;
  capabilities: GpuCapabilities;
  getEffectiveConfig: () => GraphicsConfig | null;
  getEffectiveRenderScale: () => number | null;
  getPixelRatio: () => number | null;
  getAdaptiveOverrides: () => AdaptiveRuntimeOverrides | null;
  getRuntimeDimensions: () => ReactorRuntimeDimensions | null;
  getWebglState: () => WebglRuntimeState;
  getInfo: () => {
    calls: number;
    triangles: number;
    points: number;
    lines: number;
    frame: number;
    geometries: number;
    textures: number;
  };
  getRuntimeProfilerSnapshot?: () => RuntimeProfilerSnapshot | null;
  getDisplayRefreshState?: () => DisplayRefreshState | null;
  getObservedRafCadence?: () => ObservedRafCadence | null;
  setGpuTimingMode?: (mode: GpuTimingMode) => void;
  getEnabledPassLabels?: () => string[];
  runBenchmark?: (options?: BenchmarkRunOptions) => Promise<BenchmarkReport>;
  cancelBenchmark?: (reason?: BenchmarkCancelReason) => void;
  getBenchmarkStatus?: () => BenchmarkStatusSnapshot;
  getLastBenchmarkReport?: () => BenchmarkReport | null;
  formatBenchmarkReport?: (
    format?: BenchmarkReportFormat,
    report?: BenchmarkReport | null
  ) => string | null;
  copyBenchmarkReport?: (
    format?: BenchmarkReportFormat,
    report?: BenchmarkReport | null
  ) => Promise<BenchmarkCopyResult>;
}

export interface NormalizedAdaptiveOverrides {
  renderScale: number | null;
  disableAo: boolean;
  bloomResolutionScale: number | null;
  particleDensityCap: number | null;
  disableVolumetricRays: boolean;
  dynamicPointLights: GraphicsLightTier | null;
  disableExtraLights: boolean;
}

export interface RuntimeRenderParametersSnapshot {
  webglState: WebglRuntimeState;
  effectiveConfig: GraphicsConfig;
  effectiveRenderScale: number;
  rendererPixelRatio: number;
  effectiveBloomResolutionScale: number;
  adaptiveOverrides: NormalizedAdaptiveOverrides;
  dimensions: ReactorRuntimeDimensions;
}

export interface CapturedGraphicsConfigSnapshot {
  preset: string;
  qualityTier: string;
  showcaseActive: boolean;
  requestedStoreConfig: GraphicsConfig | null;
  storeConfigValid: boolean;
  runtimeConfigAvailable: boolean;
  runtimeTelemetryError: string | null;
  runtimeEffectiveConfig: GraphicsConfig | null;
  runtimeParameters: RuntimeRenderParametersSnapshot | null;
  fingerprint: string | null;
}

export interface ReactorDiagnosticStageResult {
  index: number;
  id: string;
  label: string;
  description: string;
  diagnosticMode: Stage1DiagnosticMode;
  grayscaleEnabled: boolean;
  status: DiagnosticStageStatus;
  configDrift: boolean;
  failureReason: string | null;
  startedAtIso: string | null;
  completedAtIso: string | null;
  durationMs: number;
  startFrameCount: number;
  endFrameCount: number;
  screenshotDataUrl: string | null;
  bloomPassEnabled: boolean | null;
  bloomPassStrength: number | null;
  canvasInfo: Stage1CanvasInfo | null;
  sceneStats: Stage1SceneStats | null;
  capturedConfig: CapturedGraphicsConfigSnapshot | null;
}

export interface ReactorDiagnosticsSuiteReport {
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  overallStatus: DiagnosticReportStatus;
  configDriftDetected: boolean;
  baselineRuntimeAvailable: boolean;
  baselineFailureReason: string | null;
  restorationStatus: 'PASS' | 'FAIL';
  restorationErrors: string[];
  warnings: string[];
  buildMeta: {
    version: string;
    commit: string;
    commitSource: string;
  };
  gpuInfo: {
    vendor: string;
    renderer: string;
    webglVersion: string;
    isSoftwareGl: boolean;
    supportsHalfFloatColorBuffer: boolean;
    maxSamples: number;
    maxAnisotropy: number;
    maxTextureSize: number;
  };
  baselineConfig: CapturedGraphicsConfigSnapshot;
  stages: ReactorDiagnosticStageResult[];
}
