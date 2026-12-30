import { describe, it, expect } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import { PRESETS, type ProviderPreset } from './presetsData';
import { getPresetHealthBadge, type PresetHealthStatus } from './preset-health.helper';

const StubIcon = defineComponent({ render: () => VueRuntime.h('svg') });

const fullPath = path.resolve(__dirname, './PresetCatalog.vue');
const sfcSource = fs.readFileSync(fullPath, 'utf8');

const compileCatalogRender = () => {
  const { descriptor } = parseSfc(sfcSource, { filename: fullPath });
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
  return new Function('Vue', transpiled.outputText)(VueRuntime);
};

const extractHealthBadges = (html: string): string[] => {
  const matches = html.match(/<span[^>]*data-testid="preset-health-badge"[^>]*><span[^>]*><\/span>[\s\S]*?<\/span>/g);
  return matches ?? [];
};

const renderCatalog = async (opts: {
  showAddMenu?: boolean;
  presets?: ProviderPreset[];
  healthMap?: Record<string, PresetHealthStatus>;
  searchQuery?: string;
  selectedCategory?: 'all' | 'free' | 'local' | 'cloud';
} = {}) => {
  const render = compileCatalogRender();
  const localPreset = opts.presets?.[0] ?? PRESETS.find(p => p.type === 'local')!;
  const cloudPreset = opts.presets?.[1] ?? PRESETS.find(p => p.type === 'cloud')!;
  const filteredPresets = opts.presets ?? [localPreset, cloudPreset];

  const Harness = defineComponent({
    components: {
      Sparkles: StubIcon,
      Activity: StubIcon,
      Search: StubIcon,
      Plus: StubIcon,
      Globe: StubIcon,
      ArcModal: defineComponent({
        props: ['show', 'title', 'maxWidth'],
        setup(props, { slots }) {
          return () => (
            props.show
              ? VueRuntime.h('div', { 'data-testid': 'arc-modal', 'data-title': props.title }, [
                  slots['title-prefix']?.(),
                  slots.default?.()
                ])
              : null
          );
        }
      })
    },
    setup() {
      return {
        showAddMenu: opts.showAddMenu ?? true,
        presetSearchQuery: opts.searchQuery ?? '',
        selectedCategory: opts.selectedCategory ?? 'all',
        filteredPresets,
        presetHealthStatus: opts.healthMap ?? {},
        getPresetHealthBadge,
        toggleAddMenu: () => {},
        checkAllPresetsHealth: () => {},
        handleSelectPreset: () => {}
      };
    },
    render
  });

  return renderToString(createSSRApp(Harness));
};

describe('ARC-148-T4.3: PresetCatalog truthful health indicators', () => {
  it('keeps add-template button, ping tooltip, search, categories, and FreeAPILLM entry intact', async () => {
    const html = await renderCatalog({ showAddMenu: true });

    expect(html).toContain('Добавить шаблон');
    expect(html).toContain('title="Проверка доступности локальных портов"');
    expect(html).not.toContain('Автопроверка онлайн-статуса эндпоинтов');
    expect(html).toContain('Сетевой пинг');
    expect(html).toContain('placeholder="Поиск сервиса..."');
    expect(html).toContain('Все');
    expect(html).toContain('Бесплатный тариф');
    expect(html).toContain('Локально');
    expect(html).toContain('FreeAPILLM (Ручной ввод IP)');
    expect(html).toContain('127.0.0.1:3067');
  });

  it('renders all four truthful health statuses without ONLINE or green status-ok in health badge', async () => {
    const statuses: PresetHealthStatus[] = ['checking', 'port_open', 'offline', 'unverified'];
    const samplePresets: ProviderPreset[] = statuses.map((status, index) => ({
      name: `Preset-${status}`,
      type: status === 'unverified' ? 'cloud' : 'local',
      freeTier: index === 0 ? 'free' : 'freemium',
      freeTierInfo: `Info ${status}`,
      endpoint: status === 'unverified' ? 'https://api.example.com/v1' : `http://localhost:1143${index}/v1`,
      model: 'model',
      url: 'https://example.com/'
    }));

    const healthMap: Record<string, PresetHealthStatus> = {
      'Preset-checking': 'checking',
      'Preset-port_open': 'port_open',
      'Preset-offline': 'offline',
      'Preset-unverified': 'unverified'
    };

    const html = await renderCatalog({ presets: samplePresets, healthMap });
    const badges = extractHealthBadges(html);
    expect(badges).toHaveLength(4);

    for (let i = 0; i < statuses.length; i++) {
      const expected = getPresetHealthBadge(statuses[i]);
      const badgeHtml = badges[i];
      expect(badgeHtml).toContain(expected.text);
      expect(badgeHtml).toContain(`title="${expected.title}"`);
      expect(badgeHtml).toContain(expected.dotClass);
      expect(badgeHtml).not.toMatch(/ONLINE|ОНЛАЙН/i);
      expect(badgeHtml).not.toContain('bg-[var(--status-ok)]');
    }

    // Static green styling for "Бесплатно" badge remains preserved outside health indicator
    expect(html).toContain('Бесплатно');
    expect(html).toContain('text-[var(--status-ok)]');
  });

  it('uses helper without inline fetch and explicitly marks cloud presets unverified with unmount cleanup', () => {
    expect(sfcSource).toContain("from './preset-health.helper'");
    expect(sfcSource).toContain('probePresetHealth(');
    expect(sfcSource).toContain('getPresetHealthBadge(');
    expect(sfcSource).not.toContain('fetch(');
    expect(sfcSource).not.toContain("'online'");
    expect(sfcSource).not.toContain('ОНЛАЙН');
    expect(sfcSource).toContain("presetHealthStatus.value[preset.name] = 'unverified';");
    expect(sfcSource).toContain('onUnmounted(');
    expect(sfcSource).toContain('abortPendingHealthChecks()');
    expect(sfcSource).toContain('runId === healthRunId');
    expect(sfcSource).toContain("emit('select-preset', preset)");
  });
});
