import { describe, expect, it } from 'vitest';
import { evaluateQaCaseStatus, type QaAssertion } from './qa-assertion';
import { validateQaTestPlan } from './qa-plan.validator';
import { decodeQaFrame, encodeQaFrame, QA_MAX_FRAME_BYTES, QA_PROTOCOL_VERSION } from './qa-protocol';

function validPlan(): any {
  return {
    schemaVersion: 1,
    planId: 'plan_001',
    taskId: 'ARC-159',
    mode: 'AUTO_QA',
    summary: 'Validate QA workspace and unit tests',
    cases: [
      {
        id: 'case_1',
        title: 'Run targeted unit test',
        module: 'qa',
        severity: 'high',
        preconditions: [],
        timeoutMs: 30_000,
        retryPolicy: 'once_idempotent_only',
        steps: [
          {
            id: 'step_1',
            action: 'cmd.vitest_targeted',
            testFiles: ['src/shared/qa/qa-plan.test.ts'],
            critical: true
          }
        ],
        assertions: [
          {
            id: 'assert_1',
            stepId: 'step_1',
            type: 'process.exitCode',
            expected: 0,
            required: true
          }
        ]
      }
    ]
  };
}

describe('qa-plan.validator', () => {
  it('accepts a valid declarative plan', () => {
    const res = validateQaTestPlan(validPlan());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.plan.cases).toHaveLength(1);
  });

  it('rejects unknown fields, forbidden code patterns, and invalid selectors', () => {
    const bad = validPlan() as any;
    bad.extra = true;
    bad.summary = 'eval("bad")';
    bad.cases[0].steps.push({ id: 'step_2', action: 'ui.click_testid', selector: 'div > button' });
    const res = validateQaTestPlan(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const codes = res.errors.map((e) => e.code);
      expect(codes).toContain('UNKNOWN_FIELD');
      expect(codes).toContain('FORBIDDEN_CODE');
      expect(codes).toContain('INVALID_SELECTOR');
    }
  });

  it('rejects cross-case stepId assertion references and empty required assertions', () => {
    const plan = validPlan();
    plan.cases.push({
      id: 'case_2',
      title: 'Second case',
      module: 'qa',
      severity: 'low',
      preconditions: [],
      timeoutMs: 10_000,
      retryPolicy: 'none',
      steps: [{ id: 'step_b', action: 'cmd.git_status' }],
      assertions: [{ id: 'assert_2', stepId: 'step_1', type: 'process.exitCode', expected: 0, required: false }]
    });
    const res = validateQaTestPlan(plan);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const codes = res.errors.map((e) => e.code);
      expect(codes).toContain('UNKNOWN_ASSERTION_STEP_REF');
      expect(codes).toContain('EMPTY_REQUIRED_ASSERTIONS');
    }
  });

  it('forces retryPolicy to none when a case includes non-idempotent UI actions', () => {
    const plan = validPlan();
    plan.cases[0].steps.push({ id: 'step_click', action: 'ui.click_testid', selector: 'qa-start-run-btn' });
    const res = validateQaTestPlan(plan);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.plan.cases[0].retryPolicy).toBe('none');
  });
});

describe('evaluateQaCaseStatus priority order', () => {
  const assertions: QaAssertion[] = [
    { id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true },
    { id: 'a2', stepId: 's2', type: 'tool.resultCode', expected: 'OK', required: true }
  ];

  it('prioritizes FAIL > INTERRUPTED > BLOCKED > NOT_RUN/missing > PASS', () => {
    expect(evaluateQaCaseStatus(assertions, [
      { assertionId: 'a1', type: 'process.exitCode', stepId: 's1', required: true, expected: 0, actual: 1, status: 'FAIL' },
      { assertionId: 'a2', type: 'tool.resultCode', stepId: 's2', required: true, expected: 'OK', actual: null, status: 'BLOCKED' }
    ], { interrupted: true })).toBe('FAIL');

    expect(evaluateQaCaseStatus(assertions, [
      { assertionId: 'a1', type: 'process.exitCode', stepId: 's1', required: true, expected: 0, actual: null, status: 'BLOCKED' }
    ], { interrupted: true })).toBe('INTERRUPTED');

    expect(evaluateQaCaseStatus(assertions, [
      { assertionId: 'a1', type: 'process.exitCode', stepId: 's1', required: true, expected: 0, actual: null, status: 'BLOCKED' },
      { assertionId: 'a2', type: 'tool.resultCode', stepId: 's2', required: true, expected: 'OK', actual: 'OK', status: 'PASS' }
    ])).toBe('BLOCKED');

    expect(evaluateQaCaseStatus(assertions, [
      { assertionId: 'a1', type: 'process.exitCode', stepId: 's1', required: true, expected: 0, actual: 0, status: 'PASS' }
    ])).toBe('NOT_RUN');

    expect(evaluateQaCaseStatus(assertions, [
      { assertionId: 'a1', type: 'process.exitCode', stepId: 's1', required: true, expected: 0, actual: 0, status: 'PASS' },
      { assertionId: 'a2', type: 'tool.resultCode', stepId: 's2', required: true, expected: 'OK', actual: 'OK', status: 'PASS' }
    ])).toBe('PASS');
  });

  it('returns NOT_RUN when there are zero required assertions', () => {
    expect(evaluateQaCaseStatus([], [])).toBe('NOT_RUN');
  });
});

describe('qa-protocol frame encoding and limits', () => {
  it('encodes/decodes valid frames and rejects oversized frames', () => {
    const ok = encodeQaFrame({
      version: QA_PROTOCOL_VERSION,
      type: 'request',
      id: 'req-1',
      correlationId: 'corr-1',
      method: 'host.ping',
      ts: new Date().toISOString()
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      const dec = decodeQaFrame(ok.data.trim());
      expect(dec.ok).toBe(true);
    }

    const huge = 'x'.repeat(QA_MAX_FRAME_BYTES + 10);
    expect(decodeQaFrame(huge)).toEqual({ ok: false, error: 'MESSAGE_TOO_LARGE' });
  });
});
