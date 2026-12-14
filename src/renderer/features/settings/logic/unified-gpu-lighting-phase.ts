import {
  GRAPHICS_PRESETS,
  cloneGraphicsConfig,
  isValidGraphicsPreset,
  type GraphicsConfig,
} from './graphics-presets';
import { LIGHTING_STAGE_DEFS, waitAbortableMs } from './unified-gpu-diagnostics-phases';
import {
  captureCurrentGraphicsSnapshot,
  type GraphicsStoreSnapshotSource,
} from '../../../components/reactor/modules/reactor-diagnostics-runtime';
import {
  DiagnosticAbortError,
  getReactorCompletedFrameCount,
  waitForCompletedReactorFrames,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { isValidReportPngDataUri } from '../../../../shared/diagnostics/unified-gpu-report-validator';
import type {
  CapturedGraphicsConfigSnapshot,
  ReactorGpuAuditBridge,
  ReactorValidationCapturePort,
  Stage1CapturedFrameSnapshot,
  Stage1ManualOverrideSnapshot,
} from '../../../components/reactor/modules/reactor-diagnostics-types';
import type {
  UnifiedLightingStageResult,
  UnifiedPresetId,
  UserDiagnosticStateSnapshot,
} from './unified-gpu-diagnostics.types';

export const EXPECTED_STAGE1_PBR_MATERIAL_NAMES = [
  'anodizedBlack',
  'brushedTitanium',
  'darkCeramic',
  'darkCarbon',
  'copperWinding',
  'heatTintedMetal',
  'opticGlass',
] as const;

export interface LightingValidationTarget {
  presetId: UnifiedPresetId;
  config: GraphicsConfig;
}

export function resolveLightingValidationTarget(
  snapshot: Pick<UserDiagnosticStateSnapshot, 'graphicsPreset' | 'graphicsConfig'>,
  lightingPreset?: UnifiedPresetId | null
): LightingValidationTarget {
  if (isValidGraphicsPreset(lightingPreset)) {
    return {
      presetId: lightingPreset,
      config: cloneGraphicsConfig(GRAPHICS_PRESETS[lightingPreset]),
    };
  }
  return {
    presetId: snapshot.graphicsPreset,
    config: cloneGraphicsConfig(snapshot.graphicsConfig),
  };
}

export interface LightingValidationPhaseResult {
  baselineValid: boolean;
  baselineFailureReason: string | null;
  configDriftDetected: boolean;
  resolvedPreset: UnifiedPresetId;
}

function markRemainingLightingStagesSkipped(
  stages: UnifiedLightingStageResult[],
  fromIndex: number,
  reason: string
): void {
  for (let j = fromIndex; j < stages.length; j++) {
    stages[j] = { ...stages[j], status: 'SKIPPED', reason, screenshotDataUrl: null };
  }
}

function validateStagePbrMaterials(captured: Stage1CapturedFrameSnapshot): {
  ok: boolean;
  reason: string | null;
} {
  const entries = captured.sceneStats?.pbrAudit;
  if (!Array.isArray(entries) || entries.length !== EXPECTED_STAGE1_PBR_MATERIAL_NAMES.length) {
    return {
      ok: false,
      reason: `Ожидалось 7 PBR-материалов, получено ${Array.isArray(entries) ? entries.length : 0}`,
    };
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const expectedName of EXPECTED_STAGE1_PBR_MATERIAL_NAMES) {
    const entry = byName.get(expectedName);
    if (
      !entry ||
      typeof entry.metalness !== 'number' || !Number.isFinite(entry.metalness) ||
      typeof entry.roughness !== 'number' || !Number.isFinite(entry.roughness) ||
      typeof entry.envMapIntensity !== 'number' || !Number.isFinite(entry.envMapIntensity)
    ) {
      return { ok: false, reason: `Отсутствует или некорректен PBR-материал '${expectedName}'` };
    }
  }
  return { ok: true, reason: null };
}

function validateStageLightingInvariants(
  stageId: UnifiedLightingStageResult['stageId'],
  captured: Stage1CapturedFrameSnapshot
): { ok: boolean; reason: string | null } {
  const lights = captured.sceneStats?.lights;
  if (!lights) return { ok: false, reason: 'Отсутствует статистика источников света сцены' };
  const hasDirectNeutralLights = lights.directionalActive + lights.hemisphereActive + lights.spotActive > 0;
  const bloomMuted = captured.bloomPassEnabled === false && captured.bloomPassStrength === 0;

  if (stageId === 'neutral-combined') {
    if (!bloomMuted) return { ok: false, reason: 'neutral-combined: Bloom должен быть отключён (strength=0)' };
    if (lights.pointActive !== 0) return { ok: false, reason: `neutral-combined: активные PointLight (${lights.pointActive}) должны быть 0` };
    if (captured.sceneStats.hasSceneEnvironment !== true) return { ok: false, reason: 'neutral-combined: отсутствует PMREM scene.environment' };
    if (!hasDirectNeutralLights) return { ok: false, reason: 'neutral-combined: отсутствуют активные прямые нейтральные источники' };
  } else if (stageId === 'neutral-direct-only') {
    if (!bloomMuted) return { ok: false, reason: 'neutral-direct-only: Bloom должен быть отключён (strength=0)' };
    if (lights.pointActive !== 0) return { ok: false, reason: `neutral-direct-only: активные PointLight (${lights.pointActive}) должны быть 0` };
    if (captured.sceneStats.hasSceneEnvironment !== false) return { ok: false, reason: 'neutral-direct-only: scene.environment должен быть отключён (null)' };
    if (!hasDirectNeutralLights) return { ok: false, reason: 'neutral-direct-only: отсутствуют активные прямые нейтральные источники' };
  } else if (stageId === 'pmrem-only') {
    if (!bloomMuted) return { ok: false, reason: 'pmrem-only: Bloom должен быть отключён (strength=0)' };
    if (captured.sceneStats.hasSceneEnvironment !== true) return { ok: false, reason: 'pmrem-only: отсутствует PMREM scene.environment' };
    const totalActiveLights =
      lights.directionalActive + lights.hemisphereActive + lights.spotActive + lights.pointActive + lights.rectAreaActive;
    if (totalActiveLights !== 0) {
      return { ok: false, reason: `pmrem-only: все прямые и локальные источники должны быть 0 (активно: ${totalActiveLights})` };
    }
  }
  return { ok: true, reason: null };
}

export async function runLightingValidationPhase(params: {
  capturePort: ReactorValidationCapturePort;
  gpuBridge: ReactorGpuAuditBridge | null;
  storeSource: GraphicsStoreSnapshotSource;
  snapshot: UserDiagnosticStateSnapshot;
  lightingPreset?: UnifiedPresetId;
  lightingStages: UnifiedLightingStageResult[];
  lightingSettleFrames: number;
  pbrTimeoutMs: number;
  pbrPollIntervalMs: number;
  frameTimeoutMs: number;
  signal: AbortSignal;
  onProgress: (label: string, pct: number) => void;
  setActiveValidationSnapshot: (snap: Stage1ManualOverrideSnapshot | null) => void;
  warnings: string[];
}): Promise<LightingValidationPhaseResult> {
  const {
    capturePort, gpuBridge, storeSource, snapshot, lightingPreset, lightingStages,
    lightingSettleFrames, pbrTimeoutMs, pbrPollIntervalMs, frameTimeoutMs,
    signal, onProgress, setActiveValidationSnapshot, warnings,
  } = params;

  if (signal.aborted) throw new DiagnosticAbortError('Cancelled by user');

  const target = resolveLightingValidationTarget(snapshot, lightingPreset);
  capturePort.setTransientDiagnosticConfig(cloneGraphicsConfig(target.config));
  const expectedTargetTier = capturePort.getExpectedPbrTier(target.config.textureResolution);
  const waitTargetPbrStart = performance.now();
  while (
    capturePort.getActivePbrTier() !== expectedTargetTier &&
    performance.now() - waitTargetPbrStart < pbrTimeoutMs
  ) {
    await waitAbortableMs(pbrPollIntervalMs, signal);
  }

  const overrideToken = capturePort.enterValidationSession();
  setActiveValidationSnapshot(overrideToken);

  const requiredFrames = Math.max(1, lightingSettleFrames);
  await waitForCompletedReactorFrames(requiredFrames, { timeoutMs: frameTimeoutMs, signal });

  const baseline: CapturedGraphicsConfigSnapshot = captureCurrentGraphicsSnapshot(storeSource, gpuBridge);
  const baselineDims = baseline.runtimeParameters?.dimensions;
  const baselineValid = Boolean(
    gpuBridge !== null && baseline.runtimeConfigAvailable && baseline.fingerprint &&
      baselineDims && baselineDims.drawingBufferWidth > 0 && baselineDims.drawingBufferHeight > 0
  );

  if (!baselineValid || !baseline.fingerprint) {
    const reason =
      baseline.runtimeTelemetryError ||
      'Базовая runtime-телеметрия GPU или буфер отрисовки недоступны перед Stage 1';
    warnings.push(`Фаза 5 (Baseline): ${reason}`);
    markRemainingLightingStagesSkipped(lightingStages, 0, `Пропущено: базовая телеметрия недоступна (${reason})`);
    return {
      baselineValid: false,
      baselineFailureReason: reason,
      configDriftDetected: false,
      resolvedPreset: target.presetId,
    };
  }

  const baselineFingerprint = baseline.fingerprint;
  let configDriftDetected = false;

  for (let i = 0; i < LIGHTING_STAGE_DEFS.length; i++) {
    if (signal.aborted) throw new DiagnosticAbortError('Cancelled by user');
    const stDef = LIGHTING_STAGE_DEFS[i];
    const stStart = performance.now();
    const startFrames = getReactorCompletedFrameCount();
    onProgress(
      `Фаза 5 (${target.presetId}): ${stDef.labelRu} (${i + 1}/5)...`,
      60 + Math.round(((i + 1) / LIGHTING_STAGE_DEFS.length) * 30)
    );

    let checkpointAPassed = false;
    let checkpointBPassed = false;
    let checkpointCPassed = false;
    let stageDrift = false;
    let fingerprintMatch = true;

    const verifyCheckpoint = (label: string): { ok: boolean; reason: string | null } => {
      const snap = captureCurrentGraphicsSnapshot(storeSource, gpuBridge);
      if (!snap.runtimeConfigAvailable || !snap.fingerprint) {
        fingerprintMatch = false;
        return { ok: false, reason: `${label}: runtime-телеметрия недоступна (${snap.runtimeTelemetryError || 'unknown'})` };
      }
      if (snap.fingerprint !== baselineFingerprint) {
        stageDrift = true;
        configDriftDetected = true;
        fingerprintMatch = false;
        return { ok: false, reason: `${label}: обнаружен дрейф конфигурации от базового отпечатка (CONFIG_DRIFT)` };
      }
      return { ok: true, reason: null };
    };

    const failCurrentStageAndStop = (
      reason: string,
      captured: Stage1CapturedFrameSnapshot | null,
      framesDelta: number
    ) => {
      const validPng =
        captured?.screenshotDataUrl && isValidReportPngDataUri(captured.screenshotDataUrl)
          ? captured.screenshotDataUrl
          : null;
      lightingStages[i] = {
        stageId: stDef.stageId, index: stDef.index, labelRu: stDef.labelRu,
        diagnosticMode: stDef.diagnosticMode, grayscaleEnabled: stDef.grayscaleEnabled,
        status: 'FAIL', reason, checkpointAPassed, checkpointBPassed, checkpointCPassed,
        configDriftDetected: stageDrift, baselineFingerprintMatch: fingerprintMatch,
        completedFramesDelta: framesDelta, durationMs: Math.max(0, Math.round(performance.now() - stStart)),
        bloomPassEnabled: captured ? captured.bloomPassEnabled : null,
        bloomPassStrength: captured ? captured.bloomPassStrength : null,
        hasSceneEnvironment: captured ? captured.sceneStats.hasSceneEnvironment : null,
        drawingBufferWidth: captured ? captured.canvasInfo.drawingBufferWidth : null,
        drawingBufferHeight: captured ? captured.canvasInfo.drawingBufferHeight : null,
        sceneCalls: captured ? captured.sceneStats.rendererRender.sceneCalls : null,
        sceneTriangles: captured ? captured.sceneStats.rendererRender.sceneTriangles : null,
        composerTotalCalls: captured ? captured.sceneStats.rendererRender.composerTotalCalls : null,
        activeDirectionalLights: captured ? captured.sceneStats.lights.directionalActive : null,
        activeHemisphereLights: captured ? captured.sceneStats.lights.hemisphereActive : null,
        activeSpotLights: captured ? captured.sceneStats.lights.spotActive : null,
        activePointLights: captured ? captured.sceneStats.lights.pointActive : null,
        activePbrTier: captured ? captured.sceneStats.textureStats.activeTier : null,
        pbrAudit: captured ? captured.sceneStats.pbrAudit ?? [] : [],
        screenshotDataUrl: checkpointCPassed ? validPng : null,
      };
      warnings.push(`Stage ${stDef.index} (${stDef.stageId}) FAIL: ${reason}`);
      markRemainingLightingStagesSkipped(
        lightingStages,
        i + 1,
        `Пропущено после ошибки на этапе ${stDef.index} (${stDef.stageId})`
      );
    };

    const cpA = verifyCheckpoint('Checkpoint A');
    if (!cpA.ok) {
      failCurrentStageAndStop(cpA.reason!, null, 0);
      break;
    }
    checkpointAPassed = true;

    capturePort.applyValidationStageMode(stDef.diagnosticMode, stDef.grayscaleEnabled);

    try {
      await waitForCompletedReactorFrames(requiredFrames, { timeoutMs: frameTimeoutMs, signal });
    } catch (err: any) {
      if (err instanceof DiagnosticAbortError || err?.name === 'DiagnosticAbortError') throw err;
      const delta = Math.max(0, getReactorCompletedFrameCount() - startFrames);
      failCurrentStageAndStop(err?.message || 'Таймаут ожидания завершённых кадров Реактора', null, delta);
      break;
    }
    const completedFramesDelta = Math.max(0, getReactorCompletedFrameCount() - startFrames);

    const cpB = verifyCheckpoint('Checkpoint B');
    if (!cpB.ok) {
      failCurrentStageAndStop(cpB.reason!, null, completedFramesDelta);
      break;
    }
    checkpointBPassed = true;

    const captured = capturePort.captureValidationSnapshot();

    const cpC = verifyCheckpoint('Checkpoint C');
    if (!cpC.ok) {
      failCurrentStageAndStop(cpC.reason!, captured, completedFramesDelta);
      break;
    }

    const webglAvailable = gpuBridge?.getWebglState() === 'available';
    const dimsOk = captured.canvasInfo.drawingBufferWidth > 0 && captured.canvasInfo.drawingBufferHeight > 0;
    const pngOk = Boolean(captured.ok && captured.screenshotDataUrl && isValidReportPngDataUri(captured.screenshotDataUrl));
    const pbrCheck = validateStagePbrMaterials(captured);
    const lightingCheck = validateStageLightingInvariants(stDef.stageId, captured);

    if (!webglAvailable || !dimsOk || !pngOk || !pbrCheck.ok || !lightingCheck.ok) {
      const failReason = !webglAvailable
        ? 'Checkpoint C: WebGL контекст потерян или недоступен'
        : !dimsOk
          ? 'Checkpoint C: нулевые размеры drawingBuffer'
          : !pngOk
            ? captured.failureReason || 'Checkpoint C: невалидный PNG снимок (сигнатура или IHDR)'
            : !pbrCheck.ok
              ? `Checkpoint C: ${pbrCheck.reason}`
              : `Checkpoint C: ${lightingCheck.reason}`;
      failCurrentStageAndStop(failReason, captured, completedFramesDelta);
      break;
    }

    checkpointCPassed = true;
    lightingStages[i] = {
      stageId: stDef.stageId, index: stDef.index, labelRu: stDef.labelRu,
      diagnosticMode: stDef.diagnosticMode, grayscaleEnabled: stDef.grayscaleEnabled,
      status: 'PASS', reason: null,
      checkpointAPassed: true, checkpointBPassed: true, checkpointCPassed: true,
      configDriftDetected: false, baselineFingerprintMatch: true,
      completedFramesDelta, durationMs: Math.max(0, Math.round(performance.now() - stStart)),
      bloomPassEnabled: captured.bloomPassEnabled, bloomPassStrength: captured.bloomPassStrength,
      hasSceneEnvironment: captured.sceneStats.hasSceneEnvironment,
      drawingBufferWidth: captured.canvasInfo.drawingBufferWidth,
      drawingBufferHeight: captured.canvasInfo.drawingBufferHeight,
      sceneCalls: captured.sceneStats.rendererRender.sceneCalls,
      sceneTriangles: captured.sceneStats.rendererRender.sceneTriangles,
      composerTotalCalls: captured.sceneStats.rendererRender.composerTotalCalls,
      activeDirectionalLights: captured.sceneStats.lights.directionalActive,
      activeHemisphereLights: captured.sceneStats.lights.hemisphereActive,
      activeSpotLights: captured.sceneStats.lights.spotActive,
      activePointLights: captured.sceneStats.lights.pointActive,
      activePbrTier: captured.sceneStats.textureStats.activeTier,
      pbrAudit: captured.sceneStats.pbrAudit ?? [],
      screenshotDataUrl: captured.screenshotDataUrl,
    };
  }

  return {
    baselineValid: true,
    baselineFailureReason: null,
    configDriftDetected,
    resolvedPreset: target.presetId,
  };
}
