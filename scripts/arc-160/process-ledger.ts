import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160ProcessRecord,
  Arc160ProcessRole,
  Arc160TerminationMechanism,
  Arc160Terminator
} from '../../src/shared/qa/qa-acceptance-control';

export interface ProcessLedgerDocument {
  schemaVersion: 1;
  campaignId: string;
  updatedAt: string;
  records: Arc160ProcessRecord[];
}

export function writeJsonAtomicSync(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

export class ProcessLedger {
  private doc: ProcessLedgerDocument;

  constructor(
    private readonly filePath: string,
    campaignId: string
  ) {
    this.doc = this.loadOrInit(campaignId);
  }

  private loadOrInit(campaignId: string): ProcessLedgerDocument {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as ProcessLedgerDocument;
        if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.records)) {
          return parsed;
        }
      }
    } catch {
      // Rebuild fresh ledger if previous file was unreadable
    }
    const fresh: ProcessLedgerDocument = {
      schemaVersion: 1,
      campaignId,
      updatedAt: new Date().toISOString(),
      records: []
    };
    this.persist(fresh);
    return fresh;
  }

  private persist(doc: ProcessLedgerDocument = this.doc): void {
    doc.updatedAt = new Date().toISOString();
    writeJsonAtomicSync(this.filePath, doc);
  }

  public registerProcess(entry: {
    role: Arc160ProcessRole;
    pid: number;
    createdAtTicks: string | null;
    imagePath: string;
    commandLineHint?: string;
    runId?: string;
    parentPid?: number | null;
    startedBy: Arc160Terminator | 'launcher';
  }): Arc160ProcessRecord {
    const existing = this.doc.records.find(
      (r) => r.pid === entry.pid && r.createdAtTicks === entry.createdAtTicks && r.role === entry.role
    );
    if (existing) return existing;

    const record: Arc160ProcessRecord = {
      role: entry.role,
      pid: entry.pid,
      createdAtTicks: entry.createdAtTicks,
      imagePath: entry.imagePath,
      ...(entry.commandLineHint ? { commandLineHint: entry.commandLineHint } : {}),
      ...(entry.runId ? { runId: entry.runId } : {}),
      ...(entry.parentPid !== undefined ? { parentPid: entry.parentPid } : {}),
      startedAt: new Date().toISOString(),
      startedBy: entry.startedBy,
      exitedAt: null,
      exitCode: null,
      terminatedBy: 'none',
      terminationMechanism: 'none',
      stillAliveAtEnd: true
    };
    this.doc.records.push(record);
    this.persist();
    return record;
  }

  public markOrphan(pid: number, createdAtTicks: string | null): boolean {
    const rec = this.findLatest(pid, createdAtTicks);
    if (!rec) return false;
    rec.orphanDetected = true;
    this.persist();
    return true;
  }

  public markExited(params: {
    pid: number;
    createdAtTicks: string | null;
    exitCode: number | null;
    terminatedBy: Arc160Terminator;
    terminationMechanism: Arc160TerminationMechanism;
  }): boolean {
    const rec = this.findLatest(params.pid, params.createdAtTicks);
    if (!rec) return false;
    rec.exitedAt = new Date().toISOString();
    rec.exitCode = params.exitCode;
    rec.terminatedBy = params.terminatedBy;
    rec.terminationMechanism = params.terminationMechanism;
    rec.stillAliveAtEnd = false;
    this.persist();
    return true;
  }

  public findLatest(pid: number, createdAtTicks?: string | null): Arc160ProcessRecord | null {
    for (let i = this.doc.records.length - 1; i >= 0; i--) {
      const r = this.doc.records[i];
      if (r.pid !== pid) continue;
      if (createdAtTicks !== undefined && r.createdAtTicks !== createdAtTicks) continue;
      return r;
    }
    return null;
  }

  public listRecords(): Arc160ProcessRecord[] {
    return this.doc.records.map((r) => ({ ...r }));
  }

  public listAliveRecords(): Arc160ProcessRecord[] {
    return this.doc.records.filter((r) => r.stillAliveAtEnd).map((r) => ({ ...r }));
  }

  public getDocument(): ProcessLedgerDocument {
    return {
      ...this.doc,
      records: this.listRecords()
    };
  }
}

export function isMatchingProcessIdentity(
  ledgerRecord: Pick<Arc160ProcessRecord, 'pid' | 'createdAtTicks' | 'imagePath'>,
  actual: { pid: number; createdAtTicks: string | null; imagePath: string | null }
): boolean {
  if (ledgerRecord.pid !== actual.pid) return false;
  if (!ledgerRecord.createdAtTicks || !actual.createdAtTicks) return false;
  if (ledgerRecord.createdAtTicks !== actual.createdAtTicks) return false;
  if (!actual.imagePath) return false;
  return path.normalize(ledgerRecord.imagePath).toLowerCase() === path.normalize(actual.imagePath).toLowerCase();
}

export interface TerminateAndVerifyResult {
  verifiedExited: boolean;
  outcome: 'TERMINATED' | 'ALREADY_EXITED' | 'IDENTITY_MISMATCH' | 'ACCESS_DENIED' | 'ERROR' | 'STILL_ALIVE';
  exitCode: number | null;
  error?: string;
}

/**
 * Terminates a campaign-owned process strictly via verified Win32 handle and
 * marks it exited in the ProcessLedger ONLY after independent exit confirmation.
 * If termination fails, mismatches identity, or exit cannot be verified, the
 * ledger record remains alive so unexpectedProcesses blocks PASS.
 */
export async function terminateAndVerifyLedgerExit(params: {
  ledger: ProcessLedger;
  guard: {
    terminateVerifiedProcess: (opts: {
      pid: number;
      expectedCreatedAtTicks: string;
      expectedImagePath: string;
      expectedCmdSubstring?: string;
      exitCode?: number;
      waitMs?: number;
    }) => Promise<{ ok: boolean; outcome: 'TERMINATED' | 'ALREADY_EXITED' | 'IDENTITY_MISMATCH' | 'ACCESS_DENIED' | 'ERROR'; exitCode: number | null; error?: string }>;
    verifyProcessExited: (pid: number, expectedCreatedAtTicks?: string | null) => Promise<boolean>;
  };
  pid: number;
  createdAtTicks: string;
  imagePath: string;
  expectedCmdSubstring?: string;
  terminatedBy: Arc160Terminator;
  terminationMechanism: Arc160TerminationMechanism;
}): Promise<TerminateAndVerifyResult> {
  const killRes = await params.guard.terminateVerifiedProcess({
    pid: params.pid,
    expectedCreatedAtTicks: params.createdAtTicks,
    expectedImagePath: params.imagePath,
    ...(params.expectedCmdSubstring ? { expectedCmdSubstring: params.expectedCmdSubstring } : {})
  });
  const acceptedOutcome = killRes.ok && (killRes.outcome === 'TERMINATED' || killRes.outcome === 'ALREADY_EXITED');
  if (!acceptedOutcome) {
    return {
      verifiedExited: false,
      outcome: killRes.outcome,
      exitCode: killRes.exitCode,
      error: killRes.error ?? `TERMINATION_${killRes.outcome}`
    };
  }

  const exited = await params.guard.verifyProcessExited(params.pid, params.createdAtTicks);
  if (!exited) {
    return {
      verifiedExited: false,
      outcome: 'STILL_ALIVE',
      exitCode: killRes.exitCode,
      error: 'PROCESS_STILL_ALIVE_AFTER_TERMINATE'
    };
  }

  params.ledger.markExited({
    pid: params.pid,
    createdAtTicks: params.createdAtTicks,
    exitCode: killRes.exitCode,
    terminatedBy: params.terminatedBy,
    terminationMechanism: killRes.outcome === 'ALREADY_EXITED' ? 'already-exited' : params.terminationMechanism
  });
  return {
    verifiedExited: true,
    outcome: killRes.outcome,
    exitCode: killRes.exitCode
  };
}
