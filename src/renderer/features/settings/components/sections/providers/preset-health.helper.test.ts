import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ProviderPreset } from './presetsData';
import {
  DEFAULT_PRESET_PROBE_TIMEOUT_MS,
  buildLocalProbeUrl,
  classifyPresetProbeResult,
  getPresetHealthBadge,
  probePresetHealth,
  type PresetHealthStatus
} from './preset-health.helper';

const createLocalPreset = (overrides: Partial<ProviderPreset> = {}): ProviderPreset => ({
  name: 'Local Test',
  type: 'local',
  freeTier: 'free',
  freeTierInfo: 'Local test endpoint',
  endpoint: 'http://localhost:11434/v1/chat/completions',
  model: 'test-model',
  url: 'http://localhost:11434/',
  ...overrides
});

const createCloudPreset = (overrides: Partial<ProviderPreset> = {}): ProviderPreset => ({
  name: 'Cloud Test',
  type: 'cloud',
  freeTier: 'freemium',
  freeTierInfo: 'Cloud test endpoint',
  endpoint: 'https://api.example.com/v1/chat/completions',
  model: 'cloud-model',
  url: 'https://example.com/',
  ...overrides
});

const createAbortAwareHangingFetch = () =>
  vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })),
        { once: true }
      );
    });
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('buildLocalProbeUrl', () => {
  it('normalizes localhost to 127.0.0.1 and keeps explicit port with root path only', () => {
    expect(buildLocalProbeUrl('http://localhost:11434/v1/chat/completions')).toBe('http://127.0.0.1:11434/');
    expect(buildLocalProbeUrl('http://127.0.0.1:3067/v1/chat/completions')).toBe('http://127.0.0.1:3067/');
    expect(buildLocalProbeUrl('http://LOCALHOST:8080/api/generate')).toBe('http://127.0.0.1:8080/');
  });

  it('uses default ports 80 for http and 443 for https', () => {
    expect(buildLocalProbeUrl('http://localhost/v1/models')).toBe('http://127.0.0.1:80/');
    expect(buildLocalProbeUrl('https://localhost/v1/models')).toBe('https://127.0.0.1:443/');
    expect(buildLocalProbeUrl('https://local.host/custom/path')).toBe('https://local.host:443/');
  });

  it('strips credentials, path, query params, and fragments', () => {
    expect(
      buildLocalProbeUrl('http://user:pass@localhost:1234/v1/chat?api_key=secret#section')
    ).toBe('http://127.0.0.1:1234/');
  });

  it('returns null for empty, invalid, or non-http(s) endpoints', () => {
    expect(buildLocalProbeUrl('')).toBeNull();
    expect(buildLocalProbeUrl('not-a-valid-url')).toBeNull();
    expect(buildLocalProbeUrl('ftp://localhost:21/files')).toBeNull();
    expect(buildLocalProbeUrl('ws://localhost:9000/socket')).toBeNull();
    expect(buildLocalProbeUrl('file:///etc/passwd')).toBeNull();
  });
});

describe('classifyPresetProbeResult', () => {
  it('classifies opaque, 2xx, 404, and 500 responses strictly as port_open', () => {
    expect(classifyPresetProbeResult({ type: 'opaque', status: 0 } as Response)).toBe('port_open');
    expect(classifyPresetProbeResult({ type: 'basic', status: 200 } as Response)).toBe('port_open');
    expect(classifyPresetProbeResult({ type: 'basic', status: 404 } as Response)).toBe('port_open');
    expect(classifyPresetProbeResult({ type: 'basic', status: 500 } as Response)).toBe('port_open');
    expect(classifyPresetProbeResult(null)).toBe('port_open');
  });
});

describe('probePresetHealth', () => {
  it('returns unverified immediately for cloud presets without calling fetch, timers, or AbortSignal listeners', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const fetchImpl = vi.fn();
    const controller = new AbortController();
    const addListenerSpy = vi.spyOn(controller.signal, 'addEventListener');

    const result = await probePresetHealth(createCloudPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    expect(result).toBe('unverified');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(addListenerSpy).not.toHaveBeenCalled();
  });

  it('returns unverified for local presets with invalid or unsupported endpoint URLs', async () => {
    const fetchImpl = vi.fn();
    const invalidResult = await probePresetHealth(
      createLocalPreset({ endpoint: 'ftp://localhost:21/models' }),
      { fetchImpl: fetchImpl as unknown as typeof fetch }
    );
    const malformedResult = await probePresetHealth(
      createLocalPreset({ endpoint: ':::bad:::' }),
      { fetchImpl: fetchImpl as unknown as typeof fetch }
    );

    expect(invalidResult).toBe('unverified');
    expect(malformedResult).toBe('unverified');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns null immediately when external signal is already aborted', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const fetchImpl = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const addListenerSpy = vi.spyOn(controller.signal, 'addEventListener');

    const result = await probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(addListenerSpy).not.toHaveBeenCalled();
  });

  it('resolves port_open on opaque, 404, and 500 responses and cleans up timeout and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const responses: Response[] = [
      { type: 'opaque', status: 0 } as Response,
      { type: 'basic', status: 404 } as Response,
      { type: 'basic', status: 500 } as Response
    ];

    for (const response of responses) {
      const controller = new AbortController();
      const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
      const fetchImpl = vi.fn().mockResolvedValue(response);

      const result = await probePresetHealth(createLocalPreset(), {
        signal: controller.signal,
        fetchImpl: fetchImpl as unknown as typeof fetch
      });

      expect(result).toBe('port_open');
      expect(fetchImpl).toHaveBeenCalledWith(
        'http://127.0.0.1:11434/',
        expect.objectContaining({
          method: 'GET',
          mode: 'no-cors',
          signal: expect.any(AbortSignal)
        })
      );
      expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    }

    expect(clearTimeoutSpy).toHaveBeenCalledTimes(responses.length);
  });

  it('returns offline on network failure and cleans up timeout and listener', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    expect(result).toBe('offline');
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('returns offline after default 1500 ms timeout and cleans up timer and listener', async () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const fetchImpl = createAbortAwareHangingFetch();

    const promise = probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    await vi.advanceTimersByTimeAsync(DEFAULT_PRESET_PROBE_TIMEOUT_MS - 1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;

    expect(result).toBe('offline');
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('returns offline when timeout aborts internal signal but fetchImpl resolves later', async () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    let resolveFetch!: (value: Response) => void;
    let internalSignalAborted = false;

    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        internalSignalAborted = true;
      }, { once: true });
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    });

    const promise = probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    await vi.advanceTimersByTimeAsync(DEFAULT_PRESET_PROBE_TIMEOUT_MS);
    expect(internalSignalAborted).toBe(true);

    resolveFetch({ type: 'opaque', status: 0 } as Response);
    const result = await promise;

    expect(result).toBe('offline');
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('returns null when external abort cancels a pending request and cleans up timer and listener', async () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const fetchImpl = createAbortAwareHangingFetch();

    const promise = probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    controller.abort();
    const result = await promise;

    expect(result).toBeNull();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('returns null when fetch resolves after external abort', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    let resolveFetch!: (value: Response) => void;

    const fetchImpl = vi.fn(
      () => new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      })
    );

    const promise = probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    controller.abort();
    resolveFetch({ type: 'opaque', status: 0 } as Response);

    const result = await promise;
    expect(result).toBeNull();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('returns offline on unexpected AbortError when neither timeout nor external abort triggered', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = new AbortController();
    const removeListenerSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const fetchImpl = vi.fn().mockRejectedValue(
      Object.assign(new Error('Unexpected AbortError'), { name: 'AbortError' })
    );

    const result = await probePresetHealth(createLocalPreset(), {
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch
    });

    expect(result).toBe('offline');
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('getPresetHealthBadge', () => {
  it('returns exact truthful badge labels, classes, and titles for all four statuses', () => {
    const expected: Record<PresetHealthStatus, ReturnType<typeof getPresetHealthBadge>> = {
      checking: {
        text: 'ПРОВЕРКА',
        dotClass: 'bg-[var(--status-warn)]',
        textClass: 'text-[var(--status-warn)] animate-pulse',
        title: 'Проверка доступности локального порта'
      },
      port_open: {
        text: 'ПОРТ ОТВЕТИЛ',
        dotClass: 'bg-[var(--status-warn)]',
        textClass: 'text-[var(--arc-text-secondary)]',
        title: 'Порт ответил; HTTP-статус и совместимость API не проверены'
      },
      offline: {
        text: 'НЕДОСТУПЕН',
        dotClass: 'bg-[var(--status-err)]',
        textClass: 'text-[var(--status-err)]',
        title: 'Локальный порт не ответил или запрос завершился по таймауту'
      },
      unverified: {
        text: 'НЕ ПРОВЕРЕН',
        dotClass: 'bg-[var(--status-off)]',
        textClass: 'text-[var(--arc-text-muted)]',
        title: 'Проверка API выполняется после добавления провайдера'
      }
    };

    for (const status of Object.keys(expected) as PresetHealthStatus[]) {
      const badge = getPresetHealthBadge(status);
      expect(badge).toEqual(expected[status]);
      expect(badge.text).not.toMatch(/ONLINE|ОНЛАЙН/i);
      expect(badge.dotClass).not.toContain('bg-[var(--status-ok)]');
      expect(badge.textClass).not.toContain('status-ok');
    }
  });
});
