import { ref } from 'vue';
import { GRAPHICS_PRESET_ORDER } from '../../../logic/graphics-presets';
import type { DiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import type { DiagnosticSweepReport } from '../../../logic/render-bottleneck-helpers';
import type { BenchmarkRunCoverage, BenchmarkRunOutcome } from '../../../composables/render-benchmark-staging';

export type DiagnosticScenarioId = 'bottleneck-isolation' | 'gpu-environment' | 'render-benchmark';

export type BenchmarkDisplayState =
  | 'running'
  | 'failed'
  | 'completed_empty'
  | 'completed_with_samples'
  | 'saved'
  | 'empty';

export interface DiagnosticScenarioConfig {
  id: DiagnosticScenarioId;
  targetElementId: string;
  panelId: string;
  tabId: string;
  title: string;
  shortTitle: string;
  description: string;
  whenToUse: string;
  durationHint: string;
  limitationsNote: string;
}

export const DIAGNOSTIC_SCENARIOS: readonly DiagnosticScenarioConfig[] = [
  {
    id: 'bottleneck-isolation',
    targetElementId: 'system.diag.mali_isolation',
    panelId: 'diag-panel-bottleneck-isolation',
    tabId: 'diag-tab-bottleneck-isolation',
    title: 'Найти узкие места рендера',
    shortTitle: 'Узкие места (V1–V11)',
    description:
      'Пошаговое обратимое отключение факторов рендера (V1–V11) с парным контролем B→V→B и подтверждением Top-3 без изменения профиля.',
    whenToUse: 'Когда FPS проседает и нужно понять, что именно тормозит кадр.',
    durationHint: 'Временно переключает вкладку на Реактор; отмена доступна в любой момент',
    limitationsNote:
      'При отсутствии EXT_disjoint_timer_query_webgl2 аппаратный GPU-таймер исключается, опора на rawFrameIntervalMs и CPU Update/Submit.',
  },
  {
    id: 'gpu-environment',
    targetElementId: 'system.diag.gpu_environment',
    panelId: 'diag-panel-gpu-environment',
    tabId: 'diag-tab-gpu-environment',
    title: 'Проверить GPU и окружение Реактора',
    shortTitle: 'GPU и окружение',
    description:
      'Комплексная 6-фазная валидация среды WebGL2, форматов MSAA, 5 профилей графики, PostFX AA и 5 стадий PBR-освещения со снимками PNG.',
    whenToUse: 'Для комплексной аудиторной проверки драйвера, MSAA и экспорта HTML-отчёта.',
    durationHint: 'Транзакционный прогон с возвратом параметров (R1–R8) и кнопкой отмены',
    limitationsNote:
      'Полная проверка аппаратного рендера рассчитана на desktop Electron/Windows с активным WebGL2-контекстом; на software/headless или без GPU-таймера часть фаз фиксирует ограничения окружения.',
  },
  {
    id: 'render-benchmark',
    targetElementId: 'system.diag.render_stage_mode',
    panelId: 'diag-panel-render-benchmark',
    tabId: 'diag-tab-render-benchmark',
    title: 'Сравнить профили и подсистемы графики',
    shortTitle: 'Профили и подсистемы',
    description:
      'Сравнение 5 профилей качества (Eco → Ultra) или изоляция узлов рендера 1–4 с подбором оптимального режима при полном прогоне.',
    whenToUse: 'Чтобы выбрать лучший пресет для текущей видеокарты или оценить вклад 2D-canvas, света и частиц.',
    durationHint: 'Номинально ~16 с · Нельзя отменить после старта · Переключает на Реактор',
    limitationsNote:
      'При неполном сборе кадров (менее 5/5 пресетов или 4/4 узлов) настройки графики не применяются автоматически.',
  },
] as const;

export const selectedScenario = ref<DiagnosticScenarioId>('bottleneck-isolation');

export function resetSelectedDiagnosticScenarioForTests(): void {
  selectedScenario.value = 'bottleneck-isolation';
}

export function mapLockOwnerToScenario(
  lockOwner: DiagnosticLockOwner | null
): DiagnosticScenarioId | null {
  switch (lockOwner) {
    case 'mali-isolation-diag':
    case 'lighting-isolation-diag':
      return 'bottleneck-isolation';
    case 'unified-gpu-diag':
      return 'gpu-environment';
    case 'preset-benchmark':
    case 'bottleneck-sweep':
      return 'render-benchmark';
    case 'arc065':
    case null:
    default:
      return null;
  }
}

export function resolveActiveDiagnosticScenario(
  selected: DiagnosticScenarioId,
  lockOwner: DiagnosticLockOwner | null
): DiagnosticScenarioId {
  return mapLockOwnerToScenario(lockOwner) ?? selected;
}

export function isUserDiagnosticScenarioLocked(
  lockOwner: DiagnosticLockOwner | null
): boolean {
  return lockOwner !== null && lockOwner !== 'arc065';
}

export function resolveScenarioForSearchTarget(
  targetId?: string | null,
  query?: string | null
): DiagnosticScenarioId | null {
  const idLower = (targetId || '').trim().toLowerCase();
  const queryLower = (query || '').trim().toLowerCase();

  if (idLower === 'system.diag.mali_isolation') return 'bottleneck-isolation';
  if (idLower === 'system.diag.gpu_environment') return 'gpu-environment';
  if (idLower === 'system.diag.render_stage_mode') return 'render-benchmark';

  // Ignore unrelated exact row IDs inside groups 02 / 03 / DEV so scenario does not jump unexpectedly.
  if (idLower.startsWith('system.diag.') && idLower !== queryLower) {
    return null;
  }

  const hay = `${idLower} ${queryLower}`.trim();
  if (!hay) return null;

  if (/(mali|ofat|v1[–\- ]?v11|изоляц|узкие\s+места|bottleneck|тормоз|просадк|arc-100)/.test(hay)) {
    return 'bottleneck-isolation';
  }
  if (/(gpu_environment|unified|webgl2|msaa|pbr|окружен|валидац|arc-068|html)/.test(hay)) {
    return 'gpu-environment';
  }
  if (/(render_stage|бенчмарк|профил|eco|balanced|highfidelity|cinematic|ultra|узлы\s*1|pointlight|частиц|автоподбор)/.test(hay)) {
    return 'render-benchmark';
  }
  return null;
}

export function resolveBenchmarkDisplayState(
  isSweepRunning: boolean,
  lastRunOutcome: BenchmarkRunOutcome,
  hasSavedForMode: boolean,
  benchmarkTab?: 'presets' | 'subsystems',
  lastRunCoverage?: BenchmarkRunCoverage | null
): BenchmarkDisplayState {
  if (isSweepRunning) return 'running';
  const runMatchesMode =
    benchmarkTab !== undefined
      ? Boolean(lastRunCoverage && lastRunCoverage.mode === benchmarkTab)
      : true;
  if (runMatchesMode) {
    if (lastRunOutcome === 'failed') return 'failed';
    if (lastRunOutcome === 'completed_empty') return 'completed_empty';
    if (lastRunOutcome === 'completed_with_samples') return 'completed_with_samples';
  }
  return hasSavedForMode ? 'saved' : 'empty';
}

export function hasPresetSamples(report: DiagnosticSweepReport | null | undefined): boolean {
  if (!report?.presets) return false;
  return GRAPHICS_PRESET_ORDER.some((id) => {
    const p = report.presets[id];
    return Boolean(p && (p.samplesCount > 0 || p.avgFps !== null));
  });
}

export function hasStageSamples(report: DiagnosticSweepReport | null | undefined): boolean {
  if (!report?.stages) return false;
  return ([1, 2, 3, 4] as const).some((st) => {
    const s = report.stages[st];
    return Boolean(s && (s.samplesCount > 0 || s.avgFps !== null));
  });
}

export function hasSavedBenchmarkDataForMode(
  report: DiagnosticSweepReport | null | undefined,
  mode: 'presets' | 'subsystems'
): boolean {
  return mode === 'presets' ? hasPresetSamples(report) : hasStageSamples(report);
}

export function hasSavedBenchmarkData(report: DiagnosticSweepReport | null | undefined): boolean {
  return hasPresetSamples(report) || hasStageSamples(report);
}

export function resolveModeCoverageSummary(
  report: DiagnosticSweepReport | null | undefined,
  mode: 'presets' | 'subsystems'
): { measuredCount: number; totalCount: number; label: string; isComplete: boolean } {
  if (mode === 'presets') {
    const totalCount = GRAPHICS_PRESET_ORDER.length;
    const measuredCount = report?.presets
      ? GRAPHICS_PRESET_ORDER.filter((id) => {
          const p = report.presets[id];
          return Boolean(p && p.samplesCount > 0 && p.avgFps !== null && p.minFps !== null);
        }).length
      : 0;
    return { measuredCount, totalCount, label: `${measuredCount}/${totalCount}`, isComplete: measuredCount === totalCount };
  }
  const totalCount = 4;
  const measuredCount = report?.stages
    ? ([1, 2, 3, 4] as const).filter((id) => {
        const s = report.stages[id];
        return Boolean(s && s.samplesCount > 0 && s.avgFps !== null);
      }).length
    : 0;
  return { measuredCount, totalCount, label: `${measuredCount}/${totalCount}`, isComplete: measuredCount === totalCount };
}

export function resolveSavedReportCoverage(
  report: DiagnosticSweepReport | null | undefined,
  mode: 'presets' | 'subsystems'
): BenchmarkRunCoverage {
  const summary = resolveModeCoverageSummary(report, mode);
  const rawFrameCount =
    mode === 'presets'
      ? GRAPHICS_PRESET_ORDER.reduce((acc, id) => acc + (report?.presets?.[id]?.samplesCount ?? 0), 0)
      : ([1, 2, 3, 4] as const).reduce((acc, st) => acc + (report?.stages?.[st]?.samplesCount ?? 0), 0);
  return {
    mode,
    measuredCount: summary.measuredCount,
    totalCount: summary.totalCount,
    label: summary.label,
    isComplete: summary.isComplete,
    rawFrameCount,
  };
}

export function resolveBenchmarkVerdictPresentation(
  report: DiagnosticSweepReport,
  mode: 'presets' | 'subsystems',
  coverage: BenchmarkRunCoverage | null
): { headline: string; detail: string; isPartialWarning: boolean } {
  const modeCov = resolveModeCoverageSummary(report, mode);
  const rawFrames = coverage && coverage.mode === mode ? coverage.rawFrameCount : 0;

  if (mode === 'presets') {
    if (modeCov.measuredCount === 0) {
      return {
        headline: rawFrames > 0
          ? 'Кадры получены без валидных замеров FPS (0/5)'
          : 'Замеры профилей графики не выполнялись',
        detail: rawFrames > 0
          ? 'Все кадры пришлись на прогрев или содержали нечисловые значения FPS; профиль графики не изменён.'
          : 'Запустите прогон 5 профилей, чтобы получить сравнение FPS и времени кадра.',
        isPartialWarning: rawFrames > 0,
      };
    }
    if (!modeCov.isComplete) {
      const candidate = report.recommendedPreset ? report.presets[report.recommendedPreset] : null;
      return {
        headline: `Предварительный кандидат (${modeCov.label}): ${candidate?.labelRu ?? 'нет'} — автоприменение отключено`,
        detail: 'Замерены не все 5 профилей графики. Результат показан справочно и не был применён автоматически.',
        isPartialWarning: true,
      };
    }
    return {
      headline: report.presetVerdict,
      detail: `Все 5 профилей замерены (${modeCov.label}). ${report.bottleneckVerdict}`,
      isPartialWarning: false,
    };
  }

  if (modeCov.measuredCount === 0) {
    return {
      headline: rawFrames > 0
        ? 'Кадры получены без валидных замеров этапов (0/4)'
        : 'Замеры узлов рендера не выполнялись',
      detail: rawFrames > 0
        ? 'Кадры зафиксированы только на прогреве или без валидного FPS; настройки рендера сохранены без изменений.'
        : 'Запустите изоляцию узлов 1–4 для оценки вклада 2D-canvas, PointLight и частиц.',
      isPartialWarning: rawFrames > 0,
    };
  }
  if (!modeCov.isComplete) {
    return {
      headline: `Недостаточно данных для достоверного вывода (${modeCov.label})`,
      detail: 'Не все 4 этапа изоляции получили замеры FPS; профиль узлов не применён автоматически.',
      isPartialWarning: true,
    };
  }
  return {
    headline: report.appliedProfile.summary,
    detail: report.bottleneckVerdict,
    isPartialWarning: false,
  };
}

export interface BenchmarkExportPayload {
  exportMetadata: {
    exportedAt: string;
    lastRunOutcome: BenchmarkRunOutcome;
    lastRunError: string | null;
    savedMeasurementsFromLastRun: boolean;
    incompleteOrAbortedRun: boolean;
    coverage: BenchmarkRunCoverage;
    activeScenario: 'render-benchmark';
  };
  report: DiagnosticSweepReport;
}

export function buildBenchmarkExportPayload(
  report: DiagnosticSweepReport,
  outcome: BenchmarkRunOutcome,
  coverage: BenchmarkRunCoverage | null,
  error: string | null,
  mode?: 'presets' | 'subsystems'
): BenchmarkExportPayload {
  const fallbackMode = mode ?? report?.benchmarkMode ?? 'presets';
  const effectiveCoverage: BenchmarkRunCoverage =
    outcome !== 'idle' && coverage
      ? { ...coverage }
      : resolveSavedReportCoverage(report, fallbackMode);

  return {
    exportMetadata: {
      exportedAt: new Date().toISOString(),
      lastRunOutcome: outcome,
      lastRunError: error,
      savedMeasurementsFromLastRun: outcome === 'completed_with_samples',
      incompleteOrAbortedRun: outcome === 'failed',
      coverage: effectiveCoverage,
      activeScenario: 'render-benchmark',
    },
    report,
  };
}

export const BENCHMARK_STAGE_OPTIONS: ReadonlyArray<{ value: 'auto' | 1 | 2 | 3 | 4; label: string }> = [
  { value: 'auto', label: 'Авто (Оптимум)' },
  { value: 1, label: '1 · Baseline' },
  { value: 2, label: '2 · No-2D' },
  { value: 3, label: '3 · No-Lights' },
  { value: 4, label: '4 · Particles' },
];

export function formatBenchmarkDelta(val: number | null | undefined, unit: 'fps' | 'ms'): string {
  return val === null || val === undefined || !Number.isFinite(val) ? '—' : `${val > 0 ? '+' : ''}${val} ${unit}`;
}

export function formatBenchmarkScalar(val: number | null | undefined, suffix = '', digits?: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const text = digits !== undefined ? val.toFixed(digits) : String(val);
  return suffix ? `${text} ${suffix}` : text;
}

export function resolveBenchmarkGroupViewModel(
  report: DiagnosticSweepReport,
  benchmarkTab: 'presets' | 'subsystems',
  isSweepRunning: boolean,
  lastRunOutcome: BenchmarkRunOutcome,
  lastRunCoverage: BenchmarkRunCoverage | null
) {
  const hasSavedSamples = hasSavedBenchmarkDataForMode(report, benchmarkTab);
  const displayState = resolveBenchmarkDisplayState(isSweepRunning, lastRunOutcome, hasSavedSamples, benchmarkTab, lastRunCoverage);
  const matchedCoverage = lastRunCoverage?.mode === benchmarkTab ? lastRunCoverage : null;
  const displayedCoverage = displayState === 'completed_with_samples' && matchedCoverage
    ? matchedCoverage
    : resolveSavedReportCoverage(report, benchmarkTab);
  const verdictCoverage =
    displayState === 'completed_with_samples' && matchedCoverage
      ? matchedCoverage
      : displayedCoverage;
  const verdictPresentation = resolveBenchmarkVerdictPresentation(report, benchmarkTab, verdictCoverage);
  const showPreviousSavedBlock = (displayState === 'failed' || displayState === 'completed_empty') && hasSavedSamples;
  const showDetailsDisclosure = displayState !== 'running' && (showPreviousSavedBlock || (displayState !== 'failed' && displayState !== 'completed_empty'));
  const modeWarningText = benchmarkTab === 'presets'
    ? 'Прогон (~16 с) временно откроет вкладку Реактора, последовательно переключит 5 профилей графики (Eco → Ultra) и при полном сборе 5/5 применит оптимальный профиль. Отменить тест после запуска нельзя.'
    : 'Прогон (~16 с) временно откроет вкладку Реактора и по очереди отключит 2D-canvas, PointLight и слои частиц. При полном сборе 4/4 параметры оптимизации применяются автоматически. Отменить тест после запуска нельзя.';
  return { hasSavedSamples, displayState, displayedCoverage, verdictPresentation, showPreviousSavedBlock, showDetailsDisclosure, modeWarningText };
}
