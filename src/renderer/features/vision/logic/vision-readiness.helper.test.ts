import { describe, it, expect, vi } from 'vitest';
import {
  resolveVisionReadiness,
  checkVisionReadiness,
  getVisionReadinessPresentation,
  type VisionReadinessApiLike,
  type VisionReadinessState
} from './vision-readiness.helper';

describe('ARC-148-T4.2: vision-readiness.helper', () => {
  it('resolves ready only with both callable methods and strictly valid config with hasKey === true', () => {
    expect(
      resolveVisionReadiness({
        hasAnalyzeVision: true,
        hasGetMultimodalModel: true,
        configResponse: { model: 'gemini-2.5-flash', hasKey: true }
      })
    ).toEqual({
      state: 'ready',
      model: 'gemini-2.5-flash',
      error: null
    });
  });

  it('resolves missing_key for valid config with hasKey === false', () => {
    const result = resolveVisionReadiness({
      hasAnalyzeVision: true,
      hasGetMultimodalModel: true,
      configResponse: { model: 'gemini-2.5-flash', hasKey: false }
    });
    expect(result.state).toBe('missing_key');
    expect(result.model).toBe('gemini-2.5-flash');
    expect(result.error).toBeTruthy();
  });

  it('returns unavailable when analyzeVision is missing or non-callable', async () => {
    expect(
      resolveVisionReadiness({
        hasAnalyzeVision: false,
        hasGetMultimodalModel: true,
        configResponse: { model: 'gemini-2.5-flash', hasKey: true }
      }).state
    ).toBe('unavailable');

    const getMultimodalModel = vi.fn();
    expect((await checkVisionReadiness(undefined)).state).toBe('unavailable');
    expect((await checkVisionReadiness({ getMultimodalModel })).state).toBe('unavailable');
    expect((await checkVisionReadiness({ analyzeVision: 'not-a-fn', getMultimodalModel })).state).toBe('unavailable');
    expect(getMultimodalModel).not.toHaveBeenCalled();
  });

  it('returns unknown when getMultimodalModel is missing or non-callable', async () => {
    const analyzeVision = vi.fn();
    expect((await checkVisionReadiness({ analyzeVision })).state).toBe('unknown');
    expect((await checkVisionReadiness({ analyzeVision, getMultimodalModel: 42 })).state).toBe('unknown');
  });

  it('returns unknown when configuration request rejects without leaking an unhandled rejection', async () => {
    const result = await checkVisionReadiness({
      analyzeVision: vi.fn(),
      getMultimodalModel: vi.fn().mockRejectedValue(new Error('IPC down'))
    });
    expect(result.state).toBe('unknown');
    expect(result.model).toBeNull();
    expect(result.error).toBeTruthy();
  });

  it('returns unknown for missing, malformed, non-object, empty-model, and non-boolean hasKey responses', () => {
    for (const invalid of [
      undefined,
      null,
      'gemini-2.5-flash',
      123,
      true,
      [],
      ['gemini-2.5-flash'],
      {},
      { model: '', hasKey: false },
      { model: '   ', hasKey: true },
      { model: 123, hasKey: true },
      { model: null, hasKey: true },
      { model: 'gemini-2.5-flash' },
      { model: 'gemini-2.5-flash', hasKey: undefined },
      { model: 'gemini-2.5-flash', hasKey: null },
      { model: 'gemini-2.5-flash', hasKey: 'true' },
      { model: 'gemini-2.5-flash', hasKey: 'false' },
      { model: 'gemini-2.5-flash', hasKey: 1 },
      { model: 'gemini-2.5-flash', hasKey: 0 },
      { model: 'gemini-2.5-flash', hasKey: {} }
    ]) {
      const result = resolveVisionReadiness({
        hasAnalyzeVision: true,
        hasGetMultimodalModel: true,
        configResponse: invalid
      });
      expect(result.state).toBe('unknown');
      expect(result.model).toBeNull();
    }
  });

  it('returns unavailable if analyzeVision disappears while awaiting getMultimodalModel', async () => {
    const api: VisionReadinessApiLike = {
      analyzeVision: vi.fn(),
      getMultimodalModel: async () => {
        delete api.analyzeVision;
        return { model: 'gemini-2.5-flash', hasKey: true };
      }
    };

    const result = await checkVisionReadiness(api);
    expect(result.state).toBe('unavailable');
    expect(result.model).toBeNull();
  });

  it('enforces exact presentation precedence and prevents analysisError from masking unconfirmed readiness', () => {
    // 1. isAnalyzing wins over everything
    expect(
      getVisionReadinessPresentation({
        isCameraActive: true,
        isAnalyzing: true,
        analysisError: 'err',
        analysisResult: 'res',
        analysisModel: 'gemini-2.5-flash',
        readinessState: 'missing_key'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-warn)] animate-pulse',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОБРАБОТКА КАДРА'
    });

    // 2. Unconfirmed readiness states win over analysisError and analysisResult
    const unconfirmedCases: Array<{ state: VisionReadinessState; dotClass: string; label: string }> = [
      {
        state: 'checking',
        dotClass: 'bg-[var(--status-warn)] animate-pulse',
        label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ПРОВЕРКА КОНФИГУРАЦИИ'
      },
      {
        state: 'unavailable',
        dotClass: 'bg-[var(--status-err)]',
        label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КАНАЛ НЕДОСТУПЕН'
      },
      {
        state: 'missing_key',
        dotClass: 'bg-[var(--status-warn)]',
        label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КЛЮЧ GEMINI НЕ НАСТРОЕН'
      },
      {
        state: 'unknown',
        dotClass: 'bg-[var(--status-off)]',
        label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: СТАТУС НЕИЗВЕСТЕН'
      }
    ];
    for (const c of unconfirmedCases) {
      expect(
        getVisionReadinessPresentation({
          isCameraActive: true,
          isAnalyzing: false,
          analysisError: 'Previous or preflight error',
          analysisResult: 'Previous result',
          analysisModel: 'gemini-2.5-flash',
          readinessState: c.state
        })
      ).toEqual({ dotClass: c.dotClass, label: c.label });
    }

    // 3. analysisError shows generic error only when readinessState === ready
    expect(
      getVisionReadinessPresentation({
        isCameraActive: true,
        isAnalyzing: false,
        analysisError: 'Remote API error',
        analysisResult: 'Previous result',
        analysisModel: 'gemini-2.5-flash',
        readinessState: 'ready'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-err)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОШИБКА'
    });

    // 4. analysisResult when ready and no error
    expect(
      getVisionReadinessPresentation({
        isCameraActive: true,
        isAnalyzing: false,
        analysisError: null,
        analysisResult: 'Result text',
        analysisModel: 'gemini-2.5-flash',
        readinessState: 'ready'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-ok)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ (gemini-2.5-flash)'
    });
    expect(
      getVisionReadinessPresentation({
        isCameraActive: true,
        isAnalyzing: false,
        analysisError: null,
        analysisResult: 'Result text',
        analysisModel: null,
        readinessState: 'ready'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-ok)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ'
    });

    // 5. Ready + camera active vs inactive
    expect(
      getVisionReadinessPresentation({
        isCameraActive: true,
        isAnalyzing: false,
        analysisError: null,
        analysisResult: null,
        analysisModel: null,
        readinessState: 'ready'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-ok)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ К ЗАХВАТУ КАДРА'
    });
    expect(
      getVisionReadinessPresentation({
        isCameraActive: false,
        isAnalyzing: false,
        analysisError: null,
        analysisResult: null,
        analysisModel: null,
        readinessState: 'ready'
      })
    ).toEqual({
      dotClass: 'bg-[var(--status-off)]',
      label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОЖИДАНИЕ КАМЕРЫ'
    });
  });
});
