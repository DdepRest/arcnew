import * as crypto from 'crypto';
import { QA_COMMAND_ACTIONS, QA_PLAN_SCHEMA_VERSION, QA_UI_ACTIONS, type QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import { QA_ASSERTION_TYPES } from '../../../shared/qa/qa-assertion';
import type { QaMode, QaModelSettingsSnapshot, QaResult } from '../../../shared/qa/qa.types';
import { callQaAiModel, type QaAiRequestOptions } from './qa-ai-client';

export interface QaWorkspaceContextSummary {
  workspaceName: string;
  isGitRepo: boolean;
  fileList: string[];
  changedFiles?: string[];
  gitStatus?: string;
  gitDiffStat?: string;
  gitDiff?: string;
  testIds: string[];
  snippets: Array<{ path: string; content: string }>;
}

export interface GenerateQaPlanParams {
  taskId: string;
  description: string;
  mode: QaMode;
  workspaceContext: QaWorkspaceContextSummary;
  approvedScenarios?: Array<{ scenarioId: string; title: string; module: string }>;
  modelSettings?: QaModelSettingsSnapshot;
  aiClientOverride?: (opts: QaAiRequestOptions) => Promise<QaResult<{ text: string; providerId: string; model: string }>>;
  signal?: AbortSignal;
}

export function extractJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  return candidate.slice(start, end + 1);
}

const PLANNER_EXAMPLE_JSON = JSON.stringify({
  schemaVersion: 1,
  planId: 'plan_example01',
  taskId: 'ARC-159',
  mode: 'AUTO_QA',
  summary: 'Проверка линтинга и сборки изменений.',
  cases: [
    {
      id: 'case_lint_check',
      title: 'Стандартная проверка типов',
      module: 'qa-planner',
      severity: 'high',
      preconditions: ['В репозитории установлены зависимости проекта.'],
      timeoutMs: 90000,
      retryPolicy: 'none',
      steps: [
        {
          id: 'step_lint_1',
          action: 'cmd.lint_standard',
          timeoutMs: 90000,
          critical: true
        }
      ],
      assertions: [
        {
          id: 'assert_lint_1',
          stepId: 'step_lint_1',
          type: 'process.exitCode',
          expected: 0,
          required: true
        }
      ]
    }
  ]
});

export function buildPlannerSystemPrompt(): string {
  return [
    'You are an autonomous QA Test Planner for A.R.C. (Electron + Vue 3 + TypeScript).',
    'Output STRICTLY one valid JSON object matching QaTestPlanV1. No markdown prose, no comments, no extra keys anywhere.',
    'Do NOT invent or omit fields. Copy schemaVersion (1), taskId (trimmed), mode, and planId (from planIdHint) from the user prompt.',
    '',
    'ROOT OBJECT (exact allowed keys ONLY: schemaVersion, planId, taskId, mode, summary, cases):',
    '- schemaVersion: integer, MUST equal 1',
    '- planId: string matching /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ (copy planIdHint from user prompt)',
    '- taskId: string length 1..64, MUST equal trimmed taskId from user prompt',
    '- mode: string, MUST be one of "AUTO_QA", "FULL_REGRESSION", "EXPLORE" and MUST equal mode from user prompt',
    '- summary: plain string length <= 600 (no executable code patterns like eval, Function, require, child_process, powershell, cmd.exe, WScript, SendKeys)',
    '- cases: array of 1..20 case objects (total steps across all cases <= 80)',
    '',
    'CASE OBJECT (exact allowed keys ONLY: id, title, module, severity, preconditions, timeoutMs, retryPolicy, steps, assertions):',
    '- id: string matching /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, unique across cases',
    '- title: non-empty string length <= 160',
    '- module: non-empty string length <= 80',
    '- severity: "critical" | "high" | "medium" | "low"',
    '- preconditions: array of <= 8 strings, each length <= 200 (may be [])',
    '- timeoutMs: integer 1000..180000',
    '- retryPolicy: "none" | "once_idempotent_only" (MUST be "none" if any step uses target.start, target.restart, target.stop, ui.click_testid, or ui.fill_testid)',
    '- steps: array of 1..20 step objects',
    '- assertions: array of 1..25 assertion objects (MUST include at least 1 with required: true)',
    '',
    'STEP OBJECT (exact allowed keys ONLY: id, action, timeoutMs, critical, testFiles, selector, value, matchMode, artifactName):',
    '- id: string matching /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, globally unique across the entire plan',
    `- action: ONLY one of: ${[...QA_COMMAND_ACTIONS, ...QA_UI_ACTIONS].join(', ')}`,
    '- timeoutMs (optional): integer 1000..180000',
    '- critical (optional): boolean',
    '- testFiles: REQUIRED ONLY for cmd.vitest_targeted (1..20 paths matching /^src\\/[A-Za-z0-9._/-]+\\.test\\.ts$/ from files); FORBIDDEN for all other actions',
    '- selector: REQUIRED ONLY for ui.wait_testid, ui.click_testid, ui.fill_testid, ui.assert_visible, ui.assert_text (exact data-testid matching /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/ from availableTestIds); FORBIDDEN for all other actions',
    '- value: REQUIRED ONLY for ui.fill_testid (string <= 512) or ui.assert_text (string <= 256); FORBIDDEN for all other actions',
    '- matchMode: OPTIONAL ONLY for ui.assert_text ("equals" | "contains"); FORBIDDEN for all other actions',
    '- artifactName: OPTIONAL ONLY for ui.screenshot (basename matching /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\.png$/); FORBIDDEN for all other actions',
    '',
    `ASSERTION OBJECT (allowed types ONLY: ${QA_ASSERTION_TYPES.join(', ')}). Common required keys: id (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, globally unique), stepId (must reference a step.id in the same case), type, required (boolean). Exact allowed keys per type ONLY:`,
    '- process.exitCode: { id, stepId, type, expected: integer, required }',
    '- ui.elementVisible: { id, stepId, type, selector, expected: boolean, required }',
    '- ui.textEquals: { id, stepId, type, selector, expected: string<=256, trim?: boolean, required }',
    '- ui.textContains: { id, stepId, type, selector, expected: string<=256, caseSensitive?: boolean, required }',
    '- ui.elementValue: { id, stepId, type, selector, expected: string<=512, required }',
    '- artifact.exists: { id, stepId, type, relativePath, minBytes?: integer 0..50000000, expected: true, required }',
    '- tool.resultCode: { id, stepId, type, expected: string<=64 | number, required }',
    '',
    'Never emit JavaScript, shell commands, arbitrary paths, CSS/XPath selectors, or any unlisted/extra field.',
    `Valid JSON structure example: ${PLANNER_EXAMPLE_JSON}`
  ].join('\n');
}

function buildPlannerUserPrompt(params: GenerateQaPlanParams): string {
  const approved = (params.approvedScenarios ?? []).slice(0, 10);
  const snippetsText = params.workspaceContext.snippets
    .slice(0, 8)
    .map((s) => `--- ${s.path} ---\n${s.content.slice(0, 2000)}`)
    .join('\n\n');

  return JSON.stringify({
    planIdHint: `plan_${crypto.randomBytes(6).toString('hex')}`,
    schemaVersion: QA_PLAN_SCHEMA_VERSION,
    taskId: params.taskId.trim(),
    mode: params.mode,
    taskDescription: params.description.slice(0, 2000),
    workspace: params.workspaceContext.workspaceName,
    isGitRepo: params.workspaceContext.isGitRepo,
    changedFiles: (params.workspaceContext.changedFiles ?? []).slice(0, 40),
    gitStatus: (params.workspaceContext.gitStatus ?? '').slice(0, 4000),
    gitDiffStat: (params.workspaceContext.gitDiffStat ?? '').slice(0, 4000),
    gitDiff: (params.workspaceContext.gitDiff ?? '').slice(0, 8000),
    files: params.workspaceContext.fileList.slice(0, 40),
    availableTestIds: params.workspaceContext.testIds.slice(0, 100),
    approvedRegressionScenarios: approved,
    codeSnippets: snippetsText.slice(0, 16000)
  });
}

export async function generateQaTestPlan(params: GenerateQaPlanParams): Promise<QaResult<QaTestPlanV1>> {
  const aiCall = params.aiClientOverride ?? callQaAiModel;
  const aiRes = await aiCall({
    systemPrompt: buildPlannerSystemPrompt(),
    userPrompt: buildPlannerUserPrompt(params),
    modelSettings: params.modelSettings,
    signal: params.signal,
    temperature: 0.1,
    maxTokens: 4096
  });

  if (!aiRes.ok || !aiRes.value) {
    return { ok: false, error: aiRes.error ?? 'QA_AI_FAILED', message: aiRes.message };
  }

  const jsonText = extractJsonObject(aiRes.value.text);
  if (!jsonText) {
    return { ok: false, error: 'QA_AI_INVALID_JSON', message: 'Модель не вернула JSON-объект тест-плана.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'QA_AI_INVALID_JSON', message: 'Некорректный JSON в ответе AI-планировщика.' };
  }

  const validation = validateQaTestPlan(parsed);
  if (!validation.ok) {
    const summary = validation.errors.slice(0, 8).map((e) => `${e.path}: ${e.code}`).join('; ');
    return {
      ok: false,
      error: 'INVALID_PLAN',
      message: `Тест-план не прошёл строгую валидацию (${summary}).`
    };
  }

  const expectedTaskId = params.taskId.trim();
  if (validation.plan.mode !== params.mode) {
    return {
      ok: false,
      error: 'INVALID_PLAN',
      message: `Тест-план отклонён: mode в ответе (${validation.plan.mode}) не совпадает с запрошенным (${params.mode}).`
    };
  }
  if (validation.plan.taskId !== expectedTaskId) {
    return {
      ok: false,
      error: 'INVALID_PLAN',
      message: `Тест-план отклонён: taskId в ответе (${validation.plan.taskId}) не совпадает с запрошенным (${expectedTaskId}).`
    };
  }

  return { ok: true, value: validation.plan };
}
