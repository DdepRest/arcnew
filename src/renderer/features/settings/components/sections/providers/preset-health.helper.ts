import type { ProviderPreset } from './presetsData';

export type PresetHealthStatus = 'checking' | 'port_open' | 'offline' | 'unverified';

export interface PresetHealthBadge {
  text: string;
  dotClass: string;
  textClass: string;
  title: string;
}

export interface ProbePresetHealthOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_PRESET_PROBE_TIMEOUT_MS = 1500;

export function buildLocalProbeUrl(endpoint: string): string | null {
  if (!endpoint) return null;

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  if (!host) return null;

  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.protocol}//${host}:${port}/`;
}

export function classifyPresetProbeResult(_response?: Response | null): PresetHealthStatus {
  // Resolved no-cors/HTTP fetch only confirms the port responded, never API compatibility or auth.
  return 'port_open';
}

export async function probePresetHealth(
  preset: ProviderPreset,
  options: ProbePresetHealthOptions = {}
): Promise<PresetHealthStatus | null> {
  if (preset.type !== 'local') {
    return 'unverified';
  }

  const probeUrl = buildLocalProbeUrl(preset.endpoint);
  if (!probeUrl) {
    return 'unverified';
  }

  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    return null;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PRESET_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = false;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };

  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(probeUrl, {
      method: 'GET',
      mode: 'no-cors',
      signal: controller.signal
    });
    if (externallyAborted || externalSignal?.aborted) {
      return null;
    }
    if (timedOut) {
      return 'offline';
    }
    return classifyPresetProbeResult(response);
  } catch {
    if (externallyAborted || externalSignal?.aborted) {
      return null;
    }
    if (timedOut) {
      return 'offline';
    }
    return 'offline';
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function getPresetHealthBadge(status: PresetHealthStatus): PresetHealthBadge {
  switch (status) {
    case 'checking':
      return {
        text: 'ПРОВЕРКА',
        dotClass: 'bg-[var(--status-warn)]',
        textClass: 'text-[var(--status-warn)] animate-pulse',
        title: 'Проверка доступности локального порта'
      };
    case 'port_open':
      return {
        text: 'ПОРТ ОТВЕТИЛ',
        dotClass: 'bg-[var(--status-warn)]',
        textClass: 'text-[var(--arc-text-secondary)]',
        title: 'Порт ответил; HTTP-статус и совместимость API не проверены'
      };
    case 'offline':
      return {
        text: 'НЕДОСТУПЕН',
        dotClass: 'bg-[var(--status-err)]',
        textClass: 'text-[var(--status-err)]',
        title: 'Локальный порт не ответил или запрос завершился по таймауту'
      };
    case 'unverified':
      return {
        text: 'НЕ ПРОВЕРЕН',
        dotClass: 'bg-[var(--status-off)]',
        textClass: 'text-[var(--arc-text-muted)]',
        title: 'Проверка API выполняется после добавления провайдера'
      };
  }
}
