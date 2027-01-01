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

function buildPlannerSystemPrompt(): string {
  return [
    'You are an autonomous QA Test Planner for A.R.C. (Electron + Vue 3 + TypeScript).',
    'Output STRICTLY one valid JSON object matching QaTestPlanV1 (schemaVersion: 1). No markdown prose outside JSON.',
    `Allowed step actions ONLY: ${[...QA_COMMAND_ACTIONS, ...QA_UI_ACTIONS].join(', ')}.`,
    `Allowed assertion types ONLY: ${QA_ASSERTION_TYPES.join(', ')}.`,
    'Never emit JavaScript, shell commands, arbitrary paths, CSS/XPath selectors, or unknown keys.',
    'Selectors MUST be exact data-testid strings from the provided list.',
    'Every case MUST have at least 1 required assertion referencing a step.id in the same case.',
    'For non-idempotent actions (target.start/restart/stop, ui.click_testid, ui.fill_testid), set retryPolicy: "none".',
    'Only use cmd.vitest_targeted with paths from src/**/*.test.ts that exist in the provided fileList.'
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
    taskId: params.taskId,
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
    const summary = validation.errors.slice(0, 4).map((e) => `${e.path}: ${e.code}`).join('; ');
    return {
      ok: false,
      error: 'INVALID_PLAN',
      message: `Тест-план не прошёл строгую валидацию (${summary}).`
    };
  }

  return { ok: true, value: validation.plan };
}
