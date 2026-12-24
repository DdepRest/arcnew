import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';

function loadSettingsSummaryStrip() {
  const fullPath = path.resolve(__dirname, './SettingsSummaryStrip.vue');
  const source = fs.readFileSync(fullPath, 'utf8');
  const { descriptor, errors } = parseSfc(source, { filename: fullPath });
  if (errors?.length) {
    throw new Error(`SFC parse error: ${errors.map(String).join('; ')}`);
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
    throw new Error(`Unexpected import in SettingsSummaryStrip.vue: ${specifier}`);
  };

  const mod = { exports: {} as Record<string, any> };
  const fn = new Function('require', 'module', 'exports', transpiled.outputText);
  fn(customRequire, mod, mod.exports);
  return mod.exports.default as ReturnType<typeof defineComponent>;
}

describe('SettingsSummaryStrip (real SFC SSR)', () => {
  let SettingsSummaryStrip: ReturnType<typeof defineComponent>;

  beforeEach(() => {
    SettingsSummaryStrip = loadSettingsSummaryStrip();
  });

  it('defaults valueKind to prose, maps metric and code to monospace, uses Human Layer labels, and omits boxShadow', async () => {
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(SettingsSummaryStrip, {
            items: [
              { label: 'Статус', value: 'Ожидание' },
              { label: 'Режим', value: 'Включена', valueKind: 'prose' },
              { label: 'Свечение', value: '65%', valueKind: 'metric' },
              { label: 'Сборка', value: 'v1.0.12', valueKind: 'code' }
            ]
          });
        }
      })
    );

    const html = await renderToString(app);

    // Preserved responsive grid contract
    expect(html).toContain('grid-cols-2 lg:grid-cols-4');
    // Decorative box shadow removed
    expect(html).not.toContain('box-shadow');
    expect(html).not.toContain('var(--arc-well-shadow)');
    // Human Layer labels without uppercase monospace
    expect(html).not.toContain('uppercase');
    expect(html).toContain('font-sans font-medium text-[var(--arc-text-hint)]');
    // Value font semantics
    expect(html).toMatch(/font-semibold truncate font-sans[^"]*"[^>]*title="Ожидание"/);
    expect(html).toMatch(/font-semibold truncate font-sans[^"]*"[^>]*title="Включена"/);
    expect(html).toMatch(/font-semibold truncate font-mono tabular-nums[^"]*"[^>]*title="65%"/);
    expect(html).toMatch(/font-semibold truncate font-mono (?!tabular-nums)[^"]*"[^>]*title="v1\.0\.12"/);
  });
});
