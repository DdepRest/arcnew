import { ref, readonly } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore, cloneAdaptiveRuntimeState } from '../stores/settings.store';
import { cloneGraphicsConfig, type GraphicsConfig } from '../logic/graphics-presets';
import { getDiagnosticLockOwner, releaseDiagnosticExecutionLock, tryAcquireDiagnosticExecutionLock } from '../logic/diagnostic-execution-lock';
import { getActiveBottleneckStage, getRegisteredBottleneckRawSampleListenerCount } from './useRenderBottleneckDiag';
import { DiagnosticAbortError, getPendingReactorFrameWaiterCount, getReactorGpuAuditBridge, getReactorValidationCapturePort, isDiagnosticAbortError } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type { DiagnosticFrameSampleEvent, ReactorGpuAuditBridge, ReactorValidationCapturePort, Stage1ManualOverrideSnapshot } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode } from '../../../components/reactor/modules/reactor-runtime-profiler';
import { captureRawGraphicsStorage, executeTransactionalRestorationR1ToR8 } from '../logic/unified-gpu-diagnostics-restoration';
import type { TransactionalRestorationOutcome, UserDiagnosticStateSnapshot } from '../logic/unified-gpu-diagnostics.types';
import { MALI_EXCLUDED_FACTORS, MALI_ISOLATION_VARIANTS, buildMaliEnvironmentInfo, buildMaliVariantConfig, classifyDiagnosticSampleEvent, computeDualConfigAudit, createFailedPreflightReport, formatMaliReportMarkdown } from '../logic/mali-isolation-variants';
import { buildRankedConfirmedBottlenecks, evaluateConfirmatoryPair, evaluatePairedScreening, selectConfirmatoryCandidates } from '../logic/mali-isolation-stats';
import { MALI_ISOLATION_SCHEMA_VERSION, type MaliConfirmatoryResult, type MaliFailedStepDiagnostic, type MaliIsolationProgressState, type MaliIsolationReport, type MaliReportOutcomeStatus, type MaliRunState, type MaliStepKind, type MaliStepMeasurement, type MaliVariantScreeningResult, type RunMaliIsolationOptions } from '../logic/mali-isolation.types';
import { runSingleMeasurementStep, type MaliDprProbeConfig, type ResolvedMaliIsolationOpts } from './mali-isolation-step-runner';
import { computeMaliProgressEstimate } from '../logic/mali-isolation-progress';

const runState = ref<MaliRunState>('idle');
const progressState = ref<MaliIsolationProgressState>({ runState: 'idle', phaseLabel: '', currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0, stageNumber: null, stageLabel: '', estimatedRemainingMs: null });
const lastReport = ref<MaliIsolationReport | null>(null);
const lastActionMessage = ref<string | null>(null);
const lastActionError = ref<string | null>(null);
let activeAbortController: AbortController | null = null;
let activeAbortReason: string | null = null;

export function cancelMaliBottleneckIsolation(reason = 'Cancelled by user'): void {
  if (runState.value === 'running' && activeAbortController) {
    activeAbortReason = reason;
    progressState.value = { ...progressState.value, phaseLabel: 'Отмена и восстановление исходных настроек...', estimatedRemainingMs: null };
    activeAbortController.abort();
  }
}

export function isValidActiveRenderSample(ev: DiagnosticFrameSampleEvent): boolean {
  return classifyDiagnosticSampleEvent(ev).valid;
}


export async function runMaliBottleneckIsolation(options: RunMaliIsolationOptions = {}): Promise<MaliIsolationReport | null> {
  if (runState.value === 'running' || !tryAcquireDiagnosticExecutionLock('mali-isolation-diag')) return lastReport.value;
  let releaseShowcasePauseToken: (() => void) | null = null, releaseEcoOverride: (() => void) | null = null, releaseValidationGate: (() => void) | null = null;
  let activeValidationSnapshot: Stage1ManualOverrideSnapshot | null = null;
  const activeRawListenerCleanup: { current: (() => void) | null } = { current: null };
  let capturePort: ReactorValidationCapturePort | null = null, gpuBridge: ReactorGpuAuditBridge | null = null;
  let uiStore: ReturnType<typeof useUIStore> | null = null, settingsStore: ReturnType<typeof useSettingsStore> | null = null, ecoStore: ReturnType<typeof useEcoStore> | null = null;
  let snapshot: UserDiagnosticStateSnapshot | null = null, r7Reached = false;
  const envListenersCleanup: { current: (() => void) | null } = { current: null };
  const clearEnvListeners = () => { const fn = envListenersCleanup.current; if (!fn) return; envListenersCleanup.current = null; try { fn(); } catch {} };
  let transactionStarted = false, restorationAttempted = false, restorationOutcome: TransactionalRestorationOutcome | null = null, restorationDurationMs: number | null = null;
  let initialTimingMode: GpuTimingMode | null = null, runtimeTimingModeVerified: 'frame' | null = null, failedStep: MaliFailedStepDiagnostic | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | null = null;
  const clearElapsedTimer = () => { if (elapsedTimer !== null) { clearInterval(elapsedTimer); elapsedTimer = null; } };
  const startedAtMs = performance.now(), reportId = `arc100-${Date.now()}`, generatedAtIso = new Date().toISOString();
  const warnings: string[] = [], steps: MaliStepMeasurement[] = [], screeningResults: MaliVariantScreeningResult[] = [], confirmatoryResults: MaliConfirmatoryResult[] = [];
  let abortReason: string | null = null, wasCancelled = false, hasTechError = false;

  const runRestorationOnce = () => {
    if (restorationAttempted || !settingsStore || !uiStore || !ecoStore) return;
    restorationAttempted = true;
    const restStartMs = performance.now();
    try {
      restorationOutcome = executeTransactionalRestorationR1ToR8({
        snapshot, capturePort, gpuBridge, settingsStore, uiStore, ecoStore,
        getActiveRawListenerCleanup: () => activeRawListenerCleanup.current, clearActiveRawListenerCleanup: () => { activeRawListenerCleanup.current = null; },
        getActiveValidationSnapshot: () => activeValidationSnapshot, clearActiveValidationSnapshot: () => { activeValidationSnapshot = null; },
        getReleaseShowcasePauseToken: () => releaseShowcasePauseToken, clearReleaseShowcasePauseToken: () => { releaseShowcasePauseToken = null; },
        getReleaseValidationGate: () => releaseValidationGate, clearReleaseValidationGate: () => { releaseValidationGate = null; },
        getReleaseEcoOverride: () => releaseEcoOverride, clearReleaseEcoOverride: () => { releaseEcoOverride = null; },
        lockOwner: 'mali-isolation-diag', gpuTimingModeToRestore: initialTimingMode, warnings,
      });
      r7Reached = true;
    } catch (restErr: any) {
      const msg = `Restoration exception: ${String(restErr?.message || restErr)}`;
      hasTechError = true; if (!abortReason) abortReason = msg; warnings.push(msg);
      restorationOutcome = { restorationStatus: 'FAIL', restorationSteps: [], restorationErrors: [msg], safetyOverrideReason: null };
      try { capturePort?.setTransientDiagnosticConfig?.(null); } catch {}
      if (initialTimingMode === 'frame' || initialTimingMode === 'pass_diagnostic') { try { gpuBridge?.setGpuTimingMode?.(initialTimingMode); } catch {} }
    } finally { restorationDurationMs = Math.max(0, Math.round(performance.now() - restStartMs)); }
  };

  try {
    runState.value = 'running'; lastActionError.value = null; lastActionMessage.value = null;
    capturePort = getReactorValidationCapturePort(); gpuBridge = getReactorGpuAuditBridge();
    uiStore = useUIStore(); settingsStore = useSettingsStore(); ecoStore = useEcoStore();
    const rawMode = gpuBridge?.getRuntimeProfilerSnapshot?.()?.gpuTimingMode ?? null;
    initialTimingMode = rawMode === 'frame' || rawMode === 'pass_diagnostic' ? rawMode : null;
    const preflightFailure = !capturePort || !gpuBridge ? 'Reactor ValidationCapturePort or ReactorGpuAuditBridge unavailable.'
      : gpuBridge.getWebglState() !== 'available' ? `WebGL2 runtime unavailable (state=${gpuBridge.getWebglState()}).`
      : typeof capturePort.subscribeDiagnosticFrameSamples !== 'function' ? 'ReactorValidationCapturePort.subscribeDiagnosticFrameSamples is unavailable.'
      : initialTimingMode === null ? 'RuntimeProfilerSnapshot.gpuTimingMode is missing or invalid; refusing unsafe diagnostic run.'
      : initialTimingMode === 'pass_diagnostic' && typeof gpuBridge.setGpuTimingMode !== 'function' ? 'GPU timing mode is pass_diagnostic but ReactorGpuAuditBridge.setGpuTimingMode is unavailable.'
      : typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'Page is hidden at diagnostic preflight.' : null;

    if (preflightFailure) {
      releaseDiagnosticExecutionLock('mali-isolation-diag'); r7Reached = true;
      const failReport = createFailedPreflightReport({
        schemaVersion: MALI_ISOLATION_SCHEMA_VERSION, reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
        abortReason: preflightFailure, gpuBridge, initialTimingMode, savedConfig: settingsStore.graphicsConfig, savedPreset: settingsStore.graphicsPreset, configuredTargetFps: settingsStore.targetFps,
      });
      const lockMsg = getDiagnosticLockOwner() !== null ? ` Diagnostic lock remained held by ${String(getDiagnosticLockOwner())}.` : '';
      const notExecutedMsg = `R1-R8 restoration was not executed because preflight stopped before diagnostic transaction mutation.${lockMsg}`;
      failReport.restorationStatus = 'FAIL'; failReport.restorationSteps = []; failReport.restorationErrors = [notExecutedMsg]; failReport.warnings = [preflightFailure, notExecutedMsg];
      lastActionError.value = preflightFailure; lastReport.value = failReport; runState.value = 'failed';
      progressState.value = { runState: 'failed', phaseLabel: preflightFailure, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0, stageNumber: null, stageLabel: '', estimatedRemainingMs: null };
      return failReport;
    }

    const validCapturePort = capturePort!, validGpuBridge = gpuBridge!;
    const savedConfig = cloneGraphicsConfig(settingsStore.graphicsConfig);
    const qmSnap = validCapturePort.getQualityManagerSnapshot();
    const baselineAudit = computeDualConfigAudit({ savedPreset: settingsStore.graphicsPreset, savedConfig, preRunEffectiveConfig: validCapturePort.getEffectiveGraphicsConfig(), qmSnapshot: qmSnap });
    if (baselineAudit.preRunAdaptiveDriftDetected) warnings.push(`Pre-run adaptive drift detected (step=${baselineAudit.preRunAdaptiveStep}, diffs=${baselineAudit.savedVsEffectiveDiffs.length}). OFAT variants use savedConfig.`);
    const showcaseActive = Boolean(settingsStore.showcaseActive), initialShowcasePaused = Boolean(settingsStore.isShowcasePaused);
    snapshot = {
      graphicsPreset: settingsStore.graphicsPreset, graphicsConfig: savedConfig, hasUserSelectedGraphicsPreset: Boolean(settingsStore.hasUserSelectedGraphicsPreset),
      graphicsQuality: settingsStore.graphicsQuality, renderScale: settingsStore.renderScale, adaptiveRuntimeState: cloneAdaptiveRuntimeState(settingsStore.adaptiveRuntimeState),
      rawGraphicsStorage: captureRawGraphicsStorage(), showcaseActive, showcaseRemainingSec: Number(settingsStore.showcaseRemainingSec || 0),
      showcasePreviousTab: settingsStore.showcasePreviousTab, showcaseEmergencyStopGenAtStart: settingsStore.getShowcaseEmergencyStopGeneration(),
      isShowcasePaused: initialShowcasePaused, qualityManagerSnapshot: qmSnap, hadPreRunStage1ManualOverrides: validCapturePort.isValidationIsolationActive(),
      baselineRawListenerCount: getRegisteredBottleneckRawSampleListenerCount(), baselineSampleSubscriberCount: validCapturePort.getDiagnosticFrameSampleSubscriberCount?.() ?? 0,
      baselinePendingFrameWaiterCount: getPendingReactorFrameWaiterCount(), initialGpuTimingMode: initialTimingMode,
      uiActiveTab: uiStore.activeTab, activeBottleneckStage: getActiveBottleneckStage(), ecoOverrideActiveAtStart: Boolean(ecoStore.isDiagnosticEcoOverrideActive),
    };
    const opts: ResolvedMaliIsolationOpts = {
      b0WarmupMinFrames: options.b0WarmupMinFrames ?? 8, b0WarmupMinMs: options.b0WarmupMinMs ?? 1500, stepWarmupMinFrames: options.stepWarmupMinFrames ?? 6,
      stepWarmupMinMs: options.stepWarmupMinMs ?? 1000, minValidSamples: options.minValidSamples ?? 30, measureMinMs: options.measureMinMs ?? 3500,
      measureMaxMs: options.measureMaxMs ?? 12000, pbrTimeoutMs: options.pbrTimeoutMs ?? 15000, pbrPollIntervalMs: options.pbrPollIntervalMs ?? 50, frameTimeoutMs: options.frameTimeoutMs ?? 4500,
    };
    const selectedVariants = options.variantIds?.length ? MALI_ISOLATION_VARIANTS.filter((v) => options.variantIds!.includes(v.id)) : [...MALI_ISOLATION_VARIANTS];
    const totalScreeningPlanned = 1 + selectedVariants.length * 2;
    let totalStepsPlanned = totalScreeningPlanned;
    let activeStageNumber: 1 | 2 = 1;
    let activeStageLabel = 'Стадия 1: скрининг V1–V11';
    let stepIndex = 0;
    const perStepFallbackMs = opts.stepWarmupMinMs + opts.measureMinMs;
    const refreshProgressTiming = (stepId: string | null, phaseLabel: string) => {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAtMs));
      const est = computeMaliProgressEstimate({ stageNumber: activeStageNumber, completedSteps: Math.max(0, stepIndex - 1), totalStepsPlanned, elapsedMs, perStepFallbackMs, stage1StepCount: totalScreeningPlanned });
      progressState.value = { runState: 'running', phaseLabel, currentStepId: stepId, currentStepIndex: stepIndex, totalStepsPlanned, progressPercent: est.progressPercent, elapsedMs, stageNumber: activeStageNumber, stageLabel: activeStageLabel, estimatedRemainingMs: est.estimatedRemainingMs };
    };
    const updateProgress = (stepId: string, phaseLabel: string, stageNumber: 1 | 2 = activeStageNumber, stageLabel = activeStageLabel) => {
      activeStageNumber = stageNumber;
      activeStageLabel = stageLabel;
      stepIndex++;
      refreshProgressTiming(stepId, phaseLabel);
    };
    progressState.value = { runState: 'running', phaseLabel: 'Подготовка и проверка WebGL2...', currentStepId: 'INIT', currentStepIndex: 0, totalStepsPlanned, progressPercent: 2, elapsedMs: 0, stageNumber: 1, stageLabel: activeStageLabel, estimatedRemainingMs: perStepFallbackMs * totalStepsPlanned };
    elapsedTimer = setInterval(() => {
      if (runState.value !== 'running' || !progressState.value.currentStepId || progressState.value.phaseLabel.startsWith('Отмена')) return;
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAtMs));
      const prev = progressState.value;
      const est = computeMaliProgressEstimate({ stageNumber: prev.stageNumber === 2 ? 2 : 1, completedSteps: Math.max(0, prev.currentStepIndex - 1), totalStepsPlanned: Math.max(1, prev.totalStepsPlanned), elapsedMs, perStepFallbackMs, stage1StepCount: totalScreeningPlanned });
      progressState.value = { ...prev, elapsedMs, estimatedRemainingMs: prev.estimatedRemainingMs !== null && prev.estimatedRemainingMs !== undefined ? Math.max(0, est.estimatedRemainingMs ?? 0) : est.estimatedRemainingMs };
    }, 500);

    transactionStarted = true;
    try {
      if (showcaseActive) releaseShowcasePauseToken = settingsStore.acquireShowcasePauseToken();
      if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
      releaseEcoOverride = ecoStore.acquireDiagnosticEcoOverride('mali-isolation-diag');
      releaseValidationGate = validCapturePort.acquireValidationRenderGate();
      validGpuBridge.setGpuTimingMode?.('frame');
      const verifiedTimingMode = validGpuBridge.getRuntimeProfilerSnapshot?.()?.gpuTimingMode ?? null;
      if (verifiedTimingMode !== 'frame') throw new Error(`GPU timing mode failed verification after switch (expected frame, got ${String(verifiedTimingMode)}).`);
      runtimeTimingModeVerified = 'frame';

      const abortController = new AbortController();
      activeAbortController = abortController; activeAbortReason = null;
      const signal = abortController.signal;
      const onVisibility = () => { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { activeAbortReason = 'Aborted: page became hidden during measurement'; abortController.abort(); } };
      const onContextLost = () => { activeAbortReason = 'Aborted: WebGL context lost during measurement'; abortController.abort(); };
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('webglcontextlost', onContextLost, true);
      envListenersCleanup.current = () => {
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisibility);
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('webglcontextlost', onContextLost, true);
      };
      const recordFailedStep = (diag: MaliFailedStepDiagnostic | null) => { if (!failedStep && diag) failedStep = diag; };
      const measureStep = (stepId: string, kind: MaliStepKind, label: string, config: GraphicsConfig, variantId: MaliStepMeasurement['variantId'] = null, isB0 = false, dprProbe?: MaliDprProbeConfig) =>
        runSingleMeasurementStep({ stepId, kind, variantId, label, config, isB0, capturePort: validCapturePort, gpuBridge: validGpuBridge, opts, signal, setActiveCleanup: (fn) => { activeRawListenerCleanup.current = fn; }, dprProbe, onStepFailed: recordFailedStep });

      updateProgress('B0', 'Базовый замер B0...', 1, 'Стадия 1: скрининг V1–V11');
      const b0Res = await measureStep('B0', 'baseline', 'Baseline (B0)', baselineAudit.savedConfig, null, true);
      if (!('measurement' in b0Res)) throw new Error('Unexpected skipped result for B0');
      const b0 = b0Res.measurement;
      steps.push(b0);
      let prevBase = b0, baseNum = 1;
      for (const variant of selectedVariants) {
        if (signal.aborted) throw new DiagnosticAbortError(activeAbortReason || 'Cancelled by user');
        const vConfig = buildMaliVariantConfig(baselineAudit.savedConfig, variant);
        updateProgress(variant.id, `Замер ${variant.id} (${variant.label})...`, 1, 'Стадия 1: скрининг V1–V11');
        const vRes = await measureStep(
          variant.id,
          'variant',
          variant.label,
          vConfig,
          variant.id,
          false,
          variant.isDprProbe ? { variant, baselineTargetDpr: baselineAudit.savedConfig.targetDpr, prevBase } : undefined
        );
        if (!('measurement' in vRes)) {
          screeningResults.push(vRes.screeningResult);
          stepIndex += 1;
          refreshProgressTiming(variant.id, `Пропуск ${variant.id} (${vRes.screeningResult.skipReason || 'без изменений'})`);
          continue;
        }
        const vStep = vRes.measurement;
        steps.push(vStep);
        const bPostId = `B${baseNum++}`;
        updateProgress(bPostId, `Контрольный базовый замер ${bPostId}...`, 1, 'Стадия 1: скрининг V1–V11');
        const bPostRes = await measureStep(bPostId, 'baseline', `Baseline (${bPostId})`, baselineAudit.savedConfig);
        if (!('measurement' in bPostRes)) throw new Error(`Unexpected skipped result for ${bPostId}`);
        const bPost = bPostRes.measurement;
        steps.push(bPost);
        screeningResults.push(evaluatePairedScreening({ variant, bPre: prevBase, variantStep: vStep, bPost }));
        prevBase = bPost;
      }

      const candidates = selectConfirmatoryCandidates(screeningResults, 3);
      if (candidates.length > 0 && !signal.aborted) {
        totalStepsPlanned = stepIndex + 1 + candidates.length * 2;
        updateProgress('Bc0', 'Подтверждающий базовый замер Bc0...', 2, 'Стадия 2: подтверждение');
        const bcPreRes = await measureStep('Bc0', 'confirmatory_baseline', 'Confirmatory Baseline (Bc0)', baselineAudit.savedConfig);
        if (!('measurement' in bcPreRes)) throw new Error('Unexpected skipped result for Bc0');
        let bcPre = bcPreRes.measurement;
        steps.push(bcPre);
        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i], vDef = MALI_ISOLATION_VARIANTS.find((v) => v.id === cand.variantId)!;
          const vConfirmId = `Vc${i + 1}_${cand.variantId}`;
          updateProgress(vConfirmId, `Обратная проверка ${cand.variantId} (${vDef.label})...`, 2, 'Стадия 2: подтверждение');
          const vConfirmRes = await measureStep(vConfirmId, 'confirmatory_variant', `Confirm ${vDef.label}`, buildMaliVariantConfig(baselineAudit.savedConfig, vDef), cand.variantId);
          if (!('measurement' in vConfirmRes)) throw new Error(`Unexpected skipped result for ${vConfirmId}`);
          const vConfirm = vConfirmRes.measurement;
          steps.push(vConfirm);
          const bcPostId = `Bc${i + 1}`;
          updateProgress(bcPostId, `Контрольный базовый замер ${bcPostId}...`, 2, 'Стадия 2: подтверждение');
          const bcPostRes = await measureStep(bcPostId, 'confirmatory_baseline', `Confirmatory Baseline (${bcPostId})`, baselineAudit.savedConfig);
          if (!('measurement' in bcPostRes)) throw new Error(`Unexpected skipped result for ${bcPostId}`);
          const bcPost = bcPostRes.measurement;
          steps.push(bcPost);
          confirmatoryResults.push(evaluateConfirmatoryPair({ screening: cand, reverseOrderIndex: i + 1, bPre: bcPre, variantStep: vConfirm, bPost: bcPost }));
          bcPre = bcPost;
        }
      }
    } catch (runErr: any) {
      if (isDiagnosticAbortError(runErr) || activeAbortController?.signal.aborted) {
        wasCancelled = !activeAbortReason || activeAbortReason === 'Cancelled by user';
        abortReason = activeAbortReason || 'Cancelled by user';
        if (!wasCancelled) hasTechError = true;
      } else { hasTechError = true; abortReason = String(runErr?.message || runErr); }
    } finally { clearEnvListeners(); }

    runRestorationOnce();
    const restoration: TransactionalRestorationOutcome = restorationOutcome ?? { restorationStatus: 'FAIL', restorationSteps: [], restorationErrors: ['Restoration did not execute'], safetyOverrideReason: null };
    const verifiedRestorationStatus: 'PASS' | 'FAIL' = restorationAttempted && restoration.restorationStatus === 'PASS' && restoration.restorationErrors.length === 0 && restoration.restorationSteps.length === 8 && restoration.restorationSteps.every((s) => s.status === 'PASS') ? 'PASS' : 'FAIL';
    const ranked = hasTechError || wasCancelled ? [] : buildRankedConfirmedBottlenecks(screeningResults, confirmatoryResults);
    let finalState: MaliRunState = 'completed', outcomeStatus: MaliReportOutcomeStatus = 'no_significant_bottleneck_confirmed';
    if (verifiedRestorationStatus === 'FAIL' || hasTechError) { finalState = 'failed'; outcomeStatus = 'aborted_or_failed'; }
    else if (wasCancelled) { finalState = 'cancelled'; outcomeStatus = 'cancelled'; }
    else if (ranked.length > 0) outcomeStatus = 'completed_with_confirmed_bottleneck';
    if (finalState === 'failed' && abortReason) lastActionError.value = abortReason;

    const report: MaliIsolationReport = {
      schemaVersion: MALI_ISOLATION_SCHEMA_VERSION, reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      runState: finalState, outcomeStatus, abortReason, environment: buildMaliEnvironmentInfo(validGpuBridge, initialTimingMode, runtimeTimingModeVerified, settingsStore.targetFps),
      baselineAudit, excludedFactors: [...MALI_EXCLUDED_FACTORS], steps, screeningResults, confirmatoryCandidates: confirmatoryResults.map((c) => c.variantId),
      confirmatoryResults, rankedConfirmedBottlenecks: ranked, restorationStatus: verifiedRestorationStatus, restorationDurationMs,
      restorationSteps: restoration.restorationSteps, restorationErrors: restoration.restorationErrors, warnings, failedStep,
    };
    lastReport.value = report; runState.value = finalState;
    progressState.value = { runState: finalState, phaseLabel: '', currentStepId: null, currentStepIndex: stepIndex, totalStepsPlanned, progressPercent: 100, elapsedMs: report.totalDurationMs, stageNumber: null, stageLabel: '', estimatedRemainingMs: 0 };
    return report;
  } catch (fatalErr: any) {
    if (transactionStarted && !restorationAttempted) runRestorationOnce();
    const msg = String(fatalErr?.message || fatalErr);
    lastActionError.value = msg; runState.value = 'failed';
    const failReport = createFailedPreflightReport({
      schemaVersion: MALI_ISOLATION_SCHEMA_VERSION, reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      abortReason: abortReason || msg, gpuBridge, initialTimingMode, savedConfig: settingsStore?.graphicsConfig ?? ({} as GraphicsConfig),
      savedPreset: settingsStore?.graphicsPreset ?? 'Ultra', configuredTargetFps: settingsStore?.targetFps ?? null,
    });
    const rOutcome = restorationOutcome as TransactionalRestorationOutcome | null;
    failReport.restorationStatus = 'FAIL'; failReport.restorationDurationMs = restorationDurationMs; failReport.failedStep = failedStep;
    failReport.restorationSteps = rOutcome?.restorationSteps ?? []; failReport.restorationErrors = rOutcome?.restorationErrors.length ? rOutcome.restorationErrors : [msg];
    lastReport.value = failReport;
    progressState.value = { runState: 'failed', phaseLabel: failReport.abortReason ?? msg, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: failReport.totalDurationMs, stageNumber: null, stageLabel: '', estimatedRemainingMs: null };
    return failReport;
  } finally {
    clearElapsedTimer();
    clearEnvListeners();
    if (activeRawListenerCleanup.current) { const fn = activeRawListenerCleanup.current; activeRawListenerCleanup.current = null; try { fn(); } catch {} }
    if (releaseValidationGate) { const fn = releaseValidationGate; releaseValidationGate = null; try { fn(); } catch {} }
    if (releaseEcoOverride) { const fn = releaseEcoOverride; releaseEcoOverride = null; try { fn(); } catch {} }
    if (releaseShowcasePauseToken) { const fn = releaseShowcasePauseToken; releaseShowcasePauseToken = null; try { fn(); } catch {} }
    if (snapshot && uiStore && uiStore.activeTab !== snapshot.uiActiveTab) { try { uiStore.activeTab = snapshot.uiActiveTab; } catch {} }
    if (!r7Reached && getDiagnosticLockOwner() === 'mali-isolation-diag') releaseDiagnosticExecutionLock('mali-isolation-diag');
    activeAbortController = null; activeAbortReason = null;
    if (runState.value === 'running') runState.value = 'failed';
  }
}

export function exportMaliReportJson(report: MaliIsolationReport | null = lastReport.value): boolean {
  if (!report || typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { lastActionError.value = 'Browser Blob export is unavailable.'; return false; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })), anchor = document.createElement('a');
  anchor.href = url; anchor.download = `${report.reportId}.json`; anchor.rel = 'noopener';
  document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
  lastActionMessage.value = `JSON exported: ${anchor.download}`; lastActionError.value = null; return true;
}

export async function copyMaliReportMarkdown(report: MaliIsolationReport | null = lastReport.value): Promise<boolean> {
  if (!report || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) { lastActionError.value = 'Clipboard API unavailable.'; return false; }
  await navigator.clipboard.writeText(formatMaliReportMarkdown(report));
  lastActionMessage.value = 'Markdown summary copied to clipboard.'; lastActionError.value = null; return true;
}

export function useMaliBottleneckIsolation() {
  return { runState: readonly(runState), progressState: readonly(progressState), lastReport: readonly(lastReport), lastActionMessage: readonly(lastActionMessage), lastActionError: readonly(lastActionError), runMaliBottleneckIsolation, cancelMaliBottleneckIsolation, exportMaliReportJson, copyMaliReportMarkdown };
}
