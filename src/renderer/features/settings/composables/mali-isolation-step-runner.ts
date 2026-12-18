import { cloneGraphicsConfig, type GraphicsConfig } from '../logic/graphics-presets';
import { DiagnosticAbortError, waitForCompletedReactorFrames } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type { DiagnosticFrameSampleEvent, ReactorGpuAuditBridge, ReactorValidationCapturePort } from '../../../components/reactor/modules/reactor-diagnostics-types';
import { waitAbortableMs } from '../logic/unified-gpu-diagnostics-phases';
import { buildFailedStepDiagnostic, classifyDiagnosticSampleEvent, createMaliSampleAccumulator, createSkippedDprScreeningResult, type MaliSampleAccumulator, type MaliStepDiagContext } from '../logic/mali-isolation-variants';
import { aggregateStepSamples, round2 } from '../logic/mali-isolation-stats';
import type { MaliFailedStepDiagnostic, MaliStepKind, MaliStepMeasurement, MaliVariantDefinition, MaliVariantScreeningResult, RunMaliIsolationOptions } from '../logic/mali-isolation.types';

export const TRANSITION_FRAME_TIMEOUT_MS = 15000;

export type ResolvedMaliIsolationOpts = Required<Omit<RunMaliIsolationOptions, 'variantIds'>>;

export interface MaliDprProbeConfig {
  variant: MaliVariantDefinition;
  baselineTargetDpr: GraphicsConfig['targetDpr'];
  prevBase: MaliStepMeasurement;
}

export type MaliStepExecutionResult =
  | { skipped: true; screeningResult: MaliVariantScreeningResult }
  | { skipped: false; measurement: MaliStepMeasurement };

export async function collectSamplesUntil(params: {
  capturePort: ReactorValidationCapturePort;
  minValidSamples: number;
  minDurationMs: number;
  maxDurationMs: number;
  signal: AbortSignal;
  setActiveCleanup: (fn: (() => void) | null) => void;
  accumulator?: MaliSampleAccumulator;
  retainEvents?: boolean;
}): Promise<{ events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number }> {
  const { capturePort, minValidSamples, minDurationMs, maxDurationMs, signal, setActiveCleanup, accumulator, retainEvents = true } = params;
  if (signal.aborted) throw new DiagnosticAbortError('Aborted before sample collection');
  const events: DiagnosticFrameSampleEvent[] = [];
  const startMs = performance.now();
  let validCount = 0;
  return new Promise((resolve, reject) => {
    let settled = false;
    let minTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    let unsub: (() => void) | null = null;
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
      if (elapsed >= minDurationMs && validCount >= minValidSamples) {
        settled = true;
        cleanup();
        resolve({ events, validCount, elapsedMs: elapsed });
      }
    };
    const onAbort = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new DiagnosticAbortError('Aborted during sample collection'));
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    unsub = capturePort.subscribeDiagnosticFrameSamples?.((ev) => {
      if (settled) return;
      const valid = accumulator ? accumulator.record(ev, performance.now()).valid : classifyDiagnosticSampleEvent(ev).valid;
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
        if (rem > 0) scheduleMinTimer(Math.ceil(rem));
        else tryFinish();
      }, Math.max(0, delayMs));
    };
    scheduleMinTimer(minDurationMs);
    maxTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve({ events, validCount, elapsedMs: performance.now() - startMs });
      }
    }, Math.max(minDurationMs, maxDurationMs));
  });
}

export async function runSingleMeasurementStep(params: {
  stepId: string;
  kind: MaliStepKind;
  variantId: MaliStepMeasurement['variantId'];
  label: string;
  config: GraphicsConfig;
  isB0: boolean;
  capturePort: ReactorValidationCapturePort;
  gpuBridge: ReactorGpuAuditBridge;
  opts: ResolvedMaliIsolationOpts;
  signal: AbortSignal;
  setActiveCleanup: (fn: (() => void) | null) => void;
  dprProbe?: MaliDprProbeConfig;
  onStepFailed: (diag: MaliFailedStepDiagnostic | null) => void;
}): Promise<MaliStepExecutionResult> {
  const { stepId, kind, variantId, label, config, isB0, capturePort, gpuBridge, opts, signal, setActiveCleanup, dprProbe, onStepFailed } = params;
  const initialSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
  const ctx: MaliStepDiagContext = {
    stepId,
    kind,
    variantId,
    label,
    isB0,
    stepStartMs: performance.now(),
    stepStartSnap: initialSnap,
    phase: 'config_apply',
    phaseStartSnap: initialSnap,
    configApplyDurationMs: null,
    dprProbeDurationMs: null,
    pbrWaitDurationMs: null,
    textureReadiness: null,
    actualWarmupElapsedMs: null,
    actualMeasurementElapsedMs: null,
    activeAccumulator: null,
  };
  try {
    const appliedCfg = cloneGraphicsConfig(config);
    const cfgStart = performance.now();
    try { capturePort.setTransientDiagnosticConfig(appliedCfg); } finally {
      ctx.configApplyDurationMs = Math.max(0, round2(performance.now() - cfgStart) ?? 0);
    }

    ctx.phase = 'pbr_wait';
    ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const expectedTier = capturePort.getExpectedPbrTier(appliedCfg.textureResolution);
    const pbrStart = performance.now();
    try {
      while (capturePort.getActivePbrTier() !== expectedTier && performance.now() - pbrStart < opts.pbrTimeoutMs) {
        await waitAbortableMs(opts.pbrPollIntervalMs, signal);
      }
    } finally {
      ctx.pbrWaitDurationMs = Math.max(0, round2(performance.now() - pbrStart) ?? 0);
      ctx.textureReadiness = capturePort.getActivePbrTier() === expectedTier ? 'READY' : 'TIMEOUT';
    }
    const textureWaitMs = ctx.pbrWaitDurationMs;
    const textureReadiness = ctx.textureReadiness;

    if (dprProbe) {
      ctx.phase = 'dpr_probe';
      ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
      const probeStart = performance.now();
      try {
        await waitForCompletedReactorFrames(1, { timeoutMs: opts.frameTimeoutMs, signal });
      } finally {
        ctx.dprProbeDurationMs = Math.max(0, round2(performance.now() - probeStart) ?? 0);
      }
      const { variant, baselineTargetDpr, prevBase } = dprProbe;
      const vEffDpr = capturePort.getEffectiveDpr?.() ?? gpuBridge.getPixelRatio?.() ?? prevBase.effectiveDpr;
      const vDims = gpuBridge.getRuntimeDimensions?.() ?? null;
      const vW = vDims?.drawingBufferWidth ?? prevBase.drawingBufferWidth;
      const vH = vDims?.drawingBufferHeight ?? prevBase.drawingBufferHeight;
      const baseArea = Math.max(1, prevBase.drawingBufferWidth * prevBase.drawingBufferHeight);
      if (Math.abs(vEffDpr - prevBase.effectiveDpr) < 1e-4) {
        return {
          skipped: true,
          screeningResult: createSkippedDprScreeningResult({
            variant,
            baselineTargetDpr,
            variantTargetDpr: appliedCfg.targetDpr,
            prevBase,
            variantEffectiveDpr: vEffDpr,
            variantW: vW,
            variantH: vH,
            areaDeltaPercent: round2(((vW * vH - baseArea) / baseArea) * 100) ?? 0,
          }),
        };
      }
    } else {
      ctx.phase = 'warmup';
      ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
      await waitForCompletedReactorFrames(1, { timeoutMs: TRANSITION_FRAME_TIMEOUT_MS, signal });
    }

    ctx.phase = 'warmup';
    ctx.phaseStartSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const warmFramesTarget = isB0 ? opts.b0WarmupMinFrames : opts.stepWarmupMinFrames;
    const warmMsTarget = isB0 ? opts.b0WarmupMinMs : opts.stepWarmupMinMs;
    const warmupStart = performance.now();
    ctx.activeAccumulator = createMaliSampleAccumulator(warmupStart);
    let warmupRes: { events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number };
    try {
      warmupRes = await collectSamplesUntil({
        capturePort,
        minValidSamples: warmFramesTarget,
        minDurationMs: warmMsTarget,
        maxDurationMs: warmMsTarget + opts.frameTimeoutMs,
        signal,
        setActiveCleanup,
        accumulator: ctx.activeAccumulator,
        retainEvents: false,
      });
    } finally {
      ctx.actualWarmupElapsedMs = Math.max(0, round2(performance.now() - warmupStart) ?? 0);
    }
    if (warmupRes.validCount < warmFramesTarget) {
      throw new Error(`Warm-up timed out on step ${stepId}: collected ${warmupRes.validCount}/${warmFramesTarget} valid active render samples before measurement.`);
    }

    ctx.phase = 'measurement';
    const startSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    ctx.phaseStartSnap = startSnap;
    const measStart = performance.now();
    ctx.activeAccumulator = createMaliSampleAccumulator(measStart);
    let measRes: { events: DiagnosticFrameSampleEvent[]; validCount: number; elapsedMs: number };
    try {
      measRes = await collectSamplesUntil({
        capturePort,
        minValidSamples: opts.minValidSamples,
        minDurationMs: opts.measureMinMs,
        maxDurationMs: opts.measureMaxMs,
        signal,
        setActiveCleanup,
        accumulator: ctx.activeAccumulator,
        retainEvents: true,
      });
    } finally {
      ctx.actualMeasurementElapsedMs = Math.max(0, round2(performance.now() - measStart) ?? 0);
    }
    const endSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const dims = gpuBridge.getRuntimeDimensions?.() ?? null;
    return {
      skipped: false,
      measurement: aggregateStepSamples({
        stepId,
        kind,
        variantId,
        label,
        appliedConfig: appliedCfg,
        effectiveConfig: cloneGraphicsConfig(capturePort.getEffectiveGraphicsConfig()),
        effectiveDpr: capturePort.getEffectiveDpr?.() ?? gpuBridge.getPixelRatio?.() ?? 1,
        effectiveRenderScale: gpuBridge.getEffectiveRenderScale?.() ?? appliedCfg.renderScale,
        drawingBufferWidth: dims?.drawingBufferWidth ?? 0,
        drawingBufferHeight: dims?.drawingBufferHeight ?? 0,
        memoryTargetInfo: capturePort.getMemoryTargetInfo?.() ?? null,
        enabledPassLabels: gpuBridge.getEnabledPassLabels?.() ?? [],
        events: measRes.events,
        startSnap,
        endSnap,
        textureReadiness,
        textureWaitMs,
        warmupFrames: warmupRes.validCount,
        warmupDurationMs: warmupRes.elapsedMs,
        measurementElapsedMs: measRes.elapsedMs,
        minValidSamples: opts.minValidSamples,
        gpuTimerSupported: Boolean(gpuBridge.capabilities?.supportsDisjointTimerQuery),
        trianglesLast: gpuBridge.getInfo?.()?.triangles ?? null,
      }),
    };
  } catch (stepErr) {
    onStepFailed(buildFailedStepDiagnostic(ctx, stepErr, gpuBridge, opts));
    throw stepErr;
  }
}
