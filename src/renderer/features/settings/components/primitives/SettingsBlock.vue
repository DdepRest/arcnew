<template>
  <div
    class="group/block relative overflow-hidden transition-colors rounded-[var(--arc-radius-block,14px)] border border-[var(--arc-edge-strong)] bg-[var(--arc-block)]"
    :class="blockClass"
    :style="{
      fontFamily: 'var(--font-ui)',
      background: 'var(--arc-block-gradient)',
      boxShadow: 'var(--arc-block-elevation)'
    }"
  >
    <!-- Block Header (Optional) -->
    <div
      v-if="title || $slots.header || $slots.actions"
      class="flex items-center justify-between px-3.5 sm:px-5 py-3 border-b border-[var(--arc-divider)]"
    >
      <div class="flex flex-col gap-0.5 min-w-0">
        <div class="flex items-center gap-2.5 flex-wrap">
          <component :is="icon" v-if="icon" class="w-4 h-4 text-[var(--arc-text-secondary)] shrink-0" />
          <span class="text-[14px] font-semibold text-[var(--arc-text-primary)] tracking-tight leading-[1.35]">
            {{ title }}
          </span>
          <span v-if="subtitle" class="text-[12.5px] text-[var(--arc-text-hint)] font-normal leading-[1.5]">
            · {{ subtitle }}
          </span>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0 ml-2">
        <slot name="actions" />
      </div>
    </div>

    <!-- Rows Container (Quiet internal dividers) -->
    <div class="divide-y divide-[var(--arc-divider)]">
      <slot />
    </div>

    <!-- Collapsible Technical Details Slot via unified SettingsDisclosure -->
    <div v-if="$slots.details" class="border-t border-[var(--arc-divider)] p-2 sm:p-2.5 bg-[var(--arc-well)]">
      <SettingsDisclosure :title="detailsLabel || 'Технические детали'">
        <div class="px-3.5 sm:px-5 py-3.5 text-xs">
          <slot name="details" />
        </div>
      </SettingsDisclosure>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue';
import SettingsDisclosure from './SettingsDisclosure.vue';

defineProps<{
  title?: string;
  subtitle?: string;
  eyebrow?: string;
  icon?: Component;
  detailsLabel?: string;
  blockClass?: string;
}>();
</script>
