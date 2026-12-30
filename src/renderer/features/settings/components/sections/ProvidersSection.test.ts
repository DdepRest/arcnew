import { describe, it, expect } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import type { AIProvider, ProviderTestState } from '../../../../stores/aiConfig';
import { getProviderListStatus } from '../../composables/useProviderInspectorDraft';

const StubComponent = defineComponent({
  render: () => null
});

const fullPath = path.resolve(__dirname, './ProvidersSection.vue');
const sfcSource = fs.readFileSync(fullPath, 'utf8');

const compileProvidersRender = () => {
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

const renderProvidersHeader = async (providers: AIProvider[], opts: {
  testStates?: Record<string, ProviderTestState | null>;
  quarantinedIds?: string[];
} = {}) => {
  const render = compileProvidersRender();
  const testStates = opts.testStates ?? {};
  const quarantinedSet = new Set(opts.quarantinedIds ?? []);

  const enabledProvidersCount = providers.filter((p) => p.enabled).length;
  const getListStatus = (p: AIProvider) =>
    getProviderListStatus(p, testStates[p.id] ?? null, quarantinedSet.has(p.id));
  const verifiedProvidersCount = providers.filter(
    (p) => getListStatus(p).state === 'verified'
  ).length;

  const Harness = defineComponent({
    components: {
      RefreshCw: StubComponent,
      Sparkles: StubComponent,
      Cpu: StubComponent,
      Globe: StubComponent,
      Cloud: StubComponent,
      SettingsSectionHeader: defineComponent({
        props: ['title', 'statusLabel', 'statusTone', 'blockCountText', 'variant', 'categoryLabel', 'description', 'compactOnMobile', 'icon'],
        setup(props, { slots }) {
          return () => VueRuntime.h('header', {
            'data-testid': 'providers-header',
            'data-block-count': props.blockCountText,
            'data-status-label': props.statusLabel
          }, [slots.summary?.()]);
        }
      }),
      SettingsSummaryStrip: defineComponent({
        props: ['items'],
        setup(props) {
          return () => VueRuntime.h('div', {
            'data-testid': 'providers-summary',
            'data-items': JSON.stringify(props.items)
          });
        }
      }),
      SettingsGroup: defineComponent({
        props: ['indexLabel', 'title', 'description', 'badgeText'],
        setup(props, { slots }) {
          return () => VueRuntime.h('section', { 'data-badge': props.badgeText }, [slots.default?.()]);
        }
      }),
      SettingsNotice: StubComponent,
      CrossLink: StubComponent,
      PresetCatalogComp: StubComponent,
      ProviderCard: StubComponent,
      GeminiKeyModal: StubComponent,
      ManualIpModal: StubComponent
    },
    setup() {
      return {
        Cloud: StubComponent,
        aiStore: { providers, isLoading: false },
        enabledProvidersCount,
        providersHeaderStatus: {
          label: verifiedProvidersCount > 0 ? `ПРОВЕРЕНО: ${verifiedProvidersCount}` : 'НАСТРОЕНО · НЕ ПРОВЕРЕНО',
          tone: verifiedProvidersCount > 0 ? 'ok' : 'warn'
        },
        summaryItems: [
          {
            label: 'Проверка связи',
            value: `${verifiedProvidersCount} проверено`,
            detail: `из ${enabledProvidersCount} вкл.`
          }
        ],
        hasGeminiKey: false,
        showGeminiModal: false,
        showManualIpModal: false,
        togglingIds: {},
        selectedProvider: null,
        draftProvider: null,
        draftTestResult: null,
        fetchedModels: {},
        modelFetchStates: {},
        saveLifecycleState: 'clean',
        saveError: null,
        pendingSwitchProvider: null,
        getListStatus,
        isProviderQuarantined: (id: string) => quarantinedSet.has(id),
        getQuarantineMinutesLeft: () => 0,
        loadProviders: () => {},
        addProvider: () => {},
        handleManualIpConnected: () => {},
        toggleProviderEnabled: () => {},
        selectProvider: () => {},
        saveDraft: () => {},
        resetDraft: () => {},
        confirmSaveAndSwitch: () => {},
        discardAndSwitch: () => {},
        cancelSwitch: () => {},
        testProvider: () => {},
        fetchModels: () => {},
        deleteProvider: () => {}
      };
    },
    render
  });

  return renderToString(createSSRApp(Harness));
};

const makeProvider = (overrides: Partial<AIProvider> = {}): AIProvider => ({
  id: 'p_1',
  name: 'OpenRouter',
  type: 'cloud',
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  apiKey: '••••••••••••••••',
  model: 'gpt-4o',
  priority: 1,
  maxTokens: 2048,
  temperature: 0.7,
  enabled: true,
  ...overrides
});

describe('ARC-148-T4.4: ProvidersSection truthful blockCountText and verifiedProvidersCount', () => {
  it('uses enabled/total count in header blockCountText and removes misleading подключено label', () => {
    expect(sfcSource).not.toContain('подключено');
    expect(sfcSource).toContain(':blockCountText="`${enabledProvidersCount} из ${aiStore.providers.length} вкл.`"');
    expect(sfcSource).toContain(
      "getProviderListStatus(p, aiStore.getProviderTestState(p), isProviderQuarantined(p.id)).state === 'verified'"
    );
  });

  it('renders accurate blockCountText for empty, all-disabled, and mixed provider lists', async () => {
    const emptyHtml = await renderProvidersHeader([]);
    expect(emptyHtml).toContain('data-block-count="0 из 0 вкл."');
    expect(emptyHtml).not.toContain('подключено');

    const disabledHtml = await renderProvidersHeader([
      makeProvider({ id: 'p_1', enabled: false }),
      makeProvider({ id: 'p_2', enabled: false })
    ]);
    expect(disabledHtml).toContain('data-block-count="0 из 2 вкл."');

    const mixedHtml = await renderProvidersHeader([
      makeProvider({ id: 'p_1', enabled: true }),
      makeProvider({ id: 'p_2', enabled: true }),
      makeProvider({ id: 'p_3', enabled: false })
    ]);
    expect(mixedHtml).toContain('data-block-count="2 из 3 вкл."');
  });

  it('counts only truly verified providers (excludes quarantined, disabled, invalid endpoint, missing key, error, loading, untested)', () => {
    const okTest: ProviderTestState = { status: 'success', configFingerprint: 'fp' };
    const entries: Array<{ provider: AIProvider; testState: ProviderTestState | null; quarantined: boolean; expectedVerified: boolean }> = [
      { provider: makeProvider({ id: 'ok' }), testState: okTest, quarantined: false, expectedVerified: true },
      { provider: makeProvider({ id: 'quarantined' }), testState: okTest, quarantined: true, expectedVerified: false },
      { provider: makeProvider({ id: 'disabled', enabled: false }), testState: okTest, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'bad_url', endpoint: 'not-a-url' }), testState: okTest, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'no_key', apiKey: '', noAuthHeader: false }), testState: okTest, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'err' }), testState: { status: 'error', configFingerprint: 'fp' }, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'loading' }), testState: { status: 'loading', configFingerprint: 'fp' }, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'untested' }), testState: null, quarantined: false, expectedVerified: false },
      { provider: makeProvider({ id: 'local_ok', type: 'local', endpoint: 'http://127.0.0.1:11434/v1', apiKey: '' }), testState: okTest, quarantined: false, expectedVerified: true }
    ];

    for (const entry of entries) {
      const status = getProviderListStatus(entry.provider, entry.testState, entry.quarantined);
      expect(status.state === 'verified', entry.provider.id).toBe(entry.expectedVerified);
    }

    const verifiedCount = entries.filter(
      (entry) => getProviderListStatus(entry.provider, entry.testState, entry.quarantined).state === 'verified'
    ).length;
    expect(verifiedCount).toBe(2);
  });
});
