import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });
const StubEmpty = defineComponent({ render: () => VueRuntime.h('div') });

describe('ARC-142 P3.2: CommandsView migrated to shared workspace primitives', () => {
  it('renders WorkspaceHeader and WorkspaceTabStrip with preserved exit testid and skills/launcher tabs', async () => {
    const fullPath = path.resolve(__dirname, './CommandsView.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    expect(src).toContain('<WorkspaceHeader');
    expect(src).toContain('<WorkspaceTabStrip');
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
        WorkspaceHeader: defineComponent({
          props: ['title', 'subtitle', 'icon', 'exitTestId'],
          setup(props, { slots }) {
            return () => VueRuntime.h('header', { 'data-testid': 'workspace-header', 'data-exit-testid': props.exitTestId }, [
              VueRuntime.h('h1', props.title),
              VueRuntime.h('p', props.subtitle),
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
                'aria-selected': String(props.modelValue === t.id)
              }, t.label))
            );
          }
        }),
        SkillsTab: defineComponent({ render: () => VueRuntime.h('section', { 'data-testid': 'skills-tab-stub' }) }),
        LauncherTab: StubEmpty,
        UndoDeleteToast: StubEmpty
      },
      setup() {
        const activeTab = ref('skills');
        return {
          Command: StubIcon,
          activeTab,
          tabs: [
            { id: 'skills', label: 'Навыки' },
            { id: 'launcher', label: 'Лаунчер' }
          ],
          settingsStore: {},
          skillsStore: {},
          launcherStore: {},
          macrosStore: {},
          folders: [],
          indexing: false,
          searchQuery: '',
          activeCmdId: null,
          openMenuCmdId: null,
          newTrigger: '',
          filteredMacros: [],
          filteredSkills: [],
          macroPendingDeleteId: null,
          lastDeletedMacro: null,
          triggerImport: vi.fn(),
          handleImportMacro: vi.fn(),
          exportAllMacros: vi.fn(),
          exportMacro: vi.fn(),
          cloneMacro: vi.fn(),
          requestDeleteMacro: vi.fn(),
          handleAddTrigger: vi.fn(),
          undoDelete: vi.fn(),
          finalizeDelete: vi.fn()
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="workspace-header"');
    expect(html).toContain('data-exit-testid="commands-exit-to-core"');
    expect(html).toContain('Система команд');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Навыки');
    expect(html).toContain('Лаунчер');
    expect(html).toContain('data-testid="skills-tab-stub"');
  });
});
