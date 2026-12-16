import { ref, readonly } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useSystemStore } from '../../../stores/system.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore, cloneAdaptiveRuntimeState } from '../stores/settings.store';
import { cloneGraphicsConfig, isValidGraphicsPreset } from '../logic/graphics-presets';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from '../logic/diagnostic-execution-lock';
import { getActiveBottleneckStage, getRegisteredBottleneckRawSampleListenerCount } from './useRenderBottleneckDiag';
import {
  getPendingReactorFrameWaiterCount, getReactorCompletedFrameCount, getReactorGpuAuditBridge,
  getReactorValidationCapturePort, isDiagnosticAbortError, waitForCompletedReactorFrames,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type { Stage1ManualOverrideSnapshot } from '../../../components/reactor/modules/reactor-diagnostics-types';
import { getRuntimeBuildMetadata } from '../../../../shared/config/build-metadata';
import { sanitizeDiagnosticText } from '../../../../shared/diagnostics/unified-gpu-report-html';
import {
  aggregateChildDiagnosticStatuses, buildUnifiedGpuDiagnosticReport, chooseAdvisoryRecommendedPreset,
  evaluateUnifiedDiagnosticStatusPrecedence, exportUnifiedGpuDiagnosticsHtmlReport,
} from '../logic/unified-gpu-diagnostics-report';
import {
  createInitialAaVerifications, createInitialLightingStages, createInitialPresetBenchmarks,
  PHASE_DEFS, runPresetBenchmarksAndAaPhase,
} from '../logic/unified-gpu-diagnostics-phases';
import { runLightingValidationPhase } from '../logic/unified-gpu-lighting-phase';
import { captureRawGraphicsStorage, executeTransactionalRestorationR1ToR8 } from '../logic/unified-gpu-diagnostics-restoration';
import type {
  RunUnifiedDiagnosticsOptions, UnifiedDiagnosticItemStatus, UnifiedDiagnosticPhaseId,
  UnifiedDiagnosticPhaseResult, UnifiedDiagnosticRunState, UnifiedWindowsGpuDiagnosticReport,
  UserDiagnosticStateSnapshot,
} from '../logic/unified-gpu-diagnostics.types';

export type { RunUnifiedDiagnosticsOptions };

const runState = ref<UnifiedDiagnosticRunState>('idle');
const currentPhaseId = ref<UnifiedDiagnosticPhaseId | null>(null);
const currentStepLabel = ref<string>('');
const progressPercent = ref<number>(0);
const lastReport = ref<UnifiedWindowsGpuDiagnosticReport | null>(null);
const isExporting = ref<boolean>(false);
const lastExportError = ref<string | null>(null);
const lastExportPath = ref<string | null>(null);
let activeAbortController: AbortController | null = null;

function markUnstartedItemsCancelled(params: {
  presetBenchmarks: ReturnType<typeof createInitialPresetBenchmarks>;
  aaVerifications: ReturnType<typeof createInitialAaVerifications>;
  lightingStages: ReturnType<typeof createInitialLightingStages>;
}): void {
  for (const list of [params.presetBenchmarks, params.aaVerifications, params.lightingStages]) {
    for (const item of list) {
      if (item.status === 'SKIPPED' && item.reason === 'Не выполнялось') item.reason = 'Cancelled by user';
    }
  }
}

export function hasActiveUnifiedDiagnosticsAbortController(): boolean {
  return activeAbortController !== null;
}

export function cancelUnifiedGpuDiagnostics(): void {
  if (runState.value === 'running' && activeAbortController) {
    currentStepLabel.value = 'Запрошена отмена — прерывание ожиданий и восстановление...';
    activeAbortController.abort();
  }
}

export async function runUnifiedGpuDiagnostics(
  options: RunUnifiedDiagnosticsOptions = {}
): Promise<UnifiedWindowsGpuDiagnosticReport | null> {
  if (runState.value === 'running' || !tryAcquireDiagnosticExecutionLock('unified-gpu-diag')) {
    return lastReport.value;
  }

  // Initialize all cleanup handles & transaction state BEFORE any fallible operation
  let releaseShowcasePauseToken: (() => void) | null = null;
  let releaseEcoOverride: (() => void) | null = null;
  const activeRawListenerCleanup: { current: (() => void) | null } = { current: null };
  let releaseValidationGate: (() => void) | null = null;
  let activeValidationSnapshot: Stage1ManualOverrideSnapshot | null = null;
  let capturePort: ReturnType<typeof getReactorValidationCapturePort> = null;
  let gpuBridge: ReturnType<typeof getReactorGpuAuditBridge> = null;
  let uiStore: ReturnType<typeof useUIStore> | null = null;
  let systemStore: ReturnType<typeof useSystemStore> | null = null;
  let settingsStore: ReturnType<typeof useSettingsStore> | null = null;
  let ecoStore: ReturnType<typeof useEcoStore> | null = null;
  let snapshot: UserDiagnosticStateSnapshot | null = null;
  let phases: UnifiedDiagnosticPhaseResult[] | null = null;
  let presetBenchmarks: ReturnType<typeof createInitialPresetBenchmarks> | null = null;
  let aaVerifications: ReturnType<typeof createInitialAaVerifications> | null = null;
  let lightingStages: ReturnType<typeof createInitialLightingStages> | null = null;
  let abortController: AbortController | null = null;
  const warnings: string[] = [];

  let startedAtMs = 0, preflightFramesDelta = 0;
  let generatedAtIso = '', reportId = '', technicalErrorMsg = '';
  let enteredExecution = false, r7Reached = false, hasTechnicalException = false, wasCancelledByUser = false;
  let appVersion: string | null = null;
  const requestedLightingPreset = isValidGraphicsPreset(options.lightingPreset) ? options.lightingPreset : undefined;
  let finalRunState: UnifiedDiagnosticRunState = 'failed';
  let runReport: UnifiedWindowsGpuDiagnosticReport | null = null;

  const setPhase = (
    id: UnifiedDiagnosticPhaseId, status: UnifiedDiagnosticItemStatus,
    durationMs: number, summary: string, failureReason: string | null = null
  ) => {
    if (!phases) return;
    const idx = phases.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const nowIso = new Date().toISOString();
    phases[idx] = {
      ...phases[idx], status, summary, failureReason,
      startedAtIso: phases[idx].startedAtIso ?? nowIso, completedAtIso: nowIso,
      durationMs: Math.max(0, Math.round(durationMs)),
    };
  };

  try {
    runState.value = 'running';
    currentPhaseId.value = null;
    currentStepLabel.value = '';
    progressPercent.value = 2;
    lastExportError.value = null;
    lastExportPath.value = null;

    const presetPostPbrFrames = options.presetPostPbrFrames ?? options.presetSettleFrames ?? 2;
    const presetStabilizationMs = options.presetStabilizationMs ?? 650;
    const presetMeasurementMs = options.presetMeasurementMs ?? 2200;
    const lightingSettleFrames = options.lightingSettleFrames ?? 2;
    const pbrTimeoutMs = options.pbrTimeoutMs ?? 15000;
    const pbrPollIntervalMs = options.pbrPollIntervalMs ?? 50;
    const frameTimeoutMs = options.frameTimeoutMs ?? 4500;

    startedAtMs = performance.now(); generatedAtIso = new Date().toISOString(); reportId = `arc068-${Date.now()}`;
    abortController = new AbortController(); activeAbortController = abortController;
    const signal = abortController.signal;

    uiStore = useUIStore(); systemStore = useSystemStore(); settingsStore = useSettingsStore(); ecoStore = useEcoStore();
    phases = PHASE_DEFS.map((d) => ({
      id: d.id, index: d.index, titleRu: d.titleRu, status: 'SKIPPED',
      summary: 'Ожидание выполнения', failureReason: null, startedAtIso: null, completedAtIso: null, durationMs: 0,
    }));
    presetBenchmarks = createInitialPresetBenchmarks();
    aaVerifications = createInitialAaVerifications();
    lightingStages = createInitialLightingStages();
    capturePort = getReactorValidationCapturePort(); gpuBridge = getReactorGpuAuditBridge();

    if (capturePort) {
      const showcaseActive = Boolean(settingsStore.showcaseActive);
      const preRunShowcasePaused = Boolean(settingsStore.isShowcasePaused);
      if (showcaseActive) releaseShowcasePauseToken = settingsStore.acquireShowcasePauseToken();
      snapshot = {
        graphicsPreset: settingsStore.graphicsPreset,
        graphicsConfig: cloneGraphicsConfig(settingsStore.graphicsConfig),
        hasUserSelectedGraphicsPreset: Boolean(settingsStore.hasUserSelectedGraphicsPreset),
        graphicsQuality: settingsStore.graphicsQuality,
        renderScale: settingsStore.renderScale,
        adaptiveRuntimeState: cloneAdaptiveRuntimeState(settingsStore.adaptiveRuntimeState),
        rawGraphicsStorage: captureRawGraphicsStorage(),
        showcaseActive,
        showcaseRemainingSec: Number(settingsStore.showcaseRemainingSec || 0),
        showcasePreviousTab: settingsStore.showcasePreviousTab,
        showcaseEmergencyStopGenAtStart: settingsStore.getShowcaseEmergencyStopGeneration(),
        isShowcasePaused: preRunShowcasePaused,
        qualityManagerSnapshot: capturePort.getQualityManagerSnapshot(),
        hadPreRunStage1ManualOverrides: capturePort.isValidationIsolationActive(),
        baselineRawListenerCount: getRegisteredBottleneckRawSampleListenerCount(),
        baselineSampleSubscriberCount: capturePort?.getDiagnosticFrameSampleSubscriberCount?.() ?? 0,
        baselinePendingFrameWaiterCount: getPendingReactorFrameWaiterCount(),
        initialGpuTimingMode: gpuBridge?.getRuntimeProfilerSnapshot?.()?.gpuTimingMode ?? null,
        uiActiveTab: uiStore.activeTab,
        activeBottleneckStage: getActiveBottleneckStage(),
        ecoOverrideActiveAtStart: Boolean(ecoStore.isDiagnosticEcoOverrideActive),
      };
    }

    enteredExecution = true;

    currentPhaseId.value = 'phase-1-preflight';
    currentStepLabel.value = 'Фаза 1: Проверка окружения Windows / Electron и захват порта...';
    const p1Start = performance.now();

    try { await systemStore.initialize(); } catch {}
    try {
      const api = typeof window !== 'undefined' ? (window as any).api : null;
      if (api && typeof api.getAppVersion === 'function') {
        const ver = await api.getAppVersion();
        appVersion = typeof ver === 'string' && ver.trim().length > 0 ? ver.trim() : null;
      }
    } catch { appVersion = null; }

    if (!capturePort || !gpuBridge || gpuBridge.getWebglState() !== 'available') {
      setPhase('phase-1-preflight', 'FAIL', performance.now() - p1Start,
        'Порт валидации Реактора или WebGL2 контекст недоступен.', 'WebGL2 / ValidationPort недоступен');
    } else {
      if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
      releaseEcoOverride = ecoStore.acquireDiagnosticEcoOverride('unified-gpu-diag');
      releaseValidationGate = capturePort.acquireValidationRenderGate();
      const f0 = getReactorCompletedFrameCount();
      await waitForCompletedReactorFrames(2, { timeoutMs: frameTimeoutMs, signal });
      preflightFramesDelta = Math.max(0, getReactorCompletedFrameCount() - f0);
      setPhase('phase-1-preflight', 'PASS', performance.now() - p1Start,
        `Среда готова (${systemStore.info?.os || 'unavailable'}, Electron ${systemStore.info?.electronVersion || 'unavailable'}, +${preflightFramesDelta} кадр.).`);
    }
    progressPercent.value = 12;

    if (!signal.aborted && releaseValidationGate && gpuBridge) {
      currentPhaseId.value = 'phase-2-gpu-capabilities';
      currentStepLabel.value = 'Фаза 2: Аудит WebGL2 возможностей и форматов MSAA...';
      const p2Start = performance.now();
      const caps = gpuBridge.capabilities;
      if (caps.isSoftwareGl) warnings.push('Обнаружен программный WebGL-рендерер (Software GL).');
      if (!caps.supportsHalfFloatColorBuffer) warnings.push('Отсутствует аппаратная поддержка HalfFloat color-buffer (EXT_color_buffer_float).');
      const p2Status: UnifiedDiagnosticItemStatus = !caps.isWebGL2
        ? 'FAIL'
        : caps.isSoftwareGl || !caps.supportsHalfFloatColorBuffer ? 'WARN' : 'PASS';
      const hfList = (caps.supportedMsaaTiersHalfFloat ?? []).join(', ') || 'нет';
      const ubList = (caps.supportedMsaaTiersUnsignedByte ?? []).join(', ') || 'нет';
      setPhase('phase-2-gpu-capabilities', p2Status, performance.now() - p2Start,
        `${caps.rendererName} | WebGL2=${caps.isWebGL2} | HalfFloat=${caps.supportsHalfFloatColorBuffer} | RGBA16F MSAA=[${hfList}] | RGBA8 MSAA=[${ubList}]`,
        !caps.isWebGL2 ? 'WebGL2 недоступен' : null);
    }
    progressPercent.value = 20;

    if (!signal.aborted && releaseValidationGate && capturePort && gpuBridge) {
      currentPhaseId.value = 'phase-3-preset-benchmarks';
      const p3Start = performance.now();
      await runPresetBenchmarksAndAaPhase({
        capturePort, gpuBridge, presetBenchmarks, aaVerifications,
        presetPostPbrFrames, presetStabilizationMs, presetMeasurementMs,
        pbrTimeoutMs, pbrPollIntervalMs, frameTimeoutMs, signal,
        onProgress: (label, pct) => { currentStepLabel.value = label; progressPercent.value = pct; },
        setActiveRawListenerCleanup: (fn) => { activeRawListenerCleanup.current = fn; },
      });
      const p3Status = aggregateChildDiagnosticStatuses(presetBenchmarks.map((b) => b.status));
      const p3DoneCount = presetBenchmarks.filter((b) => b.status !== 'SKIPPED').length;
      setPhase('phase-3-preset-benchmarks', p3Status, performance.now() - p3Start,
        `Завершено профилей: ${p3DoneCount}/5 (${p3Status}).`,
        p3Status === 'FAIL' ? 'Ошибка на одном из профилей' : null);

      currentPhaseId.value = 'phase-4-aa-verification';
      const p4Status = aggregateChildDiagnosticStatuses(aaVerifications.map((a) => a.status));
      const aaDoneCount = aaVerifications.filter((a) => a.status !== 'SKIPPED').length;
      setPhase('phase-4-aa-verification', p4Status, 12,
        p4Status === 'FAIL' ? 'Обнаружено расхождение параметров MSAA/FXAA.' : `Проверено ${aaDoneCount}/5 профилей PostFX RT1/RT2 (${p4Status}).`,
        p4Status === 'FAIL' ? 'Инварианты PostFX AA нарушены' : null);
    }

    if (!signal.aborted && releaseValidationGate && capturePort && snapshot) {
      currentPhaseId.value = 'phase-5-lighting-validation';
      const p5Start = performance.now();
      const p5Outcome = await runLightingValidationPhase({
        capturePort, gpuBridge: gpuBridge ?? null, storeSource: settingsStore,
        snapshot, lightingPreset: requestedLightingPreset, lightingStages, lightingSettleFrames,
        pbrTimeoutMs, pbrPollIntervalMs, frameTimeoutMs, signal,
        onProgress: (label, pct) => { currentStepLabel.value = label; progressPercent.value = pct; },
        setActiveValidationSnapshot: (snap) => { activeValidationSnapshot = snap; },
        warnings,
      });

      const p5PassCount = lightingStages.filter((s) => s.status === 'PASS').length;
      const p5Status: UnifiedDiagnosticItemStatus = !p5Outcome.baselineValid
        ? 'FAIL'
        : aggregateChildDiagnosticStatuses(lightingStages.map((s) => s.status));
      const p5FailureReason = !p5Outcome.baselineValid
        ? p5Outcome.baselineFailureReason || 'Невалидный базовый снапшот Stage 1'
        : p5Status === 'FAIL' ? lightingStages.find((s) => s.status === 'FAIL')?.reason || 'Ошибка Stage 1 проверки' : null;
      setPhase('phase-5-lighting-validation', p5Status, performance.now() - p5Start,
        !p5Outcome.baselineValid
          ? `Профиль ${p5Outcome.resolvedPreset}: базовая телеметрия Stage 1 недоступна (${p5FailureReason})`
          : `Профиль ${p5Outcome.resolvedPreset}: захвачено стадий освещения ${p5PassCount}/5 (${p5Status}).`,
        p5FailureReason);
    }
  } catch (err: any) {
    if (enteredExecution && (isDiagnosticAbortError(err) || abortController?.signal.aborted)) {
      wasCancelledByUser = true;
      if (presetBenchmarks && aaVerifications && lightingStages) {
        markUnstartedItemsCancelled({ presetBenchmarks, aaVerifications, lightingStages });
      }
      if (currentPhaseId.value && currentPhaseId.value !== 'phase-6-restoration' && phases) {
        const activePh = phases.find((p) => p.id === currentPhaseId.value);
        if (activePh && activePh.status === 'SKIPPED') setPhase(currentPhaseId.value, 'WARN', 0, 'Прервано пользователем');
      }
    } else {
      hasTechnicalException = true;
      technicalErrorMsg = sanitizeDiagnosticText(err?.message || String(err));
    }
  } finally {
    try {
      if (enteredExecution && phases && presetBenchmarks && aaVerifications && lightingStages && settingsStore && uiStore && systemStore && ecoStore) {
        if (abortController?.signal.aborted && !hasTechnicalException) {
          wasCancelledByUser = true;
          markUnstartedItemsCancelled({ presetBenchmarks, aaVerifications, lightingStages });
        }
        currentPhaseId.value = 'phase-6-restoration';
        currentStepLabel.value = 'Фаза 6: Транзакционное восстановление состояния (R1–R8)...';
        const p6Start = performance.now();

        const { restorationSteps, restorationErrors, restorationStatus, safetyOverrideReason } =
          executeTransactionalRestorationR1ToR8({
            snapshot, capturePort: capturePort ?? null, gpuBridge: gpuBridge ?? null, settingsStore, uiStore, ecoStore,
        getActiveRawListenerCleanup: () => activeRawListenerCleanup.current, clearActiveRawListenerCleanup: () => { activeRawListenerCleanup.current = null; },
        getActiveValidationSnapshot: () => activeValidationSnapshot, clearActiveValidationSnapshot: () => { activeValidationSnapshot = null; },
        getReleaseShowcasePauseToken: () => releaseShowcasePauseToken, clearReleaseShowcasePauseToken: () => { releaseShowcasePauseToken = null; },
        getReleaseValidationGate: () => releaseValidationGate, clearReleaseValidationGate: () => { releaseValidationGate = null; },
        getReleaseEcoOverride: () => releaseEcoOverride, clearReleaseEcoOverride: () => { releaseEcoOverride = null; },
        lockOwner: 'unified-gpu-diag', gpuTimingModeToRestore: snapshot?.initialGpuTimingMode ?? null, warnings,
      });
        r7Reached = true;

        setPhase('phase-6-restoration', restorationStatus, performance.now() - p6Start,
          restorationStatus === 'PASS' ? 'Все 8 шагов восстановления (R1–R8) выполнены без утечек.' : 'Обнаружена ошибка восстановления в одном из шагов R1–R8.',
          restorationStatus === 'FAIL' ? restorationErrors.join('; ') : null);

        const { runState: computedRunState, overallStatus } = evaluateUnifiedDiagnosticStatusPrecedence({
          restorationStatus, restorationSteps, hasTechnicalException, wasCancelledByUser,
          phases, presetBenchmarks, aaVerifications, lightingStages,
        });
        finalRunState = computedRunState;
        const { recommendedPreset, reason: advisoryReason } = chooseAdvisoryRecommendedPreset(presetBenchmarks);
        const buildMeta = getRuntimeBuildMetadata(appVersion ?? undefined);

        runReport = buildUnifiedGpuDiagnosticReport({
          reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
          runState: finalRunState, overallStatus, restorationStatus, hasTechnicalException, technicalErrorMsg,
          advisoryRecommendedPreset: recommendedPreset, advisoryRecommendationReason: advisoryReason,
          userSavedPreset: snapshot?.graphicsPreset ?? settingsStore.graphicsPreset,
          lightingValidationPreset: requestedLightingPreset ?? snapshot?.graphicsPreset ?? settingsStore.graphicsPreset,
          safetyOverride: {
            occurred: safetyOverrideReason !== null, reason: safetyOverrideReason,
            initialEmergencyStopGeneration: snapshot?.showcaseEmergencyStopGenAtStart ?? 0,
            finalEmergencyStopGeneration: settingsStore.getShowcaseEmergencyStopGeneration(),
          },
          appVersion, buildMeta, systemInfo: systemStore.info,
          gpuBridge: gpuBridge ?? null, validationPortReady: Boolean(capturePort),
          preflightFramesDelta, phases, presetBenchmarks, aaVerifications,
          lightingStages, restorationSteps, restorationErrors, warnings,
        });
        lastReport.value = runReport;
      } else {
        finalRunState = 'failed';
        runReport = null;
        lastReport.value = null;
      }
    } catch (restErr: any) {
      hasTechnicalException = true;
      technicalErrorMsg = sanitizeDiagnosticText(restErr?.message || String(restErr));
      finalRunState = 'failed';
      runReport = null;
      lastReport.value = null;
    } finally {
      if (activeRawListenerCleanup.current) { const fn = activeRawListenerCleanup.current; activeRawListenerCleanup.current = null; try { fn(); } catch {} }
      if (activeValidationSnapshot && capturePort) { const snap = activeValidationSnapshot; activeValidationSnapshot = null; try { capturePort.exitValidationSession(snap); } catch {} }
      if (releaseValidationGate) { const fn = releaseValidationGate; releaseValidationGate = null; try { fn(); } catch {} }
      if (releaseEcoOverride) { const fn = releaseEcoOverride; releaseEcoOverride = null; try { fn(); } catch {} }
      if (releaseShowcasePauseToken) { const fn = releaseShowcasePauseToken; releaseShowcasePauseToken = null; try { fn(); } catch {} }
      if (snapshot && uiStore && uiStore.activeTab !== snapshot.uiActiveTab) { try { uiStore.activeTab = snapshot.uiActiveTab; } catch {} }
      if (!r7Reached && getDiagnosticLockOwner() === 'unified-gpu-diag') {
        releaseDiagnosticExecutionLock('unified-gpu-diag');
      }
      activeAbortController = null;
      runState.value = finalRunState === 'running' ? 'failed' : finalRunState;
      currentPhaseId.value = null;
      currentStepLabel.value = '';
      progressPercent.value = enteredExecution ? 100 : 0;
    }
  }

  return runReport;
}

export async function exportLastUnifiedGpuReport(): Promise<void> {
  if (!lastReport.value || isExporting.value) return;
  isExporting.value = true;
  lastExportError.value = null;
  lastExportPath.value = null;
  try {
    const res = await exportUnifiedGpuDiagnosticsHtmlReport(lastReport.value);
    if (!res.success && !res.canceled) lastExportError.value = res.error || 'Не удалось экспортировать HTML-отчёт';
    else if (res.success && res.filePath) lastExportPath.value = res.filePath;
  } catch (err: any) {
    lastExportError.value = err?.message || 'Ошибка экспорта HTML-отчёта';
  } finally {
    isExporting.value = false;
  }
}

export function useUnifiedGpuDiagnostics() {
  return {
    runState: readonly(runState), currentPhaseId: readonly(currentPhaseId),
    currentStepLabel: readonly(currentStepLabel), progressPercent: readonly(progressPercent),
    lastReport: readonly(lastReport), isExporting: readonly(isExporting),
    lastExportError: readonly(lastExportError), lastExportPath: readonly(lastExportPath),
    runUnifiedGpuDiagnostics, cancelUnifiedGpuDiagnostics, exportLastUnifiedGpuReport,
  };
}
