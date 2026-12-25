<template>
  <section
    v-if="pinnedEntries.length > 0"
    data-testid="modules-pinned-section"
    aria-label="Закреплённые разделы"
  >
    <div class="flex items-center justify-between mb-3.5 gap-2">
      <div class="flex items-center gap-2">
        <Pin class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        <h2 class="text-xs font-mono uppercase tracking-wider text-[var(--arc-text-primary)] font-semibold tabular-nums">
          Закреплённые разделы ({{ pinnedEntries.length }})
        </h2>
      </div>
      <span class="text-xs font-mono text-[var(--arc-text-muted)] hidden sm:inline">
        Только чтение · из ваших закреплённых вкладок
      </span>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
      <button
        v-for="entry in pinnedEntries"
        :key="entry.tab"
        type="button"
        :data-testid="`modules-pinned-item-${entry.tab}`"
        :disabled="!entry.isNavigable"
        :aria-disabled="!entry.isNavigable ? 'true' : undefined"
        @click="openPinned(entry)"
        class="flex items-center justify-between gap-2.5 px-3.5 py-2.5 min-h-[44px] rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-left transition-colors outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        :class="entry.isNavigable
          ? 'hover:bg-[var(--arc-hover)] cursor-pointer'
          : 'opacity-70 cursor-not-allowed'"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-7 h-7 rounded-[8px] flex items-center justify-center bg-[var(--arc-plane)] border border-[var(--arc-hairline)] shrink-0">
            <component
              :is="getNavigationIcon(entry.iconKey)"
              class="w-3.5 h-3.5 shrink-0"
              :class="entry.isNavigable ? 'text-[var(--accent)]' : 'text-[var(--arc-text-muted)]'"
            />
          </div>
          <div class="min-w-0">
            <span class="block text-xs font-sans font-medium text-[var(--arc-text-primary)] truncate">
              {{ entry.label }}
            </span>
            <span
              v-if="entry.hint"
              class="block text-xs font-mono truncate"
              :class="entry.isNavigable ? 'text-[var(--arc-text-muted)]' : 'text-[var(--status-warn)]'"
            >
              {{ entry.hint }}
            </span>
          </div>
        </div>

        <ArrowRight
          v-if="entry.isNavigable"
          class="w-3.5 h-3.5 text-[var(--arc-text-muted)] shrink-0"
        />
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Pin, ArrowRight } from 'lucide-vue-next';
import type { TabName } from '../../../../shared/types/ui';
import { useUIStore } from '../../../stores/ui.store';
import { useSettingsStore } from '../../settings/stores/settings.store';
import { useSettingsNav, type SettingsTab } from '../../settings/composables/useSettingsNav';
import {
  NAVIGATION_ITEMS,
  getTabAvailability,
  type NavIconKey
} from '../../../config/navigation.registry';
import { getNavigationIcon } from '../../../config/navigation.icons';

export interface PinnedEntryViewModel {
  tab: TabName;
  label: string;
  iconKey: NavIconKey;
  hint: string;
  isNavigable: boolean;
  isUpdatesRedirect: boolean;
}

const uiStore = useUIStore();
const settingsStore = useSettingsStore();
const { navigateToSection } = useSettingsNav();

const isEn = computed(() => settingsStore.language === 'EN');

/**
 * Strictly read-only projection of settingsStore.pinnedTabs.
 * Never mutates, removes, rewrites, or migrates stored user selections.
 */
const pinnedEntries = computed<PinnedEntryViewModel[]>(() => {
  const source = Array.isArray(settingsStore.pinnedTabs) ? settingsStore.pinnedTabs : [];
  return source
    .filter((tab): tab is TabName => tab in NAVIGATION_ITEMS)
    .map((tab) => {
      const def = NAVIGATION_ITEMS[tab];
      const label = isEn.value ? def.labelEn : def.labelRu;
      if (def.redirectTarget?.kind === 'settings') {
        return {
          tab,
          label,
          iconKey: def.iconKey,
          hint: isEn.value ? 'Settings → Updates' : 'Настройки → Обновления',
          isNavigable: true,
          isUpdatesRedirect: true
        };
      }
      const availability = getTabAvailability(tab);
      if (!availability.isAvailable) {
        return {
          tab,
          label,
          iconKey: def.iconKey,
          hint: isEn.value ? 'Planned v1.1' : 'Запланировано в v1.1',
          isNavigable: false,
          isUpdatesRedirect: false
        };
      }
      let hint = '';
      if (availability.entrypoint && availability.entrypoint.tab !== tab) {
        hint = availability.entrypoint.label || '';
      }
      return {
        tab,
        label,
        iconKey: def.iconKey,
        hint,
        isNavigable: true,
        isUpdatesRedirect: false
      };
    });
});

function openPinned(entry: PinnedEntryViewModel) {
  if (!entry.isNavigable) return;
  if (entry.isUpdatesRedirect) {
    const target = NAVIGATION_ITEMS[entry.tab].redirectTarget;
    if (target) {
      void navigateToSection(target.tab, target.sectionId);
      uiStore.setActiveTab('settings');
    }
    return;
  }
  const availability = getTabAvailability(entry.tab);
  if (!availability.isAvailable || !availability.entrypoint) return;
  if (availability.entrypoint.tab === 'settings' && availability.entrypoint.section) {
    const sectionTab = availability.entrypoint.section as SettingsTab;
    const sectionId = sectionTab === 'intelligence' ? 'section-routing' : '';
    void navigateToSection(sectionTab, sectionId);
    uiStore.setActiveTab('settings');
    return;
  }
  uiStore.setActiveTab(availability.entrypoint.tab);
}
</script>
