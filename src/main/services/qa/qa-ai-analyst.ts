import type { QaAiAnalysis, QaModelSettingsSnapshot, QaResult, QaRunRecord } from '../../../shared/qa/qa.types';
import { maskSecrets } from '../../../shared/utils/log-sanitizer';
import { callQaAiModel, type QaAiRequestOptions } from './qa-ai-client';
import { extractJsonObject } from './qa-ai-planner';

export interface AnalyzeQaRunParams {
  run: QaRunRecord;
  modelSettings?: QaModelSettingsSnapshot;
  aiClientOverride?: (opts: QaAiRequestOptions) => Promise<QaResult<{ text: string; providerId: string; model: string }>>;
  signal?: AbortSignal;
}

function buildCompactEvidence(run: QaRunRecord): string {
  const cases = run.cases.map((c) => ({
    caseId: c.caseId,
    title: c.title,
    status: c.status,
    severity: c.severity,
    error: c.error ? maskSecrets(c.error).slice(0, 400) : undefined,
    failedAssertions: c.assertions
      .filter((a) => a.status !== 'PASS')
      .slice(0, 8)
      .map((a) => ({ id: a.assertionId, type: a.type, status: a.status, reason: a.reason })),
    steps: c.steps.slice(0, 10).map((s) => ({
      stepId: s.stepId,
      action: s.action,
      status: s.status,
      exitCode: s.exitCode,
      stderr: s.stderrSnippet ? maskSecrets(s.stderrSnippet).slice(0, 500) : undefined
    }))
  }));
  return JSON.stringify({
    runId: run.runId,
    taskId: run.taskId,
    mode: run.mode,
    status: run.status,
    cases
  }).slice(0, 18000);
}

function toStringArray(v: unknown, max = 12): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, max)
    .map((s) => maskSecrets(s.trim()).slice(0, 500));
}

/**
 * Post-run QA AI Analyst executed strictly in Main Process.
 * Separates confirmed facts from hypotheses and never mutates run or case statuses.
 */
export async function analyzeQaRun(params: AnalyzeQaRunParams): Promise<QaResult<QaAiAnalysis>> {
  const aiCall = params.aiClientOverride ?? callQaAiModel;
  const aiRes = await aiCall({
    systemPrompt: [
      'You are a QA Analyst for A.R.C. Analyze ONLY the supplied deterministic run evidence.',
      'Return STRICTLY one JSON object with keys:',
      '{ "summary": string, "confirmedFacts": string[], "hypotheses": string[], "failureGroups": [{ "label": string, "caseIds": string[], "likelyCause": string }], "followUpChecks": string[] }',
      'Separate confirmedFacts (directly observed in exitCodes/assertions/stderr) from hypotheses (possible causes).',
      'Do NOT propose changing any case or run status. Write in concise Russian.'
    ].join('\n'),
    userPrompt: buildCompactEvidence(params.run),
    modelSettings: params.modelSettings,
    signal: params.signal,
    temperature: 0.1,
    maxTokens: 2048
  });

  if (!aiRes.ok || !aiRes.value) {
    return { ok: false, error: aiRes.error ?? 'QA_AI_FAILED', message: aiRes.message };
  }

  const jsonText = extractJsonObject(aiRes.value.text);
  if (!jsonText) {
    return { ok: false, error: 'QA_AI_INVALID_JSON', message: 'Аналитик не вернул JSON-объект.' };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'QA_AI_INVALID_JSON', message: 'Некорректный JSON от AI-аналитика.' };
  }

  const failureGroups = Array.isArray(parsed?.failureGroups)
    ? parsed.failureGroups
        .filter((g: any) => g && typeof g === 'object' && typeof g.label === 'string')
        .slice(0, 10)
        .map((g: any) => ({
          label: maskSecrets(String(g.label)).slice(0, 160),
          caseIds: toStringArray(g.caseIds, 20),
          likelyCause: maskSecrets(String(g.likelyCause ?? '')).slice(0, 400)
        }))
    : [];

  return {
    ok: true,
    value: {
      generatedAt: new Date().toISOString(),
      summary: maskSecrets(String(parsed?.summary ?? '')).slice(0, 800),
      confirmedFacts: toStringArray(parsed?.confirmedFacts, 15),
      hypotheses: toStringArray(parsed?.hypotheses, 15),
      failureGroups,
      followUpChecks: toStringArray(parsed?.followUpChecks, 12)
    }
  };
}
