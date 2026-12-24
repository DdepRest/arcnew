import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';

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

describe('SettingsBlock (real SFC SSR)', () => {
  let pinia: ReturnType<typeof createPinia>;
  let SettingsBlock: ReturnType<typeof defineComponent>;
  let lastDisclosureProps: Record<string, any> | null;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    lastDisclosureProps = null;

    const DisclosureStub = defineComponent({
      props: ['title', 'variant'],
      setup(props, { slots }) {
        lastDisclosureProps = { title: props.title, variant: props.variant };
        return () =>
          h('div', { 'data-disclosure-stub': 'true', 'data-variant': props.variant }, [
            h('span', props.title),
            slots.default ? slots.default() : null
          ]);
      }
    });

    SettingsBlock = loadSfc('./SettingsBlock.vue', {
      './SettingsDisclosure.vue': DisclosureStub
    });
  });

  async function renderBlock(props: Record<string, any>, slots: Record<string, () => any>) {
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(SettingsBlock, props, slots);
        }
      })
    );
    app.use(pinia);
    return renderToString(app);
  }

  it('defaults to card variant with surface, border, gradient, elevation, and divide-y separators', async () => {
    const html = await renderBlock(
      { title: 'Основные', subtitle: 'Описание', icon: StubIcon },
      { default: () => h('div', { 'data-row': '1' }, 'Row 1') }
    );

    expect(html).toContain('bg-[var(--arc-block)]');
    expect(html).toContain('border-[var(--arc-edge-strong)]');
    expect(html).toContain('var(--arc-block-gradient)');
    expect(html).toContain('var(--arc-block-elevation)');
    expect(html).toContain('divide-y divide-[var(--arc-divider)]');
    expect(html).toContain('Основные');
    expect(html).toContain('Описание');
    expect(html).toContain('data-icon="stub"');
    expect(html).toContain('Row 1');
  });

  it('renders plain variant without outer card background, border, gradient, radius, or box shadow', async () => {
    const html = await renderBlock(
      { variant: 'plain', title: 'Плоский блок' },
      { default: () => h('div', 'Flat row') }
    );

    expect(html).toContain('bg-transparent');
    expect(html).toContain('border-0');
    expect(html).toContain('rounded-none');
    expect(html).not.toContain('bg-[var(--arc-block)]');
    expect(html).not.toContain('var(--arc-block-gradient)');
    expect(html).not.toContain('var(--arc-block-elevation)');
    expect(html).toContain('divide-y divide-[var(--arc-divider)]');
    expect(html).toContain('Flat row');
  });

  it('renders inset variant with --arc-well and hairline border without elevation shadow', async () => {
    const html = await renderBlock(
      { variant: 'inset', title: 'Вложенный блок' },
      { default: () => h('div', 'Inset row') }
    );

    expect(html).toContain('bg-[var(--arc-well)]');
    expect(html).toContain('border-[var(--arc-hairline)]');
    expect(html).not.toContain('var(--arc-block-gradient)');
    expect(html).not.toContain('var(--arc-block-elevation)');
    expect(html).toContain('Inset row');
  });

  it('renders header slot exactly once without duplicating title/subtitle/icon, while preserving actions and details', async () => {
    const html = await renderBlock(
      {
        title: 'Fallback Title',
        subtitle: 'Fallback Subtitle',
        icon: StubIcon,
        detailsLabel: 'Подробности'
      },
      {
        header: () => h('span', { 'data-custom-header': 'true' }, 'CUSTOM_HEADER_ONCE'),
        actions: () => h('button', { 'data-action': 'true' }, 'ACT'),
        default: () => h('div', 'BODY_ROW'),
        details: () => h('div', 'DETAILS_ROW')
      }
    );

    expect(html.split('CUSTOM_HEADER_ONCE')).toHaveLength(2);
    expect(html).not.toContain('Fallback Title');
    expect(html).not.toContain('Fallback Subtitle');
    expect(html).not.toContain('data-icon="stub"');
    expect(html).toContain('data-action="true"');
    expect(html).toContain('BODY_ROW');
    expect(html).toContain('DETAILS_ROW');
    expect(lastDisclosureProps).toEqual({ title: 'Подробности', variant: 'plain' });
  });
});
