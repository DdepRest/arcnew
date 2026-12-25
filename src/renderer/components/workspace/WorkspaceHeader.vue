<template>
  <header
    class="flex flex-col border-b border-[var(--arc-hairline)] shrink-0 bg-[var(--arc-plane)] select-none"
    :class="padded ? 'px-3 sm:px-8 pt-3 sm:pt-4' : ''"
    :style="{ backgroundImage: 'var(--arc-sheen)' }"
  >
    <div
      class="flex flex-wrap items-center justify-between gap-2.5 sm:gap-4"
      :class="$slots.tabs ? 'pb-2.5 sm:pb-3' : 'pb-3 sm:pb-4'"
    >
      <div class="flex items-center gap-2.5 sm:gap-3.5 min-w-0 max-w-full">
        <button
          v-if="showExit"
          type="button"
          :data-testid="exitTestId"
          :title="exitTitle"
          @click="handleExit"
          class="flex items-center gap-1.5 px-3 min-h-[44px] sm:min-h-[34px] rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-colors cursor-pointer text-xs font-mono font-semibold uppercase tracking-wider shrink-0 group outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          <ArrowLeft class="w-3.5 h-3.5 text-[var(--accent)] group-hover:-translate-x-0.5 transition-transform shrink-0" />
          <span>{{ exitLabel }}</span>
        </button>

        <div
          v-if="icon"
          class="w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0 bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-[var(--accent)]"
          aria-hidden="true"
        >
          <component :is="icon" class="w-4 h-4 shrink-0" />
        </div>

        <div class="min-w-0">
          <h1 class="font-sans font-semibold text-[15px] text-[var(--arc-text-primary)] tracking-normal leading-snug sm:truncate">
            {{ title }}
          </h1>
          <p
            v-if="subtitle"
            class="font-mono text-xs text-[var(--arc-text-muted)] tracking-normal mt-0.5 leading-snug break-words sm:truncate"
          >
            {{ subtitle }}
          </p>
        </div>
      </div>

      <div
        v-if="$slots.actions"
        class="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 w-full sm:w-auto"
      >
        <slot name="actions" />
      </div>
    </div>

    <div v-if="$slots.tabs" class="min-w-0 overflow-x-auto">
      <slot name="tabs" />
    </div>
  </header>
</template>

<script setup lang="ts">
import type { Component } from 'vue';
import { ArrowLeft } from 'lucide-vue-next';
import { useUIStore } from '../../stores/ui.store';

const props = withDefaults(defineProps<{
  title: string;
  subtitle?: string;
  icon?: Component;
  exitTestId?: string;
  exitLabel?: string;
  exitTitle?: string;
  showExit?: boolean;
  padded?: boolean;
}>(), {
  showExit: true,
  exitLabel: 'К Ядру',
  exitTitle: 'Вернуться к 3D-Ядру (Esc)',
  padded: true
});

const emit = defineEmits<{
  (e: 'exit'): void;
}>();

const uiStore = useUIStore();

function handleExit() {
  emit('exit');
  uiStore.setActiveTab('core');
}
</script>
