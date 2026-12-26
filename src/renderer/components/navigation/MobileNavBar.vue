<template>
  <nav
    v-show="!hideMobileNavForKeyboard"
    aria-label="Мобильная навигация"
    data-testid="mobile-nav-bar"
    class="flex lg:hidden items-stretch justify-around absolute left-0 right-0 z-40 bg-[var(--arc-rail)] border-t border-[var(--arc-divider)] select-none"
    :style="{
      bottom: 'var(--arc-ws-bottom-inset, 0px)',
      height: 'calc(var(--arc-mobile-nav-h, 56px) + var(--arc-effective-safe-bottom, 0px))',
      paddingBottom: 'var(--arc-effective-safe-bottom, 0px)',
      paddingLeft: 'calc(4px + var(--arc-safe-left, 0px))',
      paddingRight: 'calc(4px + var(--arc-safe-right, 0px))'
    }"
  >
    <button
      v-for="item in mobileItems"
      :key="item.id"
      type="button"
      :data-testid="`mobile-nav-item-${item.id}`"
      :aria-label="itemLabel(item)"
      :aria-current="activeSlot === item.id ? 'page' : undefined"
      @click="navigate(item.id)"
      class="relative flex-1 min-h-[44px] min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 rounded-[8px] transition-colors cursor-pointer outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
      :class="activeSlot === item.id
        ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)]'
        : 'bg-transparent text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)]'"
    >
      <span
        v-if="activeSlot === item.id"
        aria-hidden="true"
        class="absolute top-0 left-3 right-3 h-[2px] rounded-b-full bg-[var(--accent)]"
      ></span>
      <component
        :is="getNavigationIcon(item.iconKey)"
        class="w-4 h-4 shrink-0"
        :class="activeSlot === item.id ? 'text-[var(--accent)]' : ''"
      />
      <span class="text-xs font-sans leading-none truncate max-w-full">
        {{ itemLabel(item) }}
      </span>
    </button>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { TabName } from '../../../shared/types/ui';
import { useUIStore } from '../../stores/ui.store';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import {
  getMobileNavItems,
  resolveActiveNavSlot,
  type NavPresentationDef
} from '../../config/navigation.registry';
import { getNavigationIcon } from '../../config/navigation.icons';
import { useViewportContract } from '../../composables/useViewportContract';

const uiStore = useUIStore();
const settingsStore = useSettingsStore();
const { hideMobileNavForKeyboard } = useViewportContract();

const isEn = computed(() => settingsStore.language === 'EN');
const mobileItems = computed(() => getMobileNavItems());
const activeSlot = computed(() => resolveActiveNavSlot(uiStore.activeTab));

function itemLabel(item: NavPresentationDef): string {
  return isEn.value ? item.labelEn : item.labelRu;
}

function navigate(tab: TabName) {
  uiStore.setActiveTab(tab);
}
</script>
