import type { QaAssertion } from './qa-assertion';
import type { QaMode, QaRetryPolicy, QaSeverity } from './qa.types';

export const QA_PLAN_SCHEMA_VERSION = 1;

export const QA_PLAN_LIMITS = {
  MAX_CASES: 20,
  MAX_STEPS_PER_CASE: 20,
  MAX_TOTAL_STEPS: 80,
  MAX_ASSERTIONS_PER_CASE: 25,
  MAX_PRECONDITIONS: 8,
  MIN_TIMEOUT_MS: 1_000,
  MAX_TIMEOUT_MS: 180_000,
  MAX_ID_LEN: 64,
  MAX_TITLE_LEN: 160,
  MAX_MODULE_LEN: 80,
  MAX_SUMMARY_LEN: 600,
  MAX_TEXT_ASSERT_LEN: 256,
  MAX_VALUE_LEN: 512,
  MAX_RESULT_CODE_LEN: 64,
  MAX_TARGET_TESTS: 20,
  MAX_REL_PATH_LEN: 180
} as const;

export const QA_COMMAND_ACTIONS = [
  'cmd.git_status',
  'cmd.git_diff_stat',
  'cmd.vitest_targeted',
  'cmd.lint_standard',
  'cmd.lint_strict',
  'cmd.check_sizes',
  'cmd.check_visual_constitution',
  'cmd.check_boundaries',
  'cmd.build_electron',
  'cmd.verify_prod_bundle'
] as const;

export const QA_UI_ACTIONS = [
  'target.start',
  'target.restart',
  'target.stop',
  'ui.wait_ready',
  'ui.wait_testid',
  'ui.click_testid',
  'ui.fill_testid',
  'ui.assert_visible',
  'ui.assert_text',
  'ui.screenshot'
] as const;

export const QA_NON_IDEMPOTENT_ACTIONS: ReadonlySet<string> = new Set([
  'target.start',
  'target.restart',
  'target.stop',
  'ui.click_testid',
  'ui.fill_testid'
]);

export type QaCommandAction = (typeof QA_COMMAND_ACTIONS)[number];
export type QaUiAction = (typeof QA_UI_ACTIONS)[number];
export type QaAction = QaCommandAction | QaUiAction;

export const QA_ALL_ACTIONS: ReadonlySet<string> = new Set<string>([
  ...QA_COMMAND_ACTIONS,
  ...QA_UI_ACTIONS
]);

export interface QaTestStep {
  id: string;
  action: QaAction;
  timeoutMs?: number;
  critical?: boolean;
  /** Only for cmd.vitest_targeted: repo-relative src/**\/*.test.ts paths. */
  testFiles?: string[];
  /** Only for ui.* selector actions: strict data-testid value. */
  selector?: string;
  /** Only for ui.fill_testid or ui.assert_text. */
  value?: string;
  /** Only for ui.assert_text. */
  matchMode?: 'equals' | 'contains';
  /** Only for ui.screenshot: safe relative filename inside evidence/<runId>/. */
  artifactName?: string;
}

export interface QaTestCase {
  id: string;
  title: string;
  module: string;
  severity: QaSeverity;
  preconditions: string[];
  timeoutMs: number;
  retryPolicy: QaRetryPolicy;
  steps: QaTestStep[];
  assertions: QaAssertion[];
}

export interface QaTestPlanV1 {
  schemaVersion: 1;
  planId: string;
  taskId: string;
  mode: QaMode;
  summary: string;
  cases: QaTestCase[];
}
