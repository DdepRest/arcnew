<template>
  <nav
    v-if="segments.length > 0"
    aria-label="Навигационный путь"
    data-testid="titlebar-breadcrumb"
    class="flex items-center min-w-0 select-none overflow-hidden"
    style="-webkit-app-region: no-drag;"
  >
    <ol class="flex items-center gap-1.5 min-w-0 text-xs font-sans">
      <li
        v-for="(seg, idx) in segments"
        :key="seg.id"
        class="flex items-center gap-1.5 min-w-0"
        :class="idx > 0 && !seg.isCurrent ? 'hidden sm:flex' : 'flex'"
      >
        <span
          v-if="idx > 0"
          aria-hidden="true"
          class="text-[var(--arc-text-hint)] font-mono shrink-0"
        >
          /
        </span>
        <span
          :aria-current="seg.isCurrent ? 'page' : undefined"
          class="truncate"
          :class="seg.isCurrent
            ? 'text-[var(--arc-text-primary)] font-medium max-w-[140px] sm:max-w-[200px] lg:max-w-[260px]'
            : 'text-[var(--arc-text-muted)] max-w-[120px] lg:max-w-[180px]'"
          :title="seg.label"
        >
          {{ seg.label }}
        </span>
      </li>
    </ol>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useUIStore } from '../../stores/ui.store';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useSettingsNav } from '../../features/settings/composables/useSettingsNav';
import { buildTitleBarBreadcrumbs } from './titlebar-presentation';

const uiStore = useUIStore();
const settingsStore = useSettingsStore();
const settingsNav = useSettingsNav();

const isEn = computed(() => settingsStore.language === 'EN');

const settingsCategoryLabel = computed(() => {
  if (uiStore.activeTab !== 'settings') return null;
  const cat = settingsNav.SETTINGS_MENU.find((c) => c.id === settingsNav.activeTab.value);
  return cat ? settingsNav.categoryLabel(cat, isEn.value) : null;
});

const settingsSectionLabel = computed(() => {
  if (uiStore.activeTab !== 'settings' || !settingsNav.activeSection.value) return null;
  const sec = settingsNav.getSection(settingsNav.activeTab.value, settingsNav.activeSection.value);
  return sec ? settingsNav.sectionLabel(sec, isEn.value) : null;
});

const segments = computed(() =>
  buildTitleBarBreadcrumbs({
    activeTab: uiStore.activeTab,
    isEn: isEn.value,
    settingsCategoryLabel: settingsCategoryLabel.value,
    settingsSectionLabel: settingsSectionLabel.value
  })
);
</script>
