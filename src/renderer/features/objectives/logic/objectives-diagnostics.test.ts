import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyRefreshFeedResult,
  canConfirmRollback,
  createEmptyEntropyState,
  createInFlightGuard,
  markRefreshFailure,
  normalizeEntropyState,
  requiresRollbackAcknowledgment,
  resolveArrayFeedStatus
} from './objectives-diagnostics';

describe('Objective diagnostics lifecycle & rollback disclosure (ARC-143)', () => {
  const diagnosticsSource = fs.readFileSync(
    path.resolve(__dirname, '../components/DiagnosticsSection.vue'),
    'utf-8'
  );
  const rollbackSource = fs.readFileSync(
    path.resolve(__dirname, '../components/ObjectiveRollbackDialog.vue'),
    'utf-8'
  );
  const viewSource = fs.readFileSync(
    path.resolve(__dirname, '../components/ObjectivesView.vue'),
    'utf-8'
  );

  it('starts with unavailable null entropy metrics instead of fabricated defaults', () => {
    const initial = createEmptyEntropyState();
    expect(initial.entropy).toBeNull();
    expect(initial.state).toBeNull();
    expect(initial.autoApprove).toBeNull();
    expect(initial.systemMode).toBeNull();
    expect(initial.coherenceIndex).toBeNull();
    expect(initial.coherenceData).toBeNull();
  });

  it('distinguishes real numeric 0 entropy from missing/invalid entropy', () => {
    const zero = normalizeEntropyState({ entropy: 0, state: 'QUIESCENT', autoApprove: false });
    expect(zero?.entropy).toBe(0);
    expect(zero?.state).toBe('QUIESCENT');
    expect(zero?.autoApprove).toBe(false);

    const missing = normalizeEntropyState({ entropy: Number.NaN, state: '  ' });
    expect(missing?.entropy).toBeNull();
    expect(missing?.state).toBeNull();
    expect(missing?.autoApprove).toBeNull();

    expect(normalizeEntropyState(null)).toBeNull();
    expect(diagnosticsSource).toContain('v-if="entropyValue !== null"');
    expect(diagnosticsSource).toContain('data-testid="entropy-unavailable"');
  });

  it('classifies array feeds explicitly into ready, empty, and error states', () => {
    expect(resolveArrayFeedStatus([{ id: '1' }])).toBe('ready');
    expect(resolveArrayFeedStatus([])).toBe('empty');
    expect(resolveArrayFeedStatus(null)).toBe('error');
    expect(resolveArrayFeedStatus(undefined)).toBe('error');
    expect(diagnosticsSource).toContain("coherenceStatus === 'loading'");
    expect(diagnosticsSource).toContain("coherenceStatus === 'error'");
    expect(diagnosticsSource).toContain('История когерентности пока пуста.');
    expect(diagnosticsSource).not.toContain('Сбор данных когерентности...');
  });

  it('prevents overlapping polling / retry requests via in-flight guard', async () => {
    const guard = createInFlightGuard();
    let release!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));

    const p1 = guard.run(task);
    const p2 = guard.run(task);
    expect(guard.isInFlight()).toBe(true);
    expect(task).toHaveBeenCalledTimes(1);
    expect(p1).toBe(p2);

    release();
    await p1;
    expect(guard.isInFlight()).toBe(false);

    const task2 = vi.fn(async () => {});
    await guard.run(task2);
    expect(task2).toHaveBeenCalledTimes(1);
  });

  it('gates destructive rollback confirmation behind explicit acknowledgment when preflight is unavailable', () => {
    expect(requiresRollbackAcknowledgment(undefined)).toBe(true);
    expect(requiresRollbackAcknowledgment(null)).toBe(true);
    expect(requiresRollbackAcknowledgment({ preflightStatus: 'unavailable' })).toBe(true);
    expect(requiresRollbackAcknowledgment({ preflightStatus: 'available' })).toBe(false);

    expect(canConfirmRollback({ preflightStatus: 'unavailable' }, false, false)).toBe(false);
    expect(canConfirmRollback({ preflightStatus: 'unavailable' }, true, false)).toBe(true);
    expect(canConfirmRollback({ preflightStatus: 'available' }, false, false)).toBe(true);
    expect(canConfirmRollback({ preflightStatus: 'available' }, true, true)).toBe(false);

    expect(rollbackSource).not.toContain('Файловые модификации будут восстановлены из теневых копий.');
    expect(rollbackSource).toContain('acknowledgedUnavailablePreflight');
    expect(rollbackSource).toContain(':disabled="!confirmAllowed"');
    expect(viewSource).toContain(':impactPreview="{ preflightStatus: \'unavailable\' }"');
  });

  it('transitions diagnostics from ready to error on refresh failure while preserving last known valid data', () => {
    const previousEntropy = normalizeEntropyState({ entropy: 0.31, state: 'NOMINAL', autoApprove: true })!;
    const afterFeedError = applyRefreshFeedResult('ready', previousEntropy, {
      status: 'error',
      error: 'RPC timeout',
      data: createEmptyEntropyState()
    });
    expect(afterFeedError.status).toBe('error');
    expect(afterFeedError.error).toBe('RPC timeout');
    expect(afterFeedError.data).toEqual(previousEntropy);

    const prevHistory = [{ id: 'c1', coherenceIndex: 0.82 }];
    const afterHistError = applyRefreshFeedResult('ready', prevHistory, {
      status: 'error',
      error: 'History unavailable',
      data: []
    });
    expect(afterHistError.status).toBe('error');
    expect(afterHistError.error).toBe('History unavailable');
    expect(afterHistError.data).toEqual(prevHistory);

    const emptyFeedError = applyRefreshFeedResult('idle', [], {
      status: 'error',
      error: 'Initial load failed',
      data: []
    });
    expect(emptyFeedError.status).toBe('error');
    expect(emptyFeedError.data).toEqual([]);

    expect(markRefreshFailure(new Error('DB locked'))).toEqual({
      status: 'error',
      error: 'DB locked'
    });
    expect(markRefreshFailure(null)).toEqual({
      status: 'error',
      error: 'Ошибка загрузки данных целей.'
    });

    const composableSource = fs.readFileSync(
      path.resolve(__dirname, '../composables/useObjectives.ts'),
      'utf-8'
    );
    expect(composableSource).toContain('applyRefreshFeedResult(');
    expect(composableSource).toContain('markRefreshFailure(e)');
    expect(composableSource).not.toContain("if (entropyStatus.value === 'loading')");
  });

  it('preserves populated entropy, coherence, and predictions data through 3 consecutive errors and recovers on the 4th refresh', () => {
    // Entropy sequence
    const initialEntropy = normalizeEntropyState({ entropy: 0.28, state: 'NOMINAL', autoApprove: true })!;
    const updatedEntropy = normalizeEntropyState({ entropy: 0.64, state: 'DEGRADED', autoApprove: false })!;
    let entState = applyRefreshFeedResult('idle', createEmptyEntropyState(), {
      status: 'ready',
      error: null,
      data: initialEntropy
    });
    expect(entState).toEqual({ status: 'ready', error: null, data: initialEntropy });

    for (let i = 1; i <= 3; i += 1) {
      entState = applyRefreshFeedResult(entState.status, entState.data, {
        status: 'error',
        error: `entropy error #${i}`,
        data: createEmptyEntropyState()
      });
      expect(entState.status).toBe('error');
      expect(entState.error).toBe(`entropy error #${i}`);
      expect(entState.data).toEqual(initialEntropy);
    }

    entState = applyRefreshFeedResult(entState.status, entState.data, {
      status: 'ready',
      error: null,
      data: updatedEntropy
    });
    expect(entState).toEqual({ status: 'ready', error: null, data: updatedEntropy });

    // Coherence sequence
    const initialHistory = [{ id: 'c1', coherenceIndex: 0.85 }];
    const updatedHistory = [{ id: 'c2', coherenceIndex: 0.91 }, { id: 'c3', coherenceIndex: 0.89 }];
    let histState = applyRefreshFeedResult('idle', [] as any[], {
      status: 'ready',
      error: null,
      data: initialHistory
    });
    for (let i = 1; i <= 3; i += 1) {
      histState = applyRefreshFeedResult(histState.status, histState.data, {
        status: 'error',
        error: `coherence error #${i}`,
        data: []
      });
      expect(histState.status).toBe('error');
      expect(histState.error).toBe(`coherence error #${i}`);
      expect(histState.data).toEqual(initialHistory);
    }
    histState = applyRefreshFeedResult(histState.status, histState.data, {
      status: 'ready',
      error: null,
      data: updatedHistory
    });
    expect(histState).toEqual({ status: 'ready', error: null, data: updatedHistory });

    // Predictions sequence
    const initialPreds = [{ id: 'p1', label: 'steady' }];
    const updatedPreds = [{ id: 'p2', label: 'spike' }];
    let predState = applyRefreshFeedResult('idle', [] as any[], {
      status: 'ready',
      error: null,
      data: initialPreds
    });
    for (let i = 1; i <= 3; i += 1) {
      predState = applyRefreshFeedResult(predState.status, predState.data, {
        status: 'error',
        error: `predictions error #${i}`,
        data: []
      });
      expect(predState.status).toBe('error');
      expect(predState.error).toBe(`predictions error #${i}`);
      expect(predState.data).toEqual(initialPreds);
    }
    predState = applyRefreshFeedResult(predState.status, predState.data, {
      status: 'ready',
      error: null,
      data: updatedPreds
    });
    expect(predState).toEqual({ status: 'ready', error: null, data: updatedPreds });

    // Genuine empty response stays distinct from error state
    const genuineEmpty = applyRefreshFeedResult(predState.status, predState.data, {
      status: 'empty',
      error: null,
      data: []
    });
    expect(genuineEmpty).toEqual({ status: 'empty', error: null, data: [] });

    const errorAfterEmpty = applyRefreshFeedResult(genuineEmpty.status, genuineEmpty.data, {
      status: 'error',
      error: 'feed down',
      data: []
    });
    expect(errorAfterEmpty).toEqual({ status: 'error', error: 'feed down', data: [] });
  });
});
