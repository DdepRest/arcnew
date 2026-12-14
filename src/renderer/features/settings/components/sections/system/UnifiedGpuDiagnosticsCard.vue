<template>
  <SettingsGroup
    indexLabel="00"
    title="ARC-068 · Единая диагностика GPU и 3D-реактора (Windows)"
    description="Комплексная 6-фазная валидация среды Windows, WebGL2 форматов MSAA, 5 постоянных профилей графики, PostFX RT1/RT2 и 5 стадий PBR-освещения без изменения сохранённых настроек"
    :badgeText="statusBadgeText"
  >
    <SettingsBlock
      title="Автоматизированный прогон и экспорт HTML-отчёта"
      subtitle="Транзакционная проверка с гарантированным возвратом всех пользовательских параметров (R1–R8)"
    >
      <div class="p-4 flex flex-col gap-4" data-testid="unified-gpu-diagnostics-card">
        <!-- Control Bar -->
        <div class="flex flex-col gap-3 rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3.5">
          <div class="flex flex-col gap-1 min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-xs font-mono font-bold tracking-wider text-[var(--arc-text-primary)]">
                UNIFIED GPU &amp; REACTOR VALIDATOR
              </span>
              <span
                v-if="lastReport"
                class="px-2 py-0.5 rounded-[6px] text-xs font-mono font-semibold border border-[var(--arc-hairline)] bg-[var(--arc-block)]"
                :class="statusTextClass(lastReport.overallStatus)"
              >
                {{ lastReport.overallStatus }} · {{ lastReport.runState.toUpperCase() }}
              </span>
              <span
                v-if="lastReport"
                class="px-2 py-0.5 rounded-[6px] text-xs font-mono border border-[var(--arc-hairline)] bg-[var(--arc-block)]"
                :class="statusTextClass(lastReport.restorationStatus)"
              >
                RESTORE: {{ lastReport.restorationStatus }}
              </span>
            </div>
            <span class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
              {{ runState === 'running' ? (currentStepLabel || 'Выполняется диагностика...') : 'Последовательно проверяет Preflight, WebGL2 MSAA тиры, 5 профилей (Eco–Ultra), PostFX AA и 5 стадий изоляции света со снимками PNG.' }}
            </span>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <div class="relative flex items-center">
              <label for="phase5-lighting-preset-select" class="sr-only">
                Профиль графики для Фазы 5 (изоляция освещения)
              </label>
              <select
                id="phase5-lighting-preset-select"
                v-model="selectedLightingPreset"
                data-testid="phase5-lighting-preset-select"
                aria-label="Профиль графики для Фазы 5 (изоляция освещения)"
                :disabled="isRunDisabled"
                class="h-[34px] rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] pl-3 pr-8 text-xs font-mono text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] focus:outline-none focus:border-[var(--accent)] transition appearance-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <option value="saved" class="bg-[var(--arc-block)] text-[var(--arc-text-primary)]">
                  Фаза 5: Сохранённый ({{ settingsStore.graphicsPreset }})
                </option>
                <option
                  v-for="presetId in GRAPHICS_PRESET_ORDER"
                  :key="presetId"
                  :value="presetId"
                  class="bg-[var(--arc-block)] text-[var(--arc-text-primary)]"
                >
                  Фаза 5: {{ presetId }}
                </option>
              </select>
              <span class="pointer-events-none absolute right-2.5 text-[var(--arc-text-muted)]" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
              </span>
            </div>

            <button
              type="button"
              data-testid="run-unified-gpu-diag-btn"
              :disabled="isRunDisabled"
              @click="handleRunClick"
              class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[rgba(var(--accent-rgb),0.55)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Запустить полную проверку GPU и рендера (Windows)
            </button>

            <button
              v-if="runState === 'running'"
              type="button"
              data-testid="cancel-unified-gpu-diag-btn"
              @click="cancelUnifiedGpuDiagnostics()"
              class="px-3 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--status-warn)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
            >
              Остановить проверку
            </button>

            <button
              type="button"
              data-testid="export-unified-gpu-html-btn"
              :disabled="!lastReport || runState === 'running' || isExporting"
              @click="exportLastUnifiedGpuReport()"
              class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {{ isExporting ? 'Экспорт HTML...' : 'Скачать HTML-отчёт (с кадрами)' }}
            </button>
          </div>
        </div>

        <!-- Progress Bar -->
        <div v-if="runState === 'running'" class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between text-xs font-mono text-[var(--arc-text-secondary)]">
            <span>{{ currentStepLabel || 'Выполнение фаз валидации...' }}</span>
            <span>{{ progressPercent }}%</span>
          </div>
          <div class="w-full h-2 rounded-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] overflow-hidden">
            <div class="h-full bg-[var(--accent)] transition-all duration-200" :style="{ width: `${progressPercent}%` }" />
          </div>
        </div>

        <!-- Export Status Notice -->
        <div v-if="lastExportError" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-err)]">
          Ошибка экспорта: {{ lastExportError }}
        </div>
        <div v-else-if="lastExportPath" class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-3 py-2 text-xs font-mono text-[var(--status-ok)]">
          HTML-отчёт сохранён: {{ lastExportPath }}
        </div>

        <!-- Results Dashboard -->
        <template v-if="lastReport">
          <!-- Advisory Verdict & Safety Override -->
          <div class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-mono font-semibold text-[var(--accent)]">
                {{ lastReport.advisoryRecommendationReason }}
              </span>
              <span class="text-xs font-mono text-[var(--arc-text-muted)]">
                Длительность: {{ lastReport.totalDurationMs }} ms · Фаза 5: {{ lastReport.lightingValidationPreset ?? lastReport.userSavedPreset }} · Профиль пользователя сохранён ({{ lastReport.userSavedPreset }})
              </span>
            </div>

            <div
              v-if="lastReport.safetyOverride.occurred"
              class="rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] px-2.5 py-1.5 text-xs font-mono text-[var(--status-warn)]"
            >
              [SAFETY_OVERRIDE] {{ lastReport.safetyOverride.reason }}
            </div>
          </div>

          <!-- 6-Phase Summary Grid -->
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <div
              v-for="ph in lastReport.phases"
              :key="ph.id"
              class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-2.5 flex flex-col gap-1"
            >
              <div class="flex items-center justify-between gap-2 font-mono text-xs">
                <span class="font-semibold text-[var(--arc-text-primary)] truncate">{{ ph.titleRu }}</span>
                <span class="font-bold shrink-0" :class="statusTextClass(ph.status)">{{ ph.status }}</span>
              </div>
              <div class="text-xs text-[var(--arc-text-secondary)] leading-snug">{{ ph.summary }}</div>
            </div>
          </div>

          <!-- 5-Preset Benchmark Table -->
          <div class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
            <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
              <thead>
                <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                  <th class="py-2 px-3 font-medium">Профиль</th>
                  <th class="py-2 px-3 font-medium">Статус</th>
                  <th class="py-2 px-3 font-medium">PBR Тир</th>
                  <th class="py-2 px-3 font-medium text-right">Avg / Min FPS</th>
                  <th class="py-2 px-3 font-medium text-right">Avg / P95 ms</th>
                  <th class="py-2 px-3 font-medium text-right">PostFX AA</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--arc-hairline)]">
                <tr v-for="b in lastReport.presetBenchmarks" :key="b.presetId">
                  <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)]">
                    {{ b.labelRu }}
                    <span v-if="lastReport.advisoryRecommendedPreset === b.presetId" class="ml-1.5 px-1.5 py-0.5 rounded-[4px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-[var(--status-ok)]">ADVISORY</span>
                  </td>
                  <td class="py-2 px-3 font-bold" :class="statusTextClass(b.status)">{{ b.status }}</td>
                  <td class="py-2 px-3 text-[var(--arc-text-secondary)]">{{ b.activePbrTier }} / {{ b.expectedPbrTier }} ({{ b.textureReadiness }})</td>
                  <td class="py-2 px-3 text-right text-[var(--arc-text-primary)]">{{ b.avgFps ?? '—' }} / {{ b.minFps ?? '—' }} fps</td>
                  <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ b.avgFrameTimeMs ?? '—' }} / {{ b.p95FrameTimeMs ?? '—' }} ms</td>
                  <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">MSAA {{ b.effectiveMsaaSamples ?? 0 }}x · FXAA {{ b.effectiveFxaaEnabled ? 'ON' : 'OFF' }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- 5-Stage Lighting Isolation Cards -->
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div
              v-for="st in lastReport.lightingStages"
              :key="st.stageId"
              class="rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-2.5 flex flex-col gap-2"
            >
              <div class="flex items-center justify-between gap-1.5 font-mono text-xs">
                <span class="font-semibold text-[var(--arc-text-primary)] truncate">{{ st.stageId }}</span>
                <span class="font-bold shrink-0" :class="statusTextClass(st.status)">{{ st.status }}</span>
              </div>
              <div class="w-full aspect-video rounded-[6px] border border-[var(--arc-hairline)] bg-[var(--arc-frame)] overflow-hidden flex items-center justify-center">
                <img v-if="st.screenshotDataUrl" :src="st.screenshotDataUrl" :alt="st.labelRu" class="w-full h-full object-contain" />
                <span v-else class="text-xs font-mono text-[var(--arc-text-muted)]">НЕТ КАДРА</span>
              </div>
              <div class="text-xs font-mono text-[var(--arc-text-muted)] truncate">
                PBR: {{ st.pbrAudit.length }}/7 · Tier {{ st.activePbrTier ?? '—' }}
              </div>
            </div>
          </div>
        </template>
      </div>
    </SettingsBlock>
  </SettingsGroup>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import { activeDiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import { GRAPHICS_PRESET_ORDER } from '../../../logic/graphics-presets';
import { useSettingsStore } from '../../../stores/settings.store';
import { useUnifiedGpuDiagnostics } from '../../../composables/useUnifiedGpuDiagnostics';
import type {
  UnifiedDiagnosticItemStatus,
  UnifiedDiagnosticOverallStatus,
  UnifiedPresetId,
} from '../../../logic/unified-gpu-diagnostics.types';

const settingsStore = useSettingsStore();
const selectedLightingPreset = ref<'saved' | UnifiedPresetId>('saved');

const {
  runState,
  currentStepLabel,
  progressPercent,
  lastReport,
  isExporting,
  lastExportError,
  lastExportPath,
  runUnifiedGpuDiagnostics,
  cancelUnifiedGpuDiagnostics,
  exportLastUnifiedGpuReport,
} = useUnifiedGpuDiagnostics();

const isRunDisabled = computed(() =>
  runState.value === 'running' || activeDiagnosticLockOwner.value !== null
);

const statusBadgeText = computed(() => {
  if (runState.value === 'running') return `Выполняется (${progressPercent.value}%)`;
  if (lastReport.value) return `${lastReport.value.overallStatus} · ${lastReport.value.runState}`;
  return 'Готов к проверке';
});

function statusTextClass(status: UnifiedDiagnosticItemStatus | UnifiedDiagnosticOverallStatus | 'PASS' | 'FAIL'): string {
  if (status === 'PASS') return 'text-[var(--status-ok)]';
  if (status === 'FAIL') return 'text-[var(--status-err)]';
  return 'text-[var(--status-warn)]';
}

function handleRunClick() {
  void runUnifiedGpuDiagnostics(
    selectedLightingPreset.value === 'saved'
      ? {}
      : { lightingPreset: selectedLightingPreset.value }
  );
}
</script>
