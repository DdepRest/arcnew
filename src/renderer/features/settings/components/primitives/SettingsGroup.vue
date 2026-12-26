<template>
  <div class="flex flex-col gap-2 sm:gap-2.5" :id="id" :style="{ fontFamily: 'var(--font-ui)' }">
    <!-- Functional Group Header (Level 2 Hierarchy — Quiet Section Rail) -->
    <div
      v-if="title || $slots.header || $slots.actions"
      class="flex flex-col sm:flex-row sm:items-end justify-between gap-1.5 px-0.5 select-none"
    >
      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
        <slot v-if="$slots.header" name="header" />
        <template v-else>
          <div class="flex items-center gap-x-2 gap-y-0.5 flex-wrap">
            <span
              v-if="indexLabel"
              class="text-xs font-mono font-medium text-[var(--arc-text-machine)] tracking-wider shrink-0 tabular-nums"
            >
              {{ indexLabel }}
            </span>
            <component
              :is="icon"
              v-if="icon"
              class="w-4 h-4 text-[var(--arc-text-machine)] shrink-0"
            />
            <h3 class="text-[14.5px] sm:text-[15.5px] font-semibold text-[var(--arc-text-primary)] tracking-tight leading-snug">
              {{ title }}
            </h3>
            <span
              v-if="badgeText"
              class="text-xs font-mono text-[var(--arc-text-machine)] tabular-nums"
            >
              <span class="hidden sm:inline" aria-hidden="true">· </span>{{ badgeText }}
            </span>
          </div>
          <p v-if="description" class="text-[12.5px] sm:text-[13px] text-[var(--arc-text-hint)] leading-[1.45] max-w-[68ch]">
            {{ description }}
          </p>
        </template>
      </div>

      <div v-if="$slots.actions" class="flex items-center gap-2 shrink-0">
        <slot name="actions" />
      </div>
    </div>

    <!-- Functional Group Content -->
    <div class="flex flex-col gap-2.5 sm:gap-3">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue';

defineProps<{
  id?: string;
  title?: string;
  description?: string;
  indexLabel?: string;
  badgeText?: string;
  icon?: Component;
}>();
</script>
