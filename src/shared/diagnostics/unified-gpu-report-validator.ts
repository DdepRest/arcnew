import type {
  UnifiedAaVerificationResult, UnifiedBuildCommitSource, UnifiedDiagnosticItemStatus,
  UnifiedDiagnosticOverallStatus, UnifiedDiagnosticPhaseId, UnifiedDiagnosticPhaseResult,
  UnifiedDiagnosticRunState, UnifiedGpuCapabilitiesInfo, UnifiedLightingStageId,
  UnifiedLightingStageResult, UnifiedMaterialPbrAuditEntry, UnifiedPresetBenchmarkResult,
  UnifiedPresetId, UnifiedRestorationStepId, UnifiedRestorationStepResult,
  UnifiedRuntimeEnvironmentInfo, UnifiedSafetyOverrideInfo, UnifiedTextureReadinessState,
  UnifiedWindowsGpuDiagnosticReport,
} from './unified-gpu-report-types';

export const UNIFIED_REPORT_MAX_PNG_BYTES = 5 * 1024 * 1024;
export const UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES = 12 * 1024 * 1024;
export const MAX_UNIFIED_REPORT_BYTES = 25 * 1024 * 1024;

export const EXPECTED_PHASE_IDS: readonly UnifiedDiagnosticPhaseId[] = [
  'phase-1-preflight',
  'phase-2-gpu-capabilities',
  'phase-3-preset-benchmarks',
  'phase-4-aa-verification',
  'phase-5-lighting-validation',
  'phase-6-restoration',
] as const;

export const EXPECTED_PRESET_IDS: readonly UnifiedPresetId[] = [
  'Eco', 'Balanced', 'HighFidelity', 'Cinematic', 'Ultra',
] as const;

export const EXPECTED_LIGHTING_STAGE_IDS: readonly UnifiedLightingStageId[] = [
  'production', 'neutral-combined', 'neutral-direct-only', 'pmrem-only', 'production-grayscale',
] as const;

export const EXPECTED_RESTORATION_STEP_IDS: readonly UnifiedRestorationStepId[] = [
  'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8',
] as const;

const PNG_PREFIX = 'data:image/png;base64,';
const BASE64_CHARS_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_ASCII = [0x49, 0x48, 0x44, 0x52] as const;

const ALLOWED_RUN_STATES = new Set<UnifiedDiagnosticRunState>(['idle', 'running', 'completed', 'failed', 'cancelled']);
const ALLOWED_ITEM_STATUSES = new Set<UnifiedDiagnosticItemStatus>(['PASS', 'WARN', 'FAIL', 'SKIPPED']);
const ALLOWED_OVERALL_STATUSES = new Set<UnifiedDiagnosticOverallStatus>(['PASS', 'WARN', 'FAIL']);
const ALLOWED_COMMIT_SOURCES = new Set<UnifiedBuildCommitSource>(['env', 'git', 'file', 'unknown']);
const ALLOWED_TEXTURE_READINESS = new Set<UnifiedTextureReadinessState>(['READY', 'TIMEOUT', 'SKIPPED']);
const ALLOWED_DIAGNOSTIC_MODES = new Set(['production', 'neutral-combined', 'neutral-direct-only', 'pmrem-only']);
const ALLOWED_PRESETS_SET = new Set<string>(EXPECTED_PRESET_IDS);

export function measureUtf8Bytes(text: string): number {
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(text, 'utf8');
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).byteLength;
  return text.length * 2;
}

export function getDecodedPngDataUriByteLength(value: string): number {
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)) return 0;
  const b64 = value.slice(PNG_PREFIX.length);
  if (b64.length === 0 || b64.length % 4 !== 0) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

function decodeBase64PrefixBytes(b64: string, byteCount: number): number[] | null {
  try {
    const charsNeeded = Math.ceil(byteCount / 3) * 4;
    if (b64.length < charsNeeded) return null;
    const slice = b64.slice(0, charsNeeded);
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(slice, 'base64');
      return buf.length >= byteCount ? Array.from(buf.subarray(0, byteCount)) : null;
    }
    if (typeof atob === 'function') {
      const bin = atob(slice);
      if (bin.length < byteCount) return null;
      return Array.from({ length: byteCount }, (_, i) => bin.charCodeAt(i) & 0xff);
    }
    return null;
  } catch {
    return null;
  }
}

export function isValidReportPngDataUri(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)) return false;
  const b64 = value.slice(PNG_PREFIX.length);
  if (b64.length < 32 || b64.length % 4 !== 0 || !BASE64_CHARS_REGEX.test(b64)) return false;
  const decodedBytes = getDecodedPngDataUriByteLength(value);
  if (decodedBytes <= 24 || decodedBytes > UNIFIED_REPORT_MAX_PNG_BYTES) return false;
  const header = decodeBase64PrefixBytes(b64, 24);
  if (!header || header.length < 24) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (header[i] !== PNG_SIGNATURE[i]) return false;
  }
  for (let i = 0; i < IHDR_ASCII.length; i++) {
    if (header[12 + i] !== IHDR_ASCII[i]) return false;
  }
  const width = ((header[16] << 24) | (header[17] << 16) | (header[18] << 8) | header[19]) >>> 0;
  const height = ((header[20] << 24) | (header[21] << 16) | (header[22] << 8) | header[23]) >>> 0;
  return width > 0 && width <= 16384 && height > 0 && height <= 16384;
}

const isObj = (v: unknown): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isFin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNonNeg = (v: unknown): v is number => isFin(v) && v >= 0;
const isFinOrNull = (v: unknown): v is number | null => v === null || isFin(v);
const isNonNegOrNull = (v: unknown): v is number | null => v === null || isNonNeg(v);
const isBoolOrNull = (v: unknown): v is boolean | null => v === null || isBool(v);
const isStr = (v: unknown, max = 512, min = 0): v is string =>
  typeof v === 'string' && v.length >= min && v.length <= max;
const isStrOrNull = (v: unknown, max = 512): v is string | null => v === null || isStr(v, max);

function validateRuntimeInfo(rt: unknown): rt is UnifiedRuntimeEnvironmentInfo {
  if (!isObj(rt)) return false;
  return (
    isStrOrNull(rt.appVersion, 128) && isStr(rt.buildCommit, 128, 1) &&
    ALLOWED_COMMIT_SOURCES.has(rt.buildCommitSource) && isStrOrNull(rt.platform, 128) &&
    isStrOrNull(rt.osRelease, 256) && isStrOrNull(rt.arch, 64) &&
    isStrOrNull(rt.electronVersion, 128) && isStrOrNull(rt.chromeVersion, 128) &&
    isStrOrNull(rt.nodeVersion, 128) &&
    (rt.webglState === 'available' || rt.webglState === 'lost' || rt.webglState === 'unavailable') &&
    isBool(rt.gpuAuditBridgeReady) && isBool(rt.validationPortReady) &&
    isBool(rt.renderGateFramesVerified) && isNonNeg(rt.completedFramesDelta)
  );
}

function validateSafetyOverride(so: unknown): so is UnifiedSafetyOverrideInfo {
  return (
    isObj(so) && isBool(so.occurred) && isStrOrNull(so.reason, 1024) &&
    isNonNeg(so.initialEmergencyStopGeneration) && isNonNeg(so.finalEmergencyStopGeneration)
  );
}

function validateGpuCapabilities(caps: unknown): caps is UnifiedGpuCapabilitiesInfo | null {
  if (caps === null) return true;
  if (!isObj(caps)) return false;
  const checkTierArr = (arr: unknown) =>
    Array.isArray(arr) && arr.length <= 16 && arr.every((n) => isNonNeg(n) && n <= 64);
  return (
    isStr(caps.vendor, 256, 1) && isStr(caps.rendererName, 512, 1) &&
    isBool(caps.isWebGL2) && isBool(caps.isSoftwareGl) &&
    isBool(caps.supportsHalfFloatColorBuffer) && isBool(caps.supportsDisjointTimerQuery) &&
    isBool(caps.supportsShadows) && isNonNeg(caps.maxTextureSize) &&
    isNonNeg(caps.maxAnisotropy) && isNonNeg(caps.maxSamples) &&
    checkTierArr(caps.supportedMsaaTiersHalfFloat) && checkTierArr(caps.supportedMsaaTiersUnsignedByte)
  );
}

function validatePhaseEntry(ph: unknown, idx: number): ph is UnifiedDiagnosticPhaseResult {
  return (
    isObj(ph) && ph.id === EXPECTED_PHASE_IDS[idx] && ph.index === idx + 1 &&
    isStr(ph.titleRu, 256, 1) && ALLOWED_ITEM_STATUSES.has(ph.status) &&
    isStr(ph.summary, 1024, 1) && isStrOrNull(ph.failureReason, 1024) &&
    isStrOrNull(ph.startedAtIso, 64) && isStrOrNull(ph.completedAtIso, 64) && isNonNeg(ph.durationMs)
  );
}

function validatePresetBenchmarkEntry(pb: unknown, idx: number): pb is UnifiedPresetBenchmarkResult {
  if (!isObj(pb)) return false;
  const aaOk =
    pb.liveAaState === null ||
    (isObj(pb.liveAaState) &&
      isNonNeg(pb.liveAaState.renderTarget1Samples) && isNonNeg(pb.liveAaState.renderTarget2Samples) &&
      isNonNeg(pb.liveAaState.renderTarget1TextureType) && isNonNeg(pb.liveAaState.renderTarget2TextureType) &&
      isBool(pb.liveAaState.fxaaPassEnabled));
  const isOptNonNeg = (v: unknown) => v === undefined || isNonNeg(v);
  return (
    pb.presetId === EXPECTED_PRESET_IDS[idx] && isStr(pb.labelRu, 256, 1) &&
    ALLOWED_ITEM_STATUSES.has(pb.status) && isStrOrNull(pb.reason, 1024) &&
    ALLOWED_TEXTURE_READINESS.has(pb.textureReadiness) && isNonNeg(pb.requestedTextureResolution) &&
    isNonNeg(pb.expectedPbrTier) && isNonNeg(pb.activePbrTier) && isNonNeg(pb.textureWaitMs) &&
    isNonNegOrNull(pb.avgFps) && isNonNegOrNull(pb.minFps) &&
    isNonNegOrNull(pb.avgFrameTimeMs) && isNonNegOrNull(pb.p95FrameTimeMs) &&
    (pb.p99FrameTimeMs === undefined || isNonNegOrNull(pb.p99FrameTimeMs)) &&
    isNonNegOrNull(pb.threeUpdateTimeMs) && isNonNegOrNull(pb.drawCalls) &&
    isNonNegOrNull(pb.particleCount) && isNonNeg(pb.sampleCount) &&
    isNonNeg(pb.renderedFrameDelta) && isFinOrNull(pb.cpuLoadPercent) &&
    isOptNonNeg(pb.allRawIntervalCount) && isOptNonNeg(pb.allLongStallCount) &&
    isOptNonNeg(pb.hiddenIntervalCount) && isOptNonNeg(pb.droppedIntervalCount) &&
    isOptNonNeg(pb.throttledIntervalCount) && isOptNonNeg(pb.rawFrameIntervalCount) &&
    isOptNonNeg(pb.activeLongStallCount) &&
    (pb.requestedMsaaSamples === undefined || isNonNegOrNull(pb.requestedMsaaSamples)) &&
    (pb.fxaaFallbackActive === undefined || isBool(pb.fxaaFallbackActive)) &&
    isFinOrNull(pb.gpuLoadPercent) && isNonNegOrNull(pb.effectiveRenderScale) &&
    isNonNegOrNull(pb.effectiveMsaaSamples) && isBoolOrNull(pb.effectiveFxaaEnabled) &&
    (pb.effectiveColorBufferPrecision === null ||
      pb.effectiveColorBufferPrecision === 'halfFloat' ||
      pb.effectiveColorBufferPrecision === 'unsignedByte') &&
    aaOk
  );
}

function validateAaEntry(aa: unknown, idx: number): aa is UnifiedAaVerificationResult {
  if (!isObj(aa)) return false;
  const isPrec = (v: unknown) => v === 'halfFloat' || v === 'unsignedByte';
  return (
    aa.presetId === EXPECTED_PRESET_IDS[idx] && isStr(aa.labelRu, 256, 1) &&
    ALLOWED_ITEM_STATUSES.has(aa.status) && isStrOrNull(aa.reason, 1024) &&
    isPrec(aa.requestedColorBufferPrecision) && isPrec(aa.effectiveColorBufferPrecision) &&
    isNonNeg(aa.expectedTextureType) && isNonNegOrNull(aa.renderTarget1TextureType) &&
    isNonNegOrNull(aa.renderTarget2TextureType) && isNonNeg(aa.requestedMsaaSamples) &&
    isNonNeg(aa.expectedResolvedMsaa) && isNonNegOrNull(aa.runtimeEffectiveMsaa) &&
    isNonNegOrNull(aa.renderTarget1Samples) && isNonNegOrNull(aa.renderTarget2Samples) &&
    isBool(aa.requestedFxaaEnabled) && isBool(aa.expectedFxaaEnabled) &&
    isBoolOrNull(aa.actualFxaaPassEnabled) && isBool(aa.hardwareClampedMsaa) &&
    isBool(aa.zeroMsaaAndFxaaDisabled) && isBool(aa.invariantsPassed)
  );
}

function validatePbrAuditEntry(m: unknown): m is UnifiedMaterialPbrAuditEntry {
  return (
    isObj(m) && isStr(m.name, 128, 1) && isFin(m.metalness) && isFin(m.roughness) &&
    isFin(m.envMapIntensity) && isBool(m.hasMap) && isStrOrNull(m.mapColorSpace, 64) &&
    isBool(m.hasNormalMap) && isBool(m.hasRoughnessMap) &&
    isStrOrNull(m.roughnessColorSpace, 64) && isBool(m.hasAoMap)
  );
}

function validateLightingStageEntry(st: unknown, idx: number): st is UnifiedLightingStageResult {
  if (!isObj(st)) return false;
  const fieldsOk =
    st.stageId === EXPECTED_LIGHTING_STAGE_IDS[idx] && st.index === idx + 1 &&
    isStr(st.labelRu, 256, 1) && ALLOWED_DIAGNOSTIC_MODES.has(st.diagnosticMode) &&
    isBool(st.grayscaleEnabled) && ALLOWED_ITEM_STATUSES.has(st.status) &&
    isStrOrNull(st.reason, 1024) && isBool(st.checkpointAPassed) &&
    isBool(st.checkpointBPassed) && isBool(st.checkpointCPassed) &&
    isBool(st.configDriftDetected) && isBool(st.baselineFingerprintMatch) &&
    isNonNeg(st.completedFramesDelta) && isNonNeg(st.durationMs) &&
    isBoolOrNull(st.bloomPassEnabled) && isFinOrNull(st.bloomPassStrength) &&
    isBoolOrNull(st.hasSceneEnvironment) && isNonNegOrNull(st.drawingBufferWidth) &&
    isNonNegOrNull(st.drawingBufferHeight) && isNonNegOrNull(st.sceneCalls) &&
    isNonNegOrNull(st.sceneTriangles) && isNonNegOrNull(st.composerTotalCalls) &&
    isNonNegOrNull(st.activeDirectionalLights) && isNonNegOrNull(st.activeHemisphereLights) &&
    isNonNegOrNull(st.activeSpotLights) && isNonNegOrNull(st.activePointLights) &&
    isNonNegOrNull(st.activePbrTier);
  if (!fieldsOk) return false;
  if (!Array.isArray(st.pbrAudit) || st.pbrAudit.length > 16 || !st.pbrAudit.every(validatePbrAuditEntry)) {
    return false;
  }
  return st.screenshotDataUrl === null || isValidReportPngDataUri(st.screenshotDataUrl);
}

function validateRestorationStepEntry(rs: unknown, idx: number): rs is UnifiedRestorationStepResult {
  return (
    isObj(rs) && rs.stepId === EXPECTED_RESTORATION_STEP_IDS[idx] &&
    isStr(rs.titleRu, 256, 1) && ALLOWED_ITEM_STATUSES.has(rs.status) &&
    isStr(rs.detail, 1024, 1) && Array.isArray(rs.errors) &&
    rs.errors.length <= 32 && rs.errors.every((e: unknown) => isStr(e, 1024))
  );
}

export function validateUnifiedGpuReportPayload(
  input: unknown
): { valid: true; report: UnifiedWindowsGpuDiagnosticReport } | { valid: false; error: string } {
  if (!isObj(input)) return { valid: false, error: 'Report payload must be an object' };
  let serializedSize = 0;
  try {
    serializedSize = measureUtf8Bytes(JSON.stringify(input));
  } catch {
    return { valid: false, error: 'Report payload is not JSON-serializable' };
  }
  if (serializedSize > MAX_UNIFIED_REPORT_BYTES) {
    return { valid: false, error: 'Report payload exceeds 25 MB limit' };
  }

  const r = input;
  if (r.schemaVersion !== 'arc-068-v1') return { valid: false, error: 'Unsupported report schemaVersion' };
  if (!isStr(r.reportId, 128, 4)) return { valid: false, error: 'Invalid reportId' };
  if (!isStr(r.generatedAtIso, 64, 4)) return { valid: false, error: 'Invalid generatedAtIso' };
  if (!isNonNeg(r.totalDurationMs)) return { valid: false, error: 'Invalid totalDurationMs' };
  if (!ALLOWED_RUN_STATES.has(r.runState)) return { valid: false, error: 'Invalid runState' };
  if (!ALLOWED_OVERALL_STATUSES.has(r.overallStatus)) return { valid: false, error: 'Invalid overallStatus' };
  if (r.restorationStatus !== 'PASS' && r.restorationStatus !== 'FAIL') {
    return { valid: false, error: 'Invalid restorationStatus' };
  }
  if (!isStr(r.summaryRu, 2048, 1)) return { valid: false, error: 'Invalid summaryRu' };
  if (r.advisoryRecommendedPreset !== null && !ALLOWED_PRESETS_SET.has(r.advisoryRecommendedPreset)) {
    return { valid: false, error: 'Invalid advisoryRecommendedPreset' };
  }
  if (!isStr(r.advisoryRecommendationReason, 1024, 1)) return { valid: false, error: 'Invalid advisoryRecommendationReason' };
  if (!ALLOWED_PRESETS_SET.has(r.userSavedPreset)) return { valid: false, error: 'Invalid userSavedPreset' };
  if (r.lightingValidationPreset !== undefined && !ALLOWED_PRESETS_SET.has(r.lightingValidationPreset)) {
    return { valid: false, error: 'Invalid lightingValidationPreset' };
  }
  if (!isBool(r.userGraphicsModified)) return { valid: false, error: 'Invalid userGraphicsModified' };
  if (!validateSafetyOverride(r.safetyOverride)) return { valid: false, error: 'Invalid safetyOverride section' };
  if (!validateRuntimeInfo(r.runtimeInfo)) return { valid: false, error: 'Invalid runtimeInfo section' };
  if (!validateGpuCapabilities(r.gpuCapabilities)) return { valid: false, error: 'Invalid gpuCapabilities section' };

  if (!Array.isArray(r.phases) || r.phases.length !== EXPECTED_PHASE_IDS.length) {
    return { valid: false, error: 'Report must contain exactly 6 phase entries' };
  }
  for (let i = 0; i < EXPECTED_PHASE_IDS.length; i++) {
    if (!validatePhaseEntry(r.phases[i], i)) return { valid: false, error: `Invalid phase entry at index ${i}` };
  }

  if (!Array.isArray(r.presetBenchmarks) || r.presetBenchmarks.length !== EXPECTED_PRESET_IDS.length) {
    return { valid: false, error: 'Report must contain exactly 5 preset benchmark entries' };
  }
  for (let i = 0; i < EXPECTED_PRESET_IDS.length; i++) {
    if (!validatePresetBenchmarkEntry(r.presetBenchmarks[i], i)) {
      return { valid: false, error: `Invalid presetBenchmark entry at index ${i}` };
    }
  }

  if (!Array.isArray(r.aaVerifications) || r.aaVerifications.length !== EXPECTED_PRESET_IDS.length) {
    return { valid: false, error: 'Report must contain exactly 5 AA verification entries' };
  }
  for (let i = 0; i < EXPECTED_PRESET_IDS.length; i++) {
    if (!validateAaEntry(r.aaVerifications[i], i)) return { valid: false, error: `Invalid aaVerification entry at index ${i}` };
  }

  if (!Array.isArray(r.lightingStages) || r.lightingStages.length !== EXPECTED_LIGHTING_STAGE_IDS.length) {
    return { valid: false, error: 'Report must contain exactly 5 lighting stage entries' };
  }
  let aggregatePngBytes = 0;
  for (let i = 0; i < EXPECTED_LIGHTING_STAGE_IDS.length; i++) {
    const st = r.lightingStages[i];
    if (!validateLightingStageEntry(st, i)) return { valid: false, error: `Invalid lightingStage entry at index ${i}` };
    if (st.screenshotDataUrl !== null) aggregatePngBytes += getDecodedPngDataUriByteLength(st.screenshotDataUrl);
  }
  if (aggregatePngBytes > UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES) {
    return { valid: false, error: 'Aggregate screenshot payload exceeds 12 MiB limit' };
  }

  if (!Array.isArray(r.restorationSteps) || r.restorationSteps.length !== EXPECTED_RESTORATION_STEP_IDS.length) {
    return { valid: false, error: 'Report must contain exactly 8 restoration step entries' };
  }
  for (let i = 0; i < EXPECTED_RESTORATION_STEP_IDS.length; i++) {
    if (!validateRestorationStepEntry(r.restorationSteps[i], i)) {
      return { valid: false, error: `Invalid restorationStep entry at index ${i}` };
    }
  }

  if (!Array.isArray(r.restorationErrors) || r.restorationErrors.length > 64 || !r.restorationErrors.every((e: unknown) => isStr(e, 1024))) {
    return { valid: false, error: 'Invalid restorationErrors collection' };
  }
  if (!Array.isArray(r.warnings) || r.warnings.length > 64 || !r.warnings.every((w: unknown) => isStr(w, 1024))) {
    return { valid: false, error: 'Invalid warnings collection' };
  }

  return { valid: true, report: r as UnifiedWindowsGpuDiagnosticReport };
}
