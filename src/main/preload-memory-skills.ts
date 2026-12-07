import type { IpcRenderer } from 'electron';
import type { PreloadMemorySkillsApi } from '../shared/types/preload';
import type { PlainSerializer } from './preload-utils';

export function createMemorySkillsPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: PlainSerializer
): PreloadMemorySkillsApi {
  return {
    memoryGetAll: () => ipcRenderer.invoke('memory:getAll'),
    memorySearch: (query: string, category?: string) =>
      ipcRenderer.invoke('memory:search', query, category),
    memoryGetByKey: (key: string) => ipcRenderer.invoke('memory:getByKey', key),
    memoryDelete: (id: string) => ipcRenderer.invoke('memory:delete', id),
    memoryUpdate: (id: string, updates: any) =>
      ipcRenderer.invoke('memory:update', id, updates),
    memoryCreate: (entry: any) => ipcRenderer.invoke('memory:create', entry),
    memoryImport: (items: any[]) => ipcRenderer.invoke('memory:import', plain(items)),
    memoryClearAll: () => ipcRenderer.invoke('memory:clearAll'),
    memoryGetStats: () => ipcRenderer.invoke('memory:getStats'),
    toolsList: () => ipcRenderer.invoke('tools:list'),
    toolsExecute: (name: string, params: any) =>
      ipcRenderer.invoke('tools:execute', { name, params }),
    skillsList: () => ipcRenderer.invoke('skills:list'),
    skillsToggle: (id: string) => ipcRenderer.invoke('skills:toggle', id),
    skillsUpdateTriggers: (id: string, triggers: string[]) =>
      ipcRenderer.invoke('skills:updateTriggers', { id, triggers }),
    skillsAddTrigger: (id: string, phrase: string) =>
      ipcRenderer.invoke('skills:addTrigger', { id, phrase }),
    skillsRemoveTrigger: (id: string, phrase: string) =>
      ipcRenderer.invoke('skills:removeTrigger', { id, phrase }),
    skillsReset: (id: string) => ipcRenderer.invoke('skills:reset', id),
    skillsClone: (id: string) => ipcRenderer.invoke('skills:clone', id),
    skillsCreate: () => ipcRenderer.invoke('skills:create'),
    launcherGetFolders: () => ipcRenderer.invoke('launcher:getFolders'),
    launcherAddFolder: () => ipcRenderer.invoke('launcher:addFolder'),
    launcherRemoveFolder: (path: string) =>
      ipcRenderer.invoke('launcher:removeFolder', path),
    launcherRefreshIndex: () => ipcRenderer.invoke('launcher:refreshIndex'),
    launcherSearch: (payload: { query: string; limit?: number }) =>
      ipcRenderer.invoke('launcher:search', payload),
    launcherLaunch: (targetPath: string) =>
      ipcRenderer.invoke('launcher:launch', targetPath),
    macrosList: () => ipcRenderer.invoke('macros:list'),
    macrosSave: (id: string, data: any) =>
      ipcRenderer.invoke('macros:save', { id, data }),
    macrosLoad: (id: string) => ipcRenderer.invoke('macros:load', id),
    macrosDelete: (id: string) => ipcRenderer.invoke('macros:delete', id),
    macrosExecute: (id: string) => ipcRenderer.invoke('macros:execute', id),
    onApprovalRequest: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, value: any) => callback(value);
      ipcRenderer.on('ui:approval-request', subscription);
      return () => ipcRenderer.removeListener('ui:approval-request', subscription);
    },
    respondApproval: (
      idOrPayload: string | { id: string; approved: boolean },
      maybeApproved?: boolean
    ) => {
      const payload =
        typeof idOrPayload === 'object' && idOrPayload !== null
          ? { id: idOrPayload.id, approved: idOrPayload.approved }
          : { id: idOrPayload, approved: maybeApproved };
      if (
        !payload.id ||
        typeof payload.id !== 'string' ||
        !payload.id.trim() ||
        typeof payload.approved !== 'boolean'
      ) {
        return Promise.resolve({ success: false, error: 'INVALID_PAYLOAD' });
      }
      return ipcRenderer.invoke('ui:approval-response', {
        id: payload.id,
        approved: payload.approved
      });
    }
  };
}
