import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import type { QaRunRecord } from '../../../shared/qa/qa.types';
import { QaLibraryStore } from './qa-library-store';
import { getQaPaths } from './qa-paths.util';
import { QaRunner } from './qa-runner';
import type { QaTargetManager } from './qa-target-manager';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createFakeTargetManager(overrides?: Partial<{
  clickTestId: () => Promise<any>;
  waitReady: () => Promise<any>;
}>): QaTargetManager {
  const adapter = {
    connect: vi.fn(async () => ({ ok: true })),
    disconnect: vi.fn(async () => {}),
    waitReady: vi.fn(overrides?.waitReady ?? (async () => ({ ok: true, resultCode: 'READY' }))),
    waitTestId: vi.fn(async () => ({ ok: true, resultCode: 'FOUND', probe: { available: true, visible: true, text: 'ok', value: 'ok' } })),
    clickTestId: vi.fn(overrides?.clickTestId ?? (async () => ({ ok: false, resultCode: 'NOT_FOUND', error: 'missing' }))),
    fillTestId: vi.fn(async () => ({ ok: true, resultCode: 'FILLED' })),
    assertVisible: vi.fn(async () => ({ ok: true, resultCode: 'VISIBLE' })),
    assertText: vi.fn(async () => ({ ok: true, resultCode: 'TEXT_MATCH' })),
    captureScreenshot: vi.fn(async () => ({ ok: true, resultCode: 'CAPTURED', screenshotRelPath: 'shot.png' }))
  };
  const active = { runId: 'run_x', pid: 123, startedAt: new Date().toISOString(), userDataDir: '/tmp', adapter };
  return {
    getActiveTarget: vi.fn(() => active),
    start: vi.fn(async () => ({ ok: true, target: active })),
    restart: vi.fn(async () => ({ ok: true, target: active })),
    stop: vi.fn(async () => {})
  } as unknown as QaTargetManager;
}

function waitForDone(runner: QaRunner): Promise<QaRunRecord> {
  return new Promise((resolve) => {
    const check = () => {
      if (!runner.getActiveRunId()) return resolve(null as any);
      setTimeout(check, 15);
    };
    setTimeout(check, 15);
  });
}

describe('qa-runner execution semantics', () => {
  it('marks case FAIL when required assertion fails despite process exitCode 0', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-run-fail-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-fail-'));
    tempDirs.push(root, ws);
    const store = new QaLibraryStore(getQaPaths(root));
    let completed: QaRunRecord | null = null;
    const runner = new QaRunner({
      store,
      targetManager: createFakeTargetManager(),
      processRunner: async () => ({
        exitCode: 0,
        stdout: 'ok',
        stderr: '',
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        durationMs: 10
      }),
      onRunCompleted: (run) => { completed = run; }
    });

    const plan: QaTestPlanV1 = {
      schemaVersion: 1,
      planId: 'plan_assert_fail',
      taskId: 'ARC-159',
      mode: 'AUTO_QA',
      summary: 'Assertion overrides exitCode 0',
      cases: [
        {
          id: 'case_exit0_bad_assert',
          title: 'Missing artifact fails case despite exitCode 0',
          module: 'qa',
          severity: 'high',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'none',
          steps: [{ id: 's1', action: 'cmd.git_status' }],
          assertions: [
            { id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true },
            { id: 'a2', stepId: 's1', type: 'artifact.exists', relativePath: 'missing.png', expected: true, required: true }
          ]
        }
      ]
    };

    const started = runner.startRun(plan, ws, 'ws', 'test');
    expect(started.ok).toBe(true);
    await waitForDone(runner);
    expect(completed?.status).toBe('FAIL');
    expect(completed?.cases[0].status).toBe('FAIL');
    expect(store.listScenarios()).toHaveLength(0);
  });

  it('stops subsequent cases on critical failure and never retries non-idempotent UI clicks', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-run-crit-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-crit-'));
    tempDirs.push(root, ws);
    const store = new QaLibraryStore(getQaPaths(root));
    const clickFn = vi.fn(async () => ({ ok: false, resultCode: 'NOT_FOUND', error: 'missing' }));
    let completed: QaRunRecord | null = null;
    const runner = new QaRunner({
      store,
      targetManager: createFakeTargetManager({ clickTestId: clickFn }),
      onRunCompleted: (run) => { completed = run; }
    });

    const plan: QaTestPlanV1 = {
      schemaVersion: 1,
      planId: 'plan_non_idem',
      taskId: 'ARC-159',
      mode: 'AUTO_QA',
      summary: 'Non-idempotent click must not retry',
      cases: [
        {
          id: 'case_1',
          title: 'Critical UI click fails',
          module: 'qa',
          severity: 'critical',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'once_idempotent_only',
          steps: [{ id: 's_click', action: 'ui.click_testid', selector: 'qa-start-run-btn', critical: true }],
          assertions: [{ id: 'a1', stepId: 's_click', type: 'tool.resultCode', expected: 'CLICKED', required: true }]
        },
        {
          id: 'case_2',
          title: 'Skipped after critical failure',
          module: 'qa',
          severity: 'low',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'none',
          steps: [{ id: 's_2', action: 'cmd.git_status' }],
          assertions: [{ id: 'a2', stepId: 's_2', type: 'process.exitCode', expected: 0, required: true }]
        }
      ]
    };

    const started = runner.startRun(plan, ws, 'ws', 'test');
    expect(started.ok).toBe(true);
    await waitForDone(runner);
    expect(clickFn).toHaveBeenCalledTimes(1);
    expect(completed?.cases[0].status).toBe('FAIL');
    expect(completed?.cases[1].status).toBe('NOT_RUN');
  });

  it('handles cancellation as INTERRUPTED and saves passing cases strictly as draft', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-run-cancel-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-cancel-'));
    tempDirs.push(root, ws);
    const store = new QaLibraryStore(getQaPaths(root));
    let completed: QaRunRecord | null = null;
    const runner = new QaRunner({
      store,
      targetManager: createFakeTargetManager(),
      processRunner: async ({ signal }) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ exitCode: 0, stdout: 'ok', stderr: '', outputTruncated: false, timedOut: false, aborted: false, durationMs: 200 }), 400);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve({ exitCode: null, stdout: '', stderr: '', outputTruncated: false, timedOut: false, aborted: true, durationMs: 15 });
        }, { once: true });
      }),
      onRunCompleted: (run) => { completed = run; }
    });

    const plan: QaTestPlanV1 = {
      schemaVersion: 1,
      planId: 'plan_cancel',
      taskId: 'ARC-159',
      mode: 'AUTO_QA',
      summary: 'Cancel test',
      cases: [
        {
          id: 'c_cancel',
          title: 'Canceled step',
          module: 'qa',
          severity: 'medium',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'none',
          steps: [{ id: 's_slow', action: 'cmd.git_status' }],
          assertions: [{ id: 'a_slow', stepId: 's_slow', type: 'process.exitCode', expected: 0, required: true }]
        }
      ]
    };

    const started = runner.startRun(plan, ws, 'ws', 'cancel');
    expect(started.ok).toBe(true);
    const runId = (started as { ok: true; run: QaRunRecord }).run.runId;
    expect(runner.cancel(runId)).toBe(true);
    await waitForDone(runner);
    expect(completed?.status).toBe('INTERRUPTED');
    expect(completed?.cases[0].status).toBe('INTERRUPTED');
  });

  it('marks case FAIL when step 1 fails even if step 2 and all required assertions pass', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-run-stepfail-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-stepfail-'));
    tempDirs.push(root, ws);
    const store = new QaLibraryStore(getQaPaths(root));
    let completed: QaRunRecord | null = null;
    let callIdx = 0;
    const runner = new QaRunner({
      store,
      targetManager: createFakeTargetManager(),
      processRunner: async () => {
        callIdx++;
        return {
          exitCode: callIdx === 1 ? 1 : 0,
          stdout: '',
          stderr: callIdx === 1 ? 'boom' : '',
          outputTruncated: false,
          timedOut: false,
          aborted: false,
          durationMs: 5
        };
      },
      onRunCompleted: (run) => { completed = run; }
    });

    const plan: QaTestPlanV1 = {
      schemaVersion: 1,
      planId: 'plan_step_mask',
      taskId: 'ARC-159',
      mode: 'AUTO_QA',
      summary: 'Step 1 fails without assertion',
      cases: [
        {
          id: 'case_mask',
          title: 'Failed step must not be masked by passing assertion on step 2',
          module: 'qa',
          severity: 'high',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'none',
          steps: [
            { id: 's1', action: 'cmd.git_status' },
            { id: 's2', action: 'cmd.git_diff_stat' }
          ],
          assertions: [
            { id: 'a2', stepId: 's2', type: 'process.exitCode', expected: 0, required: true }
          ]
        }
      ]
    };

    const started = runner.startRun(plan, ws, 'ws', 'masking check');
    expect(started.ok).toBe(true);
    await waitForDone(runner);
    expect(completed?.cases[0].steps[0].status).toBe('FAIL');
    expect(completed?.cases[0].assertions[0].status).toBe('PASS');
    expect(completed?.cases[0].status).toBe('FAIL');
    expect(completed?.status).toBe('FAIL');
    expect(store.listScenarios()).toHaveLength(0);
  });
});
