<template>
  <div
    v-if="isVisible"
    :data-testid="activeTestId"
    role="status"
    aria-live="polite"
    class="absolute left-1/2 -translate-x-1/2 z-50 w-[560px] max-w-[calc(100%-24px)] pointer-events-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.85)] flex flex-col gap-2"
    :class="tabBarPosition === 'top' ? 'top-[94px]' : 'top-[54px]'"
  >
    <div class="flex items-start justify-between gap-2.5">
      <div class="min-w-0 flex flex-col gap-0.5">
        <div class="flex items-center gap-2 min-w-0 flex-wrap">
          <span class="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0 animate-pulse" />
          <span class="text-xs font-mono font-semibold text-[var(--arc-text-primary)] truncate">
            {{ bannerTitle }}
          </span>
          <span
            v-if="stepCounterLabel"
            class="px-1.5 py-0.5 rounded-[5px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] text-xs font-mono tabular-nums text-[var(--arc-text-secondary)] shrink-0"
          >
            {{ stepCounterLabel }}
          </span>
        </div>
        <span
          v-if="bannerSubtitle"
          class="text-xs font-mono text-[var(--arc-text-secondary)] leading-snug break-words"
        >
          {{ bannerSubtitle }}
        </span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="text-xs font-mono font-semibold tabular-nums text-[var(--arc-text-primary)]">
          {{ activeProgressPercent }}%
        </span>
        <button
          type="button"
          :data-testid="activeCancelTestId"
          @click="handleCancel"
          class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
        >
          Остановить
        </button>
      </div>
    </div>

    <div
      role="progressbar"
      :aria-label="bannerTitle"
      :aria-valuenow="activeProgressPercent"
      aria-valuemin="0"
      aria-valuemax="100"
      class="w-full h-2 rounded-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] overflow-hidden"
    >
      <div
        class="h-full bg-[var(--accent)] transition-all duration-300"
        :style="{ width: `${activeProgressPercent}%` }"
      />
    </div>

    <div
      v-if="timingSummary"
      class="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-[var(--arc-text-muted)]"
    >
      <span>{{ timingSummary.elapsed }}</span>
      <span>{{ timingSummary.remaining }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useUnifiedGpuDiagnostics } from '../../features/settings/composables/useUnifiedGpuDiagnostics';
import { useMaliBottleneckIsolation } from '../../features/settings/composables/useMaliBottleneckIsolation';
import { useLightingIsolationDiag } from '../../features/settings/composables/useLightingIsolationDiag';
import { useFullDiagnosticsSuite } from '../../features/settings/composables/useFullDiagnosticsSuite';
import { formatDiagDuration } from '../../features/settings/logic/mali-isolation-progress';

const props = defineProps<{
  isCanvasActive: boolean;
  tabBarPosition: 'top' | 'bottom';
}>();

const {
  runState: unifiedRunState,
  currentStepLabel: unifiedStepLabel,
  progressPercent: unifiedProgressPercent,
  cancelUnifiedGpuDiagnostics,
} = useUnifiedGpuDiagnostics();

const {
  runState: maliRunState,
  progressState: maliProgress,
  cancelMaliBottleneckIsolation,
} = useMaliBottleneckIsolation();

const {
  runState: lightingRunState,
  progressState: lightingProgress,
  cancelLightingIsolationDiag,
} = useLightingIsolationDiag();

const {
  runState: fullRunState,
  progressState: fullProgress,
  cancelFullDiagnosticsSuite,
} = useFullDiagnosticsSuite();

const isFullSuiteActive = computed(() => fullRunState.value === 'running');
const isLightingActive = computed(() => lightingRunState.value === 'running');
const isMaliActive = computed(() => maliRunState.value === 'running');
const isUnifiedActive = computed(() => unifiedRunState.value === 'running');
const isVisible = computed(
  () => (isFullSuiteActive.value || isLightingActive.value || isMaliActive.value || isUnifiedActive.value) && !props.isCanvasActive
);

const activeTestId = computed(() =>
  isLightingActive.value ? 'lighting-isolation-diag-banner' : isMaliActive.value ? 'mali-isolation-diag-banner' : 'unified-gpu-diag-banner'
);
const activeCancelTestId = computed(() =>
  isLightingActive.value ? 'banner-cancel-lighting-isolation-btn' : isMaliActive.value ? 'banner-cancel-mali-isolation-btn' : 'banner-cancel-unified-gpu-diag-btn'
);
const activeProgress = computed(() => (isLightingActive.value ? lightingProgress.value : maliProgress.value));

const bannerTitle = computed(() => {
  const prefix = isFullSuiteActive.value ? `Полная диагностика · Этап ${fullProgress.value.stageIndex}/3 · ` : '';
  if (isLightingActive.value) return `${prefix}${lightingProgress.value.stageLabel || 'Проверка освещения'}`;
  if (isMaliActive.value) return `${prefix}${maliProgress.value.stageLabel || 'Проверка узких мест'}`;
  if (isUnifiedActive.value) return `${prefix}${unifiedStepLabel.value || 'Проверка GPU и профилей...'}`;
  return isFullSuiteActive.value ? `${prefix}${fullProgress.value.stageTitleRu}` : 'Выполняется проверка GPU...';
});

const bannerSubtitle = computed(() => {
  if (!isLightingActive.value && !isMaliActive.value) return '';
  const step = activeProgress.value.currentStepId;
  const phase = activeProgress.value.phaseLabel;
  if (step && phase) return `${step} · ${phase}`;
  return phase || '';
});

const stepCounterLabel = computed(() => {
  if (!isLightingActive.value && !isMaliActive.value) return '';
  const total = activeProgress.value.totalStepsPlanned;
  if (total <= 0) return '';
  return `${Math.min(activeProgress.value.currentStepIndex, total)}/${total}`;
});

const activeProgressPercent = computed(() => {
  const raw = isLightingActive.value || isMaliActive.value ? activeProgress.value.progressPercent : unifiedProgressPercent.value;
  return Math.max(0, Math.min(100, Math.round(raw || 0)));
});

const timingSummary = computed(() => {
  if (!isLightingActive.value && !isMaliActive.value) return null;
  const elapsed = `Прошло: ${formatDiagDuration(activeProgress.value.elapsedMs)}`;
  const eta = activeProgress.value.estimatedRemainingMs;
  const remaining =
    eta !== null && eta !== undefined && Number.isFinite(eta)
      ? `Осталось: ~${formatDiagDuration(eta)}`
      : 'Осталось: расчёт...';
  return { elapsed, remaining };
});

function handleCancel(): void {
  if (isFullSuiteActive.value) {
    cancelFullDiagnosticsSuite();
    return;
  }
  if (isLightingActive.value) {
    cancelLightingIsolationDiag();
    return;
  }
  if (isMaliActive.value) {
    cancelMaliBottleneckIsolation();
    return;
  }
  cancelUnifiedGpuDiagnostics();
}
</script>
