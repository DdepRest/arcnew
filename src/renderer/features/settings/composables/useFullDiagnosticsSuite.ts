import { ref, readonly } from 'vue';
import { getRuntimeBuildMetadata } from '../../../../shared/config/build-metadata';
import { useSettingsStore } from '../stores/settings.store';
import {
  cancelMaliBottleneckIsolation,
  runMaliBottleneckIsolation,
} from './useMaliBottleneckIsolation';
import {
  cancelLightingIsolationDiag,
  runLightingIsolationDiag,
} from './useLightingIsolationDiag';
import {
  cancelUnifiedGpuDiagnostics,
  runUnifiedGpuDiagnostics,
} from './useUnifiedGpuDiagnostics';
import type { MaliIsolationReport } from '../logic/mali-isolation.types';
import type { LightingIsolationReport } from '../logic/lighting-isolation.types';
import type { UnifiedWindowsGpuDiagnosticReport } from '../logic/unified-gpu-diagnostics.types';
import {
  countCapturedScreenshots,
  renderFullDiagnosticsHtmlReport,
  sanitizeFullDiagnosticsHtmlFilename,
} from '../logic/full-diagnostics-html-report';

export const FULL_DIAGNOSTICS_SCHEMA_VERSION = 'arc-full-diag-v1' as const;

export type FullDiagnosticsRunState = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
export type FullDiagnosticsStageId = 'bottleneck' | 'lighting' | 'gpu-env';

export interface FullDiagnosticsStageResult<T> {
  status: string;
  durationMs: number;
  report: T | null;
  error: string | null;
}

export interface FullDiagnosticsSuiteReport {
  schemaVersion: typeof FULL_DIAGNOSTICS_SCHEMA_VERSION;
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  runState: Exclude<FullDiagnosticsRunState, 'idle' | 'running'>;
  savedPresetAtStart: string;
  savedDynamicPointLightsAtStart: string;
  buildMeta: ReturnType<typeof getRuntimeBuildMetadata>;
  stages: {
    bottleneckIsolation: FullDiagnosticsStageResult<MaliIsolationReport>;
    lightingIsolation: FullDiagnosticsStageResult<LightingIsolationReport>;
    gpuEnvironment: FullDiagnosticsStageResult<UnifiedWindowsGpuDiagnosticReport>;
  };
}

export interface FullDiagnosticsProgressState {
  runState: FullDiagnosticsRunState;
  stageIndex: number;
  totalStages: 3;
  stageId: FullDiagnosticsStageId | null;
  stageTitleRu: string;
  elapsedMs: number;
}

export interface RunFullDiagnosticsOptions {
  autoExportHtml?: boolean;
  autoExportJson?: boolean;
}

const runState = ref<FullDiagnosticsRunState>('idle');
const progressState = ref<FullDiagnosticsProgressState>({
  runState: 'idle',
  stageIndex: 0,
  totalStages: 3,
  stageId: null,
  stageTitleRu: '',
  elapsedMs: 0,
});
const lastReport = ref<FullDiagnosticsSuiteReport | null>(null);
const lastActionMessage = ref<string | null>(null);
const lastActionError = ref<string | null>(null);

let cancelRequested = false;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;

function clearElapsedTimer(): void {
  if (elapsedTimer !== null) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

export function cancelFullDiagnosticsSuite(): void {
  if (runState.value !== 'running') return;
  cancelRequested = true;
  progressState.value = {
    ...progressState.value,
    stageTitleRu: 'Остановка и возврат настроек...',
  };
  cancelMaliBottleneckIsolation('Cancelled by user (full suite)');
  cancelLightingIsolationDiag('Cancelled by user (full suite)');
  cancelUnifiedGpuDiagnostics();
}

export function exportFullDiagnosticsHtml(
  report: FullDiagnosticsSuiteReport | null = lastReport.value
): boolean {
  if (
    !report ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    lastActionError.value = 'Не удалось сохранить HTML-отчёт в этом окружении.';
    return false;
  }
  const html = renderFullDiagnosticsHtmlReport(report);
  const shotCount = countCapturedScreenshots(report);
  const filename = sanitizeFullDiagnosticsHtmlFilename(report.reportId);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    try { URL.revokeObjectURL(url); } catch {}
  }, 1000);
  lastActionMessage.value =
    shotCount > 0
      ? `HTML-отчёт со скриншотами (${shotCount}) сохранён: ${filename}`
      : `HTML-отчёт сохранён (снимков: 0): ${filename}`;
  lastActionError.value = null;
  return true;
}

export function exportFullDiagnosticsJson(
  report: FullDiagnosticsSuiteReport | null = lastReport.value
): boolean {
  if (
    !report ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    lastActionError.value = 'Не удалось сохранить JSON-файл в этом окружении.';
    return false;
  }
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const filename = `${report.reportId}.json`;
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  lastActionMessage.value = `Общий JSON сохранён: ${filename}`;
  lastActionError.value = null;
  return true;
}

export async function runFullDiagnosticsSuite(
  options: RunFullDiagnosticsOptions = {}
): Promise<FullDiagnosticsSuiteReport | null> {
  if (runState.value === 'running') return lastReport.value;

  const settingsStore = useSettingsStore();
  const startedAtMs = performance.now();
  const reportId = `arc-full-diag-${Date.now()}`;
  const generatedAtIso = new Date().toISOString();
  const savedPresetAtStart = settingsStore.graphicsPreset;
  const savedDynamicPointLightsAtStart = settingsStore.graphicsConfig.dynamicPointLights;

  cancelRequested = false;
  runState.value = 'running';
  lastActionMessage.value = null;
  lastActionError.value = null;
  progressState.value = {
    runState: 'running',
    stageIndex: 1,
    totalStages: 3,
    stageId: 'bottleneck',
    stageTitleRu: 'Проверка узких мест рендера',
    elapsedMs: 0,
  };

  clearElapsedTimer();
  elapsedTimer = setInterval(() => {
    if (runState.value !== 'running') return;
    progressState.value = {
      ...progressState.value,
      elapsedMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
    };
  }, 500);

  const bottleneck: FullDiagnosticsStageResult<MaliIsolationReport> = {
    status: 'SKIPPED',
    durationMs: 0,
    report: null,
    error: null,
  };
  const lighting: FullDiagnosticsStageResult<LightingIsolationReport> = {
    status: 'SKIPPED',
    durationMs: 0,
    report: null,
    error: null,
  };
  const gpuEnv: FullDiagnosticsStageResult<UnifiedWindowsGpuDiagnosticReport> = {
    status: 'SKIPPED',
    durationMs: 0,
    report: null,
    error: null,
  };

  try {
    // Stage 1: Mali Bottleneck Isolation (V1-V11)
    if (!cancelRequested) {
      progressState.value = {
        runState: 'running',
        stageIndex: 1,
        totalStages: 3,
        stageId: 'bottleneck',
        stageTitleRu: 'Проверка узких мест рендера',
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      };
      const t0 = performance.now();
      try {
        const rep = await runMaliBottleneckIsolation();
        bottleneck.report = rep;
        bottleneck.status = rep ? rep.runState : 'failed';
        bottleneck.error = rep?.abortReason ?? null;
        if (rep?.runState === 'cancelled') cancelRequested = true;
      } catch (err: any) {
        bottleneck.status = 'failed';
        bottleneck.error = String(err?.message || err);
      } finally {
        bottleneck.durationMs = Math.max(0, Math.round(performance.now() - t0));
      }
    }

    // Stage 2: Lighting Isolation (L1-L10)
    if (!cancelRequested) {
      progressState.value = {
        runState: 'running',
        stageIndex: 2,
        totalStages: 3,
        stageId: 'lighting',
        stageTitleRu: 'Проверка групп освещения',
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      };
      const t0 = performance.now();
      try {
        const rep = await runLightingIsolationDiag();
        lighting.report = rep;
        lighting.status = rep ? rep.runState : 'failed';
        lighting.error = rep?.abortReason ?? null;
        if (rep?.runState === 'cancelled') cancelRequested = true;
      } catch (err: any) {
        lighting.status = 'failed';
        lighting.error = String(err?.message || err);
      } finally {
        lighting.durationMs = Math.max(0, Math.round(performance.now() - t0));
      }
    }

    // Stage 3: Unified GPU, 5 Profiles, AA, and Lighting Snapshots
    if (!cancelRequested) {
      progressState.value = {
        runState: 'running',
        stageIndex: 3,
        totalStages: 3,
        stageId: 'gpu-env',
        stageTitleRu: 'Проверка GPU, профилей и снимков',
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
      };
      const t0 = performance.now();
      try {
        const rep = await runUnifiedGpuDiagnostics();
        gpuEnv.report = rep;
        gpuEnv.status = rep ? rep.runState : 'failed';
        gpuEnv.error =
          rep && rep.overallStatus === 'FAIL'
            ? rep.phases.find((p) => p.status === 'FAIL')?.failureReason ?? null
            : null;
        if (rep?.runState === 'cancelled') cancelRequested = true;
      } catch (err: any) {
        gpuEnv.status = 'failed';
        gpuEnv.error = String(err?.message || err);
      } finally {
        gpuEnv.durationMs = Math.max(0, Math.round(performance.now() - t0));
      }
    }

    const totalDurationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
    const statuses = [bottleneck.status, lighting.status, gpuEnv.status];
    const finalState: Exclude<FullDiagnosticsRunState, 'idle' | 'running'> = cancelRequested
      ? 'cancelled'
      : statuses.every((s) => s === 'failed')
        ? 'failed'
        : 'completed';

    const report: FullDiagnosticsSuiteReport = {
      schemaVersion: FULL_DIAGNOSTICS_SCHEMA_VERSION,
      reportId,
      generatedAtIso,
      totalDurationMs,
      runState: finalState,
      savedPresetAtStart,
      savedDynamicPointLightsAtStart,
      buildMeta: getRuntimeBuildMetadata(),
      stages: {
        bottleneckIsolation: bottleneck,
        lightingIsolation: lighting,
        gpuEnvironment: gpuEnv,
      },
    };

    lastReport.value = report;
    runState.value = finalState;
    progressState.value = {
      runState: finalState,
      stageIndex: 3,
      totalStages: 3,
      stageId: null,
      stageTitleRu:
        finalState === 'cancelled'
          ? 'Диагностика остановлена'
          : finalState === 'failed'
            ? 'Диагностика завершилась с ошибками'
            : 'Полная диагностика завершена',
      elapsedMs: totalDurationMs,
    };

    if (options.autoExportHtml && finalState !== 'cancelled') {
      exportFullDiagnosticsHtml(report);
    }
    if (options.autoExportJson && finalState !== 'cancelled') {
      exportFullDiagnosticsJson(report);
    }

    return report;
  } finally {
    clearElapsedTimer();
    cancelRequested = false;
    if (runState.value === 'running') runState.value = 'failed';
  }
}

export function useFullDiagnosticsSuite() {
  return {
    runState: readonly(runState),
    progressState: readonly(progressState),
    lastReport: readonly(lastReport),
    lastActionMessage: readonly(lastActionMessage),
    lastActionError: readonly(lastActionError),
    runFullDiagnosticsSuite,
    cancelFullDiagnosticsSuite,
    exportFullDiagnosticsHtml,
    exportFullDiagnosticsJson,
  };
}
