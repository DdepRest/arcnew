import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import { sanitizeConfigForCapabilities, type GpuCapabilities } from './reactor-gpu-capabilities';
import { resolveEffectiveFxaa } from './reactor-postfx-shaders';
import type { BottleneckClass } from './reactor-bottleneck-classifier';
import type { IntentionalThrottleReason } from './reactor-frame-scheduler';
import type { QualityManagerStateSnapshot } from './reactor-quality-manager.types';

export const ADAPTIVE_CAPTURE_TRANSITION_LIMIT = 120;
export const ADAPTIVE_CAPTURE_SAMPLE_LIMIT = 240;
export const ADAPTIVE_CAPTURE_SAMPLE_INTERVAL_MS = 1000;
export type AdaptiveCaptureEventKind = 'session_start' | 'step_degraded' | 'step_recovered' | 'base_restored'
  | 'config_changed_externally' | 'auto_adjust_toggled' | 'throttle_changed' | 'session_stop';

export interface TrackedConfigTuple {
  dynamicPointLights: GraphicsConfig['dynamicPointLights']; renderScale: number;
  shadowQuality: GraphicsConfig['shadowQuality']; msaaSamples: GraphicsConfig['msaaSamples']; effectiveFxaaEnabled: boolean;
}
export interface AdaptiveCapturePolicySnapshot {
  oscillationDamping: 1 | 2 | 4 | null; lastRecoveredFromStep: number | null; msSinceLastRecover: number | null;
  degradeSustainedMs: number | null; recoverSustainedMs: number | null; stableStepMs: number | null;
}
export interface AdaptiveCaptureEvalInput {
  nowMs: number; currentStep: number; bottleneck: BottleneckClass; activeReason: string | null;
  autoAdjustGraphics: boolean; intentionalThrottleReason: IntentionalThrottleReason; isDiagnosticActive: boolean; isBenchmarkModeActive: boolean;
  fps: number | null; frameIntervalP50Ms: number | null; frameIntervalP95Ms: number | null; frameIntervalSampleCount: number | null;
  cpuUpdateMs: number | null; cpuSubmitMs: number | null; budgetTargetFps: number | null; effectiveTargetFps: number | null;
  displayRefreshStatus: 'known' | 'unknown'; displayRefreshHz: number | null;
}
export interface AdaptiveCaptureTransitionEntry {
  seq: number; nowMs: number; elapsedMs: number; deltaSincePrevTransitionMs: number | null; deltaSincePrevStepTransitionMs: number | null;
  kind: AdaptiveCaptureEventKind; fromStep: number | null; toStep: number | null; bottleneck: BottleneckClass; activeReason: string | null;
  autoAdjustGraphics: boolean; intentionalThrottleReason: IntentionalThrottleReason; isDiagnosticActive: boolean; isBenchmarkModeActive: boolean;
  fps: number | null; frameIntervalP50Ms: number | null; frameIntervalP95Ms: number | null; frameIntervalSampleCount: number | null;
  cpuUpdateMs: number | null; cpuSubmitMs: number | null; budgetTargetFps: number | null; effectiveTargetFps: number | null;
  displayRefreshStatus: 'known' | 'unknown'; displayRefreshHz: number | null;
  effectiveConfig: TrackedConfigTuple | null; matchesBaseConfig: boolean | null; baseConfigUnchanged: boolean | null; policySnapshot: AdaptiveCapturePolicySnapshot | null;
}
export interface AdaptiveCaptureSampleEntry {
  sampleSeq: number; nowMs: number; elapsedMs: number; fps: number | null; frameIntervalP50Ms: number | null; frameIntervalP95Ms: number | null;
  frameIntervalSampleCount: number | null; cpuUpdateMs: number | null; cpuSubmitMs: number | null; currentStep: number; bottleneck: BottleneckClass;
  activeReason: string | null; budgetTargetFps: number | null; effectiveTargetFps: number | null; intentionalThrottleReason: IntentionalThrottleReason;
  isDiagnosticActive: boolean; isBenchmarkModeActive: boolean; displayRefreshStatus: 'known' | 'unknown'; displayRefreshHz: number | null;
  effectiveConfig: TrackedConfigTuple; matchesBaseConfig: boolean;
}
export interface AdaptiveCaptureSessionInfo {
  startedAtMs: number; endedAtMs: number | null; stoppedReason: string | null; gpuName: string | null;
  gpuTimerSupported: boolean | null; initialAutoAdjustGraphics: boolean; initialBaseConfig: TrackedConfigTuple;
}
export interface AdaptiveCaptureReport {
  session: AdaptiveCaptureSessionInfo | null; transitions: AdaptiveCaptureTransitionEntry[]; samples: AdaptiveCaptureSampleEntry[];
  transitionCount: number; sampleCount: number; droppedTransitions: number; droppedSamples: number;
}
export interface AdaptiveTransitionCaptureDeps {
  getUserBaseConfig: () => GraphicsConfig | null; getEffectiveConfig: () => GraphicsConfig | null; getRequestedMsaaSamples: () => number | null;
  getCapabilities: () => GpuCapabilities | null; getQualityManagerSnapshot: () => QualityManagerStateSnapshot | null;
  getCurrentStep: () => number | null; getBottleneck: () => BottleneckClass; getActiveReason: () => string | null;
  getAutoAdjustGraphics: () => boolean; getGpuTimerSupported: () => boolean | null;
  getThrottleState: () => { intentionalThrottleReason: IntentionalThrottleReason; isDiagnosticActive: boolean; isBenchmarkModeActive: boolean };
  getNowMs?: () => number;
}
export interface AdaptiveTransitionCaptureHandle {
  start: (nowMs?: number) => { started: true } | { started: false; reason: 'already_active' | 'runtime_not_ready' };
  stop: (reason?: string, nowMs?: number) => { stopped: true } | { stopped: false; reason: 'not_active' };
  reset: () => void; isActive: () => boolean; getReport: () => AdaptiveCaptureReport; toMarkdown: () => string;
}
type FiveFields = Pick<GraphicsConfig, 'dynamicPointLights' | 'renderScale' | 'shadowQuality' | 'msaaSamples' | 'fxaaEnabled'>;
type RawBaseCache = FiveFields & Pick<GraphicsConfig, 'colorBufferPrecision'>;
const defaultNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const safe = <T>(fn: () => T): T | null => { try { return fn(); } catch { return null; } };
const cloneTuple = (t: TrackedConfigTuple): TrackedConfigTuple => ({ ...t });
const sameTuple = (a: TrackedConfigTuple, b: TrackedConfigTuple): boolean =>
  a.dynamicPointLights === b.dynamicPointLights && a.renderScale === b.renderScale && a.shadowQuality === b.shadowQuality && a.msaaSamples === b.msaaSamples && a.effectiveFxaaEnabled === b.effectiveFxaaEnabled;
const rawFrom = (c: GraphicsConfig): RawBaseCache => ({
  dynamicPointLights: c.dynamicPointLights, renderScale: c.renderScale, shadowQuality: c.shadowQuality,
  msaaSamples: c.msaaSamples, fxaaEnabled: c.fxaaEnabled, colorBufferPrecision: c.colorBufferPrecision,
});
const sameFive = (a: FiveFields, b: GraphicsConfig): boolean =>
  a.dynamicPointLights === b.dynamicPointLights && a.renderScale === b.renderScale &&
  a.shadowQuality === b.shadowQuality && a.msaaSamples === b.msaaSamples && a.fxaaEnabled === b.fxaaEnabled;
const toTuple = (c: GraphicsConfig, reqMsaa: number): TrackedConfigTuple => ({
  dynamicPointLights: c.dynamicPointLights, renderScale: c.renderScale, shadowQuality: c.shadowQuality,
  msaaSamples: c.msaaSamples, effectiveFxaaEnabled: resolveEffectiveFxaa(c.fxaaEnabled, c.msaaSamples, reqMsaa),
});
const toPolicySnap = (s: QualityManagerStateSnapshot | null): AdaptiveCapturePolicySnapshot | null => s ? {
  oscillationDamping: s.oscillationDamping ?? null, lastRecoveredFromStep: s.lastRecoveredFromStep ?? null, msSinceLastRecover: s.msSinceLastRecover ?? null,
  degradeSustainedMs: s.degradeSustainedMs ?? null, recoverSustainedMs: s.recoverSustainedMs ?? null, stableStepMs: s.stableStepMs ?? null,
} : null;
export function createAdaptiveTransitionCapture(deps: AdaptiveTransitionCaptureDeps): AdaptiveTransitionCaptureHandle & { recordEvaluation: (input: AdaptiveCaptureEvalInput) => void } {
  const nowFn = deps.getNowMs ?? defaultNow;
  let active = false, session: AdaptiveCaptureSessionInfo | null = null;
  let transitions: AdaptiveCaptureTransitionEntry[] = [], samples: AdaptiveCaptureSampleEntry[] = [];
  let transitionSeq = 1, sampleSeq = 1, droppedTransitions = 0, droppedSamples = 0;
  let lastEventNowMs: number | null = null, lastStepNowMs: number | null = null, lastSampleNowMs: number | null = null;
  let rawCache: RawBaseCache | null = null, sanitizedBase: TrackedConfigTuple | null = null;
  let lastStep = 0, lastMatchesBase = true, lastAuto = true, lastDiag = false, lastBench = false;
  let lastThrottle: IntentionalThrottleReason = 'none', lastMetrics: Partial<AdaptiveCaptureEvalInput> = {};

  const emit = (kind: AdaptiveCaptureEventKind, nowMs: number, fromStep: number | null, toStep: number | null, eff: TrackedConfigTuple | null,
    matchesBase: boolean | null, userBase: GraphicsConfig | null, qmSnap: QualityManagerStateSnapshot | null, ctx: Partial<AdaptiveCaptureEvalInput>) => {
    const dtAny = lastEventNowMs === null || nowMs < lastEventNowMs ? null : nowMs - lastEventNowMs;
    lastEventNowMs = nowMs;
    const isStep = kind === 'step_degraded' || kind === 'step_recovered';
    const dtStep = isStep ? (lastStepNowMs === null || nowMs < lastStepNowMs ? null : nowMs - lastStepNowMs) : null;
    if (isStep) lastStepNowMs = nowMs; else if (lastStepNowMs !== null && nowMs < lastStepNowMs) lastStepNowMs = null;
    if (transitions.length >= ADAPTIVE_CAPTURE_TRANSITION_LIMIT) { transitions.shift(); droppedTransitions++; }
    transitions.push({
      seq: transitionSeq++, nowMs, elapsedMs: session ? Math.max(0, nowMs - session.startedAtMs) : 0, deltaSincePrevTransitionMs: dtAny,
      deltaSincePrevStepTransitionMs: dtStep, kind, fromStep, toStep, bottleneck: ctx.bottleneck ?? 'unknown', activeReason: ctx.activeReason ?? null,
      autoAdjustGraphics: ctx.autoAdjustGraphics ?? lastAuto, intentionalThrottleReason: ctx.intentionalThrottleReason ?? lastThrottle,
      isDiagnosticActive: ctx.isDiagnosticActive ?? lastDiag, isBenchmarkModeActive: ctx.isBenchmarkModeActive ?? lastBench,
      fps: ctx.fps ?? null, frameIntervalP50Ms: ctx.frameIntervalP50Ms ?? null, frameIntervalP95Ms: ctx.frameIntervalP95Ms ?? null,
      frameIntervalSampleCount: ctx.frameIntervalSampleCount ?? null, cpuUpdateMs: ctx.cpuUpdateMs ?? null, cpuSubmitMs: ctx.cpuSubmitMs ?? null,
      budgetTargetFps: ctx.budgetTargetFps ?? null, effectiveTargetFps: ctx.effectiveTargetFps ?? null, displayRefreshStatus: ctx.displayRefreshStatus ?? 'unknown',
      displayRefreshHz: ctx.displayRefreshHz ?? null, effectiveConfig: eff ? cloneTuple(eff) : null, matchesBaseConfig: matchesBase,
      baseConfigUnchanged: userBase && qmSnap ? sameFive(userBase, qmSnap.baseConfig) : null, policySnapshot: toPolicySnap(qmSnap),
    });
  };
  const clearAll = () => {
    active = false; session = null; transitions = []; samples = []; transitionSeq = 1; sampleSeq = 1;
    droppedTransitions = 0; droppedSamples = 0; lastEventNowMs = null; lastStepNowMs = null; lastSampleNowMs = null;
    rawCache = null; sanitizedBase = null; lastMetrics = {};
  };

  return {
    start: (nowMs = nowFn()) => {
      if (active) return { started: false, reason: 'already_active' };
      const userBase = safe(deps.getUserBaseConfig), effCfg = safe(deps.getEffectiveConfig), caps = safe(deps.getCapabilities), step = safe(deps.getCurrentStep);
      if (!userBase || !effCfg || !caps || step === null) return { started: false, reason: 'runtime_not_ready' };
      clearAll(); active = true;
      rawCache = rawFrom(userBase); sanitizedBase = toTuple(sanitizeConfigForCapabilities(userBase, caps), userBase.msaaSamples);
      const eff = toTuple(effCfg, safe(deps.getRequestedMsaaSamples) ?? userBase.msaaSamples);
      lastStep = step; lastMatchesBase = sameTuple(eff, sanitizedBase); lastAuto = safe(deps.getAutoAdjustGraphics) ?? true;
      const th = safe(deps.getThrottleState) ?? { intentionalThrottleReason: 'none' as const, isDiagnosticActive: false, isBenchmarkModeActive: false };
      lastThrottle = th.intentionalThrottleReason; lastDiag = th.isDiagnosticActive; lastBench = th.isBenchmarkModeActive;
      session = { startedAtMs: nowMs, endedAtMs: null, stoppedReason: null, gpuName: caps.rendererName ?? null,
        gpuTimerSupported: safe(deps.getGpuTimerSupported), initialAutoAdjustGraphics: lastAuto, initialBaseConfig: cloneTuple(sanitizedBase) };
      emit('session_start', nowMs, step, step, eff, lastMatchesBase, userBase, safe(deps.getQualityManagerSnapshot), {
        bottleneck: safe(deps.getBottleneck) ?? 'unknown', activeReason: safe(deps.getActiveReason), autoAdjustGraphics: lastAuto, ...th,
      });
      return { started: true };
    },
    stop: (reason = 'manual', nowMs = nowFn()) => {
      if (!active) return { stopped: false, reason: 'not_active' };
      const userBase = safe(deps.getUserBaseConfig), effCfg = safe(deps.getEffectiveConfig), qmSnap = safe(deps.getQualityManagerSnapshot);
      const step = safe(deps.getCurrentStep) ?? lastStep;
      const eff = effCfg ? toTuple(effCfg, safe(deps.getRequestedMsaaSamples) ?? userBase?.msaaSamples ?? effCfg.msaaSamples) : null;
      const th = safe(deps.getThrottleState) ?? { intentionalThrottleReason: lastThrottle, isDiagnosticActive: lastDiag, isBenchmarkModeActive: lastBench };
      emit('session_stop', nowMs, step, step, eff, eff && sanitizedBase ? sameTuple(eff, sanitizedBase) : null, userBase, qmSnap, {
        ...lastMetrics, bottleneck: safe(deps.getBottleneck) ?? lastMetrics.bottleneck ?? 'unknown',
        activeReason: safe(deps.getActiveReason), autoAdjustGraphics: safe(deps.getAutoAdjustGraphics) ?? lastAuto, ...th,
      });
      active = false;
      if (session) { session.endedAtMs = nowMs; session.stoppedReason = reason; }
      return { stopped: true };
    },
    reset: () => { clearAll(); },
    isActive: () => active,
    recordEvaluation: (input) => {
      if (!active) return;
      try {
        const userBase = deps.getUserBaseConfig(), effCfg = deps.getEffectiveConfig(), caps = deps.getCapabilities();
        if (!userBase || !effCfg || !caps) return;
        let emitCfg = false;
        if (!rawCache || !sanitizedBase) { rawCache = rawFrom(userBase); sanitizedBase = toTuple(sanitizeConfigForCapabilities(userBase, caps), userBase.msaaSamples); }
        else {
          const raw5 = !sameFive(rawCache, userBase), prec = rawCache.colorBufferPrecision !== userBase.colorBufferPrecision;
          if (raw5 || prec) {
            const nextSan = toTuple(sanitizeConfigForCapabilities(userBase, caps), userBase.msaaSamples);
            emitCfg = raw5 || (prec && !sameTuple(nextSan, sanitizedBase));
            rawCache = rawFrom(userBase); sanitizedBase = nextSan;
          }
        }
        const eff = toTuple(effCfg, deps.getRequestedMsaaSamples() ?? userBase.msaaSamples), matches = sameTuple(eff, sanitizedBase);
        const autoCh = input.autoAdjustGraphics !== lastAuto, stepCh = input.currentStep !== lastStep;
        const thCh = input.intentionalThrottleReason !== lastThrottle || input.isDiagnosticActive !== lastDiag || input.isBenchmarkModeActive !== lastBench;
        const restored = (lastStep > 0 && input.currentStep === 0 && matches) || (lastStep === 0 && input.currentStep === 0 && !lastMatchesBase && matches);
        if (emitCfg || autoCh || thCh || stepCh || restored) {
          const qmSnap = safe(deps.getQualityManagerSnapshot);
          if (emitCfg) emit('config_changed_externally', input.nowMs, lastStep, input.currentStep, eff, matches, userBase, qmSnap, input);
          if (autoCh) emit('auto_adjust_toggled', input.nowMs, lastStep, input.currentStep, eff, matches, userBase, qmSnap, input);
          if (thCh) emit('throttle_changed', input.nowMs, lastStep, input.currentStep, eff, matches, userBase, qmSnap, input);
          if (stepCh) emit(input.currentStep > lastStep ? 'step_degraded' : 'step_recovered', input.nowMs, lastStep, input.currentStep, eff, matches, userBase, qmSnap, input);
          if (restored) emit('base_restored', input.nowMs, lastStep, input.currentStep, eff, matches, userBase, qmSnap, input);
        }
        lastAuto = input.autoAdjustGraphics; lastThrottle = input.intentionalThrottleReason; lastDiag = input.isDiagnosticActive;
        lastBench = input.isBenchmarkModeActive; lastStep = input.currentStep; lastMatchesBase = matches; lastMetrics = input;
        if (lastSampleNowMs === null || input.nowMs < lastSampleNowMs || input.nowMs - lastSampleNowMs >= ADAPTIVE_CAPTURE_SAMPLE_INTERVAL_MS) {
          lastSampleNowMs = input.nowMs;
          if (samples.length >= ADAPTIVE_CAPTURE_SAMPLE_LIMIT) { samples.shift(); droppedSamples++; }
          samples.push({ sampleSeq: sampleSeq++, nowMs: input.nowMs, elapsedMs: session ? Math.max(0, input.nowMs - session.startedAtMs) : 0,
            fps: input.fps, frameIntervalP50Ms: input.frameIntervalP50Ms, frameIntervalP95Ms: input.frameIntervalP95Ms,
            frameIntervalSampleCount: input.frameIntervalSampleCount, cpuUpdateMs: input.cpuUpdateMs, cpuSubmitMs: input.cpuSubmitMs,
            currentStep: input.currentStep, bottleneck: input.bottleneck, activeReason: input.activeReason, budgetTargetFps: input.budgetTargetFps,
            effectiveTargetFps: input.effectiveTargetFps, intentionalThrottleReason: input.intentionalThrottleReason, isDiagnosticActive: input.isDiagnosticActive,
            isBenchmarkModeActive: input.isBenchmarkModeActive, displayRefreshStatus: input.displayRefreshStatus, displayRefreshHz: input.displayRefreshHz,
            effectiveConfig: cloneTuple(eff), matchesBaseConfig: matches });
        }
      } catch {}
    },
    getReport: (): AdaptiveCaptureReport => ({
      session: session ? { ...session, initialBaseConfig: cloneTuple(session.initialBaseConfig) } : null,
      transitions: transitions.map((t) => ({ ...t, effectiveConfig: t.effectiveConfig ? cloneTuple(t.effectiveConfig) : null, policySnapshot: t.policySnapshot ? { ...t.policySnapshot } : null })),
      samples: samples.map((s) => ({ ...s, effectiveConfig: cloneTuple(s.effectiveConfig) })),
      transitionCount: transitions.length, sampleCount: samples.length, droppedTransitions, droppedSamples,
    }),
    toMarkdown: () => {
      const lines = ['### ARC-137 Adaptive Transition Capture',
        session ? `GPU: ${session.gpuName ?? 'n/a'} · TimerQuery: ${session.gpuTimerSupported} · Stopped: ${session.stoppedReason ?? 'active'}` : 'No session captured.',
        `Transitions: ${transitions.length} (dropped ${droppedTransitions}) · Samples: ${samples.length} (dropped ${droppedSamples})`,
        '| # | t(ms) | Δstep(ms) | Kind | Step | Bottleneck | FPS | P50 | Lights/Scale/Shadow/MSAA/FXAA | Base |', '|---|---|---|---|---|---|---|---|---|---|'];
      for (const t of transitions) {
        const c = t.effectiveConfig ? `${t.effectiveConfig.dynamicPointLights}/${t.effectiveConfig.renderScale}/${t.effectiveConfig.shadowQuality}/${t.effectiveConfig.msaaSamples}/${t.effectiveConfig.effectiveFxaaEnabled}` : '—';
        lines.push(`| ${t.seq} | ${Math.round(t.elapsedMs)} | ${t.deltaSincePrevStepTransitionMs ?? '—'} | ${t.kind} | ${t.fromStep ?? '—'}→${t.toStep ?? '—'} | ${t.bottleneck} | ${t.fps ?? '—'} | ${t.frameIntervalP50Ms ?? '—'} | ${c} | ${t.matchesBaseConfig ?? '—'} |`);
      }
      return lines.join('\n');
    },
  };
}
