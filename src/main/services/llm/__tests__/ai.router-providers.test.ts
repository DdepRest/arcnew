import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiProvider } from '../providers/provider.interface';

const {
  mockGetProviders,
  mockGetActiveProviders,
  mockIsQuarantined,
  mockGetHealth,
  mockEcoGetState
} = vi.hoisted(() => ({
  mockGetProviders: vi.fn<() => AiProvider[]>(),
  mockGetActiveProviders: vi.fn<(settings: any) => AiProvider[]>(),
  mockIsQuarantined: vi.fn<(id: string) => boolean>(),
  mockGetHealth: vi.fn<(id: string) => { healthy: boolean; inCooldownUntil: number; inQuarantineUntil: number }>(),
  mockEcoGetState: vi.fn<() => string>(() => 'active')
}));

vi.mock('../providers/provider-manager', () => ({
  providerManager: {
    getProviders: () => mockGetProviders(),
    getActiveProviders: (settings: any) => mockGetActiveProviders(settings)
  }
}));

vi.mock('../providers/provider-health', () => ({
  providerHealthManager: {
    isQuarantined: (id: string) => mockIsQuarantined(id),
    getHealth: (id: string) => mockGetHealth(id)
  }
}));

vi.mock('../../eco.service', () => ({
  ecoService: {
    getState: () => mockEcoGetState(),
    on: vi.fn()
  }
}));

vi.mock('../request-executor', () => ({
  getOrderedProviderModels: (p: AiProvider) => p.selectedModels || (p.model ? [p.model] : [])
}));

vi.mock('../../security/secret-vault.service', () => ({
  secretVault: {
    resolveProviderApiKey: () => ({ status: 'ok', apiKey: 'test-key' })
  }
}));

import { resolveActiveProvidersForRequest } from '../ai.router-providers';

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
  name: 'Local Gateway',
  type: 'local',
  endpoint: 'http://127.0.0.1:1234/v1/chat/completions',
  model: 'local-model',
  priority: 2,
  maxTokens: 2048,
  temperature: 0.7,
  enabled: true,
  isExclusive: true
};

const cloudRegular: AiProvider = { ...cloudExclusive, id: 'cloud_reg', name: 'Cloud Regular', isExclusive: false };
const localRegular: AiProvider = { ...localExclusive, id: 'local_reg', name: 'Local Regular', isExclusive: false };

describe('resolveActiveProvidersForRequest Forced Offline (ARC-147)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsQuarantined.mockReturnValue(false);
    mockGetHealth.mockReturnValue({ healthy: true, inCooldownUntil: 0, inQuarantineUntil: 0 });
    mockEcoGetState.mockReturnValue('active');
    mockGetProviders.mockReturnValue([]);
    mockGetActiveProviders.mockReturnValue([]);
  });

  it('blocks cloud exclusive provider under forcedOfflineMode without falling back', () => {
    mockGetProviders.mockReturnValue([cloudExclusive, localRegular]);

    const res = resolveActiveProvidersForRequest({
      settings: { forcedOfflineMode: true, useLocalLLM: true, localLLMModel: 'builtin' },
      reqStart: Date.now()
    });

    expect(res.activeProviders).toEqual([]);
    expect(res.blockedOfflineMessage).toContain('Cloud Exclusive');
    expect(res.blockedOfflineMessage).toContain('офлайн');
  });

  it('keeps local exclusive provider eligible under forcedOfflineMode', () => {
    mockGetProviders.mockReturnValue([localExclusive]);

    const res = resolveActiveProvidersForRequest({
      settings: { forcedOfflineMode: true, useLocalLLM: false },
      reqStart: Date.now()
    });

    expect(res.blockedOfflineMessage).toBeUndefined();
    expect(res.activeProviders).toEqual([localExclusive]);
  });

  it('prevents Background Eco Mode from redirecting to cloud under forcedOfflineMode', () => {
    mockEcoGetState.mockReturnValue('hidden');
    mockGetProviders.mockReturnValue([cloudRegular, localRegular]);
    mockGetActiveProviders.mockReturnValue([cloudRegular, localRegular]);

    const res = resolveActiveProvidersForRequest({
      settings: { forcedOfflineMode: true, useLocalLLM: false, cloudLlmInBackgroundEco: true },
      reqStart: Date.now()
    });

    expect(res.blockedOfflineMessage).toBeUndefined();
    expect(res.activeProviders).toEqual([localRegular]);
  });

  it('returns blockedOfflineMessage when no eligible local provider or built-in route exists', () => {
    mockGetProviders.mockReturnValue([cloudRegular]);
    mockGetActiveProviders.mockReturnValue([cloudRegular]);

    const res = resolveActiveProvidersForRequest({
      settings: { forcedOfflineMode: true, useLocalLLM: false },
      reqStart: Date.now()
    });

    expect(res.activeProviders).toEqual([]);
    expect(res.blockedOfflineMessage).toBeTruthy();
  });

  it('preserves built-in local route when useLocalLLM=true and localLLMModel=builtin', () => {
    mockGetProviders.mockReturnValue([cloudRegular]);
    mockGetActiveProviders.mockReturnValue([cloudRegular]);

    const res = resolveActiveProvidersForRequest({
      settings: { forcedOfflineMode: true, useLocalLLM: true, localLLMModel: 'builtin' },
      reqStart: Date.now()
    });

    expect(res.activeProviders).toEqual([]);
    expect(res.blockedOfflineMessage).toBeUndefined();
  });
});
