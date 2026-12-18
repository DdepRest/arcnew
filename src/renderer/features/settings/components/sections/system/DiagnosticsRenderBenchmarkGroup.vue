<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { GRAPHICS_PRESET_ORDER } from '../../../logic/graphics-presets';
import type {
  BenchmarkRunCoverage,
  BenchmarkRunOutcome,
  BenchmarkedPresetId,
  DiagnosticStageMode,
} from '../../../composables/useRenderBottleneckDiag';
import {
  BENCHMARK_STAGE_OPTIONS,
  buildBenchmarkExportPayload,
  formatBenchmarkDelta as formatDelta,
  formatBenchmarkScalar as fmtScalar,
  resolveBenchmarkGroupViewModel,
} from './diagnostic-center.config';

const props = withDefaults(defineProps<{
  isDiagLocked: boolean;
  benchmarkTab: 'presets' | 'subsystems';
  activeStage: DiagnosticStageMode;
  isSweepRunning: boolean;
  sweepCurrentStage: number | null;
  sweepCurrentPreset: string | null;
  sweepProgressPercent: number;
  sweepRemainingSec: number;
  report: any;
  lastRunOutcome?: BenchmarkRunOutcome;
  lastRunError?: string | null;
  lastRunCoverage?: BenchmarkRunCoverage | null;
  setDiagnosticStage: (stage: DiagnosticStageMode) => void;
  runDiagnosticSweep: () => Promise<unknown> | void;
  runPresetBenchmark: () => Promise<unknown> | void;
}>(), {
  lastRunOutcome: 'idle',
  lastRunError: null,
  lastRunCoverage: null,
});

const emit = defineEmits<{
  (e: 'update:benchmarkTab', tab: 'presets' | 'subsystems'): void;
}>();

const store = useSettingsStore();
const presetIds: BenchmarkedPresetId[] = [...GRAPHICS_PRESET_ORDER];
const stageOptions = BENCHMARK_STAGE_OPTIONS;

const isDiagJsonCopied = ref(false);
const isConfirmationOpen = ref(false);
const localFailureNotice = ref<string | null>(null);

watch(() => props.isDiagLocked, (locked) => {
  if (locked) isConfirmationOpen.value = false;
});

const vm = computed(() =>
  resolveBenchmarkGroupViewModel(
    props.report,
    props.benchmarkTab,
    props.isSweepRunning,
    props.lastRunOutcome,
    props.lastRunCoverage
  )
);
const displayState = computed(() => vm.value.displayState);
const displayedCoverage = computed(() => vm.value.displayedCoverage);
const verdictPresentation = computed(() => vm.value.verdictPresentation);
const showPreviousSavedBlock = computed(() => vm.value.showPreviousSavedBlock);
const showDetailsDisclosure = computed(() => vm.value.showDetailsDisclosure);
const modeWarningText = computed(() => vm.value.modeWarningText);
const effectiveErrorText = computed(() => props.lastRunError || localFailureNotice.value);

function tabBtnClass(active: boolean) {
  return active
    ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent';
}

function switchBenchmarkMode(mode: 'presets' | 'subsystems') {
  if (props.isDiagLocked) return;
  isConfirmationOpen.value = false;
  emit('update:benchmarkTab', mode);
}

async function handleConfirmRun() {
  if (props.isDiagLocked) return;
  isConfirmationOpen.value = false;
  localFailureNotice.value = null;
  try {
    if (props.benchmarkTab === 'presets') await props.runPresetBenchmark();
    else await props.runDiagnosticSweep();
  } catch (err) {
    localFailureNotice.value = err instanceof Error ? err.message : 'Сбой выполнения бенчмарка';
  }
}

function handleCopyDiagJson() {
  const payload = buildBenchmarkExportPayload(
    props.report,
    props.lastRunOutcome,
    props.lastRunCoverage,
    effectiveErrorText.value,
    props.benchmarkTab
  );
  const json = JSON.stringify(payload, null, 2);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(json).catch(() => {});
  }
  isDiagJsonCopied.value = true;
  setTimeout(() => { isDiagJsonCopied.value = false; }, 2000);
}
</script>

<template>
  <div
    id="system.diag.render_stage_mode"
    data-setting-id="system.diag.render_stage_mode"
    data-search="бенчмарк профили графики eco balanced highfidelity cinematic ultra узлы 1-4 2d canvas pointlight частицы автоподбор"
    data-testid="render-benchmark-panel"
    class="p-4 flex flex-col gap-4"
  >
    <div class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3.5 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2 w-full">
        <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
          <button type="button" :disabled="isDiagLocked" @click="switchBenchmarkMode('presets')" class="px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(benchmarkTab === 'presets')">5 профилей (Eco–Ultra)</button>
          <button type="button" :disabled="isDiagLocked" @click="switchBenchmarkMode('subsystems')" class="px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(benchmarkTab === 'subsystems')">Узлы 1–4 (2D / Свет)</button>
        </div>

        <button
          type="button"
          data-testid="open-benchmark-confirm-btn"
          :disabled="isDiagLocked || isConfirmationOpen"
          @click="isConfirmationOpen = true"
          class="px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[rgba(var(--accent-rgb),0.55)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {{
            isSweepRunning && sweepCurrentPreset
              ? `Тест: ${sweepCurrentPreset} (${sweepRemainingSec} с)`
              : isSweepRunning && sweepCurrentStage
                ? `Этап ${sweepCurrentStage}/4 (${sweepRemainingSec} с)`
                : benchmarkTab === 'presets'
                  ? 'Запустить тест 5 профилей (~16 с)'
                  : 'Запустить изоляцию узлов 1–4 (~16 с)'
          }}
        </button>
      </div>

      <p class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
        {{ modeWarningText }}
      </p>

      <div
        v-if="isConfirmationOpen && !isSweepRunning"
        data-testid="benchmark-confirm-box"
        class="rounded-[10px] border border-[rgba(var(--accent-rgb),0.45)] bg-[var(--arc-block)] p-3 flex flex-col gap-2.5"
      >
        <div class="text-xs text-[var(--arc-text-primary)] font-medium">
          Подтверждение запуска: {{ benchmarkTab === 'presets' ? 'Тест 5 профилей (Eco → Ultra)' : 'Изоляция узлов 1–4' }}
        </div>
        <div class="text-xs text-[var(--arc-text-hint)] leading-relaxed">
          {{ modeWarningText }}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="confirm-render-benchmark-btn"
            :disabled="isDiagLocked"
            @click="handleConfirmRun"
            class="px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-selected)] border border-[rgba(var(--accent-rgb),0.55)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
          >
            Подтвердить и запустить (~16 с)
          </button>
          <button
            type="button"
            data-testid="cancel-render-benchmark-confirm-btn"
            @click="isConfirmationOpen = false"
            class="px-3 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-secondary)] hover:bg-[var(--arc-hover)] transition cursor-pointer"
          >
            Отмена
          </button>
        </div>
      </div>
    </div>

    <div v-if="displayState === 'running'" class="flex flex-col gap-1.5">
      <div class="flex items-center justify-between text-xs font-mono text-[var(--arc-text-secondary)]">
        <span>{{ sweepCurrentPreset ? `Профиль ${sweepCurrentPreset}` : sweepCurrentStage ? `Этап ${sweepCurrentStage}/4` : 'Подготовка прогона...' }} · осталось ~{{ sweepRemainingSec }} с</span>
        <span>{{ sweepProgressPercent }}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Прогресс бенчмарка рендера"
        :aria-valuenow="sweepProgressPercent"
        aria-valuemin="0"
        aria-valuemax="100"
        class="w-full h-2 rounded-full bg-[var(--arc-plane)] overflow-hidden border border-[var(--arc-hairline)]"
      >
        <div class="h-full bg-[var(--accent)] transition-all duration-200" :style="{ width: `${sweepProgressPercent}%` }" />
      </div>
    </div>

    <div
      v-if="displayState === 'failed'"
      data-testid="benchmark-failed-banner"
      class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col gap-2"
    >
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div class="text-xs font-mono font-semibold text-[var(--status-err)]">
          Прогон завершился с ошибкой — прежние сохранённые результаты и профиль графики восстановлены.
        </div>
        <button type="button" data-testid="copy-benchmark-json-btn" @click="handleCopyDiagJson" class="shrink-0 px-3 py-1.5 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer">
          {{ isDiagJsonCopied ? '✓ JSON скопирован' : 'Копировать замеры JSON' }}
        </button>
      </div>
      <details v-if="effectiveErrorText" class="text-xs font-mono text-[var(--arc-text-secondary)]">
        <summary class="cursor-pointer text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]">
          Техническая причина сбоя
        </summary>
        <div class="mt-1.5 rounded-[8px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] px-2.5 py-2 text-[var(--status-err)]">
          {{ effectiveErrorText }}
        </div>
      </details>
    </div>

    <div
      v-if="displayState === 'completed_empty'"
      data-testid="benchmark-empty-run-banner"
      class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div class="flex flex-col gap-1 min-w-0">
        <div class="text-xs font-mono font-semibold text-[var(--status-warn)]">
          Тест завершился без замеров кадров (0 кадров).
        </div>
        <div class="text-xs text-[var(--arc-text-secondary)]">
          Возможна пауза рендера или потеря фокуса; настройки графики и прежние сохранённые результаты сохранены без изменений.
        </div>
      </div>
      <button type="button" data-testid="copy-benchmark-json-btn" @click="handleCopyDiagJson" class="shrink-0 px-3 py-1.5 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer">
        {{ isDiagJsonCopied ? '✓ JSON скопирован' : 'Копировать замеры JSON' }}
      </button>
    </div>

    <div
      v-if="displayState === 'completed_with_samples' || displayState === 'saved'"
      data-testid="benchmark-verdict-card"
      class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div class="flex flex-col gap-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span
            v-if="displayState === 'saved'"
            class="px-2 py-0.5 rounded-[6px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-xs font-mono text-[var(--arc-text-muted)]"
          >
            Сохранённый отчёт предыдущего запуска
          </span>
          <span class="text-xs font-mono font-semibold" :class="verdictPresentation.isPartialWarning ? 'text-[var(--status-warn)]' : 'text-[var(--accent)]'">
            {{ verdictPresentation.headline }}
          </span>
          <span class="px-2 py-0.5 rounded-[6px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-xs font-mono text-[var(--arc-text-secondary)]">
            Покрытие: {{ displayedCoverage.label }} · кадров: {{ displayedCoverage.rawFrameCount }}
          </span>
        </div>
        <div class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">{{ verdictPresentation.detail }}</div>
      </div>
      <button type="button" data-testid="copy-benchmark-json-btn" @click="handleCopyDiagJson" class="shrink-0 px-3 py-1.5 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer">
        {{ isDiagJsonCopied ? '✓ JSON скопирован' : 'Копировать замеры JSON' }}
      </button>
    </div>

    <div
      v-if="showPreviousSavedBlock"
      data-testid="benchmark-previous-saved-block"
      class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] p-3 flex flex-col gap-1"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs font-mono uppercase tracking-wider text-[var(--arc-text-muted)]">
          Сохранённый отчёт предыдущего запуска
        </span>
        <span class="px-2 py-0.5 rounded-[6px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-xs font-mono text-[var(--arc-text-secondary)]">
          Покрытие: {{ displayedCoverage.label }} · кадров: {{ displayedCoverage.rawFrameCount }}
        </span>
      </div>
      <div class="text-xs font-mono font-semibold" :class="verdictPresentation.isPartialWarning ? 'text-[var(--status-warn)]' : 'text-[var(--arc-text-primary)]'">
        {{ verdictPresentation.headline }}
      </div>
      <div class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">{{ verdictPresentation.detail }}</div>
    </div>

    <div
      v-if="displayState === 'empty'"
      data-testid="benchmark-empty-state"
      class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 text-xs text-[var(--arc-text-secondary)]"
    >
      {{
        benchmarkTab === 'presets'
          ? 'Сохранённых замеров профилей графики пока нет. Нажмите «Запустить тест 5 профилей (~16 с)» или переключитесь на «Узлы 1–4» выше.'
          : 'Сохранённых замеров узлов рендера (1–4) пока нет. Нажмите «Запустить изоляцию узлов 1–4 (~16 с)» или переключитесь на «5 профилей» выше.'
      }}
    </div>

    <details v-if="showDetailsDisclosure" class="group rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] overflow-hidden">
      <summary class="flex items-center justify-between px-4 py-2.5 text-xs font-mono text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] cursor-pointer select-none">
        <span>
          {{ showPreviousSavedBlock ? 'Сохранённый отчёт предыдущего запуска · таблица замеров и ручное переключение' : 'Подробная таблица замеров и ручное переключение' }}
        </span>
        <span class="transition-transform duration-200 group-open:rotate-180">▼</span>
      </summary>
      <div class="p-3 border-t border-[var(--arc-divider)] flex flex-col gap-3 bg-[var(--arc-plane)]">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs text-[var(--arc-text-muted)] font-mono">
            {{ benchmarkTab === 'presets' ? 'РУЧНОЕ ПЕРЕКЛЮЧЕНИЕ ПРЕСЕТА:' : 'РУЧНОЙ ЭТАП ИЗОЛЯЦИИ:' }}
          </span>
          <div v-if="benchmarkTab === 'presets'" class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
            <button v-for="pId in presetIds" :key="pId" type="button" :disabled="isDiagLocked" @click="store.applyGraphicsPreset(pId)" class="px-2.5 py-1 rounded-[7px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(store.graphicsPreset === pId)">{{ report.presets[pId].labelRu }}</button>
          </div>
          <div v-else class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
            <button v-for="opt in stageOptions" :key="String(opt.value)" type="button" :disabled="isDiagLocked" @click="setDiagnosticStage(opt.value)" class="px-2.5 py-1 rounded-[7px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(activeStage === opt.value)">{{ opt.label }}</button>
          </div>
        </div>

        <div v-if="benchmarkTab === 'presets'" class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-block)]">
          <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3 font-medium">Пресет</th>
                <th class="py-2 px-3 font-medium">Параметры</th>
                <th class="py-2 px-3 font-medium text-right">Средний FPS</th>
                <th class="py-2 px-3 font-medium text-right">Min FPS</th>
                <th class="py-2 px-3 font-medium text-right">Кадр (ms)</th>
                <th class="py-2 px-3 font-medium text-right">3D CPU</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--arc-hairline)]">
              <tr v-for="pId in presetIds" :key="pId" class="transition-colors cursor-pointer" :class="store.graphicsPreset === pId ? 'bg-[var(--arc-selected)]' : 'hover:bg-[var(--arc-hover)]'" @click="!isDiagLocked && store.applyGraphicsPreset(pId)">
                <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)]">{{ report.presets[pId].labelRu }}</td>
                <td class="py-2 px-3 font-sans text-xs text-[var(--arc-text-secondary)]">{{ report.presets[pId].configSummary }}</td>
                <td class="py-2 px-3 text-right font-semibold text-[var(--arc-text-primary)]">{{ fmtScalar(report.presets[pId].avgFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].minFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].frameTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].threeUpdateTimeMs, 'ms', 1) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-block)]">
          <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3 font-medium">Этап</th>
                <th class="py-2 px-3 font-medium">Конфигурация</th>
                <th class="py-2 px-3 font-medium text-right">FPS</th>
                <th class="py-2 px-3 font-medium text-right">Кадр (ms)</th>
                <th class="py-2 px-3 font-medium text-right">Дельта</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--arc-hairline)]">
              <tr v-for="st in ([1, 2, 3, 4] as const)" :key="st" :class="activeStage === st ? 'bg-[var(--arc-selected)]' : 'hover:bg-[var(--arc-hover)]'">
                <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)]">{{ report.stages[st].name }}</td>
                <td class="py-2 px-3 font-sans text-xs text-[var(--arc-text-secondary)]">{{ report.stages[st].configSummary }}</td>
                <td class="py-2 px-3 text-right font-semibold text-[var(--arc-text-primary)]">{{ fmtScalar(report.stages[st].avgFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.stages[st].frameTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">
                  <span v-if="st === 1">Эталон</span>
                  <span v-else-if="st === 2">{{ formatDelta(report.deltas.fps2vs1, 'fps') }} · {{ formatDelta(report.deltas.ms2vs1, 'ms') }}</span>
                  <span v-else-if="st === 3">{{ formatDelta(report.deltas.fps3vs2, 'fps') }} · {{ formatDelta(report.deltas.ms3vs2, 'ms') }}</span>
                  <span v-else>{{ formatDelta(report.deltas.fps4vs3, 'fps') }} · {{ formatDelta(report.deltas.ms4vs3, 'ms') }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </details>
  </div>
</template>
