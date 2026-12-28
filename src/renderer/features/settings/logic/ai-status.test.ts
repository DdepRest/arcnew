import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { getLocalContourStatus } from './ai-status';
import { useLocalAIEngine, getLocalEngineSessionState } from '../composables/useLocalAIEngine';
import { useSettingsStore } from '../stores/settings.store';

describe('Local AI contour status and exact-pair verification (ARC-147)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const session = getLocalEngineSessionState();
    session.isOllamaOnline.value = false;
    session.checkingOllama.value = false;
    session.hasProbedOllama.value = false;
    session.isBuiltinDownloaded.value = false;
    session.checkingBuiltin.value = false;
    session.hasProbedBuiltin.value = false;
    session.builtinCheckError.value = null;
    session.downloadingBuiltin.value = false;
    session.verifiedInference.value = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns off tone when useLocalLLM is false even if Ollama is unavailable', () => {
    const status = getLocalContourStatus({
      useLocalLLM: false,
      localLLMModel: 'llama3.2',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: false,
      builtinCheckError: null,
      checkingBuiltin: false,
      hasProbedBuiltin: true,
      isOllamaOnline: false,
      checkingOllama: false,
      hasProbedOllama: true,
      verifiedInference: null
    });

    expect(status.tone).toBe('off');
    expect(status.label).toBe('ВЫКЛЮЧЕН');
  });

  it('requires exact engine and model match in getLocalContourStatus', () => {
    const mismatchModel = getLocalContourStatus({
      useLocalLLM: true,
      localLLMModel: 'builtin',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: true,
      builtinCheckError: null,
      checkingBuiltin: false,
      hasProbedBuiltin: true,
      isOllamaOnline: false,
      checkingOllama: false,
      hasProbedOllama: false,
      verifiedInference: { engine: 'builtin', model: 'other-model.gguf', checkedAt: Date.now() }
    });
    expect(mismatchModel.tone).toBe('warn');

    const mismatchEngine = getLocalContourStatus({
      useLocalLLM: true,
      localLLMModel: 'llama3.2',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: true,
      builtinCheckError: null,
      checkingBuiltin: false,
      hasProbedBuiltin: true,
      isOllamaOnline: true,
      checkingOllama: false,
      hasProbedOllama: true,
      verifiedInference: { engine: 'builtin', model: 'llama3.2', checkedAt: Date.now() }
    });
    expect(mismatchEngine.tone).toBe('warn');

    const exactMatch = getLocalContourStatus({
      useLocalLLM: true,
      localLLMModel: 'llama3.2',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: false,
      builtinCheckError: null,
      checkingBuiltin: false,
      hasProbedBuiltin: false,
      isOllamaOnline: true,
      checkingOllama: false,
      hasProbedOllama: true,
      verifiedInference: { engine: 'ollama', model: 'llama3.2', checkedAt: Date.now() }
    });
    expect(exactMatch.tone).toBe('ok');
  });

  it('verifies exact engine/model pair via useLocalAIEngine().isTargetVerified', () => {
    const settingsStore = useSettingsStore();
    settingsStore.builtinLLMModel = 'LFM3-1.7B-Q4_K_M.gguf';
    settingsStore.localLLMModel = 'llama3.2';

    const session = getLocalEngineSessionState();
    session.isBuiltinDownloaded.value = true;
    session.isOllamaOnline.value = true;
    session.verifiedInference.value = {
      engine: 'builtin',
      model: 'LFM3-1.7B-Q4_K_M.gguf',
      checkedAt: Date.now()
    };

    const { isTargetVerified } = useLocalAIEngine();
    expect(isTargetVerified('builtin', 'LFM3-1.7B-Q4_K_M.gguf')).toBe(true);
    expect(isTargetVerified('builtin', 'qwen2.5-3b-instruct-q4_k_m.gguf')).toBe(false);
    expect(isTargetVerified('ollama', 'LFM3-1.7B-Q4_K_M.gguf')).toBe(false);
    expect(isTargetVerified('ollama', 'llama3.2')).toBe(false);

    session.isBuiltinDownloaded.value = false;
    expect(isTargetVerified('builtin', 'LFM3-1.7B-Q4_K_M.gguf')).toBe(false);
  });
});
