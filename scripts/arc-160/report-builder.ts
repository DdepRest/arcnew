import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160CampaignStatus,
  Arc160Report,
  Arc160TestResult
} from '../../src/shared/qa/qa-acceptance-control';
import { writeJsonAtomicSync } from './process-ledger';

export function aggregateCampaignStatus(params: {
  tests: readonly Arc160TestResult[];
  soakDurationAchieved: boolean;
  debugShortSoak: boolean;
  unexpectedProcessesCount: number;
  cleanupFailedCount?: number;
  productionDataVerified?: boolean;
  productionDataStatus?: 'PASS' | 'FAIL' | 'BLOCKED';
  prodOutputClean: boolean;
}): {
  status: Arc160CampaignStatus;
  summary: Arc160Report['summary'];
  optionalLimitations: Arc160Report['optionalLimitations'];
} {
  const mandatory = params.tests.filter((t) => !t.optional);
  const optional = params.tests.filter((t) => t.optional);

  let passed = 0;
  let failed = 0;
  let blocked = 0;
  let notRun = 0;
  let interrupted = 0;

  for (const t of mandatory) {
    if (t.status === 'PASS') passed++;
    else if (t.status === 'FAIL') failed++;
    else if (t.status === 'BLOCKED') blocked++;
    else if (t.status === 'INTERRUPTED') interrupted++;
    else notRun++;
  }

  const optionalLimitations = optional
    .filter((t) => t.status !== 'PASS')
    .map((t) => ({
      id: t.id,
      status: t.status,
      reason: t.errorMessage || t.errorCode || `Optional scenario status: ${t.status}`
    }));

  const prodStatus = params.productionDataStatus ?? (params.productionDataVerified ? 'PASS' : 'FAIL');
  const cleanupFailedCount = params.cleanupFailedCount ?? 0;

  let status: Arc160CampaignStatus;
  if (mandatory.length === 0 || (passed === 0 && failed === 0 && blocked === 0 && interrupted === 0)) {
    status = 'NOT_RUN';
  } else if (
    failed > 0 ||
    params.unexpectedProcessesCount > 0 ||
    cleanupFailedCount > 0 ||
    prodStatus === 'FAIL' ||
    !params.prodOutputClean
  ) {
    status = 'FAIL';
  } else if (
    blocked > 0 ||
    interrupted > 0 ||
    notRun > 0 ||
    prodStatus === 'BLOCKED' ||
    !params.soakDurationAchieved ||
    params.debugShortSoak
  ) {
    status = 'BLOCKED';
  } else {
    status = 'PASS';
  }

  return {
    status,
    summary: {
      mandatoryTotal: mandatory.length,
      mandatoryPassed: passed,
      mandatoryFailed: failed,
      mandatoryBlocked: blocked,
      mandatoryNotRun: notRun,
      mandatoryInterrupted: interrupted
    },
    optionalLimitations
  };
}

export function renderArc160MarkdownReport(report: Arc160Report): string {
  const lines: string[] = [];
  lines.push(`# ARC-160 Unattended QA Report`);
  lines.push('');
  lines.push(`- **Campaign ID:** \`${report.campaignId}\``);
  lines.push(`- **Status:** **${report.status}**`);
  lines.push(`- **Stop Condition:** \`${report.stopCondition}\``);
  lines.push(`- **Started At:** ${report.startedAt}`);
  lines.push(`- **Finished At:** ${report.finishedAt}`);
  lines.push(`- **Requested Duration:** ${report.requestedDurationSec}s`);
  lines.push(`- **Effective Duration:** ${report.effectiveDurationSec}s (hard max: ${report.hardMaxDurationSec}s)`);
  lines.push(`- **Preparation / Runtime / Soak:** ${report.preparationDurationSec}s / ${report.runtimeDurationSec}s / ${report.soakDurationSec}s`);
  lines.push(`- **Full Soak Achieved:** ${report.soakDurationAchieved ? 'YES' : 'NO'} (debugShortSoak: ${report.debugShortSoak})`);
  lines.push('');
  lines.push(`## Artifact Identity`);
  lines.push(`- Instrumented QA Artifact: \`${report.artifact.instrumented}\``);
  lines.push(`- Production Identical: \`${report.artifact.productionIdentical}\``);
  lines.push(`- Prod Output Clean: \`${report.artifact.prodOutputClean}\``);
  lines.push(`- Main / Preload / Renderer Match: \`${report.artifact.mainMatches}\` / \`${report.artifact.preloadMatches}\` / \`${report.artifact.rendererMatches}\``);
  lines.push(`- Electron EXE / ASAR Comparison: \`${report.artifact.electronExeComparison}\` / \`${report.artifact.asarComparison}\``);
  lines.push(`- Supervisor Outside ASAR: \`${report.artifact.supervisorOutsideAsar}\``);
  lines.push('');
  lines.push(`## Lifecycle & Cleanup Attribution`);
  lines.push(`- Main Exit Verified: \`${report.mainProcessExitVerified}\``);
  lines.push(`- Same Host Instance After Main Restart: \`${report.sameHostInstanceAfterReconnect}\``);
  lines.push(`- Host Before: \`${JSON.stringify(report.hostIdentityBeforeMainTermination)}\``);
  lines.push(`- Host After: \`${JSON.stringify(report.hostIdentityAfterMainRestart)}\``);
  lines.push(`- Target Application Cleanup: \`${report.targetApplicationCleanup}\``);
  lines.push(`- Target Supervisor Cleanup: \`${report.targetSupervisorCleanup}\``);
  lines.push(`- Cleanup Failed Count: \`${report.cleanupFailed?.length ?? 0}\``);
  lines.push(`- Unexpected Surviving Processes: \`${report.unexpectedProcesses.length}\``);
  lines.push(`- Production Data Integrity: \`${report.productionDataIntegrity.status}\` (verified=\`${report.productionDataIntegrity.verified}\`, changed=\`${report.productionDataIntegrity.changedFiles.length}\`)`);
  if (report.productionDataIntegrity.details) {
    lines.push(`- Production Data Details: ${report.productionDataIntegrity.details}`);
  }
  lines.push('');
  lines.push(`## IPC Security`);
  lines.push(`- Trusted Main Control Passed: \`${report.ipcSecurity.trustedControlPassed}\``);
  lines.push(`- Untrusted Invoke Rejections: \`${report.ipcSecurity.untrustedInvokeRejectedCount}/${report.ipcSecurity.untrustedInvokeTotalCount}\``);
  lines.push(`- Push Channel (qa:event): subscribed=\`${report.ipcSecurity.pushChannelTest.subscribed}\`, delivered=\`${report.ipcSecurity.pushChannelTest.eventDelivered}\`, unsubscribed=\`${report.ipcSecurity.pushChannelTest.unsubscribed}\`, postUnsubscribeDelivery=\`${report.ipcSecurity.pushChannelTest.postUnsubscribeDelivery}\``);
  lines.push(`- Broadcast Note: ${report.ipcSecurity.pushChannelTest.broadcastBehaviorNote}`);
  lines.push(`- \`window._mockSkills\` Observed: \`${report.mockSkillsObserved.detected}\` (${report.mockSkillsObserved.note})`);
  lines.push('');
  lines.push(`## Resource Metrics`);
  lines.push(`- Samples: \`${report.resourceMetrics.sampleCount}\``);
  lines.push(`- Peak Total Private Memory (MB): \`${report.resourceMetrics.peakTotalPrivateMb.toFixed(2)}\``);
  lines.push(`- Peak CPU (%): \`${report.resourceMetrics.peakCpuPercent !== null ? report.resourceMetrics.peakCpuPercent.toFixed(2) : 'N/A'}\``);
  lines.push(`- Peak Handles / Threads: \`${report.resourceMetrics.peakHandles}\` / \`${report.resourceMetrics.peakThreads}\``);
  lines.push('');
  lines.push(`## Test Results`);
  lines.push(`| ID | Phase | Optional | Status | Duration (ms) | App Cleanup | Sup Cleanup | Mechanism | Error |`);
  lines.push(`|---|---|---|---|---:|---|---|---|---|`);
  for (const t of report.tests) {
    lines.push(
      `| ${t.id} | ${t.phase} | ${t.optional ? 'yes' : 'no'} | ${t.status} | ${t.durationMs} | ${t.cleanup.targetCleanupByApplication} | ${t.cleanup.targetCleanupBySupervisor} | ${t.cleanup.targetTerminationMechanism} | ${t.errorCode || t.errorMessage || ''} |`
    );
  }
  if (report.optionalLimitations.length > 0) {
    lines.push('');
    lines.push(`## Optional Limitations`);
    for (const lim of report.optionalLimitations) {
      lines.push(`- **${lim.id}** (${lim.status}): ${lim.reason}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function writeArc160ReportsAtomic(reportsDir: string, report: Arc160Report): { jsonPath: string; mdPath: string } {
  fs.mkdirSync(reportsDir, { recursive: true });
  const jsonPath = path.join(reportsDir, 'arc-160-report.json');
  const mdPath = path.join(reportsDir, 'arc-160-report.md');
  writeJsonAtomicSync(jsonPath, report);

  const md = renderArc160MarkdownReport(report);
  const tmpMd = `${mdPath}.${process.pid}.tmp`;
  const fd = fs.openSync(tmpMd, 'w', 0o600);
  try {
    fs.writeFileSync(fd, md, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpMd, mdPath);
  return { jsonPath, mdPath };
}
