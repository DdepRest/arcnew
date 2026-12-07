import type { IpcRenderer } from 'electron';
import type { AiProviderConfig, PreloadAiApi } from '../shared/types/preload';
import type { PlainSerializer } from './preload-utils';

export function createAiPreloadApi(
  ipcRenderer: IpcRenderer,
  plain: PlainSerializer
): PreloadAiApi {
  return {
    aiRequest: (text: string, context: any[], reqId: string, settings?: any) => {
      const defaultFromStorage =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem('arc_smart_cache_enabled') === 'true'
          : false;
      return ipcRenderer.invoke(
        'ai:request',
        plain({
          text,
          context,
          reqId,
          settings: { smartCacheEnabled: defaultFromStorage, ...(settings || {}) }
        })
      );
    },
    abortAiRequest: () => ipcRenderer.invoke('ai:abort-request'),
    aiPrefillPartial: (payload: {
      partialText: string;
      context?: any[];
      settings?: any;
      utteranceId?: string;
    }) => ipcRenderer.invoke('ai:prefill-partial', plain(payload)),
    aiCancelPrefill: (reason?: string) => ipcRenderer.invoke('ai:cancel-prefill', reason),
    getAiPrefillStats: () => ipcRenderer.invoke('ai:prefill-stats'),
    getLlmCacheStats: () => ipcRenderer.invoke('ai:cache-stats'),
    clearLlmCache: () => ipcRenderer.invoke('ai:cache-clear'),
    onAiChunk: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, value: any) => callback(value);
      ipcRenderer.on('ai:chunk', subscription);
      return () => ipcRenderer.removeListener('ai:chunk', subscription);
    },
    onAiRouteInfo: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, value: any) => callback(value);
      ipcRenderer.on('ai:route-info', subscription);
      return () => ipcRenderer.removeListener('ai:route-info', subscription);
    },
    onAiTextCorrected: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, value: any) => callback(value);
      ipcRenderer.on('ai:text-corrected', subscription);
      return () => ipcRenderer.removeListener('ai:text-corrected', subscription);
    },
    getAiProviders: () => ipcRenderer.invoke('ai:get-providers'),
    getQuarantinedAiProviders: () => ipcRenderer.invoke('ai:get-quarantined-providers'),
    resetAiProviderHealth: (id: string) => ipcRenderer.invoke('ai:reset-provider-health', id),
    saveAiProvider: (provider: AiProviderConfig) =>
      ipcRenderer.invoke('ai:save-provider', provider),
    deleteAiProvider: (id: string) => ipcRenderer.invoke('ai:delete-provider', id),
    testAiConnection: (provider: AiProviderConfig) =>
      ipcRenderer.invoke('ai:test-connection', provider),
    getAvailableModels: (provider: AiProviderConfig) =>
      ipcRenderer.invoke('ai:get-available-models', provider),
    scanFreeLlm: (host?: string) => ipcRenderer.invoke('ai:scan-freellm', host),
    checkBuiltinModel: (modelName?: string) =>
      ipcRenderer.invoke('ai:check-builtin-model', modelName),
    downloadBuiltinModel: (modelName?: string, force?: boolean) =>
      ipcRenderer.invoke('ai:download-builtin-model', modelName, force),
    cancelBuiltinModelDownload: () => ipcRenderer.invoke('ai:cancel-builtin-download'),
    initializeBuiltinModel: (modelName?: string, settings?: any) =>
      ipcRenderer.invoke('ai:initialize-builtin-model', modelName, settings),
    forceUnloadAiModel: () => ipcRenderer.invoke('ai:force-unload'),
    testBuiltinModel: (modelName?: string, promptText?: string, maxTokens?: number) =>
      ipcRenderer.invoke('ai:test-builtin-model', modelName, promptText, maxTokens),
    checkOllamaOnline: () => ipcRenderer.invoke('ai:check-ollama-online'),
    logDialog: (userText: string, arcResponse: string, details?: any) =>
      ipcRenderer.invoke('ai:log-dialog', { userText, arcResponse, details }),
    analyzeScreenVision: () => ipcRenderer.invoke('ai:analyze-vision'),
    analyzeVision: (payload?: { imageBase64?: string; mimeType?: string; prompt?: string }) =>
      ipcRenderer.invoke('ai:analyze-vision', plain(payload)),
    classifyCommand: (text: string, settings?: any) =>
      ipcRenderer.invoke('ai:classify-command', { text, settings }),
    onModelDownloadProgress: (callback: (data: any) => void) => {
      const subscription = (_event: unknown, data: any) => callback(data);
      ipcRenderer.on('model:download-progress', subscription);
      return () => ipcRenderer.removeListener('model:download-progress', subscription);
    },
    onLlmFallbackRequired: (
      callback: (data: {
        modelName: string;
        sizeBytes: number;
        reason: string;
        timeoutMs: number;
      }) => void
    ) => {
      const subscription = (_event: unknown, data: any) => callback(data);
      ipcRenderer.on('llm:fallback-required', subscription);
      return () => ipcRenderer.removeListener('llm:fallback-required', subscription);
    },
    approveLlmFallback: () => ipcRenderer.invoke('llm:approve-fallback'),
    rejectLlmFallback: () => ipcRenderer.invoke('llm:reject-fallback'),
    getActiveModelDownload: () => ipcRenderer.invoke('ai:get-active-download'),
    cancelBuiltinDownload: () => ipcRenderer.invoke('ai:cancel-builtin-download'),
    resetHfCooldown: () => ipcRenderer.invoke('hf:reset-cooldown'),
    onHfCooldownTick: (callback: (data: { remainingSeconds: number }) => void) => {
      const subscription = (_event: unknown, data: { remainingSeconds: number }) =>
        callback(data);
      ipcRenderer.on('hf:cooldown-tick', subscription);
      return () => ipcRenderer.removeListener('hf:cooldown-tick', subscription);
    },
    onAiModelLoading: (
      callback: (data: { modelName: string; status: 'loading' | 'ready' | 'error' }) => void
    ) => {
      const subscription = (
        _event: unknown,
        data: { modelName: string; status: 'loading' | 'ready' | 'error' }
      ) => callback(data);
      ipcRenderer.on('ai:model-loading', subscription);
      return () => ipcRenderer.removeListener('ai:model-loading', subscription);
    },
    getMultimodalModel: () => ipcRenderer.invoke('ai:get-multimodal-model')
  };
}
