import type {
  VkCommandAction,
  VkConnectionStatusPayload,
  VkControlPayload,
  VkSendResult,
  VkStatusPayload
} from '../ipc';
import type {
  ModelIntegrityRecord,
  ModelProvenanceRecord,
  PythonBundleIntegrityReport
} from '../model-integrity';
import type { PreloadUnsubscribe } from './system-dialog.types';

export interface TtsEngineStatePayload {
  provider: 'auto' | 'silero' | 'edge' | 'native';
  activeEngine: 'silero' | 'edge' | 'system' | 'unavailable' | null;
  allowCloudTtsFallback?: boolean;
  forcedOfflineMode?: boolean;
  fallbackPolicy?: 'local-only' | 'cloud-allowed' | 'offline-locked';
  lastErrorReason?: string | null;
}

export interface TtsPolicyUpdatePayload {
  provider?: string;
  allowCloudTtsFallback?: boolean;
  forcedOfflineMode?: boolean;
}

export interface TtsMetaPayload {
  engine: 'silero' | 'edge' | 'sapi';
  isCached: boolean;
  queryId?: string;
  textHash?: string;
}

export interface VoiceSetupOptions {
  includeWhisper?: boolean;
  includeGigaam?: boolean;
  includeTts?: boolean;
}

export type VoiceSetupStatusPayload = Record<string, unknown>;

export interface TtsServerStatusPayload {
  status: string;
  port?: number | null;
  online?: boolean;
  integrity?: PythonBundleIntegrityReport | null;
  dependencies?: unknown;
  dictionaries?: unknown;
}

export interface SttModelItem {
  id: string;
  name: string;
  provider: string;
  downloaded: boolean;
  expectedSize: string;
  sizeBytes: number;
  source?: string;
  integrity?: ModelIntegrityRecord;
  provenance?: ModelProvenanceRecord;
}

export interface SttModelsListPayload {
  sherpaAvailable: boolean;
  isPending?: boolean;
  models: SttModelItem[];
}

export interface PreloadTtsApi {
  getTtsActiveEngine: () => Promise<TtsEngineStatePayload>;
  setTtsProvider: (provider: string) => Promise<TtsEngineStatePayload>;
  setTtsPolicy: (policy: TtsPolicyUpdatePayload) => Promise<TtsEngineStatePayload>;
  onTtsEngineChanged: (callback: (data: TtsEngineStatePayload) => void) => PreloadUnsubscribe;
  onTtsMeta: (callback: (data: TtsMetaPayload) => void) => PreloadUnsubscribe;
  getVoiceSetupStatus: (options?: VoiceSetupOptions) => Promise<VoiceSetupStatusPayload>;
  setVoiceSetupMode: (
    mode: 'setup_now' | 'later' | 'system_fallback'
  ) => Promise<VoiceSetupStatusPayload>;
  startVoiceSetup: (options?: VoiceSetupOptions) => Promise<VoiceSetupStatusPayload>;
  pauseVoiceSetup: () => Promise<VoiceSetupStatusPayload>;
  cancelVoiceSetup: () => Promise<VoiceSetupStatusPayload>;
  onVoiceSetupProgress: (callback: (data: VoiceSetupStatusPayload) => void) => PreloadUnsubscribe;
  getTtsServerStatus: () => Promise<TtsServerStatusPayload>;
  restartTtsServer: () => Promise<void>;
  reloadTtsDictionaries: () => Promise<{
    success: boolean;
    data?: Record<string, unknown>;
    error?: string;
  }>;
  getTtsPresets: () => Promise<Array<Record<string, unknown>>>;
  getTtsTier: () => Promise<string>;
}

export interface PreloadVoiceSttApi {
  startListening: (modelName?: string) => Promise<{ success: boolean; error?: string }>;
  stopListening: () => Promise<{ text: string }>;
  setVoiceBusy: (busy: boolean) => void;
  /**
   * Note: `xttsUrl` is retained in both the parameter signature and serialized `plain({...})`
   * payload for preload API backwards compatibility, even though `voice.ipc.ts` does not consume it.
   */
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
  ) => Promise<{ success: boolean; error?: string }>;
  onWake: (callback: () => void) => PreloadUnsubscribe;
  onPlayAudio: (callback: (dataUri: string) => void) => PreloadUnsubscribe;
  onPlayAudioStop: (callback: () => void) => PreloadUnsubscribe;
  audioDone: () => void;
  stopSpeak: () => Promise<{ success: boolean }>;
  streamAudioChunk: (samples: Float32Array) => void;
  streamAudioEnd: () => void;
  resetSttBuffer: () => void;
  onSttPartial: (cb: (text: string) => void) => PreloadUnsubscribe;
  onSttFinal: (cb: (text: string) => void) => PreloadUnsubscribe;
  getSttStatus: () => Promise<{
    ready: boolean;
    engine?: string;
    model?: string;
    status?: string;
    modelLoaded?: boolean;
    lastError?: string | null;
  }>;
  setSttEngine: (
    engine: 'gigaam' | 'legacy'
  ) => Promise<{ success: boolean; engine: 'gigaam' | 'legacy' }>;
  reloadStt: (
    modelName?: string
  ) => Promise<{ success?: boolean; ready?: boolean; error?: string }>;
  switchSttModel: (
    modelId: string
  ) => Promise<{ success?: boolean; ready: boolean; error?: string }>;
  listSttModels: () => Promise<SttModelItem[] | SttModelsListPayload>;
  downloadSttModel: (params: {
    modelId: string;
    provider: string;
  }) => Promise<{ success: boolean; cancelled?: boolean; status?: string; error?: string }>;
  cancelSttDownload: (
    modelId?: string
  ) => Promise<{ success: boolean; cancelled?: boolean; modelId?: string }>;
  onSttDownloadProgress: (
    cb: (data: {
      modelId: string;
      percent: number;
      status: string;
      error?: string;
      bytes_done?: number;
      total_bytes?: number;
    }) => void
  ) => PreloadUnsubscribe;
  onSttModelDownloadProgress: (
    cb: (p: { bytes: number; total: number }) => void
  ) => PreloadUnsubscribe;
  onSttModelsUpdated: (
    cb: (data: SttModelItem[] | SttModelsListPayload) => void
  ) => PreloadUnsubscribe;
  onSttFallback: (cb: (info: { model: string; message: string }) => void) => PreloadUnsubscribe;
  onSttReady: (cb: (data: { model: string }) => void) => PreloadUnsubscribe;
  onSttEngineReady: (cb: (data: { engine: string }) => void) => PreloadUnsubscribe;
  getAdaptiveState: () => Promise<{ currentTier: string; manualPreset: string | null }>;
  forceTier: (tierName: string) => Promise<{ success: boolean }>;
  addProcess: (name: string, path?: string) => Promise<{ success: boolean }>;
  getCacheStats: () => Promise<{
    entries: number;
    sizeBytes: number;
    hits: number;
    misses: number;
    evictions: number;
  }>;
  clearAudioCache: () => Promise<{
    success: boolean;
    clearedCount?: number;
    freedBytes?: number;
    error?: string;
  }>;
  clearCache: () => Promise<{
    success: boolean;
    clearedCount?: number;
    freedBytes?: number;
    error?: string;
  }>;
  startCalibration: () => Promise<{ success: boolean }>;
  finishCalibration: (audioBuffer: unknown) => Promise<{ ok?: boolean; success?: boolean }>;
  resetCalibration: () => Promise<{ ok?: boolean; success?: boolean }>;
}

export interface PreloadMediaVkApi {
  duckSystemAudio: (
    factor: number,
    enable: boolean
  ) => Promise<{ success: boolean; error?: string }>;
  onMediaPlay: (callback: (data: { url: string; title: string }) => void) => PreloadUnsubscribe;
  onMediaPause: (callback: () => void) => PreloadUnsubscribe;
  onMediaVolume: (callback: (volume: number) => void) => PreloadUnsubscribe;
  onMediaQuieter: (callback: (data?: unknown) => void) => PreloadUnsubscribe;
  onMediaLouder: (callback: (data?: unknown) => void) => PreloadUnsubscribe;
  onMediaVkStatus: (callback: (data: VkStatusPayload) => void) => PreloadUnsubscribe;
  getVkConnectionStatus: () => Promise<VkConnectionStatusPayload>;
  onMediaVkConnectionStatus: (
    callback: (status: VkConnectionStatusPayload) => void
  ) => PreloadUnsubscribe;
  vkControl: (action: VkCommandAction, data?: VkControlPayload) => Promise<VkSendResult>;
}

export interface PreloadTranscriptionApi {
  transcriptionCheckModel: (modelName: string) => Promise<boolean>;
  transcriptionDownloadModel: (
    modelName: string,
    device?: string
  ) => Promise<{ success: boolean; error?: string }>;
  transcriptionTranscribeWhisper: (
    modelName: string,
    samples: Float32Array,
    device?: string
  ) => Promise<{ success: boolean; result?: unknown; error?: string }>;
  transcriptionSendAudioChunk: (
    sessionId: string,
    chunk: ArrayBuffer,
    offset: number,
    totalSize: number
  ) => Promise<{ success: boolean; error?: string }>;
  transcriptionTranscribeWhisperChunked: (
    modelName: string,
    sessionId: string,
    device?: string
  ) => Promise<{ success: boolean; result?: unknown; error?: string }>;
  transcriptionTranscribeGemini: (
    base64Data: string,
    mimeType: string
  ) => Promise<{ success: boolean; text?: string; error?: string }>;
  transcriptionCancel: () => Promise<{ success: boolean; error?: string }>;
  onTranscriptionDownloadProgress: (
    callback: (data: {
      modelName: string;
      bytes_done: number;
      total_bytes: number;
      filename: string;
    }) => void
  ) => PreloadUnsubscribe;
  onTranscriptionChunk: (
    callback: (data: { text: string; timestamp: [number, number]; index: number }) => void
  ) => PreloadUnsubscribe;
}
