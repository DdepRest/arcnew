import * as crypto from 'crypto';
import type { QaAssertion } from '../../../shared/qa/qa-assertion';
import {
  QA_PLAN_LIMITS,
  QA_PLAN_SCHEMA_VERSION,
  type QaCommandAction,
  type QaTestCase,
  type QaTestPlanV1,
  type QaTestStep
} from '../../../shared/qa/qa-plan.schema';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import type { QaResult, QaScenarioRecord } from '../../../shared/qa/qa.types';

export const MANDATORY_REGRESSION_COMMANDS: readonly QaCommandAction[] = [
  'cmd.lint_standard',
  'cmd.lint_strict',
  'cmd.check_sizes',
  'cmd.check_visual_constitution',
  'cmd.check_boundaries',
  'cmd.build_electron',
  'cmd.verify_prod_bundle'
] as const;

export interface BuildFullRegressionPlanParams {
  taskId: string;
  description: string;
  approvedScenarios: readonly QaScenarioRecord[];
  changedFiles?: readonly string[];
}

function buildGlobalChecksCase(): QaTestCase {
  const steps: QaTestStep[] = MANDATORY_REGRESSION_COMMANDS.map((action, idx) => ({
    id: `reg_global_s${idx + 1}`,
    action,
    timeoutMs: action === 'cmd.build_electron' ? 180_000 : 90_000,
    critical: false
  }));
  const assertions: QaAssertion[] = steps.map((step, idx) => ({
    id: `reg_global_a${idx + 1}`,
    stepId: step.id,
    type: 'process.exitCode',
    expected: 0,
    required: true
  }));
  return {
    id: 'reg_global_checks',
    title: 'Обязательные проверки качества проекта',
    module: 'project-global',
    severity: 'critical',
    preconditions: ['В репозитории установлены node_modules и скрипты проверок A.R.C.'],
    timeoutMs: 180_000,
    retryPolicy: 'none',
    steps,
    assertions
  };
}

function extractMatchTokens(changedFiles: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const rawPath of changedFiles) {
    const norm = rawPath.split('\\').join('/').toLowerCase();
    for (const seg of norm.split('/')) {
      const cleaned = seg.replace(/\.(?:test\.)?(?:ts|tsx|js|mjs|cjs|vue|json|css)$/, '').trim();
      if (cleaned.length >= 3 && !['src', 'main', 'renderer', 'shared', 'index', 'components', 'services', 'features'].includes(cleaned)) {
        tokens.add(cleaned);
      }
    }
  }
  return Array.from(tokens);
}

function scenarioMatchesTokens(scenario: QaScenarioRecord, testCase: QaTestCase, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false;
  const haystacks = [
    scenario.module.toLowerCase(),
    scenario.title.toLowerCase(),
    testCase.module.toLowerCase(),
    testCase.title.toLowerCase(),
    ...testCase.steps.flatMap((s) => [
      ...(s.testFiles ?? []).map((f) => f.toLowerCase()),
      s.selector ? s.selector.toLowerCase() : ''
    ])
  ];
  return tokens.some((tok) => haystacks.some((h) => h.includes(tok)));
}

function parseAndReindexCase(scenario: QaScenarioRecord, index: number): QaTestCase | null {
  let raw: unknown;
  try {
    raw = JSON.parse(scenario.caseDefinitionJson);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.steps) || obj.steps.length === 0) return null;
  if (!Array.isArray(obj.assertions) || obj.assertions.length === 0) return null;

  const stepIdMap = new Map<string, string>();
  const steps: QaTestStep[] = [];
  for (let si = 0; si < obj.steps.length; si++) {
    const s = obj.steps[si];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    const sObj = s as Record<string, unknown>;
    if (typeof sObj.id !== 'string') return null;
    const newId = `reg_c${index}_s${si + 1}`;
    stepIdMap.set(sObj.id, newId);
    steps.push({ ...sObj, id: newId } as unknown as QaTestStep);
  }

  const assertions: QaAssertion[] = [];
  for (let ai = 0; ai < obj.assertions.length; ai++) {
    const a = obj.assertions[ai];
    if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
    const aObj = a as Record<string, unknown>;
    if (typeof aObj.stepId !== 'string') return null;
    const mappedStepId = stepIdMap.get(aObj.stepId);
    if (!mappedStepId) return null;
    assertions.push({
      ...aObj,
      id: `reg_c${index}_a${ai + 1}`,
      stepId: mappedStepId
    } as unknown as QaAssertion);
  }

  const candidate: QaTestCase = {
    ...(obj as unknown as QaTestCase),
    id: `reg_c${index}`,
    steps,
    assertions
  };

  // Validate single case strictly via the canonical plan validator before including it.
  const singleCheck = validateQaTestPlan({
    schemaVersion: QA_PLAN_SCHEMA_VERSION,
    planId: 'plan_reg_check',
    taskId: 'check',
    mode: 'FULL_REGRESSION',
    summary: 'Single scenario validation',
    cases: [candidate]
  });
  return singleCheck.ok ? singleCheck.plan.cases[0] : null;
}

/**
 * Assembles a deterministic FULL_REGRESSION plan from real saved `approved` scenarios
 * (prioritizing scenarios matching changed files) plus mandatory global quality checks.
 * Never fabricates scenarios via AI when assembling regression suites.
 */
export function buildFullRegressionPlan(params: BuildFullRegressionPlanParams): QaResult<QaTestPlanV1> {
  const approvedOnly = params.approvedScenarios.filter((s) => s.status === 'approved');
  const parsedEntries: Array<{ scenario: QaScenarioRecord; testCase: QaTestCase }> = [];
  let skippedInvalid = 0;

  for (let i = 0; i < approvedOnly.length; i++) {
    const parsed = parseAndReindexCase(approvedOnly[i], i + 1);
    if (parsed) {
      parsedEntries.push({ scenario: approvedOnly[i], testCase: parsed });
    } else {
      skippedInvalid++;
    }
  }

  const changedFiles = params.changedFiles ?? [];
  const tokens = extractMatchTokens(changedFiles);
  const matched = tokens.length > 0
    ? parsedEntries.filter((e) => scenarioMatchesTokens(e.scenario, e.testCase, tokens))
    : [];

  // Prefer scenarios linked to changed files; fall back to all approved scenarios when no specific match exists.
  const selectedPool = matched.length > 0 ? matched : parsedEntries;

  const globalCase = buildGlobalChecksCase();
  const maxScenarioCases = QA_PLAN_LIMITS.MAX_CASES - 1;
  const maxScenarioSteps = QA_PLAN_LIMITS.MAX_TOTAL_STEPS - globalCase.steps.length;

  const chosenCases: QaTestCase[] = [];
  let usedSteps = 0;
  for (const entry of selectedPool) {
    if (chosenCases.length >= maxScenarioCases) break;
    if (usedSteps + entry.testCase.steps.length > maxScenarioSteps) continue;
    chosenCases.push(entry.testCase);
    usedSteps += entry.testCase.steps.length;
  }

  chosenCases.push(globalCase);

  const summaryParts = [
    `Полная регрессия: ${chosenCases.length - 1} сохранённых approved-сценариев`,
    matched.length > 0 ? `(по изменённым файлам: ${matched.length})` : `(общий набор; изменено файлов: ${changedFiles.length})`,
    '+ обязательные проверки качества.'
  ];
  if (skippedInvalid > 0) summaryParts.push(`Пропущено невалидных сценариев: ${skippedInvalid}.`);
  const summary = summaryParts.join(' ').slice(0, QA_PLAN_LIMITS.MAX_SUMMARY_LEN);

  const planCandidate: QaTestPlanV1 = {
    schemaVersion: QA_PLAN_SCHEMA_VERSION,
    planId: `plan_reg_${crypto.randomBytes(6).toString('hex')}`,
    taskId: params.taskId.trim() || 'FULL-REGRESSION',
    mode: 'FULL_REGRESSION',
    summary,
    cases: chosenCases
  };

  const validation = validateQaTestPlan(planCandidate);
  if (!validation.ok) {
    const details = validation.errors.slice(0, 4).map((e) => `${e.path}: ${e.code}`).join('; ');
    return { ok: false, error: 'INVALID_PLAN', message: `Не удалось собрать валидный план регрессии (${details}).` };
  }
  return { ok: true, value: validation.plan };
}
