<template>
  <div
    data-testid="full-diagnostics-card"
    class="mx-4 mt-3 mb-1 rounded-[12px] border border-[rgba(var(--accent-rgb),0.45)] bg-[var(--arc-plane)] p-3.5 flex flex-col gap-3"
  >
    <div class="flex flex-col gap-1 min-w-0">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-xs font-mono font-bold tracking-wider text-[var(--arc-text-primary)]">
          ПОЛНАЯ ДИАГНОСТИКА (ВСЁ В ОДИН JSON)
        </span>
        <span
          v-if="lastReport && runState !== 'running'"
          class="px-2 py-0.5 rounded-[6px] text-xs font-mono font-semibold border border-[var(--arc-hairline)] bg-[var(--arc-block)]"
          :class="lastReport.runState === 'completed' ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'"
        >
          {{ lastReport.runState === 'completed' ? 'ГОТОВО' : lastReport.runState === 'cancelled' ? 'ОСТАНОВЛЕНО' : 'ОШИБКА' }}
        </span>
      </div>
      <span class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
        Одна кнопка запускает все проверки по очереди (узкие места, освещение, GPU и профили) и складывает все результаты в один общий JSON-файл.
      </span>
      <div
        v-if="!isFullLightsActive"
        class="mt-0.5 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2"
      >
        <span class="text-xs font-mono text-[var(--status-warn)] leading-relaxed">
          Сейчас выбран профиль «{{ settingsStore.graphicsPreset }}». Чтобы замерить все группы света, переключитесь на Ultra.
        </span>
        <button
          type="button"
          data-testid="switch-to-ultra-btn"
          :disabled="isRunDisabled"
          @click="handleSwitchToUltra"
          class="px-3 py-1.5 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-semibold text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
        >
          Включить Ultra
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="run-full-diagnostics-btn"
        :disabled="isRunDisabled"
        @click="handleRunClick"
        class="px-4 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[rgba(var(--accent-rgb),0.6)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {{ runState === 'running' ? `Этап ${progressState.stageIndex}/3 · ${progressState.stageTitleRu}...` : 'Запустить полную диагностику' }}
      </button>

      <button
        v-if="runState === 'running'"
        type="button"
        data-testid="cancel-full-diagnostics-btn"
        @click="cancelFullDiagnosticsSuite()"
        class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
      >
        Остановить
      </button>

      <button
        v-if="lastReport && runState !== 'running'"
        type="button"
        data-testid="export-full-diagnostics-json-btn"
        @click="exportFullDiagnosticsJson()"
        class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
      >
        Скачать общий JSON
      </button>
    </div>

    <div v-if="runState === 'running'" class="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-[var(--arc-text-muted)]">
      <span>Этап {{ progressState.stageIndex }} из {{ progressState.totalStages }}: {{ progressState.stageTitleRu }}</span>
      <span>Прошло: {{ formatDiagDuration(progressState.elapsedMs) }}</span>
    </div>

    <div v-if="lastActionError" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2 text-xs font-mono text-[var(--status-err)]">
      {{ lastActionError }}
    </div>
    <div v-else-if="lastActionMessage" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2 text-xs font-mono text-[var(--status-ok)]">
      {{ lastActionMessage }}
    </div>

    <div v-if="lastReport && runState !== 'running'" class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
      <div class="rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2 flex items-center justify-between gap-2">
        <span class="text-[var(--arc-text-secondary)]">Узкие места</span>
        <span :class="stageToneClass(lastReport.stages.bottleneckIsolation.status)">
          {{ stageLabel(lastReport.stages.bottleneckIsolation.status) }}
        </span>
      </div>
      <div class="rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2 flex items-center justify-between gap-2">
        <span class="text-[var(--arc-text-secondary)]">Освещение</span>
        <span :class="stageToneClass(lastReport.stages.lightingIsolation.status)">
          {{ stageLabel(lastReport.stages.lightingIsolation.status) }}
        </span>
      </div>
      <div class="rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-3 py-2 flex items-center justify-between gap-2">
        <span class="text-[var(--arc-text-secondary)]">GPU и профили</span>
        <span :class="stageToneClass(lastReport.stages.gpuEnvironment.status)">
          {{ stageLabel(lastReport.stages.gpuEnvironment.status) }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { activeDiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import { useSettingsStore } from '../../../stores/settings.store';
import { useFullDiagnosticsSuite } from '../../../composables/useFullDiagnosticsSuite';
import { formatDiagDuration } from '../../../logic/mali-isolation-progress';

const settingsStore = useSettingsStore();
const {
  runState,
  progressState,
  lastReport,
  lastActionMessage,
  lastActionError,
  runFullDiagnosticsSuite,
  cancelFullDiagnosticsSuite,
  exportFullDiagnosticsJson,
} = useFullDiagnosticsSuite();

const isFullLightsActive = computed(
  () => settingsStore.graphicsConfig.dynamicPointLights === 'full'
);

const isRunDisabled = computed(
  () => runState.value === 'running' || activeDiagnosticLockOwner.value !== null
);

function stageToneClass(status: string): string {
  if (status === 'completed') return 'text-[var(--status-ok)]';
  if (status === 'cancelled' || status === 'SKIPPED') return 'text-[var(--status-warn)]';
  return 'text-[var(--status-err)]';
}

function stageLabel(status: string): string {
  if (status === 'completed') return 'ОК';
  if (status === 'cancelled') return 'ОТМЕНЕНО';
  if (status === 'SKIPPED') return 'ПРОПУЩЕНО';
  return 'ОШИБКА';
}

function handleSwitchToUltra(): void {
  if (isRunDisabled.value) return;
  settingsStore.applyGraphicsPreset('Ultra');
}

function handleRunClick(): void {
  void runFullDiagnosticsSuite({ autoExportJson: true });
}
</script>
