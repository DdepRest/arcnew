import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { PreloadQaApi, QaGeneratePlanRequest, QaStartRunRequest } from '../shared/qa/qa-preload.types';
import type { QaEventPayload, QaModelSettingsSnapshot } from '../shared/qa/qa.types';

export function createQaPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: <T>(value: T) => T
): PreloadQaApi {
  return {
    qaBindWorkspace: () => ipcRenderer.invoke('qa:bind-workspace'),
    qaGetHostStatus: () => ipcRenderer.invoke('qa:get-host-status'),
    qaStartHost: () => ipcRenderer.invoke('qa:start-host'),
    qaStopHost: () => ipcRenderer.invoke('qa:stop-host'),
    qaGeneratePlan: (req: QaGeneratePlanRequest) => ipcRenderer.invoke('qa:generate-plan', plain(req)),
    qaStartRun: (req: QaStartRunRequest) => ipcRenderer.invoke('qa:start-run', plain(req)),
    qaCancelRun: (runId: string) => ipcRenderer.invoke('qa:cancel-run', runId),
    qaGetRun: (runId: string) => ipcRenderer.invoke('qa:get-run', runId),
    qaListRuns: () => ipcRenderer.invoke('qa:list-runs'),
    qaListScenarios: () => ipcRenderer.invoke('qa:list-scenarios'),
    qaPromoteScenario: (scenarioId: string) => ipcRenderer.invoke('qa:promote-scenario', scenarioId),
    qaAnalyzeRun: (runId: string, modelSettings?: QaModelSettingsSnapshot) =>
      ipcRenderer.invoke('qa:analyze-run', plain({ runId, modelSettings })),
    qaSubscribeToEvents: (callback: (payload: QaEventPayload) => void) => {
      const listener = (_event: IpcRendererEvent, payload: QaEventPayload) => callback(payload);
      ipcRenderer.on('qa:event', listener);
      return () => {
        ipcRenderer.removeListener('qa:event', listener);
      };
    }
  };
}
