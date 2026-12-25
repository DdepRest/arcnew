import { describe, it, expect } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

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

    const Harness = (active: boolean) => defineComponent({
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
        return {
          Camera: StubIcon,
          isCameraActive: active,
          isAnalyzing: false,
          analysisError: null,
          analysisResult: null,
          analysisModel: null,
          localizations: {},
          analyzeCurrentFrame: () => {}
        };
      },
      render
    });

    const inactiveHtml = await renderToString(createSSRApp(Harness(false)));
    expect(inactiveHtml).toContain('data-testid="workspace-header"');
    expect(inactiveHtml).toContain('data-exit-testid="vision-exit-to-core"');
    expect(inactiveHtml).toContain('data-padded="false"');
    expect(inactiveHtml).toContain('data-testid="vision-camera-status"');
    expect(inactiveHtml).toContain('data-tone="off"');
    expect(inactiveHtml).toContain('data-pulse="false"');
    expect(inactiveHtml).toContain('КАМЕРА ОТКЛЮЧЕНА');

    const activeHtml = await renderToString(createSSRApp(Harness(true)));
    expect(activeHtml).toContain('data-tone="ok"');
    expect(activeHtml).toContain('data-pulse="true"');
    expect(activeHtml).toContain('КАМЕРА АКТИВНА');
    expect(activeHtml).toContain('data-testid="vision-analyze-frame"');
  });
});
