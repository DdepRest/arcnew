import {
  prepareValidatedHtmlReportExport,
  renderUnifiedGpuDiagnosticHtmlReport,
  sanitizeDiagnosticText,
  sanitizeReportFilename,
  UNIFIED_GPU_REPORT_TITLE,
  validateUnifiedGpuReportPayload,
} from '../../../../shared/diagnostics/unified-gpu-report-html';
import type { AppBuildMetadata } from '../../../../shared/config/build-metadata';
import type {
  ExportDiagnosticsResponse,
  UnifiedAaVerificationResult,
  UnifiedBuildCommitSource,
  UnifiedDiagnosticItemStatus,
  UnifiedDiagnosticOverallStatus,
  UnifiedDiagnosticPhaseResult,
  UnifiedDiagnosticRunState,
  UnifiedLightingStageResult,
  UnifiedPresetBenchmarkResult,
  UnifiedPresetId,
  UnifiedRestorationStepResult,
  UnifiedSafetyOverrideInfo,
  UnifiedWindowsGpuDiagnosticReport,
} from './unified-gpu-diagnostics.types';
import type { ReactorGpuAuditBridge } from '../../../components/reactor/modules/reactor-diagnostics-types';
import { GRAPHICS_PRESET_META, GRAPHICS_PRESET_ORDER } from './graphics-presets';

export {
  UNIFIED_GPU_REPORT_TITLE,
  renderUnifiedGpuDiagnosticHtmlReport,
  validateUnifiedGpuReportPayload,
  sanitizeReportFilename,
};

export interface StatusPrecedenceEvaluationInput {
  restorationStatus: 'PASS' | 'FAIL';
  restorationSteps: UnifiedRestorationStepResult[];
  hasTechnicalException: boolean;
  wasCancelledByUser: boolean;
  phases: UnifiedDiagnosticPhaseResult[];
  presetBenchmarks: UnifiedPresetBenchmarkResult[];
  aaVerifications: UnifiedAaVerificationResult[];
  lightingStages: UnifiedLightingStageResult[];
}

export interface StatusPrecedenceEvaluationResult {
  runState: UnifiedDiagnosticRunState;
  overallStatus: UnifiedDiagnosticOverallStatus;
}

/**
 * Shared aggregation rule for child diagnostic collections (Phase 3, Phase 4, Phase 5):
 * - Any child FAIL -> FAIL
 * - No FAIL, but at least one WARN or SKIPPED (or empty) -> WARN
 * - PASS only when every required child is PASS
 */
export function aggregateChildDiagnosticStatuses(
  statuses: readonly UnifiedDiagnosticItemStatus[]
): UnifiedDiagnosticItemStatus {
  if (statuses.length === 0) return 'WARN';
  if (statuses.some((s) => s === 'FAIL')) return 'FAIL';
  if (statuses.some((s) => s === 'WARN' || s === 'SKIPPED')) return 'WARN';
  return 'PASS';
}

export function evaluateUnifiedDiagnosticStatusPrecedence(
  input: StatusPrecedenceEvaluationInput
): StatusPrecedenceEvaluationResult {
  const phase6 = input.phases.find((p) => p.id === 'phase-6-restoration');
  const hasRestorationFail =
    input.restorationStatus === 'FAIL' ||
    phase6?.status === 'FAIL' ||
    input.restorationSteps.some((s) => s.status === 'FAIL');

  const runState: UnifiedDiagnosticRunState = input.hasTechnicalException
    ? 'failed'
    : input.wasCancelledByUser
      ? 'cancelled'
      : 'completed';

  // 1. Restoration failure -> FAIL
  if (hasRestorationFail) {
    return { runState: input.hasTechnicalException ? 'failed' : runState, overallStatus: 'FAIL' };
  }
  // 2. Technical exception -> FAIL
  if (input.hasTechnicalException) {
    return { runState: 'failed', overallStatus: 'FAIL' };
  }

  // 3. Validation failure -> FAIL
  const phases1To5 = input.phases.filter((p) => p.id !== 'phase-6-restoration');
  const hasValidationFail =
    phases1To5.some((p) => p.status === 'FAIL') ||
    input.presetBenchmarks.some((b) => b.status === 'FAIL') ||
    input.aaVerifications.some((a) => a.status === 'FAIL') ||
    input.lightingStages.some((s) => s.status === 'FAIL');

  if (hasValidationFail) {
    return { runState, overallStatus: 'FAIL' };
  }

  const completedBenchmarks = input.presetBenchmarks.filter((b) => b.status !== 'SKIPPED');
  const completedLightingStages = input.lightingStages.filter((s) => s.status !== 'SKIPPED');

  if (!input.wasCancelledByUser && (completedBenchmarks.length === 0 || completedLightingStages.length === 0)) {
    return { runState: 'completed', overallStatus: 'FAIL' };
  }
  // 4. Cancellation with successful restoration and no validation failure -> WARN
  if (input.wasCancelledByUser) {
    return { runState: 'cancelled', overallStatus: 'WARN' };
  }

  // 5. Any WARN or SKIPPED result -> WARN
  const hasWarnOrSkipped =
    input.phases.some((p) => p.status === 'WARN' || p.status === 'SKIPPED') ||
    input.presetBenchmarks.some((b) => b.status === 'WARN' || b.status === 'SKIPPED') ||
    input.aaVerifications.some((a) => a.status === 'WARN' || a.status === 'SKIPPED') ||
    input.lightingStages.some((s) => s.status === 'WARN' || s.status === 'SKIPPED');

  // 6. All required checks PASS -> PASS
  return { runState: 'completed', overallStatus: hasWarnOrSkipped ? 'WARN' : 'PASS' };
}

export function chooseAdvisoryRecommendedPreset(
  benchmarks: UnifiedPresetBenchmarkResult[]
): { recommendedPreset: UnifiedPresetId | null; reason: string } {
  const valid = benchmarks.filter(
    (b) =>
      b.textureReadiness === 'READY' &&
      b.status !== 'FAIL' &&
      b.status !== 'SKIPPED' &&
      b.sampleCount > 0 &&
      typeof b.avgFps === 'number' &&
      Number.isFinite(b.avgFps) &&
      typeof b.minFps === 'number' &&
      Number.isFinite(b.minFps)
  );
  if (valid.length === 0) {
    return {
      recommendedPreset: null,
      reason: 'Рекомендация недоступна: нет успешно завершённых замеров профилей графики с готовым PBR-тиром.',
    };
  }

  const byPreset = new Map<UnifiedPresetId, UnifiedPresetBenchmarkResult>();
  for (const item of valid) byPreset.set(item.presetId, item);

  const ultra = byPreset.get('Ultra');
  if (ultra && (ultra.avgFps ?? 0) >= 57 && (ultra.minFps ?? 0) >= 48) {
    return {
      recommendedPreset: 'Ultra',
      reason: `Рекомендуемый профиль: «${GRAPHICS_PRESET_META.Ultra.titleRu}» — ${ultra.avgFps} FPS (${ultra.avgFrameTimeMs} ms) с максимальным качеством (консультативно, настройки не изменены).`,
    };
  }
  const cinematic = byPreset.get('Cinematic');
  if (cinematic && (cinematic.avgFps ?? 0) >= 55 && (cinematic.minFps ?? 0) >= 45) {
    return {
      recommendedPreset: 'Cinematic',
      reason: `Рекомендуемый профиль: «${GRAPHICS_PRESET_META.Cinematic.titleRu}» — ${cinematic.avgFps} FPS (${cinematic.avgFrameTimeMs} ms) с полным кинематографичным конвейером (консультативно).`,
    };
  }
  const highFidelity = byPreset.get('HighFidelity');
  if (highFidelity && (highFidelity.avgFps ?? 0) >= 52 && (highFidelity.minFps ?? 0) >= 42) {
    return {
      recommendedPreset: 'HighFidelity',
      reason: `Рекомендуемый профиль: «${GRAPHICS_PRESET_META.HighFidelity.titleRu}» — ${highFidelity.avgFps} FPS (${highFidelity.avgFrameTimeMs} ms) (консультативно).`,
    };
  }
  const balanced = byPreset.get('Balanced');
  if (balanced && (balanced.avgFps ?? 0) >= 45 && (balanced.minFps ?? 0) >= 36) {
    return {
      recommendedPreset: 'Balanced',
      reason: `Оптимальный повседневный профиль: «${GRAPHICS_PRESET_META.Balanced.titleRu}» (${balanced.avgFps} FPS / ${balanced.avgFrameTimeMs} ms) (консультативно).`,
    };
  }

  const sortedFallback = [...valid].sort((a, b) => {
    const avgDiff = (b.avgFps ?? 0) - (a.avgFps ?? 0);
    if (avgDiff !== 0) return avgDiff;
    const minDiff = (b.minFps ?? 0) - (a.minFps ?? 0);
    if (minDiff !== 0) return minDiff;
    return GRAPHICS_PRESET_ORDER.indexOf(a.presetId) - GRAPHICS_PRESET_ORDER.indexOf(b.presetId);
  });

  const best = sortedFallback[0];
  return {
    recommendedPreset: best.presetId,
    reason: `Приоритет плавности для текущей GPU: профиль «${GRAPHICS_PRESET_META[best.presetId].titleRu}» (${best.avgFps} FPS / ${best.avgFrameTimeMs} ms) (консультативно).`,
  };
}

function sanitizeOptionalMeta(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const sanitized = sanitizeDiagnosticText(trimmed, 128);
  return sanitized.length > 0 ? sanitized : null;
}

export function buildUnifiedGpuDiagnosticReport(params: {
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  runState: UnifiedDiagnosticRunState;
  overallStatus: UnifiedDiagnosticOverallStatus;
  restorationStatus: 'PASS' | 'FAIL';
  hasTechnicalException: boolean;
  technicalErrorMsg: string;
  advisoryRecommendedPreset: UnifiedPresetId | null;
  advisoryRecommendationReason: string;
  userSavedPreset: UnifiedPresetId;
  lightingValidationPreset?: UnifiedPresetId;
  safetyOverride: UnifiedSafetyOverrideInfo;
  appVersion: string | null;
  buildMeta: AppBuildMetadata;
  systemInfo: Record<string, any> | null | undefined;
  gpuBridge: ReactorGpuAuditBridge | null;
  validationPortReady: boolean;
  preflightFramesDelta: number;
  phases: UnifiedDiagnosticPhaseResult[];
  presetBenchmarks: UnifiedPresetBenchmarkResult[];
  aaVerifications: UnifiedAaVerificationResult[];
  lightingStages: UnifiedLightingStageResult[];
  restorationSteps: UnifiedRestorationStepResult[];
  restorationErrors: string[];
  warnings: string[];
}): UnifiedWindowsGpuDiagnosticReport {
  const {
    reportId,
    generatedAtIso,
    totalDurationMs,
    runState,
    overallStatus,
    restorationStatus,
    hasTechnicalException,
    technicalErrorMsg,
    advisoryRecommendedPreset,
    advisoryRecommendationReason,
    userSavedPreset,
    lightingValidationPreset,
    safetyOverride,
    appVersion,
    buildMeta,
    systemInfo,
    gpuBridge,
    validationPortReady,
    preflightFramesDelta,
    phases,
    presetBenchmarks,
    aaVerifications,
    lightingStages,
    restorationSteps,
    restorationErrors,
    warnings,
  } = params;
  const sys = systemInfo ?? null;
  const caps = gpuBridge?.capabilities ?? null;
  const commitSource: UnifiedBuildCommitSource =
    buildMeta.commitSource === 'env' ||
    buildMeta.commitSource === 'git' ||
    buildMeta.commitSource === 'file'
      ? buildMeta.commitSource
      : 'unknown';

  return {
    schemaVersion: 'arc-068-v1',
    reportId,
    generatedAtIso,
    totalDurationMs,
    runState,
    overallStatus,
    restorationStatus,
    summaryRu:
      hasTechnicalException && technicalErrorMsg
        ? `Проверка завершилась с технической ошибкой: ${technicalErrorMsg}`
        : `Единая диагностика ARC-068 завершена (${overallStatus} / ${runState}).`,
    advisoryRecommendedPreset,
    advisoryRecommendationReason,
    userSavedPreset,
    lightingValidationPreset: lightingValidationPreset ?? userSavedPreset,
    userGraphicsModified: false,
    safetyOverride,
    runtimeInfo: {
      appVersion: sanitizeOptionalMeta(appVersion),
      buildCommit: sanitizeDiagnosticText(buildMeta.commit || 'unknown', 128) || 'unknown',
      buildCommitSource: commitSource,
      platform: sanitizeOptionalMeta(sys?.platform ?? sys?.os),
      osRelease: sanitizeOptionalMeta(sys?.osRelease ?? sys?.distro),
      arch: sanitizeOptionalMeta(sys?.arch),
      electronVersion: sanitizeOptionalMeta(sys?.electronVersion),
      chromeVersion: sanitizeOptionalMeta(sys?.chromeVersion),
      nodeVersion: sanitizeOptionalMeta(sys?.nodeVersion),
      webglState: gpuBridge?.getWebglState() ?? 'unavailable',
      gpuAuditBridgeReady: Boolean(gpuBridge),
      validationPortReady,
      renderGateFramesVerified: preflightFramesDelta > 0,
      completedFramesDelta: preflightFramesDelta,
    },
    gpuCapabilities: caps
      ? {
          vendor: sanitizeDiagnosticText(caps.vendor || 'Unknown', 256) || 'Unknown',
          rendererName: sanitizeDiagnosticText(caps.rendererName || 'Unknown', 512) || 'Unknown',
          isWebGL2: Boolean(caps.isWebGL2),
          isSoftwareGl: Boolean(caps.isSoftwareGl),
          supportsHalfFloatColorBuffer: Boolean(caps.supportsHalfFloatColorBuffer),
          supportsDisjointTimerQuery: Boolean(caps.supportsDisjointTimerQuery),
          supportsShadows: Boolean(caps.supportsShadows),
          maxTextureSize: Number(caps.maxTextureSize ?? 0),
          maxAnisotropy: Number(caps.maxAnisotropy ?? 1),
          maxSamples: Number(caps.maxSamples ?? 0),
          supportedMsaaTiersHalfFloat: [...(caps.supportedMsaaTiersHalfFloat ?? [])],
          supportedMsaaTiersUnsignedByte: [...(caps.supportedMsaaTiersUnsignedByte ?? [])],
        }
      : null,
    phases,
    presetBenchmarks,
    aaVerifications,
    lightingStages,
    restorationSteps,
    restorationErrors,
    warnings,
  };
}

export function buildDefaultUnifiedReportFilename(generatedAtIso?: string): string {
  const stamp = (generatedAtIso || new Date().toISOString())
    .replace(/[:.]/g, '-')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 19);
  return sanitizeReportFilename(`arc-gpu-validation-report-${stamp}.html`, new Date());
}

export async function exportUnifiedGpuDiagnosticsHtmlReport(
  report: UnifiedWindowsGpuDiagnosticReport
): Promise<ExportDiagnosticsResponse> {
  const defaultFilename = buildDefaultUnifiedReportFilename(report.generatedAtIso);
  const api = typeof window !== 'undefined' ? (window as any).api : null;

  if (api && typeof api.exportDiagnostics === 'function') {
    const res = await api.exportDiagnostics({ format: 'html', reportData: report, defaultFilename });
    return {
      success: Boolean(res?.success),
      exportedFormat: 'html',
      canceled: Boolean(res?.canceled),
      filePath: typeof res?.filePath === 'string' ? res.filePath : typeof res?.path === 'string' ? res.path : undefined,
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  }

  const prepared = prepareValidatedHtmlReportExport({ format: 'html', reportData: report, defaultFilename });
  if (prepared.valid === false) return { success: false, exportedFormat: 'html', error: prepared.error };

  const canDownloadInBrowser =
    typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function';
  if (!canDownloadInBrowser) {
    return {
      success: false,
      exportedFormat: 'html',
      error: 'Экспорт HTML-отчёта недоступен: отсутствует Main-process IPC (window.api.exportDiagnostics) и браузерный Blob API.',
    };
  }

  const blobUrl = URL.createObjectURL(new Blob([prepared.html], { type: 'text/html;charset=utf-8' }));
  try {
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = prepared.safeFilename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch {} }, 1000);
  }
  return { success: true, exportedFormat: 'html', canceled: false, filePath: prepared.safeFilename };
}
