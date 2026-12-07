import type { IpcRenderer } from 'electron';
import type { PreloadVoiceSttApi } from '../shared/types/preload';
import type { PlainSerializer } from './preload-utils';

export function createVoiceSttPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: PlainSerializer
): PreloadVoiceSttApi {
  return {
    startListening: (modelName?: string) =>
      ipcRenderer.invoke('voice:start-listening', modelName),
    stopListening: () => ipcRenderer.invoke('voice:stop-listening'),
    setVoiceBusy: (busy: boolean) => ipcRenderer.send('voice:set-busy', busy),
    speak: (
      text: string,
      style?: string,
      speed?: number,
      pitch?: number,
      xttsUrl?: string,
      sampleRate?: number,
      putAccent?: boolean,
      putYo?: boolean,
      speaker?: string,
      autoClearCache?: boolean,
      force?: boolean,
      queryId?: string
    ) =>
      ipcRenderer.invoke(
        'voice:speak',
        plain({
          text,
          style,
          speed,
          pitch,
          xttsUrl,
          sampleRate,
          putAccent,
          putYo,
          speaker,
          autoClearCache,
          force,
          queryId
        })
      ),
    onWake: (callback: () => void) => {
      const subscription = (_event: unknown) => callback();
      ipcRenderer.on('voice:wake', subscription);
      return () => ipcRenderer.removeListener('voice:wake', subscription);
    },
    onPlayAudio: (callback: (dataUri: string) => void) => {
      const s = (_e: unknown, v: string) => callback(v);
      ipcRenderer.on('voice:play-audio', s);
      return () => ipcRenderer.removeListener('voice:play-audio', s);
    },
    onPlayAudioStop: (callback: () => void) => {
      const s = () => callback();
      ipcRenderer.on('voice:play-audio-stop', s);
      return () => ipcRenderer.removeListener('voice:play-audio-stop', s);
    },
    audioDone: () => ipcRenderer.send('voice:play-audio-done'),
    stopSpeak: () => ipcRenderer.invoke('voice:stop-speak'),
    streamAudioChunk: (samples: Float32Array) =>
      ipcRenderer.send('voice:stream-chunk', samples),
    streamAudioEnd: () => ipcRenderer.send('voice:stream-end'),
    resetSttBuffer: () => ipcRenderer.send('voice:reset-buffer'),
    onSttPartial: (cb: (text: string) => void) => {
      const sub = (_e: unknown, text: string) => cb(text);
      ipcRenderer.on('stt:partial', sub);
      return () => ipcRenderer.removeListener('stt:partial', sub);
    },
    onSttFinal: (cb: (text: string) => void) => {
      const sub = (_e: unknown, text: string) => cb(text);
      ipcRenderer.on('stt:final', sub);
      return () => ipcRenderer.removeListener('stt:final', sub);
    },
    getSttStatus: () => ipcRenderer.invoke('stt:status'),
    setSttEngine: (engine: 'gigaam' | 'legacy') =>
      ipcRenderer.invoke('stt:set-engine', engine),
    reloadStt: (modelName?: string) => ipcRenderer.invoke('stt:reload', modelName),
    switchSttModel: (modelId: string) => ipcRenderer.invoke('stt:switch-model', modelId),
    listSttModels: () => ipcRenderer.invoke('stt:list-models'),
    downloadSttModel: (params: { modelId: string; provider: string }) =>
      ipcRenderer.invoke('stt:download-model', params),
    cancelSttDownload: (modelId?: string) =>
      ipcRenderer.invoke('stt:cancel-download', modelId),
    onSttDownloadProgress: (cb: (data: any) => void) => {
      const sub = (_e: unknown, data: any) => cb(data);
      ipcRenderer.on('stt:download-progress', sub);
      return () => ipcRenderer.removeListener('stt:download-progress', sub);
    },
    onSttModelDownloadProgress: (cb: (p: { bytes: number; total: number }) => void) => {
      const sub = (_e: unknown, p: { bytes: number; total: number }) => cb(p);
      ipcRenderer.on('stt:model-download-progress', sub);
      return () => ipcRenderer.removeListener('stt:model-download-progress', sub);
    },
    onSttModelsUpdated: (cb: (data: any) => void) => {
      const sub = (_e: unknown, data: any) => cb(data);
      ipcRenderer.on('stt:models-updated', sub);
      return () => ipcRenderer.removeListener('stt:models-updated', sub);
    },
    onSttFallback: (cb: (data: any) => void) => {
      const sub = (_e: unknown, data: any) => cb(data);
      ipcRenderer.on('stt:fallback', sub);
      return () => ipcRenderer.removeListener('stt:fallback', sub);
    },
    onSttReady: (cb: (data: any) => void) => {
      const sub = (_e: unknown, data: any) => cb(data);
      ipcRenderer.on('stt:ready', sub);
      return () => ipcRenderer.removeListener('stt:ready', sub);
    },
    onSttEngineReady: (cb: (data: { engine: string }) => void) => {
      const sub = (_e: unknown, data: { engine: string }) => cb(data);
      ipcRenderer.on('stt:engine-ready', sub);
      return () => ipcRenderer.removeListener('stt:engine-ready', sub);
    },
    getAdaptiveState: () => ipcRenderer.invoke('adaptive:get-state'),
    forceTier: (tierName: string) => ipcRenderer.invoke('adaptive:force-tier', tierName),
    addProcess: (name: string, _path?: string) =>
      ipcRenderer.invoke('adaptive:add-process', name),
    getCacheStats: () => ipcRenderer.invoke('voice:get-cache-stats'),
    clearAudioCache: () => ipcRenderer.invoke('voice:clear-cache'),
    clearCache: () => ipcRenderer.invoke('voice:clear-cache'),
    startCalibration: () => ipcRenderer.invoke('voice:calibration-start'),
    finishCalibration: (audioBuffer: any) =>
      ipcRenderer.invoke('voice:calibration-done', audioBuffer),
    resetCalibration: () => ipcRenderer.invoke('voice:calibration-reset')
  };
}
