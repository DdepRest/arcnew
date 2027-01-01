import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractExclusiveProviderId, readModelSettingsSnapshot } from './useQaWorkspace';

const memoryStorage = new Map<string, string>();

beforeEach(() => {
  memoryStorage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => { memoryStorage.set(k, v); },
    removeItem: (k: string) => { memoryStorage.delete(k); },
    clear: () => { memoryStorage.clear(); }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useQaWorkspace model settings snapshot', () => {
  it('extracts only exclusiveProviderId for enabled exclusive providers and omits API keys', () => {
    const providers = [
      { id: 'disabled-excl', enabled: false, isExclusive: true, apiKey: 'sk-1' },
      { id: 'regular', enabled: true, isExclusive: false, apiKey: 'sk-2' },
      { id: 'active-excl', enabled: true, isExclusive: true, apiKey: 'sk-secret', endpoint: 'https://example.com' }
    ];
    expect(extractExclusiveProviderId(providers)).toBe('active-excl');

    const snapshot = readModelSettingsSnapshot(providers as any);
    expect(snapshot.exclusiveProviderId).toBe('active-excl');
    expect('apiKey' in (snapshot as any)).toBe(false);
    expect('endpoint' in (snapshot as any)).toBe(false);
  });

  it('returns undefined when no enabled exclusive provider exists', () => {
    expect(extractExclusiveProviderId([{ id: 'p1', enabled: true, isExclusive: false }])).toBeUndefined();
    localStorage.setItem('arc_settings', JSON.stringify({ useLocalLLM: true, localLLMPriority: 'primary' }));
    const snapshot = readModelSettingsSnapshot([{ id: 'p1', enabled: true, isExclusive: false }]);
    expect(snapshot.exclusiveProviderId).toBeUndefined();
    expect(snapshot.useLocalLLM).toBe(true);
    expect(snapshot.localLLMPriority).toBe('primary');
  });
});
