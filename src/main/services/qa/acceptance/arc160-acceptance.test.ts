import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARC160_DEFAULT_SOAK_SECONDS,
  ARC160_FAULT_SCENARIOS,
  type Arc160BundleManifest,
  type Arc160Report,
  type Arc160TestResult
} from '../../../../shared/qa/qa-acceptance-control';
import { compareBundleManifests } from '../../../../../scripts/arc-160/artifact-identity';
import {
  isMatchingProcessIdentity,
  ProcessLedger,
  terminateAndVerifyLedgerExit
} from '../../../../../scripts/arc-160/process-ledger';
import {
  captureProductionBaselineManifest,
  getCanonicalProductionRoots,
  verifyProductionIntegrity
} from '../../../../../scripts/arc-160/production-integrity';
import { Win32GuardClient } from '../../../../../scripts/arc-160/win32-guard-client';
import { getQaTargetProfilePaths, validateStrictTargetIsolation } from '../qa-paths.util';
import {
  aggregateCampaignStatus,
  renderArc160MarkdownReport
} from '../../../../../scripts/arc-160/report-builder';
import {
  selectRetainedArtifacts,
  SoakScheduler,
  validateSoakDuration
} from '../../../../../scripts/arc-160/soak-scheduler';
import {
  activateAcceptanceSession,
  clearAcceptanceSessionForTests,
  markAcceptanceWorkspaceBound,
  parseAcceptanceModeArgs,
  validateAcceptanceWorkspacePath
} from './acceptance-config';
import {
  buildGateFilePaths,
  clearAcceptanceGate,
  waitAtAcceptanceGate
} from './acceptance-gate';

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    isPackaged: false
  },
  BrowserWindow: {
    getAllWindows: () => []
  }
}));

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTestResult(overrides: Partial<Arc160TestResult> = {}): Arc160TestResult {
  return {
    id: overrides.id ?? 'G-01',
    phase: overrides.phase ?? 'G-fault-injection',
    name: overrides.name ?? 'Test',
    optional: overrides.optional ?? false,
    status: overrides.status ?? 'PASS',
    startedAt: '2027-01-01T00:00:00.000Z',
    finishedAt: '2027-01-01T00:00:01.000Z',
    durationMs: 1000,
    evidencePaths: [],
    cleanup: overrides.cleanup ?? {
      targetCleanupByApplication: false,
      targetCleanupBySupervisor: false,
      targetTerminationMechanism: 'none',
      terminatedBy: 'none'
    },
    ...(overrides.errorCode ? { errorCode: overrides.errorCode } : {}),
    ...(overrides.errorMessage ? { errorMessage: overrides.errorMessage } : {})
  };
}

afterEach(() => {
  clearAcceptanceGate();
  clearAcceptanceSessionForTests();
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('ARC-160 QA root override & workspace binding', () => {
  it('enforces one-time pre-init QA root override rules', async () => {
    vi.resetModules();
    const { qaCoordinator: c1 } = await import('../qa-coordinator');
    const tmp = makeTmp('arc160-root-');
    expect(c1.setQaRootOverride('relative/path').ok).toBe(false);
    expect(c1.setQaRootOverride('').ok).toBe(false);
    expect(c1.setQaRootOverride(tmp).ok).toBe(true);
    expect(c1.setQaRootOverride(path.join(tmp, 'other')).ok).toBe(false);

    vi.resetModules();
    const { qaCoordinator: c2 } = await import('../qa-coordinator');
    void c2.getBoundWorkspaceStatusForAcceptance();
    const afterInit = c2.setQaRootOverride(tmp);
    expect(afterInit.ok).toBe(false);
  });

  it('rejects acceptance workspace binding when disabled or outside campaign root', async () => {
    vi.resetModules();
    vi.stubGlobal('__ARC_QA_ACCEPTANCE__', false);
    const { qaCoordinator: coord } = await import('../qa-coordinator');
    const tmp = makeTmp('arc160-ws-');
    const disabledRes = await coord.setBoundWorkspaceForAcceptance(tmp);
    expect(disabledRes.ok).toBe(false);

    vi.stubGlobal('__ARC_QA_ACCEPTANCE__', true);
    const inactiveRes = await coord.setBoundWorkspaceForAcceptance(tmp);
    expect(inactiveRes.ok).toBe(false);

    const campaignRoot = path.join(tmp, 'campaign');
    const wsDir = path.join(campaignRoot, 'workspace');
    fs.mkdirSync(wsDir, { recursive: true });
    const token = 'ab'.repeat(32);
    const parsed = parseAcceptanceModeArgs([
      '--arc-acceptance-mode',
      '--arc-acceptance-campaign-id=arc160-unit-test',
      `--arc-acceptance-token=${token}`,
      `--arc-acceptance-campaign-root=${campaignRoot}`,
      `--arc-acceptance-qa-root=${path.join(campaignRoot, 'qa')}`,
      `--arc-acceptance-main-user-data=${path.join(campaignRoot, 'main', 'userData')}`,
      `--arc-acceptance-main-session-data=${path.join(campaignRoot, 'main', 'sessionData')}`,
      `--arc-acceptance-workspace=${wsDir}`,
      `--arc-acceptance-control-meta=${path.join(campaignRoot, 'control', 'endpoint.json')}`,
      `--arc-acceptance-gate-dir=${path.join(campaignRoot, 'control', 'gate')}`,
      `--arc-acceptance-probe-preload=${path.join(campaignRoot, 'probe.cjs')}`
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(activateAcceptanceSession(parsed.config).ok).toBe(true);

    expect(validateAcceptanceWorkspacePath(tmp).ok).toBe(false);
    expect(validateAcceptanceWorkspacePath(path.join(campaignRoot, 'other')).ok).toBe(false);
    expect(validateAcceptanceWorkspacePath(wsDir).ok).toBe(true);

    const linkPath = path.join(campaignRoot, 'ws-link');
    fs.symlinkSync(wsDir, linkPath);
    expect(validateAcceptanceWorkspacePath(linkPath).ok).toBe(false);

    expect(markAcceptanceWorkspaceBound().ok).toBe(true);
    expect(markAcceptanceWorkspaceBound().ok).toBe(false);
  });
});

describe('ARC-160 deterministic G-02 gate barrier', () => {
  it('captures real runId with BIND_FIRST_RUN, consumes once, and releases cleanly', async () => {
    const gateDir = makeTmp('arc160-gate-');
    const token = 'cd'.repeat(32);
    const controller = new AbortController();
    const binding = {
      campaignToken: token,
      runId: 'BIND_FIRST_RUN',
      stepId: 's_g02_start',
      sessionId: 'sess_1',
      gateDir,
      timeoutMs: 2_000
    };

    const mismatchStep = await waitAtAcceptanceGate({
      runId: 'run_real_1',
      stepId: 'other_step',
      hostInstanceId: 'h1',
      targetPid: 111,
      targetUserDataDir: gateDir,
      runStatus: 'RUNNING',
      signal: controller.signal,
      bindingOverride: binding
    });
    expect(mismatchStep).toEqual({ ok: true, status: 'NOT_APPLICABLE' });

    const { readyPath, releasePath } = buildGateFilePaths(gateDir, 'run_real_1', 's_g02_start');
    const waitPromise = waitAtAcceptanceGate({
      runId: 'run_real_1',
      stepId: 's_g02_start',
      hostInstanceId: 'h1',
      targetPid: 222,
      targetUserDataDir: gateDir,
      runStatus: 'RUNNING',
      signal: controller.signal,
      bindingOverride: binding,
      pollIntervalMs: 25
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(fs.existsSync(readyPath)).toBe(true);
    const ready = JSON.parse(fs.readFileSync(readyPath, 'utf8'));
    expect(ready.runId).toBe('run_real_1');

    fs.writeFileSync(
      releasePath,
      JSON.stringify({
        schemaVersion: 1,
        campaignToken: token,
        sessionId: 'sess_1',
        runId: 'run_real_1',
        stepId: 's_g02_start',
        action: 'release',
        releasedAt: new Date().toISOString()
      }),
      'utf8'
    );

    const released = await waitPromise;
    expect(released).toEqual({ ok: true, status: 'RELEASED' });

    const second = await waitAtAcceptanceGate({
      runId: 'run_real_2',
      stepId: 's_g02_start',
      hostInstanceId: 'h1',
      targetPid: 333,
      targetUserDataDir: gateDir,
      runStatus: 'RUNNING',
      signal: controller.signal,
      bindingOverride: binding
    });
    expect(second).toEqual({ ok: true, status: 'NOT_APPLICABLE' });
  });

  it('rejects malformed release, token mismatch, abort action, signal abort, and timeout', async () => {
    const gateDir = makeTmp('arc160-gate-err-');
    const token = 'ef'.repeat(32);
    const baseBinding = {
      campaignToken: token,
      runId: 'run_a',
      stepId: 's_a',
      sessionId: 'sess_a',
      gateDir,
      timeoutMs: 300
    };

    const { releasePath } = buildGateFilePaths(gateDir, 'run_a', 's_a');
    fs.writeFileSync(releasePath, '{BROKEN', 'utf8');
    const malformed = await waitAtAcceptanceGate({
      runId: 'run_a', stepId: 's_a', hostInstanceId: null, targetPid: 1, targetUserDataDir: gateDir,
      runStatus: 'RUNNING', signal: new AbortController().signal, bindingOverride: baseBinding, pollIntervalMs: 20
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.status).toBe('INVALID_RELEASE');

    clearAcceptanceGate();
    fs.writeFileSync(releasePath, JSON.stringify({
      schemaVersion: 1, campaignToken: '00'.repeat(32), sessionId: 'sess_a', runId: 'run_a',
      stepId: 's_a', action: 'release', releasedAt: new Date().toISOString()
    }), 'utf8');
    const badTok = await waitAtAcceptanceGate({
      runId: 'run_a', stepId: 's_a', hostInstanceId: null, targetPid: 1, targetUserDataDir: gateDir,
      runStatus: 'RUNNING', signal: new AbortController().signal, bindingOverride: baseBinding, pollIntervalMs: 20
    });
    expect(badTok.ok).toBe(false);
    if (!badTok.ok) expect(badTok.status).toBe('INVALID_RELEASE');

    clearAcceptanceGate();
    fs.writeFileSync(releasePath, JSON.stringify({
      schemaVersion: 1, campaignToken: token, sessionId: 'sess_a', runId: 'run_a',
      stepId: 's_a', action: 'abort', reason: 'TEST_ABORT', releasedAt: new Date().toISOString()
    }), 'utf8');
    const aborted = await waitAtAcceptanceGate({
      runId: 'run_a', stepId: 's_a', hostInstanceId: null, targetPid: 1, targetUserDataDir: gateDir,
      runStatus: 'RUNNING', signal: new AbortController().signal, bindingOverride: baseBinding, pollIntervalMs: 20
    });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.status).toBe('ABORTED');

    clearAcceptanceGate();
    fs.unlinkSync(releasePath);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const sigAbort = await waitAtAcceptanceGate({
      runId: 'run_a', stepId: 's_a', hostInstanceId: null, targetPid: 1, targetUserDataDir: gateDir,
      runStatus: 'RUNNING', signal: ac.signal, bindingOverride: baseBinding, pollIntervalMs: 20
    });
    expect(sigAbort.ok).toBe(false);
    if (!sigAbort.ok) expect(sigAbort.status).toBe('ABORTED');

    clearAcceptanceGate();
    const timedOut = await waitAtAcceptanceGate({
      runId: 'run_a', stepId: 's_a', hostInstanceId: null, targetPid: 1, targetUserDataDir: gateDir,
      runStatus: 'RUNNING', signal: new AbortController().signal, bindingOverride: { ...baseBinding, timeoutMs: 120 }, pollIntervalMs: 20
    });
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) expect(timedOut.status).toBe('TIMEOUT');
  });
});

describe('ARC-160 process ledger, soak duration, report & artifact invariants', () => {
  it('tracks process ownership, orphan state, cleanup attribution, and PID reuse mismatch', () => {
    const dir = makeTmp('arc160-ledger-');
    const ledger = new ProcessLedger(path.join(dir, 'ledger.json'), 'arc160-t1');
    const rec = ledger.registerProcess({
      role: 'qa-target',
      pid: 4242,
      createdAtTicks: '133700001',
      imagePath: 'C:\\arc\\A.R.C..exe',
      startedBy: 'application'
    });
    expect(rec.stillAliveAtEnd).toBe(true);
    ledger.markOrphan(4242, '133700001');
    expect(ledger.listAliveRecords().length).toBe(1);
    expect(ledger.listAliveRecords()[0].orphanDetected).toBe(true);

    expect(isMatchingProcessIdentity(rec, { pid: 4242, createdAtTicks: '133700001', imagePath: 'c:\\arc\\a.r.c..exe' })).toBe(true);
    expect(isMatchingProcessIdentity(rec, { pid: 4242, createdAtTicks: '999999999', imagePath: 'c:\\arc\\a.r.c..exe' })).toBe(false);

    ledger.markExited({
      pid: 4242,
      createdAtTicks: '133700001',
      exitCode: 1,
      terminatedBy: 'supervisor',
      terminationMechanism: 'supervisor-win32-handle'
    });
    expect(ledger.listAliveRecords()).toHaveLength(0);
    expect(ledger.listRecords()[0].terminatedBy).toBe('supervisor');
  });

  it('validates soak durations strictly without silent truncation and schedules cycles', () => {
    const def = validateSoakDuration({});
    expect(def.ok).toBe(true);
    if (def.ok) expect(def.effectiveDurationSec).toBe(ARC160_DEFAULT_SOAK_SECONDS);

    const over = validateSoakDuration({ requestedRaw: '13h', hardMaxRaw: '12h' });
    expect(over.ok).toBe(false);
    if (!over.ok && 'error' in over) expect(over.error).toBe('DURATION_EXCEEDS_HARD_MAX');

    const tooShort = validateSoakDuration({ requestedRaw: '10m', debugShortSoak: false });
    expect(tooShort.ok).toBe(false);

    const debugShort = validateSoakDuration({ requestedRaw: '10m', debugShortSoak: true });
    expect(debugShort.ok).toBe(true);

    const sched = new SoakScheduler(0);
    expect(sched.getDueTasks(0).sampleMetrics).toBe(true);
    expect(sched.getDueTasks(20 * 60_000).targetCycle).toBe(true);
    expect(sched.getDueTasks(60 * 60_000).mainRestartCycle).toBe(true);

    const retained = selectRetainedArtifacts(['s0', 's1', 's2', 's3', 's4'], 3);
    expect(retained.keep).toEqual(['s0', 's3', 's4']);
    expect(retained.prune).toEqual(['s1', 's2']);
  });

  it('keeps exactly 15 fault IDs, enforces status aggregation, and keeps productionIdentical=false when instrumented', () => {
    expect(ARC160_FAULT_SCENARIOS).toHaveLength(15);
    expect(ARC160_FAULT_SCENARIOS[0].id).toBe('G-01');
    expect(ARC160_FAULT_SCENARIOS[14].id).toBe('G-15');
    expect(ARC160_FAULT_SCENARIOS[14].optional).toBe(true);

    const g15Blocked = makeTestResult({ id: 'G-15', optional: true, status: 'BLOCKED', errorCode: 'NO_SAFE_CDP_TIMEOUT_SEAM' });
    const passAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' }), g15Blocked],
      soakDurationAchieved: true,
      debugShortSoak: false,
      unexpectedProcessesCount: 0,
      productionDataVerified: true,
      prodOutputClean: true
    });
    expect(passAgg.status).toBe('PASS');
    expect(passAgg.optionalLimitations).toHaveLength(1);

    const shortAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' })],
      soakDurationAchieved: false,
      debugShortSoak: true,
      unexpectedProcessesCount: 0,
      productionDataVerified: true,
      prodOutputClean: true
    });
    expect(shortAgg.status).toBe('BLOCKED');

    const dirtyAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' })],
      soakDurationAchieved: true,
      debugShortSoak: false,
      unexpectedProcessesCount: 1,
      productionDataVerified: true,
      prodOutputClean: false
    });
    expect(dirtyAgg.status).toBe('FAIL');

    const pb: Arc160BundleManifest = {
      label: 'production-baseline',
      generatedAt: '2027-01-01T00:00:00.000Z',
      mainHashes: { 'index.js': 'aaa' },
      preloadHashes: { 'index.js': 'bbb' },
      rendererHashes: { 'index.html': 'ccc' },
      electronExeSha256: null,
      asarSha256: null,
      acceptanceSignaturesFound: [],
      instrumented: false
    };
    const qa: Arc160BundleManifest = {
      ...pb,
      label: 'qa-acceptance',
      mainHashes: { 'index.js': 'aaa' },
      electronExeSha256: 'exe1',
      asarSha256: 'asar1',
      acceptanceSignaturesFound: ['bootstrapAcceptanceMain'],
      instrumented: true
    };
    const diff = compareBundleManifests({ productionBaseline: pb, qaAcceptance: qa, supervisorOutsideAsar: true });
    expect(diff.preloadMatches).toBe(true);
    expect(diff.rendererMatches).toBe(true);
    expect(diff.electronExeComparison).toBe('UNKNOWN');
    expect(diff.asarComparison).toBe('UNKNOWN');
    expect(diff.electronExeMatches).toBe(false);
    expect(diff.asarMatches).toBe(false);
    expect(diff.productionIdentical).toBe(false);
    expect(diff.prodOutputClean).toBe(true);

    const pbClean = { ...pb, electronExeSha256: 'exe1', asarSha256: 'asar1' };
    const qaClean = { ...qa, acceptanceSignaturesFound: [], instrumented: false };
    const matchDiff = compareBundleManifests({ productionBaseline: pbClean, qaAcceptance: qaClean, supervisorOutsideAsar: true });
    expect(matchDiff.electronExeComparison).toBe('MATCH');
    expect(matchDiff.asarComparison).toBe('MATCH');
    expect(matchDiff.productionIdentical).toBe(true);

    const pbMismatch = { ...pb, electronExeSha256: 'exe-other', asarSha256: 'asar1' };
    const misDiff = compareBundleManifests({ productionBaseline: pbMismatch, qaAcceptance: qaClean, supervisorOutsideAsar: true });
    expect(misDiff.electronExeComparison).toBe('MISMATCH');
    expect(misDiff.productionIdentical).toBe(false);

    const prodBlockedAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' })],
      soakDurationAchieved: true,
      debugShortSoak: false,
      unexpectedProcessesCount: 0,
      productionDataStatus: 'BLOCKED',
      prodOutputClean: true
    });
    expect(prodBlockedAgg.status).toBe('BLOCKED');

    const prodFailAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' })],
      soakDurationAchieved: true,
      debugShortSoak: false,
      unexpectedProcessesCount: 0,
      productionDataStatus: 'FAIL',
      prodOutputClean: true
    });
    expect(prodFailAgg.status).toBe('FAIL');

    const cleanupFailAgg = aggregateCampaignStatus({
      tests: [makeTestResult({ id: 'G-01', status: 'PASS' })],
      soakDurationAchieved: true,
      debugShortSoak: false,
      unexpectedProcessesCount: 0,
      cleanupFailedCount: 1,
      productionDataStatus: 'PASS',
      prodOutputClean: true
    });
    expect(cleanupFailAgg.status).toBe('FAIL');

    const report: Arc160Report = {
      schemaVersion: 1,
      taskId: 'ARC-160',
      campaignId: 'arc160-unit',
      status: passAgg.status,
      stopCondition: 'COMPLETED',
      startedAt: '2027-01-01T00:00:00.000Z',
      finishedAt: '2027-01-01T06:00:00.000Z',
      requestedDurationSec: ARC160_DEFAULT_SOAK_SECONDS,
      effectiveDurationSec: ARC160_DEFAULT_SOAK_SECONDS,
      hardMaxDurationSec: 43_200,
      debugShortSoak: false,
      preparationDurationSec: 60,
      runtimeDurationSec: 120,
      soakDurationSec: ARC160_DEFAULT_SOAK_SECONDS,
      soakDurationAchieved: true,
      artifact: diff,
      hostIdentityBeforeMainTermination: null,
      hostIdentityAfterMainRestart: null,
      mainProcessExitVerified: true,
      sameHostInstanceAfterReconnect: true,
      targetApplicationCleanup: true,
      targetSupervisorCleanup: false,
      productionDataIntegrity: { verified: true, status: 'PASS', changedFiles: [], overlapDetected: false },
      ipcSecurity: {
        trustedControlPassed: true,
        untrustedInvokeRejectedCount: 12,
        untrustedInvokeTotalCount: 12,
        untrustedInvokeResults: {},
        pushChannelTest: {
          subscribed: true, eventDelivered: true, unsubscribed: true,
          postUnsubscribeDelivery: false, broadcastBehaviorNote: 'note'
        }
      },
      mockSkillsObserved: { detected: false, note: 'none' },
      cleanupFailed: [],
      unexpectedProcesses: [],
      resourceMetrics: {
        sampleCount: 1,
        peakTotalPrivateMb: 100,
        peakCpuPercent: 12.5,
        peakHandles: 50,
        peakThreads: 10,
        lastDbSizeBytes: 0,
        lastWalSizeBytes: 0,
        metricsFilePath: 'm.jsonl'
      },
      evidencePaths: [],
      processes: [],
      summary: passAgg.summary,
      optionalLimitations: passAgg.optionalLimitations,
      tests: [makeTestResult({
        id: 'G-02',
        status: 'PASS',
        cleanup: {
          targetCleanupByApplication: false,
          targetCleanupBySupervisor: true,
          targetTerminationMechanism: 'supervisor-win32-handle',
          terminatedBy: 'supervisor'
        }
      })]
    };
    const md = renderArc160MarkdownReport(report);
    expect(md).toContain('Production Identical: `false`');
    expect(md).toContain('supervisor-win32-handle');
    expect(md).toContain('`UNKNOWN` / `UNKNOWN`');
    expect(md).toContain('Peak CPU (%): `12.50`');
  });

  it('keeps ledger record alive when termination fails or exit cannot be verified', async () => {
    const dir = makeTmp('arc160-term-verify-');
    const ledger = new ProcessLedger(path.join(dir, 'ledger.json'), 'arc160-term');
    ledger.registerProcess({
      role: 'qa-target',
      pid: 7001,
      createdAtTicks: '100',
      imagePath: 'C:\\arc\\A.R.C..exe',
      startedBy: 'application'
    });

    const mismatchRes = await terminateAndVerifyLedgerExit({
      ledger,
      guard: {
        terminateVerifiedProcess: async () => ({ ok: false, outcome: 'IDENTITY_MISMATCH', exitCode: null, error: 'TICKS_MISMATCH' }),
        verifyProcessExited: async () => true
      },
      pid: 7001,
      createdAtTicks: '100',
      imagePath: 'C:\\arc\\A.R.C..exe',
      terminatedBy: 'supervisor',
      terminationMechanism: 'supervisor-win32-handle'
    });
    expect(mismatchRes.verifiedExited).toBe(false);
    expect(ledger.listAliveRecords()).toHaveLength(1);

    const stillAliveRes = await terminateAndVerifyLedgerExit({
      ledger,
      guard: {
        terminateVerifiedProcess: async () => ({ ok: true, outcome: 'TERMINATED', exitCode: 1 }),
        verifyProcessExited: async () => false
      },
      pid: 7001,
      createdAtTicks: '100',
      imagePath: 'C:\\arc\\A.R.C..exe',
      terminatedBy: 'supervisor',
      terminationMechanism: 'supervisor-win32-handle'
    });
    expect(stillAliveRes.verifiedExited).toBe(false);
    expect(stillAliveRes.outcome).toBe('STILL_ALIVE');
    expect(ledger.listAliveRecords()).toHaveLength(1);

    const okRes = await terminateAndVerifyLedgerExit({
      ledger,
      guard: {
        terminateVerifiedProcess: async () => ({ ok: true, outcome: 'TERMINATED', exitCode: 1 }),
        verifyProcessExited: async () => true
      },
      pid: 7001,
      createdAtTicks: '100',
      imagePath: 'C:\\arc\\A.R.C..exe',
      terminatedBy: 'supervisor',
      terminationMechanism: 'supervisor-win32-handle'
    });
    expect(okRes.verifiedExited).toBe(true);
    expect(ledger.listAliveRecords()).toHaveLength(0);
    expect(ledger.listRecords()[0].terminatedBy).toBe('supervisor');
  });

  it('verifies production data integrity read-only (PASS, FAIL on diff/overlap, BLOCKED on missing/symlink)', () => {
    const tmp = makeTmp('arc160-prod-int-');
    const prodRoot = path.join(tmp, 'prod');
    const campaignRoot = path.join(tmp, 'campaign');
    fs.mkdirSync(prodRoot, { recursive: true });
    fs.mkdirSync(campaignRoot, { recursive: true });
    const fileA = path.join(prodRoot, 'state.json');
    fs.writeFileSync(fileA, '{"ok":true}', 'utf8');

    const missing = verifyProductionIntegrity({ baseline: null, campaignRoot });
    expect(missing.status).toBe('BLOCKED');
    expect(missing.verified).toBe(false);

    const baseline = captureProductionBaselineManifest([prodRoot]);
    const clean = verifyProductionIntegrity({ baseline, campaignRoot });
    expect(clean.status).toBe('PASS');
    expect(clean.verified).toBe(true);

    const overlap = verifyProductionIntegrity({ baseline, campaignRoot: path.join(prodRoot, 'nested-campaign') });
    expect(overlap.status).toBe('FAIL');
    expect(overlap.overlapDetected).toBe(true);

    fs.writeFileSync(fileA, '{"ok":false}', 'utf8');
    const modified = verifyProductionIntegrity({ baseline, campaignRoot });
    expect(modified.status).toBe('FAIL');
    expect(modified.modifiedFiles).toHaveLength(1);

    const fileB = path.join(prodRoot, 'extra.txt');
    fs.writeFileSync(fileB, 'new', 'utf8');
    const added = verifyProductionIntegrity({ baseline, campaignRoot });
    expect(added.addedFiles).toHaveLength(1);

    fs.unlinkSync(fileA);
    fs.unlinkSync(fileB);
    const removed = verifyProductionIntegrity({ baseline, campaignRoot });
    expect(removed.status).toBe('FAIL');
    expect(removed.removedFiles).toHaveLength(1);

    fs.writeFileSync(fileA, '{"ok":true}', 'utf8');
    fs.symlinkSync(fileA, path.join(prodRoot, 'link.json'));
    const symlinkRes = verifyProductionIntegrity({ baseline, campaignRoot });
    expect(symlinkRes.status).toBe('BLOCKED');
    expect(symlinkRes.unreadablePaths.length).toBeGreaterThan(0);
  });

  it('covers portable production data roots and fails closed on missing/unreadable discovery', () => {
    const tmp = makeTmp('arc160-portable-');
    const repoDir = path.join(tmp, 'repo');
    const installedExe = path.join(tmp, 'installed', 'A.R.C..exe');
    const explicitData = path.join(tmp, 'custom-data');
    const roots = getCanonicalProductionRoots(
      { APPDATA: path.join(tmp, 'AppData'), LOCALAPPDATA: path.join(tmp, 'Local'), ProgramFiles: path.join(tmp, 'PF') },
      tmp,
      { repoRoot: repoDir, appExePath: installedExe, explicitProductionDataDirs: [explicitData] }
    );
    expect(roots).toContain(path.resolve(repoDir, 'data'));
    expect(roots).toContain(path.resolve(path.dirname(installedExe), 'data'));
    expect(roots).toContain(path.resolve(explicitData));
    expect(roots).toContain(path.resolve(tmp, 'Local', 'Programs', 'A.R.C.', 'data'));

    const prodDataDir = path.join(tmp, 'prod-data');
    fs.mkdirSync(prodDataDir, { recursive: true });
    fs.writeFileSync(path.join(prodDataDir, 'settings.json'), '{"v":1}', 'utf8');

    const undetected = captureProductionBaselineManifest([prodDataDir], { portableDataDirDetected: false });
    expect(verifyProductionIntegrity({ baseline: undetected, campaignRoot: path.join(tmp, 'camp') }).status).toBe('BLOCKED');

    const withDiscErr = captureProductionBaselineManifest([prodDataDir], {
      portableDataDirDetected: true,
      discoveryErrors: ['reparse_root:' + prodDataDir]
    });
    expect(verifyProductionIntegrity({ baseline: withDiscErr, campaignRoot: path.join(tmp, 'camp') }).status).toBe('BLOCKED');

    const rootLink = path.join(tmp, 'prod-data-link');
    fs.symlinkSync(prodDataDir, rootLink);
    const rootLinkBaseline = captureProductionBaselineManifest([rootLink], { portableDataDirDetected: true });
    expect(verifyProductionIntegrity({ baseline: rootLinkBaseline, campaignRoot: path.join(tmp, 'camp') }).status).toBe('BLOCKED');
  });

  it('never treats failed or indeterminate Process Guard inspection as exited and validates G-08 target profile path', async () => {
    const client = new Win32GuardClient('/unused/process-guard.ps1');
    const spy = vi.spyOn(client, 'inspectProcess');

    spy.mockResolvedValueOnce({
      ok: false, pid: 999, alive: false, indeterminate: true,
      imagePath: null, createdAtTicks: null, commandLine: null, parentPid: null, error: 'WIN32_ERROR_5'
    });
    expect(await client.verifyProcessExited(999, '100')).toBe(false);

    spy.mockResolvedValueOnce({
      ok: false, pid: 999, alive: false,
      imagePath: null, createdAtTicks: null, commandLine: null, parentPid: null, error: 'INSPECT_FAILED'
    });
    expect(await client.verifyProcessExited(999, '100')).toBe(false);

    spy.mockResolvedValueOnce({
      ok: true, pid: 999, alive: true, indeterminate: false,
      imagePath: 'C:\\arc\\A.R.C..exe', createdAtTicks: '100', commandLine: null, parentPid: null
    });
    expect(await client.verifyProcessExited(999, '100')).toBe(false);

    spy.mockResolvedValueOnce({
      ok: true, pid: 999, alive: true, indeterminate: false,
      imagePath: 'C:\\other.exe', createdAtTicks: '200', commandLine: null, parentPid: null
    });
    expect(await client.verifyProcessExited(999, '100')).toBe(true);

    spy.mockResolvedValueOnce({
      ok: true, pid: 999, alive: false, indeterminate: false,
      imagePath: null, createdAtTicks: null, commandLine: null, parentPid: null
    });
    expect(await client.verifyProcessExited(999, '100')).toBe(true);

    const qaRoot = makeTmp('arc160-g08-');
    const g08Paths = getQaTargetProfilePaths('g08_idle', qaRoot);
    fs.mkdirSync(g08Paths.userDataDir, { recursive: true });
    expect(validateStrictTargetIsolation({
      runId: 'g08_idle',
      profileDir: g08Paths.userDataDir,
      qaRoot
    }).ok).toBe(true);
    expect(validateStrictTargetIsolation({
      runId: 'g08_idle',
      profileDir: path.join(qaRoot, 'profiles', 'g08_idle_target'),
      qaRoot
    }).ok).toBe(false);
  });
});
