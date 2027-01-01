import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: any[]) => any>();
let isTrusted = true;

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn);
    })
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => undefined),
    getAllWindows: vi.fn(() => [])
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
  },
  app: {
    isPackaged: false,
    getAppPath: vi.fn(() => process.cwd())
  }
}));

vi.mock('../services/approval.service', () => ({
  approvalService: {
    isTrustedSender: vi.fn(() => ({ trusted: isTrusted, reason: isTrusted ? undefined : 'UNTRUSTED_ORIGIN' }))
  }
}));

vi.mock('../services/qa/qa-coordinator', () => ({
  qaCoordinator: {
    bindWorkspace: vi.fn(async () => ({ ok: true, value: { workspaceId: 'w1' } })),
    getHostStatus: vi.fn(async () => ({ ok: true, value: { state: 'STOPPED' } })),
    startHost: vi.fn(async () => ({ ok: true, value: { state: 'CONNECTED' } })),
    stopHost: vi.fn(async () => ({ ok: true, value: { stopped: true } })),
    generatePlan: vi.fn(async () => ({ ok: true, value: { schemaVersion: 1 } })),
    startRun: vi.fn(async () => ({ ok: true, value: { runId: 'run_1' } })),
    cancelRun: vi.fn(async () => ({ ok: true, value: { canceled: true } })),
    getRun: vi.fn(async () => ({ ok: true, value: { runId: 'run_1' } })),
    listRuns: vi.fn(async () => ({ ok: true, value: [] })),
    listScenarios: vi.fn(async () => ({ ok: true, value: [] })),
    promoteScenario: vi.fn(async () => ({ ok: true, value: { scenarioId: 's1' } })),
    analyzeRun: vi.fn(async () => ({ ok: true, value: { summary: 'ok' } }))
  }
}));

import { registerQaIpc } from './qa.ipc';

describe('qa.ipc security and validation', () => {
  beforeEach(() => {
    handlers.clear();
    isTrusted = true;
    registerQaIpc();
  });

  it('registers all 12 qa:* handlers and rejects untrusted senders on every handler', async () => {
    const expected = [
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
    ];
    expect(Array.from(handlers.keys()).sort()).toEqual(expected.sort());

    isTrusted = false;
    for (const ch of expected) {
      const res = await handlers.get(ch)!({ sender: {} }, { taskId: 'ARC-159', description: 'x', mode: 'AUTO_QA' });
      expect(res.ok, `${ch} must reject untrusted sender`).toBe(false);
    }
  });

  it('validates payloads for qa:generate-plan and qa:get-run', async () => {
    const badPlan = await handlers.get('qa:generate-plan')!({ sender: {} }, { taskId: '', mode: 'INVALID' });
    expect(badPlan).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });

    const badRunId = await handlers.get('qa:get-run')!({ sender: {} }, '../etc/passwd');
    expect(badRunId).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
  });

  it('forwards valid exclusiveProviderId without extra secrets and rejects malformed exclusiveProviderId', async () => {
    const { qaCoordinator } = await import('../services/qa/qa-coordinator');
    const genMock = qaCoordinator.generatePlan as unknown as ReturnType<typeof vi.fn>;
    genMock.mockClear();

    const okRes = await handlers.get('qa:generate-plan')!({ sender: {} }, {
      taskId: 'ARC-159',
      description: 'exclusive routing check',
      mode: 'AUTO_QA',
      modelSettings: {
        activeModelKey: 'openrouter',
        exclusiveProviderId: 'openrouter-primary',
        apiKey: 'sk-must-be-dropped',
        endpoint: 'https://evil.example'
      }
    });
    expect(okRes.ok).toBe(true);
    const forwarded = genMock.mock.calls[0][0].modelSettings;
    expect(forwarded).toEqual({
      activeModelKey: 'openrouter',
      exclusiveProviderId: 'openrouter-primary'
    });
    expect('apiKey' in forwarded).toBe(false);
    expect('endpoint' in forwarded).toBe(false);

    const badRes = await handlers.get('qa:generate-plan')!({ sender: {} }, {
      taskId: 'ARC-159',
      description: 'bad exclusive id',
      mode: 'AUTO_QA',
      modelSettings: { exclusiveProviderId: 'bad id!!!' }
    });
    expect(badRes).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(genMock).toHaveBeenCalledTimes(1);
  });
});
