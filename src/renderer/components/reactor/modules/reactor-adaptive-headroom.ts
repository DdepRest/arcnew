export const GPU_SAMPLE_STALE_MS = 1000;
export const HEADROOM_FPS_RATIO = 0.96;
export const HEADROOM_P95_BUDGET_MULT = 1.08;
export const HEADROOM_CPU_BUDGET_RATIO = 0.55;
export const HEADROOM_GPU_BUDGET_RATIO = 0.65;
export const HEADROOM_STREAK_THRESHOLD = 16;
export const RECOVERY_STREAK_THRESHOLD = 24;
export const DEGRADATION_STREAK_THRESHOLD = 8;

export interface GpuSampleValidityInput {
  gpuTimerSupported: boolean;
  gpuSampleValid: boolean;
  gpuTimeMs: number | null | undefined;
  gpuSampleAgeMs: number | null | undefined;
}

export interface StrictGpuHeadroomInput {
  fpsRatio: number;
  frameBudgetMs: number;
  p95Ms: number | null;
  totalCpuMs: number | null;
  gpuMs: number | null;
}

export interface TimerlessRecoveryInput {
  targetFps: number;
  achievedAppFps: number | null | undefined;
  frameIntervalP95Ms: number | null | undefined;
  cpuUpdateMs: number | null | undefined;
  cpuSubmitMs: number | null | undefined;
  gpuTimerSupported: boolean | undefined;
  frameIntervalP50Ms?: number | null;
  referenceIntervalMs?: number | null;
}

export interface HeadroomLatchState {
  headroomStreak: number;
  headroomConfirmed: boolean;
  notifyPostFx: boolean | null;
}

export interface AdaptiveStreakResult {
  lowFpsStreak: number;
  highFpsStreak: number;
}

export function clampSafeTargetFps(targetFps: number): number {
  return Math.max(24, Math.min(360, Number.isFinite(targetFps) ? targetFps : 60));
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Verifies a GPU timer sample is supported, valid, non-negative, finite,
 * and has a known freshness age within GPU_SAMPLE_STALE_MS.
 */
export function hasFreshValidGpuSample(input: GpuSampleValidityInput): boolean {
  return (
    input.gpuTimerSupported === true &&
    input.gpuSampleValid === true &&
    isFiniteNonNegative(input.gpuTimeMs) &&
    isFiniteNonNegative(input.gpuSampleAgeMs) &&
    input.gpuSampleAgeMs <= GPU_SAMPLE_STALE_MS
  );
}

/**
 * Strict GPU headroom check used for Auto-DPR expansion and timer-backed recovery.
 * A missing GPU sample never passes as zero GPU load.
 */
export function isStrictGpuHeadroomConfirmed(input: StrictGpuHeadroomInput): boolean {
  return (
    isFiniteNonNegative(input.gpuMs) &&
    isFinitePositive(input.frameBudgetMs) &&
    Number.isFinite(input.fpsRatio) &&
    input.fpsRatio >= HEADROOM_FPS_RATIO &&
    isFinitePositive(input.p95Ms) &&
    input.p95Ms <= input.frameBudgetMs * HEADROOM_P95_BUDGET_MULT &&
    isFiniteNonNegative(input.totalCpuMs) &&
    input.totalCpuMs <= input.frameBudgetMs * HEADROOM_CPU_BUDGET_RATIO &&
    input.gpuMs <= input.frameBudgetMs * HEADROOM_GPU_BUDGET_RATIO
  );
}

/**
 * Conservative recovery eligibility strictly for devices where GPU timer queries
 * are explicitly unsupported (gpuTimerSupported === false).
 * Rejects undefined or true gpuTimerSupported so invalid/stale timer readings
 * cannot fall back to timerless recovery. Never authorizes Auto-DPR expansion.
 */
export function evaluateTimerlessRecoveryEligibility(input: TimerlessRecoveryInput): boolean {
  if (input.gpuTimerSupported !== false) {
    return false;
  }
  const safeTargetFps = clampSafeTargetFps(input.targetFps);
  const frameBudgetMs = 1000 / safeTargetFps;
  if (!isFinitePositive(input.achievedAppFps)) return false;
  if (input.achievedAppFps < safeTargetFps * HEADROOM_FPS_RATIO) return false;
  if (!isFinitePositive(input.frameIntervalP95Ms)) return false;
  if (input.frameIntervalP95Ms > frameBudgetMs * HEADROOM_P95_BUDGET_MULT) return false;
  if (!isFiniteNonNegative(input.cpuUpdateMs)) return false;
  if (!isFiniteNonNegative(input.cpuSubmitMs)) return false;
  if (input.cpuUpdateMs + input.cpuSubmitMs > frameBudgetMs * HEADROOM_CPU_BUDGET_RATIO) return false;
  if (input.frameIntervalP50Ms != null) {
    const refMs = isFinitePositive(input.referenceIntervalMs) ? input.referenceIntervalMs : frameBudgetMs;
    if (!isFinitePositive(input.frameIntervalP50Ms) || input.frameIntervalP50Ms > refMs * 1.1) {
      return false;
    }
  }
  return true;
}

/**
 * Updates the strict Auto-DPR headroom latch for a single evaluated non-paused sample.
 * Clears streak and any previously confirmed state whenever strict GPU headroom
 * is not confirmed (even when overBudget is false) or when currentStep > 0.
 */
export function advanceAdaptiveHeadroomState(params: {
  currentStep: number;
  strictHeadroomConfirmed: boolean;
  prevStreak: number;
  prevConfirmed: boolean;
}): HeadroomLatchState {
  if (params.currentStep === 0 && params.strictHeadroomConfirmed) {
    const headroomStreak = params.prevStreak + 1;
    if (!params.prevConfirmed && headroomStreak >= HEADROOM_STREAK_THRESHOLD) {
      return { headroomStreak, headroomConfirmed: true, notifyPostFx: true };
    }
    return { headroomStreak, headroomConfirmed: params.prevConfirmed, notifyPostFx: null };
  }

  return {
    headroomStreak: 0,
    headroomConfirmed: false,
    notifyPostFx: params.prevConfirmed ? false : null,
  };
}

/**
 * Preserves the existing adaptive degradation/recovery streak precedence.
 * Timerless recovery eligibility may increment highFpsStreak only when currentStep > 0.
 */
export function advanceRecoveryAndDegradationStreaks(params: {
  fps: number;
  fpsRatio: number;
  overBudget: boolean;
  currentStep: number;
  strictHeadroomConfirmed: boolean;
  timerlessRecoveryEligible: boolean;
  prevLowFpsStreak: number;
  prevHighFpsStreak: number;
}): AdaptiveStreakResult {
  if (params.fpsRatio < 0.68 || params.fps < 40) {
    return { lowFpsStreak: params.prevLowFpsStreak + 2, highFpsStreak: 0 };
  }
  if (params.overBudget || params.fpsRatio < 0.87) {
    return { lowFpsStreak: params.prevLowFpsStreak + 1, highFpsStreak: 0 };
  }
  if (params.fpsRatio < 0.95) {
    return { lowFpsStreak: Math.max(0, params.prevLowFpsStreak - 1), highFpsStreak: 0 };
  }
  if (params.strictHeadroomConfirmed || (params.currentStep > 0 && params.timerlessRecoveryEligible)) {
    return {
      lowFpsStreak: 0,
      highFpsStreak: params.currentStep > 0 ? params.prevHighFpsStreak + 1 : params.prevHighFpsStreak,
    };
  }
  return { lowFpsStreak: 0, highFpsStreak: 0 };
}

export interface AdaptiveSampleDecisionInput {
  hasSplitTelemetry: boolean;
  targetFps: number;
  fps: number;
  frameIntervalP95Ms: number | null;
  cpuUpdateMs: number | null;
  cpuSubmitMs: number | null;
  gpuTimerSupported: boolean | undefined;
  overBudget: boolean;
  strictHeadroomConfirmed: boolean;
  currentStep: number;
  prevHeadroomStreak: number;
  prevHeadroomConfirmed: boolean;
  prevLowFpsStreak: number;
  prevHighFpsStreak: number;
}

export interface AdaptiveSampleDecision {
  headroomStreak: number;
  headroomConfirmed: boolean;
  notifyPostFx: boolean | null;
  lowFpsStreak: number;
  highFpsStreak: number;
  preResetLowFpsStreak: number;
  preResetHighFpsStreak: number;
  timerlessRecoveryEligible: boolean;
  action: 'degrade' | 'recover' | 'none';
  nextStep: number;
  cooldownMs: number;
}

export function evaluateAdaptiveSampleDecision(
  input: AdaptiveSampleDecisionInput
): AdaptiveSampleDecision {
  const timerlessRecoveryEligible = input.hasSplitTelemetry
    ? evaluateTimerlessRecoveryEligibility({
        targetFps: input.targetFps,
        achievedAppFps: input.fps,
        frameIntervalP95Ms: input.frameIntervalP95Ms,
        cpuUpdateMs: input.cpuUpdateMs,
        cpuSubmitMs: input.cpuSubmitMs,
        gpuTimerSupported: input.gpuTimerSupported,
      })
    : false;

  const latch = advanceAdaptiveHeadroomState({
    currentStep: input.currentStep,
    strictHeadroomConfirmed: input.strictHeadroomConfirmed,
    prevStreak: input.prevHeadroomStreak,
    prevConfirmed: input.prevHeadroomConfirmed,
  });

  const fpsRatio = input.targetFps > 0 ? input.fps / input.targetFps : 1;
  const streaks = advanceRecoveryAndDegradationStreaks({
    fps: input.fps,
    fpsRatio,
    overBudget: input.overBudget,
    currentStep: input.currentStep,
    strictHeadroomConfirmed: input.strictHeadroomConfirmed,
    timerlessRecoveryEligible,
    prevLowFpsStreak: input.prevLowFpsStreak,
    prevHighFpsStreak: input.prevHighFpsStreak,
  });

  if (streaks.lowFpsStreak >= DEGRADATION_STREAK_THRESHOLD && input.currentStep < 4) {
    return {
      headroomStreak: latch.headroomStreak,
      headroomConfirmed: latch.headroomConfirmed,
      notifyPostFx: latch.notifyPostFx,
      lowFpsStreak: 0,
      highFpsStreak: 0,
      preResetLowFpsStreak: streaks.lowFpsStreak,
      preResetHighFpsStreak: streaks.highFpsStreak,
      timerlessRecoveryEligible,
      action: 'degrade',
      nextStep: input.currentStep + 1,
      cooldownMs: 2500,
    };
  }

  if (streaks.highFpsStreak >= RECOVERY_STREAK_THRESHOLD && input.currentStep > 0) {
    return {
      headroomStreak: latch.headroomStreak,
      headroomConfirmed: latch.headroomConfirmed,
      notifyPostFx: latch.notifyPostFx,
      lowFpsStreak: 0,
      highFpsStreak: 0,
      preResetLowFpsStreak: streaks.lowFpsStreak,
      preResetHighFpsStreak: streaks.highFpsStreak,
      timerlessRecoveryEligible,
      action: 'recover',
      nextStep: input.currentStep - 1,
      cooldownMs: 4000,
    };
  }

  return {
    headroomStreak: latch.headroomStreak,
    headroomConfirmed: latch.headroomConfirmed,
    notifyPostFx: latch.notifyPostFx,
    lowFpsStreak: streaks.lowFpsStreak,
    highFpsStreak: streaks.highFpsStreak,
    preResetLowFpsStreak: streaks.lowFpsStreak,
    preResetHighFpsStreak: streaks.highFpsStreak,
    timerlessRecoveryEligible,
    action: 'none',
    nextStep: input.currentStep,
    cooldownMs: 0,
  };
}
