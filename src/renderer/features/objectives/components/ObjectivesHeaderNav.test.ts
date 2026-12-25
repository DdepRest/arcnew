import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

describe('ARC-142 P3.3: ObjectivesHeaderNav migrated to shared workspace primitives', () => {
  it('renders WorkspaceHeader and WorkspaceTabStrip with preserved exit testid, tabs, and draft indicator dot', async () => {
    const fullPath = path.resolve(__dirname, './ObjectivesHeaderNav.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
    expect(src).toContain('<WorkspaceTabStrip');
    expect(src).toContain(':padded="false"');
    expect(src).not.toContain('role="tablist"');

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
              slots.actions?.(),
              slots.tabs?.()
            ]);
          }
        }),
        WorkspaceTabStrip: defineComponent({
          props: ['tabs', 'modelValue', 'ariaLabel', 'idPrefix'],
          setup(props) {
            return () => VueRuntime.h('div', { role: 'tablist', 'aria-label': props.ariaLabel },
              (props.tabs || []).map((t: any) => VueRuntime.h('button', {
                role: 'tab',
                'aria-selected': String(props.modelValue === t.id),
                'data-dot-class': t.dotClass || ''
              }, t.label))
            );
          }
        })
      },
      setup() {
        return {
          Target: StubIcon,
          activeSection: 'goals',
          showCreateForm: false,
          sectionTabs: [
            { id: 'goals', label: 'ЦЕЛИ И РЕЗУЛЬТАТЫ' },
            { id: 'topology', label: 'КАРТА ТРАЕКТОРИЙ', dotClass: 'bg-[var(--status-warn)] animate-pulse' },
            { id: 'diagnostics', label: 'СИСТЕМНЫЙ АНАЛИЗ' }
          ],
          emit: vi.fn(),
          onSectionChange: vi.fn()
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="workspace-header"');
    expect(html).toContain('data-exit-testid="objectives-exit-to-core"');
    expect(html).toContain('data-padded="false"');
    expect(html).toContain('Стратегические цели');
    expect(html).toContain('Создать цель');
    expect(html).toContain('ЦЕЛИ И РЕЗУЛЬТАТЫ');
    expect(html).toContain('КАРТА ТРАЕКТОРИЙ');
    expect(html).toContain('СИСТЕМНЫЙ АНАЛИЗ');
    expect(html).toContain('bg-[var(--status-warn)] animate-pulse');
  });
});
