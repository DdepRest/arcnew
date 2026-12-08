import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useModelDownloadStore } from '../../modelDownload/stores/modelDownload.store';
import {
  useModelHubSession,
  resetModelHubSessionForTests
} from './useModelHubSession';

describe('ARC-074.14 single ownership of LLM download progress store updates', () => {
  let progressListeners: Array<(data: any) => void>;
  let mockApi: Record<string, ReturnType<typeof vi.fn>>;

  const flushPromises = async () => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    resetModelHubSessionForTests();
    progressListeners = [];

    mockApi = {
      getSystemMetrics: vi.fn().mockResolvedValue({ memoryTotalMb: 16384, vramTotalMb: 0 }),
      getActiveModelDownload: vi.fn().mockResolvedValue({ isDownloading: false }),
      checkBuiltinModel: vi.fn().mockResolvedValue(false),
      getSttStatus: vi.fn().mockResolvedValue({ ready: false, loadedModelIds: [], activeModelId: null }),
      listSttModels: vi.fn().mockResolvedValue({ isPending: false, models: [] }),
      getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'stopped', modelInstalled: false }),
      getTtsActiveEngine: vi.fn().mockResolvedValue({ activeEngine: null }),
      downloadBuiltinModel: vi.fn().mockResolvedValue({ success: true }),
      cancelBuiltinModelDownload: vi.fn().mockResolvedValue({ success: true }),
      cancelSttDownload: vi.fn().mockResolvedValue({ success: true }),
      onModelDownloadProgress: vi.fn((cb: (data: any) => void) => {
        progressListeners.push(cb);
        return () => {
          progressListeners = progressListeners.filter((listener) => listener !== cb);
        };
      }),
      onSttDownloadProgress: vi.fn(() => () => {}),
      onSttModelsUpdated: vi.fn(() => () => {})
    };

    vi.stubGlobal('window', { api: mockApi });
  });

  afterEach(() => {
    resetModelHubSessionForTests();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not call downloadStore.updateProgress() on normal progress events while retaining session state and completion sync', async () => {
    const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
    const downloadStore = useModelDownloadStore();
    const updateProgressSpy = vi.spyOn(downloadStore, 'updateProgress');

    const hub = useModelHubSession();
    hub.ensureGlobalListeners();
    expect(progressListeners).toHaveLength(1);

    // Seed a prior error state so we verify normal progress clears session error tracking
    progressListeners[0]({ filename: quantId, error: 'Временный сбой' });
    expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');
    expect(updateProgressSpy).not.toHaveBeenCalled();

    // Normal incremental progress event
    progressListeners[0]({
      filename: quantId,
      bytes_done: 50 * 1024 * 1024,
      total_bytes: 100 * 1024 * 1024
    });

    expect(updateProgressSpy).not.toHaveBeenCalled();
    expect(hub.quantStateMap.value[quantId]?.setupState).not.toBe('failed');

    // Completion event marks model downloaded and triggers checkAllStatuses() without touching downloadStore.updateProgress()
    mockApi.getActiveModelDownload.mockClear();
    mockApi.checkBuiltinModel.mockClear();

    progressListeners[0]({
      filename: quantId,
      bytes_done: 100 * 1024 * 1024,
      total_bytes: 100 * 1024 * 1024
    });

    expect(updateProgressSpy).not.toHaveBeenCalled();
    expect(hub.downloadState.value[quantId]?.downloaded).toBe(true);
    expect(mockApi.getActiveModelDownload).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(mockApi.checkBuiltinModel).toHaveBeenCalled();
  });

  it('does not call downloadStore.updateProgress() on error events while still updating session error state and quant snapshot', () => {
    const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
    const downloadStore = useModelDownloadStore();
    const updateProgressSpy = vi.spyOn(downloadStore, 'updateProgress');

    const hub = useModelHubSession();
    hub.ensureGlobalListeners();

    progressListeners[0]({
      filename: quantId,
      error: 'Сбой сети при загрузке GGUF'
    });

    expect(updateProgressSpy).not.toHaveBeenCalled();
    expect(downloadStore.errorText).toBe('');
    expect(hub.downloadActionError.value).toBe('Сбой сети при загрузке GGUF');
    expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');
    expect(hub.quantStateMap.value[quantId]?.detail).toBe('Сбой сети при загрузке GGUF');
  });

  it('preserves direct command-initiated downloadStore.updateProgress() calls inside downloadQuant()', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
    const downloadStore = useModelDownloadStore();
    const startLlmSpy = vi.spyOn(downloadStore, 'startLlmDownload');
    const updateProgressSpy = vi.spyOn(downloadStore, 'updateProgress');

    const hub = useModelHubSession();

    // Start + explicit failure response
    mockApi.downloadBuiltinModel.mockResolvedValueOnce({
      success: false,
      error: 'Недостаточно места на диске'
    });
    await hub.downloadQuant('llm-gguf', quantId);

    expect(startLlmSpy).toHaveBeenCalledTimes(1);
    expect(startLlmSpy).toHaveBeenCalledWith(quantId, expect.any(Number));
    expect(updateProgressSpy).toHaveBeenCalledTimes(1);
    expect(updateProgressSpy).toHaveBeenCalledWith(0, 0, quantId, 'Недостаточно места на диске', expect.any(Number));
    expect(updateProgressSpy.mock.calls[0][4]).toBeGreaterThan(0);
    expect(downloadStore.isDownloading).toBe(false);
    expect(downloadStore.errorText).toBe('Недостаточно места на диске');

    // Start + thrown IPC error
    startLlmSpy.mockClear();
    updateProgressSpy.mockClear();
    mockApi.downloadBuiltinModel.mockRejectedValueOnce(new Error('IPC failure'));
    await hub.downloadQuant('llm-gguf', quantId);

    expect(startLlmSpy).toHaveBeenCalledTimes(1);
    expect(startLlmSpy).toHaveBeenCalledWith(quantId, expect.any(Number));
    expect(updateProgressSpy).toHaveBeenCalledTimes(1);
    expect(updateProgressSpy).toHaveBeenCalledWith(0, 0, quantId, 'IPC failure', expect.any(Number));
    expect(updateProgressSpy.mock.calls[0][4]).toBeGreaterThan(0);
    expect(downloadStore.isDownloading).toBe(false);
    expect(downloadStore.errorText).toBe('IPC failure');
  });

  it('invokes downloadStore.updateProgress() exactly once per event when App.vue and useModelHubSession listeners coexist', () => {
    vi.useFakeTimers();
    const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
    const downloadStore = useModelDownloadStore();
    const updateProgressSpy = vi.spyOn(downloadStore, 'updateProgress');

    // Simulate App.vue root listener registered before Settings/Model Hub opens
    const unsubApp = (mockApi.onModelDownloadProgress as (cb: (data: any) => void) => () => void)((data: any) => {
      useModelDownloadStore().updateProgress(data.bytes_done, data.total_bytes, data.filename, data.error);
    });

    const hub = useModelHubSession();
    hub.ensureGlobalListeners();
    expect(progressListeners).toHaveLength(2);

    const emit = (payload: any) => {
      for (const listener of [...progressListeners]) {
        listener(payload);
      }
    };

    // Normal progress: exactly one store update, both store and session synchronized
    emit({
      filename: quantId,
      bytes_done: 50 * 1024 * 1024,
      total_bytes: 100 * 1024 * 1024
    });

    expect(updateProgressSpy).toHaveBeenCalledTimes(1);
    expect(hub.isQuantDownloading(quantId)).toBe(true);
    expect(hub.getQuantProgress(quantId)).toBe(50);
    expect(hub.quantStateMap.value[quantId]?.setupState).toBe('downloading');

    // Error event: exactly one store update, both store and session synchronized
    updateProgressSpy.mockClear();
    emit({
      filename: quantId,
      bytes_done: 0,
      total_bytes: 0,
      error: 'Разрыв соединения'
    });

    expect(updateProgressSpy).toHaveBeenCalledTimes(1);
    expect(downloadStore.errorText).toBe('Разрыв соединения');
    expect(hub.downloadActionError.value).toBe('Разрыв соединения');
    expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');

    // Unmounting App.vue removes its listener
    unsubApp();
    expect(progressListeners).toHaveLength(1);
    updateProgressSpy.mockClear();
    emit({
      filename: quantId,
      bytes_done: 60 * 1024 * 1024,
      total_bytes: 100 * 1024 * 1024
    });
    expect(updateProgressSpy).not.toHaveBeenCalled();
  });

  it('registers onModelDownloadProgress independently of onAppLoadingProgress and unsubscribes on unmount in App.vue', () => {
    const appSource = readFileSync(resolve(__dirname, '../../../App.vue'), 'utf-8');
    const bootstrapSource = readFileSync(resolve(__dirname, '../../../composables/useAppIpcBootstrap.ts'), 'utf-8');

    expect(appSource).toContain('useAppIpcBootstrap');
    expect(appSource).toMatch(/onMounted\(\(\)\s*=>\s*\{[\s\S]*?mountBootstrap\(\);[\s\S]*?\}\);/);
    expect(appSource).toMatch(/onUnmounted\(\(\)\s*=>\s*\{[\s\S]*?unmountBootstrap\(\);[\s\S]*?\}\);/);

    // Dedicated unsubscribe variable declared at composable scope
    expect(bootstrapSource).toMatch(/let\s+unsubModelDownloadProgress:\s*\(\(\)\s*=>\s*void\)\s*\|\s*null\s*=\s*null;/);

    // Registration must NOT be nested inside the onAppLoadingProgress availability check
    const loadingBlockMatch = bootstrapSource.match(
      /if\s*\(api\?\.onAppLoadingProgress\)\s*\{([\s\S]*?)\}\s*else\s*\{/
    );
    expect(loadingBlockMatch).not.toBeNull();
    expect(loadingBlockMatch![1]).not.toContain('onModelDownloadProgress');

    // Independent registration assigns the returned unsubscribe function
    expect(bootstrapSource).toMatch(
      /if\s*\(typeof\s+api\?\.onModelDownloadProgress\s*===\s*'function'\)\s*\{\s*unsubModelDownloadProgress\s*=\s*api\.onModelDownloadProgress\(/
    );

    // unmountBootstrap invokes and clears unsubModelDownloadProgress
    const unmountMatch = bootstrapSource.match(/const\s+unmountBootstrap\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)\};/);
    expect(unmountMatch).not.toBeNull();
    expect(unmountMatch![1]).toContain('unsubModelDownloadProgress()');
  });
});
