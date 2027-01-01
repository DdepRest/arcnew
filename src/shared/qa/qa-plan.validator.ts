import { QA_ASSERTION_TYPES, QA_TEST_ID_SELECTOR_RE, type QaAssertion } from './qa-assertion';
import {
  QA_ALL_ACTIONS,
  QA_NON_IDEMPOTENT_ACTIONS,
  QA_PLAN_LIMITS,
  QA_PLAN_SCHEMA_VERSION,
  type QaAction,
  type QaTestCase,
  type QaTestPlanV1,
  type QaTestStep
} from './qa-plan.schema';
import type { QaMode, QaRetryPolicy, QaSeverity } from './qa.types';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_ARTIFACT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.png$/;
const SAFE_REL_TEST_RE = /^src\/[A-Za-z0-9._/-]+\.test\.ts$/;
const SAFE_REL_EVIDENCE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,179}$/;
const FORBIDDEN_CODE_RE = /\b(?:eval|Function|require|child_process|powershell|cmd\.exe|WScript|SendKeys)\s*[\s(]/i;

const PLAN_KEYS = new Set(['schemaVersion', 'planId', 'taskId', 'mode', 'summary', 'cases']);
const CASE_KEYS = new Set(['id', 'title', 'module', 'severity', 'preconditions', 'timeoutMs', 'retryPolicy', 'steps', 'assertions']);
const STEP_KEYS = new Set(['id', 'action', 'timeoutMs', 'critical', 'testFiles', 'selector', 'value', 'matchMode', 'artifactName']);
const MODES: ReadonlySet<string> = new Set(['AUTO_QA', 'FULL_REGRESSION', 'EXPLORE']);
const SEVERITIES: ReadonlySet<string> = new Set(['critical', 'high', 'medium', 'low']);
const RETRIES: ReadonlySet<string> = new Set(['none', 'once_idempotent_only']);
const ASSERTION_TYPE_SET: ReadonlySet<string> = new Set(QA_ASSERTION_TYPES);

export interface QaPlanValidationError {
  code: string;
  path: string;
  message: string;
}

export type QaPlanValidationResult =
  | { ok: true; plan: QaTestPlanV1; errors?: never }
  | { ok: false; plan?: never; errors: QaPlanValidationError[] };

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype);
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string, errors: QaPlanValidationError[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push({ code: 'UNKNOWN_FIELD', path: `${path}.${key}`, message: `Unexpected field "${key}"` });
    }
  }
}

function isSafeRelativePath(p: string): boolean {
  if (!p || p.length > QA_PLAN_LIMITS.MAX_REL_PATH_LEN) return false;
  if (p.includes('\\') || p.includes('\0') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false;
  return !p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
}

function validateStep(raw: unknown, path: string, seenStepIds: Set<string>, caseStepIds: Set<string>, errors: QaPlanValidationError[]): QaTestStep | null {
  if (!isPlainObj(raw)) {
    errors.push({ code: 'INVALID_STEP', path, message: 'Step must be a plain object' });
    return null;
  }
  checkAllowedKeys(raw, STEP_KEYS, path, errors);

  const id = raw.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    errors.push({ code: 'INVALID_STEP_ID', path: `${path}.id`, message: 'Invalid step id' });
    return null;
  }
  if (seenStepIds.has(id)) {
    errors.push({ code: 'DUPLICATE_STEP_ID', path: `${path}.id`, message: `Duplicate step id "${id}"` });
    return null;
  }
  seenStepIds.add(id);
  caseStepIds.add(id);

  const action = raw.action;
  if (typeof action !== 'string' || !QA_ALL_ACTIONS.has(action)) {
    errors.push({ code: 'UNKNOWN_ACTION', path: `${path}.action`, message: `Action "${String(action)}" is not in allowlist` });
    return null;
  }

  let timeoutMs: number | undefined;
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs !== 'number' || !Number.isInteger(raw.timeoutMs) || raw.timeoutMs < QA_PLAN_LIMITS.MIN_TIMEOUT_MS || raw.timeoutMs > QA_PLAN_LIMITS.MAX_TIMEOUT_MS) {
      errors.push({ code: 'INVALID_TIMEOUT', path: `${path}.timeoutMs`, message: 'timeoutMs out of bounds' });
    } else {
      timeoutMs = raw.timeoutMs;
    }
  }

  const critical = raw.critical === undefined ? false : Boolean(raw.critical);
  if (raw.critical !== undefined && typeof raw.critical !== 'boolean') {
    errors.push({ code: 'INVALID_FIELD', path: `${path}.critical`, message: 'critical must be boolean' });
  }

  const step: QaTestStep = { id, action: action as QaAction, ...(timeoutMs !== undefined ? { timeoutMs } : {}), critical };

  if (action === 'cmd.vitest_targeted') {
    if (!Array.isArray(raw.testFiles) || raw.testFiles.length === 0 || raw.testFiles.length > QA_PLAN_LIMITS.MAX_TARGET_TESTS) {
      errors.push({ code: 'INVALID_TEST_FILES', path: `${path}.testFiles`, message: 'vitest_targeted requires 1..20 testFiles' });
    } else {
      for (const f of raw.testFiles) {
        if (typeof f !== 'string' || !isSafeRelativePath(f) || !SAFE_REL_TEST_RE.test(f)) {
          errors.push({ code: 'INVALID_TEST_FILE', path: `${path}.testFiles`, message: `Disallowed test path "${String(f)}"` });
        }
      }
      step.testFiles = raw.testFiles as string[];
    }
  } else if (raw.testFiles !== undefined) {
    errors.push({ code: 'UNEXPECTED_PARAM', path: `${path}.testFiles`, message: 'testFiles allowed only for cmd.vitest_targeted' });
  }

  const needsSelector = action === 'ui.wait_testid' || action === 'ui.click_testid' || action === 'ui.fill_testid' || action === 'ui.assert_visible' || action === 'ui.assert_text';
  if (needsSelector) {
    if (typeof raw.selector !== 'string' || !QA_TEST_ID_SELECTOR_RE.test(raw.selector)) {
      errors.push({ code: 'INVALID_SELECTOR', path: `${path}.selector`, message: 'Only strict data-testid selectors are allowed' });
    } else {
      step.selector = raw.selector;
    }
  } else if (raw.selector !== undefined) {
    errors.push({ code: 'UNEXPECTED_PARAM', path: `${path}.selector`, message: 'selector not allowed for this action' });
  }

  if (action === 'ui.fill_testid' || action === 'ui.assert_text') {
    const maxLen = action === 'ui.fill_testid' ? QA_PLAN_LIMITS.MAX_VALUE_LEN : QA_PLAN_LIMITS.MAX_TEXT_ASSERT_LEN;
    if (typeof raw.value !== 'string' || raw.value.length > maxLen) {
      errors.push({ code: 'INVALID_VALUE', path: `${path}.value`, message: `value must be a string <= ${maxLen} chars` });
    } else {
      step.value = raw.value;
    }
  } else if (raw.value !== undefined) {
    errors.push({ code: 'UNEXPECTED_PARAM', path: `${path}.value`, message: 'value not allowed for this action' });
  }

  if (action === 'ui.assert_text') {
    if (raw.matchMode !== undefined && raw.matchMode !== 'equals' && raw.matchMode !== 'contains') {
      errors.push({ code: 'INVALID_MATCH_MODE', path: `${path}.matchMode`, message: 'matchMode must be equals or contains' });
    } else {
      step.matchMode = (raw.matchMode as 'equals' | 'contains' | undefined) ?? 'contains';
    }
  } else if (raw.matchMode !== undefined) {
    errors.push({ code: 'UNEXPECTED_PARAM', path: `${path}.matchMode`, message: 'matchMode allowed only for ui.assert_text' });
  }

  if (action === 'ui.screenshot') {
    if (raw.artifactName !== undefined && (typeof raw.artifactName !== 'string' || !SAFE_ARTIFACT_RE.test(raw.artifactName))) {
      errors.push({ code: 'INVALID_ARTIFACT_NAME', path: `${path}.artifactName`, message: 'artifactName must be safe *.png basename' });
    } else if (typeof raw.artifactName === 'string') {
      step.artifactName = raw.artifactName;
    }
  } else if (raw.artifactName !== undefined) {
    errors.push({ code: 'UNEXPECTED_PARAM', path: `${path}.artifactName`, message: 'artifactName allowed only for ui.screenshot' });
  }

  return step;
}

function validateAssertion(raw: unknown, path: string, seenAssertionIds: Set<string>, caseStepIds: Set<string>, errors: QaPlanValidationError[]): QaAssertion | null {
  if (!isPlainObj(raw)) {
    errors.push({ code: 'INVALID_ASSERTION', path, message: 'Assertion must be a plain object' });
    return null;
  }
  const { id, stepId, type, required } = raw;
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    errors.push({ code: 'INVALID_ASSERTION_ID', path: `${path}.id`, message: 'Invalid assertion id' });
    return null;
  }
  if (seenAssertionIds.has(id)) {
    errors.push({ code: 'DUPLICATE_ASSERTION_ID', path: `${path}.id`, message: `Duplicate assertion id "${id}"` });
    return null;
  }
  seenAssertionIds.add(id);

  if (typeof stepId !== 'string' || !caseStepIds.has(stepId)) {
    errors.push({ code: 'UNKNOWN_ASSERTION_STEP_REF', path: `${path}.stepId`, message: `Assertion references unknown step "${String(stepId)}" in this case` });
    return null;
  }
  if (typeof type !== 'string' || !ASSERTION_TYPE_SET.has(type)) {
    errors.push({ code: 'UNKNOWN_ASSERTION_TYPE', path: `${path}.type`, message: `Unsupported assertion type "${String(type)}"` });
    return null;
  }
  if (typeof required !== 'boolean') {
    errors.push({ code: 'INVALID_REQUIRED', path: `${path}.required`, message: 'required must be boolean' });
    return null;
  }

  switch (type) {
    case 'process.exitCode':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'expected', 'required']), path, errors);
      if (typeof raw.expected !== 'number' || !Number.isInteger(raw.expected)) {
        errors.push({ code: 'INVALID_EXPECTED', path: `${path}.expected`, message: 'expected exitCode must be integer' });
        return null;
      }
      return { id, stepId, type, expected: raw.expected, required };
    case 'ui.elementVisible':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'selector', 'expected', 'required']), path, errors);
      if (typeof raw.selector !== 'string' || !QA_TEST_ID_SELECTOR_RE.test(raw.selector) || typeof raw.expected !== 'boolean') {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'ui.elementVisible requires valid selector and boolean expected' });
        return null;
      }
      return { id, stepId, type, selector: raw.selector, expected: raw.expected, required };
    case 'ui.textEquals':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'selector', 'expected', 'trim', 'required']), path, errors);
      if (typeof raw.selector !== 'string' || !QA_TEST_ID_SELECTOR_RE.test(raw.selector) || typeof raw.expected !== 'string' || raw.expected.length > QA_PLAN_LIMITS.MAX_TEXT_ASSERT_LEN) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'ui.textEquals requires valid selector and string expected <= 256' });
        return null;
      }
      if (raw.trim !== undefined && typeof raw.trim !== 'boolean') {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path: `${path}.trim`, message: 'trim must be boolean' });
      }
      return { id, stepId, type, selector: raw.selector, expected: raw.expected, ...(raw.trim !== undefined ? { trim: Boolean(raw.trim) } : {}), required };
    case 'ui.textContains':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'selector', 'expected', 'caseSensitive', 'required']), path, errors);
      if (typeof raw.selector !== 'string' || !QA_TEST_ID_SELECTOR_RE.test(raw.selector) || typeof raw.expected !== 'string' || raw.expected.length > QA_PLAN_LIMITS.MAX_TEXT_ASSERT_LEN) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'ui.textContains requires valid selector and string expected <= 256' });
        return null;
      }
      if (raw.caseSensitive !== undefined && typeof raw.caseSensitive !== 'boolean') {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path: `${path}.caseSensitive`, message: 'caseSensitive must be boolean' });
      }
      return { id, stepId, type, selector: raw.selector, expected: raw.expected, ...(raw.caseSensitive !== undefined ? { caseSensitive: Boolean(raw.caseSensitive) } : {}), required };
    case 'ui.elementValue':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'selector', 'expected', 'required']), path, errors);
      if (typeof raw.selector !== 'string' || !QA_TEST_ID_SELECTOR_RE.test(raw.selector) || typeof raw.expected !== 'string' || raw.expected.length > QA_PLAN_LIMITS.MAX_VALUE_LEN) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'ui.elementValue requires valid selector and string expected <= 512' });
        return null;
      }
      return { id, stepId, type, selector: raw.selector, expected: raw.expected, required };
    case 'artifact.exists':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'relativePath', 'minBytes', 'expected', 'required']), path, errors);
      if (typeof raw.relativePath !== 'string' || !isSafeRelativePath(raw.relativePath) || !SAFE_REL_EVIDENCE_RE.test(raw.relativePath) || raw.expected !== true) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'artifact.exists requires safe relativePath and expected: true' });
        return null;
      }
      if (raw.minBytes !== undefined && (typeof raw.minBytes !== 'number' || !Number.isInteger(raw.minBytes) || raw.minBytes < 0 || raw.minBytes > 50_000_000)) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path: `${path}.minBytes`, message: 'minBytes out of bounds' });
      }
      return { id, stepId, type, relativePath: raw.relativePath, ...(typeof raw.minBytes === 'number' ? { minBytes: raw.minBytes } : {}), expected: true, required };
    case 'tool.resultCode':
      checkAllowedKeys(raw, new Set(['id', 'stepId', 'type', 'expected', 'required']), path, errors);
      if ((typeof raw.expected !== 'string' && typeof raw.expected !== 'number') || (typeof raw.expected === 'string' && raw.expected.length > QA_PLAN_LIMITS.MAX_RESULT_CODE_LEN)) {
        errors.push({ code: 'INVALID_ASSERTION_PARAM', path, message: 'tool.resultCode requires string <= 64 or number' });
        return null;
      }
      return { id, stepId, type, expected: raw.expected, required };
    default:
      return null;
  }
}

export function validateQaTestPlan(raw: unknown): QaPlanValidationResult {
  const errors: QaPlanValidationError[] = [];
  if (!isPlainObj(raw)) {
    return { ok: false, errors: [{ code: 'INVALID_PLAN', path: '$', message: 'Plan must be a plain JSON object' }] };
  }
  checkAllowedKeys(raw, PLAN_KEYS, '$', errors);

  if (raw.schemaVersion !== QA_PLAN_SCHEMA_VERSION) {
    errors.push({ code: 'UNSUPPORTED_SCHEMA', path: '$.schemaVersion', message: 'schemaVersion must equal 1' });
  }
  if (typeof raw.planId !== 'string' || !ID_RE.test(raw.planId)) {
    errors.push({ code: 'INVALID_PLAN_ID', path: '$.planId', message: 'Invalid planId' });
  }
  if (typeof raw.taskId !== 'string' || raw.taskId.trim().length < 1 || raw.taskId.length > QA_PLAN_LIMITS.MAX_ID_LEN) {
    errors.push({ code: 'INVALID_TASK_ID', path: '$.taskId', message: 'Invalid taskId' });
  }
  if (typeof raw.mode !== 'string' || !MODES.has(raw.mode)) {
    errors.push({ code: 'INVALID_MODE', path: '$.mode', message: 'Invalid mode' });
  }
  if (typeof raw.summary !== 'string' || raw.summary.length > QA_PLAN_LIMITS.MAX_SUMMARY_LEN) {
    errors.push({ code: 'INVALID_SUMMARY', path: '$.summary', message: 'summary must be string <= 600 chars' });
  } else if (FORBIDDEN_CODE_RE.test(raw.summary)) {
    errors.push({ code: 'FORBIDDEN_CODE', path: '$.summary', message: 'Executable code pattern rejected' });
  }

  if (!Array.isArray(raw.cases) || raw.cases.length === 0 || raw.cases.length > QA_PLAN_LIMITS.MAX_CASES) {
    errors.push({ code: 'INVALID_CASES', path: '$.cases', message: `cases must contain 1..${QA_PLAN_LIMITS.MAX_CASES} items` });
    return { ok: false, errors };
  }

  const seenCaseIds = new Set<string>();
  const seenStepIds = new Set<string>();
  const seenAssertionIds = new Set<string>();
  let totalSteps = 0;
  const cases: QaTestCase[] = [];

  for (let i = 0; i < raw.cases.length; i++) {
    const cRaw = raw.cases[i];
    const cPath = `$.cases[${i}]`;
    if (!isPlainObj(cRaw)) {
      errors.push({ code: 'INVALID_CASE', path: cPath, message: 'Case must be a plain object' });
      continue;
    }
    checkAllowedKeys(cRaw, CASE_KEYS, cPath, errors);

    if (typeof cRaw.id !== 'string' || !ID_RE.test(cRaw.id)) {
      errors.push({ code: 'INVALID_CASE_ID', path: `${cPath}.id`, message: 'Invalid case id' });
      continue;
    }
    if (seenCaseIds.has(cRaw.id)) {
      errors.push({ code: 'DUPLICATE_CASE_ID', path: `${cPath}.id`, message: `Duplicate case id "${cRaw.id}"` });
      continue;
    }
    seenCaseIds.add(cRaw.id);

    if (typeof cRaw.title !== 'string' || !cRaw.title.trim() || cRaw.title.length > QA_PLAN_LIMITS.MAX_TITLE_LEN) {
      errors.push({ code: 'INVALID_TITLE', path: `${cPath}.title`, message: 'Invalid case title' });
    }
    if (typeof cRaw.module !== 'string' || !cRaw.module.trim() || cRaw.module.length > QA_PLAN_LIMITS.MAX_MODULE_LEN) {
      errors.push({ code: 'INVALID_MODULE', path: `${cPath}.module`, message: 'Invalid case module' });
    }
    if (typeof cRaw.severity !== 'string' || !SEVERITIES.has(cRaw.severity)) {
      errors.push({ code: 'INVALID_SEVERITY', path: `${cPath}.severity`, message: 'Invalid severity' });
    }
    if (!Array.isArray(cRaw.preconditions) || cRaw.preconditions.length > QA_PLAN_LIMITS.MAX_PRECONDITIONS || cRaw.preconditions.some((p) => typeof p !== 'string' || p.length > 200)) {
      errors.push({ code: 'INVALID_PRECONDITIONS', path: `${cPath}.preconditions`, message: 'Invalid preconditions' });
    }
    if (typeof cRaw.timeoutMs !== 'number' || !Number.isInteger(cRaw.timeoutMs) || cRaw.timeoutMs < QA_PLAN_LIMITS.MIN_TIMEOUT_MS || cRaw.timeoutMs > QA_PLAN_LIMITS.MAX_TIMEOUT_MS) {
      errors.push({ code: 'INVALID_TIMEOUT', path: `${cPath}.timeoutMs`, message: 'timeoutMs out of bounds' });
    }
    if (typeof cRaw.retryPolicy !== 'string' || !RETRIES.has(cRaw.retryPolicy)) {
      errors.push({ code: 'INVALID_RETRY_POLICY', path: `${cPath}.retryPolicy`, message: 'Invalid retryPolicy' });
    }
    if (!Array.isArray(cRaw.steps) || cRaw.steps.length === 0 || cRaw.steps.length > QA_PLAN_LIMITS.MAX_STEPS_PER_CASE) {
      errors.push({ code: 'INVALID_STEPS', path: `${cPath}.steps`, message: `steps must contain 1..${QA_PLAN_LIMITS.MAX_STEPS_PER_CASE} items` });
      continue;
    }

    const caseStepIds = new Set<string>();
    const steps: QaTestStep[] = [];
    for (let j = 0; j < cRaw.steps.length; j++) {
      totalSteps++;
      const step = validateStep(cRaw.steps[j], `${cPath}.steps[${j}]`, seenStepIds, caseStepIds, errors);
      if (step) steps.push(step);
    }

    if (!Array.isArray(cRaw.assertions) || cRaw.assertions.length === 0 || cRaw.assertions.length > QA_PLAN_LIMITS.MAX_ASSERTIONS_PER_CASE) {
      errors.push({ code: 'INVALID_ASSERTIONS', path: `${cPath}.assertions`, message: `assertions must contain 1..${QA_PLAN_LIMITS.MAX_ASSERTIONS_PER_CASE} items` });
      continue;
    }

    const assertions: QaAssertion[] = [];
    for (let k = 0; k < cRaw.assertions.length; k++) {
      const a = validateAssertion(cRaw.assertions[k], `${cPath}.assertions[${k}]`, seenAssertionIds, caseStepIds, errors);
      if (a) assertions.push(a);
    }

    if (!assertions.some((a) => a.required)) {
      errors.push({ code: 'EMPTY_REQUIRED_ASSERTIONS', path: `${cPath}.assertions`, message: 'Each case must include at least one required assertion' });
    }

    const effectiveRetry: QaRetryPolicy = steps.some((s) => QA_NON_IDEMPOTENT_ACTIONS.has(s.action))
      ? 'none'
      : ((cRaw.retryPolicy as QaRetryPolicy) || 'none');

    cases.push({
      id: cRaw.id,
      title: String(cRaw.title || '').trim(),
      module: String(cRaw.module || '').trim(),
      severity: (cRaw.severity as QaSeverity) || 'medium',
      preconditions: Array.isArray(cRaw.preconditions) ? (cRaw.preconditions as string[]) : [],
      timeoutMs: Number(cRaw.timeoutMs) || 30_000,
      retryPolicy: effectiveRetry,
      steps,
      assertions
    });
  }

  if (totalSteps > QA_PLAN_LIMITS.MAX_TOTAL_STEPS) {
    errors.push({ code: 'TOO_MANY_STEPS', path: '$.cases', message: `Total steps ${totalSteps} exceeds limit ${QA_PLAN_LIMITS.MAX_TOTAL_STEPS}` });
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    plan: {
      schemaVersion: QA_PLAN_SCHEMA_VERSION,
      planId: String(raw.planId),
      taskId: String(raw.taskId).trim(),
      mode: raw.mode as QaMode,
      summary: String(raw.summary),
      cases
    }
  };
}
