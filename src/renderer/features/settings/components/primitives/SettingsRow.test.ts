import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';

function loadSfc(relPath: string, customRequires: Record<string, any> = {}) {
  const fullPath = path.resolve(__dirname, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const { descriptor, errors } = parseSfc(source, { filename: fullPath });
  if (errors?.length) {
    throw new Error(`SFC parse error in ${relPath}: ${errors.map(String).join('; ')}`);
  }
  const compiled = compileScript(descriptor, {
    id: fullPath,
    isProd: false,
    inlineTemplate: true,
    templateOptions: {
      compilerOptions: {
        isTS: true,
        expressionPlugins: ['typescript']
      }
    }
  });
  const transpiled = ts.transpileModule(compiled.content, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true
    }
  });

  const customRequire = (specifier: string) => {
    if (specifier === 'vue') return VueRuntime;
    if (specifier in customRequires) return customRequires[specifier];
    throw new Error(`Unexpected import in ${relPath}: ${specifier}`);
  };

  const mod = { exports: {} as Record<string, any> };
  const fn = new Function('require', 'module', 'exports', transpiled.outputText);
  fn(customRequire, mod, mod.exports);
  return mod.exports.default as ReturnType<typeof defineComponent>;
}

describe('SettingsRow (real SFC SSR)', () => {
  let pinia: ReturnType<typeof createPinia>;
  let SettingsRow: ReturnType<typeof defineComponent>;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);

    SettingsRow = loadSfc('./SettingsRow.vue', {
      '../../stores/settings.store': {
        useSettingsStore: () => ({
          pendingHighlightId: null,
          pendingHighlightQuery: null,
          setPendingHighlight: () => {}
        })
      },
      '../../composables/useSettingsVisibility': {
        useSettingsVisibility: () => ({
          frequencyById: new Map(),
          compactVisibilityById: new Map()
        })
      },
      '../../../../composables/useEscapeLayer': {
        ESCAPE_PRIORITY: { POPOVER: 50 },
        useEscapeLayer: () => {}
      }
    });
  });

  it('defaults to horizontal flex-row layout even on narrow mobile screens and uses token hover text', async () => {
    const app = createSSRApp({
      render: () =>
        h(
          SettingsRow,
          { id: 'test.row', label: 'Умная автокоррекция', description: 'Описание параметра' },
          { default: () => h('button', { type: 'button' }, 'Toggle') }
        )
    });
    app.use(pinia);
    const html = await renderToString(app);

    expect(html).toContain('flex-row items-center');
    expect(html).not.toContain('flex-col');
    expect(html).not.toContain('hover:text-white');
    expect(html).not.toContain('group-hover/row:text-white');
    expect(html).toContain('text-[var(--arc-text-primary)]');
    expect(html).toContain('shrink-0 flex items-center justify-end');
  });

  it('supports adaptive layout (stacked on mobile, horizontal on sm+) and stacked layout', async () => {
    const adaptiveApp = createSSRApp({
      render: () =>
        h(
          SettingsRow,
          { id: 'test.adaptive', label: 'Выбор модели' , layout: 'adaptive' },
          { default: () => h('div', 'Select') }
        )
    });
    adaptiveApp.use(pinia);
    const adaptiveHtml = await renderToString(adaptiveApp);
    expect(adaptiveHtml).toContain('flex-col items-stretch gap-2.5 sm:flex-row sm:items-center');

    const stackedApp = createSSRApp({
      render: () =>
        h(
          SettingsRow,
          { id: 'test.stacked', label: 'Профили', layout: 'stacked' },
          { default: () => h('div', 'Swatches') }
        )
    });
    stackedApp.use(pinia);
    const stackedHtml = await renderToString(stackedApp);
    expect(stackedHtml).toContain('flex-col items-stretch gap-2.5');
    expect(stackedHtml).not.toContain('sm:flex-row');
  });

  it('wires accessible 44px mobile hit target and ARIA attributes for termTip help button', async () => {
    const app = createSSRApp({
      render: () =>
        h(SettingsRow, {
          id: 'test.tip',
          label: 'Порог VAD',
          termTitle: 'VAD',
          termTip: 'Voice Activity Detection'
        })
    });
    app.use(pinia);
    const html = await renderToString(app);

    expect(html).toContain('min-w-[44px] min-h-[44px]');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="tip-test.tip"');
    expect(html).toContain('Справка: VAD');
  });
});
