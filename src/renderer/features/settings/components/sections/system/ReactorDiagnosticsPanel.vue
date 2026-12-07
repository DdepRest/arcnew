<template>
  <SettingsGroup
    data-testid="reactor-diagnostics-panel"
    indexLabel="DEV"
    title="Автоматическая диагностика освещения и материалов ядра (ARC-065)"
    description="Пошаговый прогон 5 изолированных режимов освещения Reactor (Production, Neutral Combined, Neutral Direct Only, PMREM Only, Production Grayscale) с захватом PNG и генерацией автономного HTML-отчёта"
    :badgeText="groupBadgeText"
  >
    <SettingsBlock
      title="Reactor Lookdev & Pipeline Diagnostics"
      subtitle="Автоматический A/B прогон 5 этапов с проверкой GPU-телеметрии, отпечатка конфигурации и полным восстановлением состояния"
    >
      <SettingsRow
        id="system.diag.arc065_runner"
        layout="stacked"
        label="Автопрогон 5 режимов освещения и материалов"
        description="Выполняет 5 этапов в фоне через DEV Render Lease без закрытия настроек и без изменения пользовательского профиля графики."
        data-search="reactor diagnostic lighting pmrem neutral grayscale pbr lookdev html report"
      >
        <div class="flex flex-wrap items-center justify-between gap-3 w-full">
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="run-reactor-diagnostic-btn"
              :disabled="isRunning"
              @click="handleRunDiagnostic"
              class="px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[rgba(var(--accent-rgb),0.45)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50"
            >
              {{ isRunning ? `Running: ${currentStageLabel}` : 'Run Reactor Diagnostic' }}
            </button>

            <button
              v-if="lastReport && !isRunning"
              type="button"
              data-testid="download-reactor-report-btn"
              @click="handleDownloadReport"
              class="px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
            >
              Download HTML Report
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span
              v-if="lastReport"
              data-testid="reactor-diag-overall-badge"
              class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] font-semibold"
              :class="statusToneClass(lastReport.overallStatus)"
            >
              OVERALL: {{ lastReport.overallStatus }}
            </span>
            <span
              v-if="lastReport"
              data-testid="reactor-diag-restoration-badge"
              class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)]"
              :class="statusToneClass(lastReport.restorationStatus)"
            >
              RESTORATION: {{ lastReport.restorationStatus }}
            </span>
          </div>
        </div>
      </SettingsRow>

      <div class="px-4 pb-4 pt-1 flex flex-col gap-3">
        <div class="flex items-center justify-between text-xs font-mono text-[var(--arc-text-secondary)]">
          <span>STAGE: {{ currentStageLabel }}</span>
          <span>{{ progressPercent }}% ({{ currentStageIndex }}/{{ totalStages }})</span>
        </div>

        <div class="w-full h-1.5 rounded-full bg-[var(--arc-plane)] overflow-hidden border border-[var(--arc-hairline)]">
          <div
            class="h-full bg-[var(--accent)] transition-all duration-200"
            :style="{ width: `${progressPercent}%` }"
          ></div>
        </div>

        <div
          v-if="lastError"
          data-testid="reactor-diag-error-banner"
          class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-err)]"
        >
          {{ lastError }}
        </div>

        <div class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
          <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3 font-medium">#</th>
                <th class="py-2 px-3 font-medium">Diagnostic Stage</th>
                <th class="py-2 px-3 font-medium">Mode / Grayscale</th>
                <th class="py-2 px-3 font-medium text-right">Frames</th>
                <th class="py-2 px-3 font-medium text-right">Duration</th>
                <th class="py-2 px-3 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--arc-hairline)]">
              <tr
                v-for="stage in stageResults"
                :key="stage.id"
                :data-testid="`reactor-diag-stage-${stage.id}`"
                class="transition-colors"
                :class="currentStageId === stage.id && isRunning ? 'bg-[var(--arc-selected)]' : ''"
              >
                <td class="py-2 px-3 text-[var(--arc-text-muted)]">0{{ stage.index }}</td>
                <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)]">
                  <div>{{ stage.label }}</div>
                  <div v-if="stage.failureReason" class="text-[11px] font-normal text-[var(--status-warn)]">
                    {{ stage.failureReason }}
                  </div>
                </td>
                <td class="py-2 px-3 text-[var(--arc-text-secondary)]">
                  {{ stage.diagnosticMode }}{{ stage.grayscaleEnabled ? ' + grayscale' : '' }}
                </td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">
                  {{ stage.endFrameCount > stage.startFrameCount ? `${stage.startFrameCount}→${stage.endFrameCount}` : '—' }}
                </td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">
                  {{ stage.durationMs > 0 ? `${stage.durationMs} ms` : '—' }}
                </td>
                <td class="py-2 px-3 text-right font-semibold" :class="statusToneClass(stage.status)">
                  {{ stage.status }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </SettingsBlock>
  </SettingsGroup>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import { useReactorDiagnosticsRunner } from '../../../composables/useReactorDiagnosticsRunner';

const {
  isRunning,
  currentStageIndex,
  totalStages,
  currentStageId,
  currentStageLabel,
  progressPercent,
  stageResults,
  lastReport,
  lastError,
  runReactorDiagnostics,
  downloadLastReactorDiagnosticsReport,
} = useReactorDiagnosticsRunner();

const groupBadgeText = computed(() => {
  if (isRunning.value) return `Этап ${currentStageIndex.value}/${totalStages.value}`;
  if (lastReport.value) return `Отчёт: ${lastReport.value.overallStatus}`;
  return 'DEV Ready';
});

function statusToneClass(status: string): string {
  if (status === 'PASS') return 'text-[var(--status-ok)]';
  if (status === 'PARTIAL' || status === 'CONFIG_DRIFT') return 'text-[var(--status-warn)]';
  if (status === 'FAIL') return 'text-[var(--status-err)]';
  return 'text-[var(--arc-text-muted)]';
}

async function handleRunDiagnostic() {
  await runReactorDiagnostics();
}

function handleDownloadReport() {
  downloadLastReactorDiagnosticsReport();
}
</script>
