import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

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

    const Harness = (processing: boolean) => defineComponent({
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
          isProcessing: processing,
          selectedFile: null,
          dragOver: false,
          audioUrl: null,
          audioDurationFormatted: '00:00',
          playerCurrentTime: 0,
          playerDuration: 0,
          models: [],
          selectedModelId: '',
          modelDownloadedMap: {},
          isDownloading: false,
          downloadPercentage: 0,
          activeDownloadFile: '',
          isCloudSelected: false,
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

    const readyHtml = await renderToString(createSSRApp(Harness(false)));
    expect(readyHtml).toContain('data-testid="workspace-header"');
    expect(readyHtml).toContain('data-exit-testid="transcription-exit-to-core"');
    expect(readyHtml).toContain('Анализ медиа и транскрибация');
    expect(readyHtml).toContain('RTX 4090');
    expect(readyHtml).toContain('data-testid="transcription-core-status"');
    expect(readyHtml).toContain('data-tone="ok"');
    expect(readyHtml).toContain('data-pulse="false"');
    expect(readyHtml).toContain('ГОТОВ К РАБОТЕ');

    const busyHtml = await renderToString(createSSRApp(Harness(true)));
    expect(busyHtml).toContain('data-tone="warn"');
    expect(busyHtml).toContain('data-pulse="true"');
    expect(busyHtml).toContain('ОБРАБОТКА ПОТОКА');
  });
});
