import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useModelDownloadStore } from '../../modelDownload/stores/modelDownload.store';
import { useSettingsStore } from '../stores/settings.store';
import { useLocalAIEngine, getLocalEngineSessionState } from './useLocalAIEngine';
import { resetModelHubSessionForTests, useModelHubSession } from './useModelHubSession';

describe('useLocalAIEngine downloadBuiltin lifecycle & concurrency guards (ARC-077.1)', () => {
  let downloadBuiltinModelMock: ReturnType<typeof vi.fn>;
  let cancelBuiltinModelDownloadMock: ReturnType<typeof vi.fn>;
  let checkBuiltinModelMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setActivePinia(createPinia());
    resetModelHubSessionForTests();

    const localState = getLocalEngineSessionState();
    localState.isBuiltinDownloaded.value = false;
    localState.checkingBuiltin.value = false;
    localState.hasProbedBuiltin.value = false;
    localState.builtinCheckError.value = null;
    localState.downloadingBuiltin.value = false;
    localState.verifiedInference.value = null;

    downloadBuiltinModelMock = vi.fn().mockResolvedValue({ success: true });
    cancelBuiltinModelDownloadMock = vi.fn().mockResolvedValue({ success: true });
    checkBuiltinModelMock = vi.fn().mockResolvedValue(true);

    vi.stubGlobal('window', {
      api: {
        downloadBuiltinModel: downloadBuiltinModelMock,
        cancelBuiltinModelDownload: cancelBuiltinModelDownloadMock,
        checkBuiltinModel: checkBuiltinModelMock,
        getActiveModelDownload: vi.fn().mockResolvedValue({ isDownloading: false }),
        getSttStatus: vi.fn().mockResolvedValue({ ready: false, loadedModelIds: [], activeModelId: null }),
        listSttModels: vi.fn().mockResolvedValue([]),
        getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'stopped' }),
        onModelDownloadProgress: vi.fn(() => () => {}),
        onSttDownloadProgress: vi.fn(() => () => {}),
        onSttModelsUpdated: vi.fn(() => () => {})
      }
    });
  });

  afterEach(() => {
    resetModelHubSessionForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('completes downloadBuiltin() with force: true, synchronizes Model Hub state, and calls finishLlmDownload and checkAllStatuses', async () => {
    const modelId = 'LFM3-1.7B-Q4_K_M.gguf';
    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = modelId;

    const downloadStore = useModelDownloadStore();
    const finishLlmSpy = vi.spyOn(downloadStore, 'finishLlmDownload');
    const hub = useModelHubSession();
    const localEngine = useLocalAIEngine();
    const localState = getLocalEngineSessionState();

    let resolveDownload: ((res: any) => void) | null = null;
    downloadBuiltinModelMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        })
    );

    const promise = localEngine.downloadBuiltin();
    expect(downloadBuiltinModelMock).toHaveBeenCalledWith(modelId, true);
    expect(localState.downloadingBuiltin.value).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(true);
    const activeToken = downloadStore.llmOperationToken;

    resolveDownload!({ success: true });
    await promise;

    expect(localState.isBuiltinDownloaded.value).toBe(true);
    expect(localState.downloadingBuiltin.value).toBe(false);
    expect(hub.downloadState.value[modelId]?.downloaded).toBe(true);
    expect(finishLlmSpy).toHaveBeenCalledWith(modelId, true, undefined, activeToken);
    expect(downloadStore.isLlmDownloading).toBe(false);
    expect(checkBuiltinModelMock).toHaveBeenCalledWith(modelId);
  });

  it('handles explicit error response and rejected IPC promise by updating testInferenceError and downloadStore error state', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const modelId = 'LFM3-1.7B-Q4_K_M.gguf';
    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = modelId;
    checkBuiltinModelMock.mockResolvedValue(false);

    const downloadStore = useModelDownloadStore();
    const updateProgressSpy = vi.spyOn(downloadStore, 'updateProgress');
    const localEngine = useLocalAIEngine();
    const localState = getLocalEngineSessionState();

    // 1. Explicit { success: false, error: '...' } response
    downloadBuiltinModelMock.mockResolvedValueOnce({
      success: false,
      error: 'Недостаточно места на диске'
    });

    await localEngine.downloadBuiltin();

    expect(localEngine.testInferenceError.value).toBe('Недостаточно места на диске');
    expect(downloadStore.errorText).toBe('Недостаточно места на диске');
    expect(downloadStore.isLlmDownloading).toBe(false);
    expect(localState.downloadingBuiltin.value).toBe(false);
    expect(localState.isBuiltinDownloaded.value).toBe(false);
    expect(updateProgressSpy).toHaveBeenLastCalledWith(
      0,
      0,
      modelId,
      'Недостаточно места на диске',
      expect.any(Number)
    );

    // 2. Thrown / rejected IPC error
    downloadBuiltinModelMock.mockRejectedValueOnce(new Error('Разрыв соединения'));

    await localEngine.downloadBuiltin();

    expect(localEngine.testInferenceError.value).toBe('Разрыв соединения');
    expect(downloadStore.errorText).toBe('Разрыв соединения');
    expect(downloadStore.isLlmDownloading).toBe(false);
    expect(localState.downloadingBuiltin.value).toBe(false);
  });

  it('rejects downloadBuiltin() when another LLM download is already active in downloadStore', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = 'LFM3-1.7B-Q4_K_M.gguf';

    const downloadStore = useModelDownloadStore();
    const localEngine = useLocalAIEngine();
    const localState = getLocalEngineSessionState();

    expect(downloadStore.startLlmDownload('qwen2.5-1.5b-instruct-q4_k_m.gguf', 1120000000)).toBe(true);
    const activeToken = downloadStore.llmOperationToken;

    await localEngine.downloadBuiltin();

    expect(downloadBuiltinModelMock).not.toHaveBeenCalled();
    expect(localState.downloadingBuiltin.value).toBe(false);
    expect(downloadStore.llmDownloadFilename).toBe('qwen2.5-1.5b-instruct-q4_k_m.gguf');
    expect(downloadStore.llmOperationToken).toBe(activeToken);
  });

  it('ignores stale IPC resolution after cancellation when no new download is started and resets downloadingBuiltin', async () => {
    const modelId = 'LFM3-1.7B-Q4_K_M.gguf';
    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = modelId;
    checkBuiltinModelMock.mockResolvedValue(false);

    const downloadStore = useModelDownloadStore();
    const hub = useModelHubSession();
    const localEngine = useLocalAIEngine();
    const localState = getLocalEngineSessionState();

    let resolveDownload: ((res: any) => void) | null = null;
    downloadBuiltinModelMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        })
    );

    const promise = localEngine.downloadBuiltin();
    expect(localState.downloadingBuiltin.value).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(true);

    await downloadStore.cancelLlmDownload(modelId);
    expect(downloadStore.isLlmDownloading).toBe(false);

    resolveDownload!({ success: true });
    await promise;

    expect(localState.downloadingBuiltin.value).toBe(false);
    expect(localState.isBuiltinDownloaded.value).toBe(false);
    expect(hub.downloadState.value[modelId]?.downloaded).not.toBe(true);
  });

  it('prevents late finally of a cancelled download from resetting downloadingBuiltin or calling checkBuiltin() when a new download has started', async () => {
    const firstModelId = 'LFM3-1.7B-Q4_K_M.gguf';
    const secondModelId = 'qwen2.5-1.5b-instruct-q4_k_m.gguf';

    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = firstModelId;
    checkBuiltinModelMock.mockResolvedValue(false);

    const downloadStore = useModelDownloadStore();
    const hub = useModelHubSession();
    const localEngine = useLocalAIEngine();
    const localState = getLocalEngineSessionState();

    let resolveFirstDownload: ((res: any) => void) | null = null;
    let resolveSecondDownload: ((res: any) => void) | null = null;

    downloadBuiltinModelMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstDownload = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondDownload = resolve;
          })
      );

    // 1. Start first download
    const firstPromise = localEngine.downloadBuiltin();
    expect(localState.downloadingBuiltin.value).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(true);
    expect(downloadStore.llmDownloadFilename).toBe(firstModelId);
    const firstToken = downloadStore.llmOperationToken;

    // 2. Cancel first download while its IPC promise is still pending
    await downloadStore.cancelLlmDownload(firstModelId);
    expect(downloadStore.isLlmDownloading).toBe(false);

    // 3. Switch target model, flush watcher microtask, and start a second download BEFORE the first IPC promise settles
    settingsStore.builtinLLMModel = secondModelId;
    await Promise.resolve();
    checkBuiltinModelMock.mockClear();

    const secondPromise = localEngine.downloadBuiltin();
    expect(localState.downloadingBuiltin.value).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(true);
    expect(downloadStore.llmDownloadFilename).toBe(secondModelId);
    const secondToken = downloadStore.llmOperationToken;
    expect(secondToken).not.toBe(firstToken);

    // 4. First (cancelled) IPC request resolves late while second download is still active
    resolveFirstDownload!({ success: true });
    await firstPromise;

    // Late finally of first request MUST NOT reset downloadingBuiltin or trigger checkBuiltin()
    expect(localState.downloadingBuiltin.value).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(true);
    expect(downloadStore.llmDownloadFilename).toBe(secondModelId);
    expect(downloadStore.llmOperationToken).toBe(secondToken);
    expect(hub.downloadState.value[firstModelId]?.downloaded).not.toBe(true);
    expect(checkBuiltinModelMock).not.toHaveBeenCalled();

    // 5. Second download completes normally
    checkBuiltinModelMock.mockResolvedValue(true);
    resolveSecondDownload!({ success: true });
    await secondPromise;

    expect(localState.downloadingBuiltin.value).toBe(false);
    expect(localState.isBuiltinDownloaded.value).toBe(true);
    expect(hub.downloadState.value[secondModelId]?.downloaded).toBe(true);
    expect(downloadStore.isLlmDownloading).toBe(false);
    expect(checkBuiltinModelMock).toHaveBeenCalledWith(secondModelId);
  });
});
