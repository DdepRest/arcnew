import { ref, readonly } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore, cloneAdaptiveRuntimeState } from '../stores/settings.store';
import { cloneGraphicsConfig, type GraphicsConfig } from '../logic/graphics-presets';
import { getDiagnosticLockOwner, releaseDiagnosticExecutionLock, tryAcquireDiagnosticExecutionLock } from '../logic/diagnostic-execution-lock';
import { getActiveBottleneckStage, getRegisteredBottleneckRawSampleListenerCount } from './useRenderBottleneckDiag';
import { DiagnosticAbortError, getPendingReactorFrameWaiterCount, getReactorGpuAuditBridge, getReactorValidationCapturePort, isDiagnosticAbortError, waitForCompletedReactorFrames } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type { DiagnosticFrameSampleEvent, ReactorGpuAuditBridge, ReactorValidationCapturePort, Stage1ManualOverrideSnapshot } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { GpuTimingMode, RuntimeProfilerSnapshot } from '../../../components/reactor/modules/reactor-runtime-profiler';
import { captureRawGraphicsStorage, executeTransactionalRestorationR1ToR8 } from '../logic/unified-gpu-diagnostics-restoration';
import type { TransactionalRestorationOutcome, UserDiagnosticStateSnapshot } from '../logic/unified-gpu-diagnostics.types';
import { waitAbortableMs } from '../logic/unified-gpu-diagnostics-phases';
import { MALI_EXCLUDED_FACTORS, MALI_ISOLATION_VARIANTS, buildFailedStepDiagnostic, buildMaliEnvironmentInfo, buildMaliVariantConfig, classifyDiagnosticSampleEvent, computeDualConfigAudit, createFailedPreflightReport, createMaliSampleAccumulator, createSkippedDprScreeningResult, formatMaliReportMarkdown, type MaliSampleAccumulator, type MaliStepDiagContext } from '../logic/mali-isolation-variants';
import { aggregateStepSamples, buildRankedConfirmedBottlenecks, evaluateConfirmatoryPair, evaluatePairedScreening, round2, selectConfirmatoryCandidates } from '../logic/mali-isolation-stats';
import { MALI_ISOLATION_SCHEMA_VERSION, type MaliConfirmatoryResult, type MaliFailedStepDiagnostic, type MaliIsolationProgressState, type MaliIsolationReport, type MaliReportOutcomeStatus, type MaliRunState, type MaliStepKind, type MaliStepMeasurement, type MaliVariantScreeningResult, type RunMaliIsolationOptions } from '../logic/mali-isolation.types';

const runState = ref<MaliRunState>('idle');
const progressState = ref<MaliIsolationProgressState>({ runState: 'idle', phaseLabel: '', currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0 });
const lastReport = ref<MaliIsolationReport | null>(null);
const lastActionMessage = ref<string | null>(null);
const lastActionError = ref<string | null>(null);
let activeAbortController: AbortController | null = null;
let activeAbortReason: string | null = null;

type ResolvedOpts = Required<Omit<RunMaliIsolationOptions, 'variantIds'>>;
type StepInitialCtx = { stepStartMs: number; stepStartSnap: RuntimeProfilerSnapshot | null; dprProbeDurationMs: number | null };

export function cancelMaliBottleneckIsolation(reason = 'Cancelled by user'): void {
  if (runState.value === 'running' && activeAbortController) {
    activeAbortReason = reason;
    progressState.value = { ...progressState.value, phaseLabel: 'Cancelling and restoring baseline state...' };
    activeAbortController.abort();
  }
}

export function isValidActiveRenderSample(ev: DiagnosticFrameSampleEvent): boolean {
  return classifyDiagnosticSampleEvent(ev).valid;
}

async function collectSamplesUntil(params: {
  capturePort: ReactorValidationCapturePort; minValidSamples: number; minDurationMs: number; maxDurationMs: number;
  signal: AbortSignal; setActiveCleanup: (fn: (() => void) | null) => void; accumulator?: MaliSampleAccumulator; retainEvents?: boolean;
}): Promise<{ events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number }> {
  const { capturePort, minValidSamples, minDurationMs, maxDurationMs, signal, setActiveCleanup, accumulator, retainEvents = true } = params;
  if (signal.aborted) throw new DiagnosticAbortError('Aborted before sample collection');
  const events: DiagnosticFrameSampleEvent[] = [];
  const startMs = performance.now();
  let validCount = 0;
  return new Promise((resolve, reject) => {
    let settled = false, minTimer: ReturnType<typeof setTimeout> | null = null, maxTimer: ReturnType<typeof setTimeout> | null = null, unsub: (() => void) | null = null;
    const cleanup = () => {
      if (minTimer !== null) { clearTimeout(minTimer); minTimer = null; }
      if (maxTimer !== null) { clearTimeout(maxTimer); maxTimer = null; }
      signal.removeEventListener('abort', onAbort);
      if (unsub) { const fn = unsub; unsub = null; try { fn(); } catch {} }
      setActiveCleanup(null);
    };
    const tryFinish = () => {
      if (settled) return;
      const elapsed = performance.now() - startMs;
      if (elapsed >= minDurationMs && validCount >= minValidSamples) { settled = true; cleanup(); resolve({ events, validCount, elapsedMs: elapsed }); }
    };
    const onAbort = () => { if (!settled) { settled = true; cleanup(); reject(new DiagnosticAbortError('Aborted during sample collection')); } };
    signal.addEventListener('abort', onAbort, { once: true });
    unsub = capturePort.subscribeDiagnosticFrameSamples?.((ev) => {
      if (settled) return;
      const valid = accumulator ? accumulator.record(ev, performance.now()).valid : isValidActiveRenderSample(ev);
      if (retainEvents) events.push(ev);
      if (valid) validCount++;
      tryFinish();
    }) ?? (() => {});
    setActiveCleanup(() => { if (unsub) { const fn = unsub; unsub = null; fn(); } });
    const scheduleMinTimer = (delayMs: number) => {
      minTimer = setTimeout(() => {
        minTimer = null;
        if (settled) return;
        const rem = minDurationMs - (performance.now() - startMs);
        if (rem > 0) scheduleMinTimer(Math.ceil(rem)); else tryFinish();
      }, Math.max(0, delayMs));
    };
    scheduleMinTimer(minDurationMs);
    maxTimer = setTimeout(() => { if (!settled) { settled = true; cleanup(); resolve({ events, validCount, elapsedMs: performance.now() - startMs }); } }, Math.max(minDurationMs, maxDurationMs));
  });
}

async function runSingleMeasurementStep(params: {
  stepId: string; kind: MaliStepKind; variantId: MaliStepMeasurement['variantId']; label: string; config: GraphicsConfig;
  isB0: boolean; capturePort: ReactorValidationCapturePort; gpuBridge: ReactorGpuAuditBridge; opts: ResolvedOpts;
  signal: AbortSignal; setActiveCleanup: (fn: (() => void) | null) => void; initialCtx?: StepInitialCtx;
  onStepFailed: (diag: MaliFailedStepDiagnostic | null) => void;
}): Promise<MaliStepMeasurement> {
  const { stepId, kind, variantId, label, config, isB0, capturePort, gpuBridge, opts, signal, setActiveCleanup, initialCtx, onStepFailed } = params;
  const ctx: MaliStepDiagContext = {
    stepId, kind, variantId, label, isB0, stepStartMs: initialCtx?.stepStartMs ?? performance.now(),
    stepStartSnap: initialCtx ? initialCtx.stepStartSnap : (gpuBridge.getRuntimeProfilerSnapshot?.() ?? null),
    phase: 'config_apply', phaseStartSnap: gpuBridge.getRuntimeProfilerSnapshot?.() ?? null,
    configApplyDurationMs: null, dprProbeDurationMs: initialCtx?.dprProbeDurationMs ?? null,
    pbrWaitDurationMs: null, textureReadiness: null, actualWarmupElapsedMs: null, actualMeasurementElapsedMs: null, activeAccumulator: null,
  };
  try {
    const appliedCfg = cloneGraphicsConfig(config);
    const cfgStart = performance.now();
    try { capturePort.setTransientDiagnosticConfig(appliedCfg); } finally { ctx.configApplyDurationMs = Math.max(0, round2(performance.now() - cfgStart) ?? 0); }

    ctx.phase = 'pbr_wait'; ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const expectedTier = capturePort.getExpectedPbrTier(appliedCfg.textureResolution);
    const pbrStart = performance.now();
    try {
      while (capturePort.getActivePbrTier() !== expectedTier && performance.now() - pbrStart < opts.pbrTimeoutMs) await waitAbortableMs(opts.pbrPollIntervalMs, signal);
    } finally {
      ctx.pbrWaitDurationMs = Math.max(0, round2(performance.now() - pbrStart) ?? 0);
      ctx.textureReadiness = capturePort.getActivePbrTier() === expectedTier ? 'READY' : 'TIMEOUT';
    }
    const textureWaitMs = ctx.pbrWaitDurationMs, textureReadiness = ctx.textureReadiness;

    ctx.phase = 'warmup'; ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const warmFramesTarget = isB0 ? opts.b0WarmupMinFrames : opts.stepWarmupMinFrames, warmMsTarget = isB0 ? opts.b0WarmupMinMs : opts.stepWarmupMinMs;
    const warmupStart = performance.now();
    ctx.activeAccumulator = createMaliSampleAccumulator(warmupStart);
    let warmupRes: { events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number };
    try { warmupRes = await collectSamplesUntil({ capturePort, minValidSamples: warmFramesTarget, minDurationMs: warmMsTarget, maxDurationMs: warmMsTarget + opts.frameTimeoutMs, signal, setActiveCleanup, accumulator: ctx.activeAccumulator, retainEvents: false }); } finally { ctx.actualWarmupElapsedMs = Math.max(0, round2(performance.now() - warmupStart) ?? 0); }
    if (warmupRes.validCount < warmFramesTarget) throw new Error(`Warm-up timed out on step ${stepId}: collected ${warmupRes.validCount}/${warmFramesTarget} valid active render samples before measurement.`);

    ctx.phase = 'measurement';
    const startSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    ctx.phaseStartSnap = startSnap;
    const measStart = performance.now();
    ctx.activeAccumulator = createMaliSampleAccumulator(measStart);
    let measRes: { events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number };
    try { measRes = await collectSamplesUntil({ capturePort, minValidSamples: opts.minValidSamples, minDurationMs: opts.measureMinMs, maxDurationMs: opts.measureMaxMs, signal, setActiveCleanup, accumulator: ctx.activeAccumulator, retainEvents: true }); } finally { ctx.actualMeasurementElapsedMs = Math.max(0, round2(performance.now() - measStart) ?? 0); }
    const endSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null, dims = gpuBridge.getRuntimeDimensions?.() ?? null;
    return aggregateStepSamples({
      stepId, kind, variantId, label, appliedConfig: appliedCfg, effectiveConfig: cloneGraphicsConfig(capturePort.getEffectiveGraphicsConfig()),
      effectiveDpr: capturePort.getEffectiveDpr?.() ?? gpuBridge.getPixelRatio?.() ?? 1, effectiveRenderScale: gpuBridge.getEffectiveRenderScale?.() ?? appliedCfg.renderScale,
      drawingBufferWidth: dims?.drawingBufferWidth ?? 0, drawingBufferHeight: dims?.drawingBufferHeight ?? 0,
      memoryTargetInfo: capturePort.getMemoryTargetInfo?.() ?? null, enabledPassLabels: gpuBridge.getEnabledPassLabels?.() ?? [],
      events: measRes.events, startSnap, endSnap, textureReadiness, textureWaitMs, warmupFrames: warmupRes.validCount, warmupDurationMs: warmupRes.elapsedMs,
      measurementElapsedMs: measRes.elapsedMs, minValidSamples: opts.minValidSamples, gpuTimerSupported: Boolean(gpuBridge.capabilities?.supportsDisjointTimerQuery), trianglesLast: gpuBridge.getInfo?.()?.triangles ?? null,
    });
  } catch (stepErr) { onStepFailed(buildFailedStepDiagnostic(ctx, stepErr, gpuBridge, opts)); throw stepErr; }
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
      progressState.value = { runState: 'failed', phaseLabel: preflightFailure, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: 0 };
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
    const opts: ResolvedOpts = {
      b0WarmupMinFrames: options.b0WarmupMinFrames ?? 8, b0WarmupMinMs: options.b0WarmupMinMs ?? 1500, stepWarmupMinFrames: options.stepWarmupMinFrames ?? 6,
      stepWarmupMinMs: options.stepWarmupMinMs ?? 1000, minValidSamples: options.minValidSamples ?? 30, measureMinMs: options.measureMinMs ?? 3500,
      measureMaxMs: options.measureMaxMs ?? 12000, pbrTimeoutMs: options.pbrTimeoutMs ?? 15000, pbrPollIntervalMs: options.pbrPollIntervalMs ?? 50, frameTimeoutMs: options.frameTimeoutMs ?? 4500,
    };
    const selectedVariants = options.variantIds?.length ? MALI_ISOLATION_VARIANTS.filter((v) => options.variantIds!.includes(v.id)) : [...MALI_ISOLATION_VARIANTS];
    const totalScreeningPlanned = 1 + selectedVariants.length * 2;
    let stepIndex = 0;
    const updateProgress = (stepId: string, phaseLabel: string) => {
      stepIndex++;
      progressState.value = { runState: 'running', phaseLabel, currentStepId: stepId, currentStepIndex: stepIndex, totalStepsPlanned: totalScreeningPlanned, progressPercent: Math.min(95, Math.round((stepIndex / Math.max(1, totalScreeningPlanned)) * 85)), elapsedMs: Math.round(performance.now() - startedAtMs) };
    };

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
      const measureStep = (stepId: string, kind: MaliStepKind, label: string, config: GraphicsConfig, variantId: MaliStepMeasurement['variantId'] = null, isB0 = false, initialCtx?: StepInitialCtx) =>
        runSingleMeasurementStep({ stepId, kind, variantId, label, config, isB0, capturePort: validCapturePort, gpuBridge: validGpuBridge, opts, signal, setActiveCleanup: (fn) => { activeRawListenerCleanup.current = fn; }, initialCtx, onStepFailed: recordFailedStep });

      updateProgress('B0', 'Stage 1: Measuring initial baseline B0...');
      const b0 = await measureStep('B0', 'baseline', 'Baseline (B0)', baselineAudit.savedConfig, null, true);
      steps.push(b0);
      let prevBase = b0, baseNum = 1;
      for (const variant of selectedVariants) {
        if (signal.aborted) throw new DiagnosticAbortError(activeAbortReason || 'Cancelled by user');
        const vConfig = buildMaliVariantConfig(baselineAudit.savedConfig, variant);
        let initialCtx: StepInitialCtx | undefined;
        if (variant.isDprProbe) {
          const v1StartSnap = validGpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
          const v1Ctx: MaliStepDiagContext = {
            stepId: variant.id, kind: 'variant', variantId: variant.id, label: variant.label, isB0: false, stepStartMs: performance.now(), stepStartSnap: v1StartSnap,
            phase: 'config_apply', phaseStartSnap: v1StartSnap, configApplyDurationMs: null, dprProbeDurationMs: null, pbrWaitDurationMs: null, textureReadiness: null, actualWarmupElapsedMs: null, actualMeasurementElapsedMs: null, activeAccumulator: null,
          };
          try {
            const cfgStart = performance.now();
            try { validCapturePort.setTransientDiagnosticConfig(cloneGraphicsConfig(vConfig)); } finally { v1Ctx.configApplyDurationMs = Math.max(0, round2(performance.now() - cfgStart) ?? 0); }
            v1Ctx.phase = 'dpr_probe'; v1Ctx.phaseStartSnap = validGpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
            const probeStart = performance.now();
            try { await waitForCompletedReactorFrames(1, { timeoutMs: opts.frameTimeoutMs, signal }); } finally { v1Ctx.dprProbeDurationMs = Math.max(0, round2(performance.now() - probeStart) ?? 0); }
          } catch (v1Err) { recordFailedStep(buildFailedStepDiagnostic(v1Ctx, v1Err, validGpuBridge, opts)); throw v1Err; }
          initialCtx = { stepStartMs: v1Ctx.stepStartMs, stepStartSnap: v1Ctx.stepStartSnap, dprProbeDurationMs: v1Ctx.dprProbeDurationMs };
          const vEffDpr = validCapturePort.getEffectiveDpr?.() ?? validGpuBridge.getPixelRatio?.() ?? prevBase.effectiveDpr, vDims = validGpuBridge.getRuntimeDimensions?.() ?? null;
          const vW = vDims?.drawingBufferWidth ?? prevBase.drawingBufferWidth, vH = vDims?.drawingBufferHeight ?? prevBase.drawingBufferHeight, baseArea = Math.max(1, prevBase.drawingBufferWidth * prevBase.drawingBufferHeight);
          if (Math.abs(vEffDpr - prevBase.effectiveDpr) < 1e-4) {
            screeningResults.push(createSkippedDprScreeningResult({ variant, baselineTargetDpr: baselineAudit.savedConfig.targetDpr, variantTargetDpr: vConfig.targetDpr, prevBase, variantEffectiveDpr: vEffDpr, variantW: vW, variantH: vH, areaDeltaPercent: round2(((vW * vH - baseArea) / baseArea) * 100) ?? 0 }));
            stepIndex += 2; continue;
          }
        }
        updateProgress(variant.id, `Stage 1: Measuring ${variant.id} (${variant.label})...`);
        const vStep = await measureStep(variant.id, 'variant', variant.label, vConfig, variant.id, false, initialCtx);
        steps.push(vStep);
        const bPostId = `B${baseNum++}`;
        updateProgress(bPostId, `Stage 1: Measuring paired baseline ${bPostId}...`);
        const bPost = await measureStep(bPostId, 'baseline', `Baseline (${bPostId})`, baselineAudit.savedConfig);
        steps.push(bPost);
        screeningResults.push(evaluatePairedScreening({ variant, bPre: prevBase, variantStep: vStep, bPost }));
        prevBase = bPost;
      }

      const candidates = selectConfirmatoryCandidates(screeningResults, 3);
      if (candidates.length > 0 && !signal.aborted) {
        updateProgress('Bc0', 'Stage 2: Measuring confirmatory baseline Bc0...');
        let bcPre = await measureStep('Bc0', 'confirmatory_baseline', 'Confirmatory Baseline (Bc0)', baselineAudit.savedConfig);
        steps.push(bcPre);
        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i], vDef = MALI_ISOLATION_VARIANTS.find((v) => v.id === cand.variantId)!;
          const vConfirmId = `Vc${i + 1}_${cand.variantId}`;
          updateProgress(vConfirmId, `Stage 2: Reverse confirmation ${cand.variantId} (${vDef.label})...`);
          const vConfirm = await measureStep(vConfirmId, 'confirmatory_variant', `Confirm ${vDef.label}`, buildMaliVariantConfig(baselineAudit.savedConfig, vDef), cand.variantId);
          steps.push(vConfirm);
          const bcPostId = `Bc${i + 1}`;
          updateProgress(bcPostId, `Stage 2: Measuring confirmatory baseline ${bcPostId}...`);
          const bcPost = await measureStep(bcPostId, 'confirmatory_baseline', `Confirmatory Baseline (${bcPostId})`, baselineAudit.savedConfig);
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
    progressState.value = { runState: finalState, phaseLabel: '', currentStepId: null, currentStepIndex: stepIndex, totalStepsPlanned: totalScreeningPlanned, progressPercent: 100, elapsedMs: report.totalDurationMs };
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
    progressState.value = { runState: 'failed', phaseLabel: failReport.abortReason ?? msg, currentStepId: null, currentStepIndex: 0, totalStepsPlanned: 0, progressPercent: 0, elapsedMs: failReport.totalDurationMs };
    return failReport;
  } finally {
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
