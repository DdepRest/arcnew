import type { AdaptiveSampleDecision } from './reactor-adaptive-headroom';
import type { BottleneckClass } from './reactor-bottleneck-classifier';
import type {
  AdaptiveTelemetryObserver,
  AdaptiveTelemetryObserverEvent,
} from './reactor-quality-manager.types';

export interface AdaptiveTelemetryTransitionContext {
  prevStep: number;
  nextStep: number;
  prevHeadroomConfirmed: boolean;
  decision: AdaptiveSampleDecision;
  bottleneck: BottleneckClass;
}

export function buildAdaptiveTelemetryEvents(
  context: AdaptiveTelemetryTransitionContext
): AdaptiveTelemetryObserverEvent[] {
  const { prevStep, nextStep, prevHeadroomConfirmed, decision, bottleneck } = context;
  const events: AdaptiveTelemetryObserverEvent[] = [];

  if (!prevHeadroomConfirmed && decision.headroomConfirmed) {
    events.push({
      kind: 'headroom_confirmed',
      fromStep: prevStep,
      toStep: nextStep,
      bottleneck,
      headroomConfirmed: true,
      headroomStreak: decision.headroomStreak,
    });
  } else if (prevHeadroomConfirmed && !decision.headroomConfirmed) {
    events.push({
      kind: 'headroom_lost',
      fromStep: prevStep,
      toStep: nextStep,
      bottleneck,
      headroomConfirmed: false,
      headroomStreak: decision.headroomStreak,
    });
  }

  if (decision.action === 'degrade') {
    events.push({
      kind: 'step_degraded',
      fromStep: prevStep,
      toStep: nextStep,
      bottleneck,
      headroomConfirmed: decision.headroomConfirmed,
      preResetLowFpsStreak: decision.preResetLowFpsStreak,
    });
  } else if (decision.action === 'recover') {
    events.push({
      kind: 'step_recovered',
      fromStep: prevStep,
      toStep: nextStep,
      bottleneck,
      headroomConfirmed: decision.headroomConfirmed,
      preResetHighFpsStreak: decision.preResetHighFpsStreak,
      timerlessRecoveryEligible: decision.timerlessRecoveryEligible,
    });
  }

  return events;
}

/**
 * Emits each adaptive telemetry event inside its own try/catch so a failing
 * diagnostic callback cannot block subsequent events or disrupt adaptation.
 */
export function emitAdaptiveTelemetryEvents(
  observer: AdaptiveTelemetryObserver | null,
  context: AdaptiveTelemetryTransitionContext
): void {
  if (!observer) return;
  let events: AdaptiveTelemetryObserverEvent[];
  try {
    events = buildAdaptiveTelemetryEvents(context);
  } catch {
    return;
  }
  for (const event of events) {
    try {
      observer(event);
    } catch {
      // Isolated: callback exceptions are intentionally swallowed and not logged.
    }
  }
}
