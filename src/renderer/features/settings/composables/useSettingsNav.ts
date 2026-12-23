import { searchSettingsInRegistry, type DetailedSearchResult } from './useSettingsSearch';
import { useCollapsedSections } from './useCollapsedSections';
import { ref, computed, watch, nextTick } from 'vue';
import { useSettingsStore } from '../stores/settings.store';
import { useAiConfigStore } from '../../../stores/aiConfig';
import { getLocalEngineSessionState } from './useLocalAIEngine';
import { useModelHubSession } from './useModelHubSession';
import { computeAiSectionStatuses, type SubsystemStatusSummary } from '../logic/ai-status';
import {
  SETTINGS_MENU, type SettingsTab, type SettingsSectionDef, type SettingsCategoryDef, type FilteredCategoryDef
} from '../config/settings-menu.registry';
import {
  TAB_STORAGE_KEY, SECTION_STORAGE_KEY, SIDEBAR_COLLAPSED_KEY,
  LEGACY_SECTION_MIGRATIONS, getSettingsStorage, isSplitNavigationTab,
  categoryLabel, sectionLabel, buildFilteredSettingsMenu,
  resolveTabAndSection, resolvePersistedNavState, resolveSectionId,
  getSectionFromMenu, scrollElementIntoContainer, pollSettingsSectionDom,
  detectVisibleSectionOnScroll
} from './settings-nav.helper';

export {
  SETTINGS_MENU, type SettingsTab, type SettingsSectionDef,
  type SettingsCategoryDef, type FilteredCategoryDef,
  LEGACY_SECTION_MIGRATIONS, isSplitNavigationTab,
  resolveTabAndSection, resolvePersistedNavState, resolveSectionId
};

// Module-level reactive state
const activeTab = ref<SettingsTab>('core');
const activeSection = ref<string | null>('section-quick');
const expandedCategory = ref<SettingsTab | null>('core');
const searchQuery = ref('');
const isSidebarCollapsed = ref<boolean>(false);
const isProgrammaticScroll = ref<boolean>(false);
const sectionScrollPositions = ref<Record<string, number>>({});
const tabScrollPositions = ref<Partial<Record<SettingsTab, number>>>({});
const tabLastSections = ref<Partial<Record<SettingsTab, string>>>({});
const skipNextTabScrollRestore = ref<boolean>(false);

function persistNavState(tab: SettingsTab, sectionId: string | null) {
  try {
    const storage = getSettingsStorage();
    if (!storage) return;
    // Always write TAB first, then SECTION synchronously to keep interrupted-write recovery deterministic
    storage.setItem(TAB_STORAGE_KEY, tab);
    if (sectionId) {
      storage.setItem(SECTION_STORAGE_KEY, sectionId);
    }
  } catch (e) {
    console.warn('Failed to save navigation state:', e);
  }
}

// Initialize persisted values atomically in memory via pure resolver
try {
  const storage = getSettingsStorage();
  const savedTab = storage?.getItem(TAB_STORAGE_KEY) ?? null;
  const savedSection = storage?.getItem(SECTION_STORAGE_KEY) ?? null;
  const hydrated = resolvePersistedNavState(savedTab, savedSection);
  activeTab.value = hydrated.tab;
  activeSection.value = hydrated.sectionId;
  expandedCategory.value = hydrated.tab;
  tabLastSections.value[hydrated.tab] = hydrated.sectionId;
  if (hydrated.needsPersist) {
    persistNavState(hydrated.tab, hydrated.sectionId);
  }
} catch (e) {
  console.warn('Failed to load saved navigation state:', e);
}

try {
  const storage = getSettingsStorage();
  const savedCollapsed = storage?.getItem(SIDEBAR_COLLAPSED_KEY);
  if (savedCollapsed !== null && savedCollapsed !== undefined) {
    isSidebarCollapsed.value = savedCollapsed === 'true';
  }
} catch (e) {
  console.warn('Failed to load sidebar collapsed state:', e);
}

// Watch and persist changes in deterministic order (TAB -> SECTION)
watch([activeTab, activeSection], ([newTab, newSection]) => {
  persistNavState(newTab, newSection);
});

watch(isSidebarCollapsed, (newCollapsed) => {
  try {
    getSettingsStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, String(newCollapsed));
  } catch (e) {
    console.warn('Failed to save sidebar collapse state:', e);
  }
});

export function useSettingsNav() {
  const filteredMenu = computed<FilteredCategoryDef[]>(() => {
    const q = searchQuery.value.trim().toLowerCase();
    if (!q) return buildFilteredSettingsMenu('', new Set());
    const { matchingSectionIds } = searchSettingsInRegistry(q);
    return buildFilteredSettingsMenu(q, matchingSectionIds);
  });

  const detailedSearchResults = computed<DetailedSearchResult[]>(() => {
    const q = searchQuery.value.trim().toLowerCase();
    if (!q) return [];
    const { detailedResults } = searchSettingsInRegistry(q);
    return detailedResults;
  });

  function saveSectionScroll(sectionId: string, scrollTop: number) {
    if (!sectionId) return;
    sectionScrollPositions.value[sectionId] = Math.max(0, Math.round(scrollTop));
  }

  function getSectionScroll(sectionId: string): number {
    if (!sectionId) return 0;
    return sectionScrollPositions.value[sectionId] ?? 0;
  }

  function saveTabScroll(tab: SettingsTab, scrollTop: number) {
    tabScrollPositions.value[tab] = Math.max(0, Math.round(scrollTop));
  }

  function getTabScroll(tab: SettingsTab): number {
    return tabScrollPositions.value[tab] ?? 0;
  }

  function saveTabSection(tab: SettingsTab, sectionId: string | null) {
    if (!sectionId) return;
    tabLastSections.value[tab] = sectionId;
  }

  function getTabSection(tab: SettingsTab): string | null {
    return tabLastSections.value[tab] ?? null;
  }

  function consumeSkipTabScrollRestore(): boolean {
    const val = skipNextTabScrollRestore.value;
    skipNextTabScrollRestore.value = false;
    return val;
  }

  function getSection(tab: SettingsTab, sectionId: string) {
    return getSectionFromMenu(tab, sectionId);
  }

  function toggleSidebar() {
    isSidebarCollapsed.value = !isSidebarCollapsed.value;
  }

  function setExpandedCategory(tab: SettingsTab | null) {
    expandedCategory.value = tab;
  }

  function toggleExpandedCategory(tab: SettingsTab) {
    expandedCategory.value = expandedCategory.value === tab ? null : tab;
  }

  let activeHighlightTimer: any = null;

  function applyHighlightWhenScrollSettled(targetElement: HTMLElement, container: HTMLElement | null, onDone?: () => void) {
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.search-highlight').forEach(el => el.classList.remove('search-highlight'));
    }
    targetElement.classList.add('search-highlight');
    scrollElementIntoContainer(targetElement, container, true);

    if (activeHighlightTimer) {
      clearTimeout(activeHighlightTimer);
      activeHighlightTimer = null;
    }

    activeHighlightTimer = setTimeout(() => {
      targetElement.classList.remove('search-highlight');
      activeHighlightTimer = null;
      if (onDone) onDone();
    }, 2000);
  }

  function clearPendingHighlight() {
    try {
      const store = useSettingsStore();
      store.setPendingHighlight(null);
    } catch (e) {}
  }

  function scrollToSectionId(sectionId: string, query?: string, targetId?: string) {
    if (typeof document === 'undefined') return;

    try {
      const { expandSection } = useCollapsedSections();
      expandSection(sectionId);
    } catch (e) {}

    pollSettingsSectionDom(sectionId, query, targetId, {
      isSplitActiveTab: () => isSplitNavigationTab(activeTab.value),
      getSavedSectionScroll: (secId) => getSectionScroll(secId),
      onHighlightTarget: (targetEl, scrollContainer) => {
        applyHighlightWhenScrollSettled(targetEl, scrollContainer, clearPendingHighlight);
      }
    });
  }

  let programmaticScrollTimer: any = null;

  function setProgrammaticScroll(val: boolean) {
    isProgrammaticScroll.value = val;
    if (val) {
      if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
      programmaticScrollTimer = setTimeout(() => {
        isProgrammaticScroll.value = false;
        programmaticScrollTimer = null;
      }, 650);
    } else if (programmaticScrollTimer) {
      clearTimeout(programmaticScrollTimer);
      programmaticScrollTimer = null;
    }
  }

  async function navigateToSection(tab: SettingsTab, sectionId: string, customQuery?: string, targetId?: string) {
    if (!isSplitNavigationTab(activeTab.value) && typeof document !== 'undefined') {
      const prevContainer = document.querySelector('.settings-scroll-container') as HTMLElement | null;
      if (prevContainer) {
        saveTabScroll(activeTab.value, prevContainer.scrollTop);
      }
      if (activeSection.value) {
        saveTabSection(activeTab.value, activeSection.value);
      }
    }

    setProgrammaticScroll(true);
    const resolved = resolveTabAndSection(tab, sectionId);
    if (!isSplitNavigationTab(resolved.tab)) {
      skipNextTabScrollRestore.value = true;
    }
    activeTab.value = resolved.tab;
    activeSection.value = resolved.sectionId;
    expandedCategory.value = resolved.tab;
    saveTabSection(resolved.tab, resolved.sectionId);
    persistNavState(resolved.tab, resolved.sectionId);
    const query = customQuery || searchQuery.value;

    try {
      const store = useSettingsStore();
      store.setPendingHighlight(targetId || query || null, query || null);
    } catch (e) {}

    await nextTick();
    scrollToSectionId(resolved.sectionId, query, targetId);
  }

  function selectTab(tab: SettingsTab) {
    const validCat = SETTINGS_MENU.find(c => c.id === tab) || SETTINGS_MENU[0];
    if (activeTab.value === validCat.id && activeSection.value) {
      expandedCategory.value = validCat.id;
      return;
    }

    if (!isSplitNavigationTab(activeTab.value)) {
      if (typeof document !== 'undefined') {
        const currentContainer = document.querySelector('.settings-scroll-container') as HTMLElement | null;
        if (currentContainer) {
          saveTabScroll(activeTab.value, currentContainer.scrollTop);
        }
      }
      if (activeSection.value) {
        saveTabSection(activeTab.value, activeSection.value);
      }
    }

    skipNextTabScrollRestore.value = false;
    setProgrammaticScroll(true);
    const rememberedSec = getTabSection(validCat.id);
    const firstSec = validCat.sections[0]?.id ?? 'section-quick';
    const resolved = resolveTabAndSection(validCat.id, rememberedSec || firstSec);
    activeTab.value = resolved.tab;
    activeSection.value = resolved.sectionId;
    expandedCategory.value = resolved.tab;
    saveTabSection(resolved.tab, resolved.sectionId);
    persistNavState(resolved.tab, resolved.sectionId);
  }

  function handleViewScroll(tab: SettingsTab, evt: Event) {
    const container = evt.currentTarget as HTMLElement;
    if (!container) return;

    if (isSplitNavigationTab(tab)) {
      if (activeSection.value) {
        saveSectionScroll(activeSection.value, container.scrollTop);
      }
      return;
    }

    if (isProgrammaticScroll.value) return;

    saveTabScroll(tab, container.scrollTop);

    const cat = SETTINGS_MENU.find(c => c.id === tab);
    if (!cat) return;

    const { sectionId } = detectVisibleSectionOnScroll(cat, container);
    if (sectionId) {
      saveTabSection(tab, sectionId);
      if (sectionId !== activeSection.value) {
        activeSection.value = sectionId;
      }
    }
  }

  function jumpToFirstResult() {
    if (detailedSearchResults.value.length > 0) {
      const first = detailedSearchResults.value[0];
      navigateToSection(first.categoryTab, first.sectionId, first.searchData, first.id);
      return;
    }
    const fm = filteredMenu.value;
    if (!fm.length || !fm[0].sections.length) return;
    navigateToSection(fm[0].id, fm[0].sections[0].id);
  }

  function clearSearch() {
    searchQuery.value = '';
  }

  const aiSectionStatuses = computed<Record<string, SubsystemStatusSummary> | null>(() => {
    try {
      const settingsStore = useSettingsStore();
      const aiStore = useAiConfigStore();
      const localSession = getLocalEngineSessionState();
      const hubSession = useModelHubSession();
      const hasActiveLlm = Boolean(
        hubSession.downloadStore.hasActiveLlmDownload ??
          (hubSession.downloadStore.isDownloading && hubSession.downloadStore.taskType === 'download')
      );
      const hasActiveDownload =
        hasActiveLlm || Object.values(hubSession.sttDownloadState.value).some((s) => s?.downloading);
      const hasActiveVerification = hubSession.verifyingIds.value.size > 0;

      return computeAiSectionStatuses({
        forcedOfflineMode: settingsStore.forcedOfflineMode,
        useLocalLLM: settingsStore.useLocalLLM,
        useSmartRouting: settingsStore.useSmartRouting,
        localLLMPriority: settingsStore.localLLMPriority,
        localLLMModel: settingsStore.localLLMModel,
        builtinLLMModel: settingsStore.builtinLLMModel,
        providers: aiStore.providers,
        getProviderTestState: (p) => aiStore.getProviderTestState(p),
        isBuiltinDownloaded: localSession.isBuiltinDownloaded.value,
        builtinCheckError: localSession.builtinCheckError.value,
        checkingBuiltin: localSession.checkingBuiltin.value,
        hasProbedBuiltin: localSession.hasProbedBuiltin.value,
        isOllamaOnline: localSession.isOllamaOnline.value,
        checkingOllama: localSession.checkingOllama.value,
        hasProbedOllama: localSession.hasProbedOllama.value,
        verifiedInference: localSession.verifiedInference.value,
        diskCheckStatus: hubSession.diskCheckStatus.value,
        installedQuantsCount: hubSession.installedQuantsCount.value,
        hasActiveDownload,
        hasActiveVerification
      });
    } catch {
      return null;
    }
  });

  return {
    SETTINGS_MENU,
    activeTab,
    activeSection,
    expandedCategory,
    setExpandedCategory,
    toggleExpandedCategory,
    sectionScrollPositions,
    tabScrollPositions,
    tabLastSections,
    isSplitNavigationTab,
    saveSectionScroll,
    getSectionScroll,
    saveTabScroll,
    getTabScroll,
    saveTabSection,
    getTabSection,
    consumeSkipTabScrollRestore,
    aiSectionStatuses,
    isProgrammaticScroll,
    setProgrammaticScroll,
    searchQuery,
    isSidebarCollapsed,
    filteredMenu,
    detailedSearchResults,
    categoryLabel,
    sectionLabel,
    getSection,
    toggleSidebar,
    navigateToSection,
    selectTab,
    handleViewScroll,
    jumpToFirstResult,
    clearSearch
  };
}
