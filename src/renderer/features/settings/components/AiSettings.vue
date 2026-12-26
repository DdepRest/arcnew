<template>
  <div 
    ref="scrollContainer" 
    @scroll="onScroll"
    class="settings-scroll-container flex-1 min-h-0 h-full w-full overflow-y-auto arc-scroll px-3 sm:px-6 md:pl-8 md:pr-6 lg:pl-12 lg:pr-10 pt-2.5 sm:pt-5 md:pt-7 pb-4 lg:pb-20 bg-transparent"
  >
    <div :class="[sectionWidthClass, 'w-full mx-auto flex flex-col gap-3.5 sm:gap-6']">
      <!-- Page 1: Model Routing & Orchestration -->
      <RoutingSection v-if="currentSectionId === 'section-routing'" />

      <!-- Page 2: Cloud Providers & Gateways -->
      <ProvidersSection v-else-if="currentSectionId === 'section-providers'" />

      <!-- Page 3: Local AI Runtimes -->
      <LocalAISection v-else-if="currentSectionId === 'section-local-ai'" />

      <!-- Page 4: Models & Downloads Hub -->
      <ModelManagerSection v-else-if="currentSectionId === 'section-models'" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useSettingsNav, resolveTabAndSection } from '../composables/useSettingsNav';
import { useSettingsStore } from '../stores/settings.store';
import { getSectionMaxWidthClass } from '../config/settings-layout.registry';

import RoutingSection from './sections/RoutingSection.vue';
import ProvidersSection from './sections/ProvidersSection.vue';
import LocalAISection from './sections/LocalAISection.vue';
import ModelManagerSection from './sections/ModelManagerSection.vue';

const VALID_SECTIONS = ['section-routing', 'section-providers', 'section-local-ai', 'section-models'] as const;

const scrollContainer = ref<HTMLElement | null>(null);
const settingsStore = useSettingsStore();
const { activeSection, saveSectionScroll, getSectionScroll } = useSettingsNav();

const currentSectionId = computed(() => {
  const resolved = resolveTabAndSection('intelligence', activeSection.value);
  if (resolved.tab === 'intelligence' && (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    return resolved.sectionId;
  }
  return 'section-routing';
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
  const resolved = resolveTabAndSection('intelligence', activeSection.value);
  if (resolved.tab !== 'intelligence' || !(VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    activeSection.value = 'section-routing';
  } else if (resolved.isLegacyAlias) {
    activeSection.value = resolved.sectionId;
  }
  if (scrollContainer.value && !settingsStore.pendingHighlightId && !settingsStore.pendingHighlightQuery) {
    scrollContainer.value.scrollTop = getSectionScroll(currentSectionId.value);
  }
});
</script>
