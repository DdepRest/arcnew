import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import * as THREE from 'three';
import { GRAPHICS_PRESETS, cloneGraphicsConfig, type GraphicsConfig } from './graphics-presets';
import { createGraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import type { Stage1DiagnosticMode } from '../../../components/reactor/modules/reactor-diagnostics-types';
import { recordDiagnosticFrameSample } from '../composables/useRenderBottleneckDiag';
import { releaseDiagnosticExecutionLock } from './diagnostic-execution-lock';
import { useSettingsStore } from '../stores/settings.store';
import { useUIStore } from '../../../stores/ui.store';
import {
  registerReactorGpuAuditBridge,
  registerReactorValidationCapturePort,
  recordReactorCompletedFrame,
  resetReactorFrameCounterForTests,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import {
  cancelUnifiedGpuDiagnostics,
  runUnifiedGpuDiagnostics,
} from '../composables/useUnifiedGpuDiagnostics';
import {
  EXPECTED_STAGE1_PBR_MATERIAL_NAMES,
  resolveLightingValidationTarget,
} from './unified-gpu-lighting-phase';
import {
  renderUnifiedGpuDiagnosticHtmlReport,
  validateUnifiedGpuReportPayload,
} from '../../../../shared/diagnostics/unified-gpu-report-html';

const VALID_1X1_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createMockCaps(): GpuCapabilities & {
  supportedMsaaTiersHalfFloat: number[];
  supportedMsaaTiersUnsignedByte: number[];
} {
  return {
    vendor: 'ARM',
    rendererName: 'ANGLE (ARM, Mali-G57 MC2, OpenGL ES 3.2)',
    isWebGL2: true,
    isSoftwareGl: false,
    maxTextureSize: 8192,
    maxAnisotropy: 16,
    maxSamples: 4,
    supportedMsaaTiersHalfFloat: [4],
    supportedMsaaTiersUnsignedByte: [4],
    supportsHalfFloatColorBuffer: true,
    supportsDisjointTimerQuery: false,
    supportsShadows: true,
  };
}

function createRealPbrEntries() {
  return EXPECTED_STAGE1_PBR_MATERIAL_NAMES.map((name) => ({
    name,
    metalness: 0.72,
    roughness: 0.28,
    envMapIntensity: 1.15,
    hasMap: true,
    mapColorSpace: 'srgb',
    hasNormalMap: true,
    hasRoughnessMap: true,
    roughnessColorSpace: '',
    hasAoMap: true,
  }));
}

function createDiagnosticsHarness(initialConfig: GraphicsConfig, onStageApply?: (mode: Stage1DiagnosticMode) => void) {
  const caps = createMockCaps();
  const qm = createGraphicsQualityManager({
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
    capabilities: caps,
  });

  let activeTier: 512 | 1024 | 2048 =
    initialConfig.textureResolution <= 512 ? 512 : initialConfig.textureResolution <= 1024 ? 1024 : 2048;
  let gateActive = false;
  let isolationActive = false;
  let suppressCount = 0;
  let currentMode: Stage1DiagnosticMode = 'production';
  let currentGrayscale = false;
  const phase5AppliedConfigs: GraphicsConfig[] = [];
  let inValidationSession = false;

  const getScaledDims = () => {
    const scale = qm.getEffectiveConfig().renderScale;
    const width = Math.round(450 * scale);
    const height = Math.round(893 * scale);
    return {
      drawingBufferWidth: width,
      drawingBufferHeight: height,
      canvasWidth: width,
      canvasHeight: height,
      bloomTargetWidth: Math.round(width * 0.5),
      bloomTargetHeight: Math.round(height * 0.5),
    };
  };

  const unregBridge = registerReactorGpuAuditBridge({
    vendor: caps.vendor,
    renderer: caps.rendererName,
    powerPreference: 'high-performance',
    capabilities: caps,
    getEffectiveConfig: () => qm.getEffectiveConfig(),
    getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
    getPixelRatio: () => 1,
    getAdaptiveOverrides: () => ({
      renderScale: null,
      disableAo: false,
      bloomResolutionScale: null,
      particleDensityCap: null,
      disableVolumetricRays: false,
      disableExtraLights: false,
    }),
    getRuntimeDimensions: () => getScaledDims(),
    getWebglState: () => 'available',
    getInfo: () => ({
      calls: 284,
      triangles: 48000,
      points: 200,
      lines: 0,
      frame: 50,
      geometries: 15,
      textures: 12,
    }),
  });

  const unregPort = registerReactorValidationCapturePort({
    acquireValidationRenderGate: () => {
      gateActive = true;
      return () => {
        gateActive = false;
      };
    },
    isValidationRenderGateActive: () => gateActive,
    acquireQualityWatcherSuppression: () => {
      suppressCount += 1;
      let released = false;
      return () => {
        if (!released) {
          released = true;
          suppressCount = Math.max(0, suppressCount - 1);
        }
      };
    },
    isQualityWatcherSuppressed: () => suppressCount > 0,
    setTransientDiagnosticConfig: (cfg) => {
      qm.setTransientDiagnosticConfig(cfg);
      if (cfg) {
        activeTier = cfg.textureResolution <= 512 ? 512 : cfg.textureResolution <= 1024 ? 1024 : 2048;
      }
    },
    getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
    getQualityManagerSnapshot: () => qm.getQualityManagerSnapshot(),
    restoreQualityManagerSnapshot: (snap) => qm.restoreQualityManagerSnapshot(snap),
    getEffectiveGraphicsConfig: () => qm.getEffectiveConfig(),
    getGpuCapabilities: () => caps,
    getAntialiasingState: () => {
      const eff = qm.getEffectiveConfig();
      const texType = eff.colorBufferPrecision === 'halfFloat' ? THREE.HalfFloatType : THREE.UnsignedByteType;
      return {
        renderTarget1Samples: eff.msaaSamples,
        renderTarget2Samples: eff.msaaSamples,
        renderTarget1TextureType: texType,
        renderTarget2TextureType: texType,
        fxaaPassEnabled: eff.fxaaEnabled,
      };
    },
    getActivePbrTier: () => activeTier,
    getExpectedPbrTier: (res) => (res <= 512 ? 512 : res <= 1024 ? 1024 : 2048),
    enterValidationSession: () => {
      isolationActive = true;
      inValidationSession = true;
      currentMode = 'production';
      currentGrayscale = false;
      const transient = qm.getTransientDiagnosticConfig();
      if (transient) phase5AppliedConfigs.push(cloneGraphicsConfig(transient));
      return {
        activeView: 'default',
        bloomOverride: null,
        neutralStudioEnabled: false,
        swatchesVisible: false,
        diagnosticMode: 'production',
        grayscaleEnabled: false,
      };
    },
    applyValidationStageMode: (mode, grayscale) => {
      currentMode = mode;
      currentGrayscale = grayscale;
      if (inValidationSession) onStageApply?.(mode);
    },
    captureValidationSnapshot: () => {
      const dims = getScaledDims();
      return {
        ok: true,
        screenshotDataUrl: VALID_1X1_PNG_DATA_URI,
        failureReason: null,
        diagnosticMode: currentMode,
        grayscaleEnabled: currentGrayscale,
        bloomPassEnabled: currentMode === 'production',
        bloomPassStrength: currentMode === 'production' ? 0.5 : 0,
        canvasInfo: {
          cssWidth: dims.canvasWidth,
          cssHeight: dims.canvasHeight,
          drawingBufferWidth: dims.drawingBufferWidth,
          drawingBufferHeight: dims.drawingBufferHeight,
          windowDpr: 1,
          rendererPixelRatio: 1,
          effectiveDpr: 1,
          effectiveRenderScale: qm.getEffectiveConfig().renderScale,
        },
        sceneStats: {
          rendererRender: {
            sceneCalls: 284,
            sceneTriangles: 48000,
            scenePoints: 200,
            sceneLines: 0,
            composerTotalCalls: 290,
            composerTotalTriangles: 48012,
          },
          totalMeshes: 24,
          instancedMeshes: 2,
          totalInstances: 32,
          pointLights: 4,
          lights: {
            directionalTotal: 2,
            directionalActive: currentMode === 'pmrem-only' ? 0 : 2,
            hemisphereTotal: 1,
            hemisphereActive: currentMode === 'pmrem-only' ? 0 : 1,
            spotTotal: 2,
            spotActive: currentMode === 'pmrem-only' ? 0 : 2,
            pointTotal: 4,
            pointActive: currentMode === 'production' ? 4 : 0,
            rectAreaTotal: 0,
            rectAreaActive: 0,
          },
          rendererMemory: { geometries: 15, textures: 12 },
          textureStats: { activeTier, cachedTiers: [512, 1024, 2048], hybridAssetsUsed: true },
          hasSceneEnvironment: currentMode !== 'neutral-direct-only',
          pbrAudit: createRealPbrEntries(),
        },
      };
    },
    exitValidationSession: () => {
      isolationActive = false;
      inValidationSession = false;
      return { ok: true, errors: [] };
    },
    isValidationIsolationActive: () => isolationActive,
    isLazyIsolationHelperAllocated: () => false,
  });

  const framePump = setInterval(() => {
    recordReactorCompletedFrame();
    recordDiagnosticFrameSample({ fps: 30, frameTime: 33.3, threeUpdateTime: 3.1, drawCalls: 284, particleCount: 500 });
  }, 4);

  return {
    qm,
    phase5AppliedConfigs,
    cleanup: () => {
      clearInterval(framePump);
      unregBridge();
      unregPort();
    },
  };
}

describe('ARC-068 Phase 5 selectable lighting validation profile', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('arc065');
    resetReactorFrameCounterForTests();
  });

  it('resolveLightingValidationTarget preserves custom saved snapshot config by default and clones explicit preset', () => {
    const customEco = { ...cloneGraphicsConfig(GRAPHICS_PRESETS.Eco), bloomStrength: 92 };
    const snap = { graphicsPreset: 'Eco' as const, graphicsConfig: customEco };

    const defaultTarget = resolveLightingValidationTarget(snap);
    expect(defaultTarget.presetId).toBe('Eco');
    expect(defaultTarget.config).toEqual(customEco);
    expect(defaultTarget.config).not.toBe(customEco);

    const invalidTarget = resolveLightingValidationTarget(snap, 'NotAPreset' as any);
    expect(invalidTarget.presetId).toBe('Eco');
    expect(invalidTarget.config.bloomStrength).toBe(92);

    const ultraTarget = resolveLightingValidationTarget(snap, 'Ultra');
    expect(ultraTarget.presetId).toBe('Ultra');
    expect(ultraTarget.config).toEqual(GRAPHICS_PRESETS.Ultra);
    expect(ultraTarget.config).not.toBe(GRAPHICS_PRESETS.Ultra);
  });

  it('runs Phase 5 on Ultra transiently while user saved preset is Eco, preserves zero drift, renders HTML and restores R1-R8', async () => {
    const settingsStore = useSettingsStore();
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    settingsStore.applyGraphicsPreset('Eco');

    const harness = createDiagnosticsHarness(cloneGraphicsConfig(GRAPHICS_PRESETS.Eco));
    try {
      // 1. Default run (no lightingPreset) -> runs Phase 5 under saved Eco
      const defaultReport = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });
      expect(defaultReport).not.toBeNull();
      expect(defaultReport?.userSavedPreset).toBe('Eco');
      expect(defaultReport?.lightingValidationPreset).toBe('Eco');
      expect(defaultReport?.userGraphicsModified).toBe(false);
      expect(defaultReport?.restorationStatus).toBe('PASS');
      expect(defaultReport?.lightingStages.every((s) => s.status === 'PASS' && s.activePbrTier === 512)).toBe(true);
      expect(harness.phase5AppliedConfigs[0]?.textureResolution).toBe(512);

      // 2. Explicit Phase 5 override to Ultra while saved profile stays Eco
      const ultraReport = await runUnifiedGpuDiagnostics({
        lightingPreset: 'Ultra',
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });
      expect(ultraReport).not.toBeNull();
      expect(ultraReport?.runState).toBe('completed');
      expect(ultraReport?.restorationStatus).toBe('PASS');
      expect(ultraReport?.userSavedPreset).toBe('Eco');
      expect(ultraReport?.lightingValidationPreset).toBe('Ultra');
      expect(ultraReport?.userGraphicsModified).toBe(false);

      const phase5Entry = ultraReport?.phases.find((p) => p.id === 'phase-5-lighting-validation');
      expect(phase5Entry?.status).toBe('PASS');
      expect(phase5Entry?.summary).toContain('Профиль Ultra');

      expect(harness.phase5AppliedConfigs[1]).toEqual(GRAPHICS_PRESETS.Ultra);
      expect(
        ultraReport?.lightingStages.every(
          (s) =>
            s.status === 'PASS' &&
            !s.configDriftDetected &&
            s.baselineFingerprintMatch &&
            s.activePbrTier === 2048 &&
            s.drawingBufferWidth === Math.round(450 * 1.15)
        )
      ).toBe(true);

      // Saved user state restored cleanly via R1-R8
      expect(settingsStore.graphicsPreset).toBe('Eco');
      expect(settingsStore.graphicsConfig).toEqual(GRAPHICS_PRESETS.Eco);
      expect(harness.qm.getTransientDiagnosticConfig()).toBeNull();
      expect(harness.qm.getQualityManagerSnapshot().baseConfig).toEqual(GRAPHICS_PRESETS.Eco);
      expect(uiStore.activeTab).toBe('settings');

      // Validator & HTML report contract
      const validated = validateUnifiedGpuReportPayload(ultraReport);
      expect(validated.valid).toBe(true);

      const html = renderUnifiedGpuDiagnosticHtmlReport(ultraReport!);
      expect(html).toContain('Сохранённый профиль: <code>Eco</code>');
      expect(html).toContain('Профиль Фазы 5: <code>Ultra</code>');
      expect(html).toContain('4. Изоляция освещения и материалов (ARC-065 · Профиль: Ultra · 5 этапов + PBR-аудит)');

      // Backward compatibility: legacy arc-068-v1 payload without lightingValidationPreset stays valid
      const legacyClone = JSON.parse(JSON.stringify(ultraReport));
      delete legacyClone.lightingValidationPreset;
      expect(validateUnifiedGpuReportPayload(legacyClone).valid).toBe(true);

      // Invalid lightingValidationPreset is rejected by validator
      const invalidClone = { ...legacyClone, lightingValidationPreset: 'ExtremeInvalid' };
      expect(validateUnifiedGpuReportPayload(invalidClone).valid).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  it('restores saved Eco state via R1-R8 if cancelled mid-Phase 5 during an Ultra override', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Eco');

    let cancelledOnce = false;
    const harness = createDiagnosticsHarness(cloneGraphicsConfig(GRAPHICS_PRESETS.Eco), (mode) => {
      if (mode === 'neutral-direct-only' && !cancelledOnce) {
        cancelledOnce = true;
        cancelUnifiedGpuDiagnostics();
      }
    });

    try {
      const report = await runUnifiedGpuDiagnostics({
        lightingPreset: 'Ultra',
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 2,
      });

      expect(report).not.toBeNull();
      expect(report?.runState).toBe('cancelled');
      expect(report?.restorationStatus).toBe('PASS');
      expect(report?.userSavedPreset).toBe('Eco');
      expect(report?.lightingValidationPreset).toBe('Ultra');
      expect(settingsStore.graphicsPreset).toBe('Eco');
      expect(settingsStore.graphicsConfig).toEqual(GRAPHICS_PRESETS.Eco);
      expect(harness.qm.getTransientDiagnosticConfig()).toBeNull();
    } finally {
      harness.cleanup();
    }
  });
});
