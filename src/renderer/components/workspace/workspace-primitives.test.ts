import { describe, it, expect, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import {
  resolveWorkspaceStatusClasses,
  resolveNextTabIndex
} from './workspace-helpers';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

function compileSfcTemplate(filename: string) {
  const fullPath = path.resolve(__dirname, filename);
  const src = fs.readFileSync(fullPath, 'utf8');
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
  return {
    src,
    render: new Function('Vue', transpiled.outputText)(VueRuntime)
  };
}

describe('ARC-142 P3.0: Shared workspace primitives', () => {
  it('maps status tones strictly to A.R.C. CSS variables', () => {
    expect(resolveWorkspaceStatusClasses('ok').textClass).toContain('--status-ok');
    expect(resolveWorkspaceStatusClasses('warn').textClass).toContain('--status-warn');
    expect(resolveWorkspaceStatusClasses('err').textClass).toContain('--status-err');
    expect(resolveWorkspaceStatusClasses('off').dotClass).toContain('--status-off');
    expect(resolveWorkspaceStatusClasses('accent').dotClass).toContain('--accent');
  });

  it('computes roving keyboard tab indices with wrap-around', () => {
    expect(resolveNextTabIndex(0, 3, 'ArrowRight')).toBe(1);
    expect(resolveNextTabIndex(2, 3, 'ArrowRight')).toBe(0);
    expect(resolveNextTabIndex(0, 3, 'ArrowLeft')).toBe(2);
    expect(resolveNextTabIndex(2, 3, 'Home')).toBe(0);
    expect(resolveNextTabIndex(0, 3, 'End')).toBe(2);
    expect(resolveNextTabIndex(1, 3, 'Enter')).toBe(-1);
    expect(resolveNextTabIndex(0, 0, 'ArrowRight')).toBe(-1);
  });

  it('renders WorkspaceHeader with exit button, title, subtitle, and actions slot', async () => {
    const { render } = compileSfcTemplate('./WorkspaceHeader.vue');
    const Harness = defineComponent({
      components: { ArrowLeft: StubIcon },
      setup() {
        return {
          showExit: true,
          exitTestId: 'demo-exit-to-core',
          exitTitle: 'Вернуться к 3D-Ядру (Esc)',
          exitLabel: 'К Ядру',
          icon: StubIcon,
          title: 'Система команд',
          subtitle: 'Голосовые навыки и макросы',
          padded: true,
          handleExit: vi.fn()
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="demo-exit-to-core"');
    expect(html).toContain('К Ядру');
    expect(html).toContain('Система команд');
    expect(html).toContain('Голосовые навыки и макросы');
  });

  it('renders WorkspaceTabStrip with accessible tablist semantics and roving tabindex', async () => {
    const { render } = compileSfcTemplate('./WorkspaceTabStrip.vue');
    const Harness = defineComponent({
      setup() {
        return {
          ariaLabel: 'Вкладки модуля',
          tabs: [
            { id: 'all', label: 'Все', count: 14, testId: 'tab-all' },
            { id: 'planned', label: 'План', count: 4, dotClass: 'bg-[var(--status-warn)]', testId: 'tab-planned' }
          ],
          modelValue: 'all',
          tabDomId: (id: string) => `workspace-tab-${id}`,
          emit: vi.fn(),
          onKeydown: vi.fn()
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('(14)');
    expect(html).toContain('(4)');
  });

  it('renders WorkspaceStatusPill cleanly without literal colors or sub-12px fonts', async () => {
    const { render } = compileSfcTemplate('./WorkspaceStatusPill.vue');
    const Harness = defineComponent({
      setup() {
        return {
          testId: 'demo-status',
          title: 'Готов',
          label: 'КАМЕРА АКТИВНА',
          pulse: true,
          toneClasses: resolveWorkspaceStatusClasses('ok')
        };
      },
      render
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('data-testid="demo-status"');
    expect(html).toContain('КАМЕРА АКТИВНА');
    expect(html).toContain('text-[var(--status-ok)]');

    for (const file of ['./WorkspaceHeader.vue', './WorkspaceTabStrip.vue', './WorkspaceStatusPill.vue']) {
      const content = fs.readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(content).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(content).not.toMatch(/text-\[(?:[0-9]|1[01])px\]/);
      expect(content).not.toContain('backdrop-blur');
    }
  });
});
