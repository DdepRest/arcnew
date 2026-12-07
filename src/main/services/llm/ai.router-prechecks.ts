import { LocalClassifier } from '../local-classifier';
import { macroExecutor } from '../MacroExecutor';
import { ToolDispatcher } from '../tools/tool-dispatcher';
import { sanitizeError } from '../../../shared/utils/log-sanitizer';
import { kvPrefillService } from './kv-prefill.service';
import type { RouterRouteCallback } from './ai.router-providers';

export function sanitizeRouterContext(context: any[], systemDirective: string): void {
  if (!Array.isArray(context)) return;
  const errorPatterns = /облачный сервис.*недоступен|локальная модель.*не установлена|связь с языковой моделью отсутствует|провайдер.*отклонил запрос|временно заблокированы в карантине|ни один нейросетевой провайдер не активен|ошибка выполнения директивы/i;
  for (let i = context.length - 1; i >= 0; i--) {
    const msg = context[i];
    if (msg?.role === 'assistant' && typeof msg.content === 'string' && errorPatterns.test(msg.content)) {
      context.splice(i, 1);
    }
  }
  context.unshift({ role: 'system', content: systemDirective });
}

export async function tryPreRouteWeatherAndLocalCmd(params: {
  text: string;
  context: any[];
  settings: any;
  reqStart: number;
  callback: (chunk: string, done: boolean) => void;
  routeCallback?: RouterRouteCallback;
}): Promise<boolean> {
  const { text, context, settings, reqStart, callback, routeCallback } = params;
  const localCmd = await LocalClassifier.classify(text, settings);
  if (localCmd) {
    void kvPrefillService.cancelPrefill('local_command');
    if (routeCallback) {
      routeCallback({
        modelName: 'Локальный классификатор',
        target: 'local',
        cause: 'Прямое совпадение локального классификатора команд',
        step: 'TOOL_API',
        latency: Date.now() - reqStart
      });
    }
    callback(localCmd, true);
    return true;
  }

  const toolDispatcher = ToolDispatcher.getInstance();
  const extractedCity = await toolDispatcher.getPreRoutedWeatherLocation(text, settings);
  if (extractedCity) {
    if (routeCallback) {
      routeCallback({
        modelName: 'Open-Meteo Weather API',
        target: 'local',
        cause: 'Предварительная маршрутизация прогноза погоды',
        step: 'TOOL_API',
        latency: Date.now() - reqStart
      });
    }
    const toolRes = await toolDispatcher.executeTool('get_weather', { location: extractedCity });
    console.log(`[ToolDispatcher] get_weather result success: ${toolRes.success}`);
    if (toolRes.success && toolRes.data) {
      const toolCallId = `call_weather_${Date.now()}`;
      const summary = (toolRes.data as any)?.summary || '';
      context.push({
        role: 'assistant',
        content: '',
        tool_calls: [{ id: toolCallId, type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ location: extractedCity }) } }]
      });
      context.push({ role: 'tool', tool_call_id: toolCallId, name: 'get_weather', content: JSON.stringify(toolRes.data) });
      context.push({
        role: 'system',
        content: `ИНСТРУКЦИЯ ПО ПОГОДЕ: Актуальный прогноз погоды для "${extractedCity}" уже успешно получен: ${summary || JSON.stringify(toolRes.data)}. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО повторно вызывать инструмент get_weather или web_search. Ответь пользователю сразу естественным языком, используя эти готовые данные.`
      });
    } else {
      context.push({
        role: 'system',
        content: `Система: Не удалось получить погоду для ${extractedCity}. Причина: ${toolRes.error || 'неизвестна'}`
      });
    }
  }
  return false;
}

export function resolvePendingMacroConfirmation(params: {
  text: string;
  pendingMacro: any;
  pendingName: string;
  callback: (chunk: string, done: boolean) => void;
  routeCallback?: RouterRouteCallback;
}): 'executed' | 'cancelled' | 'none' {
  const { text, pendingMacro, pendingName, callback, routeCallback } = params;
  const cleanText = text.trim().toLowerCase();
  const isAffirmation = /^(да|давай|запускай|конечно|хочу|ок|хорошо|подтверждаю|yes|go|ok)( |,|\.|\!|$)/i.test(cleanText);
  const isNegation = /^(нет|не надо|отмена|не запускай|не хочу|no|stop|cancel)( |,|\.|\!|$)/i.test(cleanText);

  if (isAffirmation) {
    void kvPrefillService.cancelPrefill('macro_affirmation');
    macroExecutor.execute(pendingMacro).catch(e => console.error(`[AI-Service] Macro execution error: ${sanitizeError(e)}`));
    if (routeCallback) {
      routeCallback({ modelName: 'Локальный триггер', target: 'local', cause: 'Подтверждение исполнения сценария макроса' });
    }
    callback(`Конечно. Запускаю сценарий "${pendingName}".`, true);
    return 'executed';
  }
  if (isNegation) {
    void kvPrefillService.cancelPrefill('macro_negation');
    if (routeCallback) {
      routeCallback({ modelName: 'Локальный триггер', target: 'local', cause: 'Отмена запуска сценария макроса' });
    }
    callback(`Понял вас. Отменяю запуск сценария. Чем ещё я могу помочь вам?`, true);
    return 'cancelled';
  }
  return 'none';
}
