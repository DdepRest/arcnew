import { getOrderedProviderModels } from './request-executor';
import { providerManager } from './providers/provider-manager';
import { AiProvider } from './providers/provider.interface';
import { providerHealthManager } from './providers/provider-health';
import { sanitizeBuiltinModelName } from './prompt-builder';
import { ecoService } from '../eco.service';
import { secretVault } from '../security/secret-vault.service';
import { isFreeLlmGateway } from '../../../shared/utils/free-llm.util';

export type RouterRouteCallback = (data: {
  modelName: string;
  target: 'local' | 'cloud';
  cause: string;
  step?: 'CLASSIFIER' | 'ROUTER' | 'TOOL_API' | 'RESPONSE' | 'TTS' | null;
  latency?: number;
  isCache?: boolean;
  source?: string;
  provider?: string;
}) => void;

export function resolveActiveModelName(text: string, settings: any, activeProviders: AiProvider[]): string {
  if (settings?.useLocalLLM && settings?.localLLMModel === 'builtin' && settings?.localLLMPriority === 'primary') {
    return sanitizeBuiltinModelName(settings?.builtinLLMModel);
  }
  const now = Date.now();
  for (const provider of activeProviders) {
    if (providerHealthManager.getHealth(provider.id).inCooldownUntil > now) continue;
    if (provider.id === 'temp_builtin_llm') return provider.model;
    const ordered = getOrderedProviderModels(provider, text);
    return ordered[0] || provider.model || provider.name;
  }
  if (settings?.useLocalLLM !== false) {
    return sanitizeBuiltinModelName(settings?.builtinLLMModel);
  }
  return 'unknown';
}

export function resolveActiveProvidersForRequest(params: {
  settings: any;
  reqStart: number;
  routeCallback?: RouterRouteCallback;
}): {
  allProviders: AiProvider[];
  exclusiveProvider: AiProvider | undefined;
  activeProviders: AiProvider[];
  quarantinedExclusiveMessage?: string;
  blockedOfflineMessage?: string;
} {
  const { settings, reqStart, routeCallback } = params;
  const isForcedOffline = Boolean(settings?.forcedOfflineMode);
  const hasBuiltinRoute = Boolean(settings?.useLocalLLM && settings?.localLLMModel === 'builtin');
  const allProviders = providerManager.getProviders();
  const exclusiveProvider = allProviders.find(p => p.enabled && p.isExclusive);
  let activeProviders: AiProvider[] = [];

  if (exclusiveProvider) {
    console.info(`[Router] Exclusive mode ACTIVE. Targeting ONLY ${exclusiveProvider.name}`);
    if (isForcedOffline && exclusiveProvider.type !== 'local') {
      console.warn(`[Router] Blocking exclusive cloud provider ${exclusiveProvider.name} (reason: forcedOfflineMode)`);
      if (routeCallback) {
        routeCallback({
          modelName: exclusiveProvider.name,
          target: 'local',
          cause: 'Принудительный офлайн-режим (облако заблокировано)',
          step: 'ROUTER',
          latency: Date.now() - reqStart
        });
      }
      return {
        allProviders,
        exclusiveProvider,
        activeProviders: [],
        blockedOfflineMessage: `Облачный провайдер ${exclusiveProvider.name} заблокирован принудительным офлайн-режимом. Включён эксклюзивный режим — переключение на другие шлюзы заблокировано.`
      };
    }
    if (providerHealthManager.isQuarantined(exclusiveProvider.id)) {
      const health = providerHealthManager.getHealth(exclusiveProvider.id);
      const minsLeft = Math.max(1, Math.ceil((health.inQuarantineUntil - Date.now()) / 60000));
      console.warn(`[Router] Skipping ${exclusiveProvider.name} (reason: quarantined, released in ${minsLeft}m)`);
      if (routeCallback) {
        routeCallback({
          modelName: exclusiveProvider.name,
          target: exclusiveProvider.type,
          cause: `Карантин (${minsLeft}м)`,
          step: 'ROUTER',
          latency: Date.now() - reqStart
        });
      }
      return {
        allProviders,
        exclusiveProvider,
        activeProviders: [],
        quarantinedExclusiveMessage: `Провайдер ${exclusiveProvider.name} в карантине (ещё ${minsLeft} мин). Включён эксклюзивный режим — переключение на другие шлюзы заблокировано. Нажмите «Сбросить карантин» в настройках.`
      };
    }
    activeProviders = [exclusiveProvider];
  } else {
    const activeCandidates = providerManager.getActiveProviders(settings);
    for (const p of activeCandidates) {
      if (providerHealthManager.isQuarantined(p.id)) {
        const health = providerHealthManager.getHealth(p.id);
        const minsLeft = Math.max(1, Math.ceil((health.inQuarantineUntil - Date.now()) / 60000));
        console.log(`[Router] Skipping ${p.name} (reason: quarantined, released in ${minsLeft}m)`);
      } else {
        activeProviders.push(p);
      }
    }
  }

  if (!exclusiveProvider && settings?.useLocalLLM && settings?.localLLMModel && settings?.localLLMModel !== 'builtin') {
    const ollamaProvider = activeProviders.find(p => p.type === 'local' && (p.id.includes('ollama') || p.name.toLowerCase().includes('ollama')));
    if (!ollamaProvider) {
      activeProviders.push({
        id: 'temp_local_ollama',
        name: 'Local Ollama',
        type: 'local',
        endpoint: 'http://127.0.0.1:11434/api/generate',
        model: settings.localLLMModel,
        priority: 0,
        maxTokens: 2048,
        temperature: 0.5,
        enabled: true
      });
    }
  }

  if (isForcedOffline) {
    activeProviders = activeProviders.filter(p => p.type === 'local');
  }

  const isBackgroundEco = ecoService.getState() === 'hidden';
  const shouldForceCloud = settings?.cloudLlmInBackgroundEco ?? settings?.cloudLlmInGameMode ?? true;
  const isZeroGpuGateway = (p: AiProvider) => p.type === 'cloud' || isFreeLlmGateway(p);

  if (!exclusiveProvider && !isForcedOffline && isBackgroundEco && shouldForceCloud) {
    const cloudProviders = activeProviders.filter(isZeroGpuGateway);
    if (cloudProviders.length > 0) {
      console.log('[AiRouter] Background Eco Mode is active & Cloud-only setting is ON: forcing Cloud/Gateway LLM to conserve GPU/CPU.');
      activeProviders = cloudProviders;
    } else {
      console.warn('[AiRouter] Background Eco Mode is active, but no Cloud LLM is available. Using local fallback.');
    }
  }

  if (isForcedOffline && !exclusiveProvider && activeProviders.length === 0 && !hasBuiltinRoute) {
    if (routeCallback) {
      routeCallback({
        modelName: 'Офлайн-защита',
        target: 'local',
        cause: 'Принудительный офлайн-режим: нет локального маршрута',
        step: 'ROUTER',
        latency: Date.now() - reqStart
      });
    }
    return {
      allProviders,
      exclusiveProvider,
      activeProviders: [],
      blockedOfflineMessage:
        'Принудительный офлайн-режим активен: облачные LLM-провайдеры заблокированы, а доступные локальные модели или провайдеры не настроены.'
    };
  }

  const requestedModelKey = String(settings?.activeModelKey || '').trim().toLowerCase();
  const requestedModelName = String(settings?.activeModelName || '').trim().toLowerCase();

  activeProviders.sort((a, b) => {
    if (requestedModelKey || (requestedModelName && requestedModelName !== 'auto')) {
      const aMatches =
        (requestedModelKey && (a.model?.toLowerCase() === requestedModelKey || a.selectedModels?.some(m => m.toLowerCase() === requestedModelKey))) ||
        (requestedModelName && requestedModelName.includes(a.name.toLowerCase()));
      const bMatches =
        (requestedModelKey && (b.model?.toLowerCase() === requestedModelKey || b.selectedModels?.some(m => m.toLowerCase() === requestedModelKey))) ||
        (requestedModelName && requestedModelName.includes(b.name.toLowerCase()));
      if (Boolean(aMatches) !== Boolean(bMatches)) return aMatches ? -1 : 1;
    }

    const healthA = providerHealthManager.getHealth(a.id);
    const healthB = providerHealthManager.getHealth(b.id);
    if (healthA.healthy !== healthB.healthy) return healthA.healthy ? -1 : 1;

    const aUnresolvedCloud = a.type === 'cloud' && !a.noAuthHeader && (!a.hasApiKey && secretVault.resolveProviderApiKey(a.id, a.apiKey).status !== 'ok');
    const bUnresolvedCloud = b.type === 'cloud' && !b.noAuthHeader && (!b.hasApiKey && secretVault.resolveProviderApiKey(b.id, b.apiKey).status !== 'ok');
    if (aUnresolvedCloud !== bUnresolvedCloud) return aUnresolvedCloud ? 1 : -1;

    if (settings?.useLocalLLM && settings?.localLLMPriority === 'primary') {
      const isALocal = a.type === 'local';
      const isBLocal = b.type === 'local';
      if (isALocal !== isBLocal) return isALocal ? -1 : 1;
    }

    return (a.priority || 0) - (b.priority || 0);
  });

  return { allProviders, exclusiveProvider, activeProviders };
}
