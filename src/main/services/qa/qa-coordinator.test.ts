import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import { MANDATORY_REGRESSION_COMMANDS } from './qa-regression-planner';

const callMock = vi.fn(async () => ({ ok: true, result: { runId: 'run_test' } }));
const connectMock = vi.fn(async () => ({ ok: true, status: { state: 'CONNECTED', protocolVersion: 1, pipeAclLimitationNote: '' } }));
const listScenariosMock = vi.fn(() => [] as any[]);

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: vi.fn() }
}));

vi.mock('./qa-host-client', () => ({
  QaHostClient: vi.fn().mockImplementation(function (this: any) {
    this.connect = connectMock;
    this.call = callMock;
    this.disconnect = vi.fn();
  })
}));

vi.mock('./qa-host-spawner', () => ({
  spawnDetachedQaHost: vi.fn(async () => ({ ok: true }))
}));

vi.mock('./qa-library-store', () => ({
  QaLibraryStore: vi.fn().mockImplementation(function (this: any) {
    this.listScenarios = listScenariosMock;
    this.listRuns = () => [];
    this.getRun = () => null;
  })
}));

import { qaCoordinator } from './qa-coordinator';

const tempDirs: string[] = [];

beforeEach(() => {
  callMock.mockClear();
  connectMock.mockClear();
  listScenariosMock.mockReset();
  listScenariosMock.mockReturnValue([]);
});

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('qa-coordinator FULL_REGRESSION enforcement', () => {
  it('ignores renderer-supplied plan on FULL_REGRESSION and rejects mode mismatch for other modes', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-coord-'));
    tempDirs.push(ws);
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'coord-ws' }), 'utf8');

    (qaCoordinator as any).boundWorkspace = {
      realPath: ws,
      workspace: { workspaceId: 'w1', name: 'coord-ws', isGitRepo: false, hasPackageJson: true, boundAt: '', displayPath: ws }
    };

    listScenariosMock.mockReturnValue([
      {
        scenarioId: 'sc_approved',
        version: 1,
        status: 'approved',
        title: 'Approved check',
        module: 'core',
        severity: 'high',
        taskIds: ['ARC-159'],
        sourcePlanId: 'p0',
        createdAt: '',
        updatedAt: '',
        caseDefinitionJson: JSON.stringify({
          id: 'c_real',
          title: 'Real approved case',
          module: 'core',
          severity: 'high',
          preconditions: [],
          timeoutMs: 10_000,
          retryPolicy: 'none',
          steps: [{ id: 's1', action: 'cmd.git_status' }],
          assertions: [{ id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true }]
        })
      }
    ]);

    const forgedPlan: QaTestPlanV1 = {
      schemaVersion: 1,
      planId: 'plan_forged',
      taskId: 'ARC-159',
      mode: 'FULL_REGRESSION',
      summary: 'Forged plan skipping approved and global checks',
      cases: [
        {
          id: 'c_fake',
          title: 'Fake only',
          module: 'fake',
          severity: 'low',
          preconditions: [],
          timeoutMs: 5_000,
          retryPolicy: 'none',
          steps: [{ id: 'sf1', action: 'cmd.git_status' }],
          assertions: [{ id: 'af1', stepId: 'sf1', type: 'process.exitCode', expected: 0, required: true }]
        }
      ]
    };

    const resReg = await qaCoordinator.startRun({
      taskId: 'ARC-159',
      description: 'attempt bypass',
      mode: 'FULL_REGRESSION',
      plan: forgedPlan
    });
    expect(resReg.ok).toBe(true);
    expect(callMock).toHaveBeenCalledTimes(1);
    const sentPlan = (callMock.mock.calls[0] as any)[1].plan as QaTestPlanV1;
    expect(sentPlan.planId).not.toBe('plan_forged');
    expect(sentPlan.cases.some((c) => c.title === 'Real approved case')).toBe(true);
    const globalCase = sentPlan.cases.find((c) => c.id === 'reg_global_checks');
    expect(globalCase).toBeDefined();
    expect(globalCase?.steps.map((s) => s.action)).toEqual([...MANDATORY_REGRESSION_COMMANDS]);

    const mismatchRes = await qaCoordinator.startRun({
      taskId: 'ARC-159',
      description: 'mode mismatch',
      mode: 'AUTO_QA',
      plan: { ...forgedPlan, mode: 'EXPLORE' }
    });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.error).toBe('INVALID_PLAN');
  });
});
