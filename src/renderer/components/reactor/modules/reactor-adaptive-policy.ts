import { cloneGraphicsConfig, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { AdaptiveRuntimeOverrides } from './reactor-quality-manager.types';
import { applyAdaptiveOverridesToConfig, buildBottleneckAwareOverrides, type BottleneckClass } from './reactor-bottleneck-classifier';
import { clampSafeTargetFps, evaluateTimerlessRecoveryEligibility, type AdaptiveSampleDecision } from './reactor-adaptive-headroom';

export const MIN_SAMPLES_FOR_TIMERLESS_DEGRADE = 30;
export const TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS = 3500;
export const TIMERLESS_DEGRADE_CONFIRM_UNKNOWN_MS = 4500;
export const TIMERLESS_DEGRADE_COOLDOWN_MS = 3500;
export const TIMERLESS_RECOVER_CONFIRM_BASE_MS = 10000;
export const TIMERLESS_RECOVER_COOLDOWN_BASE_MS = 6000;
export const TIMERLESS_MAX_DT_MS = 1000;
export const TIMERLESS_OSCILLATION_WINDOW_MS = 30000;
export const TIMERLESS_STABLE_DECAY_MS = 60000;
export const TIMERLESS_FPS_DEGRADE_RATIO_KNOWN = 0.85;
export const TIMERLESS_FPS_DEGRADE_RATIO_UNKNOWN = 0.82;
export const TIMERLESS_P50_DEGRADE_MULT = 1.5;
export const TIMERLESS_P50_RECOVER_MULT = 1.1;
export const TIMERLESS_MAX_STEP = 4;

const LIGHT_ORDER: ReadonlyArray<GraphicsConfig['dynamicPointLights']> = ['eco', 'standard', 'full'];
const isFiniteNonNegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export type OscillationDamping = 1 | 2 | 4;

export interface TimerlessRelativeSnapshotState {
  oscillationDamping?: OscillationDamping;
  lastRecoveredFromStep?: number | null;
  msSinceLastRecover?: number | null;
  degradeSustainedMs?: number;
  recoverSustainedMs?: number;
  stableStepMs?: number;
}

export interface TimerlessPolicyState {
  oscillationDamping: OscillationDamping;
  lastRecoveredFromStep: number | null;
  msSinceLastRecover: number | null;
  degradeSustainedMs: number;
  recoverSustainedMs: number;
  stableStepMs: number;
  lastEvalNowMs: number | null;
  lastSampleCount: number | null;
}

export interface VsyncReference {
  frameBudgetMs: number;
  vsyncPeriodMs: number | null;
  referenceIntervalMs: number;
  hasValidKnownRefresh: boolean;
}

export interface EffectiveStepResolution {
  step: number;
  overrides: AdaptiveRuntimeOverrides;
}

export interface TimerlessPolicyEvalInput {
  nowMs: number;
  fps: number;
  expectedTargetFps: number;
  frameIntervalP50Ms: number | null | undefined;
  frameIntervalP95Ms: number | null | undefined;
  frameIntervalSampleCount: number | null | undefined;
  cpuUpdateMs: number | null | undefined;
  cpuSubmitMs: number | null | undefined;
  displayRefreshHz: number | null | undefined;
  displayRefreshStatus: 'known' | 'unknown' | undefined;
  gpuTimerSupported: boolean | undefined;
  bottleneck: BottleneckClass;
  currentStep: number;
  currentOverrides: AdaptiveRuntimeOverrides;
  sanitizedBase: GraphicsConfig;
  caps: GpuCapabilities;
  isCooldownActive: boolean;
  isDocumentHidden?: boolean;
  state: TimerlessPolicyState;
}

export interface TimerlessPolicyEvalResult {
  action: 'degrade' | 'recover' | 'none';
  nextStep: number;
  nextOverrides: AdaptiveRuntimeOverrides | null;
  cooldownMs: number;
  timerlessRecoveryEligible: boolean;
  exhausted: boolean;
  state: TimerlessPolicyState;
}

export const createInitialTimerlessPolicyState = (): TimerlessPolicyState => ({
  oscillationDamping: 1, lastRecoveredFromStep: null, msSinceLastRecover: null,
  degradeSustainedMs: 0, recoverSustainedMs: 0, stableStepMs: 0, lastEvalNowMs: null, lastSampleCount: null,
});

export const resetTimerlessTransientWindows = (state: TimerlessPolicyState): TimerlessPolicyState => ({
  ...state, degradeSustainedMs: 0, recoverSustainedMs: 0, lastEvalNowMs: null, lastSampleCount: null,
});

export function restoreTimerlessPolicyState(snapshot: TimerlessRelativeSnapshotState): TimerlessPolicyState {
  const damping: OscillationDamping = snapshot.oscillationDamping === 2 || snapshot.oscillationDamping === 4 ? snapshot.oscillationDamping : 1;
  const rawMarker = typeof snapshot.lastRecoveredFromStep === 'number' && Number.isFinite(snapshot.lastRecoveredFromStep)
    ? snapshot.lastRecoveredFromStep : null;
  const msSinceLastRecover = rawMarker !== null && isFiniteNonNegative(snapshot.msSinceLastRecover) ? snapshot.msSinceLastRecover : null;
  return {
    oscillationDamping: damping,
    lastRecoveredFromStep: msSinceLastRecover !== null ? rawMarker : null,
    msSinceLastRecover,
    degradeSustainedMs: isFiniteNonNegative(snapshot.degradeSustainedMs) ? snapshot.degradeSustainedMs : 0,
    recoverSustainedMs: isFiniteNonNegative(snapshot.recoverSustainedMs) ? snapshot.recoverSustainedMs : 0,
    stableStepMs: isFiniteNonNegative(snapshot.stableStepMs) ? snapshot.stableStepMs : 0,
    lastEvalNowMs: null,
    lastSampleCount: null,
  };
}

export const extractTimerlessSnapshotFields = (state: TimerlessPolicyState): Required<TimerlessRelativeSnapshotState> => ({
  oscillationDamping: state.oscillationDamping,
  lastRecoveredFromStep: state.lastRecoveredFromStep,
  msSinceLastRecover: state.msSinceLastRecover,
  degradeSustainedMs: state.degradeSustainedMs,
  recoverSustainedMs: state.recoverSustainedMs,
  stableStepMs: state.stableStepMs,
});

export function buildTimerlessTelemetryDecision(
  res: TimerlessPolicyEvalResult,
  currentStep: number,
  prevHeadroomConfirmed: boolean
): AdaptiveSampleDecision {
  return {
    headroomStreak: 0, headroomConfirmed: false, notifyPostFx: prevHeadroomConfirmed ? false : null,
    lowFpsStreak: 0, highFpsStreak: 0, preResetLowFpsStreak: 0, preResetHighFpsStreak: 0,
    timerlessRecoveryEligible: res.timerlessRecoveryEligible, action: res.action, nextStep: currentStep, cooldownMs: res.cooldownMs,
  };
}

export function resolveVsyncReference(
  expectedTargetFps: number,
  displayRefreshHz: number | null | undefined,
  displayRefreshStatus: 'known' | 'unknown' | undefined
): VsyncReference {
  const frameBudgetMs = 1000 / clampSafeTargetFps(expectedTargetFps);
  const hasValidKnownRefresh =
    displayRefreshStatus === 'known' && typeof displayRefreshHz === 'number' &&
    Number.isFinite(displayRefreshHz) && displayRefreshHz >= 24 && displayRefreshHz <= 360;
  const vsyncPeriodMs = hasValidKnownRefresh ? 1000 / displayRefreshHz! : null;
  return { frameBudgetMs, vsyncPeriodMs, referenceIntervalMs: Math.max(frameBudgetMs, vsyncPeriodMs ?? frameBudgetMs), hasValidKnownRefresh };
}

export function buildTimerlessOverrides(
  step: number, bottleneck: BottleneckClass, sanitizedBase: GraphicsConfig, caps: GpuCapabilities
): AdaptiveRuntimeOverrides {
  if (step <= 0) return {};
  if (bottleneck === 'cpu-bound') return buildBottleneckAwareOverrides(step, 'cpu-bound', sanitizedBase, caps);
  const ov: AdaptiveRuntimeOverrides = {};
  if (step >= 1 && LIGHT_ORDER.indexOf(sanitizedBase.dynamicPointLights) > 0) ov.dynamicPointLights = 'eco';
  if (step >= 2 && sanitizedBase.renderScale > 0.85) ov.renderScale = 0.85;
  if (step >= 3 && sanitizedBase.shadowQuality !== 'off') ov.shadowQuality = 'off';
  if (step >= 4) {
    if (sanitizedBase.renderScale > 0.75) ov.renderScale = 0.75;
    if (sanitizedBase.msaaSamples > 0) { ov.msaaSamples = 0; ov.fxaaEnabled = true; }
  }
  return ov;
}

const applyToClone = (base: GraphicsConfig, ov: AdaptiveRuntimeOverrides, caps: GpuCapabilities): GraphicsConfig =>
  applyAdaptiveOverridesToConfig(cloneGraphicsConfig(base), ov, caps);

const isSameEffective = (a: GraphicsConfig, b: GraphicsConfig, bottleneck: BottleneckClass): boolean =>
  bottleneck === 'cpu-bound'
    ? a.volumetricRays === b.volumetricRays && a.particleDensity === b.particleDensity &&
      a.shadowQuality === b.shadowQuality && a.dynamicPointLights === b.dynamicPointLights && a.renderScale === b.renderScale
    : a.dynamicPointLights === b.dynamicPointLights && a.renderScale === b.renderScale &&
      a.shadowQuality === b.shadowQuality && a.msaaSamples === b.msaaSamples;

export function resolveNextEffectiveTimerlessStep(
  currentStep: number, bottleneck: BottleneckClass, sanitizedBase: GraphicsConfig, caps: GpuCapabilities, currentOverrides?: AdaptiveRuntimeOverrides
): EffectiveStepResolution | null {
  const currentEff = applyToClone(sanitizedBase, currentOverrides ?? buildTimerlessOverrides(currentStep, bottleneck, sanitizedBase, caps), caps);
  for (let c = currentStep + 1; c <= TIMERLESS_MAX_STEP; c++) {
    const ov = buildTimerlessOverrides(c, bottleneck, sanitizedBase, caps);
    if (!isSameEffective(applyToClone(sanitizedBase, ov, caps), currentEff, bottleneck)) return { step: c, overrides: ov };
  }
  return null;
}

export function resolvePrevEffectiveTimerlessStep(
  currentStep: number, bottleneck: BottleneckClass, sanitizedBase: GraphicsConfig, caps: GpuCapabilities, currentOverrides?: AdaptiveRuntimeOverrides
): EffectiveStepResolution | null {
  if (currentStep <= 0) return null;
  const currentEff = applyToClone(sanitizedBase, currentOverrides ?? buildTimerlessOverrides(currentStep, bottleneck, sanitizedBase, caps), caps);
  for (let c = currentStep - 1; c >= 1; c--) {
    const ov = buildTimerlessOverrides(c, bottleneck, sanitizedBase, caps);
    const eff = applyToClone(sanitizedBase, ov, caps);
    const prevEff = applyToClone(sanitizedBase, c > 1 ? buildTimerlessOverrides(c - 1, bottleneck, sanitizedBase, caps) : {}, caps);
    if (!isSameEffective(eff, currentEff, bottleneck) && !isSameEffective(eff, prevEff, bottleneck) && !isSameEffective(eff, sanitizedBase, bottleneck)) {
      return { step: c, overrides: ov };
    }
  }
  return { step: 0, overrides: {} };
}

export function evaluateTimerlessPolicySample(input: TimerlessPolicyEvalInput): TimerlessPolicyEvalResult {
  const none = (state: TimerlessPolicyState, eligible = false, cooldownMs = 0, exhausted = false): TimerlessPolicyEvalResult => ({
    action: 'none', nextStep: input.currentStep, nextOverrides: null, cooldownMs, timerlessRecoveryEligible: eligible, exhausted, state,
  });
  const next: TimerlessPolicyState = { ...input.state };
  if (input.isDocumentHidden) return none(resetTimerlessTransientWindows(next));

  const sampleCount = isFiniteNonNegative(input.frameIntervalSampleCount) ? input.frameIntervalSampleCount : null;
  if (sampleCount !== null && next.lastSampleCount !== null && sampleCount < next.lastSampleCount) {
    return none({ ...next, degradeSustainedMs: 0, recoverSustainedMs: 0, lastEvalNowMs: input.nowMs, lastSampleCount: sampleCount });
  }
  if (next.lastEvalNowMs === null) return none({ ...next, lastEvalNowMs: input.nowMs, lastSampleCount: sampleCount });
  const rawDt = input.nowMs - next.lastEvalNowMs;
  if (!Number.isFinite(rawDt) || rawDt < 0 || rawDt > TIMERLESS_MAX_DT_MS) {
    return none({ ...next, degradeSustainedMs: 0, recoverSustainedMs: 0, lastEvalNowMs: input.nowMs, lastSampleCount: sampleCount });
  }
  const dtMs = Math.max(0, Math.min(TIMERLESS_MAX_DT_MS, rawDt));
  next.lastEvalNowMs = input.nowMs;
  next.lastSampleCount = sampleCount;

  if (next.lastRecoveredFromStep !== null && next.msSinceLastRecover !== null) {
    next.msSinceLastRecover += dtMs;
    if (next.msSinceLastRecover >= TIMERLESS_OSCILLATION_WINDOW_MS) { next.lastRecoveredFromStep = null; next.msSinceLastRecover = null; }
  }
  if (input.isCooldownActive) return none({ ...next, degradeSustainedMs: 0, recoverSustainedMs: 0 });

  const vsync = resolveVsyncReference(input.expectedTargetFps, input.displayRefreshHz, input.displayRefreshStatus);
  const p50Ms = typeof input.frameIntervalP50Ms === 'number' && Number.isFinite(input.frameIntervalP50Ms) && input.frameIntervalP50Ms > 0 ? input.frameIntervalP50Ms : null;
  const fpsThresh = (vsync.hasValidKnownRefresh ? TIMERLESS_FPS_DEGRADE_RATIO_KNOWN : TIMERLESS_FPS_DEGRADE_RATIO_UNKNOWN) * clampSafeTargetFps(input.expectedTargetFps);
  const degradeConfirmMs = vsync.hasValidKnownRefresh ? TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS : TIMERLESS_DEGRADE_CONFIRM_UNKNOWN_MS;
  const degradeActive = sampleCount !== null && sampleCount >= MIN_SAMPLES_FOR_TIMERLESS_DEGRADE &&
    (input.fps < fpsThresh || (p50Ms !== null && p50Ms >= TIMERLESS_P50_DEGRADE_MULT * vsync.referenceIntervalMs));
  const eligible = evaluateTimerlessRecoveryEligibility({
    targetFps: input.expectedTargetFps, achievedAppFps: input.fps, frameIntervalP95Ms: input.frameIntervalP95Ms,
    cpuUpdateMs: input.cpuUpdateMs, cpuSubmitMs: input.cpuSubmitMs, gpuTimerSupported: input.gpuTimerSupported,
    frameIntervalP50Ms: p50Ms, referenceIntervalMs: vsync.referenceIntervalMs,
  });
  const recoverActive = input.currentStep > 0 && eligible;

  if (degradeActive) { next.degradeSustainedMs += dtMs; next.recoverSustainedMs = 0; next.stableStepMs = 0; }
  else if (recoverActive) { next.degradeSustainedMs = 0; next.recoverSustainedMs += dtMs; next.stableStepMs = 0; }
  else { next.degradeSustainedMs = 0; next.recoverSustainedMs = 0; }

  if (degradeActive && next.degradeSustainedMs >= degradeConfirmMs) {
    const target = resolveNextEffectiveTimerlessStep(input.currentStep, input.bottleneck, input.sanitizedBase, input.caps, input.currentOverrides);
    next.degradeSustainedMs = 0; next.recoverSustainedMs = 0; next.stableStepMs = 0;
    if (!target) return none(next, eligible, TIMERLESS_DEGRADE_COOLDOWN_MS, true);
    if (next.lastRecoveredFromStep !== null && next.msSinceLastRecover !== null && next.msSinceLastRecover < TIMERLESS_OSCILLATION_WINDOW_MS && target.step >= next.lastRecoveredFromStep) {
      next.oscillationDamping = Math.min(4, next.oscillationDamping * 2) as OscillationDamping;
      next.lastRecoveredFromStep = null; next.msSinceLastRecover = null;
    }
    return { action: 'degrade', nextStep: target.step, nextOverrides: target.overrides, cooldownMs: TIMERLESS_DEGRADE_COOLDOWN_MS, timerlessRecoveryEligible: eligible, exhausted: false, state: next };
  }
  if (recoverActive && next.recoverSustainedMs >= TIMERLESS_RECOVER_CONFIRM_BASE_MS * next.oscillationDamping) {
    const target = resolvePrevEffectiveTimerlessStep(input.currentStep, input.bottleneck, input.sanitizedBase, input.caps, input.currentOverrides);
    next.degradeSustainedMs = 0; next.recoverSustainedMs = 0; next.stableStepMs = 0;
    if (!target) return none(next, eligible);
    next.lastRecoveredFromStep = input.currentStep; next.msSinceLastRecover = 0;
    return { action: 'recover', nextStep: target.step, nextOverrides: target.overrides, cooldownMs: TIMERLESS_RECOVER_COOLDOWN_BASE_MS * next.oscillationDamping, timerlessRecoveryEligible: eligible, exhausted: false, state: next };
  }
  if (!degradeActive && !recoverActive) {
    next.stableStepMs += dtMs;
    if (next.stableStepMs >= TIMERLESS_STABLE_DECAY_MS && next.oscillationDamping > 1) {
      next.oscillationDamping = Math.max(1, next.oscillationDamping / 2) as OscillationDamping;
      next.stableStepMs = 0;
    }
  }
  return none(next, eligible);
}
