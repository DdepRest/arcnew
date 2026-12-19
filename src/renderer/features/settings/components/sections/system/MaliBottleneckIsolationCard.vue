<template>
  <div
    id="system.diag.mali_isolation"
    data-setting-id="system.diag.mali_isolation"
    data-search="mali ofat v1 v11 изоляция узкие места bottleneck тормозит низкий fps arc-100 просадки"
    data-testid="mali-isolation-card"
    class="p-4 flex flex-col gap-4"
  >
    <div class="flex flex-col gap-3 rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3.5">
      <div class="flex flex-col gap-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-xs font-mono font-bold tracking-wider text-[var(--arc-text-primary)]">
            ИЗОЛЯЦИЯ УЗКИХ МЕСТ КОНВЕЙЕРА (V1–V11)
          </span>
          <span
            v-if="lastReport"
            class="px-2 py-0.5 rounded-[6px] text-xs font-mono font-semibold border border-[var(--arc-hairline)] bg-[var(--arc-block)]"
            :class="outcomeClass(lastReport.outcomeStatus)"
          >
            {{ lastReport.outcomeStatus }}
          </span>
          <span
            v-if="lastReport"
            class="px-2 py-0.5 rounded-[6px] text-xs font-mono border border-[var(--arc-hairline)] bg-[var(--arc-block)]"
            :class="lastReport.restorationStatus === 'PASS' ? 'text-[var(--status-ok)]' : 'text-[var(--status-err)]'"
          >
            ВОЗВРАТ: {{ lastReport.restorationStatus }}
          </span>
        </div>
        <span class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
          {{
            runState === 'running'
              ? (progressState.phaseLabel || 'Выполняется OFAT-скрининг...')
              : 'Во время активного замера окно временно переключится на Реактор. Проверяет факторы V1–V11 парным контролем B→V→B от сохранённого профиля с обязательным возвратом настроек.'
          }}
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="run-mali-isolation-btn"
          :disabled="isRunDisabled"
          @click="handleRunClick"
          class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[rgba(var(--accent-rgb),0.55)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {{ runState === 'running' ? `Проверка: ${progressState.progressPercent}%` : 'Найти узкие места (V1–V11)' }}
        </button>

        <button
          v-if="runState === 'running'"
          type="button"
          data-testid="cancel-mali-isolation-btn"
          @click="cancelMaliBottleneckIsolation()"
          class="px-3 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
        >
          Остановить эксперимент
        </button>

        <template v-if="lastReport && runState !== 'running'">
          <button
            type="button"
            data-testid="export-mali-json-btn"
            @click="exportMaliReportJson()"
            class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
          >
            Скачать JSON-отчёт
          </button>

          <button
            type="button"
            data-testid="copy-mali-md-btn"
            @click="handleCopyMd"
            class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
          >
            Копировать Markdown
          </button>
        </template>
      </div>
    </div>

    <div v-if="runState === 'running'" class="flex flex-col gap-1.5">
      <div class="flex items-center justify-between gap-2 text-xs font-mono text-[var(--arc-text-secondary)] flex-wrap">
        <span>
          {{ progressState.stageLabel ? `${progressState.stageLabel} · ` : '' }}{{ progressState.currentStepId || '...' }} · {{ progressState.phaseLabel }}
        </span>
        <span class="tabular-nums shrink-0">
          {{ progressState.totalStepsPlanned > 0 ? `${Math.min(progressState.currentStepIndex, progressState.totalStepsPlanned)}/${progressState.totalStepsPlanned} · ` : '' }}{{ progressState.progressPercent }}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Прогресс изоляции узких мест"
        :aria-valuenow="progressState.progressPercent"
        aria-valuemin="0"
        aria-valuemax="100"
        class="w-full h-2 rounded-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] overflow-hidden"
      >
        <div class="h-full bg-[var(--accent)] transition-all duration-200" :style="{ width: `${progressState.progressPercent}%` }" />
      </div>
      <div class="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-[var(--arc-text-muted)]">
        <span>Прошло: {{ formatDiagDuration(progressState.elapsedMs) }}</span>
        <span>
          {{
            progressState.estimatedRemainingMs !== null && progressState.estimatedRemainingMs !== undefined
              ? `Осталось: ~${formatDiagDuration(progressState.estimatedRemainingMs)}`
              : 'Осталось: расчёт...'
          }}
        </span>
      </div>
    </div>

    <div v-if="lastActionError" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-err)]">
      {{ lastActionError }}
    </div>
    <div v-else-if="lastActionMessage" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-ok)]">
      {{ lastActionMessage }}
    </div>

    <template v-if="lastReport">
      <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs font-mono">
        <div class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col gap-1">
          <span class="text-[var(--arc-text-muted)]">GPU / WebGL2 / Таймер</span>
          <span class="text-[var(--arc-text-primary)] truncate">{{ lastReport.environment.gpuRenderer }}</span>
          <span class="text-[var(--arc-text-secondary)]">
            MSAA ≤ {{ lastReport.environment.maxSamples }}x · Timer: {{ lastReport.environment.gpuTimerSupported ? 'available' : 'unavailable' }}
          </span>
        </div>
        <div class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col gap-1">
          <span class="text-[var(--arc-text-muted)]">Профиль и дрейф</span>
          <span class="text-[var(--arc-text-primary)]">{{ lastReport.baselineAudit.savedPreset }}</span>
          <span :class="lastReport.baselineAudit.preRunAdaptiveDriftDetected ? 'text-[var(--status-warn)]' : 'text-[var(--arc-text-secondary)]'">
            Adaptive drift: {{ lastReport.baselineAudit.preRunAdaptiveDriftDetected ? `step ${lastReport.baselineAudit.preRunAdaptiveStep}` : 'нет' }}
          </span>
        </div>
        <div class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col gap-1">
          <span class="text-[var(--arc-text-muted)]">Итог подтверждения</span>
          <span class="text-[var(--arc-text-primary)]">
            Подтверждено факторов: {{ lastReport.rankedConfirmedBottlenecks.length }}
          </span>
          <span class="text-[var(--arc-text-secondary)]">
            Кандидаты Stage 2: {{ lastReport.confirmatoryCandidates.join(', ') || 'нет' }}
          </span>
        </div>
      </div>

      <div v-if="lastReport.abortReason" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-err)]">
        Причина остановки: {{ lastReport.abortReason }}
      </div>

      <div v-if="lastReport.rankedConfirmedBottlenecks.length > 0" class="flex flex-col gap-2">
        <span class="text-xs font-mono font-semibold text-[var(--arc-text-primary)]">
          Ранжированный список подтверждённых узких мест
        </span>
        <div
          v-for="item in lastReport.rankedConfirmedBottlenecks"
          :key="item.variantId"
          class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3.5 py-2.5 flex flex-col gap-1 text-xs font-mono"
        >
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="font-semibold text-[var(--arc-text-primary)]">
              #{{ item.rank }} · {{ item.variantId }} ({{ item.label }})
            </span>
            <span class="text-[var(--status-ok)]">
              −{{ formatNum(item.averagedConfirmedDeltaMs) }} ms avg (screen {{ formatNum(item.screeningDeltaMedianMs) }} ms / confirm {{ formatNum(item.confirmatoryDeltaMedianMs) }} ms)
            </span>
          </div>
          <div class="text-[var(--arc-text-secondary)]">
            CPU Update Δ: {{ formatNum(item.cpuUpdateDeltaMs) }} ms · CPU Submit Δ: {{ formatNum(item.cpuSubmitDeltaMs) }} ms · Unaccounted Gap Δ: {{ formatNum(item.unaccountedGapChangeMs) }} ms · DrawCalls Δ: {{ formatNum(item.drawCallsDelta) }}
          </div>
          <div v-if="item.isCoupled && item.coupledFactorNote" class="text-[var(--status-warn)]">
            {{ item.coupledFactorNote }}
          </div>
        </div>
      </div>

      <details
        v-if="lastReport.screeningResults.length > 0"
        class="group rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] overflow-hidden"
      >
        <summary class="flex items-center justify-between px-4 py-2.5 text-xs font-mono text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] cursor-pointer select-none">
          <span>Технические детали: таблица скрининга V1–V11 ({{ lastReport.screeningResults.length }})</span>
          <span class="transition-transform duration-200 group-open:rotate-180">▼</span>
        </summary>
        <div class="p-3 border-t border-[var(--arc-divider)] overflow-x-auto bg-[var(--arc-plane)]">
          <table class="w-full text-left border-collapse text-xs font-mono tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-divider)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3">Вариант</th>
                <th class="py-2 px-3">Статус</th>
                <th class="py-2 px-3">Base P50</th>
                <th class="py-2 px-3">Var P50</th>
                <th class="py-2 px-3">Δ ms / %</th>
                <th class="py-2 px-3">Порог</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in lastReport.screeningResults"
                :key="row.variantId"
                class="border-b border-[var(--arc-divider)] last:border-b-0"
              >
                <td class="py-2 px-3 text-[var(--arc-text-primary)]">
                  {{ row.variantId }} · {{ row.label }}
                  <span v-if="row.isCoupled" class="text-[var(--status-warn)]"> (coupled)</span>
                </td>
                <td class="py-2 px-3" :class="row.significantCandidate ? 'text-[var(--status-ok)]' : row.status === 'SKIPPED' ? 'text-[var(--arc-text-muted)]' : 'text-[var(--arc-text-secondary)]'">
                  {{ row.status }}{{ row.skipReason ? ` (${row.skipReason})` : '' }}
                </td>
                <td class="py-2 px-3 text-[var(--arc-text-secondary)]">{{ formatNum(row.pairedBaselineP50Ms) }}</td>
                <td class="py-2 px-3 text-[var(--arc-text-secondary)]">{{ formatNum(row.variantP50Ms) }}</td>
                <td class="py-2 px-3 text-[var(--arc-text-primary)]">
                  {{ formatNum(row.deltaMedianMs) }} ms ({{ formatNum(row.deltaPercent) }}%)
                </td>
                <td class="py-2 px-3 text-[var(--arc-text-secondary)]">{{ formatNum(row.significanceThresholdMs) }} ms</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </template>

    <LightingIsolationPanel />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { activeDiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import { useMaliBottleneckIsolation } from '../../../composables/useMaliBottleneckIsolation';
import type { MaliReportOutcomeStatus } from '../../../logic/mali-isolation.types';
import { formatDiagDuration } from '../../../logic/mali-isolation-progress';
import LightingIsolationPanel from './LightingIsolationPanel.vue';

const {
  runState,
  progressState,
  lastReport,
  lastActionMessage,
  lastActionError,
  runMaliBottleneckIsolation,
  cancelMaliBottleneckIsolation,
  exportMaliReportJson,
  copyMaliReportMarkdown,
} = useMaliBottleneckIsolation();

const isRunDisabled = computed(
  () => runState.value === 'running' || activeDiagnosticLockOwner.value !== null
);

function outcomeClass(outcome: MaliReportOutcomeStatus): string {
  if (outcome === 'completed_with_confirmed_bottleneck') return 'text-[var(--status-ok)]';
  if (outcome === 'no_significant_bottleneck_confirmed' || outcome === 'cancelled') return 'text-[var(--status-warn)]';
  return 'text-[var(--status-err)]';
}

function formatNum(v: number | null): string {
  return v !== null && Number.isFinite(v) ? v.toFixed(2) : '—';
}

function handleRunClick(): void {
  void runMaliBottleneckIsolation();
}

function handleCopyMd(): void {
  void copyMaliReportMarkdown();
}
</script>
