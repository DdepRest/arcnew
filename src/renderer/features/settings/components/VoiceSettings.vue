<template>
  <div
    ref="scrollContainer"
    @scroll="onScroll"
    class="settings-scroll-container flex-1 min-h-0 h-full w-full overflow-y-auto arc-scroll px-3 sm:px-6 md:pl-10 md:pr-8 lg:pl-12 lg:pr-10 pt-5 sm:pt-7 pb-24 scroll-smooth bg-transparent"
  >
    <div :class="[sectionWidthClass, 'w-full mx-auto flex flex-col gap-6']">
      <!-- Page 1: Speech Recognition (STT) -->
      <STTSection v-if="currentSectionId === 'section-stt'" />

      <!-- Page 2: Speech Synthesis (TTS) -->
      <TTSSection v-else-if="currentSectionId === 'section-tts'" />

      <!-- Page 3: Audio & Microphone Activation -->
      <VoiceAudioSection v-else-if="currentSectionId === 'section-voice-audio'" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { useSettingsNav, resolveTabAndSection } from '../composables/useSettingsNav';
import { useSettingsStore } from '../stores/settings.store';
import { getSectionMaxWidthClass } from '../config/settings-layout.registry';

import STTSection from './sections/STTSection.vue';
import TTSSection from './sections/TTSSection.vue';
import VoiceAudioSection from './sections/voice/VoiceAudioSection.vue';

const VALID_SECTIONS = ['section-stt', 'section-tts', 'section-voice-audio'] as const;

const scrollContainer = ref<HTMLElement | null>(null);
const settingsStore = useSettingsStore();
const { activeSection, saveSectionScroll, getSectionScroll } = useSettingsNav();

const currentSectionId = computed(() => {
  const resolved = resolveTabAndSection('voice', activeSection.value);
  if (resolved.tab === 'voice' && (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    return resolved.sectionId;
  }
  return 'section-stt';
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

