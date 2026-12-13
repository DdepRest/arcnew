import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockSettingsStore = {
  sttSelectedMic: '',
  sttVolumeThreshold: 0.003,
  sttProvider: 'whisper',
};

const mockUiStore = {
  setListening: vi.fn(),
  setReactorState: vi.fn(),
  speak: vi.fn(),
};

vi.mock('../../features/settings/stores/settings.store', () => ({
  useSettingsStore: () => mockSettingsStore,
}));

vi.mock('../../stores/ui.store', () => ({
  useUIStore: () => mockUiStore,
}));

vi.mock('../useAudioManager', () => ({
  audioManager: {
    registerSttResources: vi.fn(),
  },
}));

vi.mock('./voice-whisper-chunk', () => ({
  getEffectiveSttProvider: () => 'whisper',
  processWhisperAudioChunk: vi.fn(),
}));

import { startMicCapturePipeline, teardownVoiceAudioNodes } from './voice-audio-capture';
import { isListening, voiceRuntime } from './voice-fsm.state';

describe('voice-audio-capture async teardown race safety', () => {
  const originalAudioContext = globalThis.AudioContext;
  const originalAudioWorkletNode = (globalThis as any).AudioWorkletNode;
  const originalWindow = (globalThis as any).window;
  const originalMediaDevices = navigator.mediaDevices;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).window = {};
    isListening.value = false;
    teardownVoiceAudioNodes();
    URL.createObjectURL = vi.fn(() => 'blob:mock-worklet');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    teardownVoiceAudioNodes();
    globalThis.AudioContext = originalAudioContext;
    (globalThis as any).AudioWorkletNode = originalAudioWorkletNode;
    (globalThis as any).window = originalWindow;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
    });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  function installMediaMock(getUserMediaImpl: () => Promise<any>) {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(getUserMediaImpl) },
      configurable: true,
    });
  }

  it('does not throw createScriptProcessor on null audioContext when torn down during addModule()', async () => {
    const stopTrack = vi.fn();
    installMediaMock(async () => ({ getTracks: () => [{ stop: stopTrack }] }));

    let resolveAddModule!: () => void;
    const addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        })
    );
    const createScriptProcessor = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    class MockAudioContext {
      state = 'running';
      destination = {};
      audioWorklet = { addModule };
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = 'closed';
      });
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }));
      createAnalyser = vi.fn(() => ({ fftSize: 256, connect: vi.fn() }));
      createScriptProcessor = createScriptProcessor;
    }

    globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;

    const pipelinePromise = startMicCapturePipeline();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalledTimes(1));

    // Teardown occurs while addModule() is still in flight (sets voiceRuntime.audioContext = null)
    teardownVoiceAudioNodes();
    expect(voiceRuntime.audioContext).toBeNull();

    resolveAddModule();
    await pipelinePromise;

    expect(createScriptProcessor).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(isListening.value).toBe(false);
    expect(mockUiStore.setListening).not.toHaveBeenCalledWith(true);
    expect(stopTrack).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });

  it('stops acquired mic tracks cleanly when torn down while getUserMedia() is pending', async () => {
    const stopTrack = vi.fn();
    let resolveMic!: (stream: any) => void;
    installMediaMock(
      () =>
        new Promise((resolve) => {
          resolveMic = resolve;
        })
    );

    const ctorSpy = vi.fn();
    globalThis.AudioContext = ctorSpy as unknown as typeof AudioContext;

    const pipelinePromise = startMicCapturePipeline();
    teardownVoiceAudioNodes();

    resolveMic({ getTracks: () => [{ stop: stopTrack }] });
    await pipelinePromise;

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(ctorSpy).not.toHaveBeenCalled();
    expect(isListening.value).toBe(false);
  });

  it('falls back to ScriptProcessor cleanly when AudioWorklet fails on an active session', async () => {
    installMediaMock(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));

    const scriptNode = { onaudioprocess: null as any, connect: vi.fn(), disconnect: vi.fn() };
    const createScriptProcessor = vi.fn(() => scriptNode);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    class MockAudioContext {
      state = 'running';
      destination = {};
      audioWorklet = {
        addModule: vi.fn(async () => {
          throw new Error('worklet unavailable');
        }),
      };
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = 'closed';
      });
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }));
      createAnalyser = vi.fn(() => ({ fftSize: 256, connect: vi.fn() }));
      createScriptProcessor = createScriptProcessor;
    }

    globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;

    await startMicCapturePipeline();

    expect(createScriptProcessor).toHaveBeenCalledWith(1024, 1, 1);
    expect(voiceRuntime.workletNode).toBe(scriptNode);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(isListening.value).toBe(true);
    expect(mockUiStore.setListening).toHaveBeenCalledWith(true);

    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
