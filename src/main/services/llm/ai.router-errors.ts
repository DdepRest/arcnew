import { broadcastToast } from '../../ipc/ai.ipc';
import { AiProvider } from './providers/provider.interface';
import { providerHealthManager } from './providers/provider-health';
import type { RouterRouteCallback } from './ai.router-providers';

export interface ProviderFailureInfo {
  name: string;
  status: number | string;
  reason: string;
}

export function classifyProviderError(e: any): { status: number | string; reason: string } {
  const isSocketHangUp = e.code === 'ECONNRESET' || (e.message && e.message.toLowerCase().includes('socket hang up'));
  const status = e.response?.status || (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || isSocketHangUp ? 'Network' : 'ERR');
  let reason = 'Сбой запроса';
  if (isSocketHangUp) reason = 'Прервано соединение';
  else if (status === 429) reason = 'Rate Limit';
  else if (status === 404) reason = 'Модель не найдена';
  else if (status === 401) reason = 'Неверный API ключ';
  else if (status === 402) reason = 'Нет токенов/баланса';
  else if (status === 403) reason = 'Доступ запрещён';
  else if (status === 502) reason = 'Bad Gateway';
  else if (status === 503) reason = 'Service Unavailable';
  else if (status === 504) reason = 'Gateway Timeout';
  else if (status === 'Network') reason = 'Сетевой сбой';
  else if (e.message) reason = e.message.slice(0, 30);
  return { status, reason };
}

export function reportNoActiveProviders(params: {
  allProviders: AiProvider[];
  callback: (chunk: string, done: boolean) => void;
  routeCallback?: RouterRouteCallback;
}): void {
  const { allProviders, callback, routeCallback } = params;
  const quarantined = allProviders.filter(p => p.enabled && providerHealthManager.isQuarantined(p.id));
  if (quarantined.length > 0) {
    const info = quarantined.map(p => {
      const h = providerHealthManager.getHealth(p.id);
      const m = Math.max(1, Math.ceil((h.inQuarantineUntil - Date.now()) / 60000));
      return `${p.name} (${m} мин)`;
    }).join(', ');
    if (routeCallback) routeCallback({ modelName: 'Карантин', target: 'local', cause: `В карантине: ${info}` });
    callback(`Все доступные провайдеры временно заблокированы в карантине: ${info}. Сбросьте карантин в настройках.`, true);
    return;
  }
  if (routeCallback) routeCallback({ modelName: 'Система', target: 'local', cause: 'Нет активных провайдеров' });
  callback('в данный момент ни один нейросетевой провайдер не активен.', true);
}

export function emitProviderFailureTelemetry(params: {
  provider: AiProvider;
  status: number | string;
  reason: string;
  reqStart: number;
  exclusiveProvider?: AiProvider;
  activeProviders: AiProvider[];
  settings: any;
  callback: (chunk: string, done: boolean) => void;
  routeCallback?: RouterRouteCallback;
}): boolean {
  const { provider, status, reason, reqStart, exclusiveProvider, activeProviders, settings, callback, routeCallback } = params;
  const targetType = provider.type === 'local' ? 'local' : 'cloud';
  const emitBadge = () => {
    if (routeCallback) {
      routeCallback({
        modelName: provider.name,
        target: targetType,
        cause: `${provider.name} сбой (${status}: ${reason})`,
        step: 'ROUTER',
        latency: Date.now() - reqStart,
        hasError: true,
        errorBadge: status === 429 ? '429 (60s)' : String(status),
        errorNode: targetType
      } as any);
    }
  };

  if (exclusiveProvider) {
    console.warn(`[Router] Exclusive provider ${provider.name} failed (${status}: ${reason}). Fallback is disabled in exclusive mode.`);
    emitBadge();
    callback(`Провайдер ${provider.name} не ответил (${status}: ${reason}). Эксклюзивный режим активен — переключение на другие шлюзы заблокировано.`, true);
    return true;
  }

  const currentIdx = activeProviders.indexOf(provider);
  const nextProvider = activeProviders[currentIdx + 1];
  const nextTargetName = nextProvider ? nextProvider.name : (settings?.useLocalLLM !== false ? 'Local Built-in' : 'Offline Handler');

  console.warn(`[Router] Provider ${provider.name} failed, switching to next provider`);
  console.warn(`[A.R.C. Multi-Model Router] Provider ${provider.name} failed (HTTP ${status}: ${reason}). Falling back to ${nextTargetName}.`);

  if (!nextProvider && settings?.useLocalLLM === false) {
    broadcastToast(`${provider.name}: ${status} ${reason}`, 'error', 5000);
  }
  emitBadge();
  return false;
}

export function emitFinalRouterFailure(params: {
  lastFailureInfo: ProviderFailureInfo | null;
  callback: (chunk: string, done: boolean) => void;
  routeCallback?: RouterRouteCallback;
}): void {
  const { lastFailureInfo, callback, routeCallback } = params;
  const failureCause = lastFailureInfo ? `${lastFailureInfo.name}: ${lastFailureInfo.status} ${lastFailureInfo.reason}` : 'Нет связи';
  if (routeCallback) routeCallback({ modelName: 'Система', target: 'local', cause: failureCause });

  if (lastFailureInfo?.status === 401) {
    broadcastToast(`${lastFailureInfo.name}: 401 Неверный API ключ`, 'error', 6000);
    callback(`Провайдер ${lastFailureInfo.name} отклонил запрос: неверный API-ключ (код 401). Укажите действующий ключ в Настройках или выберите другой сервис.`, true);
  } else if (lastFailureInfo?.status === 402) {
    broadcastToast(`${lastFailureInfo.name}: Закончились токены или баланс`, 'error', 6000);
    callback(`У провайдера ${lastFailureInfo.name} закончился баланс или квота токенов (код 402).`, true);
  } else if (lastFailureInfo?.status === 429) {
    broadcastToast(`${lastFailureInfo.name}: Превышен лимит запросов`, 'error', 6000);
    callback(`Превышен лимит запросов к ${lastFailureInfo.name} (код 429). Повторите попытку через минуту.`, true);
  } else if (lastFailureInfo?.status === 404) {
    broadcastToast(`${lastFailureInfo.name}: Модель не найдена (404)`, 'error', 6000);
    callback(`Модель у провайдера ${lastFailureInfo.name} не найдена (код 404). Проверьте имя модели в настройках.`, true);
  } else {
    callback('Связь с языковой моделью отсутствует, а встроенная локальная модель не установлена. Проверьте подключение или параметры провайдера.', true);
  }
}
