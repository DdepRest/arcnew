import { describe, it, expect } from 'vitest';
import type { AIProvider } from '../../../stores/aiConfig';
import {
  DEFAULT_BUILTIN_GGUF,
  OFFLINE_NO_LOCAL_MODEL_MESSAGE,
  assembleConnectedModels,
  getCanonicalModelId,
  resolveDisplayedComposerModel,
  type ProviderProbeRecord,
} from './composer-model-probe';

function makeCloudProvider(overrides: Partial<AIProvider> = {}): AIProvider {
  return {
    id: 'gemini_main',
    name: 'Gemini',
    type: 'cloud',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'test-key-placeholder',
    model: 'gemini-2.5-flash',
    priority: 1,
    maxTokens: 4096,
    temperature: 0.7,
    enabled: true,
    modelsUpdatedAt: Date.now(),
    ...overrides,
  };
}

function makeCustomLocalProvider(overrides: Partial<AIProvider> = {}): AIProvider {
  return {
    id: 'custom_lm_studio',
    name: 'Custom Local Gateway',
    type: 'local',
    endpoint: 'http://127.0.0.1:1234/v1/chat/completions',
    model: 'my-local-model',
    priority: 2,
    maxTokens: 4096,
    temperature: 0.7,
    enabled: true,
    ...overrides,
  };
}

describe('Composer model status semantics (ARC-147)', () => {
  it('never marks cloud models as verified and requires real connection evidence for online', () => {
    const cloud = makeCloudProvider();

    const noProbe = assembleConnectedModels({
      downloadedGgufSet: new Set(),
      useLocalLLM: false,
      forcedOfflineMode: false,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: false,
      ollamaInstalledModels: [],
      verifiedInference: null,
      providers: [cloud],
      quarantinedIds: new Set(),
      providerProbes: {},
      getProviderTestState: () => null,
      customEfforts: {},
      favIds: [],
    });

    expect(noProbe[0].pingStatus).toBe('configured');

    const withProbeOnline: Record<string, ProviderProbeRecord> = {
      gemini_main: { online: true, checking: false, latencyMs: 42, discoveredModels: [] },
    };
    const probed = assembleConnectedModels({
      downloadedGgufSet: new Set(),
      useLocalLLM: false,
      forcedOfflineMode: false,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: false,
      ollamaInstalledModels: [],
      verifiedInference: null,
      providers: [cloud],
      quarantinedIds: new Set(),
      providerProbes: withProbeOnline,
      getProviderTestState: () => ({ status: 'success' }),
      customEfforts: {},
      favIds: [],
    });

    expect(probed[0].pingStatus).toBe('online');
    expect(probed[0].pingStatus).not.toBe('verified');
  });

  it('assigns verified only to exact local builtin or ollama inference matches', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF, 'qwen2.5-3b-instruct-q4_k_m.gguf']),
      useLocalLLM: true,
      forcedOfflineMode: false,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: true,
      ollamaInstalledModels: ['llama3.2'],
      verifiedInference: { engine: 'builtin', model: DEFAULT_BUILTIN_GGUF },
      providers: [],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    const verifiedGguf = models.find((m) => m.id === getCanonicalModelId(DEFAULT_BUILTIN_GGUF, 'builtin'));
    const unverifiedGguf = models.find((m) => m.id === getCanonicalModelId('qwen2.5-3b-instruct-q4_k_m.gguf', 'builtin'));
    const ollama = models.find((m) => m.id === getCanonicalModelId('llama3.2', 'ollama'));

    expect(verifiedGguf?.pingStatus).toBe('verified');
    expect(unverifiedGguf?.pingStatus).toBe('installed');
    expect(ollama?.pingStatus).toBe('online');
  });
});

describe('Composer eligibility matrix resolveDisplayedComposerModel (ARC-147)', () => {
  const builtinId = getCanonicalModelId(DEFAULT_BUILTIN_GGUF, 'builtin');
  const ollamaId = getCanonicalModelId('llama3.2', 'ollama');
  const cloudId = getCanonicalModelId('gemini-2.5-flash', undefined, 'gemini_main');
  const customLocalId = getCanonicalModelId('my-local-model', undefined, 'custom_lm_studio');

  it('Row 1: forcedOffline=false, useLocalLLM=true allows saved local or cloud model', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF]),
      useLocalLLM: true,
      forcedOfflineMode: false,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: false,
      ollamaInstalledModels: [],
      providers: [makeCloudProvider()],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    expect(
      resolveDisplayedComposerModel({
        models,
        savedActiveModelId: cloudId,
        forcedOfflineMode: false,
        useLocalLLM: true,
        localLLMModel: 'builtin',
        builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      }).id
    ).toBe(cloudId);

    expect(
      resolveDisplayedComposerModel({
        models,
        savedActiveModelId: builtinId,
        forcedOfflineMode: false,
        useLocalLLM: true,
        localLLMModel: 'builtin',
        builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      }).id
    ).toBe(builtinId);
  });

  it('Row 2: forcedOffline=false, useLocalLLM=false excludes builtin, Ollama, and Ollama provider entries', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF]),
      useLocalLLM: false,
      forcedOfflineMode: false,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: true,
      ollamaInstalledModels: ['llama3.2'],
      providers: [
        makeCloudProvider(),
        makeCustomLocalProvider({
          id: 'ollama',
          name: 'Ollama',
          endpoint: 'http://127.0.0.1:11434',
          model: 'llama3.2',
        }),
      ],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    expect(models.some((m) => m.localKind === 'builtin')).toBe(false);
    expect(models.some((m) => m.localKind === 'ollama')).toBe(false);
    expect(models.some((m) => m.providerId === 'ollama')).toBe(false);
    expect(models.map((m) => m.id)).toEqual([cloudId]);

    expect(
      resolveDisplayedComposerModel({
        models,
        savedActiveModelId: builtinId,
        forcedOfflineMode: false,
        useLocalLLM: false,
        localLLMModel: 'llama3.2',
        builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      }).id
    ).toBe(cloudId);

    expect(
      resolveDisplayedComposerModel({
        models,
        savedActiveModelId: ollamaId,
        forcedOfflineMode: false,
        useLocalLLM: false,
        localLLMModel: 'llama3.2',
        builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      }).id
    ).toBe(cloudId);
  });

  it('Row 3: forcedOffline=true, useLocalLLM=true excludes saved cloud model and chooses eligible local by provenance', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF]),
      useLocalLLM: true,
      forcedOfflineMode: true,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: false,
      ollamaInstalledModels: [],
      providers: [makeCloudProvider({ name: 'Local-Named Cloud', model: 'ollama-cloud-alias' })],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    const cloudEntry = models.find((m) => m.providerId === 'gemini_main');
    expect(cloudEntry?.offlineExcluded).toBe(true);
    expect(cloudEntry?.pingStatus).toBe('standby');

    const picked = resolveDisplayedComposerModel({
      models,
      savedActiveModelId: cloudEntry!.id,
      forcedOfflineMode: true,
      useLocalLLM: true,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
    });
    expect(picked.id).toBe(builtinId);
  });

  it('Row 3 (empty): forcedOffline=true, useLocalLLM=true with no eligible local model returns route:none', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set(),
      useLocalLLM: true,
      forcedOfflineMode: true,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: false,
      ollamaInstalledModels: [],
      providers: [makeCloudProvider()],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    const picked = resolveDisplayedComposerModel({
      models,
      savedActiveModelId: cloudId,
      forcedOfflineMode: true,
      useLocalLLM: true,
      localLLMModel: 'builtin',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
    });
    expect(picked.id).toBe('route:none');
    expect(picked.pingStatus).toBe('standby');
    expect(picked.sourceLabel).toBe(OFFLINE_NO_LOCAL_MODEL_MESSAGE);
  });

  it('Combined state 1: forcedOffline=true, useLocalLLM=false displays only user type=local provider', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF]),
      useLocalLLM: false,
      forcedOfflineMode: true,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: true,
      ollamaInstalledModels: ['llama3.2'],
      providers: [makeCloudProvider(), makeCustomLocalProvider()],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    expect(models.some((m) => m.localKind === 'builtin' || m.localKind === 'ollama')).toBe(false);
    expect(models.some((m) => m.id === customLocalId)).toBe(true);

    const pickedFromBuiltin = resolveDisplayedComposerModel({
      models,
      savedActiveModelId: builtinId,
      forcedOfflineMode: true,
      useLocalLLM: false,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
    });
    expect(pickedFromBuiltin.id).toBe(customLocalId);

    const pickedFromOllama = resolveDisplayedComposerModel({
      models,
      savedActiveModelId: ollamaId,
      forcedOfflineMode: true,
      useLocalLLM: false,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
    });
    expect(pickedFromOllama.id).toBe(customLocalId);
  });

  it('Combined state 2: forcedOffline=true, useLocalLLM=false without user type=local providers returns route:none', () => {
    const models = assembleConnectedModels({
      downloadedGgufSet: new Set([DEFAULT_BUILTIN_GGUF]),
      useLocalLLM: false,
      forcedOfflineMode: true,
      localLLMModel: 'llama3.2',
      builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      ollamaOnline: true,
      ollamaInstalledModels: ['llama3.2'],
      providers: [makeCloudProvider()],
      quarantinedIds: new Set(),
      providerProbes: {},
      customEfforts: {},
      favIds: [],
    });

    expect(models.some((m) => m.localKind === 'builtin' || m.localKind === 'ollama')).toBe(false);

    for (const savedId of [builtinId, ollamaId, cloudId]) {
      const picked = resolveDisplayedComposerModel({
        models,
        savedActiveModelId: savedId,
        forcedOfflineMode: true,
        useLocalLLM: false,
        localLLMModel: 'llama3.2',
        builtinLLMModel: DEFAULT_BUILTIN_GGUF,
      });
      expect(picked.id).toBe('route:none');
      expect(picked.pingStatus).toBe('standby');
      expect(picked.sourceLabel).toBe(OFFLINE_NO_LOCAL_MODEL_MESSAGE);
    }
  });
});
