<script setup lang="ts">
import { ref } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { GRAPHICS_PRESET_ORDER } from '../../../logic/graphics-presets';
import type { DiagnosticStageMode, BenchmarkedPresetId } from '../../../composables/useRenderBottleneckDiag';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';

const props = defineProps<{
  isDiagLocked: boolean;
  benchmarkTab: 'presets' | 'subsystems';
  activeStage: DiagnosticStageMode;
  isSweepRunning: boolean;
  sweepCurrentStage: number | null;
  sweepCurrentPreset: string | null;
  sweepProgressPercent: number;
  sweepRemainingSec: number;
  report: any;
  setDiagnosticStage: (stage: DiagnosticStageMode) => void;
  runDiagnosticSweep: () => void;
  runPresetBenchmark: () => void;
}>();

const emit = defineEmits<{
  (e: 'update:benchmarkTab', tab: 'presets' | 'subsystems'): void;
}>();

const store = useSettingsStore();
const presetIds: BenchmarkedPresetId[] = [...GRAPHICS_PRESET_ORDER];
const stageOptions: Array<{ value: DiagnosticStageMode; label: string }> = [
  { value: 'auto', label: 'Авто (Оптимум)' },
  { value: 1, label: '1 · Baseline' },
  { value: 2, label: '2 · No-2D' },
  { value: 3, label: '3 · No-Lights' },
  { value: 4, label: '4 · Particles' },
];

const isDiagJsonCopied = ref(false);

function tabBtnClass(active: boolean) {
  return active
    ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent';
}

function formatDelta(val: number | null | undefined, unit: 'fps' | 'ms'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val > 0 ? '+' : ''}${val} ${unit}`;
}

function fmtScalar(val: number | null | undefined, suffix = '', digits?: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const text = digits !== undefined ? val.toFixed(digits) : String(val);
  return suffix ? `${text} ${suffix}` : text;
}

function handleCopyDiagJson() {
  const json = JSON.stringify(props.report, null, 2);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(json).catch(() => {});
  }
  isDiagJsonCopied.value = true;
  setTimeout(() => { isDiagJsonCopied.value = false; }, 2000);
}
</script>

<template>
  <SettingsGroup
    indexLabel="01"
    title="Бенчмарк графики и изоляция узлов рендера"
    description="Автоподбор оптимального пресета и диагностика вклада 2D-canvas, освещения и частиц"
    :badgeText="isDiagLocked ? 'Выполняется замер' : report.recommendedPreset ? `Рекомендовано: ${report.presets[report.recommendedPreset]?.labelRu || store.graphicsPreset}` : 'Замеры не выполнялись'"
  >
    <SettingsBlock
      title="Диагностика рендера: Профили графики и Узлы сцены"
      subtitle="Автоподбор оптимального профиля (Eco → Balanced → High Fidelity → Cinematic → Ultra) и изоляция 2D-canvas / PointLight / Частиц"
    >
      <SettingsRow
        id="system.diag.render_stage_mode"
        layout="stacked"
        label="Режим тестирования конвейера (window.__arcDiag)"
        description="«Профили графики» замеряет FPS на 5 постоянных профилях (Eco–Ultra) и выбирает лучший для GPU. «Изоляция узлов 1–4» проверяет вклад 2D-canvas, источников света и 3 слоёв частиц."
        data-search="диагностика рендера профили графики eco balanced highfidelity cinematic ultra замеры baseline pointlight частицы fps"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 w-full">
          <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
            <button type="button" :disabled="isDiagLocked" @click="emit('update:benchmarkTab', 'presets')" class="px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(benchmarkTab === 'presets')">5 профилей (Eco–Ultra)</button>
            <button type="button" :disabled="isDiagLocked" @click="emit('update:benchmarkTab', 'subsystems')" class="px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(benchmarkTab === 'subsystems')">Узлы 1–4 (2D / Свет)</button>
          </div>

          <button v-if="benchmarkTab === 'presets'" type="button" :disabled="isDiagLocked" @click="runPresetBenchmark()" class="px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[rgba(var(--accent-rgb),0.45)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50">
            {{ isSweepRunning && sweepCurrentPreset ? `Тест: ${sweepCurrentPreset} (${sweepRemainingSec} с)` : 'Тест 5 профилей (16 с)' }}
          </button>
          <button v-else type="button" :disabled="isDiagLocked" @click="runDiagnosticSweep()" class="px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[rgba(var(--accent-rgb),0.45)] text-xs font-mono font-semibold text-[var(--accent)] hover:bg-[var(--arc-hover)] transition cursor-pointer disabled:opacity-50">
            {{ isSweepRunning && sweepCurrentStage ? `Этап ${sweepCurrentStage}/4 (${sweepRemainingSec} с)` : 'Автопрогон узлов 1–4 (16 с)' }}
          </button>
        </div>
      </SettingsRow>

      <div class="px-4 pb-4 pt-1 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs text-[var(--arc-text-muted)] font-mono">
            {{ benchmarkTab === 'presets' ? 'РУЧНОЕ ПЕРЕКЛЮЧЕНИЕ ПРЕСЕТА ГРАФИКИ:' : 'РУЧНОЕ ПЕРЕКЛЮЧЕНИЕ ЭТАПА ИЗОЛЯЦИИ:' }}
          </span>

          <div v-if="benchmarkTab === 'presets'" class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
            <button v-for="pId in presetIds" :key="pId" type="button" :disabled="isDiagLocked" @click="store.applyGraphicsPreset(pId)" class="px-2.5 py-1 rounded-[7px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(store.graphicsPreset === pId)">
              {{ report.presets[pId].labelRu }}
            </button>
          </div>
          <div v-else class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
            <button v-for="opt in stageOptions" :key="String(opt.value)" type="button" :disabled="isDiagLocked" @click="setDiagnosticStage(opt.value)" class="px-2.5 py-1 rounded-[7px] text-xs font-mono transition cursor-pointer disabled:opacity-50" :class="tabBtnClass(activeStage === opt.value)">
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div v-if="isSweepRunning" class="w-full h-1.5 rounded-full bg-[var(--arc-plane)] overflow-hidden border border-[var(--arc-hairline)]">
          <div class="h-full bg-[var(--accent)] transition-all duration-200" :style="{ width: `${sweepProgressPercent}%` }"></div>
        </div>

        <div v-if="benchmarkTab === 'presets'" class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
          <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3 font-medium">Пресет графики</th>
                <th class="py-2 px-3 font-medium">Параметры конвейера</th>
                <th class="py-2 px-3 font-medium text-right">Средний FPS</th>
                <th class="py-2 px-3 font-medium text-right">Min FPS</th>
                <th class="py-2 px-3 font-medium text-right">Кадр (ms)</th>
                <th class="py-2 px-3 font-medium text-right">3D CPU</th>
                <th class="py-2 px-3 font-medium text-right">Частицы</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--arc-hairline)]">
              <tr v-for="pId in presetIds" :key="pId" class="transition-colors cursor-pointer" :class="store.graphicsPreset === pId ? 'bg-[var(--arc-selected)]' : 'hover:bg-[var(--arc-hover)]'" @click="!isDiagLocked && store.applyGraphicsPreset(pId)">
                <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)] flex items-center gap-2">
                  <span>{{ report.presets[pId].labelRu }}</span>
                  <span v-if="report.recommendedPreset === pId" class="px-1.5 py-0.5 rounded-[5px] text-xs font-mono bg-[var(--arc-block)] text-[var(--status-ok)] border border-[var(--arc-hairline)]">ОПТИМУМ GPU</span>
                </td>
                <td class="py-2 px-3 font-sans text-xs text-[var(--arc-text-secondary)]">{{ report.presets[pId].configSummary }}</td>
                <td class="py-2 px-3 text-right font-semibold" :class="report.presets[pId].avgFps === null ? 'text-[var(--arc-text-muted)]' : report.presets[pId].avgFps >= 45 ? 'text-[var(--status-ok)]' : report.presets[pId].avgFps >= 28 ? 'text-[var(--arc-text-primary)]' : 'text-[var(--status-warn)]'">{{ fmtScalar(report.presets[pId].avgFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].minFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].frameTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.presets[pId].threeUpdateTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-primary)]">{{ fmtScalar(report.presets[pId].particleCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-else class="overflow-x-auto rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
          <table class="w-full text-left border-collapse font-mono text-xs tabular-nums">
            <thead>
              <tr class="border-b border-[var(--arc-hairline)] text-[var(--arc-text-muted)]">
                <th class="py-2 px-3 font-medium">Этап изоляции</th>
                <th class="py-2 px-3 font-medium">Конфигурация узлов</th>
                <th class="py-2 px-3 font-medium text-right">FPS</th>
                <th class="py-2 px-3 font-medium text-right">Кадр (ms)</th>
                <th class="py-2 px-3 font-medium text-right">Дельта шага</th>
                <th class="py-2 px-3 font-medium text-right">3D CPU</th>
                <th class="py-2 px-3 font-medium text-right">Частицы</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--arc-hairline)]">
              <tr v-for="st in ([1, 2, 3, 4] as const)" :key="st" class="transition-colors" :class="activeStage === st ? 'bg-[var(--arc-selected)]' : 'hover:bg-[var(--arc-hover)]'">
                <td class="py-2 px-3 font-semibold text-[var(--arc-text-primary)]">{{ report.stages[st].name }}</td>
                <td class="py-2 px-3 font-sans text-xs text-[var(--arc-text-secondary)]">{{ report.stages[st].configSummary }}</td>
                <td class="py-2 px-3 text-right font-semibold text-[var(--arc-text-primary)]">{{ fmtScalar(report.stages[st].avgFps, 'fps') }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.stages[st].frameTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right">
                  <span v-if="st === 1" class="text-[var(--arc-text-muted)]">Эталон</span>
                  <span v-else-if="st === 2" :class="report.deltas.fps2vs1 === null ? 'text-[var(--arc-text-muted)]' : report.deltas.fps2vs1 >= 0 ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'">{{ formatDelta(report.deltas.fps2vs1, 'fps') }} · {{ formatDelta(report.deltas.ms2vs1, 'ms') }}</span>
                  <span v-else-if="st === 3" :class="report.deltas.fps3vs2 === null ? 'text-[var(--arc-text-muted)]' : report.deltas.fps3vs2 >= 0 ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'">{{ formatDelta(report.deltas.fps3vs2, 'fps') }} · {{ formatDelta(report.deltas.ms3vs2, 'ms') }}</span>
                  <span v-else :class="report.deltas.ms4vs3 === null ? 'text-[var(--arc-text-muted)]' : Math.abs(report.deltas.ms4vs3) <= 1.2 ? 'text-[var(--status-ok)]' : 'text-[var(--status-warn)]'">{{ formatDelta(report.deltas.fps4vs3, 'fps') }} · {{ formatDelta(report.deltas.ms4vs3, 'ms') }}</span>
                </td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-secondary)]">{{ fmtScalar(report.stages[st].threeUpdateTimeMs, 'ms', 1) }}</td>
                <td class="py-2 px-3 text-right text-[var(--arc-text-primary)]">{{ fmtScalar(report.stages[st].particleCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="rounded-[12px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex flex-col gap-1">
            <div class="text-xs font-mono font-semibold text-[var(--accent)]">{{ benchmarkTab === 'presets' ? report.presetVerdict : report.appliedProfile.summary }}</div>
            <div class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">{{ report.bottleneckVerdict }}</div>
          </div>
          <button type="button" @click="handleCopyDiagJson" class="shrink-0 px-3 py-1.5 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition cursor-pointer">
            {{ isDiagJsonCopied ? '✓ JSON скопирован' : 'Копировать замеры JSON' }}
          </button>
        </div>
      </div>
    </SettingsBlock>
  </SettingsGroup>
</template>
