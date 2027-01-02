import { app, BrowserWindow, dialog } from 'electron';
import * as path from 'path';
import type { QaGeneratePlanRequest, QaStartRunRequest } from '../../../shared/qa/qa-preload.types';
import type { QaTestPlanV1 } from '../../../shared/qa/qa-plan.schema';
import { validateQaTestPlan } from '../../../shared/qa/qa-plan.validator';
import { QA_PIPE_ACL_LIMITATION_NOTE, QA_PROTOCOL_VERSION } from '../../../shared/qa/qa-protocol';
import type {
  QaAiAnalysis,
  QaBoundWorkspace,
  QaEventPayload,
  QaHostStatusSnapshot,
  QaModelSettingsSnapshot,
  QaResult,
  QaRunRecord,
  QaRunSummary,
  QaScenarioRecord
} from '../../../shared/qa/qa.types';
import { analyzeQaRun } from './qa-ai-analyst';
import { generateQaTestPlan } from './qa-ai-planner';
import { QaHostClient } from './qa-host-client';
import { spawnDetachedQaHost } from './qa-host-spawner';
import { QaLibraryStore } from './qa-library-store';
import { getQaPaths, type QaPaths } from './qa-paths.util';
import { buildFullRegressionPlan } from './qa-regression-planner';
import { collectQaWorkspaceContext, validateAndBindWorkspace, type QaWorkspaceBindingInternal } from './qa-workspace-context';

class QaCoordinator {
  private qaRootOverride: string | null = null;
  private paths: QaPaths | null = null;
  private boundWorkspace: QaWorkspaceBindingInternal | null = null;
  private clientInstance: QaHostClient | null = null;
  private storeInstance: QaLibraryStore | null = null;
  private mainEntryPath?: string;

  public setQaRootOverride(root: string): QaResult<{ qaRoot: string }> {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0') || !path.isAbsolute(root)) {
      return { ok: false, error: 'INVALID_QA_ROOT', message: 'QA root override must be an absolute path.' };
    }
    if (this.qaRootOverride !== null) {
      return { ok: false, error: 'QA_ROOT_ALREADY_SET', message: 'QA root override cannot be set more than once.' };
    }
    if (this.paths !== null) {
      return { ok: false, error: 'QA_PATHS_ALREADY_INITIALIZED', message: 'QA paths were already initialized before override.' };
    }
    if (this.storeInstance !== null || this.clientInstance !== null) {
      return { ok: false, error: 'QA_COORDINATOR_ALREADY_INITIALIZED', message: 'QA store or client was already initialized before override.' };
    }
    const resolved = path.resolve(root);
    this.qaRootOverride = resolved;
    this.paths = getQaPaths(resolved);
    return { ok: true, value: { qaRoot: this.paths.qaRoot } };
  }

  public async setBoundWorkspaceForAcceptance(workspaceDir: string): Promise<QaResult<QaBoundWorkspace>> {
    if (typeof __ARC_QA_ACCEPTANCE__ === 'undefined' || !__ARC_QA_ACCEPTANCE__) {
      return { ok: false, error: 'ACCEPTANCE_MODE_DISABLED', message: 'Acceptance workspace binding is unavailable in production builds.' };
    }
    if (this.boundWorkspace !== null) {
      return { ok: false, error: 'ACCEPTANCE_WORKSPACE_ALREADY_BOUND', message: 'Acceptance workspace is already bound.' };
    }
    const acceptanceCfg = await import('./acceptance/acceptance-config');
    if (!acceptanceCfg.isAcceptanceSessionActive()) {
      return { ok: false, error: 'ACCEPTANCE_SESSION_NOT_ACTIVE', message: 'Acceptance session must be active before binding workspace.' };
    }
    const pathCheck = acceptanceCfg.validateAcceptanceWorkspacePath(workspaceDir);
    if (!pathCheck.ok) {
      return { ok: false, error: 'WORKSPACE_INVALID', message: (pathCheck as { ok: false; error: string }).error };
    }
    const validated = validateAndBindWorkspace(pathCheck.resolved);
    if (!validated.ok || !validated.value) {
      return { ok: false, error: validated.error, message: validated.message };
    }
    const marked = acceptanceCfg.markAcceptanceWorkspaceBound();
    if (!marked.ok) {
      return { ok: false, error: 'ACCEPTANCE_WORKSPACE_ALREADY_BOUND', message: (marked as { ok: false; error: string }).error };
    }
    this.boundWorkspace = validated.value;
    return { ok: true, value: validated.value.workspace };
  }

  public getBoundWorkspaceStatusForAcceptance(): {
    bound: boolean;
    qaRoot: string;
    workspace: QaBoundWorkspace | null;
  } {
    return {
      bound: this.boundWorkspace !== null,
      qaRoot: this.getPaths().qaRoot,
      workspace: this.boundWorkspace ? this.boundWorkspace.workspace : null
    };
  }

  private getPaths(): QaPaths {
    if (!this.paths) this.paths = getQaPaths(this.qaRootOverride ?? undefined);
    return this.paths;
  }

  private get localStore(): QaLibraryStore {
    if (!this.storeInstance) this.storeInstance = new QaLibraryStore(this.getPaths());
    return this.storeInstance;
  }

  private get client(): QaHostClient {
    if (!this.clientInstance) {
      this.clientInstance = new QaHostClient({
        paths: this.getPaths(),
        onEvent: (event, payload) => this.handleHostEvent(event, payload),
        onStatusChange: (hostStatus) => this.broadcastEvent({ kind: 'host-status', hostStatus, ts: new Date().toISOString() })
      });
    }
    return this.clientInstance;
  }

  public setMainEntryPath(entryPath: string): void {
    this.mainEntryPath = entryPath;
  }

  private broadcastEvent(payload: QaEventPayload): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('qa:event', payload);
      }
    }
  }

  private handleHostEvent(event: string, payload: unknown): void {
    const ts = new Date().toISOString();
    if (event === 'run-updated' || event === 'run-completed') {
      this.broadcastEvent({ kind: event, run: payload as QaRunRecord, ts });
    } else if (event === 'log') {
      const msg = typeof (payload as any)?.message === 'string' ? (payload as any).message : String(payload ?? '');
      this.broadcastEvent({ kind: 'log', message: msg, ts });
    }
  }

  public async bindWorkspace(parentWindow?: BrowserWindow): Promise<QaResult<QaBoundWorkspace>> {
    const opts: Electron.OpenDialogOptions = {
      title: 'Выберите локальный репозиторий A.R.C.',
      properties: ['openDirectory']
    };
    const res = parentWindow ? await dialog.showOpenDialog(parentWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, error: 'WORKSPACE_INVALID', message: 'Выбор каталога отменён.' };
    }
    const validated = validateAndBindWorkspace(res.filePaths[0]);
    if (!validated.ok || !validated.value) {
      return { ok: false, error: validated.error, message: validated.message };
    }
    this.boundWorkspace = validated.value;
    return { ok: true, value: validated.value.workspace };
  }

  public async getHostStatus(): Promise<QaResult<QaHostStatusSnapshot>> {
    const conn = await this.client.connect(1_500);
    if (conn.ok) {
      const rpc = await this.client.call('host.status', undefined, 2_500);
      if (rpc.ok && rpc.result) return { ok: true, value: rpc.result as QaHostStatusSnapshot };
      return { ok: true, value: conn.status };
    }
    return { ok: true, value: conn.status };
  }

  public async startHost(): Promise<QaResult<QaHostStatusSnapshot>> {
    const existing = await this.client.connect(1_500);
    if (existing.ok) return { ok: true, value: existing.status };

    const spawned = await spawnDetachedQaHost({
      paths: this.getPaths(),
      isPackaged: app.isPackaged,
      mainEntryPath: this.mainEntryPath ?? path.join(app.getAppPath(), 'out', 'main', 'index.js'),
      waitTimeoutMs: 8_000
    });
    if (!spawned.ok) {
      return {
        ok: false,
        error: (spawned as { ok: false; error: string }).error,
        message: 'Не удалось запустить независимый QA Host.'
      };
    }

    const connected = await this.client.connect(3_000);
    if (!connected.ok) {
      return { ok: false, error: (connected as { ok: false; error: string }).error, message: 'QA Host запущен, но канал связи не отвечает.' };
    }
    return { ok: true, value: connected.status };
  }

  public async stopHost(): Promise<QaResult<{ stopped: boolean }>> {
    const conn = await this.client.connect(1_500);
    if (!conn.ok) return { ok: true, value: { stopped: false } };
    const res = await this.client.call('host.shutdown', undefined, 3_000);
    this.client.disconnect();
    if (!res.ok) {
      const fail = res as { ok: false; error: string; message?: string };
      return { ok: false, error: fail.error, message: fail.message };
    }
    this.broadcastEvent({
      kind: 'host-status',
      hostStatus: { state: 'STOPPED', protocolVersion: QA_PROTOCOL_VERSION, pipeAclLimitationNote: QA_PIPE_ACL_LIMITATION_NOTE },
      ts: new Date().toISOString()
    });
    return { ok: true, value: { stopped: true } };
  }

  public async generatePlan(req: QaGeneratePlanRequest): Promise<QaResult<QaTestPlanV1>> {
    if (!this.boundWorkspace) {
      return { ok: false, error: 'WORKSPACE_INVALID', message: 'Сначала привяжите локальный репозиторий A.R.C.' };
    }
    const ctx = await collectQaWorkspaceContext(this.boundWorkspace.realPath, req.description);
    const allApprovedScenarios = this.localStore.listScenarios().filter((s) => s.status === 'approved');

    if (req.mode === 'FULL_REGRESSION') {
      return buildFullRegressionPlan({
        taskId: req.taskId.trim(),
        description: req.description.trim(),
        approvedScenarios: allApprovedScenarios,
        changedFiles: ctx.changedFiles ?? []
      });
    }

    const approved = allApprovedScenarios.map((s) => ({ scenarioId: s.scenarioId, title: s.title, module: s.module }));
    return generateQaTestPlan({
      taskId: req.taskId.trim(),
      description: req.description.trim(),
      mode: req.mode,
      workspaceContext: ctx,
      approvedScenarios: approved,
      modelSettings: req.modelSettings
    });
  }

  public async startRun(req: QaStartRunRequest): Promise<QaResult<QaRunRecord>> {
    if (!this.boundWorkspace) {
      return { ok: false, error: 'WORKSPACE_INVALID', message: 'Сначала привяжите локальный репозиторий A.R.C.' };
    }
    let plan: QaTestPlanV1;
    if (req.mode === 'FULL_REGRESSION') {
      // Never trust a renderer-supplied plan for FULL_REGRESSION — always rebuild deterministically on Main.
      const gen = await this.generatePlan({
        taskId: req.taskId,
        description: req.description,
        mode: 'FULL_REGRESSION',
        modelSettings: req.modelSettings
      });
      if (!gen.ok || !gen.value) return { ok: false, error: gen.error, message: gen.message };
      plan = gen.value;
    } else if (req.plan) {
      const check = validateQaTestPlan(req.plan);
      if (!check.ok) {
        return { ok: false, error: 'INVALID_PLAN', message: check.errors[0]?.message ?? 'Некорректный тест-план.' };
      }
      if (check.plan.mode !== req.mode) {
        return { ok: false, error: 'INVALID_PLAN', message: 'Режим переданного плана не совпадает с выбранным режимом проверки.' };
      }
      plan = check.plan;
    } else {
      const gen = await this.generatePlan({
        taskId: req.taskId,
        description: req.description,
        mode: req.mode,
        modelSettings: req.modelSettings
      });
      if (!gen.ok || !gen.value) return { ok: false, error: gen.error, message: gen.message };
      plan = gen.value;
    }

    const hostRes = await this.startHost();
    if (!hostRes.ok) return { ok: false, error: hostRes.error, message: hostRes.message };

    const rpc = await this.client.call('run.start', {
      plan,
      workspaceDir: this.boundWorkspace.realPath,
      workspaceName: this.boundWorkspace.workspace.name,
      taskDescription: req.description
    }, 10_000);
    if (rpc.ok) return { ok: true, value: rpc.result as QaRunRecord };
    const fail = rpc as { ok: false; error: string; message?: string };
    return { ok: false, error: fail.error, message: fail.message };
  }

  public async cancelRun(runId: string): Promise<QaResult<{ canceled: boolean }>> {
    const conn = await this.client.connect(1_500);
    if (!conn.ok) return { ok: false, error: (conn as { ok: false; error: string }).error };
    const rpc = await this.client.call('run.cancel', { runId }, 5_000);
    if (rpc.ok) return { ok: true, value: rpc.result as { canceled: boolean } };
    const fail = rpc as { ok: false; error: string; message?: string };
    return { ok: false, error: fail.error, message: fail.message };
  }

  public async getRun(runId: string): Promise<QaResult<QaRunRecord>> {
    const conn = await this.client.connect(1_000);
    if (conn.ok) {
      const rpc = await this.client.call('run.get', { runId }, 4_000);
      if (rpc.ok) return { ok: true, value: rpc.result as QaRunRecord };
    }
    const local = this.localStore.getRun(runId);
    return local ? { ok: true, value: local } : { ok: false, error: 'RUN_NOT_FOUND' };
  }

  public async listRuns(): Promise<QaResult<QaRunSummary[]>> {
    const conn = await this.client.connect(1_000);
    if (conn.ok) {
      const rpc = await this.client.call('run.list', undefined, 4_000);
      if (rpc.ok) return { ok: true, value: rpc.result as QaRunSummary[] };
    }
    return { ok: true, value: this.localStore.listRuns() };
  }

  public async listScenarios(): Promise<QaResult<QaScenarioRecord[]>> {
    const conn = await this.client.connect(1_000);
    if (conn.ok) {
      const rpc = await this.client.call('scenario.list', undefined, 4_000);
      if (rpc.ok) return { ok: true, value: rpc.result as QaScenarioRecord[] };
    }
    return { ok: true, value: this.localStore.listScenarios() };
  }

  public async promoteScenario(scenarioId: string): Promise<QaResult<QaScenarioRecord>> {
    const conn = await this.client.connect(1_000);
    if (conn.ok) {
      const rpc = await this.client.call('scenario.promote', { scenarioId }, 4_000);
      if (rpc.ok) return { ok: true, value: rpc.result as QaScenarioRecord };
      const fail = rpc as { ok: false; error: string; message?: string };
      return { ok: false, error: fail.error, message: fail.message };
    }
    const local = this.localStore.promoteScenario(scenarioId);
    return local ? { ok: true, value: local } : { ok: false, error: 'SCENARIO_NOT_FOUND' };
  }

  public async analyzeRun(runId: string, modelSettings?: QaModelSettingsSnapshot): Promise<QaResult<QaAiAnalysis>> {
    const runRes = await this.getRun(runId);
    if (!runRes.ok || !runRes.value) {
      return { ok: false, error: 'RUN_NOT_FOUND', message: 'Запуск не найден.' };
    }
    const analysisRes = await analyzeQaRun({ run: runRes.value, modelSettings });
    if (!analysisRes.ok || !analysisRes.value) return analysisRes;
    this.localStore.saveAnalysis(runId, analysisRes.value);
    return analysisRes;
  }

  public disconnectClientOnly(): void {
    // Closing normal A.R.C. window MUST NOT stop the independent QA Host.
    this.client.disconnect();
  }
}

export const qaCoordinator = new QaCoordinator();
