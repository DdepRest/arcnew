import { describe, it, expect } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

describe('ARC-142 P3.5: MemoryToolbar migrated to shared WorkspaceHeader', () => {
  it('renders WorkspaceHeader with exit testid, memory stats, actions, and search bar', async () => {
    const fullPath = path.resolve(__dirname, './MemoryToolbar.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
    expect(src).toContain(':padded="false"');
    expect(src).toContain('exit-test-id="memory-exit-to-core"');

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
        Plus: StubIcon,
        Download: StubIcon,
        Upload: StubIcon,
        Trash2: StubIcon,
        RefreshCw: StubIcon,
        Search: StubIcon,
        Brain: StubIcon,
        ChevronDown: StubIcon,
        ArcButton: defineComponent({
          setup(_, { slots }) {
            return () => VueRuntime.h('button', [slots.icon?.(), slots.default?.()]);
          }
        }),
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
        })
      },
      setup() {
        return {
          Database: StubIcon,
          translations: { memoryCore: 'Долговременная память' },
          stats: { totalEntries: 42, vectorCount: 21, categories: {}, recentBehaviorCount: 0 },
          vectorPercentage: 50,
          searchQuery: '',
          semanticSearch: false,
          selectedCategory: 'all',
          sortBy: 'newest',
          loading: false,
          categoryFilters: [{ value: 'all', label: 'Все категории' }]
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="workspace-header"');
    expect(html).toContain('data-exit-testid="memory-exit-to-core"');
    expect(html).toContain('data-padded="false"');
    expect(html).toContain('Долговременная память');
    expect(html).toContain('Создать запись');
    expect(html).toContain('42');
    expect(html).toContain('(50%)');
    expect(html).toContain('Точный');
    expect(html).toContain('Семантический');
  });
});
