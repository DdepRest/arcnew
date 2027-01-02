import { describe, expect, it } from 'vitest';
import type { QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import type { QaMode } from '../../../shared/qa/qa.types';
import { buildPlannerSystemPrompt, extractJsonObject, generateQaTestPlan } from './qa-ai-planner';

const BASE_CONTEXT = {
  workspaceName: 'arc-repo',
  isGitRepo: true,
  fileList: ['src/main/services/qa/qa-ai-planner.ts', 'src/main/services/qa/qa-core.test.ts'],
  testIds: ['qa-workspace-view', 'qa-generate-plan-btn'],
  snippets: []
};

function makeValidPlan(overrides?: Partial<QaTestPlanV1>): QaTestPlanV1 {
  return {
    schemaVersion: 1,
    planId: 'plan_abc123',
    taskId: 'ARC-159',
    mode: 'AUTO_QA',
    summary: 'Проверка контракта QA Plan.',
    cases: [
      {
        id: 'case_1',
        title: 'Проверка типов',
        module: 'qa-planner',
        severity: 'high',
        preconditions: ['Зависимости установлены'],
        timeoutMs: 60_000,
        retryPolicy: 'none',
        steps: [
          {
            id: 'step_1',
            action: 'cmd.lint_standard',
            timeoutMs: 60_000,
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
    ],
    ...overrides
  };
}

function mockAi(text: string) {
  return async () => ({
    ok: true,
    value: { text, providerId: 'mock-provider', model: 'mock-model' }
  });
}

describe('qa-ai-planner contract and identity validation', () => {
  it('documents complete QaTestPlanV1 schema, all modes, constraints, and a valid JSON example in system prompt', () => {
    const prompt = buildPlannerSystemPrompt();
    for (const mode of ['AUTO_QA', 'FULL_REGRESSION', 'EXPLORE']) {
      expect(prompt).toContain(mode);
    }
    for (const key of ['schemaVersion', 'planId', 'taskId', 'mode', 'summary', 'cases', 'preconditions', 'retryPolicy', 'severity', 'timeoutMs', 'steps', 'assertions']) {
      expect(prompt).toContain(key);
    }
    expect(prompt).toContain('no extra keys');
    expect(prompt).toContain('^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');

    const exampleLine = prompt.split('\n').find((line) => line.startsWith('Valid JSON structure example:'));
    expect(exampleLine).toBeTruthy();
    const jsonText = extractJsonObject(exampleLine!);
    expect(jsonText).toBeTruthy();
    const validation = validateQaTestPlan(JSON.parse(jsonText!));
    expect(validation.ok).toBe(true);
  });

  it.each<QaMode>(['AUTO_QA', 'EXPLORE', 'FULL_REGRESSION'])('accepts a valid %s plan', async (mode) => {
    const plan = makeValidPlan({ mode });
    const res = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Check plan generation',
      mode,
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(plan))
    });
    expect(res.ok).toBe(true);
    expect(res.value).toEqual(plan);
  });

  it('accepts a plan when generated taskId matches trimmed params.taskId', async () => {
    const plan = makeValidPlan({ taskId: 'ARC-159' });
    let capturedUserPrompt = '';
    const res = await generateQaTestPlan({
      taskId: '  ARC-159  ',
      description: 'Trim test',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: async (opts) => {
        capturedUserPrompt = opts.userPrompt;
        return { ok: true, value: { text: JSON.stringify(plan), providerId: 'mock', model: 'mock' } };
      }
    });
    expect(JSON.parse(capturedUserPrompt).taskId).toBe('ARC-159');
    expect(res.ok).toBe(true);
    expect(res.value?.taskId).toBe('ARC-159');
  });

  it('rejects invalid mode', async () => {
    const bad = { ...makeValidPlan(), mode: 'auto' };
    const res = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Invalid mode',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(bad))
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('INVALID_PLAN');
    expect(res.message).toContain('$.mode: INVALID_MODE');
  });

  it('rejects invalid summary (missing and too long)', async () => {
    const missing = makeValidPlan() as unknown as Record<string, unknown>;
    delete missing.summary;
    const resMissing = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Missing summary',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(missing))
    });
    expect(resMissing.ok).toBe(false);
    expect(resMissing.error).toBe('INVALID_PLAN');
    expect(resMissing.message).toContain('$.summary: INVALID_SUMMARY');

    const tooLong = makeValidPlan({ summary: 'a'.repeat(601) });
    const resLong = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Long summary',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(tooLong))
    });
    expect(resLong.ok).toBe(false);
    expect(resLong.message).toContain('$.summary: INVALID_SUMMARY');
  });

  it('rejects unknown fields at root and case levels', async () => {
    const plan = makeValidPlan();
    const withExtra = {
      ...plan,
      extraRoot: true,
      cases: [{ ...plan.cases[0], extraCase: 'nope' }]
    };
    const res = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Unknown fields',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(withExtra))
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('INVALID_PLAN');
    expect(res.message).toContain('$.extraRoot: UNKNOWN_FIELD');
    expect(res.message).toContain('$.cases[0].extraCase: UNKNOWN_FIELD');
  });

  it('rejects invalid case IDs', async () => {
    for (const badId of ['case with space', 'кейс_1', 'case:1', '']) {
      const plan = makeValidPlan();
      plan.cases[0] = { ...plan.cases[0], id: badId };
      const res = await generateQaTestPlan({
        taskId: 'ARC-159',
        description: 'Invalid case id',
        mode: 'AUTO_QA',
        workspaceContext: BASE_CONTEXT,
        aiClientOverride: mockAi(JSON.stringify(plan))
      });
      expect(res.ok).toBe(false);
      expect(res.error).toBe('INVALID_PLAN');
      expect(res.message).toContain('$.cases[0].id: INVALID_CASE_ID');
    }
  });

  it('rejects mode mismatch without overwriting generated value', async () => {
    const plan = makeValidPlan({ mode: 'EXPLORE' });
    const res = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Mode mismatch',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(plan))
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('INVALID_PLAN');
    expect(res.value).toBeUndefined();
    expect(res.message).toContain('mode');
    expect(res.message).toContain('EXPLORE');
    expect(res.message).toContain('AUTO_QA');
  });

  it('rejects taskId mismatch without overwriting generated value', async () => {
    const plan = makeValidPlan({ taskId: 'ARC-999' });
    const res = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'TaskId mismatch',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi(JSON.stringify(plan))
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('INVALID_PLAN');
    expect(res.value).toBeUndefined();
    expect(res.message).toContain('taskId');
    expect(res.message).toContain('ARC-999');
    expect(res.message).toContain('ARC-159');
  });

  it('rejects non-JSON text, broken JSON, and preserves AI provider errors', async () => {
    const noJson = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'No json',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi('Sorry, cannot help with that.')
    });
    expect(noJson.ok).toBe(false);
    expect(noJson.error).toBe('QA_AI_INVALID_JSON');

    const badJson = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Broken json',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: mockAi('```json\n{"schemaVersion": 1,\n```')
    });
    expect(badJson.ok).toBe(false);
    expect(badJson.error).toBe('QA_AI_INVALID_JSON');

    const providerFail = await generateQaTestPlan({
      taskId: 'ARC-159',
      description: 'Provider fail',
      mode: 'AUTO_QA',
      workspaceContext: BASE_CONTEXT,
      aiClientOverride: async () => ({ ok: false, error: 'QA_AI_NO_PROVIDER', message: 'no provider' })
    });
    expect(providerFail.ok).toBe(false);
    expect(providerFail.error).toBe('QA_AI_NO_PROVIDER');
  });
});
