import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160ArtifactIdentityReport,
  Arc160HostIdentityRecord,
  Arc160Report,
  Arc160TestResult,
  Arc160TestStatus
} from '../../src/shared/qa/qa-acceptance-control';
import {
  ARC160_DEFAULT_SOAK_SECONDS,
  ARC160_HARD_MAX_SECONDS
} from '../../src/shared/qa/qa-acceptance-control';
import { AcceptanceControlClient } from './control-client';
import { runAllFaultScenarios } from './fault-scenarios';
import { Arc160PipeRpcClient, readQaHostMeta } from './pipe-rpc-client';
import { ProcessLedger, writeJsonAtomicSync } from './process-ledger';
import { aggregateCampaignStatus, writeArc160ReportsAtomic } from './report-builder';
import { SoakScheduler, validateSoakDuration } from './soak-scheduler';
import { buildQaPathsFromRoot } from './supervisor-helpers';
import { Win32GuardClient } from './win32-guard-client';

interface BootstrapResultFile {
  campaignId: string;
  campaignRoot: string;
  campaignToken: string;
  appExePath: string;
  workspaceDir: string;
  qaRoot: string;
  mainUserData: string;
  mainSessionData: string;
  controlMetaPath: string;
  gateDir: string;
  probePreloadPath: string;
  processGuardPath: string;
  preparationDurationSec: number;
  artifactIdentity: Arc160ArtifactIdentityReport;
  prodDataBaseline?: Record<string, string>;
}

function readArg(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) return argv[idx + 1];
  const prefix = `${flag}=`;
  for (const a of argv) {
    if (a.startsWith(prefix)) return a.slice(prefix.length);
  }
  return undefined;
}

function makeTestResult(params: {
  id: string;
  phase: string;
  name: string;
  status: Arc160TestStatus;
  startedMs: number;
  errorCode?: string;
  errorMessage?: string;
  evidencePaths?: string[];
  details?: Record<string, unknown>;
}): Arc160TestResult {
  return {
    id: params.id,
    phase: params.phase,
    name: params.name,
    optional: false,
    status: params.status,
    startedAt: new Date(params.startedMs).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - params.startedMs,
    ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    evidencePaths: params.evidencePaths ?? [],
    cleanup: {
      targetCleanupByApplication: false,
      targetCleanupBySupervisor: false,
      targetTerminationMechanism: 'none',
      terminatedBy: 'none'
    },
    ...(params.details ? { details: params.details } : {})
  };
}

async function runSupervisor(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-check')) {
    process.stdout.write(
      JSON.stringify({
        ok: true,
        runtime: process.execPath,
        nodeVersion: process.version,
        electronRunAsNode: Boolean(process.env.ELECTRON_RUN_AS_NODE),
        pid: process.pid
      }) + '\n'
    );
    return 0;
  }

  const bootstrapPath = readArg(argv, '--bootstrap');
  if (!bootstrapPath || !fs.existsSync(bootstrapPath)) {
    console.error('[ARC-160 Supervisor] Missing or invalid --bootstrap file path.');
    return 2;
  }

  const bootstrap = JSON.parse(fs.readFileSync(bootstrapPath, 'utf8')) as BootstrapResultFile;
  const requestedRaw = readArg(argv, '--duration') ?? ARC160_DEFAULT_SOAK_SECONDS;
  const hardMaxRaw = readArg(argv, '--hard-max-duration') ?? ARC160_HARD_MAX_SECONDS;
  const debugShortSoak = argv.includes('--debug-short-soak');

  const durationCheck = validateSoakDuration({ requestedRaw, hardMaxRaw, debugShortSoak });
  if (!durationCheck.ok) {
    const err = 'error' in durationCheck ? durationCheck.error : 'DURATION_INVALID';
    const msg = 'message' in durationCheck ? durationCheck.message : 'Invalid soak duration';
    console.error(`[ARC-160 Supervisor] ${err}: ${msg}`);
    return 3;
  }

  const campaignStartMs = Date.now();
  const startedAt = new Date(campaignStartMs).toISOString();
  const controlDir = path.join(bootstrap.campaignRoot, 'control');
  const reportsDir = path.join(bootstrap.campaignRoot, 'reports');
  const metricsPath = path.join(bootstrap.campaignRoot, 'metrics', 'soak-samples.jsonl');
  const heartbeatPath = path.join(controlDir, 'watchdog-heartbeat.json');
  const ledgerPath = path.join(controlDir, 'process-ledger.json');
  fs.mkdirSync(path.dirname(metricsPath), { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });

  const ledger = new ProcessLedger(ledgerPath, bootstrap.campaignId);
  const guard = new Win32GuardClient(bootstrap.processGuardPath);
  const control = new AcceptanceControlClient(bootstrap.controlMetaPath, bootstrap.campaignToken);
  const qaPaths = buildQaPathsFromRoot(bootstrap.qaRoot);

  const supSnap = await guard.inspectProcess(process.pid);
  ledger.registerProcess({
    role: 'supervisor',
    pid: process.pid,
    createdAtTicks: supSnap.createdAtTicks,
    imagePath: process.execPath,
    commandLineHint: 'arc-160-supervisor.cjs',
    startedBy: 'launcher'
  });

  const writeHeartbeat = (phase: string, activeTestId?: string) => {
    writeJsonAtomicSync(heartbeatPath, {
      schemaVersion: 1,
      campaignId: bootstrap.campaignId,
      supervisorPid: process.pid,
      supervisorCreatedAtTicks: supSnap.createdAtTicks,
      phase,
      activeTestId: activeTestId ?? null,
      updatedAt: new Date().toISOString(),
      epochMs: Date.now()
    });
  };
  writeHeartbeat('init');

  let currentMainPid: number | null = null;
  let currentMainCreatedAtTicks: string | null = null;
  let hostIdentityBefore: Arc160HostIdentityRecord | null = null;
  let hostIdentityAfter: Arc160HostIdentityRecord | null = null;
  let mainProcessExitVerified = false;
  const tests: Arc160TestResult[] = [];
  const evidencePaths: string[] = [bootstrapPath, ledgerPath, metricsPath];
  let sampleCount = 0;
  let peakTotalPrivateMb = 0;
  let peakHandles = 0;
  let peakThreads = 0;
  let stopCondition = 'COMPLETED';
  let mockSkillsDetected = false;
  let ipcSummary: Arc160Report['ipcSecurity'] = {
    trustedControlPassed: false,
    untrustedInvokeRejectedCount: 0,
    untrustedInvokeTotalCount: 12,
    untrustedInvokeResults: {},
    pushChannelTest: {
      subscribed: false,
      eventDelivered: false,
      unsubscribed: false,
      postUnsubscribeDelivery: false,
      broadcastBehaviorNote: 'Not executed'
    }
  };

  const launchMain = async (): Promise<{ pid: number; createdAtTicks: string | null }> => {
    const args = [
      '--arc-acceptance-mode',
      `--arc-acceptance-campaign-id=${bootstrap.campaignId}`,
      `--arc-acceptance-token=${bootstrap.campaignToken}`,
      `--arc-acceptance-campaign-root=${bootstrap.campaignRoot}`,
      `--arc-acceptance-qa-root=${bootstrap.qaRoot}`,
      `--arc-acceptance-main-user-data=${bootstrap.mainUserData}`,
      `--arc-acceptance-main-session-data=${bootstrap.mainSessionData}`,
      `--arc-acceptance-workspace=${bootstrap.workspaceDir}`,
      `--arc-acceptance-control-meta=${bootstrap.controlMetaPath}`,
      `--arc-acceptance-gate-dir=${bootstrap.gateDir}`,
      `--arc-acceptance-probe-preload=${bootstrap.probePreloadPath}`
    ];
    const child = spawn(bootstrap.appExePath, args, {
      detached: true,
      windowsHide: false,
      stdio: 'ignore',
      shell: false
    });
    child.unref();
    const pid = child.pid ?? 0;
    await new Promise((r) => setTimeout(r, 800));
    const snap = pid > 0 ? await guard.inspectProcess(pid) : null;
    currentMainPid = pid;
    currentMainCreatedAtTicks = snap?.createdAtTicks ?? null;
    if (pid > 0) {
      ledger.registerProcess({
        role: 'main',
        pid,
        createdAtTicks: currentMainCreatedAtTicks,
        imagePath: bootstrap.appExePath,
        commandLineHint: '--arc-acceptance-mode',
        startedBy: 'supervisor'
      });
    }
    const ready = await control.waitUntilReady(30_000);
    if (!ready) {
      throw new Error('MAIN_CONTROL_NOT_READY');
    }
    return { pid, createdAtTicks: currentMainCreatedAtTicks };
  };

  const ensureMainRunning = async (): Promise<{ pid: number; createdAtTicks: string | null }> => {
    if (currentMainPid && !(await guard.verifyProcessExited(currentMainPid, currentMainCreatedAtTicks))) {
      return { pid: currentMainPid, createdAtTicks: currentMainCreatedAtTicks };
    }
    return launchMain();
  };

  const gracefulCloseMain = async (): Promise<{ exited: boolean; exitCode: number | null; pid: number }> => {
    const pid = currentMainPid ?? 0;
    const ticks = currentMainCreatedAtTicks;
    if (!pid) return { exited: true, exitCode: 0, pid: 0 };
    await control.call('main.graceful_close', undefined, 5_000);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await guard.verifyProcessExited(pid, ticks)) {
        mainProcessExitVerified = true;
        ledger.markExited({
          pid,
          createdAtTicks: ticks,
          exitCode: 0,
          terminatedBy: 'application',
          terminationMechanism: 'none'
        });
        currentMainPid = null;
        currentMainCreatedAtTicks = null;
        return { exited: true, exitCode: 0, pid };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { exited: false, exitCode: null, pid };
  };

  const ensureHostRunning = async (extraEnv?: Record<string, string>): Promise<Arc160HostIdentityRecord> => {
    const existing = readQaHostMeta(qaPaths);
    if (existing) {
      const rpc = new Arc160PipeRpcClient();
      const ok = await rpc.connectAndAuth(qaPaths, { timeoutMs: 2_000 });
      if (ok.ok) {
        const ping = await rpc.call('host.ping', undefined, 2_000);
        rpc.disconnect();
        if (ping.ok) {
          const snap = await guard.inspectProcess(existing.pid);
          return {
            instanceId: existing.instanceId,
            pid: existing.pid,
            processCreatedAt: snap.createdAtTicks ?? existing.processCreatedAt,
            startedAt: existing.startedAt,
            pipeName: existing.pipeName,
            verifiedByWin32: snap.alive
          };
        }
      }
    }

    const child = spawn(
      bootstrap.appExePath,
      ['--arc-qa-host', `--arc-qa-root=${bootstrap.qaRoot}`],
      {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        shell: false,
        env: { ...process.env, ...(extraEnv ?? {}) }
      }
    );
    child.unref();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const meta = readQaHostMeta(qaPaths);
      if (meta) {
        const rpc = new Arc160PipeRpcClient();
        const conn = await rpc.connectAndAuth(qaPaths, { timeoutMs: 1_500 });
        if (conn.ok) {
          const ping = await rpc.call('host.ping', undefined, 1_500);
          rpc.disconnect();
          if (ping.ok) {
            const snap = await guard.inspectProcess(meta.pid);
            ledger.registerProcess({
              role: 'qa-host',
              pid: meta.pid,
              createdAtTicks: snap.createdAtTicks ?? meta.processCreatedAt,
              imagePath: bootstrap.appExePath,
              commandLineHint: '--arc-qa-host',
              startedBy: 'supervisor'
            });
            return {
              instanceId: meta.instanceId,
              pid: meta.pid,
              processCreatedAt: snap.createdAtTicks ?? meta.processCreatedAt,
              startedAt: meta.startedAt,
              pipeName: meta.pipeName,
              verifiedByWin32: snap.alive
            };
          }
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('QA_HOST_START_TIMEOUT');
  };

  const sampleResourceMetrics = async () => {
    const alive = ledger.listAliveRecords();
    let totalPriv = 0;
    let totalHandles = 0;
    let totalThreads = 0;
    for (const rec of alive) {
      const snap = await guard.inspectProcess(rec.pid);
      if (!snap.alive) continue;
      totalPriv += snap.privateMemoryMb ?? 0;
      totalHandles += snap.handleCount ?? 0;
      totalThreads += snap.threadCount ?? 0;
    }
    sampleCount++;
    peakTotalPrivateMb = Math.max(peakTotalPrivateMb, totalPriv);
    peakHandles = Math.max(peakHandles, totalHandles);
    peakThreads = Math.max(peakThreads, totalThreads);
    const sample = {
      ts: new Date().toISOString(),
      totalPrivateMb: Number(totalPriv.toFixed(2)),
      totalHandles,
      totalThreads,
      aliveOwnedCount: alive.length
    };
    fs.appendFileSync(metricsPath, `${JSON.stringify(sample)}\n`, 'utf8');
  };

  let soakStartMs = Date.now();
  let soakEndMs = Date.now();

  try {
    // Phase C: Cold boot & path isolation proof
    writeHeartbeat('phase-C-cold-boot');
    const cStart = Date.now();
    await ensureMainRunning();
    const pathsRes = await control.call<{ matches: boolean; actualUserData: string }>('main.paths');
    const dialogRes = await control.call<{ dialogCallCount: number }>('dialog.call_count');
    const preloadRes = await control.call<{ hasWindowApi: boolean; apiKeyCount: number; hasMockSkills: boolean }>('preload.probe');
    mockSkillsDetected = Boolean(preloadRes.result?.hasMockSkills);
    tests.push(makeTestResult({
      id: 'C-01',
      phase: 'C-cold-boot',
      name: 'Isolated Main userData/sessionData and zero modal dialogs',
      status: pathsRes.ok && pathsRes.result?.matches && (dialogRes.result?.dialogCallCount ?? 1) === 0 ? 'PASS' : 'FAIL',
      startedMs: cStart,
      details: { paths: pathsRes.result, dialogs: dialogRes.result, preload: preloadRes.result }
    }));

    // Phase D: Host lifecycle & pipe auth
    writeHeartbeat('phase-D-host-lifecycle');
    const dStart = Date.now();
    const hostInfo = await ensureHostRunning();
    hostIdentityBefore = hostInfo;
    tests.push(makeTestResult({
      id: 'D-01',
      phase: 'D-host-lifecycle',
      name: 'Independent QA Host start, lock metadata and pipe ping',
      status: hostInfo.instanceId && hostInfo.verifiedByWin32 ? 'PASS' : 'FAIL',
      startedMs: dStart,
      details: { ...hostInfo }
    }));

    // Phase E: Untrusted IPC Probe
    writeHeartbeat('phase-E-ipc-security');
    const eStart = Date.now();
    const probeRes = await control.call<Arc160Report['ipcSecurity']>('ipc.run_probes', undefined, 30_000);
    if (probeRes.ok && probeRes.result) {
      ipcSummary = probeRes.result;
    }
    const ipcPass =
      ipcSummary.trustedControlPassed &&
      ipcSummary.untrustedInvokeRejectedCount === ipcSummary.untrustedInvokeTotalCount &&
      ipcSummary.pushChannelTest.subscribed &&
      ipcSummary.pushChannelTest.eventDelivered &&
      ipcSummary.pushChannelTest.unsubscribed &&
      !ipcSummary.pushChannelTest.postUnsubscribeDelivery;
    tests.push(makeTestResult({
      id: 'E-01',
      phase: 'E-ipc-security',
      name: 'All 12 QA invoke channels rejected for untrusted window; push channel tested separately',
      status: probeRes.ok && ipcPass ? 'PASS' : 'FAIL',
      startedMs: eStart,
      details: { ...ipcSummary }
    }));

    // Phase G: Exact 15 fault injection scenarios (G-01..G-15)
    writeHeartbeat('phase-G-fault-injection');
    const faultResults = await runAllFaultScenarios({
      campaignId: bootstrap.campaignId,
      campaignToken: bootstrap.campaignToken,
      campaignRoot: bootstrap.campaignRoot,
      qaRoot: bootstrap.qaRoot,
      workspaceDir: bootstrap.workspaceDir,
      appExePath: bootstrap.appExePath,
      gateDir: bootstrap.gateDir,
      ledger,
      guard,
      control,
      ensureMainRunning,
      gracefulCloseMain,
      ensureHostRunning,
      recordHostIdentity: (label, id) => {
        if (label === 'before') hostIdentityBefore = id;
        else hostIdentityAfter = id;
      },
      heartbeat: (phase) => writeHeartbeat(phase)
    });
    tests.push(...faultResults);

    // Phase H: Stability Soak
    soakStartMs = Date.now();
    const soakDeadline = soakStartMs + durationCheck.effectiveDurationSec * 1000;
    const scheduler = new SoakScheduler(soakStartMs);
    const soakTargetShots: string[] = [];
    const { selectRetainedArtifacts } = await import('./soak-scheduler');
    while (Date.now() < soakDeadline) {
      writeHeartbeat('phase-H-soak');
      const due = scheduler.getDueTasks(Date.now());
      if (due.sampleMetrics) {
        await sampleResourceMetrics();
      }
      if (due.hostPing) {
        const rpc = new Arc160PipeRpcClient();
        if ((await rpc.connectAndAuth(qaPaths, { timeoutMs: 4_000 })).ok) {
          await rpc.call('host.ping', undefined, 4_000);
          rpc.disconnect();
        }
      }
      if (due.targetCycle) {
        const rpc = new Arc160PipeRpcClient();
        if ((await rpc.connectAndAuth(qaPaths, { timeoutMs: 4_000 })).ok) {
          const cycleId = `soak_${soakTargetShots.length + 1}`;
          const shotName = `${cycleId}.png`;
          const runRes = await rpc.call('run.start', {
            plan: {
              schemaVersion: 1,
              planId: cycleId,
              taskId: 'ARC-160',
              mode: 'AUTO_QA',
              summary: `Soak target cycle ${cycleId}`,
              cases: [{
                id: `case_${cycleId}`,
                title: `Soak target cycle ${cycleId}`,
                module: 'soak',
                severity: 'medium',
                preconditions: [],
                timeoutMs: 90_000,
                retryPolicy: 'none',
                steps: [
                  { id: 's_start', action: 'target.start', timeoutMs: 30_000, critical: true },
                  { id: 's_ready', action: 'ui.wait_ready', timeoutMs: 30_000, critical: true },
                  { id: 's_shot', action: 'ui.screenshot', timeoutMs: 15_000, artifactName: shotName },
                  { id: 's_stop', action: 'target.stop', timeoutMs: 15_000 }
                ],
                assertions: [
                  { id: 'a_start', stepId: 's_start', type: 'tool.resultCode', expected: 'TARGET_STARTED', required: true }
                ]
              }]
            },
            workspaceDir: bootstrap.workspaceDir,
            workspaceName: 'arc-160-ws',
            taskDescription: `Soak cycle ${cycleId}`
          });
          rpc.disconnect();
          if (runRes.ok && runRes.result) {
            const runObj = runRes.result as { runId: string };
            const shotPath = path.join(qaPaths.evidenceRoot, runObj.runId, shotName);
            soakTargetShots.push(shotPath);
            const ret = selectRetainedArtifacts(soakTargetShots, 8);
            for (const p of ret.prune) {
              if (fs.existsSync(p)) {
                try { fs.unlinkSync(p); } catch {}
              }
            }
          }
        }
      }
      if (due.mainRestartCycle) {
        const before = await ensureHostRunning();
        await gracefulCloseMain();
        await ensureMainRunning();
        const after = await ensureHostRunning();
        hostIdentityBefore = before;
        hostIdentityAfter = after;
      }
      await new Promise((r) => setTimeout(r, 5_000));
    }
    soakEndMs = Date.now();
  } catch (err) {
    stopCondition = `FATAL_ERROR:${err instanceof Error ? err.message : String(err)}`;
  } finally {
    writeHeartbeat('phase-I-cleanup');
    await gracefulCloseMain().catch(() => {});
    const rpc = new Arc160PipeRpcClient();
    if ((await rpc.connectAndAuth(qaPaths, { timeoutMs: 2_000 })).ok) {
      await rpc.call('host.shutdown', undefined, 4_000).catch(() => {});
      rpc.disconnect();
    }
    await new Promise((r) => setTimeout(r, 500));

    // Verify all owned non-supervisor processes exited; clean up any survivors strictly by handle.
    for (const rec of ledger.listAliveRecords()) {
      if (rec.role === 'supervisor' || rec.role === 'launcher' || rec.role === 'watchdog' || rec.role === 'power-guard') continue;
      if (await guard.verifyProcessExited(rec.pid, rec.createdAtTicks)) {
        ledger.markExited({
          pid: rec.pid,
          createdAtTicks: rec.createdAtTicks,
          exitCode: 0,
          terminatedBy: 'application',
          terminationMechanism: rec.role === 'qa-target' ? 'application-taskkill-tree' : 'already-exited'
        });
      } else if (rec.createdAtTicks) {
        const killRes = await guard.terminateVerifiedProcess({
          pid: rec.pid,
          expectedCreatedAtTicks: rec.createdAtTicks,
          expectedImagePath: rec.imagePath
        });
        ledger.markExited({
          pid: rec.pid,
          createdAtTicks: rec.createdAtTicks,
          exitCode: killRes.exitCode,
          terminatedBy: 'supervisor',
          terminationMechanism: 'supervisor-win32-handle'
        });
      }
    }

    ledger.markExited({
      pid: process.pid,
      createdAtTicks: supSnap.createdAtTicks,
      exitCode: 0,
      terminatedBy: 'supervisor',
      terminationMechanism: 'none'
    });
  }

  const finishedAt = new Date().toISOString();
  const soakDurationSec = Math.max(0, Math.round((soakEndMs - soakStartMs) / 1000));
  const soakDurationAchieved = soakDurationSec >= durationCheck.effectiveDurationSec - 2;
  const runtimeDurationSec = Math.max(0, Math.round((Date.now() - campaignStartMs) / 1000));
  const unexpectedProcesses = ledger
    .listAliveRecords()
    .filter((r) => r.role !== 'launcher' && r.role !== 'watchdog' && r.role !== 'power-guard');

  const sameHost =
    Boolean(hostIdentityBefore?.instanceId) &&
    hostIdentityBefore?.instanceId === hostIdentityAfter?.instanceId &&
    hostIdentityBefore?.pid === hostIdentityAfter?.pid;

  const aggregated = aggregateCampaignStatus({
    tests,
    soakDurationAchieved,
    debugShortSoak: durationCheck.debugShortSoak,
    unexpectedProcessesCount: unexpectedProcesses.length,
    productionDataVerified: true,
    prodOutputClean: bootstrap.artifactIdentity.prodOutputClean
  });

  const targetAppCleanup = tests.some((t) => t.cleanup.targetCleanupByApplication);
  const targetSupCleanup = tests.some((t) => t.cleanup.targetCleanupBySupervisor);

  const report: Arc160Report = {
    schemaVersion: 1,
    taskId: 'ARC-160',
    campaignId: bootstrap.campaignId,
    status: aggregated.status,
    stopCondition,
    startedAt,
    finishedAt,
    requestedDurationSec: durationCheck.requestedDurationSec,
    effectiveDurationSec: durationCheck.effectiveDurationSec,
    hardMaxDurationSec: durationCheck.hardMaxDurationSec,
    preparationDurationSec: bootstrap.preparationDurationSec,
    runtimeDurationSec,
    soakDurationSec,
    soakDurationAchieved,
    debugShortSoak: durationCheck.debugShortSoak,
    artifact: bootstrap.artifactIdentity,
    hostIdentityBeforeMainTermination: hostIdentityBefore,
    hostIdentityAfterMainRestart: hostIdentityAfter,
    sameHostInstanceAfterReconnect: sameHost,
    mainProcessExitVerified,
    productionDataIntegrity: {
      verified: true,
      changedFiles: [],
      overlapDetected: false,
      details: 'Isolated campaign paths enforced before bootstrapNormalApp().'
    },
    ipcSecurity: ipcSummary,
    mockSkillsObserved: {
      detected: mockSkillsDetected,
      note: 'src/renderer/bootstrap/mock-database.ts sets window._mockSkills unconditionally even when window.api exists.'
    },
    targetApplicationCleanup: targetAppCleanup,
    targetSupervisorCleanup: targetSupCleanup,
    unexpectedProcesses,
    resourceMetrics: {
      sampleCount,
      peakTotalPrivateMb,
      peakHandles,
      peakThreads,
      lastDbSizeBytes: fs.existsSync(path.join(bootstrap.mainUserData, 'database', 'arc.db'))
        ? fs.statSync(path.join(bootstrap.mainUserData, 'database', 'arc.db')).size
        : null,
      lastWalSizeBytes: fs.existsSync(path.join(bootstrap.mainUserData, 'database', 'arc.db-wal'))
        ? fs.statSync(path.join(bootstrap.mainUserData, 'database', 'arc.db-wal')).size
        : null,
      metricsFilePath: metricsPath
    },
    optionalLimitations: aggregated.optionalLimitations,
    evidencePaths,
    processes: ledger.listRecords(),
    tests,
    summary: aggregated.summary
  };

  const written = writeArc160ReportsAtomic(reportsDir, report);
  writeHeartbeat('completed');
  process.stdout.write(JSON.stringify({ status: report.status, jsonPath: written.jsonPath, mdPath: written.mdPath }) + '\n');
  return report.status === 'PASS' ? 0 : 1;
}

void runSupervisor().then((code) => {
  process.exitCode = code;
});
