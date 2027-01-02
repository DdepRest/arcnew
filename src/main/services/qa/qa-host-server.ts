import * as fs from 'fs';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import { QA_PIPE_ACL_LIMITATION_NOTE, QA_PROTOCOL_VERSION, type QaRpcMethod } from '../../../shared/qa/qa-protocol';
import type { QaHostStatusSnapshot } from '../../../shared/qa/qa.types';
import { acquireQaHostLock, type QaHostLockHandle } from './qa-host-lock';
import { QaLibraryStore } from './qa-library-store';
import type { QaPaths } from './qa-paths.util';
import { startQaPipeServer, type QaPipeServerHandle } from './qa-pipe-transport';
import { QaRunner } from './qa-runner';
import { QaTargetManager } from './qa-target-manager';

export interface StartQaHostServerOptions {
  paths: QaPaths;
  onRequestExit?: (exitCode: number) => void;
}

export type StartQaHostServerResult =
  | { ok: true; close: () => Promise<void>; instanceId: string }
  | { ok: false; reason: 'ALREADY_RUNNING' | 'HOST_UNRESPONSIVE' | 'HOST_ACL_FAILED' | 'LOCK_CONTENTION' | 'PIPE_ERROR' };

export async function startQaHostServer(options: StartQaHostServerOptions): Promise<StartQaHostServerResult> {
  const lockRes = await acquireQaHostLock(options.paths);
  if (!lockRes.ok) {
    return { ok: false, reason: (lockRes as { ok: false; reason: 'ALREADY_RUNNING' | 'HOST_UNRESPONSIVE' | 'HOST_ACL_FAILED' | 'LOCK_CONTENTION' }).reason };
  }
  const lock: QaHostLockHandle = lockRes.handle;
  const store = new QaLibraryStore(options.paths);
  const recovered = store.recoverInterruptedRuns();
  const targetManager = new QaTargetManager(options.paths);

  let pipe: QaPipeServerHandle | null = null;
  let shuttingDown = false;

  const runner = new QaRunner({
    store,
    targetManager,
    hostInstanceId: lock.meta.instanceId,
    onRunUpdated: (run) => pipe?.broadcastEvent('run-updated', run),
    onRunCompleted: (run) => pipe?.broadcastEvent('run-completed', run),
    onLog: (message) => pipe?.broadcastEvent('log', { message })
  });

  const getStatus = (): QaHostStatusSnapshot => ({
    state: 'CONNECTED',
    protocolVersion: QA_PROTOCOL_VERSION,
    instanceId: lock.meta.instanceId,
    startedAt: lock.meta.startedAt,
    activeRunId: runner.getActiveRunId(),
    lastHeartbeatAt: new Date().toISOString(),
    pipeAclLimitationNote: QA_PIPE_ACL_LIMITATION_NOTE
  });

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    runner.cancel();
    await targetManager.stop();
    if (pipe) {
      await pipe.close();
      pipe = null;
    }
    lock.release();
  };

  const onRequest = async (
    method: QaRpcMethod,
    payload: unknown
  ): Promise<{ ok: true; result?: unknown } | { ok: false; error: string; message?: string }> => {
    switch (method) {
      case 'host.ping':
        return { ok: true, result: { pong: true, ts: new Date().toISOString(), activeRunId: runner.getActiveRunId() } };
      case 'host.status':
        return { ok: true, result: getStatus() };
      case 'host.shutdown':
        setTimeout(() => {
          void shutdown().finally(() => options.onRequestExit?.(0));
        }, 50);
        return { ok: true, result: { shuttingDown: true } };
      case 'run.list':
        return { ok: true, result: store.listRuns() };
      case 'run.get': {
        const runId = (payload as { runId?: unknown })?.runId;
        if (typeof runId !== 'string') return { ok: false, error: 'INVALID_PAYLOAD' };
        const run = store.getRun(runId);
        return run ? { ok: true, result: run } : { ok: false, error: 'RUN_NOT_FOUND' };
      }
      case 'run.cancel': {
        const runId = (payload as { runId?: unknown })?.runId;
        const canceled = runner.cancel(typeof runId === 'string' ? runId : undefined);
        return { ok: true, result: { canceled } };
      }
      case 'run.start': {
        const p = (payload ?? {}) as {
          plan?: unknown;
          workspaceDir?: unknown;
          workspaceName?: unknown;
          taskDescription?: unknown;
        };
        const validation = validateQaTestPlan(p.plan);
        if (!validation.ok) {
          return { ok: false, error: 'INVALID_PLAN', message: validation.errors[0]?.message ?? 'Invalid QA plan' };
        }
        if (typeof p.workspaceDir !== 'string' || !fs.existsSync(p.workspaceDir)) {
          return { ok: false, error: 'WORKSPACE_INVALID', message: 'Workspace directory missing' };
        }
        const started = runner.startRun(
          validation.plan,
          p.workspaceDir,
          typeof p.workspaceName === 'string' ? p.workspaceName : 'workspace',
          typeof p.taskDescription === 'string' ? p.taskDescription : ''
        );
        return started.ok ? { ok: true, result: started.run } : { ok: false, error: (started as { ok: false; error: string }).error };
      }
      case 'scenario.list':
        return { ok: true, result: store.listScenarios() };
      case 'scenario.promote': {
        const scenarioId = (payload as { scenarioId?: unknown })?.scenarioId;
        if (typeof scenarioId !== 'string') return { ok: false, error: 'INVALID_PAYLOAD' };
        const promoted = store.promoteScenario(scenarioId);
        return promoted ? { ok: true, result: promoted } : { ok: false, error: 'SCENARIO_NOT_FOUND' };
      }
      default:
        return { ok: false, error: 'PROTOCOL_ERROR' };
    }
  };

  try {
    pipe = await startQaPipeServer({
      pipeName: options.paths.pipeName,
      instanceId: lock.meta.instanceId,
      token: lock.secret.token,
      onRequest
    });
  } catch {
    lock.release();
    return { ok: false, reason: 'PIPE_ERROR' };
  }

  if (recovered > 0) {
    pipe.broadcastEvent('log', { message: `Восстановлено прерванных запусков: ${recovered}` });
  }

  const onSignal = () => {
    void shutdown().finally(() => options.onRequestExit?.(0));
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  return {
    ok: true,
    instanceId: lock.meta.instanceId,
    close: async () => {
      process.removeListener('SIGTERM', onSignal);
      process.removeListener('SIGINT', onSignal);
      await shutdown();
    }
  };
}
