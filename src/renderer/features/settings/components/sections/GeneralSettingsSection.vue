<template>
  <div
    ref="scrollContainer"
    @scroll="onScroll"
    class="settings-scroll-container flex-1 min-h-0 h-full w-full overflow-y-auto arc-scroll px-3 sm:px-6 md:pl-10 md:pr-8 lg:pl-12 lg:pr-10 pt-5 sm:pt-7 pb-24 scroll-smooth bg-transparent"
  >
    <div :class="[sectionWidthClass, 'w-full mx-auto flex flex-col gap-6']">
      <!-- Page 1: Quick Core Settings -->
      <QuickCoreSection v-if="currentSectionId === 'section-quick'" />

      <!-- Page 2: Appearance & Visuals -->
      <AppearanceSection v-else-if="currentSectionId === 'section-appearance'" />

      <!-- Page 3: Navigation & Tabs -->
      <TabNavigationSection v-else-if="currentSectionId === 'section-navigation'" />

      <!-- Page 4: Panels & Widgets -->
      <WidgetControlsSection v-else-if="currentSectionId === 'section-widgets'" />

      <!-- Page 5: Hotkeys -->
      <HotkeysSection v-else-if="currentSectionId === 'section-hotkeys'" />

      <!-- Page 6: Integrations (VK Music & Web Search) -->
      <VkIntegrationsSection v-else-if="currentSectionId === 'section-integrations'" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useSettingsNav, resolveTabAndSection } from '../../composables/useSettingsNav';
import { useSettingsStore } from '../../stores/settings.store';
import { getSectionMaxWidthClass } from '../../config/settings-layout.registry';

import QuickCoreSection from './general/QuickCoreSection.vue';
import AppearanceSection from './general/AppearanceSection.vue';
import TabNavigationSection from './general/TabNavigationSection.vue';
import WidgetControlsSection from './general/WidgetControlsSection.vue';
import VkIntegrationsSection from './general/VkIntegrationsSection.vue';
import HotkeysSection from './general/HotkeysSection.vue';

const VALID_SECTIONS = [
  'section-quick',
  'section-appearance',
  'section-navigation',
  'section-widgets',
  'section-hotkeys',
  'section-integrations'
] as const;

const scrollContainer = ref<HTMLElement | null>(null);
const settingsStore = useSettingsStore();
const { activeSection, saveSectionScroll, getSectionScroll } = useSettingsNav();

const currentSectionId = computed(() => {
  const resolved = resolveTabAndSection('core', activeSection.value);
  if (resolved.tab === 'core' && (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    return resolved.sectionId;
  }
  return 'section-quick';
});

const sectionWidthClass = computed(() => getSectionMaxWidthClass(currentSectionId.value));

function onScroll(e: Event) {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  saveSectionScroll(currentSectionId.value, el.scrollTop);
}

watch(currentSectionId, async (newSec) => {
  await nextTick();
  if (!scrollContainer.value) return;
  if (!settingsStore.pendingHighlightId && !settingsStore.pendingHighlightQuery) {
    scrollContainer.value.scrollTop = getSectionScroll(newSec);
  }
});

onMounted(() => {
  if (scrollContainer.value && !settingsStore.pendingHighlightId && !settingsStore.pendingHighlightQuery) {
    scrollContainer.value.scrollTop = getSectionScroll(currentSectionId.value);
  }
});
</script>
