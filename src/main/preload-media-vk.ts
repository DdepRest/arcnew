import type { IpcRenderer } from 'electron';
import type {
  VkCommandAction,
  VkConnectionStatusPayload,
  VkControlPayload,
  VkStatusPayload
} from '../shared/types/ipc';
import type { PreloadMediaVkApi } from '../shared/types/preload';

export function createMediaVkPreloadApi(ipcRenderer: IpcRenderer): PreloadMediaVkApi {
  return {
    duckSystemAudio: (factor: number, enable: boolean) =>
      ipcRenderer.invoke('media:duck-system', { factor, enable }),
    onMediaPlay: (callback: (data: { url: string; title: string }) => void) => {
      const subscription = (_event: unknown, value: { url: string; title: string }) =>
        callback(value);
      ipcRenderer.on('media:play', subscription);
      return () => ipcRenderer.removeListener('media:play', subscription);
    },
    onMediaPause: (callback: () => void) => {
      const subscription = (_event: unknown) => callback();
      ipcRenderer.on('media:pause', subscription);
      return () => ipcRenderer.removeListener('media:pause', subscription);
    },
    onMediaVolume: (callback: (volume: number) => void) => {
      const subscription = (_event: unknown, value: number) => callback(value);
      ipcRenderer.on('media:volume', subscription);
      return () => ipcRenderer.removeListener('media:volume', subscription);
    },
    onMediaQuieter: (callback: (data?: unknown) => void) => {
      const subscription = (_event: unknown, data?: unknown) => callback(data);
      ipcRenderer.on('media:quieter', subscription);
      return () => ipcRenderer.removeListener('media:quieter', subscription);
    },
    onMediaLouder: (callback: (data?: unknown) => void) => {
      const subscription = (_event: unknown, data?: unknown) => callback(data);
      ipcRenderer.on('media:louder', subscription);
      return () => ipcRenderer.removeListener('media:louder', subscription);
    },
    onMediaVkStatus: (callback: (data: VkStatusPayload) => void) => {
      const subscription = (_event: unknown, value: VkStatusPayload) => callback(value);
      ipcRenderer.on('media:vk-status', subscription);
      return () => ipcRenderer.removeListener('media:vk-status', subscription);
    },
    getVkConnectionStatus: () => ipcRenderer.invoke('vk:get-connection-status'),
    onMediaVkConnectionStatus: (callback: (status: VkConnectionStatusPayload) => void) => {
      const subscription = (_event: unknown, value: VkConnectionStatusPayload) =>
        callback(value);
      ipcRenderer.on('media:vk-connection-status', subscription);
      return () => ipcRenderer.removeListener('media:vk-connection-status', subscription);
    },
    vkControl: (action: VkCommandAction, data?: VkControlPayload) =>
      ipcRenderer.invoke('vk:control', action, data)
  };
}
