import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import fs from 'node:fs';
import path from 'node:path';
import { useMemoryStore } from '../stores/memory.store';

describe('Memory clear disclosure & unloaded stats handling (ARC-143)', () => {
  const viewSource = fs.readFileSync(path.resolve(__dirname, './MemoryView.vue'), 'utf-8');

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('tracks statsLoaded and statsError without presenting unloaded counts as zero', async () => {
    const store = useMemoryStore();
    expect(store.statsLoaded).toBe(false);
    expect(store.statsError).toBeNull();

    Object.defineProperty(globalThis, 'window', {
      value: {
        api: {
          memoryGetStats: vi.fn().mockRejectedValueOnce(new Error('DB offline'))
        }
      },
      writable: true,
      configurable: true
    });

    await store.fetchStats();
    expect(store.statsLoaded).toBe(false);
    expect(store.statsError).toContain('DB offline');

    (globalThis as any).window.api.memoryGetStats = vi.fn().mockResolvedValueOnce({
      totalEntries: 12,
      vectorCount: 9,
      categories: { fact: 7, preference: 5 },
      recentBehaviorCount: 3
    });

    await store.fetchStats();
    expect(store.statsLoaded).toBe(true);
    expect(store.statsError).toBeNull();
    expect(store.stats.totalEntries).toBe(12);
    expect(store.stats.vectorCount).toBe(9);
  });

  it('discloses full deletion scope and preserves Secret Vault/settings/models wording', () => {
    expect(viewSource).toContain('во всех категориях');
    expect(viewSource).toContain('векторные эмбеддинги');
    expect(viewSource).toContain('Secret Vault');
    expect(viewSource).toContain('восстановление базы данных');
    expect(viewSource).not.toContain('все факты и эмбеддинги');
    expect(viewSource).toContain("total: '—'");
    expect(viewSource).toContain("vectors: '—'");
    expect(viewSource).toContain("categories: '—'");
  });
});
