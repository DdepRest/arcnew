import {
  SETTINGS_MENU,
  type SettingsTab,
  type SettingsSectionDef,
  type SettingsCategoryDef,
  type FilteredCategoryDef
} from '../config/settings-menu.registry';

export const TAB_STORAGE_KEY = 'arc_settings_active_tab';
export const SECTION_STORAGE_KEY = 'arc_settings_active_section';
export const SIDEBAR_COLLAPSED_KEY = 'arc_settings_menu_collapsed';

export function getSettingsStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch (e) {
    return null;
  }
  return null;
}

export const LEGACY_SECTION_MIGRATIONS: Record<string, { tab: SettingsTab; sectionId: string }> = {
  'section-general': { tab: 'core', sectionId: 'section-quick' },
  'section-shortcuts': { tab: 'core', sectionId: 'section-hotkeys' },
  'section-router': { tab: 'intelligence', sectionId: 'section-routing' },
  'section-local': { tab: 'intelligence', sectionId: 'section-local-ai' },
  'section-audio': { tab: 'voice', sectionId: 'section-voice-audio' },
  'section-diagnostics-export': { tab: 'system', sectionId: 'section-diagnostics' },
  'section-app-updates': { tab: 'updates', sectionId: 'section-updates-latest' }
};

export function isSplitNavigationTab(tab: SettingsTab): boolean {
  return (
    tab === 'core' ||
    tab === 'intelligence' ||
    tab === 'voice' ||
    tab === 'system' ||
    tab === 'updates'
  );
}

export function categoryLabel(cat: SettingsCategoryDef, isEn: boolean) {
  return isEn ? cat.labelEn : cat.labelRu;
}

export function sectionLabel(sec: SettingsSectionDef, isEn: boolean) {
  return isEn ? sec.labelEn : sec.labelRu;
}

export function buildFilteredSettingsMenu(
  q: string,
  matchingSectionIds: Set<string>
): FilteredCategoryDef[] {
  if (!q) {
    return SETTINGS_MENU.map(cat => ({
      ...cat,
      matchCount: cat.sections.length
    }));
  }

  return SETTINGS_MENU.map(cat => {
    const filteredSections = cat.sections.filter(s => {
      const labelRuMatch = s.labelRu.toLowerCase().includes(q);
      const labelEnMatch = s.labelEn.toLowerCase().includes(q);
      const catRuMatch = cat.labelRu.toLowerCase().includes(q);
      const catEnMatch = cat.labelEn.toLowerCase().includes(q);
      const keywordMatch = s.keywords.some(k => k.toLowerCase().includes(q));
      const registryMatch = matchingSectionIds.has(s.id);
      return labelRuMatch || labelEnMatch || catRuMatch || catEnMatch || keywordMatch || registryMatch;
    });

    return {
      ...cat,
      sections: filteredSections,
      matchCount: filteredSections.length
    };
  }).filter(cat => cat.sections.length > 0);
}

export function resolveTabAndSection(
  tab: SettingsTab | string | null | undefined,
  sectionId: string | null | undefined
): { tab: SettingsTab; sectionId: string; isLegacyAlias: boolean } {
  const normalizedSection = typeof sectionId === 'string' ? sectionId.trim() : '';

  if (normalizedSection) {
    // 1. Canonical global lookup across all categories (protects against interrupted writes where tab is stale)
    for (const cat of SETTINGS_MENU) {
      if (cat.sections.some(s => s.id === normalizedSection)) {
        return { tab: cat.id, sectionId: normalizedSection, isLegacyAlias: false };
      }
    }

    // 2. Legacy alias lookup (handles renames and cross-category moves)
    const legacyTarget = LEGACY_SECTION_MIGRATIONS[normalizedSection];
    if (legacyTarget) {
      return { tab: legacyTarget.tab, sectionId: legacyTarget.sectionId, isLegacyAlias: true };
    }
  }

  // 3. Fall back to first section of valid tab, or core/section-quick
  const validCat = SETTINGS_MENU.find(c => c.id === tab) || SETTINGS_MENU[0];
  return {
    tab: validCat.id,
    sectionId: validCat.sections[0]?.id || 'section-quick',
    isLegacyAlias: false
  };
}

export function resolvePersistedNavState(
  savedTab: string | null | undefined,
  savedSection: string | null | undefined
): { tab: SettingsTab; sectionId: string; needsPersist: boolean } {
  const resolved = resolveTabAndSection(savedTab, savedSection);
  const needsPersist = savedTab !== resolved.tab || savedSection !== resolved.sectionId;
  return {
    tab: resolved.tab,
    sectionId: resolved.sectionId,
    needsPersist
  };
}

export function resolveSectionId(tab: SettingsTab, sectionId: string): string {
  return resolveTabAndSection(tab, sectionId).sectionId;
}

export function getSectionFromMenu(tab: SettingsTab, sectionId: string) {
  const resolved = resolveTabAndSection(tab, sectionId);
  const cat = SETTINGS_MENU.find(c => c.id === resolved.tab);
  return cat?.sections.find(s => s.id === resolved.sectionId);
}

export function scrollElementIntoContainer(
  targetElement: HTMLElement,
  container: HTMLElement | null,
  center = false
) {
  if (container) {
    const targetRect = targetElement.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const offset = center
      ? Math.max(24, (containerRect.height - Math.min(targetRect.height, containerRect.height * 0.6)) / 3)
      : 24;
    const top = container.scrollTop + (targetRect.top - containerRect.top) - offset;
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  } else {
    targetElement.scrollIntoView({ behavior: 'smooth', block: center ? 'center' : 'start' });
  }
}

export function findTargetRowInSection(
  el: HTMLElement,
  targetId?: string,
  words: string[] = []
): HTMLElement | null {
  let matchedRow: HTMLElement | null = null;

  if (targetId) {
    const targetLower = targetId.toLowerCase();
    const byExactAttr =
      el.querySelector(`[data-setting-id="${targetId}"]`) ||
      document.querySelector(`[data-setting-id="${targetId}"]`) ||
      document.getElementById(targetId);
    if (byExactAttr) {
      matchedRow = byExactAttr as HTMLElement;
    } else {
      const searchableRows = el.querySelectorAll('[data-setting-id], [id], [data-search]');
      for (const row of Array.from(searchableRows)) {
        const settingId = (row.getAttribute('data-setting-id') || row.getAttribute('id') || '').toLowerCase();
        if (settingId && (settingId === targetLower || settingId.includes(targetLower) || targetLower.includes(settingId))) {
          matchedRow = row as HTMLElement;
          break;
        }
      }
    }
  }

  if (!matchedRow && words.length > 0) {
    const searchableRows = el.querySelectorAll('[data-search], [data-setting-id]');
    for (const row of Array.from(searchableRows)) {
      const searchData = (row.getAttribute('data-search') || '').toLowerCase();
      if (words.every(word => searchData.includes(word))) {
        matchedRow = row as HTMLElement;
        break;
      }
    }
    if (!matchedRow) {
      let bestScore = 0;
      for (const row of Array.from(searchableRows)) {
        const searchData = (row.getAttribute('data-search') || '').toLowerCase();
        const matchedWords = words.filter(word => searchData.includes(word)).length;
        if (matchedWords > bestScore) {
          bestScore = matchedWords;
          matchedRow = row as HTMLElement;
        }
      }
    }
  }

  return matchedRow;
}

export interface PollSettingsSectionCallbacks {
  isSplitActiveTab: () => boolean;
  getSavedSectionScroll: (sectionId: string) => number;
  onHighlightTarget: (targetElement: HTMLElement, container: HTMLElement | null) => void;
}

export function pollSettingsSectionDom(
  sectionId: string,
  query: string | undefined,
  targetId: string | undefined,
  callbacks: PollSettingsSectionCallbacks
) {
  let pollAttempts = 0;
  const pollForElement = () => {
    pollAttempts++;
    const el = document.getElementById(sectionId);
    const container =
      (el ? (el.closest('.settings-scroll-container') as HTMLElement | null) : null) ||
      (document.querySelector('.settings-scroll-container') as HTMLElement | null);

    if (el && container) {
      if (!query && !targetId) {
        if (callbacks.isSplitActiveTab()) {
          container.scrollTop = callbacks.getSavedSectionScroll(sectionId);
        } else {
          scrollElementIntoContainer(el, container, false);
        }
      } else {
        const q = (query || '').trim().toLowerCase();
        const words = q.split(/\s+/).filter(Boolean);
        let rowAttempts = 0;

        const findAndHighlight = () => {
          rowAttempts++;
          const matchedRow = findTargetRowInSection(el, targetId, words);

          if (matchedRow) {
            const scrollContainer =
              (matchedRow.closest('.settings-scroll-container') as HTMLElement | null) || container;
            callbacks.onHighlightTarget(matchedRow, scrollContainer);
          } else if (rowAttempts < 12) {
            setTimeout(findAndHighlight, 50);
          } else {
            console.warn(
              `[SettingsNav] Target control "${targetId || query}" not found in #${sectionId}, falling back to section.`
            );
            callbacks.onHighlightTarget(el, container);
          }
        };

        setTimeout(findAndHighlight, 30);
      }
    } else if (pollAttempts < 25) {
      setTimeout(pollForElement, 60);
    } else if (container) {
      container.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  pollForElement();
}

export function detectVisibleSectionOnScroll(
  cat: SettingsCategoryDef,
  container: HTMLElement
): { sectionId: string | null; isAtBottom: boolean } {
  if (container.scrollHeight - container.scrollTop - container.clientHeight < 120) {
    const lastSec = cat.sections[cat.sections.length - 1];
    return { sectionId: lastSec ? lastSec.id : null, isAtBottom: true };
  }

  const containerTop = container.getBoundingClientRect().top;
  let current = cat.sections[0]?.id || null;

  for (const sec of cat.sections) {
    const el = document.getElementById(sec.id);
    if (el) {
      const top = el.getBoundingClientRect().top - containerTop;
      if (top <= 80) {
        current = sec.id;
      } else {
        break;
      }
    }
  }

  return { sectionId: current, isAtBottom: false };
}
