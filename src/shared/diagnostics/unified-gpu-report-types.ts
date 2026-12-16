export type UnifiedDiagnosticRunState =
  | 'idle'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type UnifiedDiagnosticItemStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED';

export type UnifiedDiagnosticOverallStatus = 'PASS' | 'WARN' | 'FAIL';

export type UnifiedDiagnosticPhaseId =
  | 'phase-1-preflight'
  | 'phase-2-gpu-capabilities'
  | 'phase-3-preset-benchmarks'
  | 'phase-4-aa-verification'
  | 'phase-5-lighting-validation'
  | 'phase-6-restoration';

export type UnifiedPresetId =
  | 'Eco'
  | 'Balanced'
  | 'HighFidelity'
  | 'Cinematic'
  | 'Ultra';

export type UnifiedLightingStageId =
  | 'production'
  | 'neutral-combined'
  | 'neutral-direct-only'
  | 'pmrem-only'
  | 'production-grayscale';

export type UnifiedTextureReadinessState = 'READY' | 'TIMEOUT' | 'SKIPPED';

export type UnifiedRestorationStepId =
  | 'R1'
  | 'R2'
  | 'R3'
  | 'R4'
  | 'R5'
  | 'R6'
  | 'R7'
  | 'R8';

export interface UnifiedDiagnosticPhaseResult {
  id: UnifiedDiagnosticPhaseId;
  index: number;
  titleRu: string;
  status: UnifiedDiagnosticItemStatus;
  summary: string;
  failureReason: string | null;
  startedAtIso: string | null;
  completedAtIso: string | null;
  durationMs: number;
}

export type UnifiedBuildCommitSource = 'env' | 'git' | 'file' | 'unknown';

export interface UnifiedRuntimeEnvironmentInfo {
  appVersion: string | null;
  buildCommit: string;
  buildCommitSource: UnifiedBuildCommitSource;
  platform: string | null;
  osRelease: string | null;
  arch: string | null;
  electronVersion: string | null;
  chromeVersion: string | null;
  nodeVersion: string | null;
  webglState: 'available' | 'lost' | 'unavailable';
  gpuAuditBridgeReady: boolean;
  validationPortReady: boolean;
  renderGateFramesVerified: boolean;
  completedFramesDelta: number;
}

export interface UnifiedGpuCapabilitiesInfo {
  vendor: string;
  rendererName: string;
  isWebGL2: boolean;
  isSoftwareGl: boolean;
  supportsHalfFloatColorBuffer: boolean;
  supportsDisjointTimerQuery: boolean;
  supportsShadows: boolean;
  maxTextureSize: number;
  maxAnisotropy: number;
  maxSamples: number;
  supportedMsaaTiersHalfFloat: number[];
  supportedMsaaTiersUnsignedByte: number[];
}

export interface UnifiedPostFxAaLiveState {
  renderTarget1Samples: number;
  renderTarget2Samples: number;
  renderTarget1TextureType: number;
  renderTarget2TextureType: number;
  fxaaPassEnabled: boolean;
}

export interface UnifiedPresetBenchmarkResult {
  presetId: UnifiedPresetId;
  labelRu: string;
  status: UnifiedDiagnosticItemStatus;
  reason: string | null;
  textureReadiness: UnifiedTextureReadinessState;
  requestedTextureResolution: number;
  expectedPbrTier: number;
  activePbrTier: number;
  textureWaitMs: number;
  avgFps: number | null;
  minFps: number | null;
  avgFrameTimeMs: number | null;
  p95FrameTimeMs: number | null;
  p99FrameTimeMs: number | null;
  threeUpdateTimeMs: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  sampleCount: number;
  renderedFrameDelta: number;
  allRawIntervalCount?: number;
  allLongStallCount?: number;
  hiddenIntervalCount?: number;
  droppedIntervalCount?: number;
  throttledIntervalCount?: number;
  rawFrameIntervalCount?: number;
  activeLongStallCount?: number;
  cpuLoadPercent: number | null;
  gpuLoadPercent: number | null;
  effectiveRenderScale: number | null;
  requestedMsaaSamples?: number | null;
  effectiveMsaaSamples: number | null;
  effectiveFxaaEnabled: boolean | null;
  fxaaFallbackActive?: boolean;
  effectiveColorBufferPrecision: 'halfFloat' | 'unsignedByte' | null;
  liveAaState: UnifiedPostFxAaLiveState | null;
}

export interface UnifiedAaVerificationResult {
  presetId: UnifiedPresetId;
  labelRu: string;
  status: UnifiedDiagnosticItemStatus;
  reason: string | null;
  requestedColorBufferPrecision: 'halfFloat' | 'unsignedByte';
  effectiveColorBufferPrecision: 'halfFloat' | 'unsignedByte';
  expectedTextureType: number;
  renderTarget1TextureType: number | null;
  renderTarget2TextureType: number | null;
  requestedMsaaSamples: number;
  expectedResolvedMsaa: number;
  runtimeEffectiveMsaa: number | null;
  renderTarget1Samples: number | null;
  renderTarget2Samples: number | null;
  requestedFxaaEnabled: boolean;
  expectedFxaaEnabled: boolean;
  actualFxaaPassEnabled: boolean | null;
  hardwareClampedMsaa: boolean;
  zeroMsaaAndFxaaDisabled: boolean;
  invariantsPassed: boolean;
}

export interface UnifiedMaterialPbrAuditEntry {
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

export interface UnifiedLightingStageResult {
  stageId: UnifiedLightingStageId;
  index: number;
  labelRu: string;
  diagnosticMode: 'production' | 'neutral-combined' | 'neutral-direct-only' | 'pmrem-only';
  grayscaleEnabled: boolean;
  status: UnifiedDiagnosticItemStatus;
  reason: string | null;
  checkpointAPassed: boolean;
  checkpointBPassed: boolean;
  checkpointCPassed: boolean;
  configDriftDetected: boolean;
  baselineFingerprintMatch: boolean;
  completedFramesDelta: number;
  durationMs: number;
  bloomPassEnabled: boolean | null;
  bloomPassStrength: number | null;
  hasSceneEnvironment: boolean | null;
  drawingBufferWidth: number | null;
  drawingBufferHeight: number | null;
  sceneCalls: number | null;
  sceneTriangles: number | null;
  composerTotalCalls: number | null;
  activeDirectionalLights: number | null;
  activeHemisphereLights: number | null;
  activeSpotLights: number | null;
  activePointLights: number | null;
  activePbrTier: number | null;
  pbrAudit: UnifiedMaterialPbrAuditEntry[];
  screenshotDataUrl: string | null;
}

export interface UnifiedRestorationStepResult {
  stepId: UnifiedRestorationStepId;
  titleRu: string;
  status: UnifiedDiagnosticItemStatus;
  detail: string;
  errors: string[];
}

export interface UnifiedSafetyOverrideInfo {
  occurred: boolean;
  reason: string | null;
  initialEmergencyStopGeneration: number;
  finalEmergencyStopGeneration: number;
}

export interface UnifiedWindowsGpuDiagnosticReport {
  schemaVersion: 'arc-068-v1';
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  runState: UnifiedDiagnosticRunState;
  overallStatus: UnifiedDiagnosticOverallStatus;
  restorationStatus: 'PASS' | 'FAIL';
  summaryRu: string;
  advisoryRecommendedPreset: UnifiedPresetId | null;
  advisoryRecommendationReason: string;
  userSavedPreset: UnifiedPresetId;
  lightingValidationPreset?: UnifiedPresetId;
  userGraphicsModified: boolean;
  safetyOverride: UnifiedSafetyOverrideInfo;
  runtimeInfo: UnifiedRuntimeEnvironmentInfo;
  gpuCapabilities: UnifiedGpuCapabilitiesInfo | null;
  phases: UnifiedDiagnosticPhaseResult[];
  presetBenchmarks: UnifiedPresetBenchmarkResult[];
  aaVerifications: UnifiedAaVerificationResult[];
  lightingStages: UnifiedLightingStageResult[];
  restorationSteps: UnifiedRestorationStepResult[];
  restorationErrors: string[];
  warnings: string[];
}

export interface ExportDiagnosticsHtmlRequest {
  format: 'html';
  reportData: UnifiedWindowsGpuDiagnosticReport;
  defaultFilename?: string;
}

export interface ExportDiagnosticsResponse {
  success: boolean;
  exportedFormat?: 'json' | 'html';
  filePath?: string;
  canceled?: boolean;
  error?: string;
}
