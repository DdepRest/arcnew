import { validateDisplayFrequencyHz, type PerfTargetFps } from '../../../../shared/config/perf-config';
import type { PerformanceMode } from '../../../features/modules/types/performance.types';

export type DisplayRefreshStatus = 'known' | 'unknown';
export type DisplayRefreshSourceKind = 'electron_display' | 'native_platform' | 'unknown';

export interface DisplayRefreshState {
  status: DisplayRefreshStatus;
  hz: number | null;
  source: DisplayRefreshSourceKind;
  updatedAtMs: number | null;
}

export interface ObservedRafCadence {
  hz: number | null;
  sampleCount: number;
}

export type IntentionalThrottleReason =
  | 'none'
  | 'hidden'
  | 'diagnostic'
  | 'policy_override'
  | 'high_compute_load'
  | 'game_mode'
  | 'eco_idle'
  | 'background_policy'
  | 'user_target_fps_sub60';

export interface DisplayRefreshSource {
  getCurrent: () => DisplayRefreshState;
  subscribe: (cb: (state: DisplayRefreshState) => void) => () => void;
  setNativeRefreshHz: (hz: number | null, source?: 'electron_display' | 'native_platform', nowMs?: number) => boolean;
  recordRafTimestamp: (nowMs: number, wasTimerThrottled: boolean) => void;
  getObservedRafCadence: () => ObservedRafCadence;
  resetObservedRaf: () => void;
}

export interface ScheduleResolutionInput {
  isHidden: boolean;
  isContextLost: boolean;
  isDiagnosticActive: boolean;
  policyMode: PerformanceMode;
  policyTargetFps: number;
  isOperatorOverride: boolean;
  isEcoIdleThrottled: boolean;
  isHighComputeLoad: boolean;
  userTargetFps: PerfTargetFps | string;
  appliedDisableVsync: boolean;
  displayRefreshState: DisplayRefreshState;
}

export interface ReactorScheduleDecision {
  paused: boolean;
  /** Cap actively enforced by JS pacer; null means run at VSync / uncapped RAF. */
  schedulerTargetFps: number | null;
  /** Effective FPS cap after composing policy/eco/compute/user/display caps; null if completely uncapped. */
  effectiveFps: number | null;
  /** Target FPS used for adaptive frame-budget evaluation (uses minNonNull(60, activeCap, displayCap) ?? 60 in unlimited mode). */
  budgetTargetFps: number;
  displayCap: number | null;
  shouldUseTimerHybrid: boolean;
  bypassPacerForVsync: boolean;
  intentionalThrottleReason: IntentionalThrottleReason;
}

const RAF_CADENCE_WINDOW = 32;
const RAF_MAX_INTERVAL_MS = 500;
const RAF_MIN_INTERVAL_MS = 1.5;

export function createDisplayRefreshSource(): DisplayRefreshSource {
  let state: DisplayRefreshState = {
    status: 'unknown',
    hz: null,
    source: 'unknown',
    updatedAtMs: null,
  };
  const listeners = new Set<(next: DisplayRefreshState) => void>();

  const rafIntervals = new Float64Array(RAF_CADENCE_WINDOW);
  const rafScratch = new Float64Array(RAF_CADENCE_WINDOW);
  let rafWriteIdx = 0;
  let rafCount = 0;
  let lastRafTimestampMs: number | null = null;

  const notify = () => {
    const snapshot = { ...state };
    for (const cb of listeners) {
      try { cb(snapshot); } catch {}
    }
  };

  const setNativeRefreshHz = (
    hz: number | null,
    source: 'electron_display' | 'native_platform' = 'electron_display',
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ): boolean => {
    const valid = validateDisplayFrequencyHz(hz);
    const nextStatus: DisplayRefreshStatus = valid !== null ? 'known' : 'unknown';
    const nextSource: DisplayRefreshSourceKind = valid !== null ? source : 'unknown';
    if (state.status === nextStatus && state.hz === valid && state.source === nextSource) {
      return false;
    }
    state = {
      status: nextStatus,
      hz: valid,
      source: nextSource,
      updatedAtMs: nowMs,
    };
    notify();
    return true;
  };

  const recordRafTimestamp = (nowMs: number, wasTimerThrottled: boolean) => {
    // Telemetry ONLY: never promotes displayRefreshState to 'known' and never affects displayCap.
    if (wasTimerThrottled) {
      lastRafTimestampMs = null;
      return;
    }
    if (lastRafTimestampMs !== null) {
      const dt = nowMs - lastRafTimestampMs;
      if (dt >= RAF_MIN_INTERVAL_MS && dt <= RAF_MAX_INTERVAL_MS) {
        rafIntervals[rafWriteIdx] = dt;
        rafWriteIdx = (rafWriteIdx + 1) % RAF_CADENCE_WINDOW;
        if (rafCount < RAF_CADENCE_WINDOW) rafCount++;
      }
    }
    lastRafTimestampMs = nowMs;
  };

  const getObservedRafCadence = (): ObservedRafCadence => {
    if (rafCount < 4) return { hz: null, sampleCount: rafCount };
    for (let i = 0; i < rafCount; i++) {
      rafScratch[i] = rafIntervals[i];
    }
    const sorted = rafScratch.subarray(0, rafCount);
    sorted.sort();
    const medianMs = sorted[Math.floor(rafCount / 2)];
    if (!Number.isFinite(medianMs) || medianMs <= 0) {
      return { hz: null, sampleCount: rafCount };
    }
    return { hz: Math.round((1000 / medianMs) * 10) / 10, sampleCount: rafCount };
  };

  return {
    getCurrent: () => ({ ...state }),
    subscribe: (cb) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    setNativeRefreshHz,
    recordRafTimestamp,
    getObservedRafCadence,
    resetObservedRaf: () => {
      rafWriteIdx = 0;
      rafCount = 0;
      lastRafTimestampMs = null;
    },
  };
}

export function parseUserTargetFpsCap(targetFps: PerfTargetFps | string): number | null {
  if (targetFps === 'unlimited') return null;
  if (targetFps === 'auto') return 60;
  const parsed = Number(targetFps);
  if (!Number.isFinite(parsed) || parsed <= 0) return 60;
  return parsed;
}

function minNonNull(...values: Array<number | null | undefined>): number | null {
  let best: number | null = null;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      if (best === null || v < best) best = v;
    }
  }
  return best;
}

export function resolveReactorSchedule(input: ScheduleResolutionInput): ReactorScheduleDecision {
  const displayCap =
    !input.appliedDisableVsync &&
    input.displayRefreshState.status === 'known' &&
    input.displayRefreshState.hz !== null
      ? input.displayRefreshState.hz
      : null;

  if (input.isHidden || input.isContextLost) {
    return {
      paused: true,
      schedulerTargetFps: 0,
      effectiveFps: 0,
      budgetTargetFps: 60,
      displayCap,
      shouldUseTimerHybrid: false,
      bypassPacerForVsync: false,
      intentionalThrottleReason: 'hidden',
    };
  }

  const userCap = parseUserTargetFpsCap(input.userTargetFps);

  if (input.isDiagnosticActive) {
    const schedulerTargetFps = userCap;
    const effectiveFps = minNonNull(userCap, displayCap);
    const budgetTargetFps =
      userCap === null
        ? (minNonNull(60, displayCap) ?? 60)
        : (effectiveFps ?? 60);
    const bypassPacerForVsync =
      schedulerTargetFps === null ||
      (displayCap !== null && schedulerTargetFps >= displayCap * 0.96);
    return {
      paused: false,
      schedulerTargetFps,
      effectiveFps,
      budgetTargetFps,
      displayCap,
      shouldUseTimerHybrid: false,
      bypassPacerForVsync,
      intentionalThrottleReason: 'diagnostic',
    };
  }

  // PerformanceStore remains sole owner of PerformancePolicy.
  // Automatic ACTIVE mode leaves headroom to userCap / displayCap;
  // explicit operator override (including ACTIVE = 60) and non-ACTIVE modes enforce policyTargetFps.
  const hasValidPolicyFps = Number.isFinite(input.policyTargetFps) && input.policyTargetFps > 0;
  const policyFps =
    hasValidPolicyFps && (input.isOperatorOverride || input.policyMode !== 'ACTIVE')
      ? input.policyTargetFps
      : null;

  // Operator override suppresses automatic Eco idle and compute-load caps.
  const ecoFps = !input.isOperatorOverride && input.isEcoIdleThrottled ? 15 : null;
  const computeLoadFps = !input.isOperatorOverride && input.isHighComputeLoad ? 20 : null;

  const activeCap = minNonNull(policyFps, ecoFps, computeLoadFps);
  const schedulerTargetFps = minNonNull(activeCap, userCap);
  const effectiveFps = minNonNull(activeCap, userCap, displayCap);
  const budgetTargetFps =
    userCap === null
      ? (minNonNull(60, activeCap, displayCap) ?? 60)
      : (effectiveFps ?? 60);

  let intentionalThrottleReason: IntentionalThrottleReason = 'none';
  if (input.isOperatorOverride && policyFps !== null && policyFps < 58) {
    intentionalThrottleReason = 'policy_override';
  } else if (computeLoadFps !== null && (effectiveFps === null || computeLoadFps <= effectiveFps)) {
    intentionalThrottleReason = 'high_compute_load';
  } else if (input.policyMode === 'GAME_MODE') {
    intentionalThrottleReason = 'game_mode';
  } else if (ecoFps !== null && (effectiveFps === null || ecoFps <= effectiveFps)) {
    intentionalThrottleReason = 'eco_idle';
  } else if (policyFps !== null && policyFps < 58) {
    intentionalThrottleReason = 'background_policy';
  } else if (userCap !== null && userCap < 58) {
    intentionalThrottleReason = 'user_target_fps_sub60';
  }

  const bypassPacerForVsync =
    schedulerTargetFps === null ||
    (displayCap !== null && schedulerTargetFps >= displayCap * 0.96);

  const shouldUseTimerHybrid =
    !bypassPacerForVsync && schedulerTargetFps !== null && schedulerTargetFps <= 30;

  return {
    paused: false,
    schedulerTargetFps,
    effectiveFps,
    budgetTargetFps,
    displayCap,
    shouldUseTimerHybrid,
    bypassPacerForVsync,
    intentionalThrottleReason,
  };
}

export function isJsPacerActivelyThrottling(
  schedule: ReactorScheduleDecision,
  pacerDecision?: { skippedByPacer?: boolean }
): boolean {
  if (schedule.paused) return false;
  if (pacerDecision?.skippedByPacer) return true;
  return (
    !schedule.bypassPacerForVsync &&
    schedule.schedulerTargetFps !== null &&
    schedule.schedulerTargetFps > 0
  );
}

export interface FramePacerDecision {
  shouldRender: boolean;
  deltaSec: number;
  nextTimerDelayMs: number;
  skippedByPacer: boolean;
}

export interface FramePacer {
  shouldRenderFrame: (nowMs: number, schedule: ReactorScheduleDecision) => FramePacerDecision;
  reset: (nowMs?: number) => void;
}

/**
 * Fractional phase-accumulator pacer with NO fixed 1.2 ms tolerance.
 * Bypasses accumulator completely when running at native VSync or uncapped.
 */
export function createFramePacer(): FramePacer {
  let lastCallbackMs: number | null = null;
  let lastRenderedMs: number | null = null;
  let accumulatorMs = 0;

  const reset = (nowMs?: number) => {
    lastCallbackMs = nowMs ?? null;
    lastRenderedMs = nowMs ?? null;
    accumulatorMs = 0;
  };

  const shouldRenderFrame = (
    nowMs: number,
    schedule: ReactorScheduleDecision
  ): FramePacerDecision => {
    if (schedule.paused) {
      lastCallbackMs = null;
      accumulatorMs = 0;
      return { shouldRender: false, deltaSec: 0, nextTimerDelayMs: 0, skippedByPacer: false };
    }

    if (lastCallbackMs === null || lastRenderedMs === null) {
      lastCallbackMs = nowMs;
      lastRenderedMs = nowMs;
      accumulatorMs = 0;
      const targetMs = schedule.schedulerTargetFps ? 1000 / schedule.schedulerTargetFps : 0;
      return { shouldRender: true, deltaSec: 1 / 60, nextTimerDelayMs: targetMs, skippedByPacer: false };
    }

    const callbackDtMs = Math.max(0, nowMs - lastCallbackMs);
    lastCallbackMs = nowMs;

    if (schedule.bypassPacerForVsync || !schedule.schedulerTargetFps) {
      accumulatorMs = 0;
      const rawDeltaSec = Math.min(0.1, Math.max(0.001, (nowMs - lastRenderedMs) / 1000));
      lastRenderedMs = nowMs;
      return { shouldRender: true, deltaSec: rawDeltaSec, nextTimerDelayMs: 0, skippedByPacer: false };
    }

    const targetIntervalMs = 1000 / schedule.schedulerTargetFps;
    // Long-pause / stall clamp so accumulated debt never causes burst catch-up frames
    if (callbackDtMs > RAF_MAX_INTERVAL_MS) {
      accumulatorMs = 0;
      lastRenderedMs = nowMs;
      return {
        shouldRender: true,
        deltaSec: Math.min(0.1, targetIntervalMs / 1000),
        nextTimerDelayMs: targetIntervalMs,
        skippedByPacer: false,
      };
    }

    accumulatorMs += callbackDtMs;
    if (accumulatorMs + 1e-6 < targetIntervalMs) {
      const remaining = Math.max(1, targetIntervalMs - accumulatorMs);
      return { shouldRender: false, deltaSec: 0, nextTimerDelayMs: remaining, skippedByPacer: true };
    }

    // Carry exact fractional phase error in [0, targetIntervalMs); drop phase debt on multi-frame stalls.
    const remainderMs = Math.max(0, accumulatorMs - targetIntervalMs);
    accumulatorMs = callbackDtMs > targetIntervalMs * 2 ? 0 : remainderMs % targetIntervalMs;
    const renderDtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastRenderedMs) / 1000));
    lastRenderedMs = nowMs;
    const nextTimerDelayMs = Math.max(1, targetIntervalMs - accumulatorMs);
    return { shouldRender: true, deltaSec: renderDtSec, nextTimerDelayMs, skippedByPacer: false };
  };

  return { shouldRenderFrame, reset };
}
