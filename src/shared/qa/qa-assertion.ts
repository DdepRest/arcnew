import type { QaAssertionResult, QaAssertionType, QaStatus } from './qa.types';

export type QaAssertion =
  | { id: string; stepId: string; type: 'process.exitCode'; expected: number; required: boolean }
  | { id: string; stepId: string; type: 'ui.elementVisible'; selector: string; expected: boolean; required: boolean }
  | { id: string; stepId: string; type: 'ui.textEquals'; selector: string; expected: string; trim?: boolean; required: boolean }
  | { id: string; stepId: string; type: 'ui.textContains'; selector: string; expected: string; caseSensitive?: boolean; required: boolean }
  | { id: string; stepId: string; type: 'ui.elementValue'; selector: string; expected: string; required: boolean }
  | { id: string; stepId: string; type: 'artifact.exists'; relativePath: string; minBytes?: number; expected: true; required: boolean }
  | { id: string; stepId: string; type: 'tool.resultCode'; expected: string | number; required: boolean };

export const QA_ASSERTION_TYPES: readonly QaAssertionType[] = [
  'process.exitCode',
  'ui.elementVisible',
  'ui.textEquals',
  'ui.textContains',
  'ui.elementValue',
  'artifact.exists',
  'tool.resultCode'
] as const;

export const QA_TEST_ID_SELECTOR_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

/**
 * Pure deterministic case status reducer obeying the approved ARC-159 priority order
 * across BOTH executed steps and required assertions (a failed/blocked/not-run step
 * can never be masked as PASS):
 * 1. Any FAIL step OR required FAIL assertion -> FAIL
 * 2. Interrupted OR any INTERRUPTED step OR required INTERRUPTED assertion -> INTERRUPTED
 * 3. Any BLOCKED step OR required BLOCKED assertion -> BLOCKED
 * 4. Missing planned step OR any NOT_RUN step OR required NOT_RUN/missing assertion -> NOT_RUN
 * 5. PASS only when >= 1 required assertion exists, all required assertions are PASS,
 *    and every planned step executed with PASS.
 */
export function evaluateQaCaseStatus(
  assertions: readonly QaAssertion[],
  results: readonly QaAssertionResult[],
  options?: {
    interrupted?: boolean;
    stepStatuses?: readonly QaStatus[];
    expectedStepCount?: number;
  }
): QaStatus {
  const required = assertions.filter((a) => a.required);
  const stepStatuses = options?.stepStatuses ?? [];
  const expectedStepCount = options?.expectedStepCount;

  let hasInterrupted = Boolean(options?.interrupted);
  let hasBlocked = false;
  let hasNotRunOrMissing = false;

  for (const status of stepStatuses) {
    if (status === 'FAIL') return 'FAIL';
    if (status === 'INTERRUPTED') hasInterrupted = true;
    else if (status === 'BLOCKED') hasBlocked = true;
    else if (status === 'NOT_RUN') hasNotRunOrMissing = true;
  }

  if (expectedStepCount !== undefined && stepStatuses.length < expectedStepCount) {
    hasNotRunOrMissing = true;
  }

  if (required.length === 0) {
    if (hasInterrupted) return 'INTERRUPTED';
    if (hasBlocked) return 'BLOCKED';
    return 'NOT_RUN';
  }

  const byId = new Map<string, QaAssertionResult>();
  for (const r of results) {
    byId.set(r.assertionId, r);
  }

  for (const assertion of required) {
    const res = byId.get(assertion.id);
    if (!res) {
      hasNotRunOrMissing = true;
      continue;
    }
    if (res.status === 'FAIL') return 'FAIL';
    if (res.status === 'INTERRUPTED') hasInterrupted = true;
    else if (res.status === 'BLOCKED') hasBlocked = true;
    else if (res.status === 'NOT_RUN') hasNotRunOrMissing = true;
  }

  if (hasInterrupted) return 'INTERRUPTED';
  if (hasBlocked) return 'BLOCKED';
  if (hasNotRunOrMissing) return 'NOT_RUN';
  return 'PASS';
}
