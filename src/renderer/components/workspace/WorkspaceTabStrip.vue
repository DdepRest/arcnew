<template>
  <div
    role="tablist"
    :aria-label="ariaLabel"
    class="flex items-center gap-3.5 sm:gap-5 pr-2 shrink-0 select-none"
  >
    <button
      v-for="(tab, idx) in tabs"
      :key="tab.id"
      :id="tabDomId(tab.id)"
      type="button"
      role="tab"
      :data-testid="tab.testId"
      :aria-selected="modelValue === tab.id"
      :tabindex="modelValue === tab.id ? 0 : -1"
      @click="emit('update:modelValue', tab.id)"
      @keydown="onKeydown(idx, $event)"
      class="relative flex items-center gap-1.5 pb-2.5 pt-1 min-h-[44px] sm:min-h-0 text-xs font-mono font-semibold uppercase tracking-[0.10em] transition-colors cursor-pointer whitespace-nowrap shrink-0 outline-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-sm"
      :class="modelValue === tab.id
        ? 'text-[var(--arc-text-primary)]'
        : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
    >
      <span
        v-if="tab.dotClass"
        aria-hidden="true"
        class="w-1.5 h-1.5 rounded-full shrink-0"
        :class="tab.dotClass"
      ></span>
      <span>{{ tab.label }}</span>
      <span
        v-if="typeof tab.count === 'number'"
        class="text-xs font-mono text-[var(--arc-text-muted)] tabular-nums"
      >
        ({{ tab.count }})
      </span>
      <span
        v-if="modelValue === tab.id"
        aria-hidden="true"
        class="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)] rounded-full"
      ></span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { nextTick } from 'vue';
import { resolveNextTabIndex, type WorkspaceTabItem } from './workspace-helpers';

const props = withDefaults(defineProps<{
  tabs: ReadonlyArray<WorkspaceTabItem>;
  modelValue: string;
  ariaLabel?: string;
  idPrefix?: string;
}>(), {
  ariaLabel: 'Разделы',
  idPrefix: 'workspace-tab'
});

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

function tabDomId(tabId: string): string {
  return `${props.idPrefix}-${tabId}`;
}

async function onKeydown(index: number, event: KeyboardEvent) {
  const nextIndex = resolveNextTabIndex(index, props.tabs.length, event.key);
  if (nextIndex === -1) return;
  event.preventDefault();
  const nextTab = props.tabs[nextIndex];
  if (!nextTab) return;
  emit('update:modelValue', nextTab.id);
  await nextTick();
  document.getElementById(tabDomId(nextTab.id))?.focus();
}
</script>
