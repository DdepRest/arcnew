<template>
  <Transition name="fade-slide">
    <div 
      v-if="terminalStore.isTerminalVisible" 
      ref="terminalPanelRef"
      role="dialog"
      :aria-labelledby="terminalTitleId"
      tabindex="-1"
      class="fixed inset-x-3 w-auto overflow-x-hidden sm:inset-x-auto sm:right-6 sm:w-[440px] bg-[var(--arc-popover)] border border-[var(--arc-hairline)] rounded-[16px] overflow-hidden flex flex-col z-40 font-mono text-xs"
      :style="{
        bottom: isMobileWorkspaceOverlay
          ? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'
          : 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 80px)',
        maxHeight: 'calc(var(--arc-shell-h, 100vh) - var(--arc-shell-top, 38px) - 96px)',
        background: 'var(--arc-block-gradient)',
        boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 24px 64px rgba(0, 0, 0, 0.85)'
      }"
    >
      <!-- Header -->
      <div 
        class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 sm:px-4 py-2 sm:py-2.5 border-b border-[var(--arc-divider)] bg-[var(--arc-plane)] min-w-0"
        :style="{ backgroundImage: 'var(--arc-sheen)' }"
      >
        <div class="flex items-center gap-2 min-w-0">
          <div class="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0"></div>
          <span :id="terminalTitleId" class="text-[var(--arc-text-primary)] font-bold uppercase tracking-wider text-xs shrink-0">A.R.C. SYS_LOG</span>
          <div class="flex items-center gap-1 ml-1 shrink-0" role="tablist" aria-label="Режим терминала">
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'logs'"
              @click="activeTab = 'logs'"
              class="min-h-[44px] sm:min-h-0 px-2.5 sm:px-2 py-0.5 rounded-[6px] text-xs uppercase transition-colors cursor-pointer"
              :class="activeTab === 'logs' ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--arc-border-focus,var(--arc-hairline))]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
            >
              LOGS
            </button>
            <button
              v-if="isDevMode"
              type="button"
              role="tab"
              :aria-selected="activeTab === 'arc137'"
              @click="activeTab = 'arc137'"
              class="min-h-[44px] sm:min-h-0 px-2.5 sm:px-2 py-0.5 rounded-[6px] text-xs uppercase transition-colors cursor-pointer"
              :class="activeTab === 'arc137' ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--accent)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
            >
              ARC-137
            </button>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0 ml-auto">
          <button
            v-show="activeTab === 'logs'"
            type="button"
            @click="terminalStore.clearLogs"
            class="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer"
            title="Очистить логи"
            aria-label="Очистить логи"
          >
            <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
          <button
            type="button"
            @click="terminalStore.toggleTerminal"
            class="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer"
            aria-label="Закрыть терминал"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Log Filters -->
      <div
        v-show="activeTab === 'logs'"
        class="flex flex-wrap items-center gap-1.5 px-3 sm:px-4 py-1.5 border-b border-[var(--arc-divider)] bg-[var(--arc-plane)] min-w-0 overflow-x-auto"
      >
        <button 
          v-for="f in filters" 
          :key="f"
          type="button"
          @click="terminalStore.setFilter(f)"
          class="text-xs uppercase px-2 py-1 sm:py-0.5 rounded-[6px] transition-colors cursor-pointer shrink-0"
          :class="terminalStore.filter === f ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--arc-border-focus,var(--arc-hairline))]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
        >
          {{ f }}
        </button>
      </div>

      <!-- Log List -->
      <div v-show="activeTab === 'logs'" class="flex-1 overflow-y-auto overflow-x-hidden p-3.5 space-y-2 min-w-0" ref="logsContainer">
        <div 
          v-for="group in groupedLogs" 
          :key="group.log.id"
          class="flex flex-col gap-0.5 break-words"
        >
          <div class="flex items-start gap-2 group/log">
            <span class="text-[var(--arc-text-muted)] text-xs shrink-0 mt-0.5 tabular-nums">
              <template v-if="group.count > 1">[{{ formatTime(group.firstTimestamp) }} – {{ formatTime(group.lastTimestamp) }}]</template>
              <template v-else>[{{ formatTime(group.lastTimestamp) }}]</template>
            </span>
            <span 
              class="font-bold text-xs uppercase shrink-0 mt-0.5"
              :class="getLevelColor(group.log.level)"
            >
              {{ group.log.level }}
            </span>
            <span class="text-[var(--arc-text-primary)] whitespace-pre-wrap leading-relaxed min-w-0 flex-1">
              {{ group.log.message }}
              <span v-if="group.count > 1" class="ml-1.5 text-[var(--arc-text-muted)] tabular-nums">(×{{ group.count }})</span>
            </span>
            <button
              type="button"
              @click="copyLogEntry(group)"
              class="shrink-0 p-1 rounded-[4px] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-colors cursor-pointer opacity-70 hover:opacity-100"
              :title="copiedLogId === group.log.id ? 'Скопировано' : 'Копировать запись'"
              :aria-label="copiedLogId === group.log.id ? 'Скопировано' : 'Копировать запись'"
            >
              <Check v-if="copiedLogId === group.log.id" class="w-3 h-3 text-[var(--status-ok)]" />
              <Copy v-else class="w-3 h-3" />
            </button>
          </div>
          <details
            v-if="group.count > 1"
            class="ml-14 mt-1 bg-[var(--arc-input)] rounded-[8px] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] text-xs"
            :style="{ boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.7)' }"
          >
            <summary class="px-2.5 py-1.5 cursor-pointer select-none text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]">
              Повторы ({{ group.count }}) — временные метки
            </summary>
            <ul class="px-2.5 pb-2 pt-1 space-y-0.5 border-t border-[var(--arc-divider)] tabular-nums">
              <li v-for="(occ, occIdx) in group.occurrences" :key="occ.id">
                #{{ occIdx + 1 }} [{{ formatTime(occ.timestamp) }}]
              </li>
            </ul>
          </details>
          <details
            v-if="group.log.details"
            class="ml-14 mt-1 bg-[var(--arc-input)] rounded-[8px] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] text-xs"
            :style="{ boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.7)' }"
          >
            <summary class="px-2.5 py-1.5 cursor-pointer select-none text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]">
              Подробности
            </summary>
            <pre class="px-2.5 pb-2.5 pt-1 overflow-x-auto border-t border-[var(--arc-divider)]">{{ formatDetails(group.log.details) }}</pre>
          </details>
        </div>
        <div v-if="groupedLogs.length === 0" class="text-center text-[var(--arc-text-muted)] py-4 italic">
          Нет записей для выбранного фильтра.
        </div>
      </div>

      <!-- ARC-137 Capture Panel -->
      <AdaptiveCapturePanel v-if="isDevMode" v-show="activeTab === 'arc137'" />
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import { Copy, Check } from 'lucide-vue-next';
import { useTerminalStore, type LogLevel } from '../../stores/terminal.store';
import { useUIStore } from '../../stores/ui.store';
import { useViewportContract } from '../../composables/useViewportContract';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../composables/useEscapeLayer';
import { restoreModalFocusSafely } from '../ui/arc-modal.helpers';
import AdaptiveCapturePanel from './AdaptiveCapturePanel.vue';
import {
  formatGroupedLogCopyPayload,
  groupTerminalLogs,
  type GroupedLogEntry
} from './terminal-log-grouping';

const isDevMode = Boolean(import.meta.env.DEV);
const terminalStore = useTerminalStore();
const uiStore = useUIStore();
const { mobileWorkspace } = useViewportContract();
const isMobileWorkspaceOverlay = computed(() => uiStore.activeTab !== 'core' && mobileWorkspace.value);
const logsContainer = ref<HTMLElement | null>(null);
const terminalTitleId = 'reactor-terminal-title';
const terminalPanelRef = ref<HTMLElement | null>(null);
let previouslyFocusedElement: HTMLElement | null = null;
let focusRequestToken = 0;
const TERMINAL_FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusFirstTerminalControl = (panel: HTMLElement) => {
  const first = Array.from(panel.querySelectorAll<HTMLElement>(TERMINAL_FOCUSABLE_SELECTOR))
    .find((el) => el.getClientRects().length > 0);
  (first ?? panel).focus();
};
const activeTab = ref<'logs' | 'arc137'>('logs');
const copiedLogId = ref<string | null>(null);
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

const filters: (LogLevel | 'ALL')[] = ['ALL', 'INFO', 'VOICE', 'EXEC', 'WARN', 'ERROR'];

useEscapeLayer({
  priority: ESCAPE_PRIORITY.OVERLAY,
  isActive: () => terminalStore.isTerminalVisible,
  onEscape: () => {
    terminalStore.toggleTerminal();
  },
  label: 'ReactorTerminalOverlay'
});

const groupedLogs = computed<GroupedLogEntry[]>(() =>
  groupTerminalLogs(terminalStore.filteredLogs, formatDetails)
);

watch(() => terminalStore.filteredLogs.length, () => {
  nextTick(() => {
    if (logsContainer.value) {
      logsContainer.value.scrollTop = logsContainer.value.scrollHeight;
    }
  });
});

watch(() => terminalStore.isTerminalVisible, (visible, wasVisible) => {
  if (visible && !wasVisible) {
    const token = ++focusRequestToken;
    const hasConnectedPreviousFocus =
      previouslyFocusedElement !== null &&
      previouslyFocusedElement.isConnected !== false;
    if (!hasConnectedPreviousFocus) {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      previouslyFocusedElement =
        typeof HTMLElement !== 'undefined' && active instanceof HTMLElement && !terminalPanelRef.value?.contains(active)
          ? active
          : null;
    }
    nextTick(() => {
      if (token !== focusRequestToken || !terminalStore.isTerminalVisible) return;
      const panel = terminalPanelRef.value;
      if (!panel?.isConnected) return;
      focusFirstTerminalControl(panel);
    });
    return;
  }

  if (!visible && wasVisible) {
    const token = ++focusRequestToken;
    if (!previouslyFocusedElement) return;
    nextTick(() => {
      if (token !== focusRequestToken || terminalStore.isTerminalVisible) return;
      const target = previouslyFocusedElement;
      previouslyFocusedElement = null;
      restoreModalFocusSafely(target);
    });
  }
}, { flush: 'sync' });

onBeforeUnmount(() => {
  focusRequestToken++;
  const target = previouslyFocusedElement;
  previouslyFocusedElement = null;
  if (target) {
    restoreModalFocusSafely(target);
  }
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
});

const copyLogEntry = async (group: GroupedLogEntry) => {
  const payload = formatGroupedLogCopyPayload(group, formatTime, formatDetails);
  try {
    await navigator.clipboard?.writeText(payload);
    copiedLogId.value = group.log.id;
    if (copyResetTimer) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copiedLogId.value = null;
      copyResetTimer = null;
    }, 1500);
  } catch {
    // Clipboard may be unavailable in restricted sandboxes
  }
};

const formatTime = (rawTime: Date | string | number | undefined | null) => {
  if (!rawTime) return '--:--:--.000';
  try {
    const d = rawTime instanceof Date ? rawTime : new Date(rawTime);
    if (!d || isNaN(d.getTime())) return typeof rawTime === 'string' ? rawTime : '--:--:--.000';
    const timeStr = typeof d.toLocaleTimeString === 'function'
      ? d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '--:--:--';
    const ms = typeof d.getMilliseconds === 'function' ? d.getMilliseconds().toString().padStart(3, '0') : '000';
    return `${timeStr}.${ms}`;
  } catch {
    return '--:--:--.000';
  }
};

const getLevelColor = (level: LogLevel) => {
  switch (level) {
    case 'INFO': return 'text-[var(--arc-text-secondary)]';
    case 'VOICE': return 'text-[var(--status-ok)]';
    case 'EXEC': return 'text-[var(--accent)]';
    case 'WARN': return 'text-[var(--status-warn)]';
    case 'ERROR': return 'text-[var(--status-err)]';
    default: return 'text-[var(--arc-text-muted)]';
  }
};

const formatDetails = (details: any) => {
  if (typeof details === 'string') return details;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
};
</script>

<style scoped>
.fade-slide-enter-active,
.fade-slide-leave-active {
  transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
}
.fade-slide-enter-from,
.fade-slide-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.98);
}
</style>
