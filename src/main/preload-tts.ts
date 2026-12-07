import type { IpcRenderer } from 'electron';
import type {
  PreloadTtsApi,
  TtsEngineStatePayload,
  TtsMetaPayload,
  TtsPolicyUpdatePayload,
  VoiceSetupOptions,
  VoiceSetupStatusPayload
} from '../shared/types/preload';

export type {
  TtsEngineStatePayload,
  TtsPolicyUpdatePayload,
  TtsMetaPayload
} from '../shared/types/preload';

export function createTtsPreloadApi(ipcRenderer: IpcRenderer): PreloadTtsApi {
  return {
    getTtsActiveEngine: (): Promise<TtsEngineStatePayload> =>
      ipcRenderer.invoke('tts:get-active-engine'),
    setTtsProvider: (provider: string): Promise<TtsEngineStatePayload> =>
      ipcRenderer.invoke('tts:set-provider', provider),
    setTtsPolicy: (policy: TtsPolicyUpdatePayload): Promise<TtsEngineStatePayload> =>
      ipcRenderer.invoke('tts:set-policy', policy),
    onTtsEngineChanged: (callback: (data: TtsEngineStatePayload) => void) => {
      const sub = (_event: unknown, data: TtsEngineStatePayload) => callback(data);
      ipcRenderer.on('tts:engine-changed', sub);
      return () => ipcRenderer.removeListener('tts:engine-changed', sub);
    },
    onTtsMeta: (callback: (data: TtsMetaPayload) => void) => {
      const sub = (_event: unknown, data: TtsMetaPayload) => callback(data);
      ipcRenderer.on('tts:meta', sub);
      return () => ipcRenderer.removeListener('tts:meta', sub);
    },
    getVoiceSetupStatus: (options?: VoiceSetupOptions) =>
      ipcRenderer.invoke('voice:setup-status', options),
    setVoiceSetupMode: (mode: 'setup_now' | 'later' | 'system_fallback') =>
      ipcRenderer.invoke('voice:setup-mode', mode),
    startVoiceSetup: (options?: VoiceSetupOptions) =>
      ipcRenderer.invoke('voice:setup-start', options),
    pauseVoiceSetup: () =>
      ipcRenderer.invoke('voice:setup-pause'),
    cancelVoiceSetup: () =>
      ipcRenderer.invoke('voice:setup-cancel'),
    onVoiceSetupProgress: (callback: (data: VoiceSetupStatusPayload) => void) => {
      const sub = (_event: unknown, data: VoiceSetupStatusPayload) => callback(data);
      ipcRenderer.on('voice:setup-progress', sub);
      return () => ipcRenderer.removeListener('voice:setup-progress', sub);
    },
    getTtsServerStatus: () =>
      ipcRenderer.invoke('tts:server-status'),
    restartTtsServer: () =>
      ipcRenderer.invoke('tts:restart-server'),
    reloadTtsDictionaries: () =>
      ipcRenderer.invoke('tts:reload-dictionaries'),
    getTtsPresets: () =>
      ipcRenderer.invoke('tts:get-presets'),
    getTtsTier: () =>
      ipcRenderer.invoke('tts:get-tier')
  };
}

