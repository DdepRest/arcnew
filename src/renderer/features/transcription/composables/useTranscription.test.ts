import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useTranscription } from './useTranscription';

let mountedCallbacks: Array<() => any> = [];
let unmountedCallbacks: Array<() => any> = [];

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onMounted: vi.fn((cb: () => any) => {
      mountedCallbacks.push(cb);
    }),
    onUnmounted: vi.fn((cb: () => any) => {
      unmountedCallbacks.push(cb);
    })
  };
});

vi.mock('../logic/transcription-io.helper', async () => {
  const actual = await vi.importActual<typeof import('../logic/transcription-io.helper')>('../logic/transcription-io.helper');
  return {
    ...actual,
    prepareLocalAudioSamples: vi.fn(),
    fileToBase64: vi.fn(),
    executeChunkedWhisperTranscription: vi.fn()
  };
});

import {
  prepareLocalAudioSamples,
  fileToBase64,
  executeChunkedWhisperTranscription
} from '../logic/transcription-io.helper';

describe('useTranscription composable', () => {
  beforeEach(() => {
    mountedCallbacks = [];
    unmountedCallbacks = [];
    vi.clearAllMocks();
    (globalThis as any).URL = {
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn()
    };
    (globalThis as any).Audio = class {
      duration = 60;
      onloadedmetadata: (() => void) | null = null;
    };
  });

  it('Task 3.2 — does not override global console.log, console.warn, or console.error on multiple calls', () => {
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;

    const first = useTranscription();
    const second = useTranscription();

    expect(console.log).toBe(origLog);
    expect(console.warn).toBe(origWarn);
    expect(console.error).toBe(origError);

    first.setDevice('cuda');
    second.setDevice('dml');

    expect(first.debugLogs.value.length).toBe(1);
    expect(second.debugLogs.value.length).toBe(1);
    expect(console.log).toBe(origLog);
  });

  it('registers IPC listeners synchronously at the start of onMounted and cleans them up even if unmounted before async init settles', async () => {
    const unsubDownload = vi.fn();
    const unsubChunk = vi.fn();
    let resolveMultimodal!: (val: any) => void;
    const multimodalPromise = new Promise((r) => {
      resolveMultimodal = r;
    });

    (globalThis as any).window = {
      api: {
        onTranscriptionDownloadProgress: vi.fn(() => unsubDownload),
        onTranscriptionChunk: vi.fn(() => unsubChunk),
        getMultimodalModel: vi.fn(() => multimodalPromise),
        transcriptionCheckModel: vi.fn().mockResolvedValue(true),
        getSystemInfo: vi.fn().mockResolvedValue({ gpu: 'NVIDIA RTX 4090' })
      }
    };

    useTranscription();
    expect(mountedCallbacks).toHaveLength(1);

    // Start onMounted; it awaits getMultimodalModel() after registering listeners synchronously
    const mountRun = mountedCallbacks[0]();
    expect((globalThis as any).window.api.onTranscriptionDownloadProgress).toHaveBeenCalledTimes(1);
    expect((globalThis as any).window.api.onTranscriptionChunk).toHaveBeenCalledTimes(1);

    // Unmount while getMultimodalModel() is still pending
    unmountedCallbacks[0]();
    expect(unsubDownload).toHaveBeenCalledTimes(1);
    expect(unsubChunk).toHaveBeenCalledTimes(1);

    // Resolve multimodal promise after unmount; subsequent init steps must not run
    resolveMultimodal({ model: 'gemini-2.5-pro', hasKey: true });
    await mountRun;
    expect((globalThis as any).window.api.transcriptionCheckModel).not.toHaveBeenCalled();
  });

  it('prevents re-entrant startTranscription during model preparation and aborts if cancelled before model download resolves', async () => {
    let resolveDownload!: (val: any) => void;
    const downloadPromise = new Promise((r) => {
      resolveDownload = r;
    });
    const transcriptionCancel = vi.fn().mockResolvedValue({ success: true });

    (globalThis as any).window = {
      api: {
        transcriptionDownloadModel: vi.fn(() => downloadPromise),
        transcriptionCancel
      }
    };

    const state = useTranscription();
    state.selectedFile.value = new File(['audio'], 'test.wav', { type: 'audio/wav' });
    state.selectedModelId.value = 'Xenova/whisper-small';
    state.modelDownloadedMap.value['Xenova/whisper-small'] = false;

    const run1 = state.startTranscription();
    // Re-entrant call while run1 is awaiting model preparation must be ignored
    const run2 = state.startTranscription();
    await run2;
    expect((globalThis as any).window.api.transcriptionDownloadModel).toHaveBeenCalledTimes(1);

    // Cancel during preparing_model phase: must NOT call window.api.transcriptionCancel() (which is only for local_inference)
    await state.cancelActiveTranscription();
    expect(transcriptionCancel).not.toHaveBeenCalled();

    // When download resolves after cancellation, decoding/inference must not start
    resolveDownload({ success: true });
    await run1;
    expect(prepareLocalAudioSamples).not.toHaveBeenCalled();
    expect(state.isProcessing.value).toBe(false);
  });

  it('aborts local flow when cancelled during decoding_audio without uploading chunks or calling transcriptionCancel', async () => {
    let resolveDecode!: (samples: Float32Array) => void;
    vi.mocked(prepareLocalAudioSamples).mockImplementation(
      () =>
        new Promise((r) => {
          resolveDecode = r;
        })
    );
    const transcriptionCancel = vi.fn().mockResolvedValue({ success: true });
    (globalThis as any).window = { api: { transcriptionCancel } };

    const state = useTranscription();
    state.selectedFile.value = new File(['audio'], 'test.wav', { type: 'audio/wav' });
    state.selectedModelId.value = 'Xenova/whisper-tiny';
    state.modelDownloadedMap.value['Xenova/whisper-tiny'] = true;

    const run = state.startTranscription();
    await new Promise((r) => setTimeout(r, 70));
    expect(prepareLocalAudioSamples).toHaveBeenCalledTimes(1);

    await state.cancelActiveTranscription();
    expect(transcriptionCancel).not.toHaveBeenCalled();

    resolveDecode(new Float32Array(1600));
    await run;
    expect(executeChunkedWhisperTranscription).not.toHaveBeenCalled();
    expect(state.isProcessing.value).toBe(false);
  });

  it('calls window.api.transcriptionCancel() and ignores late streaming chunks when cancelled during local_inference', async () => {
    let chunkHandler: ((chunk: any) => void) | null = null;
    let resolveInference!: (res: any) => void;

    vi.mocked(prepareLocalAudioSamples).mockResolvedValue(new Float32Array(1600));
    vi.mocked(executeChunkedWhisperTranscription).mockImplementation(async (params) => {
      params.onPhaseChange?.('local_inference');
      return new Promise((r) => {
        resolveInference = r;
      });
    });

    const transcriptionCancel = vi.fn().mockResolvedValue({ success: true });
    (globalThis as any).window = {
      api: {
        onTranscriptionChunk: vi.fn((cb) => {
          chunkHandler = cb;
          return () => {};
        }),
        transcriptionCancel
      }
    };

    const state = useTranscription();
    await mountedCallbacks[0]();

    state.selectedFile.value = new File(['audio'], 'test.wav', { type: 'audio/wav' });
    state.selectedModelId.value = 'Xenova/whisper-tiny';
    state.modelDownloadedMap.value['Xenova/whisper-tiny'] = true;

    const run = state.startTranscription();
    await new Promise((r) => setTimeout(r, 80));

    // Cancel during local_inference -> must invoke window.api.transcriptionCancel()
    await state.cancelActiveTranscription();
    expect(transcriptionCancel).toHaveBeenCalledTimes(1);

    // Late streaming chunk arriving after cancellation must be ignored
    chunkHandler?.({ timestamp: [0, 2], text: 'Late chunk after cancel' });
    await new Promise((r) => setTimeout(r, 250));
    expect(state.transcriptSegments.value).toEqual([]);

    // Late inference resolution must not overwrite transcriptText
    resolveInference({ success: true, result: { text: 'Stale final text', chunks: [] } });
    await run;
    expect(state.transcriptText.value).toBe('');
    expect(state.isProcessing.value).toBe(false);
  });

  it('ignores late Gemini cloud response after cancellation during gemini_request without calling transcriptionCancel', async () => {
    let resolveGemini!: (res: any) => void;
    vi.mocked(fileToBase64).mockResolvedValue('AAAA');
    const transcriptionCancel = vi.fn();
    const transcriptionTranscribeGemini = vi.fn(
      () =>
        new Promise((r) => {
          resolveGemini = r;
        })
    );

    (globalThis as any).window = {
      api: {
        transcriptionCancel,
        transcriptionTranscribeGemini
      }
    };

    const state = useTranscription();
    state.selectedFile.value = new File(['audio'], 'cloud.mp3', { type: 'audio/mp3' });
    state.selectedModelId.value = 'gemini-2.5-flash';

    const run = state.startTranscription();
    await new Promise((r) => setTimeout(r, 80));
    expect(transcriptionTranscribeGemini).toHaveBeenCalledTimes(1);

    await state.cancelActiveTranscription();
    expect(transcriptionCancel).not.toHaveBeenCalled();

    resolveGemini({ success: true, text: '[00:00] Облачный ответ после отмены' });
    await run;
    expect(state.transcriptText.value).toBe('');
    expect(state.transcriptSegments.value).toEqual([]);
  });
});
