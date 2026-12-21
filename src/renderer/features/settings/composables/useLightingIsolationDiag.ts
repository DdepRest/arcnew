import { ref, readonly } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore, cloneAdaptiveRuntimeState } from '../stores/settings.store';
import { cloneGraphicsConfig } from '../logic/graphics-presets';
import { getDiagnosticLockOwner, releaseDiagnosticExecutionLock, tryAcquireDiagnosticExecutionLock } from '../logic/diagnostic-execution-lock';
import { getActiveBottleneckStage, getRegisteredBottleneckRawSampleListenerCount } from './useRenderBottleneckDiag';
import { DiagnosticAbortError, getPendingReactorFrameWaiterCount, getReactorGpuAuditBridge, getReactorValidationCapturePort, isDiagnosticAbortError, waitForCompletedReactorFrames } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type { ReactorGpuAuditBridge, ReactorValidationCapturePort, Stage1ManualOverrideSnapshot } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode } from '../../../components/reactor/modules/reactor-runtime-profiler';
import { createCanonicalFrozenEnergyState, type ReactorFrozenEnergyState, type ReactorLightingDiagOverride, type ReactorLightingGroupSnapshot } from '../../../components/reactor/modules/reactor-lighting-diag-override';
import { captureRawGraphicsStorage, executeTransactionalRestorationR1ToR8 } from '../logic/unified-gpu-diagnostics-restoration';
import type { TransactionalRestorationOutcome, UserDiagnosticStateSnapshot } from '../logic/unified-gpu-diagnostics.types';
import { buildMaliEnvironmentInfo, computeDualConfigAudit } from '../logic/mali-isolation-variants';
import type { MaliRunState, MaliStepKind } from '../logic/mali-isolation.types';
import { collectSamplesUntil, TRANSITION_FRAME_TIMEOUT_MS } from './mali-isolation-step-runner';
import { computeMaliProgressEstimate } from '../logic/mali-isolation-progress';
import { ALL_LIGHTING_VARIANTS_BY_ID, LIGHTING_ISOLATION_MATRIX, L_ALL_PERIPH_VARIANT, buildLightingInventorySummary, shouldTriggerPeripheralBundle, validateLightingPreflight, verifyLightingPinFingerprint } from '../logic/lighting-isolation-matrix';
import { MAX_LIGHTING_CONFIRMATORY_CANDIDATES, aggregateLightingStepSamples, buildRankedConfirmedLightingGroups, createSkippedLightingScreeningResult, evaluateLightingConfirmatoryPair, evaluateLightingPairedScreening, selectLightingConfirmatoryCandidates } from '../logic/lighting-isolation-stats';
import { createFailedLightingPreflightReport, formatLightingReportMarkdown } from '../logic/lighting-isolation-report';
import { LIGHTING_ISOLATION_SCHEMA_VERSION, type LightingConfirmatoryResult, type LightingIsolationProgressState, type LightingIsolationReport, type LightingPinFingerprint, type LightingReportOutcomeStatus, type LightingStepMeasurement, type LightingVariantId, type LightingVariantRole, type LightingVariantScreeningResult, type RunLightingIsolationOptions } from '../logic/lighting-isolation.types';

const runState = ref<MaliRunState>('idle');
const progressState = ref<LightingIsolationProgressState>({
  runState: 'idle', phaseLabel: '', currentStepId: null, currentStepIndex: 0,
  totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0, stageNumber: null,
  stageLabel: '', estimatedRemainingMs: null,
});
const lastReport = ref<LightingIsolationReport | null>(null);
const lastActionMessage = ref<string | null>(null);
const lastActionError = ref<string | null>(null);
let activeAbortController: AbortController | null = null;
let activeAbortReason: string | null = null;

export function cancelLightingIsolationDiag(reason = 'Cancelled by user'): void {
  if (runState.value === 'running' && activeAbortController) {
    activeAbortReason = reason;
    progressState.value = { ...progressState.value, phaseLabel: 'Отмена и восстановление освещения...', estimatedRemainingMs: null };
    activeAbortController.abort();
  }
}

function captureFingerprint(capturePort: ReactorValidationCapturePort, gpuBridge: ReactorGpuAuditBridge): LightingPinFingerprint {
  const effectiveConfig = cloneGraphicsConfig(capturePort.getEffectiveGraphicsConfig());
  const dims = gpuBridge.getRuntimeDimensions?.() ?? null;
  return {
    effectiveConfig,
    effectiveDpr: capturePort.getEffectiveDpr?.() ?? gpuBridge.getPixelRatio?.() ?? 1,
    effectiveRenderScale: gpuBridge.getEffectiveRenderScale?.() ?? effectiveConfig.renderScale,
    drawingBufferWidth: dims?.drawingBufferWidth ?? 0,
    drawingBufferHeight: dims?.drawingBufferHeight ?? 0,
    memoryTargetInfo: capturePort.getMemoryTargetInfo?.() ?? null,
    enabledPassLabels: gpuBridge.getEnabledPassLabels?.() ?? [],
  };
}

export async function runLightingIsolationDiag(options: RunLightingIsolationOptions = {}): Promise<LightingIsolationReport | null> {
  if (runState.value === 'running' || !tryAcquireDiagnosticExecutionLock('lighting-isolation-diag')) return lastReport.value;

  let releaseShowcasePauseToken: (() => void) | null = null, releaseEcoOverride: (() => void) | null = null, releaseValidationGate: (() => void) | null = null;
  let activeValidationSnapshot: Stage1ManualOverrideSnapshot | null = null;
  const activeRawListenerCleanup: { current: (() => void) | null } = { current: null };
  let capturePort: ReactorValidationCapturePort | null = null, gpuBridge: ReactorGpuAuditBridge | null = null;
  let uiStore: ReturnType<typeof useUIStore> | null = null, settingsStore: ReturnType<typeof useSettingsStore> | null = null, ecoStore: ReturnType<typeof useEcoStore> | null = null;
  let snapshot: UserDiagnosticStateSnapshot | null = null, preRunLightingSnapshot: ReactorLightingGroupSnapshot | null = null;
  let frozenEnergyState: ReactorFrozenEnergyState | null = null, r7Reached = false;
  const envListenersCleanup: { current: (() => void) | null } = { current: null };
  const clearEnvListeners = () => { const fn = envListenersCleanup.current; if (!fn) return; envListenersCleanup.current = null; try { fn(); } catch {} };
  let transactionStarted = false, restorationAttempted = false, restorationDurationMs: number | null = null; const restorationOutcomeRef: { current: TransactionalRestorationOutcome | null } = { current: null };
  let initialTimingMode: GpuTimingMode | null = null, runtimeTimingModeVerified: 'frame' | null = null;
  let elapsedTimer: ReturnType<typeof setInterval> | null = null;
  const clearElapsedTimer = () => { if (elapsedTimer !== null) { clearInterval(elapsedTimer); elapsedTimer = null; } };
  const startedAtMs = performance.now(), reportId = `arc107-${Date.now()}`, generatedAtIso = new Date().toISOString();
  const warnings: string[] = [], steps: LightingStepMeasurement[] = [];
  const screeningResults: LightingVariantScreeningResult[] = [], radiometricControlResults: LightingVariantScreeningResult[] = [];
  const confirmatoryResults: LightingConfirmatoryResult[] = [];
  let coupledControlTriggered = false, coupledControlResult: LightingVariantScreeningResult | null = null;
  let abortReason: string | null = null, wasCancelled = false, hasTechError = false;

  const runRestorationOnce = () => {
    if (restorationAttempted || !settingsStore || !uiStore || !ecoStore) return;
    restorationAttempted = true;
    const restStartMs = performance.now();
    try {
      restorationOutcomeRef.current = executeTransactionalRestorationR1ToR8({
        snapshot, capturePort, gpuBridge, settingsStore, uiStore, ecoStore,
        getActiveRawListenerCleanup: () => activeRawListenerCleanup.current, clearActiveRawListenerCleanup: () => { activeRawListenerCleanup.current = null; },
        getActiveValidationSnapshot: () => activeValidationSnapshot, clearActiveValidationSnapshot: () => { activeValidationSnapshot = null; },
        getReleaseShowcasePauseToken: () => releaseShowcasePauseToken, clearReleaseShowcasePauseToken: () => { releaseShowcasePauseToken = null; },
        getReleaseValidationGate: () => releaseValidationGate, clearReleaseValidationGate: () => { releaseValidationGate = null; },
        getReleaseEcoOverride: () => releaseEcoOverride, clearReleaseEcoOverride: () => { releaseEcoOverride = null; },
        lockOwner: 'lighting-isolation-diag', gpuTimingModeToRestore: initialTimingMode,
        preRunLightingSnapshot, warnings,
      });
      r7Reached = true;
    } catch (restErr: any) {
      const msg = `Restoration exception: ${String(restErr?.message || restErr)}`;
      hasTechError = true; if (!abortReason) abortReason = msg; warnings.push(msg);
      restorationOutcomeRef.current = { restorationStatus: 'FAIL', restorationSteps: [], restorationErrors: [msg], safetyOverrideReason: null };
      try { capturePort?.setTransientLightingOverride?.(null); } catch {}
      try { capturePort?.setDiagnosticFrozenEnergyState?.(null); } catch {}
      try { capturePort?.setTransientDiagnosticConfig?.(null); } catch {}
      if (preRunLightingSnapshot) { try { capturePort?.restoreLightingGroupSnapshot?.(preRunLightingSnapshot); } catch {} }
    } finally { restorationDurationMs = Math.max(0, Math.round(performance.now() - restStartMs)); }
  };

  try {
    runState.value = 'running'; lastActionError.value = null; lastActionMessage.value = null;
    capturePort = getReactorValidationCapturePort(); gpuBridge = getReactorGpuAuditBridge();
    uiStore = useUIStore(); settingsStore = useSettingsStore(); ecoStore = useEcoStore();
    const rawMode = gpuBridge?.getRuntimeProfilerSnapshot?.()?.gpuTimingMode ?? null;
    initialTimingMode = rawMode === 'frame' || rawMode === 'pass_diagnostic' ? rawMode : null;
    const savedConfig = cloneGraphicsConfig(settingsStore.graphicsConfig);
    const hasArc107Port = Boolean(
      capturePort &&
        typeof capturePort.setTransientLightingOverride === 'function' &&
        typeof capturePort.getTransientLightingOverride === 'function' &&
        typeof capturePort.setDiagnosticFrozenEnergyState === 'function' &&
        typeof capturePort.getDiagnosticFrozenEnergyState === 'function' &&
        typeof capturePort.getLightingGroupSnapshot === 'function' &&
        typeof capturePort.restoreLightingGroupSnapshot === 'function' &&
        typeof capturePort.captureCurrentLightColor === 'function'
    );
    const candidateLightingSnap = hasArc107Port ? capturePort!.getLightingGroupSnapshot!() : null;
    const preflightFailure =
      !capturePort || !gpuBridge ? 'Reactor ValidationCapturePort or ReactorGpuAuditBridge unavailable.'
      : !hasArc107Port ? 'ARC-107 lighting isolation methods missing on ReactorValidationCapturePort.'
      : gpuBridge.getWebglState() !== 'available' ? `WebGL2 runtime unavailable (state=${gpuBridge.getWebglState()}).`
      : typeof capturePort.subscribeDiagnosticFrameSamples !== 'function' ? 'subscribeDiagnosticFrameSamples is unavailable.'
      : initialTimingMode === null ? 'gpuTimingMode is missing or invalid.'
      : typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'Page is hidden at diagnostic preflight.'
      : validateLightingPreflight({ savedConfig, effectiveConfig: capturePort.getEffectiveGraphicsConfig(), lightingSnapshot: candidateLightingSnap });

    if (preflightFailure) {
      releaseDiagnosticExecutionLock('lighting-isolation-diag'); r7Reached = true;
      const failReport = createFailedLightingPreflightReport({
        reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
        abortReason: preflightFailure, gpuBridge, initialTimingMode, savedConfig,
        savedPreset: settingsStore.graphicsPreset, configuredTargetFps: settingsStore.targetFps,
      });
      lastActionError.value = preflightFailure; lastReport.value = failReport; runState.value = 'failed';
      progressState.value = { runState: 'failed', phaseLabel: preflightFailure, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0, stageNumber: null, stageLabel: '', estimatedRemainingMs: null };
      return failReport;
    }

    const validCapturePort = capturePort!, validGpuBridge = gpuBridge!;
    preRunLightingSnapshot = candidateLightingSnap!;
    const qmSnap = validCapturePort.getQualityManagerSnapshot();
    const baselineAudit = computeDualConfigAudit({ savedPreset: settingsStore.graphicsPreset, savedConfig, preRunEffectiveConfig: validCapturePort.getEffectiveGraphicsConfig(), qmSnapshot: qmSnap });
    const showcaseActive = Boolean(settingsStore.showcaseActive);
    snapshot = {
      graphicsPreset: settingsStore.graphicsPreset, graphicsConfig: savedConfig, hasUserSelectedGraphicsPreset: Boolean(settingsStore.hasUserSelectedGraphicsPreset),
      graphicsQuality: settingsStore.graphicsQuality, renderScale: settingsStore.renderScale, adaptiveRuntimeState: cloneAdaptiveRuntimeState(settingsStore.adaptiveRuntimeState),
      rawGraphicsStorage: captureRawGraphicsStorage(), showcaseActive, showcaseRemainingSec: Number(settingsStore.showcaseRemainingSec || 0),
      showcasePreviousTab: settingsStore.showcasePreviousTab, showcaseEmergencyStopGenAtStart: settingsStore.getShowcaseEmergencyStopGeneration(),
      isShowcasePaused: Boolean(settingsStore.isShowcasePaused), qualityManagerSnapshot: qmSnap, hadPreRunStage1ManualOverrides: validCapturePort.isValidationIsolationActive(),
      baselineRawListenerCount: getRegisteredBottleneckRawSampleListenerCount(), baselineSampleSubscriberCount: validCapturePort.getDiagnosticFrameSampleSubscriberCount?.() ?? 0,
      baselinePendingFrameWaiterCount: getPendingReactorFrameWaiterCount(), initialGpuTimingMode: initialTimingMode,
      uiActiveTab: uiStore.activeTab, activeBottleneckStage: getActiveBottleneckStage(), ecoOverrideActiveAtStart: Boolean(ecoStore.isDiagnosticEcoOverrideActive),
    };

    const opts = {
      b0WarmupMinFrames: options.b0WarmupMinFrames ?? 12,
      b0WarmupMinMs: options.b0WarmupMinMs ?? 2000,
      stepWarmupMinFrames: options.stepWarmupMinFrames ?? 10,
      stepWarmupMinMs: options.stepWarmupMinMs ?? 1500,
      minValidSamples: options.minValidSamples ?? 40,
      measureMinMs: options.measureMinMs ?? 4500,
      measureMaxMs: options.measureMaxMs ?? 15000,
      frameTimeoutMs: options.frameTimeoutMs ?? 4500,
    };
    const selectedVariants = options.variantIds?.length
      ? LIGHTING_ISOLATION_MATRIX.filter((v) => options.variantIds!.includes(v.id))
      : [...LIGHTING_ISOLATION_MATRIX];
    const totalScreeningPlanned = 1 + selectedVariants.length * 2;
    let totalStepsPlanned = totalScreeningPlanned, activeStageNumber: 1 | 2 = 1, activeStageLabel = 'Стадия 1: изоляция света L1–L10', stepIndex = 0;
    const perStepFallbackMs = opts.stepWarmupMinMs + opts.measureMinMs;
    const refreshProgress = (stepId: string | null, phaseLabel: string) => {
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAtMs));
      const est = computeMaliProgressEstimate({ stageNumber: activeStageNumber, completedSteps: Math.max(0, stepIndex - 1), totalStepsPlanned, elapsedMs, perStepFallbackMs, stage1StepCount: totalScreeningPlanned });
      progressState.value = { runState: 'running', phaseLabel, currentStepId: stepId, currentStepIndex: stepIndex, totalStepsPlanned, progressPercent: est.progressPercent, elapsedMs, stageNumber: activeStageNumber, stageLabel: activeStageLabel, estimatedRemainingMs: est.estimatedRemainingMs };
    };
    const updateProgress = (stepId: string, phaseLabel: string, stageNumber: 1 | 2 = activeStageNumber, stageLabel = activeStageLabel) => {
      activeStageNumber = stageNumber; activeStageLabel = stageLabel; stepIndex++; refreshProgress(stepId, phaseLabel);
    };
    progressState.value = { runState: 'running', phaseLabel: 'Фиксация состояния света и энергии...', currentStepId: 'INIT', currentStepIndex: 0, totalStepsPlanned, progressPercent: 2, elapsedMs: 0, stageNumber: 1, stageLabel: activeStageLabel, estimatedRemainingMs: perStepFallbackMs * totalStepsPlanned };
    elapsedTimer = setInterval(() => {
      if (runState.value !== 'running' || !progressState.value.currentStepId || progressState.value.phaseLabel.startsWith('Отмена')) return;
      const elapsedMs = Math.max(0, Math.round(performance.now() - startedAtMs));
      const prev = progressState.value;
      const est = computeMaliProgressEstimate({ stageNumber: prev.stageNumber === 2 ? 2 : 1, completedSteps: Math.max(0, prev.currentStepIndex - 1), totalStepsPlanned: Math.max(1, prev.totalStepsPlanned), elapsedMs, perStepFallbackMs, stage1StepCount: totalScreeningPlanned });
      progressState.value = { ...prev, elapsedMs, estimatedRemainingMs: est.estimatedRemainingMs };
    }, 500);

    transactionStarted = true;
    try {
      if (showcaseActive) releaseShowcasePauseToken = settingsStore.acquireShowcasePauseToken();
      if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
      releaseEcoOverride = ecoStore.acquireDiagnosticEcoOverride('lighting-isolation-diag');
      releaseValidationGate = validCapturePort.acquireValidationRenderGate();
      validGpuBridge.setGpuTimingMode?.('frame');
      if ((validGpuBridge.getRuntimeProfilerSnapshot?.()?.gpuTimingMode ?? null) !== 'frame') throw new Error('GPU timing mode failed verification (expected frame).');
      runtimeTimingModeVerified = 'frame';

      const abortController = new AbortController();
      activeAbortController = abortController; activeAbortReason = null;
      const signal = abortController.signal;
      const onVisibility = () => { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { activeAbortReason = 'Aborted: page became hidden during lighting isolation'; abortController.abort(); } };
      const onContextLost = () => { activeAbortReason = 'Aborted: WebGL context lost during lighting isolation'; abortController.abort(); };
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('webglcontextlost', onContextLost, true);
      envListenersCleanup.current = () => {
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisibility);
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('webglcontextlost', onContextLost, true);
      };

      // Pin Ultra config ONCE before B0 and freeze energy + color ONCE before B0
      validCapturePort.setTransientDiagnosticConfig(cloneGraphicsConfig(savedConfig));
      const capturedColor = validCapturePort.captureCurrentLightColor!();
      if (!capturedColor) throw new Error('Failed to capture current light color for lighting isolation diagnostic.');
      const reducedMotion = validCapturePort.getPrefersReducedMotion?.() ?? false;
      frozenEnergyState = createCanonicalFrozenEnergyState(capturedColor, reducedMotion);
      validCapturePort.setDiagnosticFrozenEnergyState!(frozenEnergyState);
      await waitForCompletedReactorFrames(1, { timeoutMs: TRANSITION_FRAME_TIMEOUT_MS, signal });
      const pinBaseline = captureFingerprint(validCapturePort, validGpuBridge);
      if (pinBaseline.effectiveConfig.dynamicPointLights !== 'full') {
        throw new Error(`CONFIG_DRIFT: pinned effectiveConfig.dynamicPointLights is '${pinBaseline.effectiveConfig.dynamicPointLights}', expected 'full'.`);
      }

      const measureLightingStep = async (stepId: string, kind: MaliStepKind, lightingVariantId: LightingVariantId | null, role: LightingVariantRole | 'baseline', label: string, override: ReactorLightingDiagOverride | null, isB0 = false): Promise<LightingStepMeasurement> => {
        if (signal.aborted) throw new DiagnosticAbortError(activeAbortReason || 'Cancelled by user');
        const driftCheck = verifyLightingPinFingerprint(pinBaseline, captureFingerprint(validCapturePort, validGpuBridge));
        if (!driftCheck.ok) throw new Error(`CONFIG_DRIFT on ${stepId}: ${driftCheck.diffs.join(', ')}`);
        validCapturePort.setTransientLightingOverride!(override);
        await waitForCompletedReactorFrames(1, { timeoutMs: TRANSITION_FRAME_TIMEOUT_MS, signal });
        const warmFrames = isB0 ? opts.b0WarmupMinFrames : opts.stepWarmupMinFrames;
        const warmMs = isB0 ? opts.b0WarmupMinMs : opts.stepWarmupMinMs;
        const warmRes = await collectSamplesUntil({
          capturePort: validCapturePort, minValidSamples: warmFrames, minDurationMs: warmMs,
          maxDurationMs: warmMs + opts.frameTimeoutMs, signal, setActiveCleanup: (fn) => { activeRawListenerCleanup.current = fn; }, retainEvents: false,
        });
        if (warmRes.validCount < warmFrames) throw new Error(`Warm-up timed out on ${stepId}: ${warmRes.validCount}/${warmFrames} valid samples.`);
        const startSnap = validGpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
        const measRes = await collectSamplesUntil({
          capturePort: validCapturePort, minValidSamples: opts.minValidSamples, minDurationMs: opts.measureMinMs,
          maxDurationMs: opts.measureMaxMs, signal, setActiveCleanup: (fn) => { activeRawListenerCleanup.current = fn; }, retainEvents: true,
        });
        const endSnap = validGpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
        const dims = validGpuBridge.getRuntimeDimensions?.() ?? null;
        return aggregateLightingStepSamples({
          stepId, kind, lightingVariantId, role, label, overrideApplied: override,
          appliedConfig: cloneGraphicsConfig(savedConfig), effectiveConfig: cloneGraphicsConfig(validCapturePort.getEffectiveGraphicsConfig()),
          effectiveDpr: validCapturePort.getEffectiveDpr?.() ?? validGpuBridge.getPixelRatio?.() ?? 1,
          effectiveRenderScale: validGpuBridge.getEffectiveRenderScale?.() ?? savedConfig.renderScale,
          drawingBufferWidth: dims?.drawingBufferWidth ?? 0, drawingBufferHeight: dims?.drawingBufferHeight ?? 0,
          memoryTargetInfo: validCapturePort.getMemoryTargetInfo?.() ?? null, enabledPassLabels: validGpuBridge.getEnabledPassLabels?.() ?? [],
          lightingSnapshot: validCapturePort.getLightingGroupSnapshot!(), events: measRes.events, startSnap, endSnap,
          textureReadiness: 'READY', textureWaitMs: 0, warmupFrames: warmRes.validCount, warmupDurationMs: warmRes.elapsedMs,
          measurementElapsedMs: measRes.elapsedMs, minValidSamples: opts.minValidSamples,
          gpuTimerSupported: Boolean(validGpuBridge.capabilities?.supportsDisjointTimerQuery),
          trianglesLast: validGpuBridge.getInfo?.()?.triangles ?? null,
        });
      };

      updateProgress('B0', 'Базовый замер освещения B0...', 1, 'Стадия 1: изоляция света L1–L10');
      let prevBase = await measureLightingStep('B0', 'baseline', null, 'baseline', 'Baseline (B0)', null, true);
      steps.push(prevBase);
      let baseNum = 1;

      for (const variant of selectedVariants) {
        if (signal.aborted) throw new DiagnosticAbortError(activeAbortReason || 'Cancelled by user');
        if (variant.requiresRectAreaCapability && preRunLightingSnapshot.groups.trenchRectLights.enabledCount === 0) {
          const skipRes = createSkippedLightingScreeningResult({ variant, baselinePreStepId: prevBase.stepId, skipReason: 'rect_area_unavailable' });
          screeningResults.push(skipRes);
          stepIndex += 1;
          refreshProgress(variant.id, `Пропуск ${variant.id} (RectAreaLight недоступен)`);
          continue;
        }
        updateProgress(variant.id, `Замер ${variant.id} (${variant.label})...`, 1, 'Стадия 1: изоляция света L1–L10');
        const vStep = await measureLightingStep(variant.id, 'variant', variant.id, variant.role, variant.label, variant.override);
        steps.push(vStep);
        const bPostId = `B${baseNum++}`;
        updateProgress(bPostId, `Контрольная база ${bPostId}...`, 1, 'Стадия 1: изоляция света L1–L10');
        const bPost = await measureLightingStep(bPostId, 'baseline', null, 'baseline', `Baseline (${bPostId})`, null);
        steps.push(bPost);
        const evaluated = evaluateLightingPairedScreening({ variant, bPre: prevBase, variantStep: vStep, bPost });
        if (variant.role === 'radiometric_control') radiometricControlResults.push(evaluated);
        else screeningResults.push(evaluated);
        prevBase = bPost;
      }

      if (shouldTriggerPeripheralBundle(screeningResults) && !signal.aborted) {
        coupledControlTriggered = true;
        totalStepsPlanned += 2;
        updateProgress(L_ALL_PERIPH_VARIANT.id, 'Связанный контроль L_ALL_PERIPH (9 PointLights)...', 1, 'Стадия 1: изоляция света L1–L10');
        const bundleStep = await measureLightingStep(L_ALL_PERIPH_VARIANT.id, 'variant', L_ALL_PERIPH_VARIANT.id, 'coupled_control', L_ALL_PERIPH_VARIANT.label, L_ALL_PERIPH_VARIANT.override);
        steps.push(bundleStep);
        const bPostId = `B${baseNum++}`;
        updateProgress(bPostId, `Контрольная база ${bPostId}...`, 1, 'Стадия 1: изоляция света L1–L10');
        const bPost = await measureLightingStep(bPostId, 'baseline', null, 'baseline', `Baseline (${bPostId})`, null);
        steps.push(bPost);
        coupledControlResult = evaluateLightingPairedScreening({ variant: L_ALL_PERIPH_VARIANT, bPre: prevBase, variantStep: bundleStep, bPost });
        prevBase = bPost;
      }

      const candidates = selectLightingConfirmatoryCandidates(screeningResults, MAX_LIGHTING_CONFIRMATORY_CANDIDATES);
      if (candidates.length > 0 && !signal.aborted) {
        totalStepsPlanned = stepIndex + 1 + candidates.length * 2;
        updateProgress('Bc0', 'Подтверждающая база Bc0...', 2, 'Стадия 2: обратное подтверждение');
        let bcPre = await measureLightingStep('Bc0', 'confirmatory_baseline', null, 'baseline', 'Confirmatory Baseline (Bc0)', null);
        steps.push(bcPre);
        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i], vDef = ALL_LIGHTING_VARIANTS_BY_ID.get(cand.lightingVariantId)!;
          const vConfirmId = `Lc${i + 1}_${cand.lightingVariantId}`;
          updateProgress(vConfirmId, `Обратная проверка ${cand.lightingVariantId} (${vDef.label})...`, 2, 'Стадия 2: обратное подтверждение');
          const vConfirm = await measureLightingStep(vConfirmId, 'confirmatory_variant', cand.lightingVariantId, vDef.role, `Confirm ${vDef.label}`, vDef.override);
          steps.push(vConfirm);
          const bcPostId = `Bc${i + 1}`;
          updateProgress(bcPostId, `Контрольная база ${bcPostId}...`, 2, 'Стадия 2: обратное подтверждение');
          const bcPost = await measureLightingStep(bcPostId, 'confirmatory_baseline', null, 'baseline', `Confirmatory Baseline (${bcPostId})`, null);
          steps.push(bcPost);
          confirmatoryResults.push(evaluateLightingConfirmatoryPair({ screening: cand, reverseOrderIndex: i + 1, bPre: bcPre, variantStep: vConfirm, bPost: bcPost }));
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
    const restoration: TransactionalRestorationOutcome = restorationOutcomeRef.current ?? { restorationStatus: 'FAIL', restorationSteps: [], restorationErrors: ['Restoration did not execute'], safetyOverrideReason: null };
    const verifiedRestorationStatus: 'PASS' | 'FAIL' = restorationAttempted && restoration.restorationStatus === 'PASS' && restoration.restorationErrors.length === 0 && restoration.restorationSteps.length === 8 && restoration.restorationSteps.every((s) => s.status === 'PASS') ? 'PASS' : 'FAIL';
    const ranked = hasTechError || wasCancelled ? [] : buildRankedConfirmedLightingGroups(screeningResults, confirmatoryResults);
    let finalState: MaliRunState = 'completed', outcomeStatus: LightingReportOutcomeStatus = 'no_significant_lighting_bottleneck_confirmed';
    if (verifiedRestorationStatus === 'FAIL' || hasTechError) { finalState = 'failed'; outcomeStatus = 'aborted_or_failed'; }
    else if (wasCancelled) { finalState = 'cancelled'; outcomeStatus = 'cancelled'; }
    else if (ranked.length > 0) outcomeStatus = 'completed_with_confirmed_lighting_bottleneck';
    if (finalState === 'failed' && abortReason) lastActionError.value = abortReason;

    const report: LightingIsolationReport = {
      schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION, reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      runState: finalState, outcomeStatus, abortReason,
      environment: buildMaliEnvironmentInfo(validGpuBridge, initialTimingMode, runtimeTimingModeVerified, settingsStore.targetFps),
      baselineAudit, frozenEnergyState, inventorySummary: buildLightingInventorySummary(preRunLightingSnapshot), preRunLightingSnapshot,
      steps, screeningResults, radiometricControlResults, coupledControlTriggered, coupledControlResult,
      confirmatoryCandidates: confirmatoryResults.map((c) => c.lightingVariantId), confirmatoryResults,
      rankedConfirmedLightingGroups: ranked, restorationStatus: verifiedRestorationStatus, restorationDurationMs,
      restorationSteps: restoration.restorationSteps, restorationErrors: restoration.restorationErrors, warnings,
    };
    lastReport.value = report; runState.value = finalState;
    progressState.value = { runState: finalState, phaseLabel: '', currentStepId: null, currentStepIndex: stepIndex, totalStepsPlanned, progressPercent: 100, elapsedMs: report.totalDurationMs, stageNumber: null, stageLabel: '', estimatedRemainingMs: 0 };
    return report;
  } catch (fatalErr: any) {
    if (transactionStarted && !restorationAttempted) runRestorationOnce();
    const msg = String(fatalErr?.message || fatalErr);
    lastActionError.value = msg; runState.value = 'failed';
    const failReport = createFailedLightingPreflightReport({
      reportId, generatedAtIso, totalDurationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      abortReason: abortReason || msg, gpuBridge, initialTimingMode,
      savedConfig: settingsStore?.graphicsConfig ?? ({} as any), savedPreset: settingsStore?.graphicsPreset ?? 'Ultra',
      configuredTargetFps: settingsStore?.targetFps ?? null, restorationErrors: restorationOutcomeRef.current?.restorationErrors.length ? restorationOutcomeRef.current.restorationErrors : [msg],
    });
    lastReport.value = failReport;
    progressState.value = { runState: 'failed', phaseLabel: failReport.abortReason ?? msg, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: failReport.totalDurationMs, stageNumber: null, stageLabel: '', estimatedRemainingMs: null };
    return failReport;
  } finally {
    clearElapsedTimer(); clearEnvListeners();
    if (activeRawListenerCleanup.current) { const fn = activeRawListenerCleanup.current; activeRawListenerCleanup.current = null; try { fn(); } catch {} }
    if (releaseValidationGate) { const fn = releaseValidationGate; releaseValidationGate = null; try { fn(); } catch {} }
    if (releaseEcoOverride) { const fn = releaseEcoOverride; releaseEcoOverride = null; try { fn(); } catch {} }
    if (releaseShowcasePauseToken) { const fn = releaseShowcasePauseToken; releaseShowcasePauseToken = null; try { fn(); } catch {} }
    if (snapshot && uiStore && uiStore.activeTab !== snapshot.uiActiveTab) { try { uiStore.activeTab = snapshot.uiActiveTab; } catch {} }
    if (!r7Reached && getDiagnosticLockOwner() === 'lighting-isolation-diag') releaseDiagnosticExecutionLock('lighting-isolation-diag');
    activeAbortController = null; activeAbortReason = null;
    if (runState.value === 'running') runState.value = 'failed';
  }
}

export function exportLightingReportJson(report: LightingIsolationReport | null = lastReport.value): boolean {
  if (!report || typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { lastActionError.value = 'Browser Blob export is unavailable.'; return false; }
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })), anchor = document.createElement('a');
  anchor.href = url; anchor.download = `${report.reportId}.json`; anchor.rel = 'noopener';
  document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
  lastActionMessage.value = `JSON exported: ${anchor.download}`; lastActionError.value = null; return true;
}

export async function copyLightingReportMarkdown(report: LightingIsolationReport | null = lastReport.value): Promise<boolean> {
  if (!report || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) { lastActionError.value = 'Clipboard API unavailable.'; return false; }
  await navigator.clipboard.writeText(formatLightingReportMarkdown(report));
  lastActionMessage.value = 'Markdown summary copied to clipboard.'; lastActionError.value = null; return true;
}

export function useLightingIsolationDiag() {
  return { runState: readonly(runState), progressState: readonly(progressState), lastReport: readonly(lastReport), lastActionMessage: readonly(lastActionMessage), lastActionError: readonly(lastActionError), runLightingIsolationDiag, cancelLightingIsolationDiag, exportLightingReportJson, copyLightingReportMarkdown };
}
