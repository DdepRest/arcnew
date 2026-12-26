<template>
  <transition name="toast-slide">
    <div 
      v-if="settingsStore.lastChangedToastVisible && settingsStore.lastChangedState"
      class="fixed z-[99950] flex items-center gap-3 sm:gap-4 px-3.5 sm:px-4 py-3 bg-[var(--arc-popover)] border border-[var(--arc-hairline)] rounded-[16px] text-[var(--arc-text-primary)] font-sans pointer-events-auto"
      :style="{
        bottom: isMobileWorkspaceToast
          ? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'
          : 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)',
        right: 'calc(16px + var(--arc-safe-right, 0px))',
        maxWidth: 'calc(100vw - 32px - var(--arc-safe-left, 0px) - var(--arc-safe-right, 0px))',
        background: 'linear-gradient(180deg, #161616 0%, #0E0E0E 100%)',
        boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 16px 40px rgba(0, 0, 0, 0.85)'
      }"
    >
      <div class="flex items-center gap-2">
        <span
          class="w-2 h-2 rounded-full"
          :class="settingsStore.lastChangedState.variant === 'error'
            ? 'bg-[var(--status-err)]'
            : settingsStore.lastChangedState.variant === 'warn'
              ? 'bg-[var(--status-warn)]'
              : 'bg-[var(--accent)] animate-pulse shadow-[0_0_8px_var(--accent)]'"
        ></span>
        <span
          class="text-xs font-bold uppercase tracking-widest font-mono"
          :class="settingsStore.lastChangedState.variant === 'error'
            ? 'text-[var(--status-err)]'
            : settingsStore.lastChangedState.variant === 'warn'
              ? 'text-[var(--status-warn)]'
              : 'text-[var(--accent)]'"
        >
          {{ settingsStore.lastChangedState.badgeLabel
            || (settingsStore.lastChangedState.variant === 'error'
              ? (settingsStore.language === 'EN' ? '✦ SYNC FAIL' : '✦ ОШИБКА БД')
              : settingsStore.lastChangedState.variant === 'warn'
                ? (settingsStore.language === 'EN' ? '✦ LOCAL TEMPLATE' : '✦ ЛОКАЛЬНЫЙ ШАБЛОН')
                : '✦ SYNCED') }}
        </span>
      </div>

      <div class="h-4 w-[1px] bg-[var(--arc-divider)]"></div>

      <div class="text-xs text-[var(--arc-text-primary)] font-medium max-w-[260px] truncate" :title="settingsStore.lastChangedState.label">
        {{ settingsStore.lastChangedState.label }}
      </div>

      <button
        v-if="!settingsStore.lastChangedState.hideAction"
        @click="settingsStore.lastChangedState.undo()"
        class="ml-2 px-3 py-1 text-xs font-medium theme-accent-btn rounded-full transition duration-200 cursor-pointer flex items-center gap-1 active:scale-95 shrink-0"
      >
        <RotateCcw v-if="settingsStore.lastChangedState.variant === 'error' || settingsStore.lastChangedState.variant === 'warn'" class="w-3 h-3" />
        <Undo2 v-else class="w-3 h-3" />
        <span>
          {{ settingsStore.lastChangedState.actionLabel
            || (settingsStore.lastChangedState.variant === 'error'
              ? (settingsStore.language === 'EN' ? 'Retry' : 'Повторить')
              : (settingsStore.language === 'EN' ? 'Undo' : 'Отменить')) }}
        </span>
      </button>

      <button
        @click="settingsStore.dismissSyncToast()"
        class="text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors p-1 rounded-full hover:bg-[var(--arc-hover)] cursor-pointer"
        title="Close"
      >
        <X class="w-3.5 h-3.5" />
      </button>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { useViewportContract } from '../../composables/useViewportContract';
import { Undo2, RotateCcw, X } from 'lucide-vue-next';

const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const { mobileWorkspace } = useViewportContract();
const isMobileWorkspaceToast = computed(() => uiStore.activeTab !== 'core' && mobileWorkspace.value);
</script>

<style scoped>
.toast-slide-enter-active,
.toast-slide-leave-active {
  transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
}

.toast-slide-enter-from,
.toast-slide-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.95);
}
</style>
