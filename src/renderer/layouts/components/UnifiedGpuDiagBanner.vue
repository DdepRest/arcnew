<template>
  <div
    v-if="isVisible"
    data-testid="unified-gpu-diag-banner"
    role="status"
    aria-live="polite"
    class="absolute left-1/2 -translate-x-1/2 z-50 w-[560px] max-w-[calc(100%-32px)] pointer-events-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.85)] flex flex-col gap-2"
    :class="tabBarPosition === 'top' ? 'top-[94px]' : 'top-[50px]'"
  >
    <div class="flex items-center justify-between gap-3">
      <div class="min-w-0 flex items-center gap-2">
        <span class="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0 animate-pulse" />
        <span class="text-xs font-mono font-semibold text-[var(--arc-text-primary)] truncate">
          {{ currentStepLabel || 'Выполняется проверка GPU и 3D-реактора...' }}
        </span>
      </div>
      <div class="flex items-center gap-2.5 shrink-0">
        <span class="text-xs font-mono tabular-nums text-[var(--arc-text-secondary)]">
          {{ progressPercent }}%
        </span>
        <button
          type="button"
          data-testid="banner-cancel-unified-gpu-diag-btn"
          @click="cancelUnifiedGpuDiagnostics()"
          class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
        >
          Остановить
        </button>
      </div>
    </div>

    <div class="w-full h-1.5 rounded-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] overflow-hidden">
      <div
        class="h-full bg-[var(--accent)] transition-all duration-200"
        :style="{ width: `${progressPercent}%` }"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useUnifiedGpuDiagnostics } from '../../features/settings/composables/useUnifiedGpuDiagnostics';

const props = defineProps<{
  isCanvasActive: boolean;
  tabBarPosition: 'top' | 'bottom';
}>();

const {
  runState,
  currentStepLabel,
  progressPercent,
  cancelUnifiedGpuDiagnostics,
} = useUnifiedGpuDiagnostics();

const isVisible = computed(() => runState.value === 'running' && !props.isCanvasActive);
</script>
