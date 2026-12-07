import type { IpcRenderer } from 'electron';
import type { PreloadTasksFilesApi } from '../shared/types/preload';

export function createTasksFilesPreloadApi(ipcRenderer: IpcRenderer): PreloadTasksFilesApi {
  return {
    filesList: (dirPath?: string) => ipcRenderer.invoke('files:list', dirPath),
    filesRead: (filePath: string) => ipcRenderer.invoke('files:read', filePath),
    tasksList: () => ipcRenderer.invoke('tasks:list'),
    tasksSaveAll: (tasks: any[]) => ipcRenderer.invoke('tasks:saveAll', tasks),
    tasksCreate: (data: any) => ipcRenderer.invoke('tasks:create', data),
    tasksComplete: (id: string) => ipcRenderer.invoke('tasks:complete', id),
    tasksDelete: (id: string) => ipcRenderer.invoke('tasks:delete', id),
    tasksUpsert: (task: any) => ipcRenderer.invoke('tasks:upsert', task),
    tasksBatchUpsert: (tasks: any[], source?: 'renderer' | 'ai_tool' | 'system') =>
      ipcRenderer.invoke('tasks:batch-upsert', { tasks, source }),
    tasksClearAll: () => ipcRenderer.invoke('tasks:clear-all'),
    tasksAiDecompose: (data: { taskId: string; taskText: string }) =>
      ipcRenderer.invoke('tasks:ai-decompose', data),
    onTasksChanged: (callback: (payload: any) => void) => {
      const sub = (_e: unknown, payload: any) => callback(payload);
      ipcRenderer.on('tasks:changed', sub);
      return () => ipcRenderer.removeListener('tasks:changed', sub);
    },
    settingsGetKey: (keyName: string) => ipcRenderer.invoke('settings:get-key', keyName),
    settingsSetKey: (keyName: string, value: string) =>
      ipcRenderer.invoke('settings:set-key', keyName, value),
    settingsIsSafeStorageAvailable: () =>
      ipcRenderer.invoke('settings:is-safe-storage-available')
  };
}
