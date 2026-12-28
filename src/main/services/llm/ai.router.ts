import { executeRequestFallbackChain, getOrderedProviderModels } from "./request-executor";
import { llmCacheService } from '../llm-cache.service';
import { memoryManager } from '../memory/memory-manager';
import { macroExecutor } from '../MacroExecutor';
import { BuiltInLlmService } from '../built-in-llm.service';
import { providerHealthManager } from './providers/provider-health';
import { getAiIntentMacros, classifyIntentWithProvider, isConversationalQuery } from './intent-classifier';
import { sanitizeBuiltinModelName } from './prompt-builder';
import { sanitizeError } from '../../../shared/utils/log-sanitizer';
import { resolveAutoWorkflow } from '../../../shared/utils/auto-workflow';
import { kvPrefillService } from './kv-prefill.service';
import {
  resolveActiveModelName,
  resolveActiveProvidersForRequest,
  type RouterRouteCallback
} from './ai.router-providers';
import {
  classifyProviderError,
  reportNoActiveProviders,
  emitProviderFailureTelemetry,
  emitFinalRouterFailure,
  type ProviderFailureInfo
} from './ai.router-errors';
import {
  sanitizeRouterContext,
  tryPreRouteWeatherAndLocalCmd,
  resolvePendingMacroConfirmation
} from './ai.router-prechecks';

export class AiRouter {
  private currentAbortController: AbortController | null = null;
  private currentReject: ((err: Error) => void) | null = null;
  private lastSettings: any = null;
  private pendingMacroToExecute: any = null;
  private pendingMacroName: string = '';
  private intentCache = new Map<string, any>();

  public abortCurrentRequest() {
    void kvPrefillService.cancelPrefill('abort_request');
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    if (this.currentReject) {
      this.currentReject(new Error('Aborted by user barge-in'));
      this.currentReject = null;
    }
  }

  public async request(
    text: string,
    context: any[],
    callback: (chunk: string, done: boolean, isSearching?: boolean, toolSource?: any) => void,
    rejectFn?: (e: Error) => void,
    settings?: any,
    routeCallback?: RouterRouteCallback
  ) {
    this.lastSettings = settings;
    const reqStart = Date.now();
    if (this.currentAbortController) {
      this.currentAbortController.abort();
      this.currentAbortController = null;
    }
    if (this.currentReject) {
      const oldReject = this.currentReject;
      this.currentReject = null;
      oldReject(new Error('Aborted by new request'));
    }
    const abortController = new AbortController();
    this.currentAbortController = abortController;

    const workflow = resolveAutoWorkflow(
      text,
      settings?.composerMode || 'Auto',
      settings?.composerEffort || 'Auto',
      Number(settings?.attachmentCount || 0),
      settings?.activeModelKey || settings?.builtinLLMModel || settings?.localLLMModel,
      settings?.activeModelName,
      Boolean(settings?.useLocalLLM)
    );
    sanitizeRouterContext(context, workflow.systemDirective);

    if (routeCallback) {
      routeCallback({
        modelName: 'Локальный классификатор',
        target: 'local',
        cause: workflow.routeCause,
        step: 'CLASSIFIER',
        latency: Date.now() - reqStart
      });
    }

    const originalCallback = callback;
    let doneSent = false;
    callback = (chunk: string, done: boolean, isSearching?: boolean, toolSource?: any) => {
      if (doneSent && done && !chunk) return;
      if (done) doneSent = true;
      originalCallback(chunk, done, isSearching, toolSource);
      if (done) {
        this.currentAbortController = null;
        this.currentReject = null;
      }
    };
    const wrappedReject = (err: Error) => {
      if (this.currentReject === wrappedReject) {
        this.currentReject = null;
        this.currentAbortController = null;
      }
      if (rejectFn) rejectFn(err);
    };
    this.currentReject = wrappedReject;

    if (this.pendingMacroToExecute) {
      const macro = this.pendingMacroToExecute;
      const name = this.pendingMacroName;
      this.pendingMacroToExecute = null;
      this.pendingMacroName = '';
      const outcome = resolvePendingMacroConfirmation({ text, pendingMacro: macro, pendingName: name, callback, routeCallback });
      if (outcome !== 'none') return;
    }

    if (await tryPreRouteWeatherAndLocalCmd({ text, context, settings, reqStart, callback, routeCallback })) {
      return;
    }

    let skipCache = !!settings?.skipCache;
    if (text.startsWith('/nc ') || text.startsWith('!nc ')) {
      skipCache = true;
      text = text.replace(/^(\/nc|!nc)\s+/i, '');
    }

    const { allProviders, exclusiveProvider, activeProviders, quarantinedExclusiveMessage, blockedOfflineMessage } =
      resolveActiveProvidersForRequest({ settings, reqStart, routeCallback });
    if (quarantinedExclusiveMessage) {
      callback(quarantinedExclusiveMessage, true);
      return;
    }
    if (blockedOfflineMessage) {
      callback(blockedOfflineMessage, true);
      return;
    }

    if (activeProviders.length === 0 && (!settings?.useLocalLLM || settings?.localLLMModel !== 'builtin')) {
      reportNoActiveProviders({ allProviders, callback, routeCallback });
      return;
    }

    const isFirstTurn = Array.isArray(context) && (context.length === 0 || (context.length === 1 && context[0]?.role === 'user'));
    const isTimeQuery = /(?:какое|сколько|который|подскажи|скажи)\s+(?:сейчас\s+)?(?:врем[яени]|час|число|дат[ауы])|сегодня\s+(?:число|дата|день)/i.test(text);
    const cacheable = settings?.smartCacheEnabled === true && isFirstTurn && !skipCache && !isTimeQuery;
    const sysPrompt = String(settings?.systemPrompt ?? settings?.customSystemPrompt ?? '');
    const activeModel = resolveActiveModelName(text, settings, activeProviders);

    if (cacheable) {
      const hit = llmCacheService.get(text, activeModel, sysPrompt);
      if (hit) {
        void kvPrefillService.cancelPrefill('cache_hit');
        if (routeCallback) {
          routeCallback({
            modelName: hit.provider, target: 'local', cause: 'Точный кэш',
            step: 'RESPONSE', latency: 0, isCache: true, source: 'cache', provider: hit.provider
          });
        }
        callback(hit.response, true);
        return;
      }
    }

    const aiIntentMacros = getAiIntentMacros();
    if (aiIntentMacros.length > 0 && !isConversationalQuery(text) && activeProviders.length > 0) {
      const bestProvider = activeProviders[0];
      try {
        let matchResult = this.intentCache.get(text) ?? null;
        if (!this.intentCache.has(text)) {
          const timeoutMs = (bestProvider.type === 'local' || bestProvider.model.toLowerCase().includes('builtin')) ? 15000 : 8000;
          matchResult = await classifyIntentWithProvider(bestProvider, text, aiIntentMacros, abortController, timeoutMs);
          this.intentCache.set(text, matchResult);
        }
        if (matchResult !== null && matchResult.index >= 0 && matchResult.index < aiIntentMacros.length) {
          const matchedItem = aiIntentMacros[matchResult.index];
          if (matchResult.mode === 'DIRECT') {
            macroExecutor.execute(matchedItem.macro).catch(e => console.error(`[AI-Routing] Intent macro error: ${sanitizeError(e)}`));
            callback(`Анализ намерений завершен. Запускаю сценарий "${matchedItem.macro.name || 'без названия'}".`, true);
            return;
          }
          this.pendingMacroToExecute = matchedItem.macro;
          this.pendingMacroName = matchedItem.macro.name || 'без названия';
          callback(`похоже, что вы хотите запустить "${this.pendingMacroName}". Разрешите запустить сценарий?`, true);
          return;
        }
      } catch (e) {
        console.warn('AI Intent classification failed:', sanitizeError(e));
      }
    }

    const prefillState = await kvPrefillService.prepareForFinalGeneration(text);
    const prefillTag = prefillState.hadPrefill && prefillState.savedTokens > 0 ? ` [KV-Prefill: +${prefillState.savedTokens}t]` : '';

    const runBuiltin = async (cause: string) => {
      const selectedBuiltinModel = sanitizeBuiltinModelName(settings?.builtinLLMModel);
      console.log(`[AI-Routing] Executing Built-in Local LLM: ${selectedBuiltinModel} (${cause}${prefillTag})`);
      if (routeCallback) routeCallback({ modelName: selectedBuiltinModel, target: 'local', cause: `${cause}${prefillTag}`, step: 'ROUTER', latency: Date.now() - reqStart });
      try {
        let fullResponse = '';
        let firstChunk = false;
        await BuiltInLlmService.getInstance().generate(text, context, selectedBuiltinModel, settings, (chunk, done) => {
          if (abortController.signal.aborted) return;
          fullResponse += chunk;
          const isMissingModelFallback = fullResponse.includes('недоступен') && fullResponse.includes('не установлена');
          if (!firstChunk && chunk) {
            firstChunk = true;
            if (routeCallback) {
              routeCallback(isMissingModelFallback
                ? ({ modelName: 'Система', target: 'local', cause: 'Нет связи (локальная модель не установлена)', step: 'RESPONSE', latency: Date.now() - reqStart, hasError: true } as any)
                : { modelName: selectedBuiltinModel, target: 'local', cause: `${cause}${prefillTag} (Исполнение)`, step: 'RESPONSE', latency: Date.now() - reqStart });
            }
          }
          if (done && routeCallback) {
            routeCallback(isMissingModelFallback
              ? ({ modelName: 'Система', target: 'local', cause: 'Нет связи (локальная модель не установлена)', step: 'TTS', latency: Date.now() - reqStart, hasError: true } as any)
              : { modelName: selectedBuiltinModel, target: 'local', cause: `${cause} (Исполнение)`, step: 'TTS', latency: Date.now() - reqStart });
          }
          if (done && fullResponse.trim() && !isMissingModelFallback) {
            if (cacheable && !abortController.signal.aborted) {
              llmCacheService.set(text, selectedBuiltinModel, sysPrompt, 'Встроенная LLM', fullResponse, Date.now() - reqStart);
            }
            memoryManager.processInteraction(text, fullResponse).catch(e => console.error(`[Memory] Process interaction error: ${sanitizeError(e)}`));
          }
          callback(chunk, done);
        });
        return true;
      } catch (err: any) {
        if (abortController.signal.aborted) return false;
        console.warn('[AI-Routing] Builtin LLM execution failed:', sanitizeError(err));
        if (routeCallback) routeCallback({ modelName: selectedBuiltinModel, target: 'local', cause: 'Builtin недоступен', step: 'ROUTER', latency: Date.now() - reqStart });
        return false;
      }
    };

    if (settings?.useLocalLLM && settings?.localLLMModel === 'builtin' && settings?.localLLMPriority === 'primary') {
      if (await runBuiltin('Локальный режим (Primary)')) return;
    }

    let success = false;
    let lastFailureInfo: ProviderFailureInfo | null = null;
    console.info(`[Router] Active providers: ${activeProviders.map(p => p.name).join(', ')}`);
    console.info(`[Router] Fallback chain: ${activeProviders.map(p => p.name).join(' → ')}`);

    for (const provider of activeProviders) {
      if (providerHealthManager.getHealth(provider.id).inCooldownUntil > Date.now()) {
        if (routeCallback) routeCallback({ modelName: provider.name, target: provider.type, cause: `${provider.name} восстанавливается...`, step: 'ROUTER', latency: Date.now() - reqStart });
        continue;
      }
      try {
        let fullResponse = '';
        let firstChunk = false;
        let hadToolActivity = false;
        if (provider.id === 'temp_builtin_llm') {
          console.log(`[AI-Routing] Using Built-in Local LLM: ${provider.model}`);
          const cause = settings?.localLLMPriority === 'primary' ? 'Основная локальная модель' : 'Локальный режим (Last-Resort)';
          if (routeCallback) routeCallback({ modelName: provider.model, target: 'local', cause, step: 'ROUTER', latency: Date.now() - reqStart });
          await BuiltInLlmService.getInstance().generate(text, context, provider.model, settings, (chunk, done) => {
            if (abortController.signal.aborted) return;
            if (!firstChunk && chunk) { firstChunk = true; if (routeCallback) routeCallback({ modelName: provider.model, target: 'local', cause, step: 'RESPONSE', latency: Date.now() - reqStart }); }
            if (done && routeCallback) routeCallback({ modelName: provider.model, target: 'local', cause, step: 'TTS', latency: Date.now() - reqStart });
            fullResponse += chunk;
            if (done && fullResponse.trim()) {
              if (cacheable && !abortController.signal.aborted) llmCacheService.set(text, provider.model, sysPrompt, 'Встроенная LLM', fullResponse, Date.now() - reqStart);
              memoryManager.processInteraction(text, fullResponse).catch(e => console.error(`[Memory] Process interaction error: ${sanitizeError(e)}`));
            }
            callback(chunk, done);
          });
        } else {
          await executeRequestFallbackChain(provider, text, context, abortController, (chunk, done, isSearching, toolSource) => {
            if (abortController.signal.aborted) return;
            if (isSearching || toolSource) hadToolActivity = true;
            const target = provider.type === 'local' ? 'local' : 'cloud';
            if (!firstChunk && chunk) { firstChunk = true; if (routeCallback) routeCallback({ modelName: provider.model || provider.name, target, cause: `Исполнение через ${provider.name}`, step: 'RESPONSE', latency: Date.now() - reqStart }); }
            if (done && routeCallback) routeCallback({ modelName: provider.model || provider.name, target, cause: `Исполнение через ${provider.name}`, step: 'TTS', latency: Date.now() - reqStart });
            fullResponse += chunk;
            if (done && fullResponse.trim()) {
              if (cacheable && !hadToolActivity && !abortController.signal.aborted) {
                const modelToCache = getOrderedProviderModels(provider, text)[0] || provider.model || provider.name;
                llmCacheService.set(text, modelToCache, sysPrompt, provider.name, fullResponse, Date.now() - reqStart);
              }
              memoryManager.processInteraction(text, fullResponse).catch(e => console.error(`[Memory] Process interaction error: ${sanitizeError(e)}`));
            }
            callback(chunk, done, isSearching, toolSource);
          }, routeCallback, settings);
        }
        if (abortController.signal.aborted) { callback('', true); return; }
        success = true;
        break;
      } catch (e: any) {
        if (abortController.signal.aborted) { callback('', true); return; }
        const { status, reason } = classifyProviderError(e);
        lastFailureInfo = { name: provider.name, status, reason };
        if (emitProviderFailureTelemetry({ provider, status, reason, reqStart, exclusiveProvider, activeProviders, settings, callback, routeCallback })) {
          return;
        }
      }
    }

    if (success) return;
    if (abortController.signal.aborted) { callback('', true); return; }
    if (settings?.useLocalLLM !== false && await runBuiltin('Аварийный fallback: провайдеры недоступны')) return;
    if (abortController.signal.aborted) { callback('', true); return; }
    emitFinalRouterFailure({ lastFailureInfo, callback, routeCallback });
  }
}

export const aiRouter = new AiRouter();
