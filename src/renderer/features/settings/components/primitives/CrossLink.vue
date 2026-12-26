<template>
  <button
    v-if="variant === 'inline'"
    type="button"
    @click="handleClick"
    class="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[32px] py-1 text-xs font-sans font-medium text-[var(--arc-text-primary)] underline decoration-[var(--arc-edge-strong)] hover:decoration-[var(--accent)] underline-offset-4 transition-colors cursor-pointer group outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded"
    :style="{ fontFamily: 'var(--font-ui)' }"
  >
    <component :is="icon" v-if="icon" class="w-3.5 h-3.5 text-[var(--arc-text-muted)] group-hover:text-[var(--accent)] shrink-0 transition-colors" />
    <span><slot>{{ label }}</slot></span>
    <ArrowRight class="w-3.5 h-3.5 text-[var(--arc-text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)] shrink-0" />
  </button>

  <button
    v-else
    type="button"
    @click="handleClick"
    class="group w-full sm:w-auto min-h-[44px] sm:min-h-[40px] px-3.5 py-2.5 rounded-[var(--radius-control,8px)] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] hover:border-[var(--arc-edge-strong)] active:bg-[var(--arc-selected)] text-left flex items-center justify-between gap-3 transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
    :style="{ fontFamily: 'var(--font-ui)' }"
  >
    <span class="flex items-center gap-2.5 min-w-0">
      <component :is="icon" v-if="icon" class="w-4 h-4 text-[var(--arc-text-muted)] group-hover:text-[var(--accent)] shrink-0 transition-colors" />
      <span class="flex flex-col gap-0.5 min-w-0">
        <span class="text-[12.5px] sm:text-[13px] font-sans font-medium text-[var(--arc-text-primary)] leading-snug">
          <slot>{{ label }}</slot>
        </span>
        <span v-if="description" class="text-xs font-sans text-[var(--arc-text-hint)] leading-snug">
          {{ description }}
        </span>
      </span>
    </span>
    <ChevronRight class="w-4 h-4 text-[var(--arc-text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)] shrink-0" />
  </button>
</template>

<script setup lang="ts">
import type { Component } from 'vue';
import { ArrowRight, ChevronRight } from 'lucide-vue-next';
import { useSettingsNav, resolveTabAndSection, type SettingsTab } from '../../composables/useSettingsNav';

const props = withDefaults(defineProps<{
  label?: string;
  description?: string;
  icon?: Component;
  variant?: 'action' | 'inline';
  tab?: SettingsTab;
  sectionId?: string;
  targetId?: string;
  query?: string;
}>(), {
  variant: 'action'
});

const emit = defineEmits<{
  (e: 'click'): void;
}>();

const { navigateToSection } = useSettingsNav();

function handleClick() {
  emit('click');
  if (props.tab || props.sectionId) {
    const resolved = resolveTabAndSection(props.tab, props.sectionId);
    navigateToSection(resolved.tab, resolved.sectionId, props.query, props.targetId);
  }
}
</script>
