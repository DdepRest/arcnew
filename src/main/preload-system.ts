import type { IpcRenderer } from 'electron';
import type { ModulesStatusRequestOptions } from '../shared/config/modules-capability.registry';
import type {
  AppToastPayload,
  PreloadSystemApi,
  UiToastSeverity
} from '../shared/types/preload';
import type { TabName } from '../shared/types/ui';
import type { PlainSerializer } from './preload-utils';

export function createSystemPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: PlainSerializer
): PreloadSystemApi {
  return {
    getSystemInfo: () => ipcRenderer.invoke('system:info'),
    getSystemMetrics: () => ipcRenderer.invoke('system:metrics'),
    setEcoState: (state: string, reason?: string) =>
      ipcRenderer.send('eco:set-state', state, reason),
    listFiles: () => ipcRenderer.invoke('system:files'),
    getModulesStatus: (options?: ModulesStatusRequestOptions) =>
      ipcRenderer.invoke('system:modules', options),
    quitApp: () => ipcRenderer.invoke('app:quit'),
    windowMinimize: () => ipcRenderer.invoke('window:minimize'),
    windowMaximize: () => ipcRenderer.invoke('window:maximize'),
    windowClose: () => ipcRenderer.invoke('window:close'),
    isWindowFocused: () => ipcRenderer.invoke('window:is-focused'),
    onFocusChanged: (callback: (focused: boolean) => void) => {
      const subscription = (_event: unknown, focused: boolean) => callback(focused);
      ipcRenderer.on('window:focus-changed', subscription);
      return () => ipcRenderer.removeListener('window:focus-changed', subscription);
    },
    toggleFocus: () => ipcRenderer.invoke('app:toggleFocus'),
    onUiNavigate: (callback: (tab: TabName | string) => void) => {
      const subscription = (_event: unknown, data: { tab: TabName | string }) =>
        callback(data.tab);
      ipcRenderer.on('ui:navigate', subscription);
      return () => ipcRenderer.removeListener('ui:navigate', subscription);
    },
    onUiStopAudio: (callback: () => void) => {
      const subscription = (_event: unknown) => callback();
      ipcRenderer.on('ui:stop-audio', subscription);
      return () => ipcRenderer.removeListener('ui:stop-audio', subscription);
    },
    onUiTimerAction: (callback: (action: string, minutes?: number) => void) => {
      const subscription = (_event: unknown, data: { action: string; minutes?: number }) =>
        callback(data.action, data.minutes);
      ipcRenderer.on('ui:timer-action', subscription);
      return () => ipcRenderer.removeListener('ui:timer-action', subscription);
    },
    savePerfConfig: (config: { targetFps: string; disableVsync: boolean; schemaVersion?: number }) =>
      ipcRenderer.invoke('system:save-perf-config', config),
    loadPerfConfig: () => ipcRenderer.invoke('system:load-perf-config'),
    getDisplayFrequency: () => ipcRenderer.invoke('system:get-display-frequency'),
    onDisplayFrequencyChanged: (callback: (hz: number | null) => void) => {
      const subscription = (_event: unknown, hz: number | null) => callback(hz);
      ipcRenderer.on('window:display-frequency-changed', subscription);
      return () => ipcRenderer.removeListener('window:display-frequency-changed', subscription);
    },
    writeClipboard: (text: string) => ipcRenderer.invoke('system:write-clipboard', text),
    clipboard: {
      writeText: (text: string) => ipcRenderer.invoke('system:write-clipboard', text)
    },
    onAppLoadingProgress: (callback: (msg: string) => void) => {
      const subscription = (_event: unknown, msg: string) => callback(msg);
      ipcRenderer.on('app:loading-progress', subscription);
      return () => ipcRenderer.removeListener('app:loading-progress', subscription);
    },
    onAppToast: (callback: (data: AppToastPayload) => void) => {
      const subscription = (_event: unknown, data: AppToastPayload) => callback(data);
      ipcRenderer.on('app:toast', subscription);
      return () => ipcRenderer.removeListener('app:toast', subscription);
    },
    showToast: (message: string, type?: UiToastSeverity, duration?: number) =>
      ipcRenderer.invoke('ui:show-toast', { message, type, duration }),
    onShowToast: (
      callback: (data: { message: string; type?: UiToastSeverity; duration?: number }) => void
    ) => {
      const subscription = (
        _event: unknown,
        data: { message: string; type?: UiToastSeverity; duration?: number }
      ) => callback(data);
      ipcRenderer.on('ui:show-toast', subscription);
      return () => ipcRenderer.removeListener('ui:show-toast', subscription);
    },
    onAppModulesLoaded: (callback: () => void) => {
      const subscription = (_event: unknown) => callback();
      ipcRenderer.on('app:modules-loaded', subscription);
      return () => ipcRenderer.removeListener('app:modules-loaded', subscription);
    },
    getStorageInfo: () => ipcRenderer.invoke('system:get-storage-info'),
    getDbStatus: () => ipcRenderer.invoke('system:get-db-status'),
    openDataFolder: () => ipcRenderer.invoke('system:open-data-folder'),
    resetSystem: (options?: { clearModels?: boolean }) =>
      ipcRenderer.invoke('system:reset-data', options),
    exportDiagnostics: (options?: Record<string, any>) =>
      ipcRenderer.invoke(
        'system:export-diagnostics',
        options !== undefined ? plain(options) : undefined
      ),
    exportDataArchive: () => ipcRenderer.invoke('system:export-archive'),
    getAppVersion: () => ipcRenderer.invoke('app:version'),
    checkForUpdates: () => ipcRenderer.invoke('app:check-updates'),
    getUpdateState: () => ipcRenderer.invoke('app:get-update-state'),
    downloadUpdate: () => ipcRenderer.invoke('app:download-update'),
    cancelUpdateDownload: () => ipcRenderer.invoke('app:cancel-update'),
    installUpdateNow: () => ipcRenderer.invoke('app:install-update'),
    onUpdateStatus: (callback) => {
      const subscription = (
        _event: unknown,
        state: import('../shared/config/updater').AutoUpdateState
      ) => callback(state);
      ipcRenderer.on('app:update-status', subscription);
      return () => ipcRenderer.removeListener('app:update-status', subscription);
    }
  };
}
