import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, ref, computed, watch, nextTick, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate, compileScript } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import {
  useSettingsNav,
  resolveTabAndSection,
  LEGACY_SECTION_MIGRATIONS,
  type SettingsTab
} from './composables/useSettingsNav';
import { searchSettingsInRegistry } from './composables/useSettingsSearch';
import {
  useModelHubSession,
  resetModelHubSessionForTests,
  getQuantCompatibility
} from './composables/useModelHubSession';
import { getLocalEngineSessionState } from './composables/useLocalAIEngine';
import { useSettingsStore } from './stores/settings.store';
import { useAiConfigStore, type AIProvider } from '../../stores/aiConfig';
import { useModelDownloadStore } from '../modelDownload/stores/modelDownload.store';
import { useSettingsVisibility } from './composables/useSettingsVisibility';
import { MODEL_REGISTRY, type ModelType } from './components/sections/model-hub.registry';
import { ProviderManager } from '../../../main/services/llm/providers/provider-manager';
import { SecretVaultService } from '../../../main/services/security/secret-vault.service';
import { getSectionMaxWidthClass } from './config/settings-layout.registry';

function compileSfcTemplate(relativeVuePath: string) {
  const fullPath = path.resolve(__dirname, relativeVuePath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const { descriptor } = parseSfc(source, { filename: fullPath });
  if (!descriptor.template) {
    throw new Error(`No <template> found in ${relativeVuePath}`);
  }
  const compiled = compileTemplate({
    source: descriptor.template.content,
    filename: fullPath,
    id: fullPath,
    compilerOptions: {
      mode: 'function',
      isTS: true,
      expressionPlugins: ['typescript']
    }
  });
  if (compiled.errors?.length) {
    throw new Error(`Template compile error in ${relativeVuePath}: ${compiled.errors.map(String).join('; ')}`);
  }
  const transpiled = ts.transpileModule(compiled.code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None
    }
  });
  return new Function('Vue', transpiled.outputText)(VueRuntime);
}

const StubIcon = defineComponent({
  render() {
    return h('span', { class: 'stub-icon' });
  }
});

describe('SettingsWorkspace Integration Tests (Split Navigation, Telemetry, IPC & ARIA)', () => {
  let pinia: ReturnType<typeof createPinia>;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    resetModelHubSessionForTests();

    const localSession = getLocalEngineSessionState();
    localSession.isOllamaOnline.value = false;
    localSession.checkingOllama.value = false;
    localSession.isBuiltinDownloaded.value = false;
    localSession.checkingBuiltin.value = false;
    localSession.builtinCheckError.value = null;
    localSession.verifiedInference.value = null;

    const storageMap: Record<string, string> = {};
    Object.defineProperty(global, 'localStorage', {
      value: {
        getItem: (k: string) => storageMap[k] ?? null,
        setItem: (k: string, v: string) => {
          storageMap[k] = String(v);
        },
        removeItem: (k: string) => {
          delete storageMap[k];
        },
        clear: () => {
          for (const k of Object.keys(storageMap)) delete storageMap[k];
        }
      },
      writable: true
    });

    const nav = useSettingsNav();
    nav.clearSearch();
    nav.activeTab.value = 'intelligence';
    nav.activeSection.value = 'section-routing';
    nav.sectionScrollPositions.value = {};
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders only one active Intelligence subsection page at a time via real AiSettings.vue and ModelManagerSection.vue templates (Split Navigation)', async () => {
    const nav = useSettingsNav();
    nav.activeTab.value = 'intelligence';

    const aiSettingsRender = compileSfcTemplate('./components/AiSettings.vue');
    const modelManagerRender = compileSfcTemplate('./components/sections/ModelManagerSection.vue');

    const ModelManagerHarness = defineComponent({
      components: {
        SettingsSectionHeader: defineComponent({
          props: ['title', 'statusLabel'],
          setup(props, { slots }) {
            return () =>
              h('header', { 'data-header': props.title }, [
                slots.default ? slots.default() : null,
                slots.summary ? slots.summary() : null
              ]);
          }
        }),
        SettingsGroup: defineComponent({
          props: ['title'],
          setup(props, { slots }) {
            return () => h('div', { 'data-group': props.title }, slots.default ? slots.default() : []);
          }
        }),
        CrossLink: StubIcon,
        ArcSelect: StubIcon,
        ModelCard: defineComponent({
          props: ['model'],
          setup(props) {
            return () => h('article', { 'data-model-id': props.model?.id });
          }
        }),
        Cpu: StubIcon,
        CheckCircle: StubIcon,
        Loader2: StubIcon,
        HardDrive: StubIcon,
        RefreshCw: StubIcon,
        AlertTriangle: StubIcon,
        FolderOpen: StubIcon
      },
      setup() {
        const session = useModelHubSession();
        const activeFilter = ref<ModelType | 'all'>('all');
        const searchQuery = ref('');
        const sortBy = ref<'quality' | 'speed' | 'size'>('quality');
        const sizeFilter = ref<'all' | '<1' | '1-4' | '4-8' | '>8'>('all');
        const onlyCompatible = ref(false);
        const filters = [
          { id: 'all', name: 'Все' },
          { id: 'llm-gguf', name: 'LLM' },
          { id: 'stt-streaming', name: 'STT' },
          { id: 'tts', name: 'TTS' }
        ];
        const totalModelsCount = computed(() => MODEL_REGISTRY.length);
        const filteredModels = computed(() =>
          MODEL_REGISTRY.filter((m) =>
            !onlyCompatible.value || session.targetMemoryGb.value === null
              ? true
              : m.quants.some(
                  (q) => getQuantCompatibility(q.minRamGb, session.targetMemoryGb.value) === 'COMPATIBLE'
                )
          )
        );
        return {
          ...session,
          activeFilter,
          searchQuery,
          sortBy,
          sizeFilter,
          setSortBy: (val: string) => { sortBy.value = val as 'quality' | 'speed' | 'size'; },
          setSizeFilter: (val: string) => { sizeFilter.value = val as 'all' | '<1' | '1-4' | '4-8' | '>8'; },
          onlyCompatible,
          filters,
          resetFilters: () => {},
          totalModelsCount,
          canOpenDataFolder: computed(() => false),
          openDataFolder: () => {},
          hasAnyActiveDownload: computed(() => session.downloadStore.isDownloading),
          activeDownloadLabel: computed(() => session.downloadStore.currentFilename || 'модель'),
          activeDownloadPercent: computed(() => session.downloadStore.progressPercent),
          modelsHeaderStatus: computed(() => ({ label: 'НА ДИСКЕ: 0', tone: 'ok' })),
          diskBannerStyle: computed(() => ({
            iconCls: '',
            title: 'Хранилище синхронизировано',
            subtitle: 'Ожидание'
          })),
          filteredModels,
          HardDrive: StubIcon
        };
      },
      render: modelManagerRender
    });

    const AiSettingsHarness = defineComponent({
      components: {
        RoutingSection: defineComponent({
          setup() {
            return () => h('section', { id: 'section-routing' }, 'Routing Workspace');
          }
        }),
        ProvidersSection: defineComponent({
          setup() {
            return () => h('section', { id: 'section-providers' }, 'Providers Workspace');
          }
        }),
        LocalAISection: defineComponent({
          setup() {
            return () => h('section', { id: 'section-local-ai' }, 'Local AI Workspace');
          }
        }),
        ModelManagerSection: ModelManagerHarness
      },
      setup() {
        const VALID_SECTIONS = [
          'section-routing',
          'section-providers',
          'section-local-ai',
          'section-models'
        ] as const;
        const currentSectionId = computed(() => {
          const resolved = resolveTabAndSection('intelligence', nav.activeSection.value);
          return resolved.tab === 'intelligence' &&
            (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)
            ? resolved.sectionId
            : 'section-routing';
        });
        return {
          scrollContainer: ref(null),
          currentSectionId,
          onScroll: () => {}
        };
      },
      render: aiSettingsRender
    });

    const renderAiWorkspace = async () => {
      const app = createSSRApp(AiSettingsHarness);
      app.use(pinia);
      return await renderToString(app);
    };

    nav.activeSection.value = 'section-routing';
    const routerHtml = await renderAiWorkspace();
    expect(routerHtml).toContain('id="section-routing"');
    expect(routerHtml).not.toContain('id="section-providers"');
    expect(routerHtml).not.toContain('id="section-local-ai"');
    expect(routerHtml).not.toContain('id="section-models"');

    nav.activeSection.value = 'section-providers';
    const providersHtml = await renderAiWorkspace();
    expect(providersHtml).toContain('id="section-providers"');
    expect(providersHtml).not.toContain('id="section-routing"');
    expect(providersHtml).not.toContain('id="section-local-ai"');

    nav.activeSection.value = 'section-local-ai';
    const localHtml = await renderAiWorkspace();
    expect(localHtml).toContain('id="section-local-ai"');
    expect(localHtml).not.toContain('id="section-providers"');
    expect(localHtml).not.toContain('id="section-models"');

    nav.activeSection.value = 'section-models';
    const modelsHtml = await renderAiWorkspace();
    expect(modelsHtml).toContain('id="section-models"');
    expect(modelsHtml).toContain('Установлено ОЗУ');
    expect(modelsHtml).toContain('Поиск модели или вендора...');
    expect(modelsHtml).not.toContain('id="section-routing"');
  });

  it('persists and restores scrollTop independently per Intelligence subsection page', async () => {
    const nav = useSettingsNav();
    nav.activeTab.value = 'intelligence';
    nav.activeSection.value = 'section-routing';

    const mockContainer: any = {
      scrollTop: 345,
      scrollHeight: 1600,
      clientHeight: 800,
      scrollTo: vi.fn(({ top }: { top: number }) => {
        mockContainer.scrollTop = top;
      }),
      getBoundingClientRect: () => ({ top: 0, height: 800 })
    };

    const mockSectionEl: any = {
      id: 'section-routing',
      closest: (sel: string) => (sel === '.settings-scroll-container' ? mockContainer : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      classList: { add: vi.fn(), remove: vi.fn() },
      getBoundingClientRect: () => ({ top: 0, height: 600 })
    };

    vi.stubGlobal('document', {
      getElementById: (id: string) => {
        mockSectionEl.id = id;
        return mockSectionEl;
      },
      querySelector: (sel: string) => (sel === '.settings-scroll-container' ? mockContainer : null),
      querySelectorAll: () => []
    });

    // User scrolls on section-routing to 345px
    nav.handleViewScroll('intelligence', { currentTarget: mockContainer } as unknown as Event);
    expect(nav.getSectionScroll('section-routing')).toBe(345);

    // Navigate to section-providers (starts at 0px) and scroll to 610px
    await nav.navigateToSection('intelligence', 'section-providers');
    expect(mockContainer.scrollTop).toBe(0);
    mockContainer.scrollTop = 610;
    nav.handleViewScroll('intelligence', { currentTarget: mockContainer } as unknown as Event);
    expect(nav.getSectionScroll('section-providers')).toBe(610);

    // Navigate back to section-routing -> scrollTop is restored to 345px
    await nav.navigateToSection('intelligence', 'section-routing');
    expect(mockContainer.scrollTop).toBe(345);
  });

  it('executes search jump to matching subsection and highlights target setting DOM node', async () => {
    vi.useFakeTimers();
    try {
      const nav = useSettingsNav();
      const settingsStore = useSettingsStore();

      const mockContainer: any = {
        scrollTop: 0,
        scrollTo: vi.fn(),
        getBoundingClientRect: () => ({ top: 0, height: 800 })
      };

      const highlightedRow: any = {
        classList: {
          add: vi.fn(),
          remove: vi.fn()
        },
        closest: () => mockContainer,
        getBoundingClientRect: () => ({ top: 180, height: 48 })
      };

      const mockSectionEl: any = {
        closest: () => mockContainer,
        querySelector: () => highlightedRow,
        querySelectorAll: () => [highlightedRow],
        classList: { add: vi.fn(), remove: vi.fn() },
        getBoundingClientRect: () => ({ top: 0, height: 600 })
      };

      vi.stubGlobal('document', {
        getElementById: () => mockSectionEl,
        querySelector: () => highlightedRow,
        querySelectorAll: () => [highlightedRow]
      });

      nav.searchQuery.value = 'smart routing';
      expect(nav.detailedSearchResults.value.length).toBeGreaterThan(0);

      nav.jumpToFirstResult();
      await nextTick();
      vi.advanceTimersByTime(60);

      expect(nav.activeTab.value).toBe('intelligence');
      expect(nav.activeSection.value).toBe('section-routing');
      expect(highlightedRow.classList.add).toHaveBeenCalledWith('search-highlight');

      // Highlight cleans up after 2000ms
      vi.advanceTimersByTime(2100);
      expect(highlightedRow.classList.remove).toHaveBeenCalledWith('search-highlight');
      expect(settingsStore.pendingHighlightId).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('invalidates provider verification on same-length API key replacement across masked reloads (P0.1 + GeminiKeyModal flow)', async () => {
    const aiStore = useAiConfigStore();
    const nav = useSettingsNav();

    // Verify GeminiKeyModal.vue explicitly clears provider test state before saveProvider
    const geminiModalSource = fs.readFileSync(
      path.resolve(__dirname, './components/sections/providers/GeminiKeyModal.vue'),
      'utf8'
    );
    expect(geminiModalSource).toContain('aiStore.clearProviderTestState(providerId)');

    const vaultSecrets = new Map<string, string>();
    const savedProviders = new Map<string, AIProvider>();

    const initialKey = 'AIzaSyKeyVersion1_0000000000000000000000';
    const replacedSameLenKey = 'AIzaSyKeyVersion2_9999999999999999999999';
    expect(initialKey.length).toBe(replacedSameLenKey.length);

    const baseProvider: AIProvider = {
      id: 'gemini-cloud',
      name: 'Google Gemini',
      type: 'cloud',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: initialKey,
      model: 'gemini-2.5-flash',
      priority: 1,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: true
    };
    savedProviders.set(baseProvider.id, { ...baseProvider });
    vaultSecrets.set(`ai_provider_key_${baseProvider.id}`, initialKey);

    vi.stubGlobal('window', {
      api: {
        getAiProviders: vi.fn(async () => {
          return Array.from(savedProviders.values()).map((p) => ({
            ...p,
            apiKey: vaultSecrets.has(`ai_provider_key_${p.id}`) ? '••••••••••••••••' : ''
          }));
        }),
        saveAiProvider: vi.fn(async (p: AIProvider) => {
          if (p.apiKey && p.apiKey !== '••••••••••••••••') {
            vaultSecrets.set(`ai_provider_key_${p.id}`, p.apiKey);
          }
          savedProviders.set(p.id, { ...p, apiKey: '' });
          return true;
        }),
        testAiConnection: vi.fn(async () => ({ success: true }))
      }
    });

    // 1. Test connection with initialKey -> verified
    await aiStore.saveProvider({ ...baseProvider, apiKey: initialKey });
    const testedRes = await aiStore.testConnection(aiStore.providers[0]);
    expect(testedRes.success).toBe(true);
    expect(aiStore.getProviderTestState(aiStore.providers[0])?.status).toBe('success');
    expect(nav.aiSectionStatuses.value?.['section-providers'].label).toBe('ПРОВЕРЕНО: 1');

    // 2. Reloading providers returns '••••••••••••••••' -> verification remains intact for unchanged key
    await aiStore.loadProviders();
    expect(aiStore.providers[0].apiKey).toBe('••••••••••••••••');
    expect(aiStore.getProviderTestState(aiStore.providers[0])?.status).toBe('success');

    // 3. Replace API key with another key of the EXACT same length (via GeminiKeyModal saveProvider)
    aiStore.clearProviderTestState(baseProvider.id);
    await aiStore.saveProvider({
      ...aiStore.providers[0],
      apiKey: replacedSameLenKey
    });

    expect(aiStore.providers[0].apiKey).toBe('••••••••••••••••');
    expect(aiStore.getProviderTestState(aiStore.providers[0])).toBeNull();
    expect(nav.aiSectionStatuses.value?.['section-providers'].label).toBe('НЕ ПРОВЕРЕНО');

    // 4. Even if clearProviderTestState was NOT called before saveProvider, digest change invalidates state
    await aiStore.testConnection(aiStore.providers[0]);
    expect(aiStore.getProviderTestState(aiStore.providers[0])?.status).toBe('success');

    const thirdSameLenKey = 'AIzaSyKeyVersion3_7777777777777777777777';
    expect(thirdSameLenKey.length).toBe(replacedSameLenKey.length);
    await aiStore.saveProvider({
      ...aiStore.providers[0],
      apiKey: thirdSameLenKey
    });
    expect(aiStore.getProviderTestState(aiStore.providers[0])).toBeNull();
  });

  it('preserves GGUF and STT download progress across subsection unmounts and handles completion, error, and cancellation (P0.2)', async () => {
    let ggufProgressCallback: ((data: any) => void) | null = null;
    let sttProgressCallback: ((data: any) => void) | null = null;
    let resolveGgufDownload: ((val: any) => void) | null = null;

    vi.stubGlobal('window', {
      api: {
        getSystemMetrics: vi.fn().mockResolvedValue({ memoryTotalMb: 16384, vramTotalMb: 0 }),
        checkBuiltinModel: vi.fn().mockResolvedValue(false),
        listSttModels: vi.fn().mockResolvedValue([]),
        getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'stopped' }),
        onModelDownloadProgress: vi.fn((cb: (data: any) => void) => {
          ggufProgressCallback = cb;
          return () => {};
        }),
        onSttDownloadProgress: vi.fn((cb: (data: any) => void) => {
          sttProgressCallback = cb;
          return () => {};
        }),
        downloadBuiltinModel: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveGgufDownload = resolve;
            })
        ),
        cancelBuiltinModelDownload: vi.fn().mockResolvedValue({ success: true }),
        cancelSttDownload: vi.fn().mockResolvedValue({ success: true, cancelled: true }),
        downloadSttModel: vi.fn().mockResolvedValue({ success: true })
      }
    });

    const hub = useModelHubSession();
    const downloadStore = useModelDownloadStore();
    const nav = useSettingsNav();

    await hub.initializeSession();
    expect(ggufProgressCallback).toBeTypeOf('function');
    expect(sttProgressCallback).toBeTypeOf('function');

    // Start GGUF download on section-models
    nav.activeSection.value = 'section-models';
    const ggufQuantId = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
    const downloadPromise = hub.downloadQuant('llm-gguf', ggufQuantId);

    // User switches away from section-models to section-routing and section-providers (unmounting ModelManagerSection & LocalAISection)
    nav.activeSection.value = 'section-routing';
    await nextTick();
    nav.activeSection.value = 'section-providers';
    await nextTick();

    // Emit GGUF progress while on section-providers (App.vue updates downloadStore; session listener updates session state)
    downloadStore.updateProgress(195 * 1024 * 1024, 390 * 1024 * 1024, ggufQuantId);
    ggufProgressCallback!({
      filename: ggufQuantId,
      bytes_done: 195 * 1024 * 1024,
      total_bytes: 390 * 1024 * 1024
    });

    expect(downloadStore.isDownloading).toBe(true);
    expect(hub.isQuantDownloading(ggufQuantId)).toBe(true);
    expect(hub.getQuantProgress(ggufQuantId)).toBe(50);
    expect(nav.aiSectionStatuses.value?.['section-models'].label).toBe('ЗАГРУЗКА...');

    // Emit STT progress while still on section-providers
    sttProgressCallback!({
      modelId: 'sherpa-zipformer-ru',
      status: 'downloading',
      percent: 65
    });
    expect(hub.isQuantDownloading('zipformer-ru')).toBe(true);
    expect(hub.getQuantProgress('zipformer-ru')).toBe(65);

    // Cancel active download and verify cleanup
    await hub.cancelActiveDownload();
    expect((window.api as any).cancelBuiltinModelDownload).toHaveBeenCalledTimes(1);
    expect((window.api as any).cancelSttDownload).toHaveBeenCalledWith('zipformer-ru');
    expect(downloadStore.isDownloading).toBe(false);
    expect(hub.isQuantDownloading('zipformer-ru')).toBe(false);

    resolveGgufDownload!({ success: false, cancelled: true });
    await downloadPromise;

    // Emit GGUF download error and verify error propagation
    ggufProgressCallback!({
      filename: ggufQuantId,
      bytes_done: 0,
      total_bytes: 0,
      error: 'Сетевой сбой при скачивании весов'
    });
    expect(hub.downloadActionError.value).toBe('Сетевой сбой при скачивании весов');
  });

  it('maintains valid disclosure ARIA navigation and region landmarks across desktop, active search, and mobile modes via real SettingsPanel.vue & SettingsMenu.vue templates', async () => {
    const nav = useSettingsNav();
    const store = useSettingsStore();
    const { isCompactMode, toggleCompactMode } = useSettingsVisibility();

    const settingsMenuRender = compileSfcTemplate('./components/SettingsMenu.vue');
    const settingsPanelRender = compileSfcTemplate('./components/SettingsPanel.vue');

    const SettingsMenuHarness = defineComponent({
      props: { isMobile: { type: Boolean, default: false } },
      components: {
        Sliders: StubIcon,
        Search: StubIcon,
        X: StubIcon,
        ChevronDown: StubIcon,
        ArrowLeft: StubIcon
      },
      setup() {
        return {
          store,
          isCompactMode,
          toggleCompactMode,
          searchInputRef: ref(null),
          searchQuery: nav.searchQuery,
          detailedSearchResults: nav.detailedSearchResults,
          isIndexReady: ref(true),
          SETTINGS_MENU: nav.SETTINGS_MENU.map((c) => ({ ...c, icon: StubIcon })),
          activeTab: nav.activeTab,
          activeSection: nav.activeSection,
          expandedCategory: nav.expandedCategory,
          aiSectionStatuses: nav.aiSectionStatuses,
          categoryLabel: nav.categoryLabel,
          sectionLabel: nav.sectionLabel,
          clearSearch: nav.clearSearch,
          handleSearchEnter: () => {},
          selectSearchResult: () => {},
          handleCategoryClick: (id: SettingsTab) => nav.toggleExpandedCategory(id),
          onCategoryKeydown: () => {},
          handleSectionClick: (tab: SettingsTab, secId: string) => nav.navigateToSection(tab, secId),
          isSectionActive: (tab: SettingsTab, secId: string) =>
            nav.activeTab.value === tab && nav.activeSection.value === secId,
          statusDotClass: () => 'bg-[var(--status-ok)]',
          exitToCore: () => {}
        };
      },
      render: settingsMenuRender
    });

    const createPanelHarness = (isMobileVal: boolean, initialMobileView: 'menu' | 'content') => {
      return defineComponent({
        components: {
          SettingsMenu: SettingsMenuHarness,
          ChevronLeft: StubIcon,
          ConflictBanner: StubIcon,
          GeneralSettingsSection: StubIcon,
          VoiceSettings: StubIcon,
          AiSettings: StubIcon,
          PerformanceSettings: StubIcon,
          UpdatesHistorySection: StubIcon,
          SettingsSkeleton: StubIcon
        },
        setup() {
          const isMobile = ref(isMobileVal);
          const mobileView = ref<'menu' | 'content'>(initialMobileView);
          const currentActiveCategoryLabel = computed(() => {
            const cat = nav.SETTINGS_MENU.find((c) => c.id === nav.activeTab.value);
            if (!cat) return store.language === 'EN' ? 'Settings' : 'Настройки';
            return store.language === 'EN' ? cat.labelEn : cat.labelRu;
          });
          const currentActiveSectionLabel = computed(() => 'Маршрутизация моделей');
          return {
            store,
            activeTab: nav.activeTab,
            activeSection: nav.activeSection,
            searchQuery: nav.searchQuery,
            isCompactMode,
            isMobile,
            mobileView,
            currentActiveCategoryLabel,
            currentActiveSectionLabel,
            activeConflicts: computed(() => []),
            onSearchNavigate: () => {
              if (isMobile.value) mobileView.value = 'content';
            }
          };
        },
        render: settingsPanelRender
      });
    };

    nav.activeTab.value = 'intelligence';
    nav.activeSection.value = 'section-routing';
    nav.setExpandedCategory('intelligence');
    nav.searchQuery.value = '';

    // 1. Desktop disclosure pattern: no tablist/tab/tabpanel/roving tabindex, always-present submenus, region landmark
    const desktopApp = createSSRApp(createPanelHarness(false, 'menu'));
    desktopApp.use(pinia);
    const desktopHtml = await renderToString(desktopApp);

    expect(desktopHtml).not.toContain('role="tablist"');
    expect(desktopHtml).not.toContain('role="tab"');
    expect(desktopHtml).not.toContain('aria-selected=');
    expect(desktopHtml).not.toContain('tabindex="-1"');
    expect(desktopHtml).not.toContain('role="tabpanel"');
    expect(desktopHtml).not.toContain('aria-labelledby=');
    expect(desktopHtml).toContain('aria-label="Настройки"');
    expect(desktopHtml).toContain('aria-expanded="true"');
    expect(desktopHtml).toContain('aria-controls="submenu-intelligence"');
    expect(desktopHtml).toContain('aria-current="page"');
    expect(desktopHtml).toContain('role="region"');
    expect(desktopHtml).toContain('aria-label="Интеллект"');

    // Every category's aria-controls submenu container exists in DOM via v-show (never dangling)
    for (const cat of nav.SETTINGS_MENU) {
      expect(desktopHtml).toContain(`id="submenu-${cat.id}"`);
    }

    expect(desktopHtml).toContain('font-sans');
    expect(desktopHtml).toContain('Базовые');
    expect(desktopHtml).not.toContain('uppercase font-mono');

    // 2. Active search mode keeps region landmark with aria-label
    nav.searchQuery.value = 'маршрутизация';
    const searchApp = createSSRApp(createPanelHarness(false, 'menu'));
    searchApp.use(pinia);
    const searchHtml = await renderToString(searchApp);

    expect(searchHtml).not.toContain('role="tablist"');
    expect(searchHtml).toContain('role="region"');
    expect(searchHtml).toContain('aria-label="Интеллект"');

    // 3. Mobile content mode preserves region landmark with aria-label and 44px Human Layer back button
    nav.searchQuery.value = '';
    const mobileContentApp = createSSRApp(createPanelHarness(true, 'content'));
    mobileContentApp.use(pinia);
    const mobileHtml = await renderToString(mobileContentApp);

    expect(mobileHtml).not.toContain('role="tablist"');
    expect(mobileHtml).toContain('role="region"');
    expect(mobileHtml).toContain('aria-label="Интеллект"');
    expect(mobileHtml).toContain('min-h-[44px]');
    expect(mobileHtml).toContain('min-w-[44px]');
    expect(mobileHtml).toContain('font-sans font-medium');
    expect(mobileHtml).toContain('Разделы');

    // 4. Mobile 2-tap contract: toggling a category does not change activeTab or activeSection
    nav.toggleExpandedCategory('system');
    expect(nav.expandedCategory.value).toBe('system');
    expect(nav.activeTab.value).toBe('intelligence');
    expect(nav.activeSection.value).toBe('section-routing');
  });

  it('resolves legacy search aliases for diagnostics export and app updates to canonical IDs', () => {
    const exportSearch = searchSettingsInRegistry('general.diagnostics.export');
    expect(exportSearch.detailedResults.some(r => r.id === 'system.diag.export_json' && r.categoryTab === 'system' && r.sectionId === 'section-diagnostics')).toBe(true);

    const updatesSearch = searchSettingsInRegistry('general.app.updates');
    expect(updatesSearch.detailedResults.some(r => r.id === 'updates.app.check' && r.categoryTab === 'updates' && r.sectionId === 'section-updates-latest')).toBe(true);
  });

  it('mounts all 5 real category shells with all 20 real target components and renders only the active canonical section ID', async () => {
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      api: undefined
    });

    const NestedUiStub = defineComponent({
      setup(_props, { slots }) {
        return () =>
          h('div', { class: 'stub-nested' }, [
            slots.actions?.(),
            slots.badge?.(),
            slots.summary?.(),
            slots.default?.()
          ]);
      }
    });

    const lucideIconStubs = new Proxy(
      { __esModule: true },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
          if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
          return StubIcon;
        }
      }
    );

    const tsModuleLoaders: Record<string, () => Promise<unknown>> = {
      './composables/useSettingsNav': () => import('./composables/useSettingsNav'),
      './stores/settings.store': () => import('./stores/settings.store'),
      './config/releases.registry': () => import('./config/releases.registry'),
      './config/settings-layout.registry': () => import('./config/settings-layout.registry'),
      './logic/updates-status': () => import('./logic/updates-status'),
      '../../assets/styles/theme-palettes.tokens': () => import('../../assets/styles/theme-palettes.tokens'),
      '../../components/widgets/presets': () => import('../../components/widgets/presets'),
      '../../services/hotkeys.service': () => import('../../services/hotkeys.service'),
      '../../stores/aiConfig': () => import('../../stores/aiConfig'),
      './composables/useLocalAIEngine': () => import('./composables/useLocalAIEngine'),
      './logic/ai-status': () => import('./logic/ai-status'),
      './logic/provider-validation': () => import('./logic/provider-validation'),
      './composables/useProviderInspectorDraft': () => import('./composables/useProviderInspectorDraft'),
      './composables/useModelHubSession': () => import('./composables/useModelHubSession'),
      './composables/useModelManagerConfig': () => import('./composables/useModelManagerConfig'),
      '../../stores/ui.store': () => import('../../stores/ui.store'),
      './composables/useSttStatus': () => import('./composables/useSttStatus'),
      './logic/voice-status': () => import('./logic/voice-status'),
      './composables/useTtsSection': () => import('./composables/useTtsSection'),
      '../../composables/useVoice': () => import('../../composables/useVoice'),
      './composables/useMicTest': () => import('./composables/useMicTest'),
      './logic/graphics-presets': () => import('./logic/graphics-presets'),
      './logic/diagnostic-execution-lock': () => import('./logic/diagnostic-execution-lock'),
      '../../stores/system.store': () => import('../../stores/system.store'),
      './composables/usePerformanceTest': () => import('./composables/usePerformanceTest'),
      './composables/useRenderBottleneckDiag': () => import('./composables/useRenderBottleneckDiag'),
      './components/sections/system/diagnostic-center.config': () =>
        import('./components/sections/system/diagnostic-center.config'),
      './components/sections/system/storage-db-presentation': () =>
        import('./components/sections/system/storage-db-presentation'),
      '../../../shared/config/build-metadata': () => import('../../../shared/config/build-metadata')
    };

    const tsModulesByAbsPath = new Map<string, unknown>();
    await Promise.all(
      Object.entries(tsModuleLoaders).map(async ([rel, loader]) => {
        tsModulesByAbsPath.set(path.resolve(__dirname, rel), await loader());
      })
    );

    const compiledVueByAbsPath = new Map<string, ReturnType<typeof defineComponent>>();

    const compileRealSfcComponent = (relativeVuePath: string) => {
      const fullPath = path.resolve(__dirname, relativeVuePath);
      const source = fs.readFileSync(fullPath, 'utf8');
      const { descriptor, errors } = parseSfc(source, { filename: fullPath });
      if (errors?.length) {
        throw new Error(`SFC parse error in ${relativeVuePath}: ${errors.map(String).join('; ')}`);
      }
      if (!descriptor.scriptSetup && !descriptor.script) {
        throw new Error(`No <script> block found in ${relativeVuePath}`);
      }
      if (!descriptor.template) {
        throw new Error(`No <template> found in ${relativeVuePath}`);
      }

      const compiledScript = compileScript(descriptor, {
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

      const scriptSource = compiledScript.content.replace(/\bimport\.meta\.env\.DEV\b/g, 'false');
      const transpiled = ts.transpileModule(scriptSource, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.CommonJS,
          esModuleInterop: true
        }
      });

      const customRequire = (specifier: string) => {
        if (specifier === 'vue') return VueRuntime;
        if (specifier === 'lucide-vue-next') return lucideIconStubs;
        const resolvedAbs = path.resolve(path.dirname(fullPath), specifier);
        if (specifier.endsWith('.vue')) {
          return compiledVueByAbsPath.get(resolvedAbs) ?? NestedUiStub;
        }
        if (tsModulesByAbsPath.has(resolvedAbs)) {
          return tsModulesByAbsPath.get(resolvedAbs);
        }
        throw new Error(
          `Unmapped module import "${specifier}" (resolved: ${resolvedAbs}) from ${relativeVuePath}`
        );
      };

      const mod = { exports: {} as Record<string, unknown> };
      const fn = new Function('require', 'module', 'exports', transpiled.outputText);
      fn(customRequire, mod, mod.exports);

      const component = mod.exports.default as ReturnType<typeof defineComponent> | undefined;
      if (!component) {
        throw new Error(`No default export produced for ${relativeVuePath}`);
      }
      compiledVueByAbsPath.set(fullPath, component);
      return component;
    };

    // Compile embedded legacy action components first so real DiagnosticsSection and UpdatesHistorySection mount them
    const realEmbeddedComponents = [
      './components/sections/general/DiagnosticsExportSection.vue',
      './components/sections/general/AppUpdatesSection.vue'
    ];
    for (const rel of realEmbeddedComponents) {
      compileRealSfcComponent(rel);
    }

    // Compile 18 standalone real target subsection SFCs (UpdatesHistorySection serves both updates IDs)
    const realSubsectionComponents = [
      './components/sections/general/QuickCoreSection.vue',
      './components/sections/general/AppearanceSection.vue',
      './components/sections/general/TabNavigationSection.vue',
      './components/sections/general/WidgetControlsSection.vue',
      './components/sections/general/HotkeysSection.vue',
      './components/sections/general/VkIntegrationsSection.vue',
      './components/sections/RoutingSection.vue',
      './components/sections/ProvidersSection.vue',
      './components/sections/LocalAISection.vue',
      './components/sections/ModelManagerSection.vue',
      './components/sections/STTSection.vue',
      './components/sections/TTSSection.vue',
      './components/sections/voice/VoiceAudioSection.vue',
      './components/sections/system/GraphicsReactorSection.vue',
      './components/sections/system/PerformanceOptionsSection.vue',
      './components/sections/system/DiagnosticsSection.vue',
      './components/sections/system/SafetySecuritySection.vue',
      './components/sections/system/StorageDataSection.vue'
    ];
    for (const rel of realSubsectionComponents) {
      compileRealSfcComponent(rel);
    }

    // Compile all 5 real category shells after their real target subsections
    const wrapperComponents: Record<SettingsTab, ReturnType<typeof defineComponent>> = {
      core: compileRealSfcComponent('./components/sections/GeneralSettingsSection.vue'),
      intelligence: compileRealSfcComponent('./components/AiSettings.vue'),
      voice: compileRealSfcComponent('./components/VoiceSettings.vue'),
      system: compileRealSfcComponent('./components/PerformanceSettings.vue'),
      updates: compileRealSfcComponent('./components/UpdatesHistorySection.vue')
    };

    expect(compiledVueByAbsPath.size).toBe(25);

    const nav = useSettingsNav();
    const expectedIds = nav.SETTINGS_MENU.flatMap((cat) =>
      cat.sections.map((sec) => ({ tab: cat.id, sectionId: sec.id }))
    );
    expect(expectedIds).toHaveLength(20);

    const extractHtmlIds = (markup: string): Set<string> => {
      const ids = new Set<string>();
      for (const tagMatch of markup.matchAll(/<[a-zA-Z][^>]*>/g)) {
        for (const idMatch of tagMatch[0].matchAll(/\sid="([^"]+)"/g)) {
          ids.add(idMatch[1]);
        }
      }
      return ids;
    };

    const extractSectionRootIds = (markup: string): string[] =>
      Array.from(markup.matchAll(/<section\b[^>]*\sid="([^"]+)"/g), (match) => match[1]);

    // Regression: fallthrough attributes such as sectionid or data-id must never match as HTML id attributes
    const regressionHtml =
      '<div sectionid="section-appearance" data-id="section-widgets" id="section-quick"></div>';
    const regressionIds = extractHtmlIds(regressionHtml);
    expect(Array.from(regressionIds)).toEqual(['section-quick']);
    expect(regressionIds.has('section-appearance')).toBe(false);
    expect(regressionIds.has('section-widgets')).toBe(false);
    expect(
      extractSectionRootIds('<section sectionid="section-appearance" data-id="section-widgets" id="section-quick"></section>')
    ).toEqual(['section-quick']);

    const legacyIds = Object.keys(LEGACY_SECTION_MIGRATIONS);

    for (const { tab, sectionId } of expectedIds) {
      await nav.navigateToSection(tab, sectionId);
      expect(nav.activeTab.value).toBe(tab);
      expect(nav.activeSection.value).toBe(sectionId);

      const app = createSSRApp(wrapperComponents[tab]);
      app.use(pinia);
      const html = await renderToString(app);

      // Exactly one <section id="..."> must be rendered and it must match the active canonical sectionId
      const renderedSectionTagIds = extractSectionRootIds(html);
      expect(renderedSectionTagIds, `Expected only <section id="${sectionId}"> for tab "${tab}"`).toEqual([
        sectionId
      ]);

      const renderedHtmlIds = extractHtmlIds(html);

      // None of the other 19 canonical IDs or 7 legacy alias IDs may appear as actual id attributes in rendered DOM
      const forbiddenIds = [
        ...expectedIds.map((entry) => entry.sectionId).filter((id) => id !== sectionId),
        ...legacyIds
      ];
      for (const forbiddenId of forbiddenIds) {
        expect(
          renderedHtmlIds.has(forbiddenId),
          `Unexpected id="${forbiddenId}" rendered while active section is "${sectionId}"`
        ).toBe(false);
      }

      // Real embedded legacy actions must remain present without leaking legacy section IDs
      if (sectionId === 'section-diagnostics') {
        expect(renderedHtmlIds.has('system.diag.export_json')).toBe(true);
        expect(renderedHtmlIds.has('general.diagnostics.export')).toBe(true);
        expect(renderedHtmlIds.has('section-diagnostics-export')).toBe(false);
      }
      if (sectionId === 'section-updates-latest') {
        expect(renderedHtmlIds.has('updates.app.check')).toBe(true);
        expect(renderedHtmlIds.has('section-app-updates')).toBe(false);
      }

      // P2/P3/P4 wrappers apply canonical max-width class from settings-layout.registry
      if (tab === 'core' || tab === 'system' || tab === 'voice' || tab === 'intelligence') {
        expect(html).toContain(getSectionMaxWidthClass(sectionId));
      }
    }
  });

  it('integrates renderer useAiConfigStore with real main-process ProviderManager and SecretVaultService (P2.11)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-settings-ipc-test-'));
    const vaultPath = path.join(tmpDir, 'secrets.vault.json');
    const providersPath = path.join(tmpDir, 'ai-providers.json');

    try {
      const realVault = new SecretVaultService(vaultPath);
      const realProviderManager = new ProviderManager(providersPath, realVault);
      const aiStore = useAiConfigStore();

      const key1 = 'sk-or-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const key2 = 'sk-or-v1-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      expect(key1.length).toBe(key2.length);

      vi.stubGlobal('window', {
        api: {
          getAiProviders: async () => realProviderManager.getProviders(),
          saveAiProvider: async (p: any) => realProviderManager.saveProvider(p),
          deleteAiProvider: async (id: string) => realProviderManager.deleteProvider(id),
          testAiConnection: async (p: any) => {
            const resolved = realProviderManager.resolveProviderKey(p.id, p.apiKey);
            return {
              success: Boolean(resolved.status === 'ok' && resolved.value?.startsWith('sk-or-v1-'))
            };
          }
        }
      });

      await aiStore.loadProviders();
      expect(aiStore.providers.length).toBeGreaterThan(0);
      const openrouter = aiStore.providers[0];

      // Save key1 through real ProviderManager + SecretVaultService
      await aiStore.saveProvider({ ...openrouter, apiKey: key1 });
      expect(aiStore.providers[0].apiKey).toBe('••••••••••••••••');
      expect(realVault.resolveProviderApiKey(openrouter.id).value).toBe(key1);

      // Test connection using masked provider in UI -> resolves real secret in main process
      const testedRes = await aiStore.testConnection(aiStore.providers[0]);
      expect(testedRes.success).toBe(true);
      expect(aiStore.getProviderTestState(aiStore.providers[0])?.status).toBe('success');

      // Replace with key2 of the exact same length -> updates vault and invalidates verified state in renderer
      await aiStore.saveProvider({ ...aiStore.providers[0], apiKey: key2 });
      expect(realVault.resolveProviderApiKey(openrouter.id).value).toBe(key2);
      expect(aiStore.providers[0].apiKey).toBe('••••••••••••••••');
      expect(aiStore.getProviderTestState(aiStore.providers[0])).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('compiles all unified Settings sections and enforces absence of legacy fake placeholders or sublabel bugs', async () => {
    const sectionsToCompile = [
      './components/sections/STTSection.vue',
      './components/sections/TTSSection.vue',
      './components/sections/voice/VoiceAudioSection.vue',
      './components/sections/general/QuickCoreSection.vue',
      './components/sections/general/AppearanceSection.vue',
      './components/sections/general/TabNavigationSection.vue',
      './components/sections/general/WidgetControlsSection.vue',
      './components/sections/general/HotkeysSection.vue',
      './components/sections/general/VkIntegrationsSection.vue',
      './components/sections/general/DiagnosticsExportSection.vue',
      './components/sections/general/AppUpdatesSection.vue',
      './components/sections/system/GraphicsReactorSection.vue',
      './components/sections/system/PerformanceOptionsSection.vue',
      './components/sections/system/DiagnosticsSection.vue',
      './components/sections/system/SafetySecuritySection.vue',
      './components/sections/system/StorageDataSection.vue',
      './components/UpdatesHistorySection.vue',
      './components/primitives/SettingsSummaryStrip.vue'
    ];

    for (const relPath of sectionsToCompile) {
      const renderFn = compileSfcTemplate(relPath);
      expect(renderFn).toBeTypeOf('function');

      const src = fs.readFileSync(path.resolve(__dirname, relPath), 'utf8');
      expect(src).not.toContain('14.2');
      expect(src).not.toContain('sublabel:');
      expect(src).not.toContain("'neutral'");
    }

    const updatesSrc = fs.readFileSync(
      path.resolve(__dirname, './components/UpdatesHistorySection.vue'),
      'utf8'
    );
    expect(updatesSrc).toContain('checkForUpdates');
    expect(updatesSrc).not.toContain('setTimeout(() => {\n    isChecking.value = false');

    const ttsSrc = fs.readFileSync(
      path.resolve(__dirname, './components/sections/TTSSection.vue'),
      'utf8'
    );
    expect(ttsSrc).toContain('useTtsSection');
    expect(ttsSrc).toContain('ttsStatus.headerLabel');
    expect(ttsSrc).toContain('ttsStatus.activeEngineLabel');
    expect(ttsSrc).not.toContain("activeTtsEngine.value = state.provider");

    const summarySrc = fs.readFileSync(
      path.resolve(__dirname, './components/primitives/SettingsSummaryStrip.vue'),
      'utf8'
    );
    expect(summarySrc).toContain('grid-cols-2 lg:grid-cols-4');

    const storageSrc = fs.readFileSync(
      path.resolve(__dirname, './components/sections/system/StorageDataSection.vue'),
      'utf8'
    );
    expect(storageSrc).toContain('Secret Vault');
    expect(storageSrc).toContain('не включаются');
    expect(storageSrc).toContain('повторно');
    expect(storageSrc).not.toContain('полного архива данных');
    expect(storageSrc).not.toContain('полной резервной копии профиля');
  });

  it('renders HotkeysSection collision banner and row conflict badges when bindings collide', async () => {
    const hotkeysRender = compileSfcTemplate('./components/sections/general/HotkeysSection.vue');
    const { detectHotkeyConflicts, normalizeHotkeyCombo } = await import('../../services/hotkeys-conflicts');

    const mockHotkeys = [
      { id: 'voice-ptt', label: 'Push-to-Talk', category: 'global', keys: ['Ctrl+Space'] },
      { id: 'focus-input', label: 'Focus Command Bar', category: 'navigation', keys: ['control+ '] },
      { id: 'clear-chat', label: 'Clear Chat', category: 'chat', keys: ['Ctrl+L'] }
    ];
    const report = detectHotkeyConflicts(mockHotkeys);

    const HotkeysHarness = defineComponent({
      components: {
        Keyboard: StubIcon,
        AlertTriangle: StubIcon,
        SettingsSectionHeader: defineComponent({
          props: ['title', 'statusLabel', 'statusTone'],
          setup(props, { slots }) {
            return () =>
              h('header', { 'data-status': props.statusLabel, 'data-tone': props.statusTone }, [
                slots.summary ? slots.summary() : null
              ]);
          }
        }),
        SettingsGroup: defineComponent({
          setup(_, { slots }) {
            return () => h('div', slots.default ? slots.default() : []);
          }
        }),
        SettingsBlock: defineComponent({
          setup(_, { slots }) {
            return () => h('div', slots.default ? slots.default() : []);
          }
        }),
        SettingsNotice: defineComponent({
          props: ['title', 'tone'],
          setup(props, { slots }) {
            return () =>
              h('div', { 'data-notice': props.tone }, [
                props.title ? h('strong', props.title) : null,
                slots.default ? slots.default() : null
              ]);
          }
        }),
        SettingsRow: defineComponent({
          props: ['label'],
          setup(props, { slots }) {
            return () =>
              h('div', { 'data-row': props.label }, [
                slots.badge ? slots.badge() : null,
                slots.default ? slots.default() : null
              ]);
          }
        })
      },
      setup() {
        return {
          categories: [
            { id: 'global', name: 'Глобальные', desc: '' },
            { id: 'navigation', name: 'Навигация', desc: '' },
            { id: 'chat', name: 'Чат', desc: '' }
          ],
          hotkeys: mockHotkeys,
          conflictReport: report,
          headerStatus: { label: 'НАЙДЕНО 1 КОНФЛ.', tone: 'warn' },
          getHotkeysByCategory: (cat: string) => mockHotkeys.filter((m) => m.category === cat),
          hasCommandConflict: (id: string) => Boolean(report.conflictsByCommandId[id]?.length),
          isComboConflicting: (id: string, combo: string) => {
            const norm = normalizeHotkeyCombo(combo);
            return Boolean(norm && report.conflictsByCommandId[id]?.includes(norm));
          },
          formatSingleCombo: (combo: string) => combo.split('+').join(' + '),
          Keyboard: StubIcon
        };
      },
      render: hotkeysRender
    });

    const app = createSSRApp(HotkeysHarness);
    app.use(pinia);
    const html = await renderToString(app);

    expect(html).toContain('data-status="НАЙДЕНО 1 КОНФЛ."');
    expect(html).toContain('Обнаружены совпадения клавиш (1)');
    expect(html).toContain('СОВПАДЕНИЕ');
    expect(html).toContain('Push-to-Talk (voice-ptt)');
    expect(html).toContain('Focus Command Bar (focus-input)');
  });

  it('routes all 21 graphics registry controls and key graphics search queries to system / section-graphics', () => {
    const graphicsQueries = [
      'msaa',
      'fxaa',
      'dpr',
      'bloom',
      'gtao',
      'pmrem',
      'anisotropy',
      'render_scale',
      'particles',
      'spring_physics'
    ];

    for (const q of graphicsQueries) {
      const result = searchSettingsInRegistry(q);
      const matched = result.detailedResults.some(
        (r) => r.categoryTab === 'system' && r.sectionId === 'section-graphics' && r.id.startsWith('system.gfx.')
      );
      expect(matched, `Expected search query "${q}" to match system / section-graphics`).toBe(true);
    }
  });
});
