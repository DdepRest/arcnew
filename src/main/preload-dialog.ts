import type { IpcRenderer } from 'electron';
import type {
  DialogMessageRecord,
  DialogSessionFilter,
  DialogSessionRecord,
  PreloadDialogApi
} from '../shared/types/preload';
import type { PlainSerializer } from './preload-utils';

export function createDialogPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: PlainSerializer
): PreloadDialogApi {
  return {
    dialogSearch: (query: string, limit?: number, filter?: { archived?: boolean; trash?: boolean }) =>
      ipcRenderer.invoke('dialog:search', query, limit, plain(filter)),
    dialogBulkArchive: (ids: number[], archived: boolean) =>
      ipcRenderer.invoke('dialog:bulk-archive', plain(ids), archived),
    dialogMoveToTrash: (ids: number[]) =>
      ipcRenderer.invoke('dialog:move-to-trash', plain(ids)),
    dialogRestoreFromTrash: (ids: number[]) =>
      ipcRenderer.invoke('dialog:restore-from-trash', plain(ids)),
    dialogPermanentDelete: (ids: number[]) =>
      ipcRenderer.invoke('dialog:permanent-delete', plain(ids)),
    dialogGetTrashConfig: () =>
      ipcRenderer.invoke('dialog:get-trash-config'),
    dialogSetTrashConfig: (retentionDays: number | null) =>
      ipcRenderer.invoke('dialog:set-trash-config', retentionDays),
    dialogRunTrashCleanup: () =>
      ipcRenderer.invoke('dialog:run-trash-cleanup'),
    dialogCreateSession: (name?: string) =>
      ipcRenderer.invoke('dialog:create-session', name),
    dialogGetSession: (id: number) =>
      ipcRenderer.invoke('dialog:get-session', id),
    dialogGetMessages: (id: number) =>
      ipcRenderer.invoke('dialog:get-messages', id),
    dialogListSessions: (limit?: number, offset?: number, filter?: DialogSessionFilter) =>
      ipcRenderer.invoke('dialog:list-sessions', limit, offset, plain(filter)),
    dialogAddMessage: (
      sessionId: number,
      role: string,
      content: string,
      metadata?: Record<string, any> | string | null
    ) => ipcRenderer.invoke('dialog:add-message', sessionId, role, content, plain(metadata)),
    dialogUpdateSession: (id: number, data: Partial<DialogSessionRecord> & Record<string, any>) =>
      ipcRenderer.invoke('dialog:update-session', id, plain(data)),
    dialogDeleteSession: (id: number) =>
      ipcRenderer.invoke('dialog:delete-session', id),
    dialogDeleteMessage: (id: number) =>
      ipcRenderer.invoke('dialog:delete-message', id),
    dialogGenerateSummary: (sessionId: number) =>
      ipcRenderer.invoke('dialog:generate-summary', sessionId),
    dialogExportSession: (sessionId: number) =>
      ipcRenderer.invoke('dialog:export-session', sessionId)
  };
}

