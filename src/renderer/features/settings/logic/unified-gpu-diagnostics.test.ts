import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import * as THREE from 'three';
import { GRAPHICS_PRESETS, cloneGraphicsConfig, type GraphicsConfig } from './graphics-presets';
import { createGraphicsQualityManager, type GraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import {
  recordDiagnosticFrameSample,
  registerBottleneckRawSampleListener,
  getRegisteredBottleneckRawSampleListenerCount,
  useRenderBottleneckDiag,
} from '../composables/useRenderBottleneckDiag';
import {
  tryAcquireDiagnosticExecutionLock,
  releaseDiagnosticExecutionLock,
  getDiagnosticLockOwner,
} from './diagnostic-execution-lock';
import { useSettingsStore } from '../stores/settings.store';
import {
  chooseAdvisoryRecommendedPreset,
  evaluateUnifiedDiagnosticStatusPrecedence,
} from './unified-gpu-diagnostics-report';
import {
  PHASE_DEFS,
  createInitialPresetBenchmarks,
  createInitialAaVerifications,
  createInitialLightingStages,
} from './unified-gpu-diagnostics-phases';
import {
  escapeHtml,
  isValidReportPngDataUri,
  prepareValidatedHtmlReportExport,
  sanitizeDiagnosticText,
  sanitizeReportFilename,
  UNIFIED_GPU_REPORT_TITLE,
  validateUnifiedGpuReportPayload,
} from '../../../../shared/diagnostics/unified-gpu-report-html';
import {
  registerReactorGpuAuditBridge,
  registerReactorValidationCapturePort,
  recordReactorCompletedFrame,
  resetReactorFrameCounterForTests,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { runUnifiedGpuDiagnostics } from '../composables/useUnifiedGpuDiagnostics';
import type {
  UnifiedDiagnosticPhaseResult,
  UnifiedRestorationStepResult,
  UnifiedWindowsGpuDiagnosticReport,
} from './unified-gpu-diagnostics.types';

const VALID_1X1_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createMockGpuCaps(): GpuCapabilities & {
  supportedMsaaTiersHalfFloat: number[];
  supportedMsaaTiersUnsignedByte: number[];
} {
  return {
    vendor: 'NVIDIA Corporation',
    rendererName: 'NVIDIA GeForce RTX 4080/PCIe/SSE2',
    isWebGL2: true,
    isSoftwareGl: false,
    maxTextureSize: 16384,
    maxAnisotropy: 16,
    maxSamples: 16,
    supportedMsaaTiersHalfFloat: [2, 4, 8, 16],
    supportedMsaaTiersUnsignedByte: [2, 4, 8, 16],
    supportsHalfFloatColorBuffer: true,
    supportsDisjointTimerQuery: true,
    supportsShadows: true,
  };
}

function createTestQualityManager(initialConfig: GraphicsConfig, capabilities = createMockGpuCaps()): GraphicsQualityManager {
  return createGraphicsQualityManager({
    renderer: {} as THREE.WebGLRenderer,
    scene: new THREE.Scene(),
    materials: { applyPbrBundle: vi.fn(), applyGraphicsConfig: vi.fn() } as any,
    lighting: { applyGraphicsConfig: vi.fn() } as any,
    postfx: { applyGraphicsConfig: vi.fn(), setAdaptiveOverrides: vi.fn() } as any,
    textureRegistry: {
      mapRequestedResolutionToTier: (res: number) => (res <= 512 ? 512 : res <= 1024 ? 1024 : 2048),
      requestTier: vi.fn(),
      updateFiltering: vi.fn(),
    } as any,
    studioEnv: { applyQuality: vi.fn(), getCurrentTexture: () => null, dispose: vi.fn() },
    initialConfig,
    capabilities,
  });
}

describe('ARC-068 Unified Windows GPU Validation & Exportable Diagnostics', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('arc065');
    resetReactorFrameCounterForTests();
  });

  it('Suite A: QualityManager transientDiagnosticConfig overrides Showcase and baseConfig and restores full snapshot', () => {
    const qm = createTestQualityManager(cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced));

    qm.setShowcaseOverride(true);
    expect(qm.getEffectiveConfig().msaaSamples).toBe(16);

    const snapBefore = qm.getQualityManagerSnapshot();
    expect(snapBefore.showcaseOverrideActive).toBe(true);

    qm.setTransientDiagnosticConfig(cloneGraphicsConfig(GRAPHICS_PRESETS.Eco));
    expect(qm.getTransientDiagnosticConfig()?.textureResolution).toBe(512);
    expect(qm.getEffectiveConfig().textureResolution).toBe(512);
    expect(qm.getEffectiveConfig().aoMode).toBe('off');

    const stepBefore = qm.getQualityManagerSnapshot().currentStep;
    qm.evaluateAdaptiveFrameSample({
      fps: 30,
      threeUpdateTimeMs: 25,
      nowMs: performance.now() + 5000,
      autoAdjustGraphics: true,
      isDiagnosticActive: false,
      isHighComputeLoad: false,
      isEcoIdleThrottled: false,
      expectedTargetFps: 60,
      intentionalThrottleReason: 'none',
    });
    expect(qm.getQualityManagerSnapshot().currentStep).toBe(stepBefore);

    qm.setTransientDiagnosticConfig(null);
    qm.restoreQualityManagerSnapshot({ ...snapBefore, currentStep: 2, lowFpsStreak: 3, highFpsStreak: 1, activeReason: 'test-step-2' });
    const restored = qm.getQualityManagerSnapshot();
    expect(restored.currentStep).toBe(2);
    expect(restored.lowFpsStreak).toBe(3);
    expect(restored.activeReason).toBe('test-step-2');
    expect(qm.getTransientDiagnosticConfig()).toBeNull();
  });

  it('Suite C: Raw telemetry listener receives raw null CPU/GPU loads and locks out persistent bottleneck mutation', () => {
    const diag = useRenderBottleneckDiag();
    diag.setDiagnosticStage(1);
    const initialStageSamples = diag.report.value.stages[1].samplesCount;

    expect(tryAcquireDiagnosticExecutionLock('unified-gpu-diag')).toBe(true);
    const received: Array<{ fps: number; cpuLoad: number | null; gpuLoad: number | null }> = [];
    const unsubscribe = registerBottleneckRawSampleListener((s) => {
      received.push({ fps: s.fps, cpuLoad: s.cpuLoad, gpuLoad: s.gpuLoad });
    });
    expect(getRegisteredBottleneckRawSampleListenerCount()).toBe(1);

    recordDiagnosticFrameSample({ fps: 60, frameTime: 16.6, threeUpdateTime: 2.1, drawCalls: 48, particleCount: 900 });

    unsubscribe();
    expect(getRegisteredBottleneckRawSampleListenerCount()).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0].cpuLoad).toBeNull();
    expect(received[0].gpuLoad).toBeNull();
    expect(diag.report.value.stages[1].samplesCount).toBe(initialStageSamples);
    releaseDiagnosticExecutionLock('unified-gpu-diag');
  });

  it('Suite D: Showcase pause token freezes countdown and emergency stop increments generation counter', () => {
    vi.useFakeTimers();
    try {
      const settingsStore = useSettingsStore();
      settingsStore.requestShowcaseStart();
      expect(settingsStore.showcaseActive).toBe(true);
      const startSec = settingsStore.showcaseRemainingSec;

      const releasePause = settingsStore.acquireShowcasePauseToken();
      expect(settingsStore.isShowcasePaused).toBe(true);
      vi.advanceTimersByTime(3000);
      expect(settingsStore.showcaseRemainingSec).toBe(startSec);

      tryAcquireDiagnosticExecutionLock('unified-gpu-diag');
      expect(settingsStore.requestShowcaseStop()).toBe(false);
      expect(settingsStore.showcaseActive).toBe(true);

      const gen0 = settingsStore.getShowcaseEmergencyStopGeneration();
      expect(settingsStore.requestShowcaseStop({ forceSystemStop: true })).toBe(true);
      expect(settingsStore.showcaseActive).toBe(false);
      expect(settingsStore.getShowcaseEmergencyStopGeneration()).toBe(gen0 + 1);

      releasePause();
      expect(settingsStore.isShowcasePaused).toBe(false);
    } finally {
      releaseDiagnosticExecutionLock('unified-gpu-diag');
      vi.useRealTimers();
    }
  });

  it('Suite E: 7-tier status precedence and advisory preset selection follow specification', () => {
    const basePhases: UnifiedDiagnosticPhaseResult[] = PHASE_DEFS.map((d) => ({
      id: d.id, index: d.index, titleRu: d.titleRu, status: 'PASS', summary: 'OK',
      failureReason: null, startedAtIso: new Date().toISOString(), completedAtIso: new Date().toISOString(), durationMs: 10,
    }));
    const benchmarks = createInitialPresetBenchmarks().map((b) => ({
      ...b, status: 'PASS' as const, textureReadiness: 'READY' as const, avgFps: 60, minFps: 55, avgFrameTimeMs: 16.6, p95FrameTimeMs: 18.0, sampleCount: 24,
    }));
    const aa = createInitialAaVerifications().map((a) => ({ ...a, status: 'PASS' as const, invariantsPassed: true }));
    const lighting = createInitialLightingStages().map((s) => ({ ...s, status: 'PASS' as const }));
    const rSteps: UnifiedRestorationStepResult[] = [{ stepId: 'R1', titleRu: 'R1', status: 'PASS', detail: 'OK', errors: [] }];

    expect(
      evaluateUnifiedDiagnosticStatusPrecedence({
        restorationStatus: 'PASS', restorationSteps: rSteps, hasTechnicalException: false, wasCancelledByUser: false,
        phases: basePhases, presetBenchmarks: benchmarks, aaVerifications: aa, lightingStages: lighting,
      })
    ).toEqual({ runState: 'completed', overallStatus: 'PASS' });

    expect(
      evaluateUnifiedDiagnosticStatusPrecedence({
        restorationStatus: 'PASS', restorationSteps: rSteps, hasTechnicalException: false, wasCancelledByUser: true,
        phases: basePhases, presetBenchmarks: benchmarks, aaVerifications: aa, lightingStages: lighting,
      })
    ).toEqual({ runState: 'cancelled', overallStatus: 'WARN' });

    expect(
      evaluateUnifiedDiagnosticStatusPrecedence({
        restorationStatus: 'FAIL',
        restorationSteps: [{ stepId: 'R1', titleRu: 'R1', status: 'FAIL', detail: 'Leak', errors: ['Leak'] }],
        hasTechnicalException: false, wasCancelledByUser: true,
        phases: basePhases, presetBenchmarks: benchmarks, aaVerifications: aa, lightingStages: lighting,
      })
    ).toEqual({ runState: 'cancelled', overallStatus: 'FAIL' });

    expect(chooseAdvisoryRecommendedPreset(benchmarks).recommendedPreset).toBe('Ultra');
  });

  it('Suite F: Main-process HTML validator enforces PNG magic bytes, sanitizes paths, and renders self-contained HTML', () => {
    expect(isValidReportPngDataUri(VALID_1X1_PNG_DATA_URI)).toBe(true);
    expect(isValidReportPngDataUri('data:image/png;base64,AAAA')).toBe(false);
    expect(isValidReportPngDataUri('javascript:alert(1)')).toBe(false);
    expect(sanitizeDiagnosticText('Error at C:\\Users\\Alice\\AppData\\Local\\ARC\\main.js')).toContain('[USER_PATH]');
    expect(sanitizeReportFilename('../../../etc/passwd')).toMatch(/^arc-gpu-validation-report-.*\.html$/);

    const phases: UnifiedDiagnosticPhaseResult[] = PHASE_DEFS.map((d) => ({
      id: d.id, index: d.index, titleRu: d.titleRu, status: 'PASS', summary: 'OK',
      failureReason: null, startedAtIso: new Date().toISOString(), completedAtIso: new Date().toISOString(), durationMs: 10,
    }));
    const rSteps: UnifiedRestorationStepResult[] = (['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'] as const).map((id) => ({
      stepId: id, titleRu: id, status: 'PASS', detail: 'OK', errors: [],
    }));
    const report: UnifiedWindowsGpuDiagnosticReport = {
      schemaVersion: 'arc-068-v1', reportId: 'arc068-test', generatedAtIso: new Date().toISOString(), totalDurationMs: 1200,
      runState: 'completed', overallStatus: 'PASS', restorationStatus: 'PASS', summaryRu: 'Проверка успешна',
      advisoryRecommendedPreset: 'Balanced', advisoryRecommendationReason: 'Консультативно Balanced',
      userSavedPreset: 'Balanced', userGraphicsModified: false,
      safetyOverride: { occurred: false, reason: null, initialEmergencyStopGeneration: 0, finalEmergencyStopGeneration: 0 },
      runtimeInfo: {
        appVersion: '1.0.0', buildCommit: 'abc1234', buildCommitSource: 'git', platform: 'win32', osRelease: '10.0.22631',
        arch: 'x64', electronVersion: '39.0.0', chromeVersion: '132.0.0', nodeVersion: '22.0.0',
        webglState: 'available', gpuAuditBridgeReady: true, validationPortReady: true, renderGateFramesVerified: true, completedFramesDelta: 4,
      },
      gpuCapabilities: createMockGpuCaps(),
      phases,
      presetBenchmarks: createInitialPresetBenchmarks(),
      aaVerifications: createInitialAaVerifications(),
      lightingStages: createInitialLightingStages().map((s) => ({ ...s, status: 'PASS', screenshotDataUrl: VALID_1X1_PNG_DATA_URI })),
      restorationSteps: rSteps,
      restorationErrors: [],
      warnings: [],
    };

    expect(validateUnifiedGpuReportPayload(report).valid).toBe(true);
    const prepared = prepareValidatedHtmlReportExport({ format: 'html', reportData: report, defaultFilename: 'arc-gpu-validation-report-test.html' });
    expect(prepared.valid).toBe(true);
    if (prepared.valid) {
      expect(prepared.html).toContain(escapeHtml(UNIFIED_GPU_REPORT_TITLE));
      expect(prepared.html).toContain('Content-Security-Policy');
      expect(prepared.html).toContain(VALID_1X1_PNG_DATA_URI);
      expect(prepared.html).toContain('P95 / P99');
      expect(prepared.html).toContain('N/A');
    }
  });

  it('Suite G: End-to-end orchestrator runs all 6 phases, preserves user settings, and passes payload validation', async () => {
    const caps = createMockGpuCaps();
    const qm = createTestQualityManager(cloneGraphicsConfig(GRAPHICS_PRESETS.HighFidelity), caps);
    const settingsStore = useSettingsStore();
    settingsStore.graphicsPreset = 'HighFidelity';
    settingsStore.graphicsConfig = cloneGraphicsConfig(GRAPHICS_PRESETS.HighFidelity);

    let activeTier: 512 | 1024 | 2048 = 1024;
    let gateCount = 0;
    let isolationActive = false;
    let currentStageMode: 'production' | 'neutral-combined' | 'neutral-direct-only' | 'pmrem-only' = 'production';
    let currentGrayscale = false;

    const bridgeToken = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(), getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1, getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({ drawingBufferWidth: 1920, drawingBufferHeight: 1080, canvasWidth: 1920, canvasHeight: 1080, bloomTargetWidth: 960, bloomTargetHeight: 540 }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 42, triangles: 16000, points: 500, lines: 0, frame: 100, geometries: 20, textures: 18 }),
    });

    const pbrMaterials = ['anodizedBlack', 'brushedTitanium', 'darkCeramic', 'darkCarbon', 'copperWinding', 'heatTintedMetal', 'opticGlass'].map((name) => ({
      name, metalness: 0.8, roughness: 0.3, envMapIntensity: 1.0, hasMap: true, mapColorSpace: 'srgb',
      hasNormalMap: true, hasRoughnessMap: true, roughnessColorSpace: 'Linear', hasAoMap: true,
    }));

    const portSampleListeners = new Set<(ev: any) => void>();
    const portToken = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => { gateCount++; return () => { gateCount = Math.max(0, gateCount - 1); }; },
      isValidationRenderGateActive: () => gateCount > 0,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => {
        qm.setTransientDiagnosticConfig(cfg);
        if (cfg) activeTier = cfg.textureResolution <= 512 ? 512 : cfg.textureResolution <= 1024 ? 1024 : 2048;
      },
      getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: (snap) => qm.restoreQualityManagerSnapshot(snap),
      getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(),
      getGpuCapabilities: () => caps,
      getAntialiasingState: () => {
        const eff = qm.getEffectiveConfig();
        const texType = eff.colorBufferPrecision === 'halfFloat' ? THREE.HalfFloatType : THREE.UnsignedByteType;
        return { renderTarget1Samples: eff.msaaSamples, renderTarget2Samples: eff.msaaSamples, renderTarget1TextureType: texType, renderTarget2TextureType: texType, fxaaPassEnabled: eff.fxaaEnabled };
      },
      getActivePbrTier: () => activeTier,
      getExpectedPbrTier: (res) => (res <= 512 ? 512 : res <= 1024 ? 1024 : 2048),
      enterValidationSession: () => {
        isolationActive = true;
        currentStageMode = 'production';
        currentGrayscale = false;
        return { activeView: 'default', bloomOverride: null, neutralStudioEnabled: false, swatchesVisible: false, diagnosticMode: 'production', grayscaleEnabled: false };
      },
      applyValidationStageMode: (mode, grayscale) => {
        currentStageMode = mode;
        currentGrayscale = grayscale;
      },
      captureValidationSnapshot: () => ({
        ok: true, screenshotDataUrl: VALID_1X1_PNG_DATA_URI, failureReason: null, diagnosticMode: currentStageMode,
        grayscaleEnabled: currentGrayscale,
        bloomPassEnabled: currentStageMode === 'production',
        bloomPassStrength: currentStageMode === 'production' ? 0.7 : 0,
        canvasInfo: { cssWidth: 1920, cssHeight: 1080, drawingBufferWidth: 1920, drawingBufferHeight: 1080, windowDpr: 1, rendererPixelRatio: 1, effectiveDpr: 1, effectiveRenderScale: 1 },
        sceneStats: {
          rendererRender: { sceneCalls: 42, sceneTriangles: 16000, scenePoints: 500, sceneLines: 0, composerTotalCalls: 50, composerTotalTriangles: 16012 },
          totalMeshes: 30, instancedMeshes: 4, totalInstances: 64, pointLights: 4,
          lights: {
            directionalTotal: 2, directionalActive: currentStageMode === 'pmrem-only' ? 0 : 2,
            hemisphereTotal: 1, hemisphereActive: currentStageMode === 'pmrem-only' ? 0 : 1,
            spotTotal: 2, spotActive: currentStageMode === 'pmrem-only' ? 0 : 2,
            pointTotal: 4, pointActive: currentStageMode === 'production' ? 4 : 0,
            rectAreaTotal: 0, rectAreaActive: 0,
          },
          rendererMemory: { geometries: 20, textures: 18 },
          textureStats: { activeTier, cachedTiers: [512, 1024, 2048], hybridAssetsUsed: true },
          hasSceneEnvironment: currentStageMode !== 'neutral-direct-only', pbrAudit: pbrMaterials,
        },
      }),
      exitValidationSession: () => { isolationActive = false; return { ok: true, errors: [] }; },
      isValidationIsolationActive: () => isolationActive,
      isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (listener) => {
        portSampleListeners.add(listener);
        return () => { portSampleListeners.delete(listener); };
      },
    });

    const framePump = setInterval(() => {
      recordReactorCompletedFrame();
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 2.0, drawCalls: 42, particleCount: 800 });
      const ev = {
        nowMs: performance.now(), rawFrameIntervalMs: 16.5, boundedFrameIntervalMs: 16.5,
        isRenderSampleValid: true, activeRenderExclusionReason: null,
        cpuUpdateMs: 1.5, cpuSubmitMs: 0.5, gpuTimeMs: null, drawCalls: 42, particleCount: 800,
        cpuLoadPercent: null, gpuLoadPercent: null,
      };
      for (const l of portSampleListeners) l(ev);
    }, 5);

    try {
      const report = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 5,
        presetMeasurementMs: 15,
        lightingSettleFrames: 1,
      });
      expect(report).not.toBeNull();
      expect(report?.overallStatus).toBe('PASS');
      expect(report?.runState).toBe('completed');
      expect(report?.restorationStatus).toBe('PASS');
      expect(report?.restorationSteps).toHaveLength(8);
      expect(report?.userSavedPreset).toBe('HighFidelity');
      expect(settingsStore.graphicsPreset).toBe('HighFidelity');
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(validateUnifiedGpuReportPayload(report).valid).toBe(true);
    } finally {
      clearInterval(framePump);
      bridgeToken();
      portToken();
    }
  });
});
