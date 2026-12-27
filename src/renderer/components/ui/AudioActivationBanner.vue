<template>
  <button
    v-if="isVisible"
    type="button"
    data-testid="audio-activation-banner"
    :data-variant="variant"
    :class="rootClasses"
    @click="handleActivate"
  >
    <span class="w-6 h-6 rounded-full bg-[var(--arc-block)] border border-[var(--arc-hairline)] flex items-center justify-center shrink-0">
      <svg
        v-if="isClickMode"
        class="w-3.5 h-3.5 text-[var(--status-ok)]"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5 19h4l5 5V0L9 5H5v14z" />
      </svg>
      <svg
        v-else
        class="w-3.5 h-3.5 text-[var(--accent)]"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
      </svg>
    </span>

    <span class="min-w-0 flex flex-wrap sm:flex-nowrap items-baseline gap-x-2 gap-y-0.5 leading-snug">
      <span class="text-xs sm:text-[13px] font-sans font-medium text-[var(--arc-text-primary)] shrink-0">
        {{ isClickMode ? 'Включить звук' : "Скажите 'АРК'" }}
      </span>
      <span class="hidden sm:inline text-xs font-mono text-[var(--arc-text-muted)]" aria-hidden="true">·</span>
      <span class="text-xs font-mono text-[var(--arc-text-muted)] tracking-wide truncate">
        {{ isClickMode ? 'Кликните для разблокировки' : 'Для активации аудио' }}
      </span>
    </span>
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { audioManager } from '../../composables/useAudioManager';
import { useSettingsStore } from '../../features/settings/stores/settings.store';

const props = withDefaults(defineProps<{
  show?: boolean;
  variant?: 'workspace' | 'core';
}>(), {
  show: false,
  variant: 'workspace'
});

const settingsStore = useSettingsStore();

const isVisible = computed(() => props.show && !audioManager.isUnlocked.value);
const isClickMode = computed(() => (settingsStore as any).audioActivationMode === 'click');

const rootClasses = computed(() => {
  if (props.variant === 'core') {
    return 'w-auto max-w-full min-h-[44px] lg:min-h-[38px] px-3.5 sm:px-4 py-1.5 bg-[var(--arc-popover)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] rounded-[12px] flex items-center justify-center gap-2.5 text-left transition-colors cursor-pointer select-none pointer-events-auto outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]';
  }
  return 'w-full shrink-0 min-h-[44px] lg:min-h-[38px] px-3 sm:px-4 py-1.5 bg-[var(--arc-rail)] hover:bg-[var(--arc-hover)] border-b border-[var(--arc-divider)] flex items-center justify-center gap-2.5 text-left transition-colors cursor-pointer select-none outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]';
});

function handleActivate() {
  void audioManager.resume();
}
</script>
