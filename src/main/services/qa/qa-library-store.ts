import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { QaTestCase, QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import type { QaAiAnalysis, QaRunRecord, QaRunSummary, QaScenarioRecord } from '../../../shared/qa/qa.types';
import type { QaPaths } from './qa-paths.util';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function assertSafeId(id: string): void {
  if (!SAFE_ID_RE.test(id)) throw new Error(`Invalid QA store id: ${id}`);
}

function writeJsonAtomic(filePath: string, data: unknown): void {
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

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class QaLibraryStore {
  constructor(private readonly paths: QaPaths) {
    fs.mkdirSync(paths.runsDir, { recursive: true });
    fs.mkdirSync(paths.plansDir, { recursive: true });
    fs.mkdirSync(paths.scenariosDir, { recursive: true });
    fs.mkdirSync(paths.evidenceRoot, { recursive: true });
  }

  public savePlan(plan: QaTestPlanV1): void {
    assertSafeId(plan.planId);
    writeJsonAtomic(path.join(this.paths.plansDir, `${plan.planId}.json`), plan);
  }

  public getPlan(planId: string): QaTestPlanV1 | null {
    if (!SAFE_ID_RE.test(planId)) return null;
    return readJsonSafe<QaTestPlanV1>(path.join(this.paths.plansDir, `${planId}.json`));
  }

  public saveRun(run: QaRunRecord): void {
    assertSafeId(run.runId);
    writeJsonAtomic(path.join(this.paths.runsDir, `${run.runId}.json`), run);
  }

  public getRun(runId: string): QaRunRecord | null {
    if (!SAFE_ID_RE.test(runId)) return null;
    return readJsonSafe<QaRunRecord>(path.join(this.paths.runsDir, `${runId}.json`));
  }

  public saveAnalysis(runId: string, analysis: QaAiAnalysis): QaRunRecord | null {
    const run = this.getRun(runId);
    if (!run) return null;
    // AI Analyst may only attach commentary — never mutate run or case status.
    const updated: QaRunRecord = { ...run, analysis };
    this.saveRun(updated);
    return updated;
  }

  public listRuns(): QaRunSummary[] {
    if (!fs.existsSync(this.paths.runsDir)) return [];
    const summaries: QaRunSummary[] = [];
    for (const file of fs.readdirSync(this.paths.runsDir)) {
      if (!file.endsWith('.json')) continue;
      const run = readJsonSafe<QaRunRecord>(path.join(this.paths.runsDir, file));
      if (!run) continue;
      let passed = 0;
      let failed = 0;
      let blocked = 0;
      let notRun = 0;
      let interrupted = 0;
      for (const c of run.cases || []) {
        if (c.status === 'PASS') passed++;
        else if (c.status === 'FAIL') failed++;
        else if (c.status === 'BLOCKED') blocked++;
        else if (c.status === 'INTERRUPTED') interrupted++;
        else notRun++;
      }
      summaries.push({
        runId: run.runId,
        taskId: run.taskId,
        mode: run.mode,
        status: run.status,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
        totalCases: run.cases?.length ?? 0,
        passed,
        failed,
        blocked,
        notRun,
        interrupted
      });
    }
    summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return summaries;
  }

  /**
   * Marks any previously RUNNING/PENDING runs as INTERRUPTED on Host startup.
   * Never automatically replays side effects or marks interrupted runs PASS.
   */
  public recoverInterruptedRuns(): number {
    if (!fs.existsSync(this.paths.runsDir)) return 0;
    let recovered = 0;
    const now = new Date().toISOString();
    for (const file of fs.readdirSync(this.paths.runsDir)) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(this.paths.runsDir, file);
      const run = readJsonSafe<QaRunRecord>(fullPath);
      if (!run || (run.status !== 'RUNNING' && run.status !== 'PENDING')) continue;
      const cases = run.cases.map((c) => {
        if (c.status === 'PASS' || c.status === 'FAIL' || c.status === 'BLOCKED') return c;
        return { ...c, status: 'INTERRUPTED' as const, finishedAt: c.finishedAt ?? now };
      });
      this.saveRun({
        ...run,
        status: 'INTERRUPTED',
        finishedAt: now,
        error: 'HOST_RESTARTED_BEFORE_COMPLETION',
        cases
      });
      recovered++;
    }
    return recovered;
  }

  public saveDraftScenario(plan: QaTestPlanV1, testCase: QaTestCase): QaScenarioRecord {
    const scenarioId = `scn_${plan.planId}_${testCase.id}`.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 72);
    assertSafeId(scenarioId);
    const now = new Date().toISOString();
    const record: QaScenarioRecord = {
      scenarioId,
      version: 1,
      status: 'draft',
      title: testCase.title,
      module: testCase.module,
      severity: testCase.severity,
      taskIds: [plan.taskId],
      sourcePlanId: plan.planId,
      createdAt: now,
      updatedAt: now,
      caseDefinitionJson: JSON.stringify(testCase)
    };
    writeJsonAtomic(path.join(this.paths.scenariosDir, `${scenarioId}.json`), record);
    return record;
  }

  public getScenario(scenarioId: string): QaScenarioRecord | null {
    if (!SAFE_ID_RE.test(scenarioId)) return null;
    return readJsonSafe<QaScenarioRecord>(path.join(this.paths.scenariosDir, `${scenarioId}.json`));
  }

  public listScenarios(): QaScenarioRecord[] {
    if (!fs.existsSync(this.paths.scenariosDir)) return [];
    const list: QaScenarioRecord[] = [];
    for (const file of fs.readdirSync(this.paths.scenariosDir)) {
      if (!file.endsWith('.json')) continue;
      const rec = readJsonSafe<QaScenarioRecord>(path.join(this.paths.scenariosDir, file));
      if (rec) list.push(rec);
    }
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }

  public promoteScenario(scenarioId: string): QaScenarioRecord | null {
    const existing = this.getScenario(scenarioId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const promoted: QaScenarioRecord = {
      ...existing,
      status: 'approved',
      version: existing.status === 'approved' ? existing.version + 1 : existing.version,
      updatedAt: now,
      approvedAt: now
    };
    writeJsonAtomic(path.join(this.paths.scenariosDir, `${scenarioId}.json`), promoted);
    return promoted;
  }

  public getRunEvidenceDir(runId: string): string {
    assertSafeId(runId);
    const dir = path.join(this.paths.evidenceRoot, runId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}
