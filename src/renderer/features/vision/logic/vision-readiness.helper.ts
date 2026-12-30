export type VisionReadinessState = 'checking' | 'ready' | 'missing_key' | 'unavailable' | 'unknown';

export interface VisionReadinessResult {
  state: VisionReadinessState;
  model: string | null;
  error: string | null;
}

export interface VisionReadinessApiLike {
  analyzeVision?: unknown;
  getMultimodalModel?: unknown;
}

export interface VisionReadinessInput {
  hasAnalyzeVision: boolean;
  hasGetMultimodalModel: boolean;
  configResponse: unknown;
  checkFailed?: boolean;
}

export interface VisionReadinessPresentationInput {
  isCameraActive: boolean;
  isAnalyzing: boolean;
  analysisError: string | null;
  analysisResult: string | null;
  analysisModel: string | null;
  readinessState: VisionReadinessState;
}

export interface VisionReadinessPresentation {
  dotClass: string;
  label: string;
}

const UNAVAILABLE_ERROR = 'Канал мультимодального анализа (window.api.analyzeVision) недоступен.';
const MISSING_CONFIG_API_ERROR = 'Не удалось проверить конфигурацию Gemini (window.api.getMultimodalModel недоступен).';
const REQUEST_FAILED_ERROR = 'Не удалось проверить конфигурацию Gemini.';
const MALFORMED_CONFIG_ERROR = 'Некорректный ответ конфигурации Gemini.';
const MISSING_KEY_ERROR = 'Ключ Gemini API не настроен. Укажите ключ в настройках A.R.C.';

export function resolveVisionReadiness(input: VisionReadinessInput): VisionReadinessResult {
  if (!input.hasAnalyzeVision) {
    return { state: 'unavailable', model: null, error: UNAVAILABLE_ERROR };
  }
  if (!input.hasGetMultimodalModel) {
    return { state: 'unknown', model: null, error: MISSING_CONFIG_API_ERROR };
  }
  if (input.checkFailed) {
    return { state: 'unknown', model: null, error: REQUEST_FAILED_ERROR };
  }

  const response = input.configResponse;
  if (typeof response !== 'object' || response === null || Array.isArray(response)) {
    return { state: 'unknown', model: null, error: MALFORMED_CONFIG_ERROR };
  }

  const { model, hasKey } = response as { model?: unknown; hasKey?: unknown };
  if (typeof model !== 'string' || !model.trim() || typeof hasKey !== 'boolean') {
    return { state: 'unknown', model: null, error: MALFORMED_CONFIG_ERROR };
  }

  if (!hasKey) {
    return { state: 'missing_key', model, error: MISSING_KEY_ERROR };
  }

  return { state: 'ready', model, error: null };
}

export async function checkVisionReadiness(
  api?: VisionReadinessApiLike | null
): Promise<VisionReadinessResult> {
  const hasAnalyzeVision = typeof api?.analyzeVision === 'function';
  if (!hasAnalyzeVision) {
    return { state: 'unavailable', model: null, error: UNAVAILABLE_ERROR };
  }

  const getMultimodalModel = api?.getMultimodalModel;
  if (typeof getMultimodalModel !== 'function') {
    return { state: 'unknown', model: null, error: MISSING_CONFIG_API_ERROR };
  }

  try {
    const configResponse = await (getMultimodalModel as () => Promise<unknown>)();
    return resolveVisionReadiness({
      hasAnalyzeVision: typeof api?.analyzeVision === 'function',
      hasGetMultimodalModel: true,
      configResponse
    });
  } catch {
    return resolveVisionReadiness({
      hasAnalyzeVision: typeof api?.analyzeVision === 'function',
      hasGetMultimodalModel: true,
      configResponse: null,
      checkFailed: true
    });
  }
}

export function getVisionReadinessPresentation(
  input: VisionReadinessPresentationInput
): VisionReadinessPresentation {
  if (input.isAnalyzing) {
    return {
      dotClass: 'bg-[var(--status-warn)] animate-pulse',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОБРАБОТКА КАДРА'
    };
  }

  if (input.readinessState === 'checking') {
    return {
      dotClass: 'bg-[var(--status-warn)] animate-pulse',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ПРОВЕРКА КОНФИГУРАЦИИ'
    };
  }
  if (input.readinessState === 'unavailable') {
    return {
      dotClass: 'bg-[var(--status-err)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КАНАЛ НЕДОСТУПЕН'
    };
  }
  if (input.readinessState === 'missing_key') {
    return {
      dotClass: 'bg-[var(--status-warn)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КЛЮЧ GEMINI НЕ НАСТРОЕН'
    };
  }
  if (input.readinessState === 'unknown') {
    return {
      dotClass: 'bg-[var(--status-off)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: СТАТУС НЕИЗВЕСТЕН'
    };
  }

  if (input.analysisError) {
    return {
      dotClass: 'bg-[var(--status-err)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОШИБКА'
    };
  }

  if (input.analysisResult) {
    return {
      dotClass: 'bg-[var(--status-ok)]',
      label: `МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ${input.analysisModel ? ` (${input.analysisModel})` : ''}`
    };
  }

  if (input.isCameraActive) {
    return {
      dotClass: 'bg-[var(--status-ok)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ К ЗАХВАТУ КАДРА'
    };
  }

  return {
    dotClass: 'bg-[var(--status-off)]',
    label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОЖИДАНИЕ КАМЕРЫ'
  };
}
