import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';

const StubIcon = defineComponent({
  render() {
    return h('span', { 'data-icon': 'stub' });
  }
});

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

describe('CrossLink (real SFC SSR)', () => {
  let CrossLink: ReturnType<typeof defineComponent>;

  beforeEach(() => {
    CrossLink = loadSfc('./CrossLink.vue', {
      'lucide-vue-next': {
        ArrowRight: StubIcon,
        ChevronRight: StubIcon
      },
      '../../composables/useSettingsNav': {
        useSettingsNav: () => ({ navigateToSection: () => {} }),
        resolveTabAndSection: (tab: string, sectionId: string) => ({ tab, sectionId })
      }
    });
  });

  it('defaults to quiet bordered action variant with >=44px mobile touch target and optional description', async () => {
    const app = createSSRApp({
      render: () =>
        h(CrossLink, {
          label: 'Открыть «Микрофон и активация»',
          description: 'Выбор микрофона, калибровка шума и слова активации',
          tab: 'voice',
          sectionId: 'section-voice-audio'
        })
    });
    const html = await renderToString(app);

    expect(html).toContain('min-h-[44px]');
    expect(html).toContain('border border-[var(--arc-hairline)]');
    expect(html).toContain('bg-[var(--arc-plane)]');
    expect(html).toContain('Открыть «Микрофон и активация»');
    expect(html).toContain('Выбор микрофона, калибровка шума и слова активации');
  });

  it('supports inline variant with clear underline and accessible mobile hit target', async () => {
    const app = createSSRApp({
      render: () =>
        h(CrossLink, {
          variant: 'inline',
          label: 'Открыть «Локальный ИИ»',
          tab: 'intelligence',
          sectionId: 'section-local-ai'
        })
    });
    const html = await renderToString(app);

    expect(html).toContain('min-h-[44px]');
    expect(html).toContain('underline');
    expect(html).toContain('Открыть «Локальный ИИ»');
    expect(html).not.toContain('bg-[var(--arc-plane)]');
  });
});
