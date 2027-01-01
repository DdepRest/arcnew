import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import type { QaModelSettingsSnapshot, QaResult } from '../../../shared/qa/qa.types';
import { maskSecrets, sanitizeError } from '../../../shared/utils/log-sanitizer';
import { secretVault } from '../security/secret-vault.service';

export interface QaAiProviderConfig {
  id: string;
  name?: string;
  type: 'local' | 'cloud';
  endpoint: string;
  apiKey?: string;
  model: string;
  priority?: number;
  maxTokens?: number;
  temperature?: number;
  enabled: boolean;
  isExclusive?: boolean;
  noAuthHeader?: boolean;
}

export interface QaAiRequestOptions {
  systemPrompt: string;
  userPrompt: string;
  modelSettings?: QaModelSettingsSnapshot;
  signal?: AbortSignal;
  providersFilePath?: string;
  httpPost?: typeof axios.post;
  resolveApiKey?: (providerId: string, candidateRawKey?: string) => string | null;
  maxTokens?: number;
  temperature?: number;
  cloudTimeoutMs?: number;
  localTimeoutMs?: number;
  totalTimeoutMs?: number;
}

const DEFAULT_CLOUD_TIMEOUT_MS = 30_000;
const DEFAULT_LOCAL_TIMEOUT_MS = 60_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 90_000;
const COOLDOWN_MS = 30_000;
const BUILTIN_MARKERS = ['built-in', 'builtin', 'arc-local', 'llama', 'local-gguf'];

/**
 * Isolated in-memory cooldown map for QA AI calls only.
 * Never mutates global ProviderHealthManager, ProviderManager, or aiRouter state.
 */
const qaProviderCooldowns = new Map<string, number>();

export function clearQaAiCooldowns(): void {
  qaProviderCooldowns.clear();
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isLoopbackHost(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

function isOllamaProvider(p: QaAiProviderConfig): boolean {
  const id = (p.id || '').toLowerCase();
  const endpoint = (p.endpoint || '').toLowerCase();
  return p.type === 'local' || id.includes('ollama') || endpoint.includes(':11434') || endpoint.includes('/api/chat');
}

function looksLikeBuiltinOnly(settings?: QaModelSettingsSnapshot): boolean {
  if (!settings) return false;
  if (settings.useLocalLLM) return true;
  const key = (settings.activeModelKey || '').toLowerCase();
  const name = (settings.activeModelName || '').toLowerCase();
  return BUILTIN_MARKERS.some((m) => key.includes(m) || name.includes(m));
}

function readProvidersReadOnly(filePath: string): QaAiProviderConfig[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is QaAiProviderConfig =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof item.id === 'string' &&
            typeof item.endpoint === 'string' &&
            typeof item.model === 'string' &&
            typeof item.enabled === 'boolean' &&
            (item.type === 'cloud' || item.type === 'local')
        )
    );
  } catch {
    return [];
  }
}

function resolveDefaultProvidersPath(): string {
  try {
    // Dynamic require avoids top-level Electron dependency in unit tests.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as { app?: { getPath?: (name: string) => string } };
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'config', 'ai-providers.json');
    }
  } catch {
    // Fall through to non-electron fallback path
  }
  return path.join(process.cwd(), '.test-cache', 'ai-providers.json');
}

function extractTextFromResponse(data: any, ollama: boolean): string {
  if (!data || typeof data !== 'object') return '';
  if (ollama && typeof data.message?.content === 'string') return data.message.content;
  if (typeof data.response === 'string') return data.response;
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

function isRetryableError(err: any): boolean {
  const status = err?.response?.status ?? err?.status;
  if (status === 401 || status === 403 || status === 400 || status === 404) return false;
  if (err?.code === 'ERR_CANCELED' || err?.name === 'AbortError') return false;
  if (status === 429 || (typeof status === 'number' && status >= 500)) return true;
  return err?.code === 'ECONNRESET' || err?.code === 'ETIMEDOUT';
}

function normalizeEndpoint(p: QaAiProviderConfig, ollama: boolean): string {
  const trimmed = p.endpoint.trim();
  if (ollama && /\/api\/generate$/i.test(trimmed)) return trimmed.replace(/\/api\/generate$/i, '/api/chat');
  if (ollama && !/\/api\/chat$/i.test(trimmed) && !/\/v1\/chat\/completions$/i.test(trimmed)) {
    return `${trimmed.replace(/\/+$/, '')}/api/chat`;
  }
  return trimmed;
}

/**
 * Standalone, read-only, tool-free AI client for QA planning & post-run analysis.
 * Strictly avoids BuiltInLlmService, ProviderManager, ProviderHealthManager, and aiRouter.
 */
export async function callQaAiModel(options: QaAiRequestOptions): Promise<QaResult<{ text: string; providerId: string; model: string }>> {
  const providersPath = options.providersFilePath ?? resolveDefaultProvidersPath();
  const allProviders = readProvidersReadOnly(providersPath);
  const enabled = allProviders
    .filter((p) => p.enabled && isSafeHttpUrl(p.endpoint))
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));

  const exclusive = enabled.filter((p) => p.isExclusive);
  if (exclusive.length > 0 && options.modelSettings?.forcedOfflineMode) {
    const anyLocalExclusive = exclusive.some((p) => isOllamaProvider(p) && isLoopbackHost(p.endpoint));
    if (!anyLocalExclusive) {
      return { ok: false, error: 'QA_AI_OFFLINE_BLOCKED', message: 'Эксклюзивный облачный провайдер заблокирован в офлайн-режиме.' };
    }
  }

  let candidates = exclusive.length > 0 ? exclusive : enabled;
  if (options.modelSettings?.forcedOfflineMode) {
    candidates = candidates.filter((p) => isOllamaProvider(p) && isLoopbackHost(p.endpoint));
    if (candidates.length === 0) {
      return {
        ok: false,
        error: looksLikeBuiltinOnly(options.modelSettings) ? 'QA_AI_BUILTIN_UNAVAILABLE' : 'QA_AI_OFFLINE_BLOCKED',
        message: 'Включён forcedOfflineMode, а локальный Ollama недоступен. Встроенная модель A.R.C. не поддерживается в QA MVP.'
      };
    }
  }

  if (candidates.length === 0) {
    if (looksLikeBuiltinOnly(options.modelSettings)) {
      return {
        ok: false,
        error: 'QA_AI_BUILTIN_UNAVAILABLE',
        message: 'Встроенная модель A.R.C. недоступна в QA MVP. Включите OpenAI-совместимого провайдера или локальный Ollama.'
      };
    }
    return { ok: false, error: 'QA_AI_NO_PROVIDER', message: 'Нет включённых совместимых AI-провайдеров в ai-providers.json.' };
  }

  const httpPost = options.httpPost ?? axios.post;
  const resolveKey =
    options.resolveApiKey ??
    ((providerId: string, rawKey?: string) => {
      const res = secretVault.resolveProviderApiKey(providerId, rawKey);
      return res.status === 'ok' ? res.value : null;
    });

  const totalDeadline = Date.now() + (options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
  let lastError = 'QA_AI_FAILED';
  let lastMessage = 'Не удалось получить ответ от AI-провайдера.';

  for (const provider of candidates) {
    if (options.signal?.aborted) {
      return { ok: false, error: 'QA_AI_TIMEOUT', message: 'Запрос отменён.' };
    }
    const cooldownUntil = qaProviderCooldowns.get(provider.id) ?? 0;
    if (cooldownUntil > Date.now()) continue;

    const remaining = totalDeadline - Date.now();
    if (remaining <= 200) {
      return { ok: false, error: 'QA_AI_TIMEOUT', message: 'Превышен общий лимит ожидания AI (90 с).' };
    }

    const ollama = isOllamaProvider(provider);
    const endpoint = normalizeEndpoint(provider, ollama);
    const isOllamaNativeChat = ollama && /\/api\/chat$/i.test(endpoint);
    const apiKey = resolveKey(provider.id, provider.apiKey);

    if (!ollama && !provider.noAuthHeader && !apiKey) {
      lastError = 'QA_AI_NO_PROVIDER';
      lastMessage = `У провайдера ${provider.id} отсутствует API-ключ.`;
      continue;
    }

    const perReqTimeout = Math.min(
      remaining,
      ollama ? (options.localTimeoutMs ?? DEFAULT_LOCAL_TIMEOUT_MS) : (options.cloudTimeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS)
    );

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey && !provider.noAuthHeader && !isOllamaNativeChat) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const messages = [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: options.userPrompt }
    ];

    const body = isOllamaNativeChat
      ? {
          model: provider.model,
          messages,
          stream: false,
          options: { temperature: options.temperature ?? 0.1 }
        }
      : {
          model: provider.model,
          messages,
          temperature: options.temperature ?? 0.1,
          max_tokens: options.maxTokens ?? Math.min(provider.maxTokens ?? 4096, 4096),
          stream: false
        };

    // Strict retry limit: max 1 retry for 429/5xx/ECONNRESET, 0 for 401/403/abort.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await httpPost(endpoint, body, {
          headers,
          timeout: Math.max(500, Math.min(perReqTimeout, totalDeadline - Date.now())),
          signal: options.signal
        });
        const text = extractTextFromResponse(resp?.data, isOllamaNativeChat).trim();
        if (!text) {
          lastError = 'QA_AI_INVALID_JSON';
          lastMessage = `Пустой ответ от ${provider.id}.`;
          break;
        }
        return { ok: true, value: { text, providerId: provider.id, model: provider.model } };
      } catch (err: any) {
        const sanitized = maskSecrets(sanitizeError(err));
        const status = err?.response?.status ?? err?.status;
        if (options.signal?.aborted || err?.code === 'ERR_CANCELED') {
          return { ok: false, error: 'QA_AI_TIMEOUT', message: 'Запрос отменён.' };
        }
        if (err?.code === 'ECONNABORTED') {
          lastError = 'QA_AI_TIMEOUT';
          lastMessage = `Таймаут провайдера ${provider.id}: ${sanitized}`;
          qaProviderCooldowns.set(provider.id, Date.now() + COOLDOWN_MS);
          break;
        }
        if (attempt === 0 && isRetryableError(err) && totalDeadline - Date.now() > 1_500) {
          continue;
        }
        if (status === 401 || status === 403 || (typeof status === 'number' && status >= 500) || status === 429) {
          qaProviderCooldowns.set(provider.id, Date.now() + COOLDOWN_MS);
        }
        lastError = 'QA_AI_FAILED';
        lastMessage = `Ошибка ${provider.id}: ${sanitized}`;
        break;
      }
    }

    if (exclusive.length > 0) {
      return { ok: false, error: 'QA_AI_EXCLUSIVE_BLOCKED', message: lastMessage };
    }
  }

  return { ok: false, error: lastError, message: lastMessage };
}
