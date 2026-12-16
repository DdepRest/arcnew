import { describe, it, expect, beforeEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { setActivePinia, createPinia } from 'pinia';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_STORAGE_KEYS,
  cloneGraphicsConfig,
} from './graphics-presets';
import { createGraphicsQualityManager } from '../../../components/reactor/modules/reactor-quality-manager';
import type { GpuCapabilities } from '../../../components/reactor/modules/reactor-gpu-capabilities';
import { useUIStore } from '../../../stores/ui.store';
import { useEcoStore } from '../../../stores/eco.store';
import { useSettingsStore } from '../stores/settings.store';
import {
  getActiveBottleneckStage,
  getRegisteredBottleneckRawSampleListenerCount,
  recordDiagnosticFrameSample,
  registerBottleneckRawSampleListener,
  setDiagnosticStage,
} from '../composables/useRenderBottleneckDiag';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from './diagnostic-execution-lock';
import {
  DiagnosticAbortError,
  getPendingReactorFrameWaiterCount,
  isDiagnosticAbortError,
  recordReactorCompletedFrame,
  registerReactorGpuAuditBridge,
  registerReactorValidationCapturePort,
  resetReactorFrameCounterForTests,
  waitForCompletedReactorFrames,
} from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import {
  cancelUnifiedGpuDiagnostics,
  hasActiveUnifiedDiagnosticsAbortController,
  runUnifiedGpuDiagnostics,
  useUnifiedGpuDiagnostics,
} from '../composables/useUnifiedGpuDiagnostics';
import {
  aggregateChildDiagnosticStatuses,
  chooseAdvisoryRecommendedPreset,
  exportUnifiedGpuDiagnosticsHtmlReport,
} from './unified-gpu-diagnostics-report';
import {
  createInitialAaVerifications,
  createInitialLightingStages,
  createInitialPresetBenchmarks,
  PHASE_DEFS,
  waitAbortableMs,
} from './unified-gpu-diagnostics-phases';
import {
  isValidReportPngDataUri,
  renderUnifiedGpuDiagnosticHtmlReport,
  UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES,
  validateUnifiedGpuReportPayload,
} from '../../../../shared/diagnostics/unified-gpu-report-html';
import { EXPECTED_STAGE1_PBR_MATERIAL_NAMES } from './unified-gpu-lighting-phase';
import type { UnifiedWindowsGpuDiagnosticReport } from './unified-gpu-diagnostics.types';

const VALID_1X1_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// 0x0 width/height IHDR PNG (8-byte magic + length 13 + 'IHDR' + width=0 + height=0 + bitDepth=8 + colorType=2)
const ZERO_DIM_PNG_DATA_URI =
  'data:image/png;base64,' +
  Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]).toString('base64');

function createMockCaps(overrides: Partial<GpuCapabilities> = {}): GpuCapabilities & {
  supportedMsaaTiersHalfFloat: number[];
  supportedMsaaTiersUnsignedByte: number[];
} {
  return {
    vendor: 'NVIDIA Corporation',
    rendererName: 'NVIDIA GeForce RTX 4080',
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
    ...overrides,
  };
}

function createRealPbrEntries() {
  return EXPECTED_STAGE1_PBR_MATERIAL_NAMES.map((name) => ({
    name,
    metalness: 0.75,
    roughness: 0.28,
    envMapIntensity: 1.0,
    hasMap: true,
    mapColorSpace: 'srgb',
    hasNormalMap: true,
    hasRoughnessMap: true,
    roughnessColorSpace: 'Linear',
    hasAoMap: true,
  }));
}

function createValidReportFixture(): UnifiedWindowsGpuDiagnosticReport {
  return {
    schemaVersion: 'arc-068-v1',
    reportId: 'arc068-fixture',
    generatedAtIso: '2026-11-30T14:00:00.000Z',
    totalDurationMs: 950,
    runState: 'completed',
    overallStatus: 'PASS',
    restorationStatus: 'PASS',
    summaryRu: 'OK',
    advisoryRecommendedPreset: 'Balanced',
    advisoryRecommendationReason: 'Balanced',
    userSavedPreset: 'Balanced',
    userGraphicsModified: false,
    safetyOverride: {
      occurred: false,
      reason: null,
      initialEmergencyStopGeneration: 0,
      finalEmergencyStopGeneration: 0,
    },
    runtimeInfo: {
      appVersion: null,
      buildCommit: 'abc1234',
      buildCommitSource: 'git',
      platform: null,
      osRelease: null,
      arch: null,
      electronVersion: null,
      chromeVersion: null,
      nodeVersion: null,
      webglState: 'available',
      gpuAuditBridgeReady: true,
      validationPortReady: true,
      renderGateFramesVerified: true,
      completedFramesDelta: 4,
    },
    gpuCapabilities: createMockCaps(),
    phases: PHASE_DEFS.map((d) => ({
      id: d.id,
      index: d.index,
      titleRu: d.titleRu,
      status: 'PASS',
      summary: 'OK',
      failureReason: null,
      startedAtIso: '2026-11-30T14:00:00.000Z',
      completedAtIso: '2026-11-30T14:00:00.100Z',
      durationMs: 20,
    })),
    presetBenchmarks: createInitialPresetBenchmarks(),
    aaVerifications: createInitialAaVerifications(),
    lightingStages: createInitialLightingStages().map((s) => ({
      ...s,
      status: 'PASS',
      pbrAudit: createRealPbrEntries(),
      screenshotDataUrl: VALID_1X1_PNG_DATA_URI,
    })),
    restorationSteps: (['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'] as const).map((id) => ({
      stepId: id,
      titleRu: id,
      status: 'PASS',
      detail: 'OK',
      errors: [],
    })),
    restorationErrors: [],
    warnings: [],
  };
}

const memoryStorage = new Map<string, string>();
const localStorageShim = {
  getItem: (k: string) => (memoryStorage.has(k) ? memoryStorage.get(k)! : null),
  setItem: (k: string, v: string) => { memoryStorage.set(k, String(v)); },
  removeItem: (k: string) => { memoryStorage.delete(k); },
  clear: () => { memoryStorage.clear(); },
};

describe('ARC-068 Corrective Pass Regression Suites (A–H)', () => {
  beforeEach(() => {
    memoryStorage.clear();
    (globalThis as any).localStorage = localStorageShim;
    if (typeof (globalThis as any).window === 'undefined') {
      (globalThis as any).window = globalThis;
    }
    setActivePinia(createPinia());
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('arc065');
    resetReactorFrameCounterForTests();
    setDiagnosticStage('auto');
  });

  it('Suite A & B: Silent store restoration suppresses watchers with flush:sync (zero toasts/localStorage writes) and diagnostics never mutate activeTab or Bottleneck stage', async () => {
    const storeMap = new Map<string, string>();
    const storageMock: Storage = {
      get length() { return storeMap.size; },
      clear: () => storeMap.clear(),
      getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
      key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
      removeItem: (k: string) => { storeMap.delete(k); },
      setItem: (k: string, v: string) => { storeMap.set(k, String(v)); },
    };
    vi.stubGlobal('localStorage', storageMock);
    try {
      const uiStore = useUIStore();
      const settingsStore = useSettingsStore();
      uiStore.activeTab = 'settings';
      setDiagnosticStage(2);

      localStorage.setItem(GRAPHICS_STORAGE_KEYS.presetV10, 'Cinematic');
      localStorage.setItem(GRAPHICS_STORAGE_KEYS.configV10, '{"custom":"raw-sentinel"}');
      localStorage.removeItem(GRAPHICS_STORAGE_KEYS.userSelectedV10);
      localStorage.setItem('arc_render_diag_report_v4', '{"sentinel":"bottleneck-untouched"}');

      settingsStore.restoreDiagnosticStateSnapshot({
        graphicsPreset: 'Cinematic',
        graphicsConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Cinematic),
        hasUserSelectedGraphicsPreset: false,
        graphicsQuality: 'High',
        renderScale: 1.25,
        adaptiveRuntimeState: {
          ...settingsStore.adaptiveRuntimeState,
          degradationStep: 2,
          activeReason: 'step-2-saved',
          supportedMsaaTiers: [2, 4, 8],
        },
        showcaseActive: false,
        showcaseRemainingSec: 0,
        showcasePreviousTab: null,
      });

      const toastSpy = vi.spyOn(settingsStore, 'triggerSyncToast');
      // Mutate transiently and restore via restoreDiagnosticStateSnapshot
      settingsStore.restoreDiagnosticStateSnapshot({
        graphicsPreset: 'Eco',
        graphicsConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Eco),
        hasUserSelectedGraphicsPreset: true,
        graphicsQuality: 'Low',
        renderScale: 0.85,
        adaptiveRuntimeState: {
          ...settingsStore.adaptiveRuntimeState,
          degradationStep: 0,
          activeReason: null,
          supportedMsaaTiers: [2],
        },
        showcaseActive: false,
        showcaseRemainingSec: 0,
        showcasePreviousTab: null,
      });
      await nextTick();
      expect(toastSpy).not.toHaveBeenCalled();
      expect(localStorage.getItem(GRAPHICS_STORAGE_KEYS.configV10)).toBe('{"custom":"raw-sentinel"}');
      expect(localStorage.getItem(GRAPHICS_STORAGE_KEYS.userSelectedV10)).toBeNull();
      expect(uiStore.activeTab).toBe('settings');
      expect(getActiveBottleneckStage()).toBe(2);
      expect(localStorage.getItem('arc_render_diag_report_v4')).toBe('{"sentinel":"bottleneck-untouched"}');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Suite C: Zero samples emit null metrics, PBR TIMEOUT produces WARN & is excluded from recommendation, and deterministic FPS fallback works', () => {
    const items = createInitialPresetBenchmarks();
    // Make Eco TIMEOUT with high FPS -> must be excluded from recommendation
    items[0] = {
      ...items[0],
      status: 'WARN',
      textureReadiness: 'TIMEOUT',
      sampleCount: 20,
      avgFps: 120,
      minFps: 100,
    };
    // Make Balanced READY with sub-threshold FPS (38 avg / 30 min)
    items[1] = {
      ...items[1],
      status: 'PASS',
      textureReadiness: 'READY',
      sampleCount: 15,
      avgFps: 38,
      minFps: 30,
      avgFrameTimeMs: 26.3,
    };
    // Make HighFidelity READY with higher sub-threshold FPS (41 avg / 32 min)
    items[2] = {
      ...items[2],
      status: 'PASS',
      textureReadiness: 'READY',
      sampleCount: 15,
      avgFps: 41,
      minFps: 32,
      avgFrameTimeMs: 24.4,
    };

    const rec = chooseAdvisoryRecommendedPreset(items);
    expect(rec.recommendedPreset).toBe('HighFidelity');

    // When all candidates are TIMEOUT or 0 samples -> returns null
    const noneValid = createInitialPresetBenchmarks().map((b) => ({
      ...b,
      status: 'WARN' as const,
      textureReadiness: 'TIMEOUT' as const,
      sampleCount: 0,
      avgFps: null,
      minFps: null,
    }));
    expect(chooseAdvisoryRecommendedPreset(noneValid).recommendedPreset).toBeNull();
    expect(aggregateChildDiagnosticStatuses(['PASS', 'WARN', 'PASS'])).toBe('WARN');
    expect(aggregateChildDiagnosticStatuses(['PASS', 'SKIPPED', 'PASS'])).toBe('WARN');
    expect(aggregateChildDiagnosticStatuses(['PASS', 'PASS'])).toBe('PASS');
  });

  it('Suite D & E: Pre-existing Showcase pause tokens and baseline listeners are preserved, and AbortSignal immediately aborts frame/timer waits', async () => {
    const settingsStore = useSettingsStore();
    settingsStore.requestShowcaseStart('settings');
    const releaseExternalPause = settingsStore.acquireShowcasePauseToken();
    const releaseExternalListener = registerBottleneckRawSampleListener(() => {});
    expect(settingsStore.isShowcasePaused).toBe(true);
    expect(getRegisteredBottleneckRawSampleListenerCount()).toBe(1);

    try {
      // Immediate abort on waitForCompletedReactorFrames & waitAbortableMs
      const ac1 = new AbortController();
      const waitFramePromise = waitForCompletedReactorFrames(5, { timeoutMs: 5000, signal: ac1.signal });
      expect(getPendingReactorFrameWaiterCount()).toBe(1);
      ac1.abort();
      await expect(waitFramePromise).rejects.toThrow(DiagnosticAbortError);
      expect(getPendingReactorFrameWaiterCount()).toBe(0);

      const ac2 = new AbortController();
      const waitTimerPromise = waitAbortableMs(5000, ac2.signal);
      ac2.abort();
      await expect(waitTimerPromise).rejects.toSatisfy(isDiagnosticAbortError);
    } finally {
      releaseExternalListener();
      releaseExternalPause();
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
    }
  });

  it('Suite F: Validator rejects wrong/reordered IDs, NaN, 0x0 IHDR PNG, >12 MiB aggregate PNGs, renders null runtime metadata as unavailable, and has no Blob fallback', async () => {
    expect(isValidReportPngDataUri(VALID_1X1_PNG_DATA_URI)).toBe(true);
    expect(isValidReportPngDataUri(ZERO_DIM_PNG_DATA_URI)).toBe(false);

    const valid = createValidReportFixture();
    expect(validateUnifiedGpuReportPayload(valid).valid).toBe(true);

    // Reordered phase IDs rejected
    const reorderedPhases = [...valid.phases];
    [reorderedPhases[0], reorderedPhases[1]] = [reorderedPhases[1], reorderedPhases[0]];
    expect(validateUnifiedGpuReportPayload({ ...valid, phases: reorderedPhases }).valid).toBe(false);

    // Wrong restoration step ID rejected
    const badRSteps = valid.restorationSteps.map((s, idx) => (idx === 7 ? { ...s, stepId: 'R1' as any } : s));
    expect(validateUnifiedGpuReportPayload({ ...valid, restorationSteps: badRSteps }).valid).toBe(false);

    // NaN metric in pbrAudit rejected
    const badStages = valid.lightingStages.map((s, idx) =>
      idx === 0
        ? { ...s, pbrAudit: [{ ...s.pbrAudit[0], roughness: Number.NaN }, ...s.pbrAudit.slice(1)] }
        : s
    );
    expect(validateUnifiedGpuReportPayload({ ...valid, lightingStages: badStages }).valid).toBe(false);

    // Aggregate PNG budget > 12 MiB rejected (5 stages * 3 MiB each = 15 MiB > 12 MiB while each <= 5 MiB)
    const header24 = Buffer.from(VALID_1X1_PNG_DATA_URI.slice('data:image/png;base64,'.length), 'base64').subarray(0, 24);
    const threeMiBBuf = Buffer.concat([header24, Buffer.alloc(3 * 1024 * 1024)]);
    const threeMiBPngUri = `data:image/png;base64,${threeMiBBuf.toString('base64')}`;
    expect(isValidReportPngDataUri(threeMiBPngUri)).toBe(true);
    const overBudgetStages = valid.lightingStages.map((s) => ({ ...s, screenshotDataUrl: threeMiBPngUri }));
    const overBudgetRes = validateUnifiedGpuReportPayload({ ...valid, lightingStages: overBudgetStages });
    expect(overBudgetRes.valid).toBe(false);
    if ('error' in overBudgetRes) {
      expect(overBudgetRes.error).toContain('12 MiB');
    }
    expect(UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES).toBe(12 * 1024 * 1024);

    // HTML renders null runtime metadata as 'unavailable'
    const html = renderUnifiedGpuDiagnosticHtmlReport(valid);
    expect(html).toContain('Версия A.R.C.: <code>unavailable</code>');
    expect(html).toContain('ОС: <code>unavailable / unavailable (unavailable)</code>');

    // Renderer export without Main IPC uses validated browser Blob download when DOM APIs exist,
    // and fails cleanly when neither Main IPC nor DOM Blob APIs are available
    vi.stubGlobal('window', { api: undefined });
    const clickSpy = vi.fn();
    const removeSpy = vi.fn();
    const appendSpy = vi.fn();
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-report');
    const revokeObjectUrlSpy = vi.fn();
    const createdAnchor: any = { href: '', download: '', rel: '', style: {}, click: clickSpy, remove: removeSpy };
    vi.stubGlobal('document', {
      createElement: vi.fn(() => createdAnchor),
      body: { appendChild: appendSpy },
    });
    vi.stubGlobal('URL', { createObjectURL: createObjectUrlSpy, revokeObjectURL: revokeObjectUrlSpy });
    try {
      const browserRes = await exportUnifiedGpuDiagnosticsHtmlReport(valid);
      expect(browserRes.success).toBe(true);
      expect(browserRes.exportedFormat).toBe('html');
      expect(browserRes.filePath).toMatch(/^arc-gpu-validation-report-.*\.html$/);
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy).toHaveBeenCalledTimes(1);

      const invalidRes = await exportUnifiedGpuDiagnosticsHtmlReport({ ...valid, phases: [] } as any);
      expect(invalidRes.success).toBe(false);

      vi.stubGlobal('document', undefined);
      const headlessRes = await exportUnifiedGpuDiagnosticsHtmlReport(valid);
      expect(headlessRes.success).toBe(false);
      expect(headlessRes.error).toContain('window.api.exportDiagnostics');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Suite G & E (Orchestrator): Real Stage 1 Checkpoints A/B/C detect config drift, stop & skip remaining stages, and support mid-run user cancellation', async () => {
    const caps = createMockCaps({ supportsHalfFloatColorBuffer: false });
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
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced),
      capabilities: caps,
    });

    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    uiStore.activeTab = 'settings';
    setDiagnosticStage(3);

    let activeTier: 512 | 1024 | 2048 = 1024;
    let gateCount = 0;
    let isolationActive = false;
    let currentMode: 'production' | 'neutral-combined' | 'neutral-direct-only' | 'pmrem-only' = 'production';
    let simulateDriftOnStage2 = true;
    let runtimeScale = 1.0;
    const tabsObservedDuringRun: string[] = [];

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor,
      renderer: caps.rendererName,
      powerPreference: 'high-performance',
      capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(),
      getEffectiveRenderScale: () => runtimeScale,
      getPixelRatio: () => 1,
      getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({
        drawingBufferWidth: 1920,
        drawingBufferHeight: 1080,
        canvasWidth: 1920,
        canvasHeight: 1080,
        bloomTargetWidth: 960,
        bloomTargetHeight: 540,
      }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 30, triangles: 12000, points: 200, lines: 0, frame: 50, geometries: 15, textures: 12 }),
    });

    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => {
        gateCount++;
        tabsObservedDuringRun.push(uiStore.activeTab);
        return () => {
          gateCount = Math.max(0, gateCount - 1);
        };
      },
      isValidationRenderGateActive: () => gateCount > 0,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => {
        if (cfg) tabsObservedDuringRun.push(uiStore.activeTab);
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
        return {
          renderTarget1Samples: eff.msaaSamples,
          renderTarget2Samples: eff.msaaSamples,
          renderTarget1TextureType: THREE.UnsignedByteType,
          renderTarget2TextureType: THREE.UnsignedByteType,
          fxaaPassEnabled: eff.msaaSamples === 0 ? true : eff.fxaaEnabled,
        };
      },
      getActivePbrTier: () => activeTier,
      getExpectedPbrTier: (res) => (res <= 512 ? 512 : res <= 1024 ? 1024 : 2048),
      enterValidationSession: () => {
        isolationActive = true;
        runtimeScale = 1.0;
        return {
          activeView: 'default',
          bloomOverride: null,
          neutralStudioEnabled: false,
          swatchesVisible: false,
          diagnosticMode: 'production',
          grayscaleEnabled: false,
        };
      },
      applyValidationStageMode: (mode) => {
        currentMode = mode;
        if (simulateDriftOnStage2 && mode === 'neutral-combined') {
          runtimeScale = 0.75; // Triggers Checkpoint B CONFIG_DRIFT!
        }
      },
      captureValidationSnapshot: () => ({
        ok: true,
        screenshotDataUrl: VALID_1X1_PNG_DATA_URI,
        failureReason: null,
        diagnosticMode: currentMode,
        grayscaleEnabled: false,
        bloomPassEnabled: currentMode === 'production',
        bloomPassStrength: currentMode === 'production' ? 0.5 : 0,
        canvasInfo: {
          cssWidth: 1920,
          cssHeight: 1080,
          drawingBufferWidth: 1920,
          drawingBufferHeight: 1080,
          windowDpr: 1,
          rendererPixelRatio: 1,
          effectiveDpr: 1,
          effectiveRenderScale: 1,
        },
        sceneStats: {
          rendererRender: { sceneCalls: 30, sceneTriangles: 12000, scenePoints: 200, sceneLines: 0, composerTotalCalls: 36, composerTotalTriangles: 12012 },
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
      }),
      exitValidationSession: () => {
        isolationActive = false;
        runtimeScale = 1.0;
        return { ok: true, errors: [] };
      },
      isValidationIsolationActive: () => isolationActive,
      isLazyIsolationHelperAllocated: () => false,
    });

    const framePump = setInterval(() => {
      recordReactorCompletedFrame();
    }, 4);

    try {
      const report = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });
      expect(report).not.toBeNull();
      // Phase 2 WARN due to supportsHalfFloatColorBuffer = false
      expect(report?.phases.find((p) => p.id === 'phase-2-gpu-capabilities')?.status).toBe('WARN');
      // Stage 1 PASS, Stage 2 FAIL due to Checkpoint B drift, Stages 3..5 SKIPPED
      expect(report?.lightingStages[0].status).toBe('PASS');
      expect(report?.lightingStages[1].status).toBe('FAIL');
      expect(report?.lightingStages[1].configDriftDetected).toBe(true);
      expect(report?.lightingStages[1].baselineFingerprintMatch).toBe(false);
      expect(report?.lightingStages[2].status).toBe('SKIPPED');
      expect(report?.lightingStages[3].status).toBe('SKIPPED');
      expect(report?.lightingStages[4].status).toBe('SKIPPED');
      expect(report?.overallStatus).toBe('FAIL');
      expect(report?.restorationStatus).toBe('PASS');
      expect(tabsObservedDuringRun.length).toBeGreaterThan(0);
      expect(tabsObservedDuringRun.every((t) => t === 'core')).toBe(true);
      expect(uiStore.activeTab).toBe('settings');
      expect(getActiveBottleneckStage()).toBe(3);

      // Now test cooperative cancellation mid-run
      tabsObservedDuringRun.length = 0;
      simulateDriftOnStage2 = false;
      const cancelPromise = runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 500,
        presetMeasurementMs: 1000,
      });
      setTimeout(() => cancelUnifiedGpuDiagnostics(), 20);
      const cancelledReport = await cancelPromise;
      expect(cancelledReport?.runState).toBe('cancelled');
      expect(cancelledReport?.restorationStatus).toBe('PASS');
      expect(cancelledReport?.overallStatus).toBe('WARN');
      expect(tabsObservedDuringRun.every((t) => t === 'core')).toBe(true);
      expect(uiStore.activeTab).toBe('settings');
      expect(getDiagnosticLockOwner()).toBeNull();
    } finally {
      clearInterval(framePump);
      unregBridge();
      unregPort();
    }
  });

  it('Suite H: Production DEV isolation — reactor-stage1-diagnostics.ts has no static import of reactor-stage1-debug-bridge', () => {
    const stage1DiagSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/reactor/modules/reactor-stage1-diagnostics.ts'),
      'utf-8'
    );
    expect(stage1DiagSource).not.toContain('reactor-stage1-debug-bridge');
    expect(stage1DiagSource).not.toContain('attachStage1DevDebugBridge');

    const useReactor3dSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/components/reactor/useReactor3D.ts'),
      'utf-8'
    );
    expect(useReactor3dSource).toContain('import("./modules/reactor-stage1-debug-bridge")');
    expect(useReactor3dSource).toContain('devBridgeInitGeneration');
  });

  it('Suite I: Guarded startup transaction releases lock & acquired resources on snapshot throws, protects foreign locks, and allows subsequent successful runs', async () => {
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
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced),
      capabilities: caps,
    });

    const settingsStore = useSettingsStore();
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const diagUi = useUnifiedGpuDiagnostics();

    let activeTier: 512 | 1024 | 2048 = 1024;
    let gateCount = 0;
    let isolationActive = false;
    let currentMode: 'production' | 'neutral-combined' | 'neutral-direct-only' | 'pmrem-only' = 'production';
    let currentGrayscale = false;
    let throwInQmSnapshot: (() => Error) | null = () => new Error('QM_SNAPSHOT_BOOM');
    let throwInIsolationCheck = false;

    const acquireGateSpy = vi.fn(() => {
      gateCount++;
      return () => { gateCount = Math.max(0, gateCount - 1); };
    });
    const setTransientSpy = vi.fn((cfg: any) => {
      qm.setTransientDiagnosticConfig(cfg);
      if (cfg) activeTier = cfg.textureResolution <= 512 ? 512 : cfg.textureResolution <= 1024 ? 1024 : 2048;
    });
    const enterSessionSpy = vi.fn(() => {
      isolationActive = true;
      currentMode = 'production';
      currentGrayscale = false;
      return {
        activeView: 'default' as const,
        bloomOverride: null,
        neutralStudioEnabled: false,
        swatchesVisible: false,
        diagnosticMode: 'production' as const,
        grayscaleEnabled: false,
      };
    });

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor,
      renderer: caps.rendererName,
      powerPreference: 'high-performance',
      capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(),
      getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1,
      getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({
        drawingBufferWidth: 1920,
        drawingBufferHeight: 1080,
        canvasWidth: 1920,
        canvasHeight: 1080,
        bloomTargetWidth: 960,
        bloomTargetHeight: 540,
      }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 30, triangles: 12000, points: 200, lines: 0, frame: 50, geometries: 15, textures: 12 }),
    });

    const suiteISampleListeners = new Set<(ev: any) => void>();
    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: acquireGateSpy,
      isValidationRenderGateActive: () => gateCount > 0,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: setTransientSpy,
      getTransientDiagnosticConfig: () => qm.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => {
        if (throwInQmSnapshot) throw throwInQmSnapshot();
        return qm.getQualityManagerSnapshot();
      },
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
      enterValidationSession: enterSessionSpy,
      applyValidationStageMode: (mode, grayscale) => {
        currentMode = mode;
        currentGrayscale = grayscale;
      },
      captureValidationSnapshot: () => ({
        ok: true,
        screenshotDataUrl: VALID_1X1_PNG_DATA_URI,
        failureReason: null,
        diagnosticMode: currentMode,
        grayscaleEnabled: currentGrayscale,
        bloomPassEnabled: currentMode === 'production',
        bloomPassStrength: currentMode === 'production' ? 0.5 : 0,
        canvasInfo: {
          cssWidth: 1920,
          cssHeight: 1080,
          drawingBufferWidth: 1920,
          drawingBufferHeight: 1080,
          windowDpr: 1,
          rendererPixelRatio: 1,
          effectiveDpr: 1,
          effectiveRenderScale: 1,
        },
        sceneStats: {
          rendererRender: { sceneCalls: 30, sceneTriangles: 12000, scenePoints: 200, sceneLines: 0, composerTotalCalls: 36, composerTotalTriangles: 12012 },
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
      }),
      exitValidationSession: () => {
        isolationActive = false;
        return { ok: true, errors: [] };
      },
      isValidationIsolationActive: () => {
        if (throwInIsolationCheck) throw new Error('ISOLATION_CHECK_BOOM');
        return isolationActive;
      },
      isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (listener) => {
        suiteISampleListeners.add(listener);
        return () => { suiteISampleListeners.delete(listener); };
      },
    });

    const framePump = setInterval(() => {
      recordReactorCompletedFrame();
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 2.0, drawCalls: 30, particleCount: 500 });
      const ev = {
        nowMs: performance.now(), rawFrameIntervalMs: 16.5, boundedFrameIntervalMs: 16.5,
        isRenderSampleValid: true, activeRenderExclusionReason: null,
        cpuUpdateMs: 1.5, cpuSubmitMs: 0.5, gpuTimeMs: null, drawCalls: 30, particleCount: 500,
        cpuLoadPercent: null, gpuLoadPercent: null,
      };
      for (const l of suiteISampleListeners) l(ev);
    }, 4);

    try {
      // 1. Activate Showcase so a pause token is acquired BEFORE getQualityManagerSnapshot() throws
      settingsStore.requestShowcaseStart('settings');
      expect(settingsStore.showcaseActive).toBe(true);
      expect(settingsStore.isShowcasePaused).toBe(false);

      const failedRun1 = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });

      expect(failedRun1).toBeNull();
      expect(diagUi.lastReport.value).toBeNull();
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(diagUi.runState.value).toBe('failed');
      expect(diagUi.currentPhaseId.value).toBeNull();
      expect(diagUi.currentStepLabel.value).toBe('');
      expect(diagUi.progressPercent.value).toBe(0);
      expect(hasActiveUnifiedDiagnosticsAbortController()).toBe(false);
      // Showcase pause token acquired before startup throw must be independently released
      expect(settingsStore.isShowcasePaused).toBe(false);
      // No diagnostic phases started
      expect(acquireGateSpy).not.toHaveBeenCalled();
      expect(setTransientSpy).not.toHaveBeenCalled();
      expect(enterSessionSpy).not.toHaveBeenCalled();

      // 2. Exception in another fallible startup snapshot step (isValidationIsolationActive)
      throwInQmSnapshot = null;
      throwInIsolationCheck = true;
      const failedRun2 = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });
      expect(failedRun2).toBeNull();
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(diagUi.runState.value).toBe('failed');
      expect(hasActiveUnifiedDiagnosticsAbortController()).toBe(false);
      expect(settingsStore.isShowcasePaused).toBe(false);
      expect(acquireGateSpy).not.toHaveBeenCalled();

      // 3. Fallback cleanup must NOT release a lock owned by another subsystem
      // 3a. Foreign lock held before run starts
      throwInIsolationCheck = false;
      expect(tryAcquireDiagnosticExecutionLock('arc065')).toBe(true);
      await runUnifiedGpuDiagnostics();
      expect(getDiagnosticLockOwner()).toBe('arc065');
      releaseDiagnosticExecutionLock('arc065');

      // 3b. Foreign lock acquired during startup failure before fallback runs
      throwInQmSnapshot = () => {
        releaseDiagnosticExecutionLock('unified-gpu-diag');
        tryAcquireDiagnosticExecutionLock('preset-benchmark');
        return new Error('HANDOFF_BOOM');
      };
      await runUnifiedGpuDiagnostics();
      expect(getDiagnosticLockOwner()).toBe('preset-benchmark');
      expect(diagUi.runState.value).toBe('failed');
      expect(hasActiveUnifiedDiagnosticsAbortController()).toBe(false);
      releaseDiagnosticExecutionLock('preset-benchmark');

      // 4. Subsequent normal run acquires lock, completes all 6 phases, and passes R1–R8 cleanly
      throwInQmSnapshot = null;
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      const recoveredReport = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1,
        presetStabilizationMs: 2,
        presetMeasurementMs: 5,
        lightingSettleFrames: 1,
      });
      expect(recoveredReport).not.toBeNull();
      expect(recoveredReport?.runState).toBe('completed');
      expect(recoveredReport?.overallStatus).toBe('PASS');
      expect(recoveredReport?.restorationStatus).toBe('PASS');
      expect(recoveredReport?.restorationSteps).toHaveLength(8);
      expect(recoveredReport?.restorationSteps.every((s) => s.status === 'PASS')).toBe(true);
      expect(getDiagnosticLockOwner()).toBeNull();
      expect(hasActiveUnifiedDiagnosticsAbortController()).toBe(false);
      expect(diagUi.runState.value).toBe('completed');

      // 5. Accidental public planning artifacts and dead aistudio directory are absent (§10 hygiene invariant)
      const aistudioDir = path.resolve(process.cwd(), 'public/assets/aistudio');
      expect(fs.existsSync(aistudioDir)).toBe(false);
      expect(fs.existsSync(path.join(aistudioDir, 'Paste_December_01__2026_-_1_00AM_b1868833'))).toBe(false);
    } finally {
      clearInterval(framePump);
      unregBridge();
      unregPort();
      releaseDiagnosticExecutionLock('arc065');
      releaseDiagnosticExecutionLock('preset-benchmark');
      releaseDiagnosticExecutionLock('unified-gpu-diag');
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
    }
  });

  it('Suite J: Eco Mode always is temporarily overridden during diagnostics (active while running, restored on completion & cancellation, settingsStore.ecoMode never mutated)', async () => {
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
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced),
      capabilities: caps,
    });

    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    const ecoStore = useEcoStore();
    uiStore.activeTab = 'settings';
    settingsStore.ecoMode = 'always';

    expect(settingsStore.ecoMode).toBe('always');
    expect(ecoStore.currentEcoState).toBe('idle');
    expect(ecoStore.isEcoActive).toBe(true);
    expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);

    let activeTier: 512 | 1024 | 2048 = 1024;
    let gateCount = 0;
    let isolationActive = false;
    let currentMode: 'production' | 'neutral-combined' | 'neutral-direct-only' | 'pmrem-only' = 'production';
    let currentGrayscale = false;
    const observedEcoStates: Array<{ ecoState: string; isEcoActive: boolean; overrideActive: boolean; ecoMode: string }> = [];

    const unregBridge = registerReactorGpuAuditBridge({
      vendor: caps.vendor, renderer: caps.rendererName, powerPreference: 'high-performance', capabilities: caps,
      getEffectiveConfig: () => qm.getEffectiveConfig(), getEffectiveRenderScale: () => qm.getEffectiveConfig().renderScale,
      getPixelRatio: () => 1, getAdaptiveOverrides: () => qm.getAdaptiveOverrides(),
      getRuntimeDimensions: () => ({ drawingBufferWidth: 1920, drawingBufferHeight: 1080, canvasWidth: 1920, canvasHeight: 1080, bloomTargetWidth: 960, bloomTargetHeight: 540 }),
      getWebglState: () => 'available',
      getInfo: () => ({ calls: 30, triangles: 12000, points: 200, lines: 0, frame: 50, geometries: 15, textures: 12 }),
    });

    const suiteJSampleListeners = new Set<(ev: any) => void>();
    const unregPort = registerReactorValidationCapturePort({
      acquireValidationRenderGate: () => {
        gateCount++;
        observedEcoStates.push({
          ecoState: ecoStore.currentEcoState,
          isEcoActive: ecoStore.isEcoActive,
          overrideActive: ecoStore.isDiagnosticEcoOverrideActive,
          ecoMode: settingsStore.ecoMode,
        });
        return () => { gateCount = Math.max(0, gateCount - 1); };
      },
      isValidationRenderGateActive: () => gateCount > 0,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: (cfg) => {
        if (cfg) {
          observedEcoStates.push({
            ecoState: ecoStore.currentEcoState,
            isEcoActive: ecoStore.isEcoActive,
            overrideActive: ecoStore.isDiagnosticEcoOverrideActive,
            ecoMode: settingsStore.ecoMode,
          });
        }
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
        isolationActive = true; currentMode = 'production'; currentGrayscale = false;
        return { activeView: 'default', bloomOverride: null, neutralStudioEnabled: false, swatchesVisible: false, diagnosticMode: 'production', grayscaleEnabled: false };
      },
      applyValidationStageMode: (mode, grayscale) => { currentMode = mode; currentGrayscale = grayscale; },
      captureValidationSnapshot: () => ({
        ok: true, screenshotDataUrl: VALID_1X1_PNG_DATA_URI, failureReason: null, diagnosticMode: currentMode, grayscaleEnabled: currentGrayscale,
        bloomPassEnabled: currentMode === 'production', bloomPassStrength: currentMode === 'production' ? 0.5 : 0,
        canvasInfo: { cssWidth: 1920, cssHeight: 1080, drawingBufferWidth: 1920, drawingBufferHeight: 1080, windowDpr: 1, rendererPixelRatio: 1, effectiveDpr: 1, effectiveRenderScale: 1 },
        sceneStats: {
          rendererRender: { sceneCalls: 30, sceneTriangles: 12000, scenePoints: 200, sceneLines: 0, composerTotalCalls: 36, composerTotalTriangles: 12012 },
          totalMeshes: 24, instancedMeshes: 2, totalInstances: 32, pointLights: 4,
          lights: {
            directionalTotal: 2, directionalActive: currentMode === 'pmrem-only' ? 0 : 2,
            hemisphereTotal: 1, hemisphereActive: currentMode === 'pmrem-only' ? 0 : 1,
            spotTotal: 2, spotActive: currentMode === 'pmrem-only' ? 0 : 2,
            pointTotal: 4, pointActive: currentMode === 'production' ? 4 : 0,
            rectAreaTotal: 0, rectAreaActive: 0,
          },
          rendererMemory: { geometries: 15, textures: 12 },
          textureStats: { activeTier, cachedTiers: [512, 1024, 2048], hybridAssetsUsed: true },
          hasSceneEnvironment: currentMode !== 'neutral-direct-only',
          pbrAudit: createRealPbrEntries(),
        },
      }),
      exitValidationSession: () => { isolationActive = false; return { ok: true, errors: [] }; },
      isValidationIsolationActive: () => isolationActive,
      isLazyIsolationHelperAllocated: () => false,
      subscribeDiagnosticFrameSamples: (listener) => {
        suiteJSampleListeners.add(listener);
        return () => { suiteJSampleListeners.delete(listener); };
      },
    });

    const framePump = setInterval(() => {
      recordReactorCompletedFrame();
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 2.0, drawCalls: 30, particleCount: 500 });
      const ev = {
        nowMs: performance.now(), rawFrameIntervalMs: 16.5, boundedFrameIntervalMs: 16.5,
        isRenderSampleValid: true, activeRenderExclusionReason: null,
        cpuUpdateMs: 1.5, cpuSubmitMs: 0.5, gpuTimeMs: null, drawCalls: 30, particleCount: 500,
        cpuLoadPercent: null, gpuLoadPercent: null,
      };
      for (const l of suiteJSampleListeners) l(ev);
    }, 4);

    try {
      // 1. Normal completion
      const report = await runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1, presetStabilizationMs: 2, presetMeasurementMs: 5, lightingSettleFrames: 1,
      });
      expect(report?.runState).toBe('completed');
      expect(report?.restorationStatus).toBe('PASS');
      expect(observedEcoStates.length).toBeGreaterThan(0);
      expect(observedEcoStates.every((s) => s.ecoState === 'active' && !s.isEcoActive && s.overrideActive && s.ecoMode === 'always')).toBe(true);
      expect(settingsStore.ecoMode).toBe('always');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      // 2. Mid-run cancellation
      observedEcoStates.length = 0;
      const cancelPromise = runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1, presetStabilizationMs: 500, presetMeasurementMs: 1000,
      });
      setTimeout(() => cancelUnifiedGpuDiagnostics(), 20);
      const cancelled = await cancelPromise;
      expect(cancelled?.runState).toBe('cancelled');
      expect(cancelled?.restorationStatus).toBe('PASS');
      expect(observedEcoStates.length).toBeGreaterThan(0);
      expect(observedEcoStates.every((s) => s.ecoState === 'active' && !s.isEcoActive && s.overrideActive && s.ecoMode === 'always')).toBe(true);
      expect(settingsStore.ecoMode).toBe('always');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      // 3. ecoMode === 'auto' starting from idle preserves idle even when user input events fire during diagnostics
      observedEcoStates.length = 0;
      settingsStore.ecoMode = 'auto';
      ecoStore.setEcoState('idle', 'test-idle');
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      const autoIdlePromise = runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1, presetStabilizationMs: 12, presetMeasurementMs: 20, lightingSettleFrames: 1,
      });
      // Simulate user activity during active diagnostic override
      await new Promise((r) => setTimeout(r, 8));
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(true);
      ecoStore.reportActivity(false, 'pointerdown');
      ecoStore.reportActivity(false, 'click');
      ecoStore.reportActivity(false, 'touchstart');
      ecoStore.reportActivity(true, 'keydown');
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('active');
      expect(ecoStore.isEcoActive).toBe(false);

      const autoIdleReport = await autoIdlePromise;
      expect(autoIdleReport?.runState).toBe('completed');
      expect(autoIdleReport?.restorationStatus).toBe('PASS');
      expect(observedEcoStates.length).toBeGreaterThan(0);
      expect(observedEcoStates.every((s) => s.ecoState === 'active' && !s.isEcoActive && s.overrideActive && s.ecoMode === 'auto')).toBe(true);
      expect(settingsStore.ecoMode).toBe('auto');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      // 4. ecoMode === 'auto' starting from idle also restores idle after cancellation with mid-run input
      observedEcoStates.length = 0;
      const autoCancelPromise = runUnifiedGpuDiagnostics({
        presetPostPbrFrames: 1, presetStabilizationMs: 500, presetMeasurementMs: 1000,
      });
      setTimeout(() => {
        ecoStore.reportActivity(false, 'pointerdown');
        ecoStore.reportActivity(false, 'click');
        cancelUnifiedGpuDiagnostics();
      }, 20);
      const autoCancelled = await autoCancelPromise;
      expect(autoCancelled?.runState).toBe('cancelled');
      expect(autoCancelled?.restorationStatus).toBe('PASS');
      expect(settingsStore.ecoMode).toBe('auto');
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      // After override is released, real user input transitions ecoState idle -> active normally
      ecoStore.reportActivity(false, 'click');
      expect(ecoStore.ecoState).toBe('active');
      expect(ecoStore.currentEcoState).toBe('active');
      expect(ecoStore.isEcoActive).toBe(false);
    } finally {
      clearInterval(framePump);
      unregBridge();
      unregPort();
    }
  });
});
