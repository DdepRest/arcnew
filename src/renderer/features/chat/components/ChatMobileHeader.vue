<template>
  <div class="flex lg:hidden items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--arc-divider)] shrink-0">
    <button
      type="button"
      data-testid="chat-open-sessions-drawer"
      :aria-expanded="isDrawerOpen"
      aria-label="Открыть список диалогов"
      @click="$emit('open-drawer')"
      class="flex items-center gap-1.5 min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-xs font-mono font-medium text-[var(--arc-text-primary)] transition-colors cursor-pointer shrink-0 outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
    >
      <PanelLeft class="w-4 h-4 text-[var(--accent)] shrink-0" />
      <span>Диалоги</span>
    </button>

    <span class="text-xs font-sans font-medium text-[var(--arc-text-secondary)] truncate min-w-0 flex-1 text-center">
      {{ activeSessionName }}
    </span>

    <button
      type="button"
      data-testid="chat-mobile-exit-to-core"
      title="Вернуться к 3D-Ядру"
      @click="$emit('exit-core')"
      class="flex items-center gap-1.5 min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-xs font-mono font-medium text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer shrink-0 outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
    >
      <ArrowLeft class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
      <span>К Ядру</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { PanelLeft, ArrowLeft } from 'lucide-vue-next';

defineProps<{
  isDrawerOpen: boolean;
  activeSessionName: string;
}>();

defineEmits<{
  (e: 'open-drawer'): void;
  (e: 'exit-core'): void;
}>();
</script>
