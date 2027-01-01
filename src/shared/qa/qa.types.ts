export type QaMode = 'AUTO_QA' | 'FULL_REGRESSION' | 'EXPLORE';

export type QaStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN' | 'INTERRUPTED';

export type QaHostState =
  | 'STOPPED'
  | 'STARTING'
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'HOST_UNRESPONSIVE'
  | 'ERROR';

export type QaSeverity = 'critical' | 'high' | 'medium' | 'low';

export type QaRetryPolicy = 'none' | 'once_idempotent_only';

export type QaErrorCode =
  | 'UNTRUSTED_SENDER'
  | 'INVALID_PAYLOAD'
  | 'INVALID_PLAN'
  | 'WORKSPACE_INVALID'
  | 'HOST_UNRESPONSIVE'
  | 'HOST_NOT_RUNNING'
  | 'HOST_ACL_FAILED'
  | 'UNAUTHORIZED'
  | 'STALE_TOKEN'
  | 'AUTH_RATE_LIMITED'
  | 'MESSAGE_TOO_LARGE'
  | 'PROTOCOL_ERROR'
  | 'TARGET_ISOLATION_FAILED'
  | 'CDP_ERROR'
  | 'QA_AI_BUILTIN_UNAVAILABLE'
  | 'QA_AI_NO_PROVIDER'
  | 'QA_AI_OFFLINE_BLOCKED'
  | 'QA_AI_EXCLUSIVE_BLOCKED'
  | 'QA_AI_TIMEOUT'
  | 'QA_AI_FAILED'
  | 'QA_AI_INVALID_JSON'
  | 'RUN_NOT_FOUND'
  | 'RUN_ACTIVE'
  | 'SCENARIO_NOT_FOUND';

export interface QaResult<T> {
  ok: boolean;
  value?: T;
  error?: QaErrorCode | string;
  message?: string;
}

export interface QaBoundWorkspace {
  workspaceId: string;
  name: string;
  isGitRepo: boolean;
  hasPackageJson: boolean;
  packageName?: string;
  boundAt: string;
  /** Canonical path stays in Main/Host only; renderer sees display label. */
  displayPath: string;
}

export interface QaModelSettingsSnapshot {
  activeModelKey?: string;
  activeModelName?: string;
  useLocalLLM?: boolean;
  localLLMModel?: string;
  localLLMPriority?: 'primary' | 'fallback';
  forcedOfflineMode?: boolean;
  /** Explicit live exclusive provider id (note: ProviderManager resets stale isExclusive flags on startup). */
  exclusiveProviderId?: string;
}

export interface QaHostStatusSnapshot {
  state: QaHostState;
  protocolVersion: 1;
  instanceId?: string;
  startedAt?: string;
  activeRunId?: string | null;
  lastHeartbeatAt?: string;
  error?: string;
  /** Explicit threat-model notice for UI transparency. */
  pipeAclLimitationNote: string;
}

export interface QaAssertionResult {
  assertionId: string;
  type: QaAssertionType;
  stepId: string;
  required: boolean;
  expected: string | number | boolean;
  actual: string | number | boolean | null;
  status: QaStatus;
  reason?: string;
}

export type QaAssertionType =
  | 'process.exitCode'
  | 'ui.elementVisible'
  | 'ui.textEquals'
  | 'ui.textContains'
  | 'ui.elementValue'
  | 'artifact.exists'
  | 'tool.resultCode';

export interface QaStepEvidence {
  stepId: string;
  action: string;
  status: QaStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode?: number | null;
  resultCode?: string | number | null;
  stdoutSnippet?: string;
  stderrSnippet?: string;
  outputTruncated?: boolean;
  screenshotRelPath?: string;
  error?: string;
}

export interface QaCaseResult {
  caseId: string;
  title: string;
  module: string;
  severity: QaSeverity;
  status: QaStatus;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  steps: QaStepEvidence[];
  assertions: QaAssertionResult[];
  error?: string;
}

export interface QaAiAnalysis {
  generatedAt: string;
  summary: string;
  confirmedFacts: string[];
  hypotheses: string[];
  failureGroups: Array<{ label: string; caseIds: string[]; likelyCause: string }>;
  followUpChecks: string[];
}

export interface QaRunRecord {
  runId: string;
  planId: string;
  taskId: string;
  taskDescription: string;
  mode: QaMode;
  workspaceName: string;
  status: 'PENDING' | 'RUNNING' | QaStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  cases: QaCaseResult[];
  currentCaseIndex: number;
  currentStepIndex: number;
  analysis?: QaAiAnalysis;
  error?: string;
}

export interface QaRunSummary {
  runId: string;
  taskId: string;
  mode: QaMode;
  status: QaRunRecord['status'];
  createdAt: string;
  finishedAt?: string;
  totalCases: number;
  passed: number;
  failed: number;
  blocked: number;
  notRun: number;
  interrupted: number;
}

export interface QaScenarioRecord {
  scenarioId: string;
  version: number;
  status: 'draft' | 'approved';
  title: string;
  module: string;
  severity: QaSeverity;
  taskIds: string[];
  sourcePlanId: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  caseDefinitionJson: string;
}

export interface QaEventPayload {
  kind: 'host-status' | 'run-updated' | 'run-completed' | 'log';
  hostStatus?: QaHostStatusSnapshot;
  run?: QaRunRecord;
  message?: string;
  ts: string;
}
