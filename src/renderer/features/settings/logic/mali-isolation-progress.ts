export interface MaliProgressEstimateInput {
  stageNumber: 1 | 2;
  completedSteps: number;
  totalStepsPlanned: number;
  elapsedMs: number;
  perStepFallbackMs: number;
  stage1StepCount?: number;
}

export interface MaliProgressEstimate {
  progressPercent: number;
  estimatedRemainingMs: number | null;
}

/**
 * Computes monotonic progress percent and remaining-time estimate for the
 * two-stage Mali OFAT bottleneck isolation diagnostic.
 */
export function computeMaliProgressEstimate(
  input: MaliProgressEstimateInput
): MaliProgressEstimate {
  const total = Math.max(1, input.totalStepsPlanned);
  const completed = Math.max(0, Math.min(total, input.completedSteps));
  const elapsed = Math.max(0, Number.isFinite(input.elapsedMs) ? input.elapsedMs : 0);
  const fallbackPerStep = Math.max(1000, input.perStepFallbackMs);

  let progressPercent: number;
  if (input.stageNumber === 1) {
    progressPercent = Math.min(82, Math.max(2, Math.round((completed / total) * 82)));
  } else {
    const s1 = Math.max(0, Math.min(total - 1, input.stage1StepCount ?? 0));
    const s2Total = Math.max(1, total - s1);
    const s2Done = Math.max(0, Math.min(s2Total, completed - s1));
    progressPercent = Math.min(96, Math.max(82, 82 + Math.round((s2Done / s2Total) * 14)));
  }

  const remainingSteps = Math.max(0, total - completed);
  if (remainingSteps <= 0) {
    return { progressPercent, estimatedRemainingMs: 0 };
  }
  const avgStepMs = completed > 0 ? elapsed / completed : fallbackPerStep;
  return {
    progressPercent,
    estimatedRemainingMs: Math.round(avgStepMs * remainingSteps),
  };
}

/**
 * Formats a millisecond duration as M:SS (or H:MM:SS for >= 1 hour).
 */
export function formatDiagDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}
