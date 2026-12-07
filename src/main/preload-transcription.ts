import type { IpcRenderer } from 'electron';
import type { PreloadTranscriptionApi } from '../shared/types/preload';

export function createTranscriptionPreloadApi(
  ipcRenderer: IpcRenderer
): PreloadTranscriptionApi {
  return {
    transcriptionCheckModel: (modelName: string) =>
      ipcRenderer.invoke('transcription:check-whisper-model', { modelName }),
    transcriptionDownloadModel: (modelName: string, device?: string) =>
      ipcRenderer.invoke('transcription:download-whisper-model', { modelName, device }),
    transcriptionTranscribeWhisper: (
      modelName: string,
      samples: Float32Array,
      device?: string
    ) => ipcRenderer.invoke('transcription:transcribe-whisper', { modelName, samples, device }),
    transcriptionSendAudioChunk: (
      sessionId: string,
      chunk: ArrayBuffer,
      offset: number,
      totalSize: number
    ) =>
      ipcRenderer.invoke('transcription:send-audio-chunk', {
        sessionId,
        chunk,
        offset,
        totalSize
      }),
    transcriptionTranscribeWhisperChunked: (
      modelName: string,
      sessionId: string,
      device?: string
    ) =>
      ipcRenderer.invoke('transcription:transcribe-whisper-chunked', {
        modelName,
        sessionId,
        device
      }),
    transcriptionTranscribeGemini: (base64Data: string, mimeType: string) =>
      ipcRenderer.invoke('transcription:transcribe-gemini', { base64Data, mimeType }),
    transcriptionCancel: () => ipcRenderer.invoke('transcription:cancel'),
    onTranscriptionDownloadProgress: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, data: any) => callback(data);
      ipcRenderer.on('transcription:download-progress', subscription);
      return () => ipcRenderer.removeListener('transcription:download-progress', subscription);
    },
    onTranscriptionChunk: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, data: any) => callback(data);
      ipcRenderer.on('transcription:chunk', subscription);
      return () => ipcRenderer.removeListener('transcription:chunk', subscription);
    }
  };
}
