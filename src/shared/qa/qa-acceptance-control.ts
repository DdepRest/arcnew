export type Arc160CampaignStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN';

export type Arc160TestStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN' | 'INTERRUPTED';

export type Arc160TerminationMechanism =
  | 'application-taskkill-tree'
  | 'supervisor-win32-handle'
  | 'watchdog-win32-handle'
  | 'already-exited'
  | 'none'
  | 'unknown';

export type Arc160Terminator = 'application' | 'supervisor' | 'watchdog' | 'none' | 'unknown';

export type Arc160ProcessRole =
  | 'launcher'
  | 'power-guard'
  | 'watchdog'
  | 'supervisor'
  | 'main'
  | 'qa-host'
  | 'qa-target'
  | 'probe-window'
  | 'other';

export const ARC160_DEFAULT_SOAK_SECONDS = 6 * 60 * 60;
export const ARC160_MIN_SOAK_SECONDS = 1 * 60 * 60;
export const ARC160_MAX_SOAK_SECONDS = 12 * 60 * 60;
export const ARC160_HARD_MAX_SECONDS = 12 * 60 * 60;

export const ARC160_SOAK_INTERVALS = {
  METRICS_MS: 30_000,
  HOST_PING_MS: 5 * 60_000,
  TARGET_CYCLE_MS: 20 * 60_000,
  MAIN_RESTART_CYCLE_MS: 60 * 60_000
} as const;

export const ARC160_FAULT_SCENARIOS = [
  { id: 'G-01', title: 'Graceful Host shutdown during an active run', optional: false },
  { id: 'G-02', title: 'Forced Host termination during an active Target run with deterministic gate', optional: false },
  { id: 'G-03', title: 'Graceful Main close while Host is active', optional: false },
  { id: 'G-04', title: 'Forced Main termination while Host is active', optional: false },
  { id: 'G-05', title: 'QA pipe disconnection during RPC', optional: false },
  { id: 'G-06', title: 'Incorrect Host authentication token', optional: false },
  { id: 'G-07', title: 'Duplicate Host start and lock behavior', optional: false },
  { id: 'G-08', title: 'Forced Target termination while Host is idle', optional: false },
  { id: 'G-09', title: 'Sequential Target replacement', optional: false },
  { id: 'G-10', title: 'Run cancellation while Host remains active', optional: false },
  { id: 'G-11', title: 'Invalid RPC payload and incompatible protocol version', optional: false },
  { id: 'G-12', title: 'Unexpected Target exit during an active run', optional: false },
  { id: 'G-13', title: 'Corrupted QA scenario or plan JSON', optional: false },
  { id: 'G-14', title: 'Watchdog/deadline timeout with deterministic stalled operation', optional: false },
  { id: 'G-15', title: 'Target CDP timeout through Host RPC', optional: true }
] as const;

export type Arc160FaultScenarioId = (typeof ARC160_FAULT_SCENARIOS)[number]['id'];

export const ARC160_QA_INVOKE_CHANNELS = [
  'qa:bind-workspace',
  'qa:get-host-status',
  'qa:start-host',
  'qa:stop-host',
  'qa:generate-plan',
  'qa:start-run',
  'qa:cancel-run',
  'qa:get-run',
  'qa:list-runs',
  'qa:list-scenarios',
  'qa:promote-scenario',
  'qa:analyze-run'
] as const;

export type Arc160ControlOperation =
  | 'health'
  | 'readiness'
  | 'main.identity'
  | 'main.paths'
  | 'main.window_state'
  | 'main.screenshot'
  | 'main.graceful_close'
  | 'preload.probe'
  | 'workspace.status'
  | 'dialog.call_count'
  | 'ipc.run_probes'
  | 'gate.status';

export const ARC160_CONTROL_OPERATIONS: ReadonlySet<string> = new Set<Arc160ControlOperation>([
  'health',
  'readiness',
  'main.identity',
  'main.paths',
  'main.window_state',
  'main.screenshot',
  'main.graceful_close',
  'preload.probe',
  'workspace.status',
  'dialog.call_count',
  'ipc.run_probes',
  'gate.status'
]);

export interface Arc160ControlRequest {
  protocolVersion: 1;
  campaignToken: string;
  requestId: string;
  op: Arc160ControlOperation;
  payload?: Record<string, unknown>;
}

export interface Arc160ControlResponse<T = unknown> {
  ok: boolean;
  requestId: string;
  op: string;
  result?: T;
  error?: string;
  ts: string;
}

export interface Arc160ControlEndpointInfo {
  host: '127.0.0.1';
  port: number;
  pid: number;
  startedAt: string;
  campaignId: string;
}

export interface Arc160GateBinding {
  campaignToken: string;
  runId: string;
  stepId: string;
  sessionId: string;
  gateDir: string;
  timeoutMs: number;
}

export interface Arc160GateReadyRecord {
  schemaVersion: 1;
  campaignToken: string;
  sessionId: string;
  runId: string;
  stepId: string;
  hostPid: number;
  hostInstanceId: string | null;
  targetPid: number;
  targetUserDataDir: string;
  runStatus: string;
  createdAt: string;
}

export interface Arc160GateReleaseRecord {
  schemaVersion: 1;
  campaignToken: string;
  sessionId: string;
  runId: string;
  stepId: string;
  action: 'release' | 'abort';
  reason?: string;
  releasedAt: string;
}

export interface Arc160TargetCleanupAttribution {
  targetCleanupByApplication: boolean;
  targetCleanupBySupervisor: boolean;
  targetTerminationMechanism: Arc160TerminationMechanism;
  terminatedBy: Arc160Terminator;
}

export interface Arc160ProcessRecord {
  role: Arc160ProcessRole;
  pid: number;
  createdAtTicks: string | null;
  imagePath: string;
  commandLineHint?: string;
  runId?: string;
  parentPid?: number | null;
  startedAt: string;
  startedBy: Arc160Terminator | 'launcher';
  exitedAt?: string | null;
  exitCode?: number | null;
  terminatedBy: Arc160Terminator;
  terminationMechanism: Arc160TerminationMechanism;
  orphanDetected?: boolean;
  stillAliveAtEnd: boolean;
}

export interface Arc160TestResult {
  id: string;
  phase: string;
  name: string;
  optional: boolean;
  status: Arc160TestStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
  evidencePaths: string[];
  cleanup: Arc160TargetCleanupAttribution;
  details?: Record<string, unknown>;
}

export interface Arc160BundleManifest {
  label: 'production-baseline' | 'qa-acceptance';
  generatedAt: string;
  mainHashes: Record<string, string>;
  preloadHashes: Record<string, string>;
  rendererHashes: Record<string, string>;
  electronExeSha256: string | null;
  asarSha256: string | null;
  acceptanceSignaturesFound: string[];
  instrumented: boolean;
}

export type Arc160ComparisonStatus = 'MATCH' | 'MISMATCH' | 'UNKNOWN';

export interface Arc160ArtifactIdentityReport {
  productionBaseline: Arc160BundleManifest;
  qaAcceptance: Arc160BundleManifest;
  mainMatches: boolean;
  preloadMatches: boolean;
  rendererMatches: boolean;
  electronExeMatches: boolean;
  electronExeComparison: Arc160ComparisonStatus;
  asarMatches: boolean;
  asarComparison: Arc160ComparisonStatus;
  productionIdentical: boolean;
  instrumented: boolean;
  supervisorOutsideAsar: boolean;
  supervisorBundleSha256: string | null;
  prodOutputClean: boolean;
}

export interface Arc160HostIdentityRecord {
  instanceId: string | null;
  pid: number | null;
  processCreatedAt: string | null;
  startedAt: string | null;
  pipeName: string | null;
  verifiedByWin32: boolean;
}

export interface Arc160Report {
  schemaVersion: 1;
  taskId: 'ARC-160';
  campaignId: string;
  status: Arc160CampaignStatus;
  stopCondition: string;
  startedAt: string;
  finishedAt: string;
  requestedDurationSec: number;
  effectiveDurationSec: number;
  hardMaxDurationSec: number;
  preparationDurationSec: number;
  runtimeDurationSec: number;
  soakDurationSec: number;
  soakDurationAchieved: boolean;
  debugShortSoak: boolean;
  artifact: Arc160ArtifactIdentityReport;
  hostIdentityBeforeMainTermination: Arc160HostIdentityRecord | null;
  hostIdentityAfterMainRestart: Arc160HostIdentityRecord | null;
  sameHostInstanceAfterReconnect: boolean;
  mainProcessExitVerified: boolean;
  productionDataIntegrity: {
    verified: boolean;
    status: 'PASS' | 'FAIL' | 'BLOCKED';
    changedFiles: string[];
    addedFiles?: string[];
    removedFiles?: string[];
    modifiedFiles?: string[];
    unreadablePaths?: string[];
    overlapDetected: boolean;
    details?: string;
  };
  ipcSecurity: {
    trustedControlPassed: boolean;
    untrustedInvokeRejectedCount: number;
    untrustedInvokeTotalCount: number;
    untrustedInvokeResults: Record<string, { rejected: boolean; error?: string }>;
    pushChannelTest: {
      subscribed: boolean;
      eventDelivered: boolean;
      unsubscribed: boolean;
      postUnsubscribeDelivery: boolean;
      broadcastBehaviorNote: string;
    };
  };
  mockSkillsObserved: {
    detected: boolean;
    note: string;
  };
  targetApplicationCleanup: boolean;
  targetSupervisorCleanup: boolean;
  cleanupFailed?: Arc160ProcessRecord[];
  unexpectedProcesses: Arc160ProcessRecord[];
  resourceMetrics: {
    sampleCount: number;
    peakTotalPrivateMb: number;
    peakCpuPercent: number | null;
    peakHandles: number;
    peakThreads: number;
    lastDbSizeBytes: number | null;
    lastWalSizeBytes: number | null;
    metricsFilePath: string | null;
  };
  optionalLimitations: Array<{
    id: string;
    status: Arc160TestStatus;
    reason: string;
  }>;
  evidencePaths: string[];
  processes: Arc160ProcessRecord[];
  tests: Arc160TestResult[];
  summary: {
    mandatoryTotal: number;
    mandatoryPassed: number;
    mandatoryFailed: number;
    mandatoryBlocked: number;
    mandatoryNotRun: number;
    mandatoryInterrupted: number;
  };
}
