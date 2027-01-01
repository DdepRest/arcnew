import { BrowserWindow, ipcMain } from 'electron';
import type { QaGeneratePlanRequest, QaStartRunRequest } from '../../shared/qa/qa-preload.types';
import type { QaMode, QaModelSettingsSnapshot } from '../../shared/qa/qa.types';
import { approvalService } from '../services/approval.service';
import { qaCoordinator } from '../services/qa/qa-coordinator';

const VALID_MODES = new Set<string>(['AUTO_QA', 'FULL_REGRESSION', 'EXPLORE']);
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function sanitizeModelSettings(raw: unknown): { ok: true; value?: QaModelSettingsSnapshot } | { ok: false; error: 'INVALID_PAYLOAD' } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!isPlainObj(raw)) return { ok: true, value: undefined };

  let exclusiveProviderId: string | undefined;
  if (raw.exclusiveProviderId !== undefined) {
    if (typeof raw.exclusiveProviderId !== 'string' || !PROVIDER_ID_RE.test(raw.exclusiveProviderId.trim())) {
      // Never silently drop a malformed exclusiveProviderId (would widen routing).
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    exclusiveProviderId = raw.exclusiveProviderId.trim();
  }

  return {
    ok: true,
    value: {
      ...(typeof raw.activeModelKey === 'string' ? { activeModelKey: raw.activeModelKey.slice(0, 120) } : {}),
      ...(typeof raw.activeModelName === 'string' ? { activeModelName: raw.activeModelName.slice(0, 120) } : {}),
      ...(typeof raw.useLocalLLM === 'boolean' ? { useLocalLLM: raw.useLocalLLM } : {}),
      ...(typeof raw.localLLMModel === 'string' ? { localLLMModel: raw.localLLMModel.slice(0, 120) } : {}),
      ...(raw.localLLMPriority === 'primary' || raw.localLLMPriority === 'fallback'
        ? { localLLMPriority: raw.localLLMPriority }
        : {}),
      ...(typeof raw.forcedOfflineMode === 'boolean' ? { forcedOfflineMode: raw.forcedOfflineMode } : {}),
      ...(exclusiveProviderId ? { exclusiveProviderId } : {})
    }
  };
}

function assertTrusted(event: Electron.IpcMainInvokeEvent): { ok: true } | { ok: false; error: string } {
  const trust = approvalService.isTrustedSender(event);
  if (!trust.trusted) {
    return { ok: false, error: trust.reason || 'UNTRUSTED_SENDER' };
  }
  return { ok: true };
}

export function registerQaIpc(): void {
  // Note: Main emits push events on literal channel 'qa:event' via qaCoordinator.
  ipcMain.handle('qa:bind-workspace', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    return qaCoordinator.bindWorkspace(win);
  });

  ipcMain.handle('qa:get-host-status', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    return qaCoordinator.getHostStatus();
  });

  ipcMain.handle('qa:start-host', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    return qaCoordinator.startHost();
  });

  ipcMain.handle('qa:stop-host', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    return qaCoordinator.stopHost();
  });

  ipcMain.handle('qa:generate-plan', async (event, payload: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (!isPlainObj(payload)) return { ok: false, error: 'INVALID_PAYLOAD' };
    const { taskId, description, mode, modelSettings } = payload;
    if (
      typeof taskId !== 'string' ||
      !taskId.trim() ||
      taskId.length > 64 ||
      typeof description !== 'string' ||
      !description.trim() ||
      description.length > 2000 ||
      typeof mode !== 'string' ||
      !VALID_MODES.has(mode)
    ) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    const settingsRes = sanitizeModelSettings(modelSettings);
    if (!settingsRes.ok) return { ok: false, error: 'INVALID_PAYLOAD' };
    const req: QaGeneratePlanRequest = {
      taskId: taskId.trim(),
      description: description.trim(),
      mode: mode as QaMode,
      modelSettings: settingsRes.value
    };
    return qaCoordinator.generatePlan(req);
  });

  ipcMain.handle('qa:start-run', async (event, payload: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (!isPlainObj(payload)) return { ok: false, error: 'INVALID_PAYLOAD' };
    const { taskId, description, mode, plan, modelSettings } = payload;
    if (
      typeof taskId !== 'string' ||
      !taskId.trim() ||
      taskId.length > 64 ||
      typeof description !== 'string' ||
      !description.trim() ||
      description.length > 2000 ||
      typeof mode !== 'string' ||
      !VALID_MODES.has(mode)
    ) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    const settingsRes = sanitizeModelSettings(modelSettings);
    if (!settingsRes.ok) return { ok: false, error: 'INVALID_PAYLOAD' };
    const req: QaStartRunRequest = {
      taskId: taskId.trim(),
      description: description.trim(),
      mode: mode as QaMode,
      ...(plan !== undefined ? { plan: plan as any } : {}),
      modelSettings: settingsRes.value
    };
    return qaCoordinator.startRun(req);
  });

  ipcMain.handle('qa:cancel-run', async (event, runId: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (typeof runId !== 'string' || !SAFE_ID_RE.test(runId)) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return qaCoordinator.cancelRun(runId);
  });

  ipcMain.handle('qa:get-run', async (event, runId: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (typeof runId !== 'string' || !SAFE_ID_RE.test(runId)) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return qaCoordinator.getRun(runId);
  });

  ipcMain.handle('qa:list-runs', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    return qaCoordinator.listRuns();
  });

  ipcMain.handle('qa:list-scenarios', async (event) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    return qaCoordinator.listScenarios();
  });

  ipcMain.handle('qa:promote-scenario', async (event, scenarioId: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (typeof scenarioId !== 'string' || !SAFE_ID_RE.test(scenarioId)) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return qaCoordinator.promoteScenario(scenarioId);
  });

  ipcMain.handle('qa:analyze-run', async (event, payload: unknown) => {
    const trust = assertTrusted(event);
    if (!trust.ok) return trust;
    if (!isPlainObj(payload) || typeof payload.runId !== 'string' || !SAFE_ID_RE.test(payload.runId)) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    const settingsRes = sanitizeModelSettings(payload.modelSettings);
    if (!settingsRes.ok) return { ok: false, error: 'INVALID_PAYLOAD' };
    return qaCoordinator.analyzeRun(payload.runId, settingsRes.value);
  });
}
