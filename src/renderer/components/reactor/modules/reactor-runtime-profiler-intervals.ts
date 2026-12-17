import type {
  AbortFrameReason,
  ActiveRenderExclusionReason,
  FloatRingBuffer,
  ProfilerGpuQueryResolvedEvent,
  RuntimeProfilerDiagnosticCounters,
  RuntimeProfilerSampleObservers,
} from './reactor-runtime-profiler-metrics';

export type { AbortFrameReason };

export interface BeginMeasuredFrameContext {
  crossedHiddenPeriod?: boolean;
  crossedSchedulerPause?: boolean;
  crossedJsThrottling?: boolean;
}

export interface IntervalClassificationResult {
  rawFrameIntervalMs: number | null;
  boundedFrameIntervalMs: number | null;
  activeRenderExclusionReason: ActiveRenderExclusionReason;
  nextLastRenderedTimestampMs: number;
}

export const MAX_BOUNDED_FRAME_INTERVAL_MS = 500;

export class ProfilerIntervalTracker {
  lastRenderedFrameTimestampMs: number | null = null;
  pendingCrossedHidden = false;
  pendingCrossedPaused = false;
  pendingCrossedThrottled = false;

  allRawIntervalCount = 0;
  allLongStallCount = 0;
  hiddenIntervalCount = 0;
  droppedIntervalCount = 0;
  throttledIntervalCount = 0;
  rawFrameIntervalCount = 0;
  activeLongStallCount = 0;

  counterEpoch = 0;
  notifyHiddenPeriodCount = 0;
  notifySchedulerPausedCount = 0;
  notifyPacerThrottledCount = 0;
  abortMeasuredFrameTotal = 0;
  abortMeasuredFrameByReason: Record<AbortFrameReason, number> = {
    scheduler_paused: 0,
    page_hidden: 0,
    context_lost: 0,
    render_error: 0,
  };
  contextLostEventCount = 0;

  markAttemptContext(context?: BeginMeasuredFrameContext): void {
    if (!context) return;
    if (context.crossedHiddenPeriod) this.pendingCrossedHidden = true;
    if (context.crossedSchedulerPause) this.pendingCrossedPaused = true;
    if (context.crossedJsThrottling) this.pendingCrossedThrottled = true;
  }

  recordHiddenNotification(): void {
    this.notifyHiddenPeriodCount += 1;
  }

  recordSchedulerPausedNotification(): void {
    this.notifySchedulerPausedCount += 1;
  }

  recordPacerThrottledNotification(): void {
    this.notifyPacerThrottledCount += 1;
  }

  recordAbortMeasuredFrame(reason: AbortFrameReason = 'scheduler_paused'): void {
    this.abortMeasuredFrameTotal += 1;
    this.abortMeasuredFrameByReason[reason] += 1;
  }

  recordContextLost(): void {
    this.contextLostEventCount += 1;
  }

  markAborted(reason: AbortFrameReason = 'scheduler_paused'): void {
    if (reason === 'page_hidden') this.pendingCrossedHidden = true;
    else this.pendingCrossedPaused = true;
  }

  clearPendingAndAnchor(): void {
    this.lastRenderedFrameTimestampMs = null;
    this.pendingCrossedHidden = false;
    this.pendingCrossedPaused = false;
    this.pendingCrossedThrottled = false;
  }

  resetAll(): void {
    this.clearPendingAndAnchor();
    this.allRawIntervalCount = 0;
    this.allLongStallCount = 0;
    this.hiddenIntervalCount = 0;
    this.droppedIntervalCount = 0;
    this.throttledIntervalCount = 0;
    this.rawFrameIntervalCount = 0;
    this.activeLongStallCount = 0;
    this.notifyHiddenPeriodCount = 0;
    this.notifySchedulerPausedCount = 0;
    this.notifyPacerThrottledCount = 0;
    this.abortMeasuredFrameTotal = 0;
    this.abortMeasuredFrameByReason = {
      scheduler_paused: 0,
      page_hidden: 0,
      context_lost: 0,
      render_error: 0,
    };
    this.contextLostEventCount = 0;
    this.counterEpoch += 1;
  }

  completeFrame(
    nowMs: number,
    rawActiveRing: FloatRingBuffer,
    boundedRing: FloatRingBuffer
  ): IntervalClassificationResult {
    const prev = this.lastRenderedFrameTimestampMs;
    let rawFrameIntervalMs: number | null = null;
    let boundedFrameIntervalMs: number | null = null;
    let activeRenderExclusionReason: ActiveRenderExclusionReason = null;

    if (prev === null) {
      activeRenderExclusionReason = 'first_frame_no_prev';
    } else {
      const dt = nowMs - prev;
      if (!Number.isFinite(dt) || dt <= 0) {
        activeRenderExclusionReason = 'non_positive_dt';
      } else {
        this.allRawIntervalCount += 1;
        if (dt > MAX_BOUNDED_FRAME_INTERVAL_MS) this.allLongStallCount += 1;
        if (this.pendingCrossedHidden) {
          activeRenderExclusionReason = 'page_hidden';
          this.hiddenIntervalCount += 1;
        } else if (this.pendingCrossedPaused) {
          activeRenderExclusionReason = 'scheduler_paused';
          this.droppedIntervalCount += 1;
        } else if (this.pendingCrossedThrottled) {
          activeRenderExclusionReason = 'intentional_throttle';
          this.throttledIntervalCount += 1;
        } else {
          activeRenderExclusionReason = null;
          this.rawFrameIntervalCount += 1;
          rawFrameIntervalMs = dt;
          rawActiveRing.push(dt);
          if (dt > MAX_BOUNDED_FRAME_INTERVAL_MS) this.activeLongStallCount += 1;
          if (dt > 0.5 && dt <= MAX_BOUNDED_FRAME_INTERVAL_MS) {
            boundedFrameIntervalMs = dt;
            boundedRing.push(dt);
          }
        }
      }
    }

    this.lastRenderedFrameTimestampMs = nowMs;
    this.pendingCrossedHidden = false;
    this.pendingCrossedPaused = false;
    this.pendingCrossedThrottled = false;

    return {
      rawFrameIntervalMs,
      boundedFrameIntervalMs,
      activeRenderExclusionReason,
      nextLastRenderedTimestampMs: nowMs,
    };
  }

  getCounters() {
    return {
      allRawIntervalCount: this.allRawIntervalCount,
      allLongStallCount: this.allLongStallCount,
      hiddenIntervalCount: this.hiddenIntervalCount,
      droppedIntervalCount: this.droppedIntervalCount,
      throttledIntervalCount: this.throttledIntervalCount,
      rawFrameIntervalCount: this.rawFrameIntervalCount,
      activeLongStallCount: this.activeLongStallCount,
    };
  }

  getDiagnosticCounters(): RuntimeProfilerDiagnosticCounters {
    return {
      counterEpoch: this.counterEpoch,
      notifyHiddenPeriodCount: this.notifyHiddenPeriodCount,
      notifySchedulerPausedCount: this.notifySchedulerPausedCount,
      notifyPacerThrottledCount: this.notifyPacerThrottledCount,
      abortMeasuredFrameTotal: this.abortMeasuredFrameTotal,
      abortMeasuredFrameByReason: { ...this.abortMeasuredFrameByReason },
      contextLostEventCount: this.contextLostEventCount,
    };
  }
}

export function fanOutGpuQueryObserver(
  primary: RuntimeProfilerSampleObservers | null,
  additive: ReadonlySet<RuntimeProfilerSampleObservers>
): ((event: ProfilerGpuQueryResolvedEvent) => void) | undefined {
  if (!primary?.onGpuQueryResolved && additive.size === 0) return undefined;
  return (event: ProfilerGpuQueryResolvedEvent) => {
    primary?.onGpuQueryResolved?.(event);
    for (const obs of additive) {
      obs.onGpuQueryResolved?.(event);
    }
  };
}

export function emitDisjointQueryEvents(
  affected: ReadonlyArray<{ mode: 'frame' | 'pass_diagnostic'; label: string | null; issuedAtMs: number }>,
  resolvedAtMs: number,
  observer: RuntimeProfilerSampleObservers['onGpuQueryResolved'] | undefined
): void {
  if (!observer) return;
  for (const item of affected) {
    observer({
      mode: item.mode,
      passLabel: item.label,
      issuedAtMs: item.issuedAtMs,
      resolvedAtMs,
      durationMs: null,
      valid: false,
      invalidReason: 'disjoint',
    });
  }
}

export function dispatchResolvedGpuQuery(params: {
  head: { mode: 'frame' | 'pass_diagnostic'; label: string | null; issuedAtMs: number };
  ns: number;
  resolvedAtMs: number;
  currentMode: 'frame' | 'pass_diagnostic';
  onValidPass: (label: string, ms: number) => void;
  onValidFrame: (ms: number) => void;
  observer: RuntimeProfilerSampleObservers['onGpuQueryResolved'] | undefined;
}): void {
  const { head, ns, resolvedAtMs, currentMode, onValidPass, onValidFrame, observer } = params;
  if (!Number.isFinite(ns) || ns < 0) {
    observer?.({ mode: head.mode, passLabel: head.label, issuedAtMs: head.issuedAtMs, resolvedAtMs, durationMs: null, valid: false, invalidReason: 'invalid_result' });
    return;
  }
  const ms = ns / 1_000_000;
  if (head.mode === 'pass_diagnostic' && head.label !== null) {
    if (currentMode === 'pass_diagnostic') onValidPass(head.label, ms);
    observer?.({ mode: 'pass_diagnostic', passLabel: head.label, issuedAtMs: head.issuedAtMs, resolvedAtMs, durationMs: ms, valid: true });
  } else if (head.mode === 'frame') {
    if (currentMode === 'frame') onValidFrame(ms);
    observer?.({ mode: 'frame', passLabel: null, issuedAtMs: head.issuedAtMs, resolvedAtMs, durationMs: ms, valid: true });
  }
}
