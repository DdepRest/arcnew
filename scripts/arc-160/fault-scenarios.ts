import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160FaultScenarioId,
  Arc160GateReadyRecord,
  Arc160GateReleaseRecord,
  Arc160HostIdentityRecord,
  Arc160TargetCleanupAttribution,
  Arc160TestResult,
  Arc160TestStatus
} from '../../src/shared/qa/qa-acceptance-control';
import { ARC160_FAULT_SCENARIOS } from '../../src/shared/qa/qa-acceptance-control';
import type { QaTestPlanV1 } from '../../src/shared/qa/qa-plan.schema';
import type { QaRunRecord } from '../../src/shared/qa/qa.types';
import { getQaTargetProfilePaths } from '../../src/main/services/qa/qa-paths.util';
import { buildQaPathsFromRoot } from './supervisor-helpers';
import { AcceptanceControlClient } from './control-client';
import { Arc160PipeRpcClient, readQaHostMeta } from './pipe-rpc-client';
import { ProcessLedger, terminateAndVerifyLedgerExit, writeJsonAtomicSync } from './process-ledger';
import { Win32GuardClient } from './win32-guard-client';

export interface FaultScenarioContext {
  campaignId: string;
  campaignToken: string;
  campaignRoot: string;
  qaRoot: string;
  workspaceDir: string;
  appExePath: string;
  gateDir: string;
  ledger: ProcessLedger;
  guard: Win32GuardClient;
  control: AcceptanceControlClient;
  ensureMainRunning: () => Promise<{ pid: number; createdAtTicks: string | null }>;
  gracefulCloseMain: () => Promise<{ exited: boolean; exitCode: number | null; pid: number }>;
  ensureHostRunning: (extraEnv?: Record<string, string>) => Promise<Arc160HostIdentityRecord>;
  recordHostIdentity: (label: 'before' | 'after', id: Arc160HostIdentityRecord) => void;
  heartbeat: (phase: string) => void;
}

const DEFAULT_CLEANUP: Arc160TargetCleanupAttribution = {
  targetCleanupByApplication: false,
  targetCleanupBySupervisor: false,
  targetTerminationMechanism: 'none',
  terminatedBy: 'none'
};

function getErr(res: { ok: boolean }): string {
  return 'error' in res && typeof (res as { error?: unknown }).error === 'string'
    ? ((res as { error: string }).error)
    : 'UNKNOWN_ERROR';
}

function makeActiveTargetPlan(planId: string, stepId: string): QaTestPlanV1 {
  return {
    schemaVersion: 1,
    planId,
    taskId: 'ARC-160',
    mode: 'AUTO_QA',
    summary: `ARC-160 active target fault scenario ${planId}`,
    cases: [
      {
        id: `case_${planId}`,
        title: `ARC-160 ${planId}`,
        module: 'qa-lifecycle',
        severity: 'critical',
        preconditions: [],
        timeoutMs: 180_000,
        retryPolicy: 'none',
        steps: [
          { id: stepId, action: 'target.start', timeoutMs: 30_000, critical: true },
          // Multi-second allowlisted command keeps the run RUNNING with a live Target PID deterministically.
          { id: `${stepId}_hold`, action: 'cmd.lint_standard', timeoutMs: 90_000 },
          { id: `${stepId}_ready`, action: 'ui.wait_ready', timeoutMs: 20_000, critical: true },
          { id: `${stepId}_stop`, action: 'target.stop', timeoutMs: 15_000 }
        ],
        assertions: [
          { id: `assert_${stepId}`, stepId, type: 'tool.resultCode', expected: 'TARGET_STARTED', required: true }
        ]
      }
    ]
  };
}

interface ActiveTargetMarker {
  runId: string;
  pid: number;
  startedAt: string;
  userDataDir: string;
}

async function waitForActiveTargetMarker(
  qaRoot: string,
  expectedRunId: string,
  timeoutMs = 25_000
): Promise<ActiveTargetMarker | null> {
  const markerPath = path.join(qaRoot, 'acceptance-active-target.json');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(markerPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as ActiveTargetMarker;
        if (parsed && parsed.runId === expectedRunId && typeof parsed.pid === 'number' && parsed.pid > 0) {
          return parsed;
        }
      } catch {
        // Wait for complete atomic write
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

function makeTargetPlan(planId: string, stepId: string, includeScreenshot = false): QaTestPlanV1 {
  const steps: QaTestPlanV1['cases'][number]['steps'] = [
    { id: stepId, action: 'target.start', timeoutMs: 30_000, critical: true },
    { id: `${stepId}_ready`, action: 'ui.wait_ready', timeoutMs: 30_000, critical: true }
  ];
  if (includeScreenshot) {
    steps.push({ id: `${stepId}_shot`, action: 'ui.screenshot', timeoutMs: 15_000, artifactName: `${planId}.png` });
  }
  steps.push({ id: `${stepId}_stop`, action: 'target.stop', timeoutMs: 15_000 });
  return {
    schemaVersion: 1,
    planId,
    taskId: 'ARC-160',
    mode: 'AUTO_QA',
    summary: `ARC-160 deterministic fault scenario plan ${planId}`,
    cases: [
      {
        id: `case_${planId}`,
        title: `ARC-160 ${planId}`,
        module: 'qa-lifecycle',
        severity: 'critical',
        preconditions: [],
        timeoutMs: 120_000,
        retryPolicy: 'none',
        steps,
        assertions: [
          { id: `assert_${stepId}`, stepId, type: 'tool.resultCode', expected: 'TARGET_STARTED', required: true }
        ]
      }
    ]
  };
}

function makeResult(params: {
  id: Arc160FaultScenarioId;
  status: Arc160TestStatus;
  startedMs: number;
  errorCode?: string;
  errorMessage?: string;
  evidencePaths?: string[];
  cleanup?: Partial<Arc160TargetCleanupAttribution>;
  details?: Record<string, unknown>;
}): Arc160TestResult {
  const meta = ARC160_FAULT_SCENARIOS.find((s) => s.id === params.id)!;
  return {
    id: params.id,
    phase: 'G-fault-injection',
    name: meta.title,
    optional: meta.optional,
    status: params.status,
    startedAt: new Date(params.startedMs).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - params.startedMs,
    ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    evidencePaths: params.evidencePaths ?? [],
    cleanup: { ...DEFAULT_CLEANUP, ...(params.cleanup ?? {}) },
    ...(params.details ? { details: params.details } : {})
  };
}

async function waitForGateReady(gateDir: string, runId: string, stepId: string, timeoutMs: number): Promise<Arc160GateReadyRecord | null> {
  const filePath = path.join(gateDir, `GATE_READY.${runId}.${stepId}.json`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Arc160GateReadyRecord;
      } catch {
        // Wait for complete atomic rename
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

async function waitForRunTerminal(rpc: Arc160PipeRpcClient, runId: string, timeoutMs = 45_000): Promise<QaRunRecord | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await rpc.call('run.get', { runId }, 4_000);
    if (res.ok && res.result) {
      const run = res.result as QaRunRecord;
      if (run.status !== 'RUNNING' && run.status !== 'PENDING') return run;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

async function runSingleScenario(id: Arc160FaultScenarioId, ctx: FaultScenarioContext): Promise<Arc160TestResult> {
  const startedMs = Date.now();
  const paths = buildQaPathsFromRoot(ctx.qaRoot);
  ctx.heartbeat(`fault:${id}`);

  if (id === 'G-15') {
    return makeResult({
      id,
      status: 'BLOCKED',
      startedMs,
      errorCode: 'NO_SAFE_CDP_TIMEOUT_SEAM',
      errorMessage: 'Optional scenario: no safe deterministic CDP hang injection seam exists without modifying production QaCdpAdapter.'
    });
  }

  try {
    switch (id) {
      case 'G-01': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
        const startRes = await rpc.call('run.start', {
          plan: makeActiveTargetPlan('g01_graceful_host', 's_g01'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-01 graceful host shutdown during active run'
        });
        if (!startRes.ok) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(startRes) });
        }
        const run = ('result' in startRes ? startRes.result : undefined) as QaRunRecord;
        const marker = await waitForActiveTargetMarker(ctx.qaRoot, run.runId, 25_000);
        if (!marker) {
          await rpc.call('run.cancel', { runId: run.runId }, 4_000).catch(() => {});
          rpc.disconnect();
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G01_ACTIVE_TARGET_NOT_OBSERVED', details: { runId: run.runId } });
        }
        const targetSnap = await ctx.guard.inspectProcess(marker.pid);
        if (!targetSnap.ok || targetSnap.indeterminate || !targetSnap.alive || !targetSnap.createdAtTicks) {
          rpc.disconnect();
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G01_TARGET_IDENTITY_UNAVAILABLE', details: { runId: run.runId, targetPid: marker.pid } });
        }
        ctx.ledger.registerProcess({
          role: 'qa-target',
          pid: targetSnap.pid,
          createdAtTicks: targetSnap.createdAtTicks,
          imagePath: targetSnap.imagePath || ctx.appExePath,
          runId: run.runId,
          parentPid: auth.meta.pid,
          startedBy: 'application'
        });
        const beforeCheck = await rpc.call('run.get', { runId: run.runId }, 4_000);
        const beforeRun = 'result' in beforeCheck ? (beforeCheck.result as QaRunRecord | undefined) : undefined;
        const wasRunning = beforeCheck.ok && beforeRun?.status === 'RUNNING';
        if (!wasRunning) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: 'G01_RUN_NOT_RUNNING_BEFORE_SHUTDOWN', details: { runId: run.runId, status: beforeRun?.status ?? null } });
        }

        const shutRes = await rpc.call('host.shutdown', undefined, 5_000);
        rpc.disconnect();

        const hostDeadline = Date.now() + 10_000;
        let hostExited = false;
        while (Date.now() < hostDeadline) {
          if (await ctx.guard.verifyProcessExited(auth.meta.pid, auth.meta.processCreatedAt)) {
            hostExited = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        if (hostExited) {
          ctx.ledger.markExited({
            pid: auth.meta.pid,
            createdAtTicks: auth.meta.processCreatedAt,
            exitCode: 0,
            terminatedBy: 'application',
            terminationMechanism: 'none'
          });
        }

        const lockReleased = !fs.existsSync(paths.hostLockFile);
        let targetExited = false;
        const tgtDeadline = Date.now() + 8_000;
        while (Date.now() < tgtDeadline) {
          if (await ctx.guard.verifyProcessExited(targetSnap.pid, targetSnap.createdAtTicks)) {
            targetExited = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        let appCleaned = targetExited;
        let supCleaned = false;
        if (targetExited) {
          ctx.ledger.markExited({
            pid: targetSnap.pid,
            createdAtTicks: targetSnap.createdAtTicks,
            exitCode: 0,
            terminatedBy: 'application',
            terminationMechanism: 'application-taskkill-tree'
          });
        } else {
          const term = await terminateAndVerifyLedgerExit({
            ledger: ctx.ledger,
            guard: ctx.guard,
            pid: targetSnap.pid,
            createdAtTicks: targetSnap.createdAtTicks,
            imagePath: targetSnap.imagePath || ctx.appExePath,
            expectedCmdSubstring: '--arc-qa-target',
            terminatedBy: 'supervisor',
            terminationMechanism: 'supervisor-win32-handle'
          });
          supCleaned = term.verifiedExited;
          appCleaned = false;
        }

        await ctx.ensureHostRunning();
        const postRpc = new Arc160PipeRpcClient();
        let postStatus: string | null = null;
        if ((await postRpc.connectAndAuth(paths)).ok) {
          const postRes = await postRpc.call('run.get', { runId: run.runId }, 4_000);
          if (postRes.ok && 'result' in postRes && postRes.result) {
            postStatus = (postRes.result as QaRunRecord).status;
          }
          postRpc.disconnect();
        }

        const incompleteNotPass = postStatus !== null && postStatus !== 'PASS';
        const pass = shutRes.ok && hostExited && lockReleased && targetExited && incompleteNotPass;
        return makeResult({
          id,
          status: pass ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: pass ? undefined : 'G01_GRACEFUL_SHUTDOWN_ASSERTION_FAILED',
          cleanup: {
            targetCleanupByApplication: appCleaned,
            targetCleanupBySupervisor: supCleaned,
            targetTerminationMechanism: appCleaned ? 'application-taskkill-tree' : supCleaned ? 'supervisor-win32-handle' : 'unknown',
            terminatedBy: appCleaned ? 'application' : supCleaned ? 'supervisor' : 'unknown'
          },
          details: { runId: run.runId, hostPid: auth.meta.pid, targetPid: targetSnap.pid, wasRunning, hostExited, lockReleased, targetExited, postStatus }
        });
      }

      case 'G-02': {
        // Deterministic gate test: bind barrier to exact runId/stepId/sessionId/token AFTER host.start.
        const sessionId = `g02_${crypto.randomBytes(6).toString('hex')}`;
        const prevHost = await ctx.ensureHostRunning();
        if (prevHost.pid) {
          const stopRpc = new Arc160PipeRpcClient();
          if ((await stopRpc.connectAndAuth(paths)).ok) {
            await stopRpc.call('host.shutdown', undefined, 4_000);
            stopRpc.disconnect();
            await new Promise((r) => setTimeout(r, 400));
          }
        }

        const hostMeta = await ctx.ensureHostRunning({
          ARC160_GATE_TOKEN: ctx.campaignToken,
          ARC160_GATE_RUN_ID: 'BIND_FIRST_RUN',
          ARC160_GATE_STEP_ID: 's_g02_start',
          ARC160_GATE_SESSION_ID: sessionId,
          ARC160_GATE_DIR: ctx.gateDir,
          ARC160_GATE_TIMEOUT_MS: '60000'
        });
        if (!hostMeta.pid) return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G02_HOST_START_FAILED' });

        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });

        const startRes = await rpc.call('run.start', {
          plan: makeTargetPlan('g02_forced_host', 's_g02_start'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-02 forced host termination at deterministic gate'
        });
        if (!startRes.ok) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(startRes) });
        }
        const run = startRes.result as QaRunRecord;
        const gateReady = await waitForGateReady(ctx.gateDir, run.runId, 's_g02_start', 30_000);
        if (!gateReady) {
          rpc.disconnect();
          return makeResult({
            id,
            status: 'BLOCKED',
            startedMs,
            errorCode: 'G02_GATE_READY_TIMEOUT',
            errorMessage: 'Deterministic gate requires matching runId known at Host launch; GATE_READY was not emitted.',
            details: { runId: run.runId, expectedStepId: 's_g02_start', hostPid: auth.meta.pid }
          });
        }

        // Verify Host and Target OS identities BEFORE hard-killing Host.
        const hostSnap = await ctx.guard.inspectProcess(gateReady.hostPid);
        const targetSnap = await ctx.guard.inspectProcess(gateReady.targetPid);
        if (!hostSnap.ok || hostSnap.indeterminate || !targetSnap.ok || targetSnap.indeterminate || !hostSnap.alive || !targetSnap.alive || !hostSnap.createdAtTicks || !targetSnap.createdAtTicks) {
          const releaseAbort: Arc160GateReleaseRecord = {
            schemaVersion: 1,
            campaignToken: ctx.campaignToken,
            sessionId,
            runId: gateReady.runId,
            stepId: gateReady.stepId,
            action: 'abort',
            reason: 'IDENTITY_SNAPSHOT_FAILED',
            releasedAt: new Date().toISOString()
          };
          writeJsonAtomicSync(path.join(ctx.gateDir, `GATE_RELEASE.${gateReady.runId}.${gateReady.stepId}.json`), releaseAbort);
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: 'G02_IDENTITY_VERIFY_FAILED' });
        }

        // Register real OS-inspected Target identity BEFORE terminating Host.
        ctx.ledger.registerProcess({
          role: 'qa-target',
          pid: targetSnap.pid,
          createdAtTicks: targetSnap.createdAtTicks,
          imagePath: targetSnap.imagePath || ctx.appExePath,
          runId: run.runId,
          parentPid: hostSnap.pid,
          startedBy: 'application'
        });

        const persistedBefore = await rpc.call('run.get', { runId: run.runId }, 4_000);
        const wasRunning = persistedBefore.ok && (persistedBefore.result as QaRunRecord)?.status === 'RUNNING';
        rpc.disconnect();

        // Force-terminate Host strictly by validated Win32 handle and verify exit before updating ledger.
        const killHostRes = await terminateAndVerifyLedgerExit({
          ledger: ctx.ledger,
          guard: ctx.guard,
          pid: hostSnap.pid,
          createdAtTicks: hostSnap.createdAtTicks,
          imagePath: hostSnap.imagePath || ctx.appExePath,
          expectedCmdSubstring: '--arc-qa-host',
          terminatedBy: 'supervisor',
          terminationMechanism: 'supervisor-win32-handle'
        });

        // Confirm orphan Target survives Host termination.
        const targetAfter = await ctx.guard.inspectProcess(targetSnap.pid);
        const targetSurvived = targetAfter.ok && !targetAfter.indeterminate && targetAfter.alive && targetAfter.createdAtTicks === targetSnap.createdAtTicks;
        if (targetSurvived) {
          ctx.ledger.markOrphan(targetSnap.pid, targetSnap.createdAtTicks);
        }

        // Start a fresh Host so recoverInterruptedRuns() runs.
        const recoveredHost = await ctx.ensureHostRunning();
        const recRpc = new Arc160PipeRpcClient();
        const recAuth = await recRpc.connectAndAuth(paths);
        let recoveredRun: QaRunRecord | null = null;
        if (recAuth.ok) {
          const recRes = await recRpc.call('run.get', { runId: run.runId }, 5_000);
          if (recRes.ok && 'result' in recRes) recoveredRun = recRes.result as QaRunRecord;
          recRpc.disconnect();
        }

        // Clean up orphan Target through Supervisor Win32 Process Guard with independent exit verification.
        let supCleaned = false;
        if (targetSurvived) {
          const killTargetRes = await terminateAndVerifyLedgerExit({
            ledger: ctx.ledger,
            guard: ctx.guard,
            pid: targetSnap.pid,
            createdAtTicks: targetSnap.createdAtTicks,
            imagePath: targetSnap.imagePath || ctx.appExePath,
            expectedCmdSubstring: '--arc-qa-target',
            terminatedBy: 'supervisor',
            terminationMechanism: 'supervisor-win32-handle'
          });
          supCleaned = killTargetRes.verifiedExited;
        }

        const recoveredOk =
          recoveredRun?.status === 'INTERRUPTED' &&
          recoveredRun?.error === 'HOST_RESTARTED_BEFORE_COMPLETION' &&
          recoveredRun.cases.every((c) => c.status !== 'PASS');

        // Strictly require orphan Target survived Host kill AND Supervisor cleaned and verified exit.
        const pass = wasRunning && killHostRes.verifiedExited && recoveredOk && targetSurvived && supCleaned;
        return makeResult({
          id,
          status: pass ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: pass ? undefined : 'G02_RECOVERY_ASSERTION_FAILED',
          cleanup: {
            targetCleanupByApplication: false,
            targetCleanupBySupervisor: supCleaned,
            targetTerminationMechanism: supCleaned ? 'supervisor-win32-handle' : 'unknown',
            terminatedBy: supCleaned ? 'supervisor' : 'unknown'
          },
          details: {
            runId: run.runId,
            wasRunningBeforeKill: wasRunning,
            killedHostPid: hostSnap.pid,
            hostExitVerified: killHostRes.verifiedExited,
            recoveredHostPid: recoveredHost.pid,
            orphanTargetPid: targetSnap.pid,
            targetSurvivedHostKill: targetSurvived,
            targetCleanedBySupervisor: supCleaned,
            recoveredStatus: recoveredRun?.status ?? null,
            recoveredError: recoveredRun?.error ?? null
          }
        });
      }

      case 'G-03': {
        const before = await ctx.ensureHostRunning();
        ctx.recordHostIdentity('before', before);
        const closeRes = await ctx.gracefulCloseMain();
        const afterMain = await ctx.ensureMainRunning();
        const after = await ctx.ensureHostRunning();
        ctx.recordHostIdentity('after', after);
        const sameHost =
          before.instanceId !== null &&
          before.instanceId === after.instanceId &&
          before.pid === after.pid &&
          before.processCreatedAt === after.processCreatedAt;
        return makeResult({
          id,
          status: closeRes.exited && sameHost ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: closeRes.exited && sameHost ? undefined : 'MAIN_GRACEFUL_RESTART_HOST_MISMATCH',
          details: { mainClosedPid: closeRes.pid, mainRestartedPid: afterMain.pid, before, after, sameHost }
        });
      }

      case 'G-04': {
        const before = await ctx.ensureHostRunning();
        const mainInfo = await ctx.ensureMainRunning();
        const snap = await ctx.guard.inspectProcess(mainInfo.pid);
        if (!snap.ok || snap.indeterminate || !snap.alive || !snap.createdAtTicks) {
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'MAIN_IDENTITY_UNAVAILABLE' });
        }
        const killRes = await terminateAndVerifyLedgerExit({
          ledger: ctx.ledger,
          guard: ctx.guard,
          pid: snap.pid,
          createdAtTicks: snap.createdAtTicks,
          imagePath: snap.imagePath || ctx.appExePath,
          terminatedBy: 'supervisor',
          terminationMechanism: 'supervisor-win32-handle'
        });
        const after = await ctx.ensureHostRunning();
        await ctx.ensureMainRunning();
        const sameHost =
          before.instanceId !== null &&
          before.instanceId === after.instanceId &&
          before.pid === after.pid &&
          before.processCreatedAt === after.processCreatedAt;
        return makeResult({
          id,
          status: killRes.verifiedExited && sameHost ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: killRes.verifiedExited && sameHost ? undefined : 'HOST_DIED_ON_MAIN_FORCE_KILL',
          details: { mainKilledPid: snap.pid, mainExitVerified: killRes.verifiedExited, before, after, sameHost }
        });
      }

      case 'G-05': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
        const inflight = rpc.call('host.status', undefined, 5_000);
        rpc.destroySocketAbruptly();
        await inflight;
        const reconnect = await rpc.connectAndAuth(paths);
        const ping = reconnect.ok ? await rpc.call('host.ping', undefined, 4_000) : { ok: false, error: 'RECONNECT_FAILED' };
        rpc.disconnect();
        return makeResult({
          id,
          status: reconnect.ok && ping.ok ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: reconnect.ok && ping.ok ? undefined : 'PIPE_RECONNECT_FAILED'
        });
      }

      case 'G-06': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const bad = await rpc.connectAndAuth(paths, { tokenOverride: '00'.repeat(32) });
        const rejected = !bad.ok && getErr(bad) === 'UNAUTHORIZED';
        return makeResult({
          id,
          status: rejected ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: rejected ? undefined : 'BAD_TOKEN_NOT_REJECTED',
          details: { observedError: bad.ok ? null : getErr(bad) }
        });
      }

      case 'G-07': {
        const host = await ctx.ensureHostRunning();
        const dupCode = await new Promise<number | null>((resolve) => {
          const child = spawn(ctx.appExePath, ['--arc-qa-host', `--arc-qa-root=${ctx.qaRoot}`], {
            shell: false,
            windowsHide: true,
            stdio: 'ignore'
          });
          const timer = setTimeout(() => {
            child.kill();
            resolve(null);
          }, 12_000);
          child.once('exit', (code) => {
            clearTimeout(timer);
            resolve(code);
          });
        });
        const after = readQaHostMeta(paths);
        const ok = dupCode === 0 && after?.instanceId === host.instanceId && after?.pid === host.pid;
        return makeResult({
          id,
          status: ok ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: ok ? undefined : 'DUPLICATE_HOST_LOCK_VIOLATION',
          details: { duplicateExitCode: dupCode, instanceId: host.instanceId, afterInstanceId: after?.instanceId ?? null }
        });
      }

      case 'G-08': {
        await ctx.ensureHostRunning();
        const targetPaths = getQaTargetProfilePaths('g08_idle', ctx.qaRoot);
        const profileDir = targetPaths.userDataDir;
        fs.mkdirSync(profileDir, { recursive: true });
        fs.mkdirSync(targetPaths.sessionDataDir, { recursive: true });
        const child = spawn(
          ctx.appExePath,
          ['--arc-qa-target', '--arc-qa-run-id=g08_idle', `--arc-qa-profile=${profileDir}`, `--arc-qa-root=${ctx.qaRoot}`],
          { detached: true, windowsHide: true, stdio: 'ignore', shell: false }
        );
        child.unref();
        const targetPid = child.pid ?? 0;
        if (targetPid <= 0) {
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G08_TARGET_SPAWN_FAILED' });
        }
        await new Promise((r) => setTimeout(r, 1_500));
        const snap = await ctx.guard.inspectProcess(targetPid);
        if (!snap.ok || snap.indeterminate || !snap.alive || !snap.createdAtTicks) {
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G08_TARGET_IDENTITY_UNAVAILABLE', details: { targetPid, profileDir, inspectError: snap.error ?? null } });
        }
        ctx.ledger.registerProcess({
          role: 'qa-target',
          pid: snap.pid,
          createdAtTicks: snap.createdAtTicks,
          imagePath: snap.imagePath || ctx.appExePath,
          commandLineHint: '--arc-qa-target',
          startedBy: 'supervisor'
        });
        const killRes = await terminateAndVerifyLedgerExit({
          ledger: ctx.ledger,
          guard: ctx.guard,
          pid: snap.pid,
          createdAtTicks: snap.createdAtTicks,
          imagePath: snap.imagePath || ctx.appExePath,
          expectedCmdSubstring: '--arc-qa-target',
          terminatedBy: 'supervisor',
          terminationMechanism: 'supervisor-win32-handle'
        });
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        const ping = auth.ok ? await rpc.call('host.ping', undefined, 4_000) : { ok: false, error: 'AUTH_FAILED' };
        if (auth.ok) rpc.disconnect();
        const pass = killRes.verifiedExited && ping.ok;
        return makeResult({
          id,
          status: pass ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: pass ? undefined : 'G08_FORCED_TARGET_IDLE_FAILED',
          cleanup: {
            targetCleanupByApplication: false,
            targetCleanupBySupervisor: killRes.verifiedExited,
            targetTerminationMechanism: killRes.verifiedExited ? 'supervisor-win32-handle' : 'unknown',
            terminatedBy: killRes.verifiedExited ? 'supervisor' : 'unknown'
          },
          details: { targetPid: snap.pid, profileDir, targetExitVerified: killRes.verifiedExited, hostHealthy: ping.ok }
        });
      }

      case 'G-09': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
        const r1 = await rpc.call('run.start', {
          plan: makeTargetPlan('g09_seq_1', 's_g09_1'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-09 run 1'
        });
        if (!r1.ok) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(r1) });
        }
        const done1 = await waitForRunTerminal(rpc, (r1.result as QaRunRecord).runId, 45_000);
        const r2 = await rpc.call('run.start', {
          plan: makeTargetPlan('g09_seq_2', 's_g09_2'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-09 run 2'
        });
        const done2 = r2.ok ? await waitForRunTerminal(rpc, (r2.result as QaRunRecord).runId, 45_000) : null;
        rpc.disconnect();
        const ok = done1?.status === 'PASS' && done2?.status === 'PASS';
        return makeResult({
          id,
          status: ok ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: ok ? undefined : 'SEQUENTIAL_TARGET_REPLACEMENT_FAILED',
          cleanup: {
            targetCleanupByApplication: ok,
            targetCleanupBySupervisor: false,
            targetTerminationMechanism: ok ? 'application-taskkill-tree' : 'unknown',
            terminatedBy: ok ? 'application' : 'unknown'
          },
          details: { run1Status: done1?.status ?? null, run2Status: done2?.status ?? null }
        });
      }

      case 'G-10': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
        const startRes = await rpc.call('run.start', {
          plan: makeActiveTargetPlan('g10_cancel', 's_g10'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-10 cancel active run'
        });
        if (!startRes.ok) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(startRes) });
        }
        const runId = (startRes.result as QaRunRecord).runId;
        const marker = await waitForActiveTargetMarker(ctx.qaRoot, runId, 25_000);
        if (!marker) {
          await rpc.call('run.cancel', { runId }, 5_000).catch(() => {});
          rpc.disconnect();
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G10_ACTIVE_TARGET_NOT_OBSERVED', details: { runId } });
        }
        const targetSnap = await ctx.guard.inspectProcess(marker.pid);
        if (targetSnap.ok && !targetSnap.indeterminate && targetSnap.alive && targetSnap.createdAtTicks) {
          ctx.ledger.registerProcess({
            role: 'qa-target',
            pid: targetSnap.pid,
            createdAtTicks: targetSnap.createdAtTicks,
            imagePath: targetSnap.imagePath || ctx.appExePath,
            runId,
            parentPid: auth.meta.pid,
            startedBy: 'application'
          });
        }
        const beforeCheck = await rpc.call('run.get', { runId }, 4_000);
        const beforeStatus = beforeCheck.ok && 'result' in beforeCheck && beforeCheck.result
          ? (beforeCheck.result as QaRunRecord).status
          : null;
        if (beforeStatus !== 'RUNNING') {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: 'G10_RUN_NOT_RUNNING_BEFORE_CANCEL', details: { runId, beforeStatus } });
        }
        const cancelRes = await rpc.call('run.cancel', { runId }, 5_000);
        const finalRun = await waitForRunTerminal(rpc, runId, 45_000);
        const hostPing = await rpc.call('host.ping', undefined, 4_000);
        rpc.disconnect();

        let targetExited = true;
        if (targetSnap.ok && !targetSnap.indeterminate && targetSnap.alive && targetSnap.createdAtTicks) {
          targetExited = await ctx.guard.verifyProcessExited(targetSnap.pid, targetSnap.createdAtTicks);
          if (targetExited) {
            ctx.ledger.markExited({
              pid: targetSnap.pid,
              createdAtTicks: targetSnap.createdAtTicks,
              exitCode: 0,
              terminatedBy: 'application',
              terminationMechanism: 'application-taskkill-tree'
            });
          }
        }
        const ok = cancelRes.ok && hostPing.ok && finalRun?.status === 'INTERRUPTED' && targetExited;
        return makeResult({
          id,
          status: ok ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: ok ? undefined : 'G10_CANCEL_RUN_ASSERTION_FAILED',
          cleanup: {
            targetCleanupByApplication: targetExited,
            targetCleanupBySupervisor: false,
            targetTerminationMechanism: targetExited ? 'application-taskkill-tree' : 'unknown',
            terminatedBy: targetExited ? 'application' : 'unknown'
          },
          details: { runId, beforeStatus, cancelOk: cancelRes.ok, finalStatus: finalRun?.status ?? null, hostAlive: hostPing.ok, targetExited }
        });
      }

      case 'G-11': {
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const badVer = await rpc.connectAndAuth(paths, { protocolVersionOverride: 99 });
        const okConn = await rpc.connectAndAuth(paths);
        let invalidPayloadOk = false;
        let malformedFrameOk = false;
        if (okConn.ok) {
          const badRunGet = await rpc.call('run.get', { runId: 12345 }, 4_000);
          invalidPayloadOk = !badRunGet.ok && getErr(badRunGet) === 'INVALID_PAYLOAD';
          const rawReply = await rpc.sendRawLine('NOT_JSON{{{');
          malformedFrameOk = Boolean(rawReply && rawReply.includes('PROTOCOL_ERROR'));
        }
        rpc.disconnect();
        const ok = !badVer.ok && invalidPayloadOk && malformedFrameOk;
        return makeResult({
          id,
          status: ok ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: ok ? undefined : 'INVALID_RPC_NOT_REJECTED',
          details: { badProtocolError: badVer.ok ? null : getErr(badVer), invalidPayloadOk, malformedFrameOk }
        });
      }

      case 'G-12': {
        // Kill live Target OS process during an active run before critical ui.wait_ready step.
        await ctx.ensureHostRunning();
        const rpc = new Arc160PipeRpcClient();
        const auth = await rpc.connectAndAuth(paths);
        if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
        const startRes = await rpc.call('run.start', {
          plan: makeActiveTargetPlan('g12_target_exit', 's_g12'),
          workspaceDir: ctx.workspaceDir,
          workspaceName: 'arc-160-ws',
          taskDescription: 'G-12 unexpected mid-run target exit'
        });
        if (!startRes.ok) {
          rpc.disconnect();
          return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(startRes) });
        }
        const runId = (startRes.result as QaRunRecord).runId;
        const marker = await waitForActiveTargetMarker(ctx.qaRoot, runId, 25_000);
        if (!marker) {
          await rpc.call('run.cancel', { runId }, 5_000).catch(() => {});
          rpc.disconnect();
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G12_ACTIVE_TARGET_NOT_OBSERVED', details: { runId } });
        }
        const snap = await ctx.guard.inspectProcess(marker.pid);
        if (!snap.ok || snap.indeterminate || !snap.alive || !snap.createdAtTicks) {
          rpc.disconnect();
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G12_TARGET_IDENTITY_UNAVAILABLE', details: { runId, targetPid: marker.pid } });
        }
        ctx.ledger.registerProcess({
          role: 'qa-target',
          pid: snap.pid,
          createdAtTicks: snap.createdAtTicks,
          imagePath: snap.imagePath || ctx.appExePath,
          runId,
          parentPid: auth.meta.pid,
          startedBy: 'application'
        });
        const killTarget = await terminateAndVerifyLedgerExit({
          ledger: ctx.ledger,
          guard: ctx.guard,
          pid: snap.pid,
          createdAtTicks: snap.createdAtTicks,
          imagePath: snap.imagePath || ctx.appExePath,
          expectedCmdSubstring: '--arc-qa-target',
          terminatedBy: 'supervisor',
          terminationMechanism: 'supervisor-win32-handle'
        });
        const done = await waitForRunTerminal(rpc, runId, 90_000);
        const ping = await rpc.call('host.ping', undefined, 4_000);
        rpc.disconnect();
        const pass = killTarget.verifiedExited && done !== null && done.status !== 'PASS' && ping.ok;
        return makeResult({
          id,
          status: pass ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: pass ? undefined : 'G12_MID_RUN_TARGET_KILL_FAILED',
          cleanup: {
            targetCleanupByApplication: false,
            targetCleanupBySupervisor: killTarget.verifiedExited,
            targetTerminationMechanism: killTarget.verifiedExited ? 'supervisor-win32-handle' : 'unknown',
            terminatedBy: killTarget.verifiedExited ? 'supervisor' : 'unknown'
          },
          details: { runId, targetPid: snap.pid, targetExitVerified: killTarget.verifiedExited, finalStatus: done?.status ?? null, hostAlive: ping.ok }
        });
      }

      case 'G-13': {
        fs.mkdirSync(paths.scenariosDir, { recursive: true });
        const corruptPath = path.join(paths.scenariosDir, 'scn_arc160_corrupt.json');
        fs.writeFileSync(corruptPath, '{INVALID JSON', 'utf8');
        try {
          await ctx.ensureHostRunning();
          const rpc = new Arc160PipeRpcClient();
          const auth = await rpc.connectAndAuth(paths);
          if (!auth.ok) return makeResult({ id, status: 'FAIL', startedMs, errorCode: getErr(auth) });
          const listRes = await rpc.call('scenario.list', undefined, 4_000);
          const badPlanRes = await rpc.call('run.start', { plan: { schemaVersion: 99 }, workspaceDir: ctx.workspaceDir }, 4_000);
          rpc.disconnect();
          const ok = listRes.ok && !badPlanRes.ok && getErr(badPlanRes) === 'INVALID_PLAN';
          return makeResult({
            id,
            status: ok ? 'PASS' : 'FAIL',
            startedMs,
            errorCode: ok ? undefined : 'CORRUPT_JSON_HANDLING_FAILED',
            details: { listOk: listRes.ok, badPlanError: badPlanRes.ok ? null : getErr(badPlanRes) }
          });
        } finally {
          try { fs.unlinkSync(corruptPath); } catch {}
        }
      }

      case 'G-14': {
        // Test the actual scripts/arc-160/watchdog.ps1 in an isolated stale-heartbeat fixture
        // using dummy ELECTRON_RUN_AS_NODE=1 processes so the primary campaign Supervisor is never touched.
        if (process.platform !== 'win32') {
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'WIN32_REQUIRED_FOR_WATCHDOG_FIXTURE' });
        }
        const watchdogPath = path.join(ctx.campaignRoot, 'supervisor', 'watchdog.ps1');
        const guardPath = path.join(ctx.campaignRoot, 'supervisor', 'process-guard.ps1');
        if (!fs.existsSync(watchdogPath) || !fs.existsSync(guardPath)) {
          return makeResult({
            id,
            status: 'BLOCKED',
            startedMs,
            errorCode: 'G14_WATCHDOG_SCRIPT_MISSING',
            details: { watchdogPath, guardPath }
          });
        }
        const fixtureRoot = path.join(ctx.campaignRoot, 'g14-watchdog-fixture');
        const fixtureCtrl = path.join(fixtureRoot, 'control');
        const fixtureReports = path.join(fixtureRoot, 'reports');
        fs.mkdirSync(fixtureCtrl, { recursive: true });
        fs.mkdirSync(fixtureReports, { recursive: true });
        const powerStop = path.join(fixtureCtrl, 'power-guard.stop');
        const fixtureLedgerPath = path.join(fixtureCtrl, 'process-ledger.json');
        const fixtureLedger = new ProcessLedger(fixtureLedgerPath, `${ctx.campaignId}-g14`);

        const dummyEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
        const dummySup = spawn(ctx.appExePath, ['-e', 'setInterval(() => {}, 1000)'], {
          env: dummyEnv, shell: false, windowsHide: true, stdio: 'ignore'
        });
        const dummyTarget = spawn(ctx.appExePath, ['-e', 'setInterval(() => {}, 1000)'], {
          env: dummyEnv, shell: false, windowsHide: true, stdio: 'ignore'
        });
        await new Promise((r) => setTimeout(r, 800));
        const supPid = dummySup.pid ?? 0;
        const tgtPid = dummyTarget.pid ?? 0;
        const supSnap = supPid > 0 ? await ctx.guard.inspectProcess(supPid) : null;
        const tgtSnap = tgtPid > 0 ? await ctx.guard.inspectProcess(tgtPid) : null;
        if (!supSnap?.ok || supSnap.indeterminate || !supSnap.alive || !supSnap.createdAtTicks || !tgtSnap?.ok || tgtSnap.indeterminate || !tgtSnap.alive || !tgtSnap.createdAtTicks) {
          try { dummySup.kill(); } catch {}
          try { dummyTarget.kill(); } catch {}
          return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'G14_FIXTURE_SPAWN_FAILED' });
        }

        fixtureLedger.registerProcess({
          role: 'supervisor',
          pid: supSnap.pid,
          createdAtTicks: supSnap.createdAtTicks,
          imagePath: supSnap.imagePath || ctx.appExePath,
          startedBy: 'launcher'
        });
        fixtureLedger.registerProcess({
          role: 'qa-target',
          pid: tgtSnap.pid,
          createdAtTicks: tgtSnap.createdAtTicks,
          imagePath: tgtSnap.imagePath || ctx.appExePath,
          startedBy: 'application'
        });

        writeJsonAtomicSync(path.join(fixtureCtrl, 'watchdog-heartbeat.json'), {
          schemaVersion: 1,
          campaignId: `${ctx.campaignId}-g14`,
          supervisorPid: supSnap.pid,
          supervisorCreatedAtTicks: supSnap.createdAtTicks,
          phase: 'phase-H-soak',
          activeTestId: 'G-14-STALL',
          updatedAt: new Date(Date.now() - 120_000).toISOString(),
          epochMs: Date.now() - 120_000
        });

        const wdProc = spawn(
          'powershell.exe',
          [
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', watchdogPath,
            '-CampaignRoot', fixtureRoot,
            '-CampaignId', `${ctx.campaignId}-g14`,
            '-SupervisorPid', String(supSnap.pid),
            '-SupervisorCreatedAtTicks', supSnap.createdAtTicks,
            '-SupervisorImagePath', supSnap.imagePath || ctx.appExePath,
            '-ProcessGuardPath', guardPath,
            '-PowerGuardStopFile', powerStop,
            '-HeartbeatStaleSeconds', '1',
            '-PollSeconds', '1'
          ],
          { shell: false, windowsHide: true, stdio: 'ignore' }
        );

        const emergencyJsonPath = path.join(fixtureReports, 'arc-160-report.json');
        const wdDeadline = Date.now() + 25_000;
        let wdExited = false;
        wdProc.once('exit', () => { wdExited = true; });
        while (Date.now() < wdDeadline && (!fs.existsSync(emergencyJsonPath) || !wdExited)) {
          await new Promise((r) => setTimeout(r, 250));
        }

        let emergencyStopCond: string | null = null;
        let survivorsCount = 0;
        let survivorRoles: string[] = [];
        let emCleanupFailedCount = -1;
        let emSupVerifiedExited = false;
        let emSupTerminatedBy: string | null = null;
        if (fs.existsSync(emergencyJsonPath)) {
          try {
            const em = JSON.parse(fs.readFileSync(emergencyJsonPath, 'utf8')) as {
              stopCondition?: string;
              survivingOwnedBeforeCleanup?: Array<{ role?: string }>;
              cleanupFailed?: unknown[];
              supervisorTermination?: { verifiedExited?: boolean; terminatedBy?: string };
            };
            emergencyStopCond = em.stopCondition ?? null;
            const survivorsArr = Array.isArray(em.survivingOwnedBeforeCleanup) ? em.survivingOwnedBeforeCleanup : [];
            survivorsCount = survivorsArr.length;
            survivorRoles = survivorsArr.map((s) => String(s?.role ?? 'unknown'));
            emCleanupFailedCount = Array.isArray(em.cleanupFailed) ? em.cleanupFailed.length : -1;
            emSupVerifiedExited = em.supervisorTermination?.verifiedExited === true;
            emSupTerminatedBy = em.supervisorTermination?.terminatedBy ?? null;
          } catch {}
        }

        // Verify BOTH target and hung Supervisor were terminated by Watchdog BEFORE G-14 fallback cleanup runs.
        const tgtExitedByWatchdog = await ctx.guard.verifyProcessExited(tgtSnap.pid, tgtSnap.createdAtTicks);
        const supExitedByWatchdog = await ctx.guard.verifyProcessExited(supSnap.pid, supSnap.createdAtTicks);
        const powerStopped = fs.existsSync(powerStop);

        let ledgerSupTerminatedByWatchdog = false;
        try {
          const postLedger = new ProcessLedger(fixtureLedgerPath, `${ctx.campaignId}-g14`);
          const supRec = postLedger.findLatest(supSnap.pid, supSnap.createdAtTicks);
          ledgerSupTerminatedByWatchdog = Boolean(
            supRec && !supRec.stillAliveAtEnd && supRec.terminatedBy === 'watchdog' && supRec.terminationMechanism === 'watchdog-win32-handle'
          );
        } catch {}

        // Fallback safety cleanup for any fixture process that survived Watchdog
        const cleanupLedger = new ProcessLedger(fixtureLedgerPath, `${ctx.campaignId}-g14`);
        if (!supExitedByWatchdog) {
          await terminateAndVerifyLedgerExit({
            ledger: cleanupLedger,
            guard: ctx.guard,
            pid: supSnap.pid,
            createdAtTicks: supSnap.createdAtTicks,
            imagePath: supSnap.imagePath || ctx.appExePath,
            terminatedBy: 'supervisor',
            terminationMechanism: 'supervisor-win32-handle'
          }).catch(() => {});
        }
        if (!tgtExitedByWatchdog) {
          await terminateAndVerifyLedgerExit({
            ledger: cleanupLedger,
            guard: ctx.guard,
            pid: tgtSnap.pid,
            createdAtTicks: tgtSnap.createdAtTicks,
            imagePath: tgtSnap.imagePath || ctx.appExePath,
            terminatedBy: 'supervisor',
            terminationMechanism: 'supervisor-win32-handle'
          }).catch(() => {});
        }
        if (!wdExited) {
          try { wdProc.kill(); } catch {}
        }

        const pass =
          emergencyStopCond === 'WATCHDOG_EMERGENCY:SUPERVISOR_HEARTBEAT_STALE' &&
          survivorsCount >= 2 &&
          survivorRoles.includes('supervisor') &&
          survivorRoles.includes('qa-target') &&
          tgtExitedByWatchdog &&
          supExitedByWatchdog &&
          emSupVerifiedExited &&
          emSupTerminatedBy === 'watchdog' &&
          emCleanupFailedCount === 0 &&
          ledgerSupTerminatedByWatchdog &&
          powerStopped;
        return makeResult({
          id,
          status: pass ? 'PASS' : 'FAIL',
          startedMs,
          errorCode: pass ? undefined : 'G14_WATCHDOG_FIXTURE_FAILED',
          cleanup: {
            targetCleanupByApplication: false,
            targetCleanupBySupervisor: false,
            targetTerminationMechanism: tgtExitedByWatchdog ? 'watchdog-win32-handle' : 'unknown',
            terminatedBy: tgtExitedByWatchdog ? 'watchdog' : 'unknown'
          },
          details: {
            emergencyStopCond,
            survivorsCount,
            survivorRoles,
            tgtExitedByWatchdog,
            supExitedByWatchdog,
            emSupVerifiedExited,
            emSupTerminatedBy,
            emCleanupFailedCount,
            ledgerSupTerminatedByWatchdog,
            powerStopped,
            wdExited
          }
        });
      }

      default:
        return makeResult({ id, status: 'BLOCKED', startedMs, errorCode: 'UNKNOWN_SCENARIO' });
    }
  } catch (err) {
    return makeResult({
      id,
      status: 'FAIL',
      startedMs,
      errorCode: 'SCENARIO_EXCEPTION',
      errorMessage: err instanceof Error ? err.message : String(err)
    });
  }
}

export async function runAllFaultScenarios(ctx: FaultScenarioContext): Promise<Arc160TestResult[]> {
  const results: Arc160TestResult[] = [];
  for (const spec of ARC160_FAULT_SCENARIOS) {
    results.push(await runSingleScenario(spec.id, ctx));
  }
  return results;
}
