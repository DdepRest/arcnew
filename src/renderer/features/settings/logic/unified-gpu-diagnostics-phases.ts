import * as THREE from 'three';
import {
  GRAPHICS_PRESET_ORDER,
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_META,
  cloneGraphicsConfig,
} from './graphics-presets';
import {
  DiagnosticAbortError,
  getReactorCompletedFrameCount,
  waitForCompletedReactorFrames,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { sanitizeConfigForCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import { resolveEffectiveFxaa } from '../../../components/reactor/modules/reactor-postfx-shaders';
import { nearestRankPercentile } from '../../../components/reactor/modules/reactor-runtime-profiler-metrics';
import type {
  DiagnosticFrameSampleEvent,
  ReactorValidationCapturePort,
  ReactorGpuAuditBridge,
  Stage1DiagnosticMode,
} from '../../../components/reactor/modules/reactor-diagnostics-types';
import type {
  UnifiedAaVerificationResult,
  UnifiedDiagnosticItemStatus,
  UnifiedDiagnosticPhaseId,
  UnifiedLightingStageId,
  UnifiedLightingStageResult,
  UnifiedPresetBenchmarkResult,
} from './unified-gpu-diagnostics.types';

export const PHASE_DEFS: Array<{ id: UnifiedDiagnosticPhaseId; index: number; titleRu: string }> = [
  { id: 'phase-1-preflight', index: 1, titleRu: 'Фаза 1 · Preflight среды и окружения' },
  { id: 'phase-2-gpu-capabilities', index: 2, titleRu: 'Фаза 2 · WebGL2 & GPU Capabilities' },
  { id: 'phase-3-preset-benchmarks', index: 3, titleRu: 'Фаза 3 · Бенчмарк 5 профилей графики' },
  { id: 'phase-4-aa-verification', index: 4, titleRu: 'Фаза 4 · Верификация PostFX MSAA / FXAA' },
  { id: 'phase-5-lighting-validation', index: 5, titleRu: 'Фаза 5 · Изоляция света и PBR материалов (ARC-065)' },
  { id: 'phase-6-restoration', index: 6, titleRu: 'Фаза 6 · Транзакционное восстановление состояния' },
];

export const LIGHTING_STAGE_DEFS: Array<{
  stageId: UnifiedLightingStageId;
  index: number;
  labelRu: string;
  diagnosticMode: Stage1DiagnosticMode;
  grayscaleEnabled: boolean;
}> = [
  { stageId: 'production', index: 1, labelRu: 'Stage 1 · Production Baseline', diagnosticMode: 'production', grayscaleEnabled: false },
  { stageId: 'neutral-combined', index: 2, labelRu: 'Stage 2 · Neutral Combined (Direct + PMREM)', diagnosticMode: 'neutral-combined', grayscaleEnabled: false },
  { stageId: 'neutral-direct-only', index: 3, labelRu: 'Stage 3 · Neutral Direct Lights Only', diagnosticMode: 'neutral-direct-only', grayscaleEnabled: false },
  { stageId: 'pmrem-only', index: 4, labelRu: 'Stage 4 · Studio PMREM Only', diagnosticMode: 'pmrem-only', grayscaleEnabled: false },
  { stageId: 'production-grayscale', index: 5, labelRu: 'Stage 5 · Production Grayscale Albedo', diagnosticMode: 'production', grayscaleEnabled: true },
];

export function waitAbortableMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DiagnosticAbortError('Diagnostic timer wait aborted'));
  const duration = Math.max(0, Number.isFinite(ms) ? ms : 0);
  return new Promise<void>((resolve, reject) => {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      cleanup();
      reject(new DiagnosticAbortError('Diagnostic timer wait aborted'));
    };
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (timerId !== null) { clearTimeout(timerId); timerId = null; }
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timerId = setTimeout(() => { if (!settled) { cleanup(); resolve(); } }, duration);
  });
}

export function createInitialPresetBenchmarks(): UnifiedPresetBenchmarkResult[] {
  return GRAPHICS_PRESET_ORDER.map((presetId) => {
    const cfg = GRAPHICS_PRESETS[presetId];
    return {
      presetId, labelRu: GRAPHICS_PRESET_META[presetId].titleRu,
      status: 'SKIPPED', reason: 'Не выполнялось', textureReadiness: 'SKIPPED',
      requestedTextureResolution: cfg.textureResolution,
      expectedPbrTier: cfg.textureResolution, activePbrTier: cfg.textureResolution, textureWaitMs: 0,
      avgFps: null, minFps: null, avgFrameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null,
      threeUpdateTimeMs: null, drawCalls: null, particleCount: null,
      sampleCount: 0, renderedFrameDelta: 0,
      allRawIntervalCount: 0, allLongStallCount: 0, hiddenIntervalCount: 0,
      droppedIntervalCount: 0, throttledIntervalCount: 0, rawFrameIntervalCount: 0, activeLongStallCount: 0,
      cpuLoadPercent: null, gpuLoadPercent: null,
      effectiveRenderScale: null, requestedMsaaSamples: cfg.msaaSamples,
      effectiveMsaaSamples: null, effectiveFxaaEnabled: null, fxaaFallbackActive: false,
      effectiveColorBufferPrecision: null, liveAaState: null,
    };
  });
}

export function evaluateAntialiasingInvariants(
  liveAa: {
    singleResolveMsaa?: boolean;
    sceneTargetSamples?: number;
    renderTarget1Samples: number;
    renderTarget2Samples: number;
    renderTarget1TextureType: number;
    renderTarget2TextureType: number;
    fxaaPassEnabled: boolean;
  },
  expectedMsaa: number,
  expectedTexType: number,
  expectedFxaa: boolean,
  runtimeEffectiveMsaa = expectedMsaa
): boolean {
  const msaaMatches = liveAa.singleResolveMsaa === true
    ? (liveAa.sceneTargetSamples ?? 0) === expectedMsaa && liveAa.renderTarget1Samples === 0 && liveAa.renderTarget2Samples === 0
    : liveAa.renderTarget1Samples === expectedMsaa && liveAa.renderTarget2Samples === expectedMsaa;
  return (
    runtimeEffectiveMsaa === expectedMsaa &&
    msaaMatches &&
    liveAa.renderTarget1TextureType === expectedTexType &&
    liveAa.renderTarget2TextureType === expectedTexType &&
    liveAa.fxaaPassEnabled === expectedFxaa
  );
}

export function createInitialAaVerifications(): UnifiedAaVerificationResult[] {
  return GRAPHICS_PRESET_ORDER.map((presetId) => {
    const cfg = GRAPHICS_PRESETS[presetId];
    return {
      presetId, labelRu: GRAPHICS_PRESET_META[presetId].titleRu, status: 'SKIPPED', reason: 'Не выполнялось',
      requestedColorBufferPrecision: cfg.colorBufferPrecision, effectiveColorBufferPrecision: cfg.colorBufferPrecision,
      expectedTextureType: THREE.HalfFloatType, renderTarget1TextureType: null, renderTarget2TextureType: null,
      requestedMsaaSamples: cfg.msaaSamples, expectedResolvedMsaa: cfg.msaaSamples, runtimeEffectiveMsaa: null,
      renderTarget1Samples: null, renderTarget2Samples: null, requestedFxaaEnabled: cfg.fxaaEnabled,
      expectedFxaaEnabled: cfg.fxaaEnabled, actualFxaaPassEnabled: null, hardwareClampedMsaa: false,
      zeroMsaaAndFxaaDisabled: false, invariantsPassed: false,
    };
  });
}

export function createInitialLightingStages(): UnifiedLightingStageResult[] {
  return LIGHTING_STAGE_DEFS.map((s) => ({
    stageId: s.stageId, index: s.index, labelRu: s.labelRu,
    diagnosticMode: s.diagnosticMode, grayscaleEnabled: s.grayscaleEnabled,
    status: 'SKIPPED', reason: 'Не выполнялось',
    checkpointAPassed: false, checkpointBPassed: false, checkpointCPassed: false,
    configDriftDetected: false, baselineFingerprintMatch: false,
    completedFramesDelta: 0, durationMs: 0,
    bloomPassEnabled: null, bloomPassStrength: null, hasSceneEnvironment: null,
    drawingBufferWidth: null, drawingBufferHeight: null,
    sceneCalls: null, sceneTriangles: null, composerTotalCalls: null,
    activeDirectionalLights: null, activeHemisphereLights: null, activeSpotLights: null, activePointLights: null,
    activePbrTier: null, pbrAudit: [], screenshotDataUrl: null,
  }));
}

export async function runPresetBenchmarksAndAaPhase(params: {
  capturePort: ReactorValidationCapturePort;
  gpuBridge: ReactorGpuAuditBridge;
  presetBenchmarks: UnifiedPresetBenchmarkResult[];
  aaVerifications: UnifiedAaVerificationResult[];
  presetPostPbrFrames: number;
  presetStabilizationMs: number;
  presetMeasurementMs: number;
  pbrTimeoutMs: number;
  pbrPollIntervalMs: number;
  frameTimeoutMs: number;
  signal: AbortSignal;
  onProgress: (label: string, pct: number) => void;
  setActiveRawListenerCleanup: (fn: (() => void) | null) => void;
}): Promise<void> {
  const {
    capturePort, gpuBridge, presetBenchmarks, aaVerifications,
    presetPostPbrFrames, presetStabilizationMs, presetMeasurementMs,
    pbrTimeoutMs, pbrPollIntervalMs, frameTimeoutMs, signal, onProgress, setActiveRawListenerCleanup,
  } = params;
  const caps = gpuBridge.capabilities;

  for (let i = 0; i < GRAPHICS_PRESET_ORDER.length; i++) {
    if (signal.aborted) throw new DiagnosticAbortError('Cancelled by user');
    const presetId = GRAPHICS_PRESET_ORDER[i];
    onProgress(
      `Фаза 3: Профиль ${GRAPHICS_PRESET_META[presetId].titleRu} (${i + 1}/5)...`,
      20 + Math.round(((i + 1) / GRAPHICS_PRESET_ORDER.length) * 35)
    );

    const rawPresetCfg = cloneGraphicsConfig(GRAPHICS_PRESETS[presetId]);
    capturePort.setTransientDiagnosticConfig(rawPresetCfg);

    const expectedTier = capturePort.getExpectedPbrTier(rawPresetCfg.textureResolution);
    const waitPbrStart = performance.now();
    while (capturePort.getActivePbrTier() !== expectedTier && performance.now() - waitPbrStart < pbrTimeoutMs) {
      await waitAbortableMs(pbrPollIntervalMs, signal);
    }

    const textureWaitMs = Math.max(0, Math.round(performance.now() - waitPbrStart));
    const activeTier = capturePort.getActivePbrTier();
    const pbrReady = activeTier === expectedTier;

    await waitForCompletedReactorFrames(presetPostPbrFrames, { timeoutMs: frameTimeoutMs, signal });
    await waitAbortableMs(presetStabilizationMs, signal);

    const startFrames = getReactorCompletedFrameCount();
    const startSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const events: DiagnosticFrameSampleEvent[] = [];
    const cleanup = capturePort.subscribeDiagnosticFrameSamples?.((s) => events.push(s)) ?? (() => {});
    setActiveRawListenerCleanup(cleanup);
    try {
      await waitAbortableMs(presetMeasurementMs, signal);
    } finally {
      cleanup();
      setActiveRawListenerCleanup(null);
    }
    const endSnap = gpuBridge.getRuntimeProfilerSnapshot?.() ?? null;
    const renderedFrameDelta = Math.max(0, getReactorCompletedFrameCount() - startFrames);

    const expectedSanitized = sanitizeConfigForCapabilities(rawPresetCfg, caps);
    const runtimeEff = capturePort.getEffectiveGraphicsConfig();
    const expectedFxaa = resolveEffectiveFxaa(expectedSanitized.fxaaEnabled, expectedSanitized.msaaSamples, rawPresetCfg.msaaSamples);
    const expectedHalfFloat = expectedSanitized.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer;
    const expectedTexType = expectedHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const liveAa = capturePort.getAntialiasingState();
    const invariantsPassed = evaluateAntialiasingInvariants(liveAa, expectedSanitized.msaaSamples, expectedTexType, expectedFxaa, runtimeEff.msaaSamples);

    const hardwareClampedMsaa = expectedSanitized.msaaSamples < rawPresetCfg.msaaSamples;
    const zeroMsaaAndFxaaDisabled = expectedSanitized.msaaSamples === 0 && !expectedFxaa;
    const aaStatus: UnifiedDiagnosticItemStatus = !invariantsPassed
      ? 'FAIL'
      : hardwareClampedMsaa || zeroMsaaAndFxaaDisabled ? 'WARN' : 'PASS';

    aaVerifications[i] = {
      presetId, labelRu: GRAPHICS_PRESET_META[presetId].titleRu, status: aaStatus,
      reason: !invariantsPassed
        ? 'Расхождение live PostFX RT1/RT2 состояния с ARC-067'
        : hardwareClampedMsaa ? `Аппаратный зажим MSAA (${rawPresetCfg.msaaSamples}x -> ${expectedSanitized.msaaSamples}x)`
        : zeroMsaaAndFxaaDisabled ? 'MSAA 0x и FXAA отключён' : null,
      requestedColorBufferPrecision: rawPresetCfg.colorBufferPrecision,
      effectiveColorBufferPrecision: expectedHalfFloat ? 'halfFloat' : 'unsignedByte',
      expectedTextureType: expectedTexType,
      renderTarget1TextureType: liveAa.renderTarget1TextureType,
      renderTarget2TextureType: liveAa.renderTarget2TextureType,
      requestedMsaaSamples: rawPresetCfg.msaaSamples,
      expectedResolvedMsaa: expectedSanitized.msaaSamples,
      runtimeEffectiveMsaa: runtimeEff.msaaSamples,
      renderTarget1Samples: liveAa.renderTarget1Samples,
      renderTarget2Samples: liveAa.renderTarget2Samples,
      requestedFxaaEnabled: rawPresetCfg.fxaaEnabled,
      expectedFxaaEnabled: expectedFxaa,
      actualFxaaPassEnabled: liveAa.fxaaPassEnabled,
      hardwareClampedMsaa, zeroMsaaAndFxaaDisabled, invariantsPassed,
    };

    const validSamples = events.filter((s) => s.isRenderSampleValid && s.rawFrameIntervalMs !== null && s.rawFrameIntervalMs > 0);
    const n = validSamples.length;
    const intervals = validSamples.map((s) => s.rawFrameIntervalMs as number);
    const avgFrameTimeMs = n > 0 ? Number((intervals.reduce((a, b) => a + b, 0) / n).toFixed(1)) : null;
    const avgFps = avgFrameTimeMs !== null && avgFrameTimeMs > 0 ? Math.round(1000 / avgFrameTimeMs) : null;
    const minFps = n > 0 ? Math.round(Math.min(...intervals.map((ms) => 1000 / ms))) : null;
    const sortedMs = [...intervals].sort((a, b) => a - b);
    const p95Raw = nearestRankPercentile(sortedMs, 0.95, 120);
    const p99Raw = nearestRankPercentile(sortedMs, 0.99, 300);
    const p95FrameTimeMs = p95Raw !== null ? Number(p95Raw.toFixed(1)) : null;
    const p99FrameTimeMs = p99Raw !== null ? Number(p99Raw.toFixed(1)) : null;

    const cpuTotals = validSamples
      .filter((s) => s.cpuUpdateMs !== null && s.cpuSubmitMs !== null)
      .map((s) => (s.cpuUpdateMs as number) + (s.cpuSubmitMs as number));
    const threeUpdateTimeMs = cpuTotals.length > 0 ? Number((cpuTotals.reduce((a, b) => a + b, 0) / cpuTotals.length).toFixed(1)) : null;
    const lastValid = n > 0 ? validSamples[n - 1] : null;
    const drawCalls = lastValid ? Math.round(lastValid.drawCalls) : null;
    const particleCount = lastValid && lastValid.particleCount !== null ? Math.round(lastValid.particleCount) : null;
    const validCpu = validSamples.map((s) => s.cpuLoadPercent).filter((v): v is number => v !== null && Number.isFinite(v));
    const validGpu = validSamples.map((s) => s.gpuLoadPercent).filter((v): v is number => v !== null && Number.isFinite(v));

    const hiddenEv = events.filter((s) => s.activeRenderExclusionReason === 'page_hidden').length;
    const droppedEv = events.filter((s) => s.activeRenderExclusionReason === 'scheduler_paused').length;
    const throttledEv = events.filter((s) => s.activeRenderExclusionReason === 'intentional_throttle').length;
    const activeLongEv = intervals.filter((ms) => ms > 500).length;
    const hasSnapDelta = Boolean(startSnap && endSnap && endSnap.allRawIntervalCount >= startSnap.allRawIntervalCount);
    const allRawIntervalCount = hasSnapDelta ? endSnap!.allRawIntervalCount - startSnap!.allRawIntervalCount : hiddenEv + droppedEv + throttledEv + n;
    const allLongStallCount = hasSnapDelta ? endSnap!.allLongStallCount - startSnap!.allLongStallCount : activeLongEv;

    const benchStatus: UnifiedDiagnosticItemStatus = !invariantsPassed
      ? 'FAIL'
      : !pbrReady || n === 0 || renderedFrameDelta === 0 ? 'WARN' : 'PASS';
    const benchReason = !invariantsPassed
      ? 'Ошибка PostFX AA инвариантов'
      : !pbrReady ? `Таймаут PBR тира (${activeTier} != ${expectedTier})`
      : n === 0 || renderedFrameDelta === 0 ? 'Нет валидных сэмплов телеметрии за окно измерения' : null;

    presetBenchmarks[i] = {
      presetId, labelRu: GRAPHICS_PRESET_META[presetId].titleRu,
      status: benchStatus, reason: benchReason,
      textureReadiness: pbrReady ? 'READY' : 'TIMEOUT',
      requestedTextureResolution: rawPresetCfg.textureResolution,
      expectedPbrTier: expectedTier, activePbrTier: activeTier, textureWaitMs,
      avgFps, minFps, avgFrameTimeMs, p95FrameTimeMs, p99FrameTimeMs,
      threeUpdateTimeMs, drawCalls, particleCount,
      sampleCount: n, renderedFrameDelta,
      allRawIntervalCount,
      allLongStallCount,
      hiddenIntervalCount: hasSnapDelta ? endSnap!.hiddenIntervalCount - startSnap!.hiddenIntervalCount : hiddenEv,
      droppedIntervalCount: hasSnapDelta ? endSnap!.droppedIntervalCount - startSnap!.droppedIntervalCount : droppedEv,
      throttledIntervalCount: hasSnapDelta ? endSnap!.throttledIntervalCount - startSnap!.throttledIntervalCount : throttledEv,
      rawFrameIntervalCount: hasSnapDelta ? endSnap!.rawFrameIntervalCount - startSnap!.rawFrameIntervalCount : n,
      activeLongStallCount: hasSnapDelta ? endSnap!.activeLongStallCount - startSnap!.activeLongStallCount : activeLongEv,
      cpuLoadPercent: validCpu.length > 0 ? Math.round(validCpu.reduce((a, b) => a + b, 0) / validCpu.length) : null,
      gpuLoadPercent: validGpu.length > 0 ? Math.round(validGpu.reduce((a, b) => a + b, 0) / validGpu.length) : null,
      effectiveRenderScale: runtimeEff.renderScale,
      requestedMsaaSamples: rawPresetCfg.msaaSamples,
      effectiveMsaaSamples: liveAa.singleResolveMsaa === true ? (liveAa.sceneTargetSamples ?? 0) : liveAa.renderTarget1Samples,
      effectiveFxaaEnabled: liveAa.fxaaPassEnabled,
      fxaaFallbackActive: expectedFxaa && !rawPresetCfg.fxaaEnabled,
      effectiveColorBufferPrecision: expectedHalfFloat ? 'halfFloat' : 'unsignedByte',
      liveAaState: liveAa,
    };
  }
}
