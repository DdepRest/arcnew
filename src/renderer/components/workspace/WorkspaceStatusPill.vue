<template>
  <span
    :data-testid="testId"
    :title="title"
    class="inline-flex items-center gap-1.5 px-3 min-h-[28px] rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-xs font-mono uppercase tracking-wider shrink-0 select-none"
    :class="toneClasses.textClass"
  >
    <span
      aria-hidden="true"
      class="w-1.5 h-1.5 rounded-full shrink-0"
      :class="[toneClasses.dotClass, pulse ? 'animate-pulse' : '']"
    ></span>
    <span class="truncate">{{ label }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { resolveWorkspaceStatusClasses, type WorkspaceStatusTone } from './workspace-helpers';

const props = withDefaults(defineProps<{
  label: string;
  tone?: WorkspaceStatusTone;
  pulse?: boolean;
  title?: string;
  testId?: string;
}>(), {
  tone: 'off',
  pulse: false
});

const toneClasses = computed(() => resolveWorkspaceStatusClasses(props.tone));
</script>
