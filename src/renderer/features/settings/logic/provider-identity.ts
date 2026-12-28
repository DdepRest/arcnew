import type { AIProvider } from '../../../stores/aiConfig';
import {
  GEMINI_DRAFT_ID_PREFIX,
  LEGACY_GEMINI_DRAFT_ID_PREFIX,
  createGeminiDraftId,
  isGeminiDraftProviderId
} from '../../../../shared/utils/provider-identity.util';

export {
  GEMINI_DRAFT_ID_PREFIX,
  LEGACY_GEMINI_DRAFT_ID_PREFIX,
  createGeminiDraftId,
  isGeminiDraftProviderId
};

export const GEMINI_OPENAI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
export const MASKED_SECRET_PLACEHOLDER = '••••••••••••••••';

export function isMaskedSecretPlaceholder(value?: string | null): boolean {
  return typeof value === 'string' && value.trim() === MASKED_SECRET_PLACEHOLDER;
}

export function normalizeEndpointIdentity(endpoint: string): string {
  const trimmed = (endpoint || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Matches an existing provider strictly by stable ID or exact normalized endpoint.
 * Never matches by display name so distinct endpoints sharing a label stay separate.
 */
export function findMatchingProvider(
  providers: AIProvider[],
  target: { id?: string; endpoint: string }
): AIProvider | undefined {
  if (target.id) {
    const byId = providers.find((p) => p.id === target.id);
    if (byId) return byId;
  }
  const normalizedTarget = normalizeEndpointIdentity(target.endpoint);
  if (!normalizedTarget) return undefined;
  return providers.find((p) => normalizeEndpointIdentity(p.endpoint) === normalizedTarget);
}

export function findActiveGeminiProvider(providers: AIProvider[]): AIProvider | undefined {
  const targetEndpoint = normalizeEndpointIdentity(GEMINI_OPENAI_ENDPOINT);
  return providers.find(
    (p) =>
      !isGeminiDraftProviderId(p.id) &&
      p.enabled &&
      (p.id === 'gemini' || normalizeEndpointIdentity(p.endpoint) === targetEndpoint)
  );
}

export function findAnyGeminiProvider(providers: AIProvider[]): AIProvider | undefined {
  const targetEndpoint = normalizeEndpointIdentity(GEMINI_OPENAI_ENDPOINT);
  return (
    findActiveGeminiProvider(providers) ||
    providers.find(
      (p) =>
        !isGeminiDraftProviderId(p.id) &&
        (p.id === 'gemini' || normalizeEndpointIdentity(p.endpoint) === targetEndpoint)
    )
  );
}

export interface ManualSavePlan {
  mode: 'save' | 'needs_replace_confirmation';
  existing?: AIProvider;
  provider: AIProvider;
}

export function buildManualSavePlan(params: {
  providers: AIProvider[];
  endpoint: string;
  name: string;
  model: string;
  apiKey: string;
  makeActive: boolean;
  enabled: boolean;
  confirmedReplaceId?: string | null;
  now?: number;
}): ManualSavePlan {
  const cleanName = params.name.trim() || 'FreeLLMAPI';
  const cleanModel = params.model.trim() || 'auto';
  const cleanKey = params.apiKey.trim();
  const stamp = params.now ?? Date.now();
  const matched = findMatchingProvider(params.providers, { endpoint: params.endpoint });

  if (!params.enabled && matched?.enabled && params.confirmedReplaceId !== matched.id) {
    return {
      mode: 'save',
      existing: matched,
      provider: {
        id: `freeapi_${stamp}`,
        name: cleanName,
        type: 'local',
        endpoint: params.endpoint,
        model: cleanModel,
        selectedModels: [cleanModel],
        routingStrategy: 'smart_route',
        priority: params.providers.length + 1,
        maxTokens: 2048,
        temperature: 0.7,
        enabled: false,
        apiKey: cleanKey,
        isExclusive: false,
        noAuthHeader: !cleanKey
      }
    };
  }

  const candidate: AIProvider = {
    id: matched ? matched.id : `freeapi_${stamp}`,
    name: cleanName,
    type: 'local',
    endpoint: params.endpoint,
    model: cleanModel,
    selectedModels: [cleanModel],
    routingStrategy: 'smart_route',
    priority: params.enabled && params.makeActive ? 1 : (matched?.priority ?? params.providers.length + 1),
    maxTokens: 2048,
    temperature: 0.7,
    enabled: params.enabled,
    apiKey: cleanKey,
    isExclusive: false,
    noAuthHeader: !cleanKey
  };

  if (params.enabled && matched?.enabled && params.confirmedReplaceId !== matched.id) {
    return { mode: 'needs_replace_confirmation', existing: matched, provider: candidate };
  }

  return { mode: 'save', existing: matched, provider: candidate };
}

export interface GeminiSavePlan {
  mode: 'save' | 'needs_replace_confirmation';
  existing?: AIProvider;
  provider: AIProvider;
  shouldWriteVault: boolean;
  vaultSkipped: boolean;
}

export function buildGeminiSavePlan(params: {
  providers: AIProvider[];
  apiKey: string;
  model: string;
  makePrimary: boolean;
  activate: boolean;
  isVerified: boolean;
  confirmedReplaceId?: string | null;
  now?: number;
}): GeminiSavePlan {
  const key = params.apiKey.trim();
  const hasWritableKey = Boolean(key && !isMaskedSecretPlaceholder(key));
  const stamp = params.now ?? Date.now();
  const shouldActivate = params.activate && params.isVerified;
  const activeExisting = findActiveGeminiProvider(params.providers);
  const anyExisting = findAnyGeminiProvider(params.providers);

  // Unverified or non-activated saves must NEVER pass a raw key (nor empty string '')
  // into ProviderManager.saveProvider(), and must never overwrite existing active or inactive profiles.
  if (!shouldActivate) {
    const draftProvider: AIProvider = {
      id: createGeminiDraftId(stamp, params.providers.map((p) => p.id)),
      name: 'Google Gemini API (не проверен)',
      type: 'cloud',
      endpoint: GEMINI_OPENAI_ENDPOINT,
      model: params.model,
      selectedModels: [params.model],
      routingStrategy: 'smart_route',
      priority: params.providers.length + 1,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: false,
      isExclusive: false
    };
    return {
      mode: 'save',
      existing: activeExisting || anyExisting,
      shouldWriteVault: false,
      vaultSkipped: true,
      provider: draftProvider
    };
  }

  const target = activeExisting || anyExisting;
  const providerId = target ? target.id : 'gemini';
  const candidate: AIProvider = {
    id: providerId,
    name: 'Google Gemini API',
    type: 'cloud',
    endpoint: GEMINI_OPENAI_ENDPOINT,
    model: params.model,
    selectedModels: [params.model],
    routingStrategy: 'smart_route',
    priority: params.makePrimary ? 1 : (target ? target.priority : params.providers.length + 1),
    maxTokens: 4096,
    temperature: 0.7,
    enabled: true,
    isExclusive: params.makePrimary,
    ...(hasWritableKey ? { apiKey: key } : {})
  };

  if (activeExisting && params.confirmedReplaceId !== activeExisting.id) {
    return {
      mode: 'needs_replace_confirmation',
      existing: activeExisting,
      shouldWriteVault: hasWritableKey,
      vaultSkipped: !hasWritableKey,
      provider: candidate
    };
  }

  return {
    mode: 'save',
    existing: target,
    shouldWriteVault: hasWritableKey,
    vaultSkipped: !hasWritableKey,
    provider: candidate
  };
}
