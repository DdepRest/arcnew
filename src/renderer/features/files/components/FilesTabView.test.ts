import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

describe('ARC-142 P3.4: FilesTabView migrated to shared WorkspaceHeader', () => {
  it('renders WorkspaceHeader with exit testid, currentPath, and preserved actions', async () => {
    const fullPath = path.resolve(__dirname, './FilesTabView.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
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

    const Harness = defineComponent({
      components: {
        ArrowLeft: StubIcon,
        RefreshCw: StubIcon,
        Folder: StubIcon,
        FileIcon: StubIcon,
        Loader2: StubIcon,
        AlertCircle: StubIcon,
        X: StubIcon,
        ArcButton: defineComponent({ setup(_, { slots }) { return () => VueRuntime.h('button', slots.default?.()); } }),
        WorkspaceHeader: defineComponent({
          props: ['title', 'subtitle', 'icon', 'padded', 'exitTestId'],
          setup(props, { slots }) {
            return () => VueRuntime.h('header', {
              'data-testid': 'workspace-header',
              'data-exit-testid': props.exitTestId,
              'data-padded': String(props.padded)
            }, [
              VueRuntime.h('h1', props.title),
              VueRuntime.h('p', props.subtitle),
              slots.actions?.()
            ]);
          }
        })
      },
      setup() {
        return {
          Folder: StubIcon,
          loading: false,
          error: '',
          currentPath: '/workspace',
          files: [{ name: 'notes.md', isDirectory: false, path: '/workspace/notes.md' }],
          selectedFile: null,
          fileContent: '',
          previewLoading: false,
          previewError: '',
          isAtRootBoundary: (raw: string) => {
            const norm = (raw || '').trim().replace(/[\\/]+$/, '');
            return !norm || norm === '.' || norm === '/' || norm === '\\' || /^[a-zA-Z]:$/.test(norm);
          },
          navigateUp: vi.fn(),
          loadDirectory: vi.fn(),
          handleFileClick: vi.fn(),
          closePreview: vi.fn()
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="workspace-header"');
    expect(html).toContain('data-exit-testid="files-exit-to-core"');
    expect(html).toContain('data-padded="false"');
    expect(html).toContain('Файловая система');
    expect(html).toContain('/workspace');
    expect(html).toContain('notes.md');
    expect(html).toContain('title="Вверх"');
    expect(html).toContain('title="Обновить"');
    expect(src).toContain("rawError === 'PATH_NOT_ALLOWED'");
    expect(src).toContain('var(--arc-block-gradient)');
    expect(src).not.toContain('linear-gradient(180deg, #121212 0%, #0D0D0D 100%)');
    expect(src).toContain('/^[a-zA-Z]:$/.test(normalized)');
  });
});
