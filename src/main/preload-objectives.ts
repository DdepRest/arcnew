import type { IpcRenderer } from 'electron';
import type { PreloadObjectivesApi } from '../shared/types/preload';

export function createObjectivesPreloadApi(ipcRenderer: IpcRenderer): PreloadObjectivesApi {
  return {
    objectiveGetAll: () => ipcRenderer.invoke('objective:getAll'),
    objectiveGetEntropyState: () => ipcRenderer.invoke('objective:getEntropyState'),
    objectiveSetAutoApprove: (data: { autoApprove: boolean }) =>
      ipcRenderer.invoke('objective:setAutoApprove', data),
    objectiveCreate: (data: {
      title: string;
      description: string;
      owner: string;
      priority: number;
      deadline?: string;
    }) => ipcRenderer.invoke('objective:create', data),
    objectiveAddOutcome: (data: {
      objectiveId: string;
      title: string;
      metricName: string;
      metricSource: any;
      baseline: number;
      target: number;
    }) => ipcRenderer.invoke('objective:addOutcome', data),
    objectiveGetGraph: () => ipcRenderer.invoke('objective:getGraph'),
    objectiveDecompose: (data: { objectiveId: string; taskDescriptionText: string }) =>
      ipcRenderer.invoke('objective:decompose', data),
    objectiveDecomposeDraft: (data: { objectiveId: string; taskDescriptionText?: string }) =>
      ipcRenderer.invoke('objective:decompose-draft', data),
    objectiveGetPendingDraft: (data: { objectiveId: string }) =>
      ipcRenderer.invoke('objective:get-pending-draft', data),
    objectiveApproveDraft: (data: { objectiveId: string; draft?: any }) =>
      ipcRenderer.invoke('objective:approve-draft', data),
    objectiveUpdateOutcomeValue: (data: { outcomeId: string; currentValue: number }) =>
      ipcRenderer.invoke('objective:updateOutcomeValue', data),
    objectiveAddDependency: (data: { parentId: string; childId: string; weight: number }) =>
      ipcRenderer.invoke('objective:addDependency', data),
    objectiveEvaluateHealth: (objectiveId: string) =>
      ipcRenderer.invoke('objective:evaluateHealth', { objectiveId }),
    objectiveGenerateRouteMap: (objectiveId: string) =>
      ipcRenderer.invoke('objective:generateRouteMap', objectiveId),
    objectiveApproveRoute: (data: { objectiveId: string; changes?: any }) =>
      ipcRenderer.invoke('objective:approveRoute', data),
    objectiveModifyRoute: (data: { objectiveId: string; changes: any }) =>
      ipcRenderer.invoke('objective:modifyRoute', data),
    objectiveDeclineRoute: (data: { objectiveId: string }) =>
      ipcRenderer.invoke('objective:declineRoute', data),
    objectiveRollback: (data: { objectiveId: string }) =>
      ipcRenderer.invoke('objective:rollback', data),
    objectiveSaveLayout: (data: { objectiveId: string; layout: any }) =>
      ipcRenderer.invoke('objective:saveLayout', data),
    onRollbackProgress: (callback: (val: any) => void) => {
      const sub = (_event: unknown, val: any) => callback(val);
      ipcRenderer.on('objective:rollback-progress', sub);
      return () => ipcRenderer.removeListener('objective:rollback-progress', sub);
    },
    decisionGetAll: () => ipcRenderer.invoke('decision:getAll'),
    decisionCreate: (data: { objectiveId: string | null; title: string; rationale: string }) =>
      ipcRenderer.invoke('decision:create', data),
    decisionUpdateStatus: (data: { id: string; status: string }) =>
      ipcRenderer.invoke('decision:updateStatus', data),
    decisionGetArtifacts: () => ipcRenderer.invoke('decision:getArtifacts'),
    decisionGetPredictionNodes: () => ipcRenderer.invoke('decision:getPredictionNodes'),
    decisionGetCoherenceHistory: (limit?: number) =>
      ipcRenderer.invoke('decision:getCoherenceHistory', limit)
  };
}
