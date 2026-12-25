<template>
  <button
    :id="'tab-' + name"
    role="tab"
    :aria-selected="isActive"
    :aria-controls="'panel-' + name"
    :aria-label="label"
    :tabindex="isActive ? 0 : -1"
    class="group flex items-center justify-center gap-1.5 font-mono uppercase transition-colors duration-150 relative select-none shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
    :class="[
      isPinned 
        ? 'w-[34px] h-[34px] rounded-[10px]' 
        : 'h-[34px] px-2.5 rounded-[10px] text-xs tracking-wide font-medium',
      isActive 
        ? 'text-[var(--accent)] font-semibold' 
        : 'text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)]'
    ]"
    @click="$emit('select', name)"
    @keydown="$emit('keydown', $event, name)"
    @contextmenu.prevent="$emit('contextmenu', $event, name)"
    :title="label"
  >
    <!-- Icon Component -->
    <component 
      :is="iconComponent" 
      class="shrink-0 transition-colors duration-150"
      :class="[
        isPinned ? 'w-4 h-4' : 'w-3.5 h-3.5',
        isActive ? 'text-[var(--accent)]' : 'text-[var(--arc-text-muted)] group-hover:text-[var(--arc-text-primary)]'
      ]" 
    />
    
    <!-- Tab Label (Only if not pinned) -->
    <span v-if="!isPinned" class="font-mono uppercase whitespace-nowrap tracking-wide text-xs">{{ label }}</span>

    <!-- Active Indicator for Pinned Tabs (Precision Pip) -->
    <span 
      v-if="isPinned && isActive" 
      class="absolute bottom-1 w-1 h-1 bg-[var(--accent)] rounded-full"
    ></span>
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { TabName } from '../../../shared/types/ui';
import { NAVIGATION_ITEMS } from '../../config/navigation.registry';
import { getNavigationIcon } from '../../config/navigation.icons';

const props = defineProps<{
  name: TabName;
  isActive: boolean;
  isPinned: boolean;
}>();

defineEmits<{
  (e: 'select', name: TabName): void;
  (e: 'keydown', event: KeyboardEvent, name: TabName): void;
  (e: 'contextmenu', event: MouseEvent, name: TabName): void;
}>();

const label = computed(() => {
  return NAVIGATION_ITEMS[props.name]?.tabBarLabel || String(props.name).toUpperCase();
});

const iconComponent = computed(() => {
  const iconKey = NAVIGATION_ITEMS[props.name]?.iconKey ?? 'core';
  return getNavigationIcon(iconKey);
});
</script>
