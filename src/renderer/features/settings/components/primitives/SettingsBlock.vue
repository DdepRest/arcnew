<template>
  <div
    class="group/block relative transition-colors"
    :class="[variantClass, blockClass]"
    :style="blockStyle"
  >
    <!-- Block Header (Optional) -->
    <div
      v-if="$slots.header || title || $slots.actions"
      class="flex items-center justify-between gap-2 border-b border-[var(--arc-divider)]"
      :class="variant === 'plain' ? 'px-0 py-2.5' : 'px-3.5 sm:px-5 py-3'"
    >
      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
        <slot v-if="$slots.header" name="header" />
        <div v-else-if="title" class="flex items-center gap-2.5 flex-wrap">
          <component :is="icon" v-if="icon" class="w-4 h-4 text-[var(--arc-text-secondary)] shrink-0" />
          <span class="text-[14px] font-semibold text-[var(--arc-text-primary)] tracking-tight leading-[1.35]">
            {{ title }}
          </span>
          <span v-if="subtitle" class="text-[12.5px] text-[var(--arc-text-hint)] font-normal leading-[1.5]">
            · {{ subtitle }}
          </span>
        </div>
      </div>
      <div v-if="$slots.actions" class="flex items-center gap-2 shrink-0 ml-2">
        <slot name="actions" />
      </div>
    </div>

    <!-- Rows Container (Quiet internal dividers) -->
    <div class="divide-y divide-[var(--arc-divider)]">
      <slot />
    </div>

    <!-- Collapsible Technical Details Slot via unified SettingsDisclosure -->
    <div
      v-if="$slots.details"
      class="border-t border-[var(--arc-divider)]"
      :class="variant === 'plain' ? 'pt-2 bg-transparent' : 'p-2 sm:p-2.5 bg-[var(--arc-well)]'"
    >
      <SettingsDisclosure variant="plain" :title="detailsLabel || 'Технические детали'">
        <div class="px-3.5 sm:px-5 py-3.5 text-xs">
          <slot name="details" />
        </div>
      </SettingsDisclosure>
    </div>

    <!-- Optional Footer Action Strip (CrossLinks / Quiet Secondary Navigation) -->
    <div
      v-if="$slots.footer"
      class="border-t border-[var(--arc-divider)] py-2.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2"
      :class="variant === 'plain' ? 'px-0 bg-transparent' : 'px-3.5 sm:px-5 bg-[var(--arc-well)]'"
    >
      <slot name="footer" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, type Component, type CSSProperties } from 'vue';
import SettingsDisclosure from './SettingsDisclosure.vue';

const props = withDefaults(defineProps<{
  title?: string;
  subtitle?: string;
  eyebrow?: string;
  icon?: Component;
  detailsLabel?: string;
  blockClass?: string;
  variant?: 'card' | 'plain' | 'inset';
}>(), {
  variant: 'card'
});

const variantClass = computed(() => {
  if (props.variant === 'plain') {
    return 'overflow-visible bg-transparent border-0 rounded-none';
  }
  if (props.variant === 'inset') {
    return 'overflow-hidden rounded-[var(--arc-radius-block,14px)] border border-[var(--arc-hairline)] bg-[var(--arc-well)]';
  }
  return 'overflow-hidden rounded-[var(--arc-radius-block,14px)] border border-[var(--arc-edge-strong)] bg-[var(--arc-block)]';
});

const blockStyle = computed<CSSProperties>(() => {
  if (props.variant === 'card') {
    return {
      fontFamily: 'var(--font-ui)',
      background: 'var(--arc-block-gradient)',
      boxShadow: 'var(--arc-block-elevation)'
    };
  }
  return {
    fontFamily: 'var(--font-ui)'
  };
});
</script>
