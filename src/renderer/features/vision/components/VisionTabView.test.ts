import { describe, it, expect } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import {
  getVisionReadinessPresentation,
  type VisionReadinessState
} from '../logic/vision-readiness.helper';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

describe('ARC-142 P3.6: VisionTabView migrated to WorkspaceHeader and WorkspaceStatusPill', () => {
  it('renders WorkspaceHeader and WorkspaceStatusPill with preserved exit testid and active/inactive camera status', async () => {
    const fullPath = path.resolve(__dirname, './VisionTabView.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
    expect(src).toContain('<WorkspaceStatusPill');
    expect(src).toContain(':padded="false"');
    expect(src).not.toContain('<header');

    const { descriptor } = parseSfc(src, { filename: fullPath });
    const compiled = compileTemplate({
      source: descriptor.template!.content,
      filename: fullPath,
      id: fullPath,
      compilerOptions: {
        mode: 'function',
        isTS: true,
        expressionPlugins: ['typescript']
      }
    });
    expect(compiled.errors).toEqual([]);
    const transpiled = ts.transpileModule(compiled.code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.None
      }
    });
    const render = new Function('Vue', transpiled.outputText)(VueRuntime);

    interface HarnessOptions {
      active: boolean;
      readinessState?: VisionReadinessState;
      isAnalyzing?: boolean;
      analysisError?: string | null;
      analysisResult?: string | null;
      analysisModel?: string | null;
    }

    const Harness = (opts: HarnessOptions) => defineComponent({
      components: {
        Camera: StubIcon,
        WorkspaceHeader: defineComponent({
          props: ['title', 'subtitle', 'icon', 'padded', 'exitTestId'],
          setup(props, { slots }) {
            return () => VueRuntime.h('header', {
              'data-testid': 'workspace-header',
              'data-exit-testid': props.exitTestId,
              'data-padded': String(props.padded)
            }, [
              VueRuntime.h('h1', props.title),
              slots.actions?.()
            ]);
          }
        }),
        WorkspaceStatusPill: defineComponent({
          props: ['label', 'tone', 'pulse', 'testId'],
          setup(props) {
            return () => VueRuntime.h('span', {
              'data-testid': props.testId,
              'data-tone': props.tone,
              'data-pulse': String(Boolean(props.pulse))
            }, props.label);
          }
        })
      },
      setup() {
        const readinessState = opts.readinessState ?? 'ready';
        const isAnalyzing = opts.isAnalyzing ?? false;
        const analysisError = opts.analysisError ?? null;
        const analysisResult = opts.analysisResult ?? null;
        const analysisModel = opts.analysisModel ?? null;
        return {
          Camera: StubIcon,
          isCameraActive: opts.active,
          isAnalyzing,
          analysisError,
          analysisResult,
          analysisModel,
          readinessState,
          readinessPresentation: getVisionReadinessPresentation({
            isCameraActive: opts.active,
            isAnalyzing,
            analysisError,
            analysisResult,
            analysisModel,
            readinessState
          }),
          localizations: {},
          analyzeCurrentFrame: () => {},
          refreshVisionReadiness: () => {}
        };
      },
      render
    });

    const extractButtonTag = (html: string, testId: string): string => {
      const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
      return match ? match[0] : '';
    };
    const hasDisabledAttr = (tag: string): boolean => /\sdisabled(?:=""|(?=\s|>))/.test(tag);

    const inactiveHtml = await renderToString(createSSRApp(Harness({ active: false, readinessState: 'ready' })));
    expect(inactiveHtml).toContain('data-testid="workspace-header"');
    expect(inactiveHtml).toContain('data-exit-testid="vision-exit-to-core"');
    expect(inactiveHtml).toContain('data-padded="false"');
    expect(inactiveHtml).toContain('data-testid="vision-camera-status"');
    expect(inactiveHtml).toContain('data-tone="off"');
    expect(inactiveHtml).toContain('data-pulse="false"');
    expect(inactiveHtml).toContain('КАМЕРА ОТКЛЮЧЕНА');
    expect(inactiveHtml).toContain('МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ОЖИДАНИЕ КАМЕРЫ');
    expect(inactiveHtml).not.toContain('ГОТОВ К ЗАХВАТУ КАДРА');
    expect(inactiveHtml).not.toContain('data-testid="vision-retry-readiness"');

    const activeReadyHtml = await renderToString(createSSRApp(Harness({ active: true, readinessState: 'ready' })));
    expect(activeReadyHtml).toContain('data-tone="ok"');
    expect(activeReadyHtml).toContain('data-pulse="true"');
    expect(activeReadyHtml).toContain('КАМЕРА АКТИВНА');
    expect(activeReadyHtml).toContain('МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ГОТОВ К ЗАХВАТУ КАДРА');
    expect(activeReadyHtml).not.toContain('data-testid="vision-retry-readiness"');
    const readyAnalyzeTag = extractButtonTag(activeReadyHtml, 'vision-analyze-frame');
    expect(readyAnalyzeTag).not.toBe('');
    expect(hasDisabledAttr(readyAnalyzeTag)).toBe(false);

    // All unconfirmed readiness states disable analyze and never claim ready-to-capture
    const unconfirmedCases: Array<{ state: VisionReadinessState; label: string; expectRetry: boolean }> = [
      { state: 'checking', label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: ПРОВЕРКА КОНФИГУРАЦИИ', expectRetry: false },
      { state: 'missing_key', label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КЛЮЧ GEMINI НЕ НАСТРОЕН', expectRetry: true },
      { state: 'unavailable', label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: КАНАЛ НЕДОСТУПЕН', expectRetry: true },
      { state: 'unknown', label: 'МОДУЛЬ МУЛЬТИМОДАЛЬНОГО АНАЛИЗА: СТАТУС НЕИЗВЕСТЕН', expectRetry: true }
    ];
    for (const testCase of unconfirmedCases) {
      const html = await renderToString(createSSRApp(Harness({ active: true, readinessState: testCase.state })));
      expect(html).toContain('КАМЕРА АКТИВНА');
      expect(html).toContain('data-tone="ok"');
      expect(html).toContain(testCase.label);
      expect(html).not.toContain('ГОТОВ К ЗАХВАТУ КАДРА');
      expect(hasDisabledAttr(extractButtonTag(html, 'vision-analyze-frame'))).toBe(true);
      if (testCase.expectRetry) {
        const retryTag = extractButtonTag(html, 'vision-retry-readiness');
        expect(retryTag).not.toBe('');
        expect(hasDisabledAttr(retryTag)).toBe(false);
        expect(html).toContain('ПОВТОРИТЬ ПРОВЕРКУ');
      } else {
        expect(html).not.toContain('data-testid="vision-retry-readiness"');
      }
    }

    // Retry also remains available when camera is inactive
    const inactiveMissingKeyHtml = await renderToString(createSSRApp(Harness({ active: false, readinessState: 'missing_key' })));
    expect(inactiveMissingKeyHtml).toContain('КАМЕРА ОТКЛЮЧЕНА');
    expect(inactiveMissingKeyHtml).toContain('КЛЮЧ GEMINI НЕ НАСТРОЕН');
    expect(inactiveMissingKeyHtml).toContain('data-testid="vision-retry-readiness"');

    // Analyzing disables analyze button and hides retry
    const analyzingHtml = await renderToString(createSSRApp(Harness({ active: true, readinessState: 'ready', isAnalyzing: true })));
    expect(analyzingHtml).toContain('ОБРАБОТКА КАДРА');
    expect(hasDisabledAttr(extractButtonTag(analyzingHtml, 'vision-analyze-frame'))).toBe(true);
    expect(analyzingHtml).not.toContain('data-testid="vision-retry-readiness"');

    // analysisError remains visible even while readiness line reports missing_key
    const missingKeyWithErrorHtml = await renderToString(
      createSSRApp(Harness({ active: true, readinessState: 'missing_key', analysisError: 'Ключ Gemini API не настроен.' }))
    );
    expect(missingKeyWithErrorHtml).toContain('КЛЮЧ GEMINI НЕ НАСТРОЕН');
    expect(missingKeyWithErrorHtml).not.toContain('АНАЛИЗА: ОШИБКА');
    expect(missingKeyWithErrorHtml).toContain('data-testid="vision-analysis-error"');
    expect(missingKeyWithErrorHtml).toContain('Ключ Gemini API не настроен.');

    // Existing analysisResult remains visible if readiness later changes to unknown
    const unknownWithResultHtml = await renderToString(
      createSSRApp(Harness({ active: true, readinessState: 'unknown', analysisResult: 'Сохранённый результат анализа', analysisModel: 'gemini-2.5-flash' }))
    );
    expect(unknownWithResultHtml).toContain('СТАТУС НЕИЗВЕСТЕН');
    expect(unknownWithResultHtml).not.toContain('АНАЛИЗА: ГОТОВ');
    expect(unknownWithResultHtml).toContain('data-testid="vision-analysis-result"');
    expect(unknownWithResultHtml).toContain('Сохранённый результат анализа');
  });
});
