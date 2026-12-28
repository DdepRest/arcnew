import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiProvider } from '../providers/provider.interface';

const mockGetProviders = vi.fn<() => AiProvider[]>();
const mockGetActiveProviders = vi.fn<(settings: any) => AiProvider[]>();
const mockExecuteFallbackChain = vi.fn();
const mockBuiltInGenerate = vi.fn();

vi.mock('../providers/provider-manager', () => ({
  providerManager: {
    getProviders: () => mockGetProviders(),
    getActiveProviders: (settings: any) => mockGetActiveProviders(settings)
  }
}));

vi.mock('../providers/provider-health', () => ({
  providerHealthManager: {
    isQuarantined: vi.fn().mockReturnValue(false),
    getHealth: vi.fn().mockReturnValue({ healthy: true, inCooldownUntil: 0, inQuarantineUntil: 0 })
  }
}));

vi.mock('../request-executor', () => ({
  executeRequestFallbackChain: (...args: any[]) => mockExecuteFallbackChain(...args),
  getOrderedProviderModels: (p: AiProvider) => p.selectedModels || (p.model ? [p.model] : [])
}));

vi.mock('../../built-in-llm.service', () => ({
  BuiltInLlmService: {
    getInstance: () => ({
      generate: (...args: any[]) => mockBuiltInGenerate(...args)
    })
  }
}));

vi.mock('../../eco.service', () => ({
  ecoService: { getState: () => 'active' }
}));

vi.mock('../../security/secret-vault.service', () => ({
  secretVault: { resolveProviderApiKey: () => ({ status: 'ok', apiKey: 'test-key' }) }
}));

vi.mock('../ai.router-prechecks', () => ({
  sanitizeRouterContext: vi.fn(),
  tryPreRouteWeatherAndLocalCmd: vi.fn().mockResolvedValue(false),
  resolvePendingMacroConfirmation: vi.fn().mockReturnValue('none')
}));

vi.mock('../intent-classifier', () => ({
  getAiIntentMacros: vi.fn().mockReturnValue([]),
  classifyIntentWithProvider: vi.fn(),
  isConversationalQuery: vi.fn().mockReturnValue(true)
}));

vi.mock('../kv-prefill.service', () => ({
  kvPrefillService: {
    cancelPrefill: vi.fn().mockResolvedValue(undefined),
    prepareForFinalGeneration: vi.fn().mockResolvedValue({ hadPrefill: false, savedTokens: 0 })
  }
}));

vi.mock('../../llm-cache.service', () => ({
  llmCacheService: { get: vi.fn().mockReturnValue(null), set: vi.fn() }
}));

vi.mock('../../memory/memory-manager', () => ({
  memoryManager: { processInteraction: vi.fn().mockResolvedValue(undefined) }
}));

vi.mock('../../MacroExecutor', () => ({
  macroExecutor: { execute: vi.fn().mockResolvedValue(undefined) }
}));

vi.mock('../ai.router-errors', () => ({
  classifyProviderError: vi.fn().mockReturnValue({ status: 'ERR', reason: 'fail' }),
  reportNoActiveProviders: vi.fn(),
  emitProviderFailureTelemetry: vi.fn().mockReturnValue(true),
  emitFinalRouterFailure: vi.fn()
}));

import { AiRouter } from '../ai.router';

const cloudExclusive: AiProvider = {
  id: 'cloud_ex',
  name: 'Cloud Exclusive',
  type: 'cloud',
  endpoint: 'https://api.example.com/v1/chat/completions',
  model: 'gpt-4o-mini',
  priority: 1,
  maxTokens: 2048,
  temperature: 0.7,
  enabled: true,
  isExclusive: true,
  hasApiKey: true
};

const localExclusive: AiProvider = {
  id: 'local_ex',
  name: 'Local Exclusive',
  type: 'local',
  endpoint: 'http://127.0.0.1:1234/v1/chat/completions',
  model: 'local-model',
  priority: 1,
  maxTokens: 2048,
  temperature: 0.7,
  enabled: true,
  isExclusive: true
};

describe('AiRouter.request() Forced Offline integration (ARC-147)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviders.mockReturnValue([]);
    mockGetActiveProviders.mockReturnValue([]);
    mockExecuteFallbackChain.mockImplementation(async (_provider, _text, _ctx, _abort, cb) => {
      cb('ok', true);
    });
    mockBuiltInGenerate.mockImplementation(async (_text, _ctx, _model, _settings, cb) => {
      cb('builtin-ok', true);
    });
  });

  it('blocks cloud exclusive request under Forced Offline and never calls provider or fallback', async () => {
    mockGetProviders.mockReturnValue([cloudExclusive]);
    const router = new AiRouter();
    const calls: Array<[string, boolean]> = [];

    await router.request(
      'Привет',
      [],
      (chunk, done) => calls.push([chunk, done]),
      undefined,
      { forcedOfflineMode: true, useLocalLLM: true, localLLMModel: 'builtin' }
    );

    expect(mockExecuteFallbackChain).not.toHaveBeenCalled();
    expect(mockBuiltInGenerate).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(true);
    expect(calls[0][0]).toContain('Cloud Exclusive');
    expect(calls[0][0]).toContain('офлайн');
  });

  it('keeps normal cloud exclusive routing unchanged when Forced Offline is disabled', async () => {
    mockGetProviders.mockReturnValue([cloudExclusive]);
    const router = new AiRouter();
    const calls: Array<[string, boolean]> = [];

    await router.request(
      'Привет',
      [],
      (chunk, done) => calls.push([chunk, done]),
      undefined,
      { forcedOfflineMode: false, useLocalLLM: false }
    );

    expect(mockExecuteFallbackChain).toHaveBeenCalledTimes(1);
    expect(mockExecuteFallbackChain.mock.calls[0][0]).toEqual(cloudExclusive);
    expect(calls).toEqual([['ok', true]]);
  });

  it('permits local exclusive provider under Forced Offline', async () => {
    mockGetProviders.mockReturnValue([localExclusive]);
    const router = new AiRouter();
    const calls: Array<[string, boolean]> = [];

    await router.request(
      'Привет',
      [],
      (chunk, done) => calls.push([chunk, done]),
      undefined,
      { forcedOfflineMode: true, useLocalLLM: false }
    );

    expect(mockExecuteFallbackChain).toHaveBeenCalledTimes(1);
    expect(mockExecuteFallbackChain.mock.calls[0][0]).toEqual(localExclusive);
    expect(calls).toEqual([['ok', true]]);
  });

  it('preserves built-in local execution under Forced Offline when no ordinary provider exists', async () => {
    mockGetProviders.mockReturnValue([]);
    mockGetActiveProviders.mockReturnValue([]);
    const router = new AiRouter();
    const calls: Array<[string, boolean]> = [];

    await router.request(
      'Привет',
      [],
      (chunk, done) => calls.push([chunk, done]),
      undefined,
      {
        forcedOfflineMode: true,
        useLocalLLM: true,
        localLLMModel: 'builtin',
        localLLMPriority: 'primary',
        builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf'
      }
    );

    expect(mockExecuteFallbackChain).not.toHaveBeenCalled();
    expect(mockBuiltInGenerate).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([['builtin-ok', true]]);
  });
});
