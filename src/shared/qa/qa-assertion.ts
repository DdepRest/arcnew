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
 * Pure deterministic case status reducer obeying the approved ARC-159 priority order:
 * 1. Any required FAIL -> FAIL
 * 2. Interrupted before completing required checks -> INTERRUPTED
 * 3. Any required BLOCKED -> BLOCKED
 * 4. Any required NOT_RUN or missing result -> NOT_RUN
 * 5. PASS only when >= 1 required assertion exists and all required assertions are PASS.
 */
export function evaluateQaCaseStatus(
  assertions: readonly QaAssertion[],
  results: readonly QaAssertionResult[],
  options?: { interrupted?: boolean }
): QaStatus {
  const required = assertions.filter((a) => a.required);
  if (required.length === 0) {
    return options?.interrupted ? 'INTERRUPTED' : 'NOT_RUN';
  }

  const byId = new Map<string, QaAssertionResult>();
  for (const r of results) {
    byId.set(r.assertionId, r);
  }

  let hasBlocked = false;
  let hasNotRunOrMissing = false;

  for (const assertion of required) {
    const res = byId.get(assertion.id);
    if (!res) {
      hasNotRunOrMissing = true;
      continue;
    }
    if (res.status === 'FAIL') return 'FAIL';
    if (res.status === 'BLOCKED') hasBlocked = true;
    else if (res.status === 'NOT_RUN' || res.status === 'INTERRUPTED') hasNotRunOrMissing = true;
  }

  if (options?.interrupted) return 'INTERRUPTED';
  if (hasBlocked) return 'BLOCKED';
  if (hasNotRunOrMissing) return 'NOT_RUN';
  return 'PASS';
}
