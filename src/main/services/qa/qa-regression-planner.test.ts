import { describe, expect, it } from 'vitest';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import type { QaScenarioRecord } from '../../../shared/qa/qa.types';
import { buildFullRegressionPlan, MANDATORY_REGRESSION_COMMANDS } from './qa-regression-planner';

function makeScenario(overrides: Partial<QaScenarioRecord> & { scenarioId: string; caseDefinitionJson: string }): QaScenarioRecord {
  const now = new Date().toISOString();
  return {
    version: 1,
    status: 'approved',
    title: 'Scenario',
    module: 'qa',
    severity: 'high',
    taskIds: ['ARC-159'],
    sourcePlanId: 'plan_src',
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}

describe('qa-regression-planner', () => {
  it('assembles real approved scenarios matching changed files plus mandatory global checks, ignores drafts and invalid JSON', () => {
    const validMatching = makeScenario({
      scenarioId: 'sc_voice',
      module: 'voice',
      title: 'Voice smoke',
      caseDefinitionJson: JSON.stringify({
        id: 'dup_case',
        title: 'Voice unit check',
        module: 'voice',
        severity: 'high',
        preconditions: [],
        timeoutMs: 10_000,
        retryPolicy: 'none',
        steps: [{ id: 's1', action: 'cmd.vitest_targeted', testFiles: ['src/main/voice/voice.test.ts'] }],
        assertions: [{ id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true }]
      })
    });
    const validOther = makeScenario({
      scenarioId: 'sc_other',
      module: 'memory',
      title: 'Memory check',
      caseDefinitionJson: JSON.stringify({
        id: 'dup_case',
        title: 'Memory unit check',
        module: 'memory',
        severity: 'medium',
        preconditions: [],
        timeoutMs: 10_000,
        retryPolicy: 'none',
        steps: [{ id: 's1', action: 'cmd.git_status' }],
        assertions: [{ id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true }]
      })
    });
    const draftScenario = makeScenario({
      scenarioId: 'sc_draft',
      status: 'draft',
      module: 'voice',
      title: 'Draft voice',
      caseDefinitionJson: validMatching.caseDefinitionJson
    });
    const invalidScenario = makeScenario({
      scenarioId: 'sc_bad',
      module: 'voice',
      title: 'Broken JSON',
      caseDefinitionJson: '{"id":"x","steps":[{"id":"s1","action":"shell.exec"}],"assertions":[]}'
    });

    const res = buildFullRegressionPlan({
      taskId: 'ARC-159',
      description: 'Regression after voice update',
      approvedScenarios: [validMatching, validOther, draftScenario, invalidScenario],
      changedFiles: ['src/main/voice/voice-helper.ts']
    });

    expect(res.ok).toBe(true);
    if (!res.ok || !res.value) return;
    expect(validateQaTestPlan(res.value).ok).toBe(true);
    expect(res.value.mode).toBe('FULL_REGRESSION');
    expect(res.value.cases).toHaveLength(2);
    expect(res.value.cases[0].module).toBe('voice');
    const globalCase = res.value.cases[1];
    expect(globalCase.id).toBe('reg_global_checks');
    expect(globalCase.steps.map((s) => s.action)).toEqual([...MANDATORY_REGRESSION_COMMANDS]);
  });

  it('includes all valid approved scenarios with unique IDs when no scenario matches changed files', () => {
    const baseDef = (title: string) => JSON.stringify({
      id: 'same_id',
      title,
      module: 'core',
      severity: 'medium',
      preconditions: [],
      timeoutMs: 10_000,
      retryPolicy: 'none',
      steps: [{ id: 's1', action: 'cmd.git_status' }],
      assertions: [{ id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true }]
    });
    const res = buildFullRegressionPlan({
      taskId: 'ARC-159',
      description: 'General regression',
      approvedScenarios: [
        makeScenario({ scenarioId: 's1', title: 'One', caseDefinitionJson: baseDef('One') }),
        makeScenario({ scenarioId: 's2', title: 'Two', caseDefinitionJson: baseDef('Two') })
      ],
      changedFiles: ['README.md']
    });

    expect(res.ok).toBe(true);
    if (!res.ok || !res.value) return;
    expect(res.value.cases).toHaveLength(3);
    expect(validateQaTestPlan(res.value).ok).toBe(true);
  });
});
