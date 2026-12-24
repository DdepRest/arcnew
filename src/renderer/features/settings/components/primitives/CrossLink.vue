<template>
  <button
    type="button"
    @click="handleClick"
    class="inline-flex items-center gap-1 text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] hover:underline underline-offset-4 transition-colors cursor-pointer group outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded py-0.5"
    :style="{ fontFamily: 'var(--font-ui)' }"
  >
    <span><slot>{{ label }}</slot></span>
    <ArrowRight class="w-3 h-3 text-[var(--arc-text-machine)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)] shrink-0" />
  </button>
</template>

<script setup lang="ts">
import { ArrowRight } from 'lucide-vue-next';
import { useSettingsNav, resolveTabAndSection, type SettingsTab } from '../../composables/useSettingsNav';

const props = defineProps<{
  label?: string;
  tab?: SettingsTab;
  sectionId?: string;
  targetId?: string;
  query?: string;
}>();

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
