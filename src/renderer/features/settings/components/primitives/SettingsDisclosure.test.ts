import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  onMounted,
  onUnmounted,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import { useSettingsNav } from '../../composables/useSettingsNav';
import { useSettingsStore } from '../../stores/settings.store';

interface HostNode {
  kind: 'element' | 'text' | 'comment';
  tag?: string;
  text?: string;
  parent: HostElement | null;
}

interface HostElement extends HostNode {
  kind: 'element';
  tag: string;
  children: HostNode[];
  props: Record<string, any>;
  style: Record<string, string>;
  _vod?: string;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): HostElement[];
}

function matchesSingleAttrSelector(el: HostElement, selector: string): boolean {
  const m = selector.trim().match(/^\[([a-zA-Z0-9_-]+)\]$/);
  if (!m) return false;
  return el.getAttribute(m[1]) !== null;
}

function createHostElement(tag: string): HostElement {
  const el: HostElement = {
    kind: 'element',
    tag,
    parent: null,
    children: [],
    props: {},
    style: { display: '' },
    getAttribute(name: string) {
      const val = el.props[name];
      if (val === undefined || val === null || val === false) return null;
      return val === true ? '' : String(val);
    },
    querySelectorAll(selector: string) {
      const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const found: HostElement[] = [];
      const walk = (node: HostNode) => {
        if (node.kind !== 'element') return;
        const curr = node as HostElement;
        if (curr !== el && parts.some((p) => matchesSingleAttrSelector(curr, p))) {
          found.push(curr);
        }
        for (const child of curr.children) walk(child);
      };
      walk(el);
      return found;
    },
  };
  return el;
}

function createMemoryRenderer() {
  return createRenderer<HostNode, HostElement>({
    createElement: (tag) => createHostElement(tag),
    createText: (text) => ({ kind: 'text', text, parent: null }),
    createComment: (text) => ({ kind: 'comment', text, parent: null }),
    setText: (node, text) => {
      node.text = text;
    },
    setElementText: (el, text) => {
      el.children = text ? [{ kind: 'text', text, parent: el }] : [];
    },
    insert: (child, parent, anchor) => {
      if (child.parent) {
        const prevIdx = child.parent.children.indexOf(child);
        if (prevIdx !== -1) child.parent.children.splice(prevIdx, 1);
      }
      child.parent = parent;
      if (anchor) {
        const idx = parent.children.indexOf(anchor);
        if (idx !== -1) {
          parent.children.splice(idx, 0, child);
          return;
        }
      }
      parent.children.push(child);
    },
    remove: (child) => {
      if (!child.parent) return;
      const idx = child.parent.children.indexOf(child);
      if (idx !== -1) child.parent.children.splice(idx, 1);
      child.parent = null;
    },
    parentNode: (node) => node.parent,
    nextSibling: (node) => {
      if (!node.parent) return null;
      const idx = node.parent.children.indexOf(node);
      return idx !== -1 ? (node.parent.children[idx + 1] ?? null) : null;
    },
    patchProp: (el, key, _prev, next) => {
      if (key === 'style') {
        if (next && typeof next === 'object') {
          Object.assign(el.style, next);
        }
        return;
      }
      if (next === null || next === undefined) {
        delete el.props[key];
      } else {
        el.props[key] = next;
      }
    },
  });
}

function findFirst(root: HostElement, predicate: (el: HostElement) => boolean): HostElement | null {
  if (predicate(root)) return root;
  for (const child of root.children) {
    if (child.kind === 'element') {
      const hit = findFirst(child as HostElement, predicate);
      if (hit) return hit;
    }
  }
  return null;
}

function collectText(node: HostNode): string {
  if (node.kind === 'text') return node.text || '';
  if (node.kind !== 'element') return '';
  return (node as HostElement).children.map(collectText).join('');
}

const StubIcon = defineComponent({
  render() {
    return h('span', { 'data-icon': 'stub' });
  },
});

function loadRealSettingsDisclosure() {
  const fullPath = path.resolve(__dirname, './SettingsDisclosure.vue');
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
        expressionPlugins: ['typescript'],
      },
    },
  });
  const transpiled = ts.transpileModule(compiled.content, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  });

  const navModule = { useSettingsNav };
  const storeModule = { useSettingsStore };
  const customRequire = (specifier: string) => {
    if (specifier === 'vue') return VueRuntime;
    if (specifier === 'lucide-vue-next') return { ChevronDown: StubIcon };
    if (specifier === '../../composables/useSettingsNav') return navModule;
    if (specifier === '../../stores/settings.store') return storeModule;
    throw new Error(`Unexpected import in SettingsDisclosure.vue: ${specifier}`);
  };

  const mod = { exports: {} as Record<string, any> };
  const fn = new Function('require', 'module', 'exports', transpiled.outputText);
  fn(customRequire, mod, mod.exports);
  return mod.exports.default as ReturnType<typeof defineComponent>;
}

describe('SettingsDisclosure (real SFC via Vue createRenderer)', () => {
  let pinia: ReturnType<typeof createPinia>;
  let SettingsDisclosure: ReturnType<typeof defineComponent>;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    const storageMap: Record<string, string> = {};
    Object.defineProperty(global, 'localStorage', {
      value: {
        getItem: (k: string) => storageMap[k] ?? null,
        setItem: (k: string, v: string) => { storageMap[k] = String(v); },
        removeItem: (k: string) => { delete storageMap[k]; },
        clear: () => { for (const k of Object.keys(storageMap)) delete storageMap[k]; },
      },
      writable: true,
      configurable: true,
    });
    const nav = useSettingsNav();
    nav.searchQuery.value = '';
    const store = useSettingsStore();
    store.pendingHighlightId = null;
    store.pendingHighlightQuery = null;
    SettingsDisclosure = loadRealSettingsDisclosure();
  });

  const mountedApps: Array<{ unmount: () => void }> = [];

  afterEach(() => {
    while (mountedApps.length > 0) {
      mountedApps.pop()?.unmount();
    }
    const nav = useSettingsNav();
    nav.searchQuery.value = '';
    const store = useSettingsStore();
    store.pendingHighlightId = null;
    store.pendingHighlightQuery = null;
  });

  async function mountDisclosure(props: Record<string, any>, childFactory: () => any) {
    const renderer = createMemoryRenderer();
    const container = createHostElement('root');
    const app = renderer.createApp(
      defineComponent({
        render() {
          return h(SettingsDisclosure, props, { default: childFactory });
        },
      })
    );
    app.use(pinia);
    app.mount(container);
    mountedApps.push(app);
    await nextTick();
    await nextTick();
    return { app, container };
  }

  it('defaults closed, wires valid ARIA attributes, forwards testId, toggles on click, and keeps child mounted', async () => {
    let mountedCount = 0;
    let unmountedCount = 0;
    const ChildProbe = defineComponent({
      setup() {
        onMounted(() => { mountedCount += 1; });
        onUnmounted(() => { unmountedCount += 1; });
        return () =>
          h('div', {
            id: 'system.gfx.msaa',
            'data-setting-id': 'system.gfx.msaa',
            'data-search': 'msaa сглаживание мультисэмплинг',
          }, 'MSAA Control');
      },
    });

    const { container } = await mountDisclosure(
      {
        id: 'graphics-advanced-disclosure',
        title: 'Расширенные параметры рендеринга',
        description: 'Сглаживание и эффекты.',
        testId: 'graphics-advanced-disclosure',
      },
      () => h(ChildProbe)
    );

    const wrapper = findFirst(container, (el) => el.getAttribute('data-testid') === 'graphics-advanced-disclosure')!;
    const trigger = findFirst(container, (el) => el.tag === 'button')!;
    const region = findFirst(container, (el) => el.getAttribute('role') === 'region')!;

    expect(wrapper).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBe(region.getAttribute('id'));
    expect(region.getAttribute('aria-labelledby')).toBe(trigger.getAttribute('id'));
    expect(region.getAttribute('data-disclosure-open')).toBe('false');
    expect(region.style.display).toBe('none');
    expect(mountedCount).toBe(1);
    expect(unmountedCount).toBe(0);

    // Click opens
    trigger.props.onClick();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(region.getAttribute('data-disclosure-open')).toBe('true');
    expect(region.style.display).not.toBe('none');
    expect(mountedCount).toBe(1);
    expect(unmountedCount).toBe(0);

    // Click closes again without unmounting child
    trigger.props.onClick();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(region.getAttribute('data-disclosure-open')).toBe('false');
    expect(region.style.display).toBe('none');
    expect(mountedCount).toBe(1);
    expect(unmountedCount).toBe(0);
  });

  it('auto-opens for matching searchQuery, blocks manual close while matched, and restores closed state after clear', async () => {
    const nav = useSettingsNav();
    const { container } = await mountDisclosure(
      { id: 'gfx-test', title: 'Расширенные' },
      () =>
        h('div', {
          id: 'system.gfx.fxaa',
          'data-setting-id': 'system.gfx.fxaa',
          'data-search': 'fxaa пост сглаживание',
        }, 'FXAA')
    );

    const trigger = findFirst(container, (el) => el.tag === 'button')!;
    const region = findFirst(container, (el) => el.getAttribute('role') === 'region')!;

    expect(region.getAttribute('data-disclosure-open')).toBe('false');

    nav.searchQuery.value = 'fxaa';
    await nextTick();
    await nextTick();
    await nextTick();

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(region.getAttribute('data-disclosure-open')).toBe('true');
    expect(region.style.display).not.toBe('none');
    expect(collectText(trigger)).toContain('Открыто поиском');

    // Manual click cannot close while matched by search
    trigger.props.onClick();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(region.getAttribute('data-disclosure-open')).toBe('true');

    // Clear search -> returns to closed state
    nav.searchQuery.value = '';
    await nextTick();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(region.getAttribute('data-disclosure-open')).toBe('false');
    expect(region.style.display).toBe('none');
    expect(collectText(trigger)).not.toContain('Открыто поиском');
  });

  it('auto-opens for pendingHighlightId and preserves manual open state after search clears', async () => {
    const nav = useSettingsNav();
    const store = useSettingsStore();
    const { container } = await mountDisclosure(
      { id: 'tts-adv', title: 'Дополнительно' },
      () =>
        h('div', {
          id: 'tts.sample_rate',
          'data-setting-id': 'tts.sample_rate',
          'data-search': 'частота дискретизации sample rate',
        }, '48000 Hz')
    );

    const trigger = findFirst(container, (el) => el.tag === 'button')!;
    const region = findFirst(container, (el) => el.getAttribute('role') === 'region')!;

    // 1. pendingHighlightId opens closed disclosure
    store.pendingHighlightId = 'tts.sample_rate';
    await nextTick();
    await nextTick();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(region.getAttribute('data-disclosure-open')).toBe('true');

    store.pendingHighlightId = null;
    await nextTick();
    await nextTick();
    expect(region.getAttribute('data-disclosure-open')).toBe('false');

    // 2. Manual open stays open after search match is cleared
    trigger.props.onClick();
    await nextTick();
    expect(region.getAttribute('data-disclosure-open')).toBe('true');

    nav.searchQuery.value = 'sample';
    await nextTick();
    await nextTick();
    expect(collectText(trigger)).toContain('Открыто поиском');

    nav.searchQuery.value = '';
    await nextTick();
    await nextTick();
    expect(region.getAttribute('data-disclosure-open')).toBe('true');
    expect(collectText(trigger)).not.toContain('Открыто поиском');
  });

  it('supports SSR smoke render and SettingsBlock uses SettingsDisclosure without parallel <details>', async () => {
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(
            SettingsDisclosure,
            { id: 'ssr-disc', title: 'SSR Заголовок', testId: 'ssr-disc' },
            { default: () => h('div', 'SSR Content') }
          );
        },
      })
    );
    app.use(pinia);
    const html = await renderToString(app);
    expect(html).toContain('data-testid="ssr-disc"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('SSR Content');

    const blockSrc = fs.readFileSync(path.resolve(__dirname, './SettingsBlock.vue'), 'utf8');
    expect(blockSrc).toContain('<SettingsDisclosure');
    expect(blockSrc).not.toContain('<details');
  });

  it('supports variant="plain" with Human Layer trigger typography and intact ARIA', async () => {
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(
            SettingsDisclosure,
            { id: 'plain-disc', title: 'Плоское раскрытие', variant: 'plain', badgeText: '3' },
            { default: () => h('div', 'Plain Child') }
          );
        },
      })
    );
    app.use(pinia);
    const html = await renderToString(app);
    expect(html).toContain('border-0 bg-transparent');
    expect(html).not.toContain('bg-[var(--arc-well)]');
    expect(html).toContain('font-sans font-medium text-[var(--arc-text-primary)]');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('role="region"');
    expect(html).toContain('Plain Child');
  });
});
