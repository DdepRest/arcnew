import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  useSettingsNav,
  SETTINGS_MENU,
  LEGACY_SECTION_MIGRATIONS,
  resolveTabAndSection,
  resolvePersistedNavState
} from './useSettingsNav';
import {
  getQuantCompatibility,
  useModelHubSession,
  resetModelHubSessionForTests
} from './useModelHubSession';
import { useLocalAIEngine, getLocalEngineSessionState } from './useLocalAIEngine';
import {
  useAiConfigStore,
  buildProviderFingerprint,
  hashSecretFingerprint,
  type AIProvider
} from '../../../stores/aiConfig';
import { useSettingsStore } from '../stores/settings.store';
import { validateProviderEndpoint } from '../logic/provider-validation';
import { getFallbackContourStatus, getLocalContourStatus, computeAiSectionStatuses } from '../logic/ai-status';

describe('useSettingsNav Infrastructure & Intelligence Telemetry Tests', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    resetModelHubSessionForTests();
    const localSession = getLocalEngineSessionState();
    localSession.isOllamaOnline.value = false;
    localSession.hasProbedOllama.value = false;
    localSession.isBuiltinDownloaded.value = false;
    localSession.hasProbedBuiltin.value = false;
    localSession.builtinCheckError.value = null;
    localSession.verifiedInference.value = null;

    const localStorageMock = (() => {
      let store: Record<string, string> = {};
      return {
        getItem: (key: string) => store[key] || null,
        setItem: (key: string, value: string) => {
          store[key] = value.toString();
        },
        removeItem: (key: string) => {
          delete store[key];
        },
        clear: () => {
          store = {};
        }
      };
    })();
    Object.defineProperty(global, 'localStorage', { value: localStorageMock, writable: true });
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should initialize with default activeTab and activeSection', () => {
    const { activeTab, activeSection, SETTINGS_MENU: menu } = useSettingsNav();
    expect(activeTab.value).toBe('core');
    expect(activeSection.value).toBe(menu[0].sections[0].id);
  });

  it('should select tab and set activeSection to first section of that category', () => {
    const { activeTab, activeSection, expandedCategory, selectTab } = useSettingsNav();
    selectTab('intelligence');
    expect(activeTab.value).toBe('intelligence');
    expect(activeSection.value).toBe('section-routing');
    expect(expandedCategory.value).toBe('intelligence');
  });

  it('should navigate to specific section across tabs', async () => {
    const { activeTab, activeSection, navigateToSection } = useSettingsNav();
    await navigateToSection('intelligence', 'section-providers');
    expect(activeTab.value).toBe('intelligence');
    expect(activeSection.value).toBe('section-providers');
  });

  it('should filter menu and calculate matchCount per category when searching', () => {
    const { searchQuery, filteredMenu, clearSearch } = useSettingsNav();
    searchQuery.value = 'voice';
    const voiceCat = filteredMenu.value.find(c => c.id === 'voice');
    expect(voiceCat).toBeDefined();
    expect(voiceCat?.matchCount).toBeGreaterThan(0);
    clearSearch();
    expect(searchQuery.value).toBe('');
  });

  it('should toggle sidebar collapsed state', () => {
    const { isSidebarCollapsed, toggleSidebar } = useSettingsNav();
    const initial = isSidebarCollapsed.value;
    toggleSidebar();
    expect(isSidebarCollapsed.value).toBe(!initial);
    toggleSidebar();
    expect(isSidebarCollapsed.value).toBe(initial);
  });

  it('should format category and section labels correctly according to language', () => {
    const { categoryLabel, sectionLabel } = useSettingsNav();
    const cat = SETTINGS_MENU[0];
    const sec = cat.sections[0];
    expect(categoryLabel(cat, false)).toBe(cat.labelRu);
    expect(categoryLabel(cat, true)).toBe(cat.labelEn);
    expect(sectionLabel(sec, false)).toBe(sec.labelRu);
    expect(sectionLabel(sec, true)).toBe(sec.labelEn);
  });

  it('should jump to first result when searching', async () => {
    const { searchQuery, jumpToFirstResult, activeTab, activeSection } = useSettingsNav();
    searchQuery.value = 'stt';
    jumpToFirstResult();
    expect(activeTab.value).toBe('voice');
    expect(activeSection.value).toBe('section-stt');
  });

  it('should enable split navigation for all five settings categories', () => {
    const { isSplitNavigationTab } = useSettingsNav();
    expect(isSplitNavigationTab('core')).toBe(true);
    expect(isSplitNavigationTab('intelligence')).toBe(true);
    expect(isSplitNavigationTab('voice')).toBe(true);
    expect(isSplitNavigationTab('system')).toBe(true);
    expect(isSplitNavigationTab('updates')).toBe(true);
  });

  it('resolves all 7 legacy section aliases, cross-category moves, and interrupted writes', () => {
    expect(Object.keys(LEGACY_SECTION_MIGRATIONS)).toHaveLength(7);

    // 5 same-category renames
    expect(resolveTabAndSection('core', 'section-general')).toEqual({ tab: 'core', sectionId: 'section-quick', isLegacyAlias: true });
    expect(resolveTabAndSection('core', 'section-shortcuts')).toEqual({ tab: 'core', sectionId: 'section-hotkeys', isLegacyAlias: true });
    expect(resolveTabAndSection('intelligence', 'section-router')).toEqual({ tab: 'intelligence', sectionId: 'section-routing', isLegacyAlias: true });
    expect(resolveTabAndSection('intelligence', 'section-local')).toEqual({ tab: 'intelligence', sectionId: 'section-local-ai', isLegacyAlias: true });
    expect(resolveTabAndSection('voice', 'section-audio')).toEqual({ tab: 'voice', sectionId: 'section-voice-audio', isLegacyAlias: true });

    // 2 cross-category moves
    expect(resolveTabAndSection('core', 'section-diagnostics-export')).toEqual({ tab: 'system', sectionId: 'section-diagnostics', isLegacyAlias: true });
    expect(resolveTabAndSection('core', 'section-app-updates')).toEqual({ tab: 'updates', sectionId: 'section-updates-latest', isLegacyAlias: true });

    // Interrupted write: section already migrated to canonical, tab stayed stale
    expect(resolvePersistedNavState('core', 'section-diagnostics')).toEqual({
      tab: 'system',
      sectionId: 'section-diagnostics',
      needsPersist: true
    });
    expect(resolvePersistedNavState('core', 'section-updates-latest')).toEqual({
      tab: 'updates',
      sectionId: 'section-updates-latest',
      needsPersist: true
    });

    // Missing or corrupted tab with valid/legacy section
    expect(resolvePersistedNavState('invalid-tab', 'section-tts')).toEqual({
      tab: 'voice',
      sectionId: 'section-tts',
      needsPersist: true
    });
    expect(resolvePersistedNavState(null, 'section-router')).toEqual({
      tab: 'intelligence',
      sectionId: 'section-routing',
      needsPersist: true
    });

    // Unknown section falls back to valid tab first section or core/section-quick
    expect(resolvePersistedNavState('voice', 'section-does-not-exist')).toEqual({
      tab: 'voice',
      sectionId: 'section-stt',
      needsPersist: true
    });
    expect(resolvePersistedNavState('bad-tab', 'section-does-not-exist')).toEqual({
      tab: 'core',
      sectionId: 'section-quick',
      needsPersist: true
    });

    // Idempotent hydration: canonical matching pair requires no rewrite
    expect(resolvePersistedNavState('system', 'section-diagnostics')).toEqual({
      tab: 'system',
      sectionId: 'section-diagnostics',
      needsPersist: false
    });
  });

  it('keeps expandedCategory independent when toggled and syncs it on programmatic navigation', async () => {
    const {
      activeTab,
      activeSection,
      expandedCategory,
      toggleExpandedCategory,
      navigateToSection
    } = useSettingsNav();

    await navigateToSection('core', 'section-quick');
    expect(expandedCategory.value).toBe('core');

    toggleExpandedCategory('system');
    expect(expandedCategory.value).toBe('system');
    expect(activeTab.value).toBe('core');
    expect(activeSection.value).toBe('section-quick');

    toggleExpandedCategory('system');
    expect(expandedCategory.value).toBeNull();

    await navigateToSection('core', 'section-diagnostics-export');
    expect(activeTab.value).toBe('system');
    expect(activeSection.value).toBe('section-diagnostics');
    expect(expandedCategory.value).toBe('system');
  });

  it('should persist and retrieve per-section scroll positions independently', () => {
    const { saveSectionScroll, getSectionScroll } = useSettingsNav();
    expect(getSectionScroll('section-routing')).toBe(0);
    saveSectionScroll('section-routing', 240);
    saveSectionScroll('section-providers', 512);
    saveSectionScroll('section-local-ai', -20);
    expect(getSectionScroll('section-routing')).toBe(240);
    expect(getSectionScroll('section-providers')).toBe(512);
    expect(getSectionScroll('section-local-ai')).toBe(0);
  });

  it('remembers last active section across category switches and canonicalizes deep links', async () => {
    const {
      activeTab,
      activeSection,
      selectTab,
      navigateToSection,
      saveTabSection,
      getTabSection,
      saveSectionScroll,
      getSectionScroll
    } = useSettingsNav();

    selectTab('core');
    saveSectionScroll('section-storage', 680);
    saveTabSection('system', 'section-storage');
    saveSectionScroll('section-tts', 190);
    saveTabSection('voice', 'section-tts');

    selectTab('voice');
    expect(activeTab.value).toBe('voice');
    expect(activeSection.value).toBe('section-tts');
    expect(getSectionScroll('section-tts')).toBe(190);

    selectTab('system');
    expect(activeTab.value).toBe('system');
    expect(activeSection.value).toBe('section-storage');
    expect(getSectionScroll('section-storage')).toBe(680);
    expect(getTabSection('system')).toBe('section-storage');

    // Deep link with legacy alias resolves canonically
    await navigateToSection('voice', 'section-audio');
    expect(activeTab.value).toBe('voice');
    expect(activeSection.value).toBe('section-voice-audio');
  });

  it('should return UNKNOWN memory compatibility when RAM/VRAM is not detected', () => {
    expect(getQuantCompatibility(2.0, null)).toBe('UNKNOWN');
    expect(getQuantCompatibility(2.0, 0)).toBe('UNKNOWN');
    expect(getQuantCompatibility(2.0, 8)).toBe('COMPATIBLE');
    expect(getQuantCompatibility(12.0, 8)).toBe('INCOMPATIBLE');
  });

  it('should never use navigator.deviceMemory and only read RAM from getSystemMetrics', async () => {
    vi.stubGlobal('navigator', { deviceMemory: 8 });
    vi.stubGlobal('window', {});
    const hub = useModelHubSession();
    await hub.initializeSession();
    expect(hub.systemRamGb.value).toBeNull();

    resetModelHubSessionForTests();
    vi.stubGlobal('window', {
      api: {
        getSystemMetrics: vi.fn().mockResolvedValue({ memoryTotalMb: 32768, vramTotalMb: 8192 }),
        checkBuiltinModel: vi.fn().mockResolvedValue(false),
        listSttModels: vi.fn().mockResolvedValue([]),
        getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'stopped' })
      }
    });
    await hub.initializeSession();
    expect(hub.systemRamGb.value).toBe(32);
    expect(hub.systemVramGb.value).toBe(8);
  });

  it('should require serverStatus.status === "ready" for TTS ACTIVE status and count canonical quants without duplicate STT aliases', async () => {
    const hub = useModelHubSession();

    // Case 1: activeEngine is 'silero', but serverStatus is 'starting' -> must stay BUNDLED_UNVERIFIED
    vi.stubGlobal('window', {
      api: {
        checkBuiltinModel: vi.fn().mockResolvedValue(false),
        listSttModels: vi.fn().mockResolvedValue([
          { id: 'zipformer-ru', downloaded: true },
          { id: 'whisper-small', downloaded: true }
        ]),
        getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'starting' }),
        getTtsActiveEngine: vi.fn().mockResolvedValue({ activeEngine: 'silero' })
      }
    });
    await hub.checkAllStatuses();
    expect(hub.diskCheckStatus.value).toBe('SYNCED');
    expect(hub.ttsVerificationStatus.value).toBe('BUNDLED_UNVERIFIED');
    expect(hub.downloadState.value['v5_6_ru.pt']?.downloaded).toBe(false);
    // Only 2 canonical STT quants ('zipformer-ru' and 'whisper-small'), no extra alias inflation
    expect(hub.installedQuantsCount.value).toBe(2);

    // Case 2: serverStatus.status === 'ready' -> TTS becomes ACTIVE and adds 1 canonical quant
    vi.stubGlobal('window', {
      api: {
        checkBuiltinModel: vi.fn().mockResolvedValue(false),
        listSttModels: vi.fn().mockResolvedValue([
          { id: 'zipformer-ru', downloaded: true },
          { id: 'whisper-small', downloaded: true }
        ]),
        getTtsServerStatus: vi.fn().mockResolvedValue({ status: 'ready' }),
        getTtsActiveEngine: vi.fn().mockResolvedValue({ activeEngine: 'silero' })
      }
    });
    await hub.checkAllStatuses();
    expect(hub.ttsVerificationStatus.value).toBe('ACTIVE');
    expect(hub.downloadState.value['v5_6_ru.pt']?.downloaded).toBe(true);
    expect(hub.installedQuantsCount.value).toBe(3);
  });

  it('should invalidate provider test state when API key is replaced with another key of the exact same length', async () => {
    const store = useAiConfigStore();
    const keyA = 'AIzaSyA11111111111111111111111111111111';
    const keyB = 'AIzaSyB22222222222222222222222222222222';
    expect(keyA.length).toBe(keyB.length);
    expect(hashSecretFingerprint(keyA)).not.toBe(hashSecretFingerprint(keyB));

    const provider: AIProvider = {
      id: 'gemini-main',
      name: 'Google Gemini',
      type: 'cloud',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: keyA,
      model: 'gemini-2.5-flash',
      priority: 1,
      maxTokens: 4096,
      temperature: 0.7,
      enabled: true
    };

    const fpA = buildProviderFingerprint(provider);
    const fpB = buildProviderFingerprint({ ...provider, apiKey: keyB });
    expect(fpA).not.toBe(fpB);
    expect(fpA).not.toContain(keyA);
    expect(fpB).not.toContain(keyB);

    vi.stubGlobal('window', {
      api: {
        testAiConnection: vi.fn().mockResolvedValue({ success: true }),
        saveAiProvider: vi.fn().mockResolvedValue(true),
        getAiProviders: vi.fn().mockResolvedValue([
          { ...provider, apiKey: '••••••••••••••••' }
        ])
      }
    });

    await store.testConnection(provider);
    expect(store.getProviderTestState(provider)?.status).toBe('success');

    // Reloading providers masks the key to '••••••••••••••••', which must preserve verification for the same key
    await store.loadProviders();
    expect(store.getProviderTestState(store.providers[0])?.status).toBe('success');

    // Saving a new key of the EXACT same length via saveProvider (e.g. from GeminiKeyModal) must invalidate verification
    await store.saveProvider({ ...provider, apiKey: keyB });
    expect(store.getProviderTestState(store.providers[0])).toBeNull();
    expect(store.getProviderTestState({ ...provider, apiKey: keyB })).toBeNull();
  });

  it('should validate provider endpoint protocols strictly', () => {
    expect(validateProviderEndpoint('https://api.openai.com/v1/chat/completions').valid).toBe(true);
    expect(validateProviderEndpoint('http://127.0.0.1:11434/v1/chat/completions').valid).toBe(true);
    expect(validateProviderEndpoint('ftp://example.com').valid).toBe(false);
    expect(validateProviderEndpoint('not a url').valid).toBe(false);
    expect(validateProviderEndpoint('').valid).toBe(false);
  });

  it('should scope verified local inference strictly to active {engine, model} and invalidate when GGUF weights disappear', async () => {
    const settings = useSettingsStore();
    settings.localLLMModel = 'builtin';
    settings.builtinLLMModel = 'LFM3-1.7B-Q4_K_M.gguf';

    const local = useLocalAIEngine();
    const session = getLocalEngineSessionState();
    session.isBuiltinDownloaded.value = true;
    session.builtinCheckError.value = null;
    session.verifiedInference.value = {
      engine: 'builtin',
      model: 'LFM3-1.7B-Q4_K_M.gguf',
      checkedAt: Date.now()
    };

    expect(local.isCurrentTargetVerified.value).toBe(true);

    // Switching GGUF model invalidates verification of the new target
    settings.builtinLLMModel = 'qwen2.5-1.5b-instruct-q4_k_m.gguf';
    expect(local.isCurrentTargetVerified.value).toBe(false);

    // Switching back to LFM3 while weights are present keeps verification
    settings.builtinLLMModel = 'LFM3-1.7B-Q4_K_M.gguf';
    expect(local.isCurrentTargetVerified.value).toBe(true);

    // If re-checking builtin reports file missing on disk, verifiedInference must be invalidated
    vi.stubGlobal('window', {
      api: {
        checkBuiltinModel: vi.fn().mockResolvedValue(false)
      }
    });
    await local.checkBuiltin();
    expect(session.isBuiltinDownloaded.value).toBe(false);
    expect(session.verifiedInference.value).toBeNull();
    expect(local.isCurrentTargetVerified.value).toBe(false);
  });

  it('should compute honest fallback contour and intelligence section statuses', () => {
    const statuses = computeAiSectionStatuses({
      forcedOfflineMode: false,
      useLocalLLM: true,
      useSmartRouting: false,
      localLLMPriority: 'fallback',
      localLLMModel: 'llama3.2',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      providers: [],
      getProviderTestState: () => null,
      isBuiltinDownloaded: false,
      isOllamaOnline: true,
      verifiedInference: null,
      diskCheckStatus: 'IDLE',
      installedQuantsCount: 0,
      hasActiveDownload: false
    });

    expect(statuses['section-routing'].tone).toBe('warn');
    expect(statuses['section-routing'].label).toContain('НЕ ПРОВЕРЕН');
    expect(statuses['section-local-ai'].tone).toBe('warn');
    expect(statuses['section-local-ai'].label).toBe('СЕРВЕР ОНЛАЙН');
    expect(statuses['section-providers'].tone).toBe('warn');
    expect(statuses['section-models'].tone).toBe('off');

    const disabledFallback = getFallbackContourStatus({
      forcedOfflineMode: false,
      useLocalLLM: false,
      useSmartRouting: false,
      localLLMPriority: 'fallback',
      localLLMModel: 'builtin',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      providers: [],
      getProviderTestState: () => null,
      isBuiltinDownloaded: false,
      isOllamaOnline: false,
      verifiedInference: null
    });
    expect(disabledFallback.tone).toBe('off');
  });

  it('should expose live aiSectionStatuses reactive summary via useSettingsNav and reflect ПРОВЕРКА SHA-256 when verifyingIds is non-empty', () => {
    const hub = useModelHubSession();
    const { aiSectionStatuses } = useSettingsNav();
    expect(aiSectionStatuses.value).not.toBeNull();
    expect(aiSectionStatuses.value?.['section-routing']).toBeDefined();
    expect(aiSectionStatuses.value?.['section-providers']).toBeDefined();
    expect(aiSectionStatuses.value?.['section-local-ai']).toBeDefined();
    expect(aiSectionStatuses.value?.['section-models']).toBeDefined();

    // When verifyingIds has an entry and no download is active -> ПРОВЕРКА SHA-256
    hub.verifyingIds.value.add('gigaam-ctc');
    expect(aiSectionStatuses.value?.['section-models']).toEqual({
      label: 'ПРОВЕРКА SHA-256',
      tone: 'warn',
      detail: 'Проверка контрольной суммы модели'
    });

    // When an active download is also running -> ЗАГРУЗКА... takes priority over ПРОВЕРКА SHA-256
    hub.sttDownloadState.value['zipformer-ru'] = { downloading: true, percent: 25 };
    expect(aiSectionStatuses.value?.['section-models']).toEqual({
      label: 'ЗАГРУЗКА...',
      tone: 'warn',
      detail: 'Идёт скачивание модели'
    });
  });

  it('should compute honest local contour statuses (unprobed vs missing vs ready vs verified) without false АКТИВЕН (P1 3.3)', () => {
    // 1. Disabled in config -> ВЫКЛЮЧЕН
    expect(
      getLocalContourStatus({
        useLocalLLM: false,
        localLLMModel: 'builtin',
        builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
        isBuiltinDownloaded: true,
        hasProbedBuiltin: true,
        isOllamaOnline: true,
        hasProbedOllama: true,
        verifiedInference: null
      })
    ).toEqual({ label: 'ВЫКЛЮЧЕН', tone: 'off', detail: 'Локальный контур выключен' });

    // 2. Enabled in config, but NOT probed yet -> ВКЛЮЧЕН В КОНФИГУРАЦИИ (warn), never АКТИВЕН
    const unprobedBuiltin = getLocalContourStatus({
      useLocalLLM: true,
      localLLMModel: 'builtin',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: false,
      hasProbedBuiltin: false,
      isOllamaOnline: false,
      hasProbedOllama: false,
      verifiedInference: null
    });
    expect(unprobedBuiltin.label).toBe('ВКЛЮЧЕН В КОНФИГУРАЦИИ');
    expect(unprobedBuiltin.tone).toBe('warn');

    const unprobedOllama = getLocalContourStatus({
      useLocalLLM: true,
      localLLMModel: 'llama3.2',
      builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
      isBuiltinDownloaded: false,
      hasProbedBuiltin: false,
      isOllamaOnline: false,
      hasProbedOllama: false,
      verifiedInference: null
    });
    expect(unprobedOllama.label).toBe('ВКЛЮЧЕН В КОНФИГУРАЦИИ');
    expect(unprobedOllama.tone).toBe('warn');

    // 3. Probed & missing/offline -> НЕТ ВЕСОВ / OLLAMA ОФЛАЙН (err)
    expect(
      getLocalContourStatus({
        useLocalLLM: true,
        localLLMModel: 'builtin',
        builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
        isBuiltinDownloaded: false,
        hasProbedBuiltin: true,
        isOllamaOnline: false,
        verifiedInference: null
      }).label
    ).toBe('НЕТ ВЕСОВ');

    // 4. Probed & verified -> ПРОВЕРЕН (GGUF) (ok)
    expect(
      getLocalContourStatus({
        useLocalLLM: true,
        localLLMModel: 'builtin',
        builtinLLMModel: 'LFM3-1.7B-Q4_K_M.gguf',
        isBuiltinDownloaded: true,
        hasProbedBuiltin: true,
        isOllamaOnline: false,
        verifiedInference: { engine: 'builtin', model: 'LFM3-1.7B-Q4_K_M.gguf', checkedAt: Date.now() }
      })
    ).toEqual({ label: 'ПРОВЕРЕН (GGUF)', tone: 'ok', detail: 'Инференс подтверждён' });
  });
});
