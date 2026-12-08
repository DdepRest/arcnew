import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { MODEL_REGISTRY } from '../components/sections/model-hub.registry';
import {
  useModelHubSession,
  resetModelHubSessionForTests,
  getQuantCompatibility
} from './useModelHubSession';

interface MockElectronApi {
  getSystemMetrics: ReturnType<typeof vi.fn>;
  getActiveModelDownload: ReturnType<typeof vi.fn>;
  checkBuiltinModel: ReturnType<typeof vi.fn>;
  getSttStatus: ReturnType<typeof vi.fn>;
  listSttModels: ReturnType<typeof vi.fn>;
  getTtsServerStatus: ReturnType<typeof vi.fn>;
  getTtsActiveEngine: ReturnType<typeof vi.fn>;
  downloadBuiltinModel: ReturnType<typeof vi.fn>;
  downloadSttModel: ReturnType<typeof vi.fn>;
  cancelBuiltinModelDownload: ReturnType<typeof vi.fn>;
  cancelSttDownload: ReturnType<typeof vi.fn>;
  onModelDownloadProgress: ReturnType<typeof vi.fn>;
  onSttDownloadProgress: ReturnType<typeof vi.fn>;
  onSttModelsUpdated: ReturnType<typeof vi.fn>;
}

describe('useModelHubSession lifecycle and orchestration regression suite', () => {
  let mockApi: MockElectronApi;
  let llmProgressCb: ((data: any) => void) | null = null;
  let sttProgressCb: ((data: any) => void) | null = null;

  const flushPromises = async () => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  };

  const createMockApi = (overrides: Partial<MockElectronApi> = {}): MockElectronApi => ({
    getSystemMetrics: vi.fn().mockResolvedValue({ memoryTotalMb: 16384, vramTotalMb: 8192 }),
    getActiveModelDownload: vi.fn().mockResolvedValue({ isDownloading: false }),
    checkBuiltinModel: vi.fn().mockResolvedValue(false),
    getSttStatus: vi.fn().mockResolvedValue({ ready: false, loadedModelIds: [], activeModelId: null }),
    listSttModels: vi.fn().mockResolvedValue({ isPending: false, models: [] }),
    getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'stopped', modelInstalled: false }),
    getTtsActiveEngine: vi.fn().mockResolvedValue({ activeEngine: null }),
    downloadBuiltinModel: vi.fn().mockResolvedValue({ success: true }),
    downloadSttModel: vi.fn().mockResolvedValue({ success: true }),
    cancelBuiltinModelDownload: vi.fn().mockResolvedValue({ success: true }),
    cancelSttDownload: vi.fn().mockResolvedValue({ success: true }),
    onModelDownloadProgress: vi.fn((cb: (data: any) => void) => {
      llmProgressCb = cb;
      return () => {};
    }),
    onSttDownloadProgress: vi.fn((cb: (data: any) => void) => {
      sttProgressCb = cb;
      return () => {};
    }),
    onSttModelsUpdated: vi.fn(() => () => {}),
    ...overrides
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    resetModelHubSessionForTests();
    llmProgressCb = null;
    sttProgressCb = null;
    mockApi = createMockApi();
    vi.stubGlobal('window', { api: mockApi });
  });

  afterEach(() => {
    resetModelHubSessionForTests();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('session initialization and hardware detection', () => {
    it('detects RAM and VRAM, enables GPU profile by default when VRAM > 0, and recalculates compatibleCount on toggle', async () => {
      const hub = useModelHubSession();
      await hub.initializeSession();

      expect(mockApi.getSystemMetrics).toHaveBeenCalledTimes(1);
      expect(hub.systemRamGb.value).toBe(16);
      expect(hub.systemVramGb.value).toBe(8);
      expect(hub.useGpuCalc.value).toBe(true);
      expect(hub.targetMemoryGb.value).toBe(8);

      const expectedAt8Gb = MODEL_REGISTRY.filter(m =>
        m.quants.some(q => getQuantCompatibility(q.minRamGb, 8) === 'COMPATIBLE')
      ).length;
      expect(hub.compatibleCount.value).toBe(expectedAt8Gb);

      // Switch to CPU/RAM profile (16 GB)
      hub.useGpuCalc.value = false;
      expect(hub.targetMemoryGb.value).toBe(16);

      const expectedAt16Gb = MODEL_REGISTRY.filter(m =>
        m.quants.some(q => getQuantCompatibility(q.minRamGb, 16) === 'COMPATIBLE')
      ).length;
      expect(hub.compatibleCount.value).toBe(expectedAt16Gb);
      expect(expectedAt16Gb).toBeGreaterThan(expectedAt8Gb);
    });

    it('falls back to RAM profile when VRAM is absent and respects hardwareInitialized singleton guard', async () => {
      mockApi.getSystemMetrics.mockResolvedValue({ memoryTotalMb: 32768, vramTotalMb: 0 });

      const hub = useModelHubSession();
      await hub.initializeSession();
      await hub.initializeSession();

      expect(mockApi.getSystemMetrics).toHaveBeenCalledTimes(1);
      expect(hub.systemRamGb.value).toBe(32);
      expect(hub.systemVramGb.value).toBeNull();
      expect(hub.useGpuCalc.value).toBe(false);
      expect(hub.targetMemoryGb.value).toBe(32);
    });

    it('degrades gracefully to null memory specs when getSystemMetrics throws', async () => {
      mockApi.getSystemMetrics.mockRejectedValue(new Error('Hardware probe failed'));

      const hub = useModelHubSession();
      await hub.initializeSession();

      expect(hub.systemRamGb.value).toBeNull();
      expect(hub.systemVramGb.value).toBeNull();
      expect(hub.useGpuCalc.value).toBe(false);
      expect(hub.targetMemoryGb.value).toBeNull();
      expect(hub.compatibleCount.value).toBeNull();
    });
  });

  describe('Electron API unavailable state', () => {
    it('sets UNAVAILABLE disk status and BUNDLED_UNVERIFIED TTS state when window.api is absent', async () => {
      vi.stubGlobal('window', {});

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.diskCheckStatus.value).toBe('UNAVAILABLE');
      expect(hub.diskCheckError.value).toBe('Интерфейс Electron API недоступен в текущем окружении');
      expect(hub.ttsVerificationStatus.value).toBe('BUNDLED_UNVERIFIED');
    });

    it('sets desktop-only downloadActionError when downloadQuant is called without window.api', async () => {
      vi.stubGlobal('window', {});

      const hub = useModelHubSession();
      await hub.downloadQuant('llm-gguf', 'qwen1.5-0.5b-chat-q4_k_m.gguf');

      expect(hub.downloadActionError.value).toBe(
        'Загрузка моделей доступна только в десктопном приложении A.R.C.'
      );
    });
  });

  describe('global LLM download progress events (onModelDownloadProgress)', () => {
    it('registers global listeners only once across multiple ensureGlobalListeners() calls', () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();
      hub.ensureGlobalListeners();

      expect(mockApi.onModelDownloadProgress).toHaveBeenCalledTimes(1);
      expect(mockApi.onSttDownloadProgress).toHaveBeenCalledTimes(1);
      expect(mockApi.onSttModelsUpdated).toHaveBeenCalledTimes(1);
    });

    it('tracks incremental LLM progress, updates getQuantProgress, and triggers checkAllStatuses on completion', async () => {
      vi.useFakeTimers();
      const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      await hub.initializeSession();

      mockApi.getActiveModelDownload.mockClear();
      mockApi.checkBuiltinModel.mockClear();

      // App.vue owns downloadStore.updateProgress() for incoming IPC progress events
      hub.downloadStore.updateProgress(50 * 1024 * 1024, 100 * 1024 * 1024, quantId);
      llmProgressCb!({
        filename: quantId,
        bytes_done: 50 * 1024 * 1024,
        total_bytes: 100 * 1024 * 1024
      });

      expect(hub.isQuantDownloading(quantId)).toBe(true);
      expect(hub.getQuantProgress(quantId)).toBe(50);
      expect(hub.quantStateMap.value[quantId]?.setupState).toBe('downloading');

      // Completion threshold: done >= total
      hub.downloadStore.updateProgress(100 * 1024 * 1024, 100 * 1024 * 1024, quantId);
      llmProgressCb!({
        filename: quantId,
        bytes_done: 100 * 1024 * 1024,
        total_bytes: 100 * 1024 * 1024
      });

      expect(hub.downloadState.value[quantId]?.downloaded).toBe(true);
      expect(mockApi.getActiveModelDownload).toHaveBeenCalledTimes(1);
      await flushPromises();
      expect(mockApi.checkBuiltinModel).toHaveBeenCalled();
    });

    it('handles LLM download progress error payloads and transitions quant snapshot to failed', async () => {
      const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      hub.downloadStore.updateProgress(10, 100, quantId);
      llmProgressCb!({
        filename: quantId,
        bytes_done: 10,
        total_bytes: 100
      });
      expect(hub.isQuantDownloading(quantId)).toBe(true);

      hub.downloadStore.updateProgress(0, 0, quantId, 'Сбой соединения с HuggingFace');
      llmProgressCb!({
        filename: quantId,
        error: 'Сбой соединения с HuggingFace'
      });

      expect(hub.isQuantDownloading(quantId)).toBe(false);
      expect(hub.downloadActionError.value).toBe('Сбой соединения с HuggingFace');
      expect(hub.downloadStore.errorText).toBe('Сбой соединения с HuggingFace');
      expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');
      expect(hub.quantStateMap.value[quantId]?.detail).toBe('Сбой соединения с HuggingFace');
    });
  });

  describe('STT download progress and terminal states (onSttDownloadProgress)', () => {
    it('normalizes STT aliases and tracks downloading, verifying, and completed states', async () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // Raw alias 'sherpa-zipformer-ru' normalizes to canonical 'zipformer-ru'
      sttProgressCb!({
        modelId: 'sherpa-zipformer-ru',
        status: 'downloading',
        percent: 35
      });

      expect(hub.sttDownloadState.value['zipformer-ru']).toEqual({
        downloading: true,
        percent: 35,
        error: undefined
      });
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.getQuantProgress('zipformer-ru')).toBe(35);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');

      // Non-terminal verifying stage stops active downloading, adds to verifyingIds, and preserves last valid percent
      mockApi.getActiveModelDownload.mockClear();
      sttProgressCb!({
        modelId: 'sherpa-zipformer-ru',
        status: 'verifying'
      });
      expect(hub.sttDownloadState.value['zipformer-ru']?.downloading).toBe(false);
      expect(hub.sttDownloadState.value['zipformer-ru']?.percent).toBe(35);
      expect(hub.verifyingIds.value.has('zipformer-ru')).toBe(true);
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(false);
      expect(hub.getQuantProgress('zipformer-ru')).toBe(0);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('verifying');
      expect(mockApi.getActiveModelDownload).not.toHaveBeenCalled();

      // Transition to completed (terminal)
      mockApi.getActiveModelDownload.mockClear();
      mockApi.listSttModels.mockClear();

      sttProgressCb!({
        modelId: 'sherpa-zipformer-ru',
        status: 'completed',
        percent: 100
      });

      expect(hub.sttDownloadState.value['zipformer-ru']?.downloading).toBe(false);
      expect(hub.verifyingIds.value.has('zipformer-ru')).toBe(false);
      expect(hub.downloadState.value['zipformer-ru']?.downloaded).toBe(true);
      expect(mockApi.getActiveModelDownload).toHaveBeenCalledTimes(1);
    });

    it('transitions STT download to failed on error status (preserving last percent when omitted) and cancelled on cancelled status', () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      sttProgressCb!({
        modelId: 'sherpa-whisper-turbo',
        status: 'downloading',
        percent: 44
      });

      // Error terminal state without percent preserves last valid percent (44)
      sttProgressCb!({
        modelId: 'whisper-base-ru',
        status: 'error',
        error: 'Контрольная сумма архива не совпала'
      });

      expect(hub.sttDownloadState.value['Xenova/whisper-base']).toEqual({
        downloading: false,
        percent: 44,
        error: 'Контрольная сумма архива не совпала'
      });
      expect(hub.downloadActionError.value).toBe('Контрольная сумма архива не совпала');
      expect(hub.quantStateMap.value['Xenova/whisper-base']?.setupState).toBe('failed');
      expect(hub.quantStateMap.value['Xenova/whisper-base']?.detail).toBe('Контрольная сумма архива не совпала');

      // Cancelled terminal state clears previous error and sets setupState to cancelled
      sttProgressCb!({
        modelId: 'whisper-base-ru',
        status: 'cancelled',
        percent: 0
      });

      expect(hub.sttDownloadState.value['Xenova/whisper-base']?.downloading).toBe(false);
      expect(hub.quantStateMap.value['Xenova/whisper-base']?.setupState).toBe('cancelled');
    });

    it('ignores unknown STT modelIds and unknown status values (fail-closed) and isolates parallel STT models', () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      sttProgressCb!({ modelId: 'unknown-model-id', status: 'downloading', percent: 50 });
      sttProgressCb!({ modelId: 'qwen1.5-0.5b-chat-q4_k_m.gguf', status: 'downloading', percent: 50 });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'unknown-status', percent: 50 });

      expect(hub.sttDownloadState.value['unknown-model-id']).toBeUndefined();
      expect(hub.sttDownloadState.value['qwen1.5-0.5b-chat-q4_k_m.gguf']).toBeUndefined();
      expect(hub.sttDownloadState.value['zipformer-ru']).toBeUndefined();
      expect(hub.verifyingIds.value.size).toBe(0);

      // Parallel STT downloads remain isolated per model
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 60 });
      sttProgressCb!({ modelId: 'gigaam', status: 'verifying', percent: 100 });

      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.getQuantProgress('zipformer-ru')).toBe(60);
      expect(hub.isQuantDownloading('gigaam-ctc')).toBe(false);
      expect(hub.verifyingIds.value.has('gigaam-ctc')).toBe(true);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('verifying');
    });

    it('reports accurate LLM downloading state and progress even while STT owns the shared Pinia slot', () => {
      const llmId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // STT claims shared Pinia telemetry slot
      hub.downloadStore.updateSttProgress({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 25
      });
      // LLM starts concurrently
      hub.downloadStore.startLlmDownload(llmId, 1000);
      hub.downloadStore.updateProgress(650, 1000, llmId);

      expect(hub.downloadStore.taskType).toBe('stt-download');
      expect(hub.isQuantDownloading(llmId)).toBe(true);
      expect(hub.getQuantProgress(llmId)).toBe(65);
    });
  });

  describe('model status synchronization (checkAllStatuses)', () => {
    it('synchronizes LLM, STT, and TTS models, updates installedQuantsCount, and sets diskCheckStatus to SYNCED', async () => {
      mockApi.checkBuiltinModel.mockImplementation(async (id: string) =>
        id === 'qwen1.5-0.5b-chat-q4_k_m.gguf' || id === 'llama-3-8b-instruct-q4_k_m.gguf'
      );
      mockApi.listSttModels.mockResolvedValue({
        isPending: false,
        models: [
          { id: 'zipformer-ru', downloaded: true, integrity: { status: 'verified', algorithm: 'sha256' } }
        ]
      });
      mockApi.getTtsServerStatus.mockResolvedValue({
        status: 'ready',
        modelInstalled: true,
        integrity: {
          state: 'READY',
          modelFile: { status: 'verified', sha256Prefix: 'abc12345' }
        }
      });
      mockApi.getTtsActiveEngine.mockResolvedValue({ activeEngine: 'silero' });

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.diskCheckStatus.value).toBe('SYNCED');
      expect(hub.diskCheckError.value).toBeNull();
      expect(hub.lastDiskCheckAt.value).toBeTypeOf('number');
      // 2 LLM quants + 1 STT quant + 1 TTS quant = 4 installed canonical quants
      expect(hub.installedQuantsCount.value).toBe(4);
    });

    it('sets diskCheckStatus to ERROR and captures error message when checkBuiltinModel throws', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mockApi.checkBuiltinModel.mockRejectedValue(new Error('Disk I/O read failure'));

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.diskCheckStatus.value).toBe('ERROR');
      expect(hub.diskCheckError.value).toBe('Disk I/O read failure');
    });
  });

  describe('TTS verification states', () => {
    it('evaluates ACTIVE state when Silero TTS server is ready and selected as active engine', async () => {
      mockApi.getTtsServerStatus.mockResolvedValue({
        status: 'ready',
        modelInstalled: true,
        integrity: {
          state: 'READY',
          modelFile: { status: 'verified', sha256Prefix: 'cafe1234' }
        }
      });
      mockApi.getTtsActiveEngine.mockResolvedValue({ activeEngine: 'silero' });

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.ttsVerificationStatus.value).toBe('ACTIVE');
      expect(hub.downloadState.value['v5_6_ru.pt']?.downloaded).toBe(true);
      expect(hub.quantStateMap.value['v5_6_ru.pt']?.readinessLayer).toBe('active');
    });

    it('evaluates TAMPERED state when Silero TTS integrity check fails', async () => {
      mockApi.getTtsServerStatus.mockResolvedValue({
        status: 'stopped',
        modelInstalled: true,
        integrity: {
          state: 'ERROR',
          modelFile: { status: 'tampered', reason: 'SHA-256 mismatch on v5_6_ru.pt' }
        }
      });
      mockApi.getTtsActiveEngine.mockResolvedValue({ activeEngine: 'silero' });

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.ttsVerificationStatus.value).toBe('TAMPERED');
      expect(hub.downloadState.value['v5_6_ru.pt']?.downloaded).toBe(false);
      expect(hub.quantStateMap.value['v5_6_ru.pt']?.setupState).toBe('failed');
      expect(hub.quantStateMap.value['v5_6_ru.pt']?.detail).toBe('SHA-256 mismatch on v5_6_ru.pt');
    });

    it('evaluates BUNDLED_UNVERIFIED with checking when starting and consent_required when stopped without model', async () => {
      mockApi.getTtsServerStatus.mockResolvedValue({
        status: 'starting',
        modelInstalled: false
      });
      mockApi.getTtsActiveEngine.mockResolvedValue({ activeEngine: null });

      const hub = useModelHubSession();
      await hub.checkAllStatuses();

      expect(hub.ttsVerificationStatus.value).toBe('BUNDLED_UNVERIFIED');
      expect(hub.quantStateMap.value['v5_6_ru.pt']?.setupState).toBe('checking');

      // When stopped and not installed -> consent_required
      mockApi.getTtsServerStatus.mockResolvedValue({
        status: 'stopped',
        modelInstalled: false
      });
      await hub.checkAllStatuses();

      expect(hub.ttsVerificationStatus.value).toBe('BUNDLED_UNVERIFIED');
      expect(hub.quantStateMap.value['v5_6_ru.pt']?.setupState).toBe('consent_required');
    });
  });

  describe('low-RAM download confirmation gate', () => {
    it('requires two-step confirmLowRam confirmation when quant minRamGb exceeds targetMemoryGb', async () => {
      // Set system memory to 4 GB so llama-3-8b-instruct-q4_k_m.gguf (minRamGb: 8) is INCOMPATIBLE
      mockApi.getSystemMetrics.mockResolvedValue({ memoryTotalMb: 4096, vramTotalMb: 0 });

      const hub = useModelHubSession();
      await hub.initializeSession();
      expect(hub.targetMemoryGb.value).toBe(4);

      const quantId = 'llama-3-8b-instruct-q4_k_m.gguf';
      expect(hub.confirmLowRam.value.has(quantId)).toBe(false);

      // First call adds quantId to confirmLowRam and does not invoke IPC
      await hub.downloadQuant('llm-gguf', quantId);
      expect(hub.confirmLowRam.value.has(quantId)).toBe(true);
      expect(mockApi.downloadBuiltinModel).not.toHaveBeenCalled();

      // Second call proceeds with IPC download
      await hub.downloadQuant('llm-gguf', quantId);
      expect(mockApi.downloadBuiltinModel).toHaveBeenCalledWith(quantId);
    });
  });

  describe('LLM and STT downloadQuant execution paths', () => {
    it('handles LLM download success, explicit failure, cancellation response, and thrown IPC exception', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const quantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();

      // 1. Success path
      mockApi.downloadBuiltinModel.mockResolvedValueOnce({ success: true });
      await hub.downloadQuant('llm-gguf', quantId);
      expect(mockApi.downloadBuiltinModel).toHaveBeenCalledWith(quantId);
      expect(hub.downloadStore.isDownloading).toBe(false);

      // 2. Explicit failure response ({ success: false, error: '...' })
      mockApi.downloadBuiltinModel.mockResolvedValueOnce({
        success: false,
        error: 'Недостаточно места на диске'
      });
      await hub.downloadQuant('llm-gguf', quantId);
      expect(hub.downloadActionError.value).toBe('Недостаточно места на диске');
      expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');

      // 3. Explicit cancelled response ({ success: false, cancelled: true })
      mockApi.downloadBuiltinModel.mockResolvedValueOnce({
        success: false,
        cancelled: true
      });
      await hub.downloadQuant('llm-gguf', quantId);
      expect(hub.quantStateMap.value[quantId]?.setupState).toBe('cancelled');

      // 4. Thrown IPC exception
      mockApi.downloadBuiltinModel.mockRejectedValueOnce(new Error('IPC channel closed'));
      await hub.downloadQuant('llm-gguf', quantId);
      expect(hub.downloadActionError.value).toBe('IPC channel closed');
      expect(hub.quantStateMap.value[quantId]?.setupState).toBe('failed');
    });

    it('routes stt-streaming to sherpa provider and stt-file to whisper provider, handling cancellation and exceptions', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const hub = useModelHubSession();

      // stt-streaming -> provider: 'sherpa'
      mockApi.downloadSttModel.mockResolvedValueOnce({ success: true });
      await hub.downloadQuant('stt-streaming', 'zipformer-ru');
      expect(mockApi.downloadSttModel).toHaveBeenCalledWith({
        modelId: 'zipformer-ru',
        provider: 'sherpa'
      });

      // stt-file -> provider: 'whisper' with { cancelled: true } response
      mockApi.downloadSttModel.mockResolvedValueOnce({ cancelled: true });
      await hub.downloadQuant('stt-file', 'Xenova/whisper-base');
      expect(mockApi.downloadSttModel).toHaveBeenCalledWith({
        modelId: 'Xenova/whisper-base',
        provider: 'whisper'
      });
      expect(hub.sttDownloadState.value['Xenova/whisper-base']?.downloading).toBe(false);
      expect(hub.quantStateMap.value['Xenova/whisper-base']?.setupState).toBe('cancelled');

      // Thrown IPC exception on STT download
      mockApi.downloadSttModel.mockRejectedValueOnce(new Error('Sherpa archive 404'));
      await hub.downloadQuant('stt-streaming', 'zipformer-ru');
      expect(hub.downloadActionError.value).toBe('Sherpa archive 404');
      expect(hub.sttDownloadState.value['zipformer-ru']?.downloading).toBe(false);
      expect(hub.sttDownloadState.value['zipformer-ru']?.error).toBe('Sherpa archive 404');
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('failed');
    });
  });

  describe('single and global download cancellation (cancelActiveDownload)', () => {
    it('cancels a single STT model by alias and preserves other STT models that own the Pinia slot', async () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // zipformer-ru owns the Pinia slot
      hub.downloadStore.updateSttProgress({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 50
      });
      sttProgressCb!({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 50
      });
      // gigaam is also downloading
      sttProgressCb!({
        modelId: 'gigaam',
        status: 'downloading',
        percent: 80
      });

      await hub.cancelActiveDownload('gigaam');

      // gigaam-ctc is cancelled directly via IPC without touching zipformer-ru's Pinia slot
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('gigaam');
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('cancelled');
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');
    });

    it('allows cancelling gigaam-ctc during verifying, but refuses to falsely cancel synchronous Sherpa verifying', async () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      sttProgressCb!({ modelId: 'gigaam', status: 'verifying', percent: 100 });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'verifying', percent: 100 });

      expect(hub.verifyingIds.value.has('gigaam-ctc')).toBe(true);
      expect(hub.verifyingIds.value.has('zipformer-ru')).toBe(true);

      await hub.cancelActiveDownload('gigaam');
      expect(hub.verifyingIds.value.has('gigaam-ctc')).toBe(false);
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('cancelled');

      await hub.cancelActiveDownload('zipformer-ru');
      // Synchronous Sherpa verification cannot be aborted mid-hash; stays verifying until completed/error
      expect(hub.verifyingIds.value.has('zipformer-ru')).toBe(true);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('verifying');
    });

    it('cancels active LLM and cancellable GigaAM verification on global cancelActiveDownload() using targeted STT IPC calls without undefined', async () => {
      const llmId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // LLM downloading + zipformer downloading + gigaam verifying
      hub.downloadStore.startLlmDownload(llmId, 100 * 1024 * 1024);
      hub.downloadStore.updateProgress(20 * 1024 * 1024, 100 * 1024 * 1024, llmId);
      llmProgressCb!({
        filename: llmId,
        bytes_done: 20 * 1024 * 1024,
        total_bytes: 100 * 1024 * 1024
      });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 45 });
      sttProgressCb!({ modelId: 'gigaam', status: 'verifying', percent: 100 });

      await hub.cancelActiveDownload();

      expect(hub.isQuantDownloading('zipformer-ru')).toBe(false);
      expect(hub.isQuantDownloading(llmId)).toBe(false);
      expect(hub.verifyingIds.value.has('gigaam-ctc')).toBe(false);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('cancelled');
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('cancelled');
      expect(hub.quantStateMap.value[llmId]?.setupState).toBe('cancelled');
      expect(mockApi.cancelBuiltinModelDownload).toHaveBeenCalledTimes(1);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledTimes(2);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('zipformer-ru');
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('gigaam-ctc');
      expect(mockApi.cancelSttDownload).not.toHaveBeenCalledWith(undefined);
    });

    it('does not overwrite completed state on late cancel resolution and does not mutate state when IPC returns unconfirmed', async () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      sttProgressCb!({ modelId: 'gigaam', status: 'downloading', percent: 95 });

      // 1. Unconfirmed IPC response (undefined) -> state remains downloading
      mockApi.cancelSttDownload.mockResolvedValueOnce(undefined);
      await hub.cancelActiveDownload('gigaam');
      expect(hub.isQuantDownloading('gigaam-ctc')).toBe(true);
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('downloading');

      // 2. Late cancel race: model completes while cancelSttDownload is awaiting IPC
      mockApi.cancelSttDownload.mockImplementationOnce(async () => {
        sttProgressCb!({ modelId: 'gigaam', status: 'completed', percent: 100 });
        return { success: true, cancelled: true };
      });

      await hub.cancelActiveDownload('gigaam');
      expect(hub.downloadState.value['gigaam-ctc']?.downloaded).toBe(true);
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).not.toBe('cancelled');
    });

    it('rejects starting a second LLM download while one is active and prevents delayed completion of an earlier LLM operation from finishing a newer one', async () => {
      const firstId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const secondId = 'llama-3-8b-instruct-q4_k_m.gguf';
      const hub = useModelHubSession();

      let resolveFirstLlm!: (val: any) => void;
      mockApi.downloadBuiltinModel.mockImplementationOnce(
        () => new Promise((resolve) => { resolveFirstLlm = resolve; })
      );

      const firstPromise = hub.downloadQuant('llm-gguf', firstId);
      expect(mockApi.downloadBuiltinModel).toHaveBeenCalledTimes(1);
      expect(mockApi.downloadBuiltinModel).toHaveBeenLastCalledWith(firstId);
      expect(hub.downloadStore.llmDownloadFilename).toBe(firstId);

      // Attempting to start a second LLM download while firstId is active must be rejected before IPC
      await hub.downloadQuant('llm-gguf', secondId);
      expect(mockApi.downloadBuiltinModel).toHaveBeenCalledTimes(1);
      expect(hub.downloadStore.llmDownloadFilename).toBe(firstId);

      // Cancel firstId via global cancel, then start a new download of the SAME model (firstId)
      await hub.cancelActiveDownload();
      expect(hub.downloadStore.isLlmDownloading).toBe(false);

      let resolveRestartedLlm!: (val: any) => void;
      mockApi.downloadBuiltinModel.mockImplementationOnce(
        () => new Promise((resolve) => { resolveRestartedLlm = resolve; })
      );
      const restartedPromise = hub.downloadQuant('llm-gguf', firstId);
      const newOpToken = hub.downloadStore.llmOperationToken;
      expect(hub.downloadStore.isLlmDownloading).toBe(true);

      // Delayed resolution from the old operation arrives -> must NOT finish or corrupt the new operation
      resolveFirstLlm({ success: false, error: 'Stale error from old operation' });
      await firstPromise;

      expect(hub.downloadStore.isLlmDownloading).toBe(true);
      expect(hub.downloadStore.llmOperationToken).toBe(newOpToken);
      expect(hub.quantStateMap.value[firstId]?.setupState).toBe('downloading');

      mockApi.checkBuiltinModel.mockImplementation(async (id: string) => id === firstId);
      resolveRestartedLlm({ success: true });
      await restartedPromise;
      expect(hub.downloadStore.isLlmDownloading).toBe(false);
      expect(hub.downloadState.value[firstId]?.downloaded).toBe(true);
    });

    it('captures global cancellation targets before the first await, starts targeted STT cancel requests concurrently without undefined, ignores post-snapshot GigaAM and duplicate calls, and holds lock until all requests settle', async () => {
      const llmId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // Pre-await snapshot: LLM active + zipformer-ru active + whisper-small active
      hub.downloadStore.startLlmDownload(llmId, 1000);
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 40 });
      sttProgressCb!({ modelId: 'whisper-small', status: 'downloading', percent: 25 });

      let resolveLlmCancel!: (val: any) => void;
      mockApi.cancelBuiltinModelDownload.mockImplementationOnce(
        () => new Promise((resolve) => { resolveLlmCancel = resolve; })
      );

      let resolveZipformerCancel!: (val: any) => void;
      let resolveWhisperCancel!: (val: any) => void;
      mockApi.cancelSttDownload.mockImplementation((targetId?: string) => {
        if (targetId === 'zipformer-ru') {
          return new Promise((resolve) => { resolveZipformerCancel = resolve; });
        }
        if (targetId === 'whisper-small') {
          return new Promise((resolve) => { resolveWhisperCancel = resolve; });
        }
        return Promise.resolve({ success: true, cancelled: true });
      });

      const cancelPromise = hub.cancelActiveDownload();
      await flushPromises();

      // 1. Targeted STT cancellation requests start immediately without waiting for LLM cancellation to finish
      expect(mockApi.cancelBuiltinModelDownload).toHaveBeenCalledTimes(1);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledTimes(2);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('zipformer-ru');
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('whisper-small');
      expect(mockApi.cancelSttDownload).not.toHaveBeenCalledWith(undefined);

      // 2. Duplicate concurrent global cancelActiveDownload() call is ignored while in flight
      await hub.cancelActiveDownload();
      expect(mockApi.cancelBuiltinModelDownload).toHaveBeenCalledTimes(1);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledTimes(2);

      // 3. New GigaAM operation appearing after the pre-await snapshot is never passed to cancelSttDownload
      sttProgressCb!({ modelId: 'gigaam', status: 'downloading', percent: 10 });
      expect(mockApi.cancelSttDownload).not.toHaveBeenCalledWith('gigaam');
      expect(mockApi.cancelSttDownload).not.toHaveBeenCalledWith('gigaam-ctc');

      // 4. While LLM and targeted STT cancel requests are pending, new STT downloads via downloadQuant are blocked
      await hub.downloadQuant('stt-file', 'Xenova/whisper-base');
      expect(mockApi.downloadSttModel).not.toHaveBeenCalled();

      // 5. Resolve LLM and zipformer-ru while whisper-small is still pending -> lock must remain active
      resolveLlmCancel({ success: true, cancelled: true });
      resolveZipformerCancel({ success: true, cancelled: true });
      await flushPromises();

      expect(hub.quantStateMap.value[llmId]?.setupState).toBe('cancelled');
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('cancelled');
      await hub.downloadQuant('stt-file', 'Xenova/whisper-base');
      expect(mockApi.downloadSttModel).not.toHaveBeenCalled();

      // 6. Settle remaining whisper-small request -> lock is released and gigaam-ctc stays untouched
      resolveWhisperCancel({ success: true, cancelled: true });
      await cancelPromise;

      expect(hub.quantStateMap.value['whisper-small']?.setupState).toBe('cancelled');
      expect(hub.isQuantDownloading('gigaam-ctc')).toBe(true);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledTimes(2);

      await hub.downloadQuant('stt-file', 'Xenova/whisper-base');
      expect(mockApi.downloadSttModel).toHaveBeenCalledTimes(1);
      expect(mockApi.downloadSttModel).toHaveBeenCalledWith({
        modelId: 'Xenova/whisper-base',
        provider: 'whisper'
      });
    });

    it('isolates LLM cancellation failure and individual STT cancellation failure so remaining captured STT targets still cancel and release the lock', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const llmId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // LLM active + zipformer-ru active + gigaam-ctc verifying
      hub.downloadStore.startLlmDownload(llmId, 1000);
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 50 });
      sttProgressCb!({ modelId: 'gigaam', status: 'verifying', percent: 100 });

      // LLM cancel rejects AND zipformer-ru cancel rejects, while gigaam-ctc cancel succeeds
      mockApi.cancelBuiltinModelDownload.mockRejectedValueOnce(new Error('LLM cancel IPC error'));
      mockApi.cancelSttDownload.mockImplementation(async (targetId?: string) => {
        if (targetId === 'zipformer-ru') {
          throw new Error('Zipformer cancel IPC error');
        }
        return { success: true, cancelled: true, modelId: targetId };
      });

      await hub.cancelActiveDownload();

      expect(mockApi.cancelSttDownload).toHaveBeenCalledTimes(2);
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('zipformer-ru');
      expect(mockApi.cancelSttDownload).toHaveBeenCalledWith('gigaam-ctc');
      expect(mockApi.cancelSttDownload).not.toHaveBeenCalledWith(undefined);

      // Failed targets keep their active state; succeeded target (gigaam-ctc) transitions to cancelled
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.verifyingIds.value.has('gigaam-ctc')).toBe(false);
      expect(hub.quantStateMap.value['gigaam-ctc']?.setupState).toBe('cancelled');

      // Lock was released in finally despite errors
      await hub.downloadQuant('stt-file', 'Xenova/whisper-base');
      expect(mockApi.downloadSttModel).toHaveBeenCalledTimes(1);
    });

    it('releases the shared Pinia slot during global cancelActiveDownload() if STT claims the slot after LLM frees it before STT cancel IPC resolves', async () => {
      const llmId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // LLM owns the shared Pinia slot; zipformer-ru is active in STT session state (capturedPiniaSttId === null)
      hub.downloadStore.startLlmDownload(llmId, 1000);
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 40 });
      expect(hub.downloadStore.taskType).toBe('download');
      expect(hub.downloadStore.currentFilename).toBe(llmId);

      let resolveLlmCancel!: (val: any) => void;
      let resolveSttCancel!: (val: any) => void;
      mockApi.cancelBuiltinModelDownload.mockImplementationOnce(
        () => new Promise((resolve) => { resolveLlmCancel = resolve; })
      );
      mockApi.cancelSttDownload.mockImplementationOnce(
        () => new Promise((resolve) => { resolveSttCancel = resolve; })
      );

      const cancelPromise = hub.cancelActiveDownload();
      await flushPromises();

      // LLM cancel resolves first and frees the shared Pinia slot
      resolveLlmCancel({ success: true, cancelled: true });
      await flushPromises();
      expect(hub.downloadStore.isDownloading).toBe(false);

      // In-flight STT progress event claims the newly freed shared Pinia slot before cancelSttDownload resolves
      hub.downloadStore.updateSttProgress({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 70
      });
      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.taskType).toBe('stt-download');
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');

      // Confirmed STT cancel resolves and must release the shared Pinia slot claimed mid-cancel
      resolveSttCancel({ success: true, cancelled: true });
      await cancelPromise;

      expect(hub.downloadStore.isDownloading).toBe(false);
      expect(hub.downloadStore.taskType).toBeNull();
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(false);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('cancelled');
    });

    it('prevents a stale targeted cancelActiveDownload(modelId) resolution from cancelling or releasing the Pinia slot of a newly started STT operation', async () => {
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      // Operation 1 starts and owns the shared Pinia slot
      hub.downloadStore.updateSttProgress({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 45
      });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 45 });

      let resolveStaleCancel!: (val: any) => void;
      mockApi.cancelSttDownload.mockImplementationOnce(
        () => new Promise((resolve) => { resolveStaleCancel = resolve; })
      );

      const staleCancelPromise = hub.cancelActiveDownload('zipformer-ru');
      await flushPromises();

      // While stale cancel IPC is pending, Operation 1 finishes and Operation 2 starts (new op token) and owns the Pinia slot
      hub.downloadStore.updateSttProgress({ modelId: 'zipformer-ru', status: 'completed', percent: 100 });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'completed', percent: 100 });
      await flushPromises();

      hub.downloadStore.updateSttProgress({ modelId: 'zipformer-ru', status: 'downloading', percent: 25 });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 25 });

      // Stale cancel finally resolves confirmed -> must NOT reset Operation 2 or release its shared Pinia slot
      resolveStaleCancel({ success: true, cancelled: true });
      await staleCancelPromise;

      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.getQuantProgress('zipformer-ru')).toBe(25);
      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.taskType).toBe('stt-download');
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');
    });

    it('preserves active STT download and shared Pinia slot when targeted or global cancelSttDownload is unconfirmed or rejects', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const hub = useModelHubSession();
      hub.ensureGlobalListeners();

      hub.downloadStore.updateSttProgress({
        modelId: 'zipformer-ru',
        status: 'downloading',
        percent: 55
      });
      sttProgressCb!({ modelId: 'zipformer-ru', status: 'downloading', percent: 55 });

      // 1. Targeted cancel returns unconfirmed ({ success: false, cancelled: false })
      mockApi.cancelSttDownload.mockResolvedValueOnce({ success: false, cancelled: false });
      await hub.cancelActiveDownload('zipformer-ru');

      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.taskType).toBe('stt-download');
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');

      // 2. Targeted cancel rejects with IPC error
      mockApi.cancelSttDownload.mockRejectedValueOnce(new Error('IPC cancel error'));
      await hub.cancelActiveDownload('zipformer-ru');

      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');

      // 3. Global cancel returns undefined (unconfirmed)
      mockApi.cancelSttDownload.mockResolvedValueOnce(undefined);
      await hub.cancelActiveDownload();

      expect(hub.downloadStore.isDownloading).toBe(true);
      expect(hub.downloadStore.currentFilename).toBe('zipformer-ru');
      expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
      expect(hub.quantStateMap.value['zipformer-ru']?.setupState).toBe('downloading');
    });
  });
});
