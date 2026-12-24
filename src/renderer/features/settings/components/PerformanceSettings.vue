<template>
  <div
    ref="scrollContainer"
    @scroll="onScroll"
    class="settings-scroll-container flex-1 min-h-0 h-full w-full overflow-y-auto arc-scroll px-3 sm:px-6 md:pl-10 md:pr-8 lg:pl-12 lg:pr-10 pt-5 sm:pt-7 pb-24 scroll-smooth select-none text-[var(--arc-text-primary)] bg-transparent"
  >
    <div :class="[sectionWidthClass, 'w-full mx-auto flex flex-col gap-6']">
      <!-- Page 1: Graphics & 3D Reactor Engine -->
      <GraphicsReactorSection v-if="currentSectionId === 'section-graphics'" />

      <!-- Page 2: Performance Options -->
      <PerformanceOptionsSection v-else-if="currentSectionId === 'section-performance'" />

      <!-- Page 3: Diagnostics & Logs -->
      <DiagnosticsSection v-else-if="currentSectionId === 'section-diagnostics'" />

      <!-- Page 4: Safety & Permissions -->
      <SafetySecuritySection v-else-if="currentSectionId === 'section-safety'" />

      <!-- Page 5: Storage & Data -->
      <StorageDataSection v-else-if="currentSectionId === 'section-storage'" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useSettingsNav, resolveTabAndSection } from '../composables/useSettingsNav';
import { useSettingsStore } from '../stores/settings.store';
import { getSectionMaxWidthClass } from '../config/settings-layout.registry';

import GraphicsReactorSection from './sections/system/GraphicsReactorSection.vue';
import StorageDataSection from './sections/system/StorageDataSection.vue';
import SafetySecuritySection from './sections/system/SafetySecuritySection.vue';
import DiagnosticsSection from './sections/system/DiagnosticsSection.vue';
import PerformanceOptionsSection from './sections/system/PerformanceOptionsSection.vue';

const VALID_SECTIONS = [
  'section-graphics',
  'section-performance',
  'section-diagnostics',
  'section-safety',
  'section-storage'
] as const;

const scrollContainer = ref<HTMLElement | null>(null);
const settingsStore = useSettingsStore();
const { activeSection, saveSectionScroll, getSectionScroll } = useSettingsNav();

const currentSectionId = computed(() => {
  const resolved = resolveTabAndSection('system', activeSection.value);
  if (resolved.tab === 'system' && (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    return resolved.sectionId;
  }
  return 'section-graphics';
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
