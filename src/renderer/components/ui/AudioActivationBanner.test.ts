import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createRenderer, createSSRApp, defineComponent, h, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';

interface VNodeStub {
  type: string;
  props: Record<string, any>;
  children: Array<VNodeStub | string>;
}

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

function createMiniDomRenderer() {
  const parents = new WeakMap<object, VNodeStub>();
  const textParents = new Map<string, VNodeStub>();
  const createEl = (type: string): VNodeStub => ({ type, props: {}, children: [] });
  const renderer = createRenderer<VNodeStub | string, VNodeStub>({
    createElement: (type) => createEl(type),
    createText: (text) => text,
    createComment: (text) => `<!--${text}-->`,
    setText: () => {},
    setElementText: (el, text) => { el.children = [text]; },
    patchProp: (el, key, _prev, next) => {
      if (typeof el === 'object' && el) el.props[key] = next;
    },
    insert: (child, parent) => {
      if (!parent) return;
      parent.children.push(child);
      if (typeof child === 'object' && child) parents.set(child, parent);
      else if (typeof child === 'string') textParents.set(child, parent);
    },
    remove: (child) => {
      const parent =
        typeof child === 'object' && child
          ? parents.get(child)
          : textParents.get(child as string);
      if (!parent) return;
      parent.children = parent.children.filter((c) => c !== child);
    },
    parentNode: (node) =>
      typeof node === 'object' && node
        ? parents.get(node) ?? null
        : textParents.get(node as string) ?? null,
    nextSibling: () => null
  });
  return { renderer, root: createEl('root') };
}

describe('AudioActivationBanner (ARC-146)', () => {
  let isUnlocked: ReturnType<typeof ref<boolean>>;
  let mockSettings: Record<string, any>;
  let resumeSpy: ReturnType<typeof vi.fn>;
  let Banner: ReturnType<typeof defineComponent>;

  beforeEach(() => {
    isUnlocked = ref(false);
    mockSettings = {};
    resumeSpy = vi.fn(() => {
      isUnlocked.value = true;
      return Promise.resolve();
    });

    Banner = loadSfc('./AudioActivationBanner.vue', {
      '../../composables/useAudioManager': {
        audioManager: {
          isUnlocked,
          resume: resumeSpy
        }
      },
      '../../features/settings/stores/settings.store': {
        useSettingsStore: () => mockSettings
      }
    });
  });

  it('hides when show is false or audio is already unlocked', async () => {
    const htmlHidden = await renderToString(createSSRApp({
      render: () => h(Banner, { show: false })
    }));
    expect(htmlHidden).not.toContain('audio-activation-banner');

    isUnlocked.value = true;
    const htmlUnlocked = await renderToString(createSSRApp({
      render: () => h(Banner, { show: true })
    }));
    expect(htmlUnlocked).not.toContain('audio-activation-banner');
  });

  it('renders preserved voice mode Russian labels by default when audioActivationMode is undefined', async () => {
    const html = await renderToString(createSSRApp({
      render: () => h(Banner, { show: true, variant: 'workspace' })
    }));

    expect(html).toContain('data-testid="audio-activation-banner"');
    expect(html).toContain('data-variant="workspace"');
    expect(html).toContain('type="button"');
    expect(html).toContain('min-h-[44px]');
    expect(html).toContain('shrink-0');
    expect(html).toContain("Скажите &#39;АРК&#39;");
    expect(html).toContain('Для активации аудио');
    expect(html).not.toContain('backdrop-blur');
    expect(html).not.toContain('uppercase');
  });

  it('renders preserved click mode Russian labels when settingsStore.audioActivationMode === "click"', async () => {
    mockSettings.audioActivationMode = 'click';
    const html = await renderToString(createSSRApp({
      render: () => h(Banner, { show: true, variant: 'core' })
    }));

    expect(html).toContain('data-variant="core"');
    expect(html).toContain('pointer-events-auto');
    expect(html).toContain('Включить звук');
    expect(html).toContain('Кликните для разблокировки');
  });

  it('calls audioManager.resume() on click and dismisses when unlocked', async () => {
    const { renderer, root } = createMiniDomRenderer();
    renderer.createApp({
      render: () => h(Banner, { show: true, variant: 'workspace' })
    }).mount(root);

    const btn = root.children.find(
      (c): c is VNodeStub => typeof c === 'object' && c.type === 'button'
    );
    expect(btn).toBeTruthy();
    expect(btn?.props['data-testid']).toBe('audio-activation-banner');

    btn!.props.onClick();
    await VueRuntime.nextTick();

    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(isUnlocked.value).toBe(true);
    const remainingBtn = root.children.find(
      (c): c is VNodeStub => typeof c === 'object' && c.type === 'button'
    );
    expect(remainingBtn).toBeUndefined();
  });
});
