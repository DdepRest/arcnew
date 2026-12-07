import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useModelDownloadStore } from './modelDownload.store';

describe('modelDownload.store STT cancellation semantics', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    delete (globalThis as any).window;
    vi.restoreAllMocks();
  });

  it('handles status=cancelled by clearing download without errorText', () => {
    const store = useModelDownloadStore();

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 42,
      status: 'downloading',
      bytes_done: 4200,
      total_bytes: 10000
    });
    expect(store.isDownloading).toBe(true);
    expect(store.currentFilename).toBe('zipformer-ru');

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 0,
      status: 'cancelled'
    });

    expect(store.isDownloading).toBe(false);
    expect(store.errorText).toBe('');
    expect(store.currentFilename).toBe('');
    expect(store.hasActiveNotification).toBe(false);
  });

  it('sends active STT modelId to cancelSttDownload on user cancel', async () => {
    const cancelSttDownload = vi.fn().mockResolvedValue({ success: true, cancelled: true, modelId: 'whisper-small' });
    const cancelBuiltinModelDownload = vi.fn();
    (globalThis as any).window = {
      api: {
        cancelSttDownload,
        cancelBuiltinModelDownload
      }
    };

    const store = useModelDownloadStore();
    store.updateSttProgress({
      modelId: 'whisper-small',
      percent: 15,
      status: 'downloading',
      bytes_done: 1500,
      total_bytes: 10000
    });

    await store.cancelDownload();

    expect(cancelSttDownload).toHaveBeenCalledWith('whisper-small');
    expect(cancelBuiltinModelDownload).not.toHaveBeenCalled();
    expect(store.isDownloading).toBe(false);
    expect(store.errorText).toBe('');
  });

  it('does not invent a fake 235MB totalBytes when total_bytes is unknown', () => {
    const store = useModelDownloadStore();

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 25,
      status: 'downloading'
    });

    expect(store.totalBytes).toBe(0);
    expect(store.bytesDone).toBe(0);
    expect(store.progressPercent).toBe('25.0');
    expect(store.estimatedTimeFormatted).toBe('--:--');
  });

  it('shows ETA only after at least 2 speed measurement samples', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const store = useModelDownloadStore();

      store.updateSttProgress({
        modelId: 'zipformer-ru',
        percent: 0,
        status: 'downloading',
        bytes_done: 0,
        total_bytes: 100000
      });
      expect(store.estimatedTimeFormatted).toBe('--:--');

      // Sample 1 (+500ms) -> speed measured, but still only 1 sample -> ETA stays '--:--'
      vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
      store.updateSttProgress({
        modelId: 'zipformer-ru',
        percent: 20,
        status: 'downloading',
        bytes_done: 20000,
        total_bytes: 100000
      });
      expect(store.estimatedTimeFormatted).toBe('--:--');

      // Sample 2 (+1000ms) -> 2 samples collected -> ETA becomes numeric MM:SS
      vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'));
      store.updateSttProgress({
        modelId: 'zipformer-ru',
        percent: 40,
        status: 'downloading',
        bytes_done: 40000,
        total_bytes: 100000
      });
      expect(store.estimatedTimeFormatted).not.toBe('--:--');
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the shared Pinia slot on status=verifying when owned by that STT model', () => {
    const store = useModelDownloadStore();

    store.updateSttProgress({
      modelId: 'gigaam',
      percent: 85,
      status: 'downloading',
      bytes_done: 8500,
      total_bytes: 10000
    });
    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('stt-download');
    expect(store.currentFilename).toBe('gigaam-ctc');

    store.updateSttProgress({
      modelId: 'gigaam',
      percent: 100,
      status: 'verifying'
    });

    expect(store.isDownloading).toBe(false);
    expect(store.taskType).toBeNull();
    expect(store.currentFilename).toBe('');
    expect(store.completedMessage).toBe('');
  });

  it('does not overwrite active LLM download when updateSttProgress is called', () => {
    const store = useModelDownloadStore();

    store.startLlmDownload('llama-3-8b-instruct-q4_k_m.gguf', 1000);
    store.updateProgress(400, 1000, 'llama-3-8b-instruct-q4_k_m.gguf');

    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('download');
    expect(store.currentFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 50,
      status: 'downloading',
      bytes_done: 500,
      total_bytes: 1000
    });

    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('download');
    expect(store.currentFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');
    expect(store.bytesDone).toBe(400);
    expect(store.totalBytes).toBe(1000);

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 100,
      status: 'verifying'
    });

    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('download');
    expect(store.currentFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');
  });

  it('keeps independent LLM state when STT owns the shared slot and promotes LLM when STT releases the slot', () => {
    const store = useModelDownloadStore();

    // STT claims the shared telemetry slot first
    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 30,
      status: 'downloading',
      bytes_done: 300,
      total_bytes: 1000
    });
    expect(store.taskType).toBe('stt-download');
    expect(store.currentFilename).toBe('zipformer-ru');

    // LLM download starts while STT owns the shared slot
    store.startLlmDownload('qwen1.5-0.5b-chat-q4_k_m.gguf', 2000);
    store.updateProgress(500, 2000, 'qwen1.5-0.5b-chat-q4_k_m.gguf');

    // Shared slot remains owned by STT
    expect(store.taskType).toBe('stt-download');
    expect(store.currentFilename).toBe('zipformer-ru');
    expect(store.bytesDone).toBe(300);

    // Independent LLM state tracks LLM progress accurately
    expect(store.isLlmDownloading).toBe(true);
    expect(store.hasActiveLlmDownload).toBe(true);
    expect(store.llmDownloadFilename).toBe('qwen1.5-0.5b-chat-q4_k_m.gguf');
    expect(store.llmBytesDone).toBe(500);
    expect(store.llmTotalBytes).toBe(2000);
    expect(store.llmProgressPercent).toBe('25.0');

    // STT enters verifying -> releases shared slot -> pending LLM is automatically promoted
    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 100,
      status: 'verifying'
    });

    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('download');
    expect(store.currentFilename).toBe('qwen1.5-0.5b-chat-q4_k_m.gguf');
    expect(store.bytesDone).toBe(500);
    expect(store.totalBytes).toBe(2000);
    expect(store.progressPercent).toBe('25.0');
  });

  it('tracks updateLoadingStatus independently without overwriting an active STT or LLM telemetry slot', () => {
    const store = useModelDownloadStore();

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 60,
      status: 'downloading',
      bytes_done: 600,
      total_bytes: 1000
    });

    store.updateLoadingStatus({
      modelName: 'LFM3-1.7B',
      status: 'loading'
    });

    // Shared slot stays with STT
    expect(store.taskType).toBe('stt-download');
    expect(store.currentFilename).toBe('zipformer-ru');
    // Independent loading state is updated
    expect(store.loadingState).toBe('loading');
    expect(store.loadingModelName).toBe('LFM3-1.7B');
    expect(store.loadingStageText).toBe('Инициализация весов в RAM/VRAM...');

    // When STT finishes without an active LLM, active loading is promoted into the shared slot
    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 100,
      status: 'verifying'
    });

    expect(store.isDownloading).toBe(false);
    expect(store.taskType).toBe('loading');
    expect(store.loadingModelName).toBe('LFM3-1.7B');
    expect(store.hasActiveNotification).toBe(true);
  });

  it('scopes finishLlmDownload and finishSttDownload strictly to the current slot owner', () => {
    const store = useModelDownloadStore();

    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 45,
      status: 'downloading',
      bytes_done: 450,
      total_bytes: 1000
    });
    store.startLlmDownload('Ollama: llama3.2', 100);

    // Finishing the unowned LLM download clears LLM state but does NOT terminate the active STT slot
    store.finishLlmDownload('Ollama: llama3.2');
    expect(store.isLlmDownloading).toBe(false);
    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('stt-download');
    expect(store.currentFilename).toBe('zipformer-ru');

    // Finishing a different STT model ID does NOT terminate zipformer-ru's slot
    store.finishSttDownload('gigaam-ctc', false);
    expect(store.isDownloading).toBe(true);
    expect(store.currentFilename).toBe('zipformer-ru');

    // Finishing the owning STT model releases the slot
    store.finishSttDownload('zipformer-ru', false);
    expect(store.isDownloading).toBe(false);
    expect(store.currentFilename).toBe('');
  });

  it('ignores a second STT model in the shared slot while another STT model owns it, and rejects invalid IDs/statuses', () => {
    const store = useModelDownloadStore();

    // Unknown modelId, LLM filename, and unknown status are rejected (fail-closed)
    store.updateSttProgress({ modelId: 'unknown-stt-xyz', status: 'downloading', percent: 20 });
    store.updateSttProgress({ modelId: 'qwen1.5-0.5b-chat-q4_k_m.gguf', status: 'downloading', percent: 20 });
    store.updateSttProgress({ modelId: 'zipformer-ru', status: 'extracting', percent: 20 });
    expect(store.isDownloading).toBe(false);
    expect(store.currentFilename).toBe('');

    // Alias sherpa-whisper-turbo normalizes to Xenova/whisper-base
    store.updateSttProgress({ modelId: 'sherpa-whisper-turbo', status: 'downloading', percent: 15 });
    expect(store.isDownloading).toBe(true);
    expect(store.currentFilename).toBe('Xenova/whisper-base');

    // Second STT model (gigaam-ctc) cannot hijack the shared slot from Xenova/whisper-base
    store.updateSttProgress({ modelId: 'gigaam', status: 'downloading', percent: 80 });
    expect(store.currentFilename).toBe('Xenova/whisper-base');
    expect(store.progressPercent).toBe('15.0');
  });

  it('requires confirmed IPC response on cancelDownload and verifies slot owner after await', async () => {
    const cancelSttDownload = vi.fn().mockResolvedValue(undefined);
    (globalThis as any).window = {
      api: {
        cancelSttDownload
      }
    };

    const store = useModelDownloadStore();
    store.updateSttProgress({
      modelId: 'zipformer-ru',
      percent: 50,
      status: 'downloading'
    });

    // Unconfirmed response (undefined) must return false and preserve slot state
    const res1 = await store.cancelDownload('zipformer-ru');
    expect(res1).toBe(false);
    expect(store.isDownloading).toBe(true);
    expect(store.currentFilename).toBe('zipformer-ru');

    // Confirmed response during which slot owner changed must NOT clobber the new owner
    cancelSttDownload.mockImplementationOnce(async () => {
      store.finishSttDownload('zipformer-ru', false);
      store.startLlmDownload('llama-3-8b-instruct-q4_k_m.gguf', 1000);
      return { success: true, cancelled: true };
    });

    const res2 = await store.cancelDownload('zipformer-ru');
    expect(res2).toBe(true);
    expect(store.isDownloading).toBe(true);
    expect(store.taskType).toBe('download');
    expect(store.currentFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');
  });

  it('rejects a second startLlmDownload while an LLM operation is already active without modifying active LLM state', () => {
    const store = useModelDownloadStore();

    const startedFirst = store.startLlmDownload('llama-3-8b-instruct-q4_k_m.gguf', 1000);
    expect(startedFirst).toBe(true);
    const firstToken = store.llmOperationToken;
    expect(firstToken).toBeGreaterThan(0);

    store.updateProgress(350, 1000, 'llama-3-8b-instruct-q4_k_m.gguf');

    // Attempt to start a second LLM download while the first is still active
    const startedSecond = store.startLlmDownload('qwen1.5-0.5b-chat-q4_k_m.gguf', 500);
    expect(startedSecond).toBe(false);

    // First operation's state, progress, and operation token must remain completely intact
    expect(store.isLlmDownloading).toBe(true);
    expect(store.llmDownloadFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');
    expect(store.llmBytesDone).toBe(350);
    expect(store.llmTotalBytes).toBe(1000);
    expect(store.llmOperationToken).toBe(firstToken);
    expect(store.currentFilename).toBe('llama-3-8b-instruct-q4_k_m.gguf');
    expect(store.bytesDone).toBe(350);
    expect(store.totalBytes).toBe(1000);
  });

  it('allows startLlmDownload while STT or Loading owns the shared slot, and clearDisplayedError clears only errorText without resetting active operations', () => {
    const store = useModelDownloadStore();

    // Loading owns the shared slot and an error notification is displayed
    store.updateLoadingStatus({ modelName: 'Qwen2.5', status: 'loading' });
    store.errorText = 'Temporary warning';

    // Starting an LLM download while Loading owns the slot succeeds
    const started = store.startLlmDownload('qwen1.5-0.5b-chat-q4_k_m.gguf', 2000);
    expect(started).toBe(true);
    expect(store.isLlmDownloading).toBe(true);
    expect(store.taskType).toBe('loading');

    // clearDisplayedError clears only errorText and preserves LLM + Loading + slot ownership
    store.clearDisplayedError();
    expect(store.errorText).toBe('');
    expect(store.isLlmDownloading).toBe(true);
    expect(store.llmDownloadFilename).toBe('qwen1.5-0.5b-chat-q4_k_m.gguf');
    expect(store.loadingState).toBe('loading');
    expect(store.loadingModelName).toBe('Qwen2.5');
    expect(store.taskType).toBe('loading');
  });
});
