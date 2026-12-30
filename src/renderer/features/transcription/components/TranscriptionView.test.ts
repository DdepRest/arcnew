import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import {
  resolveTranscriptionReadinessStatus,
  type TranscriptionReadinessInput
} from '../logic/transcription-pure.helper';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });
const StubPanel = defineComponent({ render: () => VueRuntime.h('div') });

describe('ARC-142 P3.7: TranscriptionView migrated to WorkspaceHeader and WorkspaceStatusPill', () => {
  it('renders WorkspaceHeader and WorkspaceStatusPill without sub-12px fonts and preserves device and status states', async () => {
    const fullPath = path.resolve(__dirname, './TranscriptionView.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
    expect(src).toContain('<WorkspaceStatusPill');
    expect(src).not.toContain('text-[11px]');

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

    const Harness = (input: TranscriptionReadinessInput) => defineComponent({
      components: {
        Cpu: StubIcon,
        TranscriptionSourcePanel: StubPanel,
        TranscriptionTimelinePanel: StubPanel,
        WorkspaceHeader: defineComponent({
          props: ['title', 'subtitle', 'icon', 'exitTestId'],
          setup(props, { slots }) {
            return () => VueRuntime.h('header', {
              'data-testid': 'workspace-header',
              'data-exit-testid': props.exitTestId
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
        return {
          FileAudio: StubIcon,
          selectedDevice: 'cuda',
          gpuName: 'RTX 4090',
          isProcessing: input.isProcessing,
          coreStatus: resolveTranscriptionReadinessStatus(input),
          selectedFile: null,
          dragOver: false,
          audioUrl: null,
          audioDurationFormatted: '00:00',
          playerCurrentTime: 0,
          playerDuration: 0,
          models: [],
          selectedModelId: input.isCloudSelected ? 'gemini-2.5-flash' : 'Xenova/whisper-small',
          modelDownloadedMap: {},
          localModelStatusMap: {},
          multimodalConfigStatus: input.multimodalConfigStatus,
          isDownloading: input.isDownloading,
          downloadPercentage: 0,
          activeDownloadFile: '',
          isCloudSelected: input.isCloudSelected,
          deviceInfo: null,
          gpuWarningActive: false,
          gpuWarningMessage: '',
          timeEstimate: '',
          processStepText: '',
          showDebug: false,
          debugLogs: [],
          formatBytes: vi.fn(),
          formatTime: vi.fn(),
          handleDrop: vi.fn(),
          handleFileSelected: vi.fn(),
          clearFile: vi.fn(),
          selectModel: vi.fn(),
          downloadLocalModel: vi.fn(),
          setDevice: vi.fn(),
          startTranscription: vi.fn(),
          onPlayerTimeUpdate: vi.fn(),
          onPlayerLoadedMetadata: vi.fn(),
          audioElement: null,
          fileInput: null,
          transcriptSegments: [],
          filteredSegments: [],
          transcriptSearch: '',
          transcriptText: '',
          wordCount: 0,
          processStep: 0,
          elapsedTimerFormatted: '00:00',
          remainingTimer: 0,
          remainingTimerFormatted: '00:00',
          errorMessage: '',
          isPlayingSegment: false,
          downloadAsTxt: vi.fn(),
          cancelActiveTranscription: vi.fn(),
          seekPlayerTo: vi.fn()
        };
      },
      render
    });

    const cases: Array<{ input: TranscriptionReadinessInput; label: string; tone: string; pulse: string }> = [
      { input: { isDownloading: true, isProcessing: true, isCloudSelected: false, localModelStatus: 'missing', multimodalConfigStatus: 'unknown' }, label: 'ЗАГРУЗКА МОДЕЛИ', tone: 'warn', pulse: 'true' },
      { input: { isDownloading: false, isProcessing: true, isCloudSelected: true, localModelStatus: 'downloaded', multimodalConfigStatus: 'ready' }, label: 'ОБРАБОТКА ПОТОКА', tone: 'warn', pulse: 'true' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'checking', multimodalConfigStatus: 'ready' }, label: 'ПРОВЕРКА МОДЕЛИ', tone: 'warn', pulse: 'true' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'missing', multimodalConfigStatus: 'ready' }, label: 'МОДЕЛЬ НЕ СКАЧАНА', tone: 'warn', pulse: 'false' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'unknown', multimodalConfigStatus: 'ready' }, label: 'СТАТУС МОДЕЛИ НЕИЗВЕСТЕН', tone: 'off', pulse: 'false' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'downloaded', multimodalConfigStatus: 'missing_key' }, label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: 'false' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: 'downloaded', multimodalConfigStatus: 'checking' }, label: 'ПРОВЕРКА ДОСТУПНОСТИ', tone: 'warn', pulse: 'true' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: 'downloaded', multimodalConfigStatus: 'missing_key' }, label: 'API-КЛЮЧ НЕДОСТУПЕН', tone: 'err', pulse: 'false' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: 'downloaded', multimodalConfigStatus: 'unknown' }, label: 'СТАТУС НЕИЗВЕСТЕН', tone: 'off', pulse: 'false' },
      { input: { isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: 'missing', multimodalConfigStatus: 'ready' }, label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: 'false' }
    ];

    for (const testCase of cases) {
      const html = await renderToString(createSSRApp(Harness(testCase.input)));
      expect(html).toContain('data-testid="workspace-header"');
      expect(html).toContain('data-exit-testid="transcription-exit-to-core"');
      expect(html).toContain('Анализ медиа и транскрибация');
      expect(html).toContain('RTX 4090');
      expect(html).toContain('data-testid="transcription-core-status"');
      expect(html).toContain(`data-tone="${testCase.tone}"`);
      expect(html).toContain(`data-pulse="${testCase.pulse}"`);
      expect(html).toContain(testCase.label);
    }
  });
});
