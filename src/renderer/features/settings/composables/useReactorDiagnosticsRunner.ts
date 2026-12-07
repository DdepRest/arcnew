import { ref, readonly } from 'vue';
import { getRuntimeBuildMetadata } from '../../../../shared/config/build-metadata';
import { downloadReactorDiagnosticsHtmlReport } from '../../../components/reactor/modules/reactor-diagnostics-report';
import { captureCurrentGraphicsSnapshot } from '../../../components/reactor/modules/reactor-diagnostics-runtime';
import { getStage1AutomationController } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import type {
  CapturedGraphicsConfigSnapshot,
  DiagnosticReportStatus,
  ReactorDiagnosticStageResult,
  ReactorDiagnosticsSuiteReport,
  ReactorGpuAuditBridge,
  Stage1DiagnosticMode,
  Stage1ManualOverrideSnapshot,
} from '../../../components/reactor/modules/reactor-diagnostics-types';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from '../logic/diagnostic-execution-lock';
import { useSettingsStore } from '../stores/settings.store';
import { getActiveBottleneckStage, setBottleneckStageInternal, type DiagnosticStageMode } from './useRenderBottleneckDiag';

export interface ReactorDiagnosticStageSpec {
  index: number;
  id: string;
  label: string;
  description: string;
  diagnosticMode: Stage1DiagnosticMode;
  grayscaleEnabled: boolean;
}

export const REACTOR_DIAGNOSTIC_STAGES: readonly ReactorDiagnosticStageSpec[] = [
  { index: 1, id: 'production', label: 'Production', description: 'Full production lighting, PMREM studio reflection, emissive energy, and Bloom.', diagnosticMode: 'production', grayscaleEnabled: false },
  { index: 2, id: 'neutral-combined', label: 'Neutral Combined', description: 'Production PMREM + 5 neutral studio lights; local red lights, emissives & Bloom muted.', diagnosticMode: 'neutral-combined', grayscaleEnabled: false },
  { index: 3, id: 'neutral-direct-only', label: 'Neutral Direct Only', description: '5 neutral studio direct lights only; PMREM environment temporarily detached.', diagnosticMode: 'neutral-direct-only', grayscaleEnabled: false },
  { index: 4, id: 'pmrem-only', label: 'PMREM Only', description: 'Studio PMREM environment only; all direct lights, red lights, emissives & Bloom muted.', diagnosticMode: 'pmrem-only', grayscaleEnabled: false },
  { index: 5, id: 'production-grayscale', label: 'Production Grayscale', description: 'Full production lighting rendered with zero-allocation post-process luminance grayscale.', diagnosticMode: 'production', grayscaleEnabled: true },
] as const;

export interface FrameWaitResult {
  ok: boolean;
  startFrameCount: number;
  endFrameCount: number;
  failureReason: string | null;
}

function getCurrentFrameCount(): number {
  return typeof window !== 'undefined' ? Number((window as any).__reactorFrameCount || 0) : 0;
}

export async function waitForCompletedReactorFrames(startFrameCount: number, requiredNewFrames = 2, timeoutMs = 2500): Promise<FrameWaitResult> {
  const targetCount = startFrameCount + requiredNewFrames;
  const startedAt = performance.now();
  return new Promise<FrameWaitResult>((resolve) => {
    const check = () => {
      const currentCount = getCurrentFrameCount();
      if ((globalThis as any).__isWebglContextLost?.value) {
        return resolve({ ok: false, startFrameCount, endFrameCount: currentCount, failureReason: 'WebGL context lost while waiting for completed render cycles' });
      }
      if (currentCount >= targetCount) {
        return resolve({ ok: true, startFrameCount, endFrameCount: currentCount, failureReason: null });
      }
      if (performance.now() - startedAt >= timeoutMs) {
        return resolve({
          ok: false,
          startFrameCount,
          endFrameCount: currentCount,
          failureReason: `Timed out after ${timeoutMs}ms waiting for ${requiredNewFrames} new render cycles (start=${startFrameCount}, current=${currentCount})`,
        });
      }
      setTimeout(check, 16);
    };
    check();
  });
}

function createInitialStageResults(): ReactorDiagnosticStageResult[] {
  return REACTOR_DIAGNOSTIC_STAGES.map((s) => ({
    index: s.index, id: s.id, label: s.label, description: s.description,
    diagnosticMode: s.diagnosticMode, grayscaleEnabled: s.grayscaleEnabled,
    status: 'PENDING', configDrift: false, failureReason: null,
    startedAtIso: null, completedAtIso: null, durationMs: 0,
    startFrameCount: 0, endFrameCount: 0, screenshotDataUrl: null,
    bloomPassEnabled: null, bloomPassStrength: null, canvasInfo: null, sceneStats: null, capturedConfig: null,
  }));
}

const isRunning = ref(false);
const currentStageIndex = ref(0);
const totalStages = ref(REACTOR_DIAGNOSTIC_STAGES.length);
const currentStageId = ref<string | null>(null);
const currentStageLabel = ref<string>('Idle');
const progressPercent = ref(0);
const stageResults = ref<ReactorDiagnosticStageResult[]>(createInitialStageResults());
const lastReport = ref<ReactorDiagnosticsSuiteReport | null>(null);
const lastError = ref<string | null>(null);

function markRemainingStagesSkipped(stages: ReactorDiagnosticStageResult[], fromIdx: number, reason: string): void {
  const nowIso = new Date().toISOString();
  for (let i = fromIdx; i < stages.length; i++) {
    if (stages[i].status === 'PENDING') {
      stages[i] = { ...stages[i], status: 'SKIPPED', screenshotDataUrl: null, failureReason: reason, completedAtIso: nowIso };
    }
  }
}

export async function runReactorDiagnostics(): Promise<ReactorDiagnosticsSuiteReport | null> {
  if (!import.meta.env?.DEV) {
    lastError.value = 'Reactor diagnostics are only available in DEV mode';
    return null;
  }
  if (isRunning.value || getDiagnosticLockOwner() !== null) {
    lastError.value = 'Another diagnostic or benchmark is already running';
    return null;
  }
  if (!tryAcquireDiagnosticExecutionLock('arc065')) {
    lastError.value = 'Could not acquire diagnostic execution lock';
    return null;
  }

  const controller = getStage1AutomationController();
  if (!controller) {
    releaseDiagnosticExecutionLock('arc065');
    lastError.value = 'Reactor 3D stage controller is not initialized';
    return null;
  }

  const settingsStore = useSettingsStore();
  const suiteStartedWall = performance.now();
  const workingStages = createInitialStageResults();

  isRunning.value = true;
  currentStageIndex.value = 0;
  currentStageId.value = null;
  currentStageLabel.value = 'Initializing Baseline...';
  progressPercent.value = 0;
  stageResults.value = workingStages;
  lastError.value = null;

  let preRunOverrideSnapshot: Stage1ManualOverrideSnapshot | null = null;
  let preRunBottleneckStage: DiagnosticStageMode = 'auto';
  let bottleneckStageModified = false;
  let automatedTransactionStarted = false;
  let releaseLease: (() => void) | null = null;
  let baselineConfig: CapturedGraphicsConfigSnapshot = captureCurrentGraphicsSnapshot(settingsStore);
  let baselineRuntimeAvailable = false;
  let baselineFailureReason: string | null = null;
  let configDriftDetected = false;
  let unexpectedRunnerError: string | null = null;
  const warnings: string[] = [];
  const restorationErrors: string[] = [];

  try {
    preRunOverrideSnapshot = controller.getOverrideSnapshot();
    preRunBottleneckStage = getActiveBottleneckStage();
    setBottleneckStageInternal('auto');
    bottleneckStageModified = true;

    preRunOverrideSnapshot = controller.beginAutomatedRun();
    automatedTransactionStarted = true;
    releaseLease = controller.acquireRenderLease();

    const initialSettle = await waitForCompletedReactorFrames(getCurrentFrameCount(), 2, 2500);
    baselineConfig = captureCurrentGraphicsSnapshot(settingsStore);

    if (!baselineConfig.runtimeConfigAvailable || !baselineConfig.fingerprint) {
      baselineRuntimeAvailable = false;
      baselineFailureReason = baselineConfig.runtimeTelemetryError || 'Baseline runtime GPU telemetry unavailable';
      warnings.push(`Baseline runtime telemetry failure: ${baselineFailureReason}`);
      markRemainingStagesSkipped(workingStages, 0, `Skipped due to baseline telemetry failure: ${baselineFailureReason}`);
      stageResults.value = [...workingStages];
    } else if (!initialSettle.ok) {
      baselineRuntimeAvailable = false;
      baselineFailureReason = initialSettle.failureReason || 'Failed to render initial baseline settle frames';
      warnings.push(`Baseline frame wait failed: ${baselineFailureReason}`);
      markRemainingStagesSkipped(workingStages, 0, `Skipped due to baseline render cycle failure: ${baselineFailureReason}`);
      stageResults.value = [...workingStages];
    } else {
      baselineRuntimeAvailable = true;

      for (let idx = 0; idx < REACTOR_DIAGNOSTIC_STAGES.length; idx++) {
        const spec = REACTOR_DIAGNOSTIC_STAGES[idx];
        const stageStartWall = performance.now();
        const startedAtIso = new Date().toISOString();

        currentStageIndex.value = spec.index;
        currentStageId.value = spec.id;
        currentStageLabel.value = `${spec.index}/5 · ${spec.label}`;
        progressPercent.value = Math.round((idx / REACTOR_DIAGNOSTIC_STAGES.length) * 100);

        const failStage = (
          status: 'FAIL' | 'CONFIG_DRIFT',
          reason: string,
          snap: CapturedGraphicsConfigSnapshot,
          extra?: Partial<ReactorDiagnosticStageResult>
        ) => {
          workingStages[idx] = {
            ...workingStages[idx], status, configDrift: status === 'CONFIG_DRIFT',
            failureReason: reason, startedAtIso, completedAtIso: new Date().toISOString(),
            durationMs: Math.round(performance.now() - stageStartWall),
            screenshotDataUrl: null, capturedConfig: snap, ...extra,
          };
          warnings.push(`Stage ${spec.index} (${spec.label}) ${status}: ${reason}`);
          markRemainingStagesSkipped(workingStages, idx + 1, `Skipped after Stage ${spec.index} (${status})`);
          stageResults.value = [...workingStages];
        };

        const checkTelemetryAt = (checkpointLabel: string): CapturedGraphicsConfigSnapshot | null => {
          const snap = captureCurrentGraphicsSnapshot(settingsStore);
          if (!snap.runtimeConfigAvailable || !snap.fingerprint) {
            failStage('FAIL', `Runtime telemetry unavailable at ${checkpointLabel}: ${snap.runtimeTelemetryError || 'unknown'}`, snap);
            return null;
          }
          if (snap.fingerprint !== baselineConfig.fingerprint) {
            configDriftDetected = true;
            failStage('CONFIG_DRIFT', `Configuration or runtime render parameters drifted from baseline at ${checkpointLabel}`, snap);
            return null;
          }
          return snap;
        };

        if (!checkTelemetryAt('Checkpoint A (pre-mode switch)')) break;

        const startFrameCount = getCurrentFrameCount();
        controller.applyAutomatedStageMode(spec.diagnosticMode, spec.grayscaleEnabled);

        const waitRes = await waitForCompletedReactorFrames(startFrameCount, 2, 2500);
        if (!waitRes.ok) {
          failStage('FAIL', waitRes.failureReason || 'Timed out waiting for 2 completed render cycles', captureCurrentGraphicsSnapshot(settingsStore), {
            startFrameCount: waitRes.startFrameCount, endFrameCount: waitRes.endFrameCount,
          });
          break;
        }

        if (!checkTelemetryAt('Checkpoint B (post-frame-wait / pre-capture)')) break;

        const captured = controller.captureStageSnapshot();
        const snapC = checkTelemetryAt('Checkpoint C (post-capture / pre-commit)');
        if (!snapC) break;

        if (!captured.ok || !captured.screenshotDataUrl) {
          failStage('FAIL', captured.failureReason || 'Screenshot capture or PNG validation failed', snapC, {
            startFrameCount: waitRes.startFrameCount, endFrameCount: waitRes.endFrameCount,
            bloomPassEnabled: captured.bloomPassEnabled, bloomPassStrength: captured.bloomPassStrength,
            canvasInfo: captured.canvasInfo, sceneStats: captured.sceneStats,
          });
          break;
        }

        workingStages[idx] = {
          ...workingStages[idx], status: 'PASS', configDrift: false, failureReason: null,
          startedAtIso, completedAtIso: new Date().toISOString(),
          durationMs: Math.round(performance.now() - stageStartWall),
          startFrameCount: waitRes.startFrameCount, endFrameCount: waitRes.endFrameCount,
          screenshotDataUrl: captured.screenshotDataUrl,
          bloomPassEnabled: captured.bloomPassEnabled, bloomPassStrength: captured.bloomPassStrength,
          canvasInfo: captured.canvasInfo, sceneStats: captured.sceneStats, capturedConfig: snapC,
        };
        stageResults.value = [...workingStages];
        progressPercent.value = Math.round(((idx + 1) / REACTOR_DIAGNOSTIC_STAGES.length) * 100);
      }
    }
  } catch (err: any) {
    unexpectedRunnerError = err?.message || String(err);
    warnings.push(`Unexpected runner exception: ${unexpectedRunnerError}`);
    markRemainingStagesSkipped(workingStages, 0, `Skipped due to unexpected runner exception: ${unexpectedRunnerError}`);
    stageResults.value = [...workingStages];
  } finally {
    if (automatedTransactionStarted && preRunOverrideSnapshot) {
      try {
        const restResult = controller.restoreAutomatedRun(preRunOverrideSnapshot);
        if (!restResult.ok) restorationErrors.push(...restResult.errors);
      } catch (err: any) {
        restorationErrors.push(`Controller restoration exception: ${err?.message || String(err)}`);
      }
    }
    if (bottleneckStageModified) {
      try {
        setBottleneckStageInternal(preRunBottleneckStage);
      } catch (err: any) {
        restorationErrors.push(`Category 5 (Bottleneck Stage): ${err?.message || String(err)}`);
      }
    }
    try {
      if (releaseLease) releaseLease();
      else controller.releaseRenderLease();
    } catch (err: any) {
      restorationErrors.push(`Render lease release error: ${err?.message || String(err)}`);
    }
    releaseDiagnosticExecutionLock('arc065');

    const passedCount = workingStages.filter((s) => s.status === 'PASS').length;
    const restorationStatus: 'PASS' | 'FAIL' = restorationErrors.length === 0 ? 'PASS' : 'FAIL';

    let overallStatus: DiagnosticReportStatus = 'FAIL';
    if (restorationStatus === 'FAIL' || unexpectedRunnerError !== null || passedCount === 0) {
      overallStatus = 'FAIL';
    } else if (passedCount === REACTOR_DIAGNOSTIC_STAGES.length && !configDriftDetected) {
      overallStatus = 'PASS';
    } else {
      overallStatus = 'PARTIAL';
    }

    if (restorationErrors.length > 0) lastError.value = `Restoration failed: ${restorationErrors.join('; ')}`;
    else if (unexpectedRunnerError) lastError.value = unexpectedRunnerError;
    else if (!baselineRuntimeAvailable && baselineFailureReason) lastError.value = baselineFailureReason;
    else {
      const failedStage = workingStages.find((s) => s.status === 'FAIL' || s.status === 'CONFIG_DRIFT');
      lastError.value = failedStage?.failureReason ?? null;
    }

    const audit = (typeof window !== 'undefined' ? (window as any).__reactorGpuAudit : undefined) as ReactorGpuAuditBridge | undefined;
    const caps = audit?.capabilities;
    const buildMeta = getRuntimeBuildMetadata();

    lastReport.value = {
      reportId: `arc065-${Date.now()}`,
      generatedAtIso: new Date().toISOString(),
      totalDurationMs: Math.round(performance.now() - suiteStartedWall),
      overallStatus,
      configDriftDetected,
      baselineRuntimeAvailable,
      baselineFailureReason,
      restorationStatus,
      restorationErrors,
      warnings,
      buildMeta: { version: buildMeta.version, commit: buildMeta.commit, commitSource: buildMeta.commitSource },
      gpuInfo: {
        vendor: audit?.vendor || caps?.vendor || 'N/A',
        renderer: audit?.renderer || caps?.rendererName || 'N/A',
        webglVersion: caps ? (caps.isWebGL2 ? 'WebGL 2.0' : 'WebGL 1.0') : 'N/A',
        isSoftwareGl: Boolean(caps?.isSoftwareGl),
        supportsHalfFloatColorBuffer: Boolean(caps?.supportsHalfFloatColorBuffer),
        maxSamples: Number(caps?.maxSamples ?? 0),
        maxAnisotropy: Number(caps?.maxAnisotropy ?? 0),
        maxTextureSize: Number(caps?.maxTextureSize ?? 0),
      },
      baselineConfig,
      stages: [...workingStages],
    };

    progressPercent.value = 100;
    currentStageLabel.value = `Completed (${overallStatus})`;
    isRunning.value = false;
  }

  return lastReport.value;
}

export function downloadLastReactorDiagnosticsReport(): string | null {
  if (!lastReport.value) return null;
  return downloadReactorDiagnosticsHtmlReport(lastReport.value);
}

export function resetReactorDiagnosticsRunnerState(): void {
  if (isRunning.value) return;
  currentStageIndex.value = 0;
  currentStageId.value = null;
  currentStageLabel.value = 'Idle';
  progressPercent.value = 0;
  stageResults.value = createInitialStageResults();
  lastReport.value = null;
  lastError.value = null;
}

export function useReactorDiagnosticsRunner() {
  return {
    isRunning: readonly(isRunning), currentStageIndex: readonly(currentStageIndex),
    totalStages: readonly(totalStages), currentStageId: readonly(currentStageId),
    currentStageLabel: readonly(currentStageLabel), progressPercent: readonly(progressPercent),
    stageResults: readonly(stageResults), lastReport: readonly(lastReport), lastError: readonly(lastError),
    runReactorDiagnostics, downloadLastReactorDiagnosticsReport, resetReactorDiagnosticsRunnerState,
  };
}
