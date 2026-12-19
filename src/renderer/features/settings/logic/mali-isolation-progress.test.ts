import { describe, expect, it } from 'vitest';
import {
  computeMaliProgressEstimate,
  formatDiagDuration,
} from './mali-isolation-progress';

describe('mali-isolation-progress', () => {
  it('computes Stage 1 progress and fallback ETA before first completed step', () => {
    const res = computeMaliProgressEstimate({
      stageNumber: 1,
      completedSteps: 0,
      totalStepsPlanned: 23,
      elapsedMs: 0,
      perStepFallbackMs: 4500,
    });
    expect(res.progressPercent).toBe(2);
    expect(res.estimatedRemainingMs).toBe(23 * 4500);
  });

  it('computes Stage 1 monotonic progress and measured ETA from completed steps', () => {
    const res = computeMaliProgressEstimate({
      stageNumber: 1,
      completedSteps: 10,
      totalStepsPlanned: 23,
      elapsedMs: 50000,
      perStepFallbackMs: 4500,
    });
    expect(res.progressPercent).toBe(Math.round((10 / 23) * 82));
    // avg = 5000 ms/step * 13 remaining = 65000 ms
    expect(res.estimatedRemainingMs).toBe(65000);
  });

  it('maps Stage 2 confirmatory steps into 82..96% without overflowing', () => {
    const start = computeMaliProgressEstimate({
      stageNumber: 2,
      completedSteps: 23,
      totalStepsPlanned: 30,
      elapsedMs: 115000,
      perStepFallbackMs: 4500,
      stage1StepCount: 23,
    });
    expect(start.progressPercent).toBe(82);
    expect(start.estimatedRemainingMs).toBe(35000);

    const end = computeMaliProgressEstimate({
      stageNumber: 2,
      completedSteps: 30,
      totalStepsPlanned: 30,
      elapsedMs: 150000,
      perStepFallbackMs: 4500,
      stage1StepCount: 23,
    });
    expect(end.progressPercent).toBe(96);
    expect(end.estimatedRemainingMs).toBe(0);
  });

  it('formats durations cleanly as M:SS or H:MM:SS', () => {
    expect(formatDiagDuration(null)).toBe('—');
    expect(formatDiagDuration(0)).toBe('0:00');
    expect(formatDiagDuration(8400)).toBe('0:08');
    expect(formatDiagDuration(105000)).toBe('1:45');
    expect(formatDiagDuration(3725000)).toBe('1:02:05');
  });
});
