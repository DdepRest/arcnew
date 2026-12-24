<template>
  <div
    :role="isAlert ? 'alert' : 'status'"
    :aria-live="isAlert ? 'assertive' : 'polite'"
    class="flex items-start gap-2.5 px-3.5 py-2.5 bg-[var(--arc-well)] border-l-2 text-xs leading-relaxed"
    :class="borderToneClass"
    :style="{ fontFamily: 'var(--font-ui)' }"
  >
    <component
      :is="iconComponent"
      class="w-4 h-4 shrink-0 mt-0.5"
      :class="iconToneClass"
      aria-hidden="true"
    />
    <div class="flex flex-col gap-0.5 min-w-0 flex-1">
      <span
        v-if="title"
        class="font-semibold"
        :class="titleToneClass"
      >
        {{ title }}
      </span>
      <div class="text-[var(--arc-text-secondary)]">
        <slot />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Info, CheckCircle2, AlertTriangle, AlertCircle } from 'lucide-vue-next';

const props = withDefaults(defineProps<{
  tone?: 'info' | 'ok' | 'warn' | 'err';
  title?: string;
}>(), {
  tone: 'info'
});

const isAlert = computed(() => props.tone === 'err');

const iconComponent = computed(() => {
  if (props.tone === 'ok') return CheckCircle2;
  if (props.tone === 'warn') return AlertTriangle;
  if (props.tone === 'err') return AlertCircle;
  return Info;
});

const borderToneClass = computed(() => {
  if (props.tone === 'ok') return 'border-[var(--status-ok)]';
  if (props.tone === 'warn') return 'border-[var(--status-warn)]';
  if (props.tone === 'err') return 'border-[var(--status-err)]';
  return 'border-[var(--arc-text-machine)]';
});

const iconToneClass = computed(() => {
  if (props.tone === 'ok') return 'text-[var(--status-ok)]';
  if (props.tone === 'warn') return 'text-[var(--status-warn)]';
  if (props.tone === 'err') return 'text-[var(--status-err)]';
  return 'text-[var(--arc-text-secondary)]';
});

const titleToneClass = computed(() => {
  if (props.tone === 'ok') return 'text-[var(--status-ok)]';
  if (props.tone === 'warn') return 'text-[var(--status-warn)]';
  if (props.tone === 'err') return 'text-[var(--status-err)]';
  return 'text-[var(--arc-text-primary)]';
});
</script>
