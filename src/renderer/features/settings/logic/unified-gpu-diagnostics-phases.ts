import * as THREE from 'three';
import {
  GRAPHICS_PRESET_ORDER,
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_META,
  cloneGraphicsConfig,
} from './graphics-presets';
import {
  registerBottleneckRawSampleListener,
  type RawBottleneckFrameSample,
} from '../composables/useRenderBottleneckDiag';
import {
  DiagnosticAbortError,
  getReactorCompletedFrameCount,
  waitForCompletedReactorFrames,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { sanitizeConfigForCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import { resolveEffectiveFxaa } from '../../../components/reactor/modules/reactor-postfx-shaders';
import type {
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

/**
 * AbortSignal-aware timer wait that rejects immediately with `DiagnosticAbortError`
 * when `signal` is or becomes aborted, cleaning up its timer and listener on every exit path.
 */
export function waitAbortableMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DiagnosticAbortError('Diagnostic timer wait aborted'));
  }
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
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timerId = setTimeout(() => {
      if (settled) return;
      cleanup();
      resolve();
    }, duration);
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
      avgFps: null, minFps: null, avgFrameTimeMs: null, p95FrameTimeMs: null,
      threeUpdateTimeMs: null, drawCalls: null, particleCount: null,
      sampleCount: 0, renderedFrameDelta: 0, cpuLoadPercent: null, gpuLoadPercent: null,
      effectiveRenderScale: null, effectiveMsaaSamples: null, effectiveFxaaEnabled: null,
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
    stageId: s.stageId,
    index: s.index,
    labelRu: s.labelRu,
    diagnosticMode: s.diagnosticMode,
    grayscaleEnabled: s.grayscaleEnabled,
    status: 'SKIPPED',
    reason: 'Не выполнялось',
    checkpointAPassed: false,
    checkpointBPassed: false,
    checkpointCPassed: false,
    configDriftDetected: false,
    baselineFingerprintMatch: false,
    completedFramesDelta: 0,
    durationMs: 0,
    bloomPassEnabled: null,
    bloomPassStrength: null,
    hasSceneEnvironment: null,
    drawingBufferWidth: null,
    drawingBufferHeight: null,
    sceneCalls: null,
    sceneTriangles: null,
    composerTotalCalls: null,
    activeDirectionalLights: null,
    activeHemisphereLights: null,
    activeSpotLights: null,
    activePointLights: null,
    activePbrTier: null,
    pbrAudit: [],
    screenshotDataUrl: null,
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
    capturePort,
    gpuBridge,
    presetBenchmarks,
    aaVerifications,
    presetPostPbrFrames,
    presetStabilizationMs,
    presetMeasurementMs,
    pbrTimeoutMs,
    pbrPollIntervalMs,
    frameTimeoutMs,
    signal,
    onProgress,
    setActiveRawListenerCleanup,
  } = params;
  const caps = gpuBridge.capabilities;

  for (let i = 0; i < GRAPHICS_PRESET_ORDER.length; i++) {
    if (signal.aborted) {
      throw new DiagnosticAbortError('Cancelled by user');
    }
    const presetId = GRAPHICS_PRESET_ORDER[i];
    onProgress(
      `Фаза 3: Профиль ${GRAPHICS_PRESET_META[presetId].titleRu} (${i + 1}/5)...`,
      20 + Math.round(((i + 1) / GRAPHICS_PRESET_ORDER.length) * 35)
    );

    // 1. Apply the transient diagnostic GraphicsConfig
    const rawPresetCfg = cloneGraphicsConfig(GRAPHICS_PRESETS[presetId]);
    capturePort.setTransientDiagnosticConfig(rawPresetCfg);

    // 2. Wait up to pbrTimeoutMs (default 15000 ms) for expected PBR tier
    const expectedTier = capturePort.getExpectedPbrTier(rawPresetCfg.textureResolution);
    const waitPbrStart = performance.now();
    while (
      capturePort.getActivePbrTier() !== expectedTier &&
      performance.now() - waitPbrStart < pbrTimeoutMs
    ) {
      await waitAbortableMs(pbrPollIntervalMs, signal);
    }

    // 3. Record READY or TIMEOUT and actual wait duration
    const textureWaitMs = Math.max(0, Math.round(performance.now() - waitPbrStart));
    const activeTier = capturePort.getActivePbrTier();
    const pbrReady = activeTier === expectedTier;

    // 4. Wait for 2 newly completed Reactor frames
    await waitForCompletedReactorFrames(presetPostPbrFrames, {
      timeoutMs: frameTimeoutMs,
      signal,
    });

    // 5. Wait 650 ms for stabilization
    await waitAbortableMs(presetStabilizationMs, signal);

    // 6. Measure telemetry for exactly 2200 ms
    const startFrames = getReactorCompletedFrameCount();
    const samples: RawBottleneckFrameSample[] = [];
    const cleanup = registerBottleneckRawSampleListener((s) => samples.push(s));
    setActiveRawListenerCleanup(cleanup);
    try {
      await waitAbortableMs(presetMeasurementMs, signal);
    } finally {
      cleanup();
      setActiveRawListenerCleanup(null);
    }
    const renderedFrameDelta = Math.max(0, getReactorCompletedFrameCount() - startFrames);

    // 7. Capture actual effective GraphicsConfig and live AA state
    const expectedSanitized = sanitizeConfigForCapabilities(rawPresetCfg, caps);
    const runtimeEff = capturePort.getEffectiveGraphicsConfig();
    const expectedFxaa = resolveEffectiveFxaa(expectedSanitized.fxaaEnabled, expectedSanitized.msaaSamples);
    const expectedHalfFloat =
      expectedSanitized.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer;
    const expectedTexType = expectedHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const liveAa = capturePort.getAntialiasingState();

    // 8. Validate ARC-067 / ARC-098 AA invariants (supports both Single-Resolve MSAA and legacy dual-MSAA composer)
    const invariantsPassed = evaluateAntialiasingInvariants(
      liveAa,
      expectedSanitized.msaaSamples,
      expectedTexType,
      expectedFxaa,
      runtimeEff.msaaSamples
    );

    const hardwareClampedMsaa = expectedSanitized.msaaSamples < rawPresetCfg.msaaSamples;
    const zeroMsaaAndFxaaDisabled = expectedSanitized.msaaSamples === 0 && !expectedFxaa;
    const aaStatus: UnifiedDiagnosticItemStatus = !invariantsPassed
      ? 'FAIL'
      : hardwareClampedMsaa || zeroMsaaAndFxaaDisabled
        ? 'WARN'
        : 'PASS';

    aaVerifications[i] = {
      presetId,
      labelRu: GRAPHICS_PRESET_META[presetId].titleRu,
      status: aaStatus,
      reason: !invariantsPassed
        ? 'Расхождение live PostFX RT1/RT2 состояния с ARC-067'
        : hardwareClampedMsaa
          ? `Аппаратный зажим MSAA (${rawPresetCfg.msaaSamples}x -> ${expectedSanitized.msaaSamples}x)`
          : zeroMsaaAndFxaaDisabled
            ? 'MSAA 0x и FXAA отключён'
            : null,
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
      hardwareClampedMsaa,
      zeroMsaaAndFxaaDisabled,
      invariantsPassed,
    };

    const n = samples.length;
    const avgFps = n > 0 ? Math.round(samples.reduce((a, b) => a + b.fps, 0) / n) : null;
    const minFps = n > 0 ? Math.round(Math.min(...samples.map((s) => s.fps))) : null;
    const avgFrameTimeMs =
      n > 0 ? Number((samples.reduce((a, b) => a + b.frameTime, 0) / n).toFixed(1)) : null;
    const sortedMs = n > 0 ? [...samples.map((s) => s.frameTime)].sort((a, b) => a - b) : null;
    const p95FrameTimeMs =
      sortedMs && sortedMs.length > 0
        ? Number(sortedMs[Math.min(sortedMs.length - 1, Math.floor(sortedMs.length * 0.95))].toFixed(1))
        : null;
    const threeUpdateTimeMs =
      n > 0 ? Number((samples.reduce((a, b) => a + b.threeUpdateTime, 0) / n).toFixed(1)) : null;
    const drawCalls = n > 0 ? Math.round(samples[n - 1].drawCalls) : null;
    const particleCount = n > 0 ? Math.round(samples[n - 1].particleCount) : null;
    const validCpu = samples.map((s) => s.cpuLoad).filter((v): v is number => v !== null);
    const validGpu = samples.map((s) => s.gpuLoad).filter((v): v is number => v !== null);
    const cpuLoadPercent =
      validCpu.length > 0 ? Math.round(validCpu.reduce((a, b) => a + b, 0) / validCpu.length) : null;
    const gpuLoadPercent =
      validGpu.length > 0 ? Math.round(validGpu.reduce((a, b) => a + b, 0) / validGpu.length) : null;

    const benchStatus: UnifiedDiagnosticItemStatus = !invariantsPassed
      ? 'FAIL'
      : !pbrReady || n === 0 || renderedFrameDelta === 0
        ? 'WARN'
        : 'PASS';

    const benchReason = !invariantsPassed
      ? 'Ошибка PostFX AA инвариантов'
      : !pbrReady
        ? `Таймаут PBR тира (${activeTier} != ${expectedTier})`
        : n === 0 || renderedFrameDelta === 0
          ? 'Нет валидных сэмплов телеметрии за окно измерения'
          : null;

    presetBenchmarks[i] = {
      presetId,
      labelRu: GRAPHICS_PRESET_META[presetId].titleRu,
      status: benchStatus,
      reason: benchReason,
      textureReadiness: pbrReady ? 'READY' : 'TIMEOUT',
      requestedTextureResolution: rawPresetCfg.textureResolution,
      expectedPbrTier: expectedTier,
      activePbrTier: activeTier,
      textureWaitMs,
      avgFps,
      minFps,
      avgFrameTimeMs,
      p95FrameTimeMs,
      threeUpdateTimeMs,
      drawCalls,
      particleCount,
      sampleCount: n,
      renderedFrameDelta,
      cpuLoadPercent,
      gpuLoadPercent,
      effectiveRenderScale: runtimeEff.renderScale,
      effectiveMsaaSamples: liveAa.singleResolveMsaa === true ? (liveAa.sceneTargetSamples ?? 0) : liveAa.renderTarget1Samples,
      effectiveFxaaEnabled: liveAa.fxaaPassEnabled,
      effectiveColorBufferPrecision: expectedHalfFloat ? 'halfFloat' : 'unsignedByte',
      liveAaState: liveAa,
    };
  }
}
