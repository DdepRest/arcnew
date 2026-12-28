import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h, reactive, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import {
  DEFAULT_BUILTIN_GGUF,
  buildComposerModelOption,
  getCanonicalModelId,
  type ComposerModelOption,
} from '../utils/composer-model-probe';

const settingsStoreState = reactive({
  useLocalLLM: false,
  forcedOfflineMode: false,
  localLLMModel: 'builtin',
  builtinLLMModel: DEFAULT_BUILTIN_GGUF,
  useSmartRouting: true,
  llmMaxContextSize: 2048,
  directives: { analytical: 80 },
});

const aiConfigStoreState = reactive({
  providers: [
    {
      id: 'gemini_main',
      name: 'Gemini',
      type: 'cloud' as const,
      endpoint: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'test-key-placeholder',
      model: 'gemini-2.5-flash',
      priority: 1,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: true,
    },
    {
      id: 'ollama',
      name: 'Ollama',
      type: 'local' as const,
      endpoint: 'http://127.0.0.1:11434',
      model: 'llama3.2',
      priority: 2,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: true,
    },
    {
      id: 'custom_local',
      name: 'Custom Local Gateway',
      type: 'local' as const,
      endpoint: 'http://127.0.0.1:1234/v1/chat/completions',
      model: 'my-local-model',
      priority: 3,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: true,
    },
  ],
  quarantinedProviders: [] as { id: string; quarantineUntil: number }[],
  loadProviders: vi.fn(async () => {}),
  saveProvider: vi.fn(async () => {}),
  testConnection: vi.fn(async () => ({ success: false })),
  getProviderTestState: vi.fn(() => null),
});

const uiStoreMocks = {
  setActiveModel: vi.fn(),
};

vi.mock('../../../stores/aiConfig', () => ({
  useAiConfigStore: () => aiConfigStoreState,
}));

vi.mock('../../settings/stores/settings.store', () => ({
  useSettingsStore: () => settingsStoreState,
}));

vi.mock('../../../stores/ui.store', () => ({
  useUIStore: () => uiStoreMocks,
}));

vi.mock('../../settings/composables/useLocalAIEngine', () => ({
  getLocalEngineSessionState: () => ({
    verifiedInference: ref(null),
  }),
}));

import { useComposerModels } from '../composables/useComposerModels';

function loadComposerModelSelector() {
  const fullPath = path.resolve(__dirname, './ComposerModelSelector.vue');
  const source = fs.readFileSync(fullPath, 'utf8');
  const { descriptor, errors } = parseSfc(source, { filename: fullPath });
  if (errors?.length) {
    throw new Error(`SFC parse error: ${errors.map(String).join('; ')}`);
  }
  const compiled = compileScript(descriptor, {
    id: fullPath,
    isProd: false,
    inlineTemplate: false,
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

  const IconStub = defineComponent({
    name: 'ComposerProviderIcon',
    props: { provider: { type: String, default: 'local' } },
    render() {
      return h('span', { class: 'icon-stub' });
    },
  });

  const customRequire = (specifier: string) => {
    if (specifier === 'vue') return VueRuntime;
    if (specifier === './ComposerProviderIcon.vue') return IconStub;
    throw new Error(`Unexpected import in ComposerModelSelector.vue: ${specifier}`);
  };

  const mod = { exports: {} as Record<string, any> };
  const fn = new Function('require', 'module', 'exports', transpiled.outputText);
  fn(customRequire, mod, mod.exports);
  return mod.exports.default as any;
}

function loadComposerModelSelectorForSSR() {
  const fullPath = path.resolve(__dirname, './ComposerModelSelector.vue');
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

  const IconStub = defineComponent({
    name: 'ComposerProviderIcon',
    props: { provider: { type: String, default: 'local' } },
    render() {
      return h('span', { class: 'icon-stub' });
    },
  });

  const customRequire = (specifier: string) => {
    if (specifier === 'vue') return VueRuntime;
    if (specifier === './ComposerProviderIcon.vue') return IconStub;
    throw new Error(`Unexpected import in ComposerModelSelector.vue: ${specifier}`);
  };

  const mod = { exports: {} as Record<string, any> };
  const fn = new Function('require', 'module', 'exports', transpiled.outputText);
  fn(customRequire, mod, mod.exports);
  return mod.exports.default as any;
}

function makeFixtureModels(): ComposerModelOption[] {
  return [
    buildComposerModelOption(
      {
        id: getCanonicalModelId(DEFAULT_BUILTIN_GGUF, 'builtin'),
        name: 'LFM 3 (1.7B)',
        modelKey: DEFAULT_BUILTIN_GGUF,
        provider: 'local',
        isLocal: true,
        localKind: 'builtin',
        pingStatus: 'installed',
        sourceLabel: 'GGUF · На диске (не проверялась)',
      },
      {},
      []
    ),
    buildComposerModelOption(
      {
        id: getCanonicalModelId('llama3.2', 'ollama'),
        name: 'Ollama · Llama 3.2',
        modelKey: 'llama3.2',
        provider: 'ollama',
        isLocal: true,
        localKind: 'ollama',
        pingStatus: 'online',
        sourceLabel: 'Ollama · Сервер онлайн',
      },
      {},
      []
    ),
    buildComposerModelOption(
      {
        id: getCanonicalModelId('gemini-2.5-flash', undefined, 'gemini_main'),
        name: 'Gemini 2.5 Flash',
        modelKey: 'gemini-2.5-flash',
        provider: 'spark',
        providerId: 'gemini_main',
        providerName: 'Gemini',
        isLocal: false,
        pingStatus: 'configured',
        sourceLabel: 'Gemini · Настроена (не проверялась)',
      },
      {},
      []
    ),
    buildComposerModelOption(
      {
        id: getCanonicalModelId('gpt-offline', undefined, 'offline_cloud'),
        name: 'Offline Cloud',
        modelKey: 'gpt-offline',
        provider: 'openai',
        providerId: 'offline_cloud',
        providerName: 'OpenAI',
        isLocal: false,
        offlineExcluded: true,
        pingStatus: 'standby',
        sourceLabel: 'OpenAI · Недоступна в офлайн-режиме',
      },
      {},
      []
    ),
  ];
}

describe('ComposerModelSelector UI selection guards (ARC-147)', () => {
  const builtinId = getCanonicalModelId(DEFAULT_BUILTIN_GGUF, 'builtin');
  const ollamaId = getCanonicalModelId('llama3.2', 'ollama');
  const cloudId = getCanonicalModelId('gemini-2.5-flash', undefined, 'gemini_main');
  const offlineCloudId = getCanonicalModelId('gpt-offline', undefined, 'offline_cloud');

  it('marks builtin and Ollama rows aria-disabled and tabindex=-1 when useLocalLLM=false and enables them when true', async () => {
    const SelectorSSR = loadComposerModelSelectorForSSR();
    const models = makeFixtureModels();

    const htmlOff = await renderToString(
      createSSRApp(
        defineComponent({
          render() {
            return h(SelectorSSR, {
              models,
              activeModel: models[2],
              autoMode: false,
              modelMenuOpen: true,
              useLocalLLM: false,
            });
          },
        })
      )
    );

    expect(htmlOff).toMatch(/aria-disabled="true"[^>]*aria-label="LFM 3 \(1\.7B\) — локальный ИИ отключён/);
    expect(htmlOff).toMatch(/tabindex="-1"[^>]*aria-label="LFM 3 \(1\.7B\) — локальный ИИ отключён/);
    expect(htmlOff).toMatch(/aria-disabled="true"[^>]*aria-label="Ollama · Llama 3\.2 — локальный ИИ отключён/);
    expect(htmlOff).toMatch(/aria-disabled="true"[^>]*aria-label="Offline Cloud — недоступна в офлайн-режиме/);
    expect(htmlOff).toMatch(/tabindex="0"[^>]*aria-label="Gemini 2\.5 Flash/);

    const htmlOn = await renderToString(
      createSSRApp(
        defineComponent({
          render() {
            return h(SelectorSSR, {
              models,
              activeModel: models[0],
              autoMode: false,
              modelMenuOpen: true,
              useLocalLLM: true,
            });
          },
        })
      )
    );

    expect(htmlOn).toMatch(/tabindex="0"[^>]*aria-label="LFM 3 \(1\.7B\)/);
    expect(htmlOn).toMatch(/tabindex="0"[^>]*aria-label="Ollama · Llama 3\.2/);
    expect(htmlOn).not.toContain('локальный ИИ отключён');
    expect(htmlOn).toMatch(/aria-disabled="true"[^>]*aria-label="Offline Cloud — недоступна в офлайн-режиме/);
  });

  it('prevents handleSelectModel and handleSelectEffort from emitting for builtin/Ollama when useLocalLLM=false', () => {
    const Selector = loadComposerModelSelector();
    const models = makeFixtureModels();

    const emittedOff: Array<{ event: string; args: any[] }> = [];
    const setupOff = Selector.setup(
      {
        models,
        activeModel: models[2],
        autoMode: false,
        modelMenuOpen: true,
        useLocalLLM: false,
      },
      {
        emit: (event: string, ...args: any[]) => emittedOff.push({ event, args }),
        expose: () => {},
      }
    );

    setupOff.handleSelectModel(builtinId);
    setupOff.handleSelectModel(ollamaId);
    setupOff.handleSelectModel(offlineCloudId);
    setupOff.onRowMouseEnter(builtinId);
    setupOff.handleSelectEffort('High');
    expect(emittedOff).toEqual([]);

    setupOff.handleSelectModel(cloudId);
    expect(emittedOff.some((e) => e.event === 'select-model' && e.args[0] === cloudId)).toBe(true);

    const emittedOn: Array<{ event: string; args: any[] }> = [];
    const setupOn = Selector.setup(
      {
        models,
        activeModel: models[0],
        autoMode: false,
        modelMenuOpen: true,
        useLocalLLM: true,
      },
      {
        emit: (event: string, ...args: any[]) => emittedOn.push({ event, args }),
        expose: () => {},
      }
    );

    setupOn.handleSelectModel(builtinId);
    setupOn.handleSelectModel(ollamaId);
    expect(emittedOn.filter((e) => e.event === 'select-model').map((e) => e.args[0])).toEqual([builtinId, ollamaId]);
  });
});

describe('useComposerModels selectModel & setModelEffort guards (ARC-147)', () => {
  const builtinId = getCanonicalModelId(DEFAULT_BUILTIN_GGUF, 'builtin');
  const ollamaId = getCanonicalModelId('llama3.2', 'ollama');
  const customLocalId = getCanonicalModelId('my-local-model', undefined, 'custom_local');

  beforeEach(() => {
    vi.clearAllMocks();
    settingsStoreState.useLocalLLM = false;
    settingsStoreState.forcedOfflineMode = false;
    settingsStoreState.localLLMModel = 'builtin';
    settingsStoreState.builtinLLMModel = DEFAULT_BUILTIN_GGUF;
    settingsStoreState.useSmartRouting = true;
    (globalThis as any).window = {
      api: {
        checkBuiltinModel: vi.fn(async () => true),
        checkOllamaOnline: vi.fn(async () => ({ online: true })),
        getAvailableModels: vi.fn(async () => ({ models: ['llama3.2'] })),
      },
    };
  });

  it('excludes builtin/Ollama and forbids selectModel/setModelEffort when useLocalLLM=false without flipping useLocalLLM', async () => {
    const composer = useComposerModels();
    await composer.refreshConnectedModels(true);

    expect(composer.models.value.some((m) => m.id === builtinId)).toBe(false);
    expect(composer.models.value.some((m) => m.id === ollamaId)).toBe(false);
    expect(composer.models.value.some((m) => m.id === customLocalId)).toBe(true);

    await composer.selectModel(builtinId);
    await composer.selectModel(ollamaId);
    composer.setModelEffort(builtinId, 'High');

    expect(settingsStoreState.useLocalLLM).toBe(false);
    expect(uiStoreMocks.setActiveModel).not.toHaveBeenCalled();

    // Selecting a user custom type='local' provider remains allowed
    await composer.selectModel(customLocalId);
    expect(uiStoreMocks.setActiveModel).toHaveBeenCalledTimes(1);
    expect(settingsStoreState.useLocalLLM).toBe(false);
  });

  it('allows selecting builtin GGUF and Ollama when useLocalLLM=true', async () => {
    settingsStoreState.useLocalLLM = true;
    const composer = useComposerModels();
    await composer.refreshConnectedModels(true);

    expect(composer.models.value.some((m) => m.id === builtinId)).toBe(true);
    expect(composer.models.value.some((m) => m.id === ollamaId)).toBe(true);

    await composer.selectModel(ollamaId);
    expect(settingsStoreState.useLocalLLM).toBe(true);
    expect(settingsStoreState.localLLMModel).toBe('llama3.2');
    expect(composer.activeModelId.value).toBe(ollamaId);

    await composer.selectModel(builtinId);
    expect(settingsStoreState.useLocalLLM).toBe(true);
    expect(settingsStoreState.localLLMModel).toBe('builtin');
    expect(settingsStoreState.builtinLLMModel).toBe(DEFAULT_BUILTIN_GGUF);
    expect(composer.activeModelId.value).toBe(builtinId);
  });
});
