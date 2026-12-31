import { ToolDefinition, ToolInstance, ToolResult } from '../../../shared/types/tools';
import { WikipediaTool } from './wikipedia.tool';
import { WebSearchTool } from './web-search.tool';
import { MemorySearchTool } from './memory-search.tool';
import { SystemControlTool } from './system-control.tool';
import { TaskManagementTool } from './task-management.tool';
import { GetWeatherTool } from './get-weather.tool';
import { logger } from '../../utils/logger';
import { extractWeatherLocation, validateCityLocation, WEATHER_STOP_WORDS } from './weather-geocoding.util';

const SAFE_TOOL_NAME_RE = /^[a-z0-9_:-]{1,64}$/i;
const ALLOWED_LOG_ACTIONS = new Set([
  'set_volume', 'get_system_info', 'launch_app', 'mouse_click', 'mouse_move', 'mouse_scroll', 'type_text', 'key_press'
]);
const ALLOWED_LOG_PARAM_KEYS = new Set([
  'action', 'volume_level', 'app_name', 'click_type', 'x', 'y', 'text', 'key', 'scroll_direction',
  'query', 'location', 'limit', 'topK', 'title', 'status', 'id', 'isWeatherFallback'
]);

function sanitizeToolIdentifier(rawName: unknown, registeredTools: Map<string, ToolInstance>): string {
  if (typeof rawName !== 'string') return 'unknown_tool';
  const candidate = rawName.trim();
  if (!candidate || /[\x00-\x1f\x7f]/.test(candidate)) return 'unknown_tool';
  if (!SAFE_TOOL_NAME_RE.test(candidate)) return 'unknown_tool';
  return registeredTools.has(candidate) ? candidate : 'unknown_tool';
}

function formatSafeToolLogMeta(safeToolName: string, params: unknown): Record<string, unknown> {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return { toolName: safeToolName, hasParams: false };
  }
  const obj = params as Record<string, unknown>;
  const safeKeys: string[] = [];
  let unknownParamKeyCount = 0;
  for (const key of Object.keys(obj)) {
    if (ALLOWED_LOG_PARAM_KEYS.has(key)) safeKeys.push(key);
    else unknownParamKeyCount++;
  }
  const meta: Record<string, unknown> = { toolName: safeToolName, paramKeys: safeKeys };
  if (unknownParamKeyCount > 0) meta.unknownParamKeyCount = unknownParamKeyCount;
  if (obj.action !== undefined) {
    meta.action = typeof obj.action === 'string' && ALLOWED_LOG_ACTIONS.has(obj.action) ? obj.action : 'unknown_action';
  }
  if (typeof obj.text === 'string') meta.textLength = obj.text.length;
  if (typeof obj.query === 'string') meta.queryLength = obj.query.length;
  return meta;
}

function getSafeErrorCode(err: unknown): string {
  const candidate = err as { code?: unknown; killed?: unknown } | null | undefined;
  if (candidate?.code === 'ETIMEDOUT' || candidate?.killed === true) return 'EXECUTION_TIMEOUT';
  if (candidate?.code === 'ENOENT') return 'EXECUTABLE_NOT_FOUND';
  if (candidate?.code === 'EACCES' || candidate?.code === 'EPERM') return 'OS_PERMISSION_DENIED';
  return 'TOOL_EXECUTION_FAILED';
}

export class ToolDispatcher {
  private static instance: ToolDispatcher;
  private tools: Map<string, ToolInstance> = new Map();

  private constructor() {
    // 1. Wikipedia first (encyclopedic priority)
    this.registerTool(new WikipediaTool());
    // 2. Web search second (current events/news)
    this.registerTool(new WebSearchTool());
    // 3. Memory search
    this.registerTool(new MemorySearchTool());
    // 4. System & Task management
    this.registerTool(new SystemControlTool());
    this.registerTool(new TaskManagementTool());
    // 5. Weather tool
    this.registerTool(new GetWeatherTool());
  }

  public static getInstance(): ToolDispatcher {
    if (!ToolDispatcher.instance) {
      ToolDispatcher.instance = new ToolDispatcher();
    }
    return ToolDispatcher.instance;
  }

  registerTool(tool: ToolInstance) {
    this.tools.set(tool.definition.name, tool);
  }

  getToolDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map(t => t.definition);
  }

  async executeTool(name: string, params: any): Promise<ToolResult> {
    const normalizedName = name === 'memory_search' ? 'memory:search' : name;
    const safeName = sanitizeToolIdentifier(normalizedName, this.tools);
    console.log('[ToolDispatcher] EXECUTE TOOL TRIGGERED:', formatSafeToolLogMeta(safeName, params));

    const tool = safeName !== 'unknown_tool' ? this.tools.get(safeName) : undefined;
    if (!tool) {
      console.error('[ToolDispatcher] ERROR: Tool not found:', { toolName: safeName });
      return { success: false, error: 'TOOL_NOT_FOUND', toolName: safeName };
    }

    // BLOCK 4: Weather Intercept in ToolDispatcher (when LLM calls web_search for weather)
    if (normalizedName === 'web_search' && !params?.isWeatherFallback && this.detectWeatherIntent(params?.query || '')) {
      const locationCandidate = this.extractLocation(params?.query || '');
      if (locationCandidate) {
        const validation = await validateCityLocation(locationCandidate);
        if (validation.valid && validation.normalizedName) {
          const location = validation.normalizedName;
          const weatherTool = this.tools.get('get_weather');
          if (weatherTool) {
            try {
              const weatherRes = await weatherTool.execute({ location });
              if (weatherRes && weatherRes.success && weatherRes.data) {
                return weatherRes;
              }
            } catch (_) {}
          }
        }
      }
      console.warn(`[ToolDispatcher] Weather API unavailable or city invalid, executing web_search with warning`);
      try {
        const fallbackRes = await tool.execute(params);
        if (fallbackRes.data && typeof fallbackRes.data === 'object') {
          fallbackRes.data.staleWarning = 'Внимание: данные могут быть несвежими.';
          fallbackRes.data.source = 'weather_fallback';
        }
        return fallbackRes;
      } catch (fbErr: unknown) {
        console.error('[ToolDispatcher] Weather fallback error:', { toolName: 'web_search', errorCode: getSafeErrorCode(fbErr) });
        return { success: false, error: getSafeErrorCode(fbErr), toolName: 'web_search' };
      }
    }

    // BLOCK 3: Fallback logic for Wikipedia
    if (normalizedName === 'wikipedia') {
      try {
        console.log(`[ToolDispatcher] Calling wikipedia tool.execute...`);
        const result = await tool.execute(params);
        console.log(`[ToolDispatcher] Wikipedia result success: ${result.success}`);
        
        const isEmpty = !result.data || 
          (Array.isArray(result.data) && result.data.length === 0) || 
          result.data === 'No articles found.';

        if (!result.success || isEmpty) {
          console.log('[Search] Wikipedia returned 0 results, falling back to web_search', formatSafeToolLogMeta('wikipedia', params));
          const webSearchTool = this.tools.get('web_search');
          if (webSearchTool) {
            console.log(`[ToolDispatcher] Executing web_search fallback...`);
            const fallbackRes = await webSearchTool.execute(params);
            console.log(`[ToolDispatcher] Fallback web_search result:`, fallbackRes.success);
            if (fallbackRes.data && typeof fallbackRes.data === 'object') {
              fallbackRes.data.source = 'web_search_fallback';
            }
            return fallbackRes;
          }
        }
        return result;
      } catch (error: unknown) {
        console.error('[ToolDispatcher] [Search] Wikipedia error, falling back to web_search:', {
          ...formatSafeToolLogMeta('wikipedia', params),
          errorCode: getSafeErrorCode(error)
        });
        const webSearchTool = this.tools.get('web_search');
        if (webSearchTool) {
          try {
            console.log(`[ToolDispatcher] Executing web_search fallback after exception...`);
            const fallbackRes = await webSearchTool.execute(params);
            if (fallbackRes.data && typeof fallbackRes.data === 'object') {
              fallbackRes.data.source = 'web_search_fallback';
            }
            return fallbackRes;
          } catch (fbErr: unknown) {
            console.error('[ToolDispatcher] Fallback web_search error:', {
              toolName: 'web_search',
              errorCode: getSafeErrorCode(fbErr)
            });
            return { success: false, error: getSafeErrorCode(fbErr), toolName: 'web_search' };
          }
        }
        return { success: false, error: getSafeErrorCode(error), toolName: safeName };
      }
    }

    try {
      console.log('[ToolDispatcher] Calling tool.execute:', formatSafeToolLogMeta(safeName, params));
      const result = await tool.execute(params);
      console.log('[ToolDispatcher] Tool result:', { toolName: safeName, success: Boolean(result.success) });
      return result;
    } catch (e: unknown) {
      console.error('[ToolDispatcher] Tool execution error:', {
        ...formatSafeToolLogMeta(safeName, params),
        errorCode: getSafeErrorCode(e)
      });
      return { success: false, error: getSafeErrorCode(e), toolName: safeName };
    }
  }

  detectWeatherIntent(text: string): boolean {
    if (!text || typeof text !== 'string') return false;
    const lower = text.toLowerCase().trim();
    if (/(?:^|\s)(?:погода|погоду|погоде|погодой|прогноз\s+погоды)(?:$|\s|[.,?!])/i.test(lower)) {
      return true;
    }
    const weatherPhenomena = /(?:дожд[ьяеи]|снег[ае]?|снегопад|осадк[а-я]*|ветер|ветра|температур[а-я]*|градус[а-я]*|пасмурно|ясно|солнечно|холодно|жарко)/i.test(lower);
    const weatherContext = /(?:сегодня|завтра|сейчас|на\s+улице|в\s+[а-яА-Яa-zA-Z-]+|днем|вечером|утром|ночью|будет\s+ли|какая|сколько|ожидает)/i.test(lower);
    return weatherPhenomena && weatherContext;
  }

  extractLocation(text: string, defaultCity: string = 'Москва'): string | null {
    return extractWeatherLocation(text, defaultCity);
  }

  async getPreRoutedWeatherLocation(
    text: string,
    settings?: any
  ): Promise<string | null> {
    if (!this.detectWeatherIntent(text)) {
      return null;
    }

    const defaultCity = settings?.weather?.defaultCity || settings?.defaultCity || 'Москва';
    const locationCandidate = this.extractLocation(text, defaultCity);
    if (!locationCandidate) {
      return null;
    }

    const validation = await validateCityLocation(locationCandidate);
    if (!validation.valid || !validation.normalizedName) {
      return null;
    }

    const location = validation.normalizedName;

    console.log('[ToolDispatcher] PRE-ROUTED: get_weather');

    return location;
  }

  formatWeatherHuman(data: any): string {
    if (!data) return 'Данные о погоде недоступны.';
    const loc = data.location || 'городе';
    const temp = Math.round(data.temperature);
    const feels = Math.round(data.feels_like);
    const tempSign = temp > 0 ? `+${temp}` : `${temp}`;
    const feelsSign = feels > 0 ? `+${feels}` : `${feels}`;

    const parts: string[] = [];
    const locPrefix = /^(?:город|г\.)\s+/i.test(loc) ? '' : 'городе ';
    parts.push(`В ${locPrefix}${loc} сейчас ${tempSign}°C (ощущается как ${feelsSign}°C).`);

    if (data.precipitation !== undefined && data.precipitation > 0) {
      parts.push(`Осадки: ${data.precipitation} мм.`);
    } else {
      parts.push('Без существенных осадков.');
    }

    if (data.wind_speed !== undefined) {
      parts.push(`Ветер ${data.wind_direction || ''} ${Math.round(data.wind_speed)} км/ч.`);
    }

    if (data.humidity !== undefined) {
      parts.push(`Влажность ${Math.round(data.humidity)}%.`);
    }

    if (data.pressure !== undefined) {
      const mmPressure = Math.round(data.pressure * 0.750062);
      parts.push(`Давление ${mmPressure} мм рт. ст.`);
    }

    return parts.join(' ');
  }

  formatResult(data: any): string {
    if (!data) return '';
    if (typeof data === 'string') return data;

    let prefix = '';
    if (data.staleWarning) {
      prefix = `${data.staleWarning}\n\n`;
    }

    if (data.formatted && typeof data.formatted === 'string') {
      return prefix + data.formatted;
    }

    if (data.message && typeof data.message === 'string') {
      return prefix + data.message;
    }

    // Format Weather result
    if (data.location && data.temperature !== undefined) {
      return prefix + this.formatWeatherHuman(data);
    }
    
    // Format Wikipedia articles list
    if (Array.isArray(data) && data.length > 0 && data[0].extract) {
      return prefix + data.map((item: any, idx: number) => 
        `[Статья ${idx + 1}: ${item.title}]\n${item.extract}\nСсылка: ${item.url || ''}`
      ).join('\n\n');
    }

    // Format Web search results
    if (data.results && Array.isArray(data.results)) {
      return prefix + data.results.map((item: any, idx: number) => 
        `[Результат ${idx + 1}: ${item.title}]\n${item.snippet}\nСсылка: ${item.url || ''}`
      ).join('\n\n');
    }

    return prefix + JSON.stringify(data);
  }

  async dispatch(name: string, params: any): Promise<string> {
    const res = await this.executeTool(name, params);
    if (res && res.data) {
      return this.formatResult(res.data);
    }
    if (res && res.error) return `Error: ${res.error}`;
    return JSON.stringify(res);
  }
}

