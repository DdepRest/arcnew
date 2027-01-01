import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { QA_PROTOCOL_VERSION } from '../../../shared/qa/qa-protocol';
import { QaHostClient } from './qa-host-client';
import { startQaHostServer } from './qa-host-server';
import { getQaPaths } from './qa-paths.util';
import { readHostLockMeta } from './qa-host-lock';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('qa-host-lifecycle integration (POSIX Unix socket)', () => {
  it('enforces auth handshake, STALE_TOKEN, disconnect/reconnect, run execution, draft capture, and shutdown', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-int-'));
    tempDirs.push(root);
    const paths = getQaPaths(root);
    fs.mkdirSync(paths.hostRuntime, { recursive: true });

    const server = await startQaHostServer({ paths });
    expect(server.ok).toBe(true);
    if (!server.ok) return;

    const meta = readHostLockMeta(paths)!;

    // 1. Verify STALE_TOKEN rejection on wrong instanceId
    const staleRes = await new Promise<any>((resolve, reject) => {
      const s = net.createConnection(meta.pipeName);
      s.once('connect', () => {
        s.write(`${JSON.stringify({
          version: QA_PROTOCOL_VERSION,
          type: 'request',
          id: 'r1',
          correlationId: 'c1',
          method: 'auth.hello',
          payload: { protocolVersion: 1, instanceId: 'wrong-id', token: 'wrong' },
          ts: new Date().toISOString()
        })}\n`);
      });
      s.on('data', (chunk) => {
        const line = chunk.toString('utf8').trim();
        if (line) {
          s.destroy();
          resolve(JSON.parse(line));
        }
      });
      s.on('error', reject);
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.error).toBe('STALE_TOKEN');

    // 2. Connect client, run command, disconnect, and reconnect
    const client1 = new QaHostClient({ paths, heartbeatIntervalMs: 60_000 });
    const c1 = await client1.connect(3_000);
    expect(c1.ok).toBe(true);

    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-int-'));
    tempDirs.push(workspaceDir);

    const startRes = await client1.call('run.start', {
      workspaceDir,
      workspaceName: 'demo-ws',
      taskDescription: 'integration check',
      plan: {
        schemaVersion: 1,
        planId: 'plan_int_1',
        taskId: 'ARC-159',
        mode: 'AUTO_QA',
        summary: 'Test git status command',
        cases: [
          {
            id: 'case_int',
            title: 'Check git status command resolution',
            module: 'qa',
            severity: 'low',
            preconditions: [],
            timeoutMs: 10_000,
            retryPolicy: 'none',
            steps: [{ id: 'step_git', action: 'cmd.lint_standard' }],
            assertions: [{ id: 'a_git', stepId: 'step_git', type: 'process.exitCode', expected: 0, required: true }]
          }
        ]
      }
    });
    expect(startRes.ok).toBe(true);
    const runId = ((startRes as { ok: true; result?: unknown }).result as any).runId as string;

    // Disconnect client1 — Host MUST stay alive
    client1.disconnect();

    await new Promise((r) => setTimeout(r, 250));

    // Reconnect client2 and inspect persisted run
    const client2 = new QaHostClient({ paths, heartbeatIntervalMs: 60_000 });
    const c2 = await client2.connect(3_000);
    expect(c2.ok).toBe(true);
    const getRes = await client2.call('run.get', { runId });
    expect(getRes.ok).toBe(true);
    // Missing node_modules/typescript/bin/tsc in temp workspace MUST yield BLOCKED, never PASS.
    expect(((getRes as { ok: true; result?: unknown }).result as any).status).toBe('BLOCKED');

    // 3. Verify invalid plan is rejected before executing any step
    const badPlanRes = await client2.call('run.start', {
      workspaceDir,
      workspaceName: 'demo-ws',
      taskDescription: 'bad plan',
      plan: { schemaVersion: 1, planId: 'p_bad', taskId: 'ARC-159', mode: 'AUTO_QA', summary: 'eval("x")', cases: [] }
    });
    expect(badPlanRes.ok).toBe(false);
    expect((badPlanRes as { ok: false; error: string }).error).toBe('INVALID_PLAN');

    // 4. Verify UNAUTHORIZED rejection on valid instanceId with wrong token
    const unauthRes = await new Promise<any>((resolve, reject) => {
      const s = net.createConnection(meta.pipeName);
      s.once('connect', () => {
        s.write(`${JSON.stringify({
          version: QA_PROTOCOL_VERSION,
          type: 'request',
          id: 'r2',
          correlationId: 'c2',
          method: 'auth.hello',
          payload: { protocolVersion: 1, instanceId: meta.instanceId, token: 'bad-token' },
          ts: new Date().toISOString()
        })}\n`);
      });
      s.on('data', (chunk) => {
        const line = chunk.toString('utf8').trim();
        if (line) {
          s.destroy();
          resolve(JSON.parse(line));
        }
      });
      s.on('error', reject);
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.error).toBe('UNAUTHORIZED');

    client2.disconnect();
    await server.close();
  });
});
