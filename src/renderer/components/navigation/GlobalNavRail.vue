<template>
  <nav
    aria-label="Глобальная навигация"
    data-testid="global-nav-rail"
    class="hidden lg:flex flex-col items-center justify-between absolute bottom-0 z-40 py-2.5 bg-[var(--arc-rail)] border-r border-[var(--arc-divider)] select-none"
    :style="{
      top: 'var(--arc-shell-top, 38px)',
      left: 'var(--arc-safe-left, 0px)',
      width: 'var(--arc-desktop-rail-w, 56px)',
      paddingBottom: 'calc(10px + var(--arc-safe-bottom, 0px))'
    }"
  >
    <!-- Primary & Workspace destinations -->
    <div class="flex flex-col items-center gap-1 w-full px-1.5 min-h-0 overflow-y-auto rail-scroll">
      <button
        v-for="item in primaryItems"
        :key="item.id"
        type="button"
        :data-testid="`global-rail-item-${item.id}`"
        :aria-label="itemLabel(item)"
        :aria-current="activeRailId === item.id ? 'page' : undefined"
        :title="itemLabel(item)"
        @click="navigate(item.id)"
        class="relative flex items-center justify-center w-10 h-10 rounded-[10px] border transition-colors cursor-pointer shrink-0 outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        :class="activeRailId === item.id
          ? 'bg-[var(--arc-selected)] text-[var(--accent)] border-[var(--arc-hairline)]'
          : 'bg-transparent text-[var(--arc-text-muted)] border-transparent hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)]'"
      >
        <span
          v-if="activeRailId === item.id"
          aria-hidden="true"
          class="absolute -left-[7px] top-2 bottom-2 w-[2px] rounded-r-full bg-[var(--accent)]"
        ></span>
        <component :is="getNavigationIcon(item.iconKey)" class="w-[18px] h-[18px] shrink-0" />
      </button>
    </div>

    <!-- Bottom anchored utilities: Spotlight, Modules, Settings -->
    <div class="flex flex-col items-center gap-1 w-full px-1.5 pt-2 mt-2 border-t border-[var(--arc-hairline)] shrink-0">
      <button
        type="button"
        data-testid="global-rail-spotlight"
        :aria-label="isEn ? 'Search (Ctrl+K)' : 'Поиск (Ctrl+K)'"
        :title="isEn ? 'Search (Ctrl+K)' : 'Поиск (Ctrl+K)'"
        @click="openSpotlight"
        class="flex items-center justify-center w-10 h-10 rounded-[10px] border border-transparent bg-transparent text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-colors cursor-pointer shrink-0 outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
      >
        <Search class="w-[18px] h-[18px] shrink-0" />
      </button>

      <button
        v-for="item in utilityItems"
        :key="item.id"
        type="button"
        :data-testid="`global-rail-item-${item.id}`"
        :aria-label="itemLabel(item)"
        :aria-current="activeRailId === item.id ? 'page' : undefined"
        :title="itemLabel(item)"
        @click="navigate(item.id)"
        class="relative flex items-center justify-center w-10 h-10 rounded-[10px] border transition-colors cursor-pointer shrink-0 outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        :class="activeRailId === item.id
          ? 'bg-[var(--arc-selected)] text-[var(--accent)] border-[var(--arc-hairline)]'
          : 'bg-transparent text-[var(--arc-text-muted)] border-transparent hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)]'"
      >
        <span
          v-if="activeRailId === item.id"
          aria-hidden="true"
          class="absolute -left-[7px] top-2 bottom-2 w-[2px] rounded-r-full bg-[var(--accent)]"
        ></span>
        <component :is="getNavigationIcon(item.iconKey)" class="w-[18px] h-[18px] shrink-0" />
      </button>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Search } from 'lucide-vue-next';
import type { TabName } from '../../../shared/types/ui';
import { useUIStore } from '../../stores/ui.store';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import {
  getGlobalRailItems,
  resolveGlobalRailActiveId,
  type NavPresentationDef
} from '../../config/navigation.registry';
import { getNavigationIcon } from '../../config/navigation.icons';

const BOTTOM_UTILITY_IDS = new Set<TabName>(['modules', 'settings']);

const uiStore = useUIStore();
const settingsStore = useSettingsStore();

const isEn = computed(() => settingsStore.language === 'EN');
const allRailItems = computed(() => getGlobalRailItems());

const primaryItems = computed(() =>
  allRailItems.value.filter((item) => !BOTTOM_UTILITY_IDS.has(item.id))
);

const utilityItems = computed(() =>
  allRailItems.value.filter((item) => BOTTOM_UTILITY_IDS.has(item.id))
);

const activeRailId = computed(() => resolveGlobalRailActiveId(uiStore.activeTab));

function itemLabel(item: NavPresentationDef): string {
  return isEn.value ? item.labelEn : item.labelRu;
}

function navigate(tab: TabName) {
  uiStore.setActiveTab(tab);
}

function openSpotlight() {
  window.dispatchEvent(new CustomEvent('open-spotlight'));
}
</script>

<style scoped>
.rail-scroll::-webkit-scrollbar {
  width: 0;
  height: 0;
}
</style>
