import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import {
  cloneGraphicsConfig,
  GRAPHICS_PRESETS,
  type GraphicsConfig,
} from '../../../features/settings/logic/graphics-presets';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from '../../../features/settings/logic/diagnostic-execution-lock';
import { useSettingsStore } from '../../../features/settings/stores/settings.store';
import {
  getActiveBottleneckStage,
  runDiagnosticSweep,
  runPresetBenchmark,
  setBottleneckStageInternal,
  setDiagnosticStage,
} from '../../../features/settings/composables/useRenderBottleneckDiag';
import {
  resetReactorDiagnosticsRunnerState,
  runReactorDiagnostics,
  useReactorDiagnosticsRunner,
  waitForCompletedReactorFrames,
} from '../../../features/settings/composables/useReactorDiagnosticsRunner';
import { useUIStore } from '../../../stores/ui.store';
import { createReactorLighting } from '../modules/reactor-lighting';
import { createReactorMaterials } from '../modules/reactor-materials';
import { buildReactorGeometry } from '../modules/reactor-geometry';
import { ReactorTextureRegistry } from '../modules/reactor-texture-registry';
import { ColorGradingVignetteShader } from '../modules/reactor-postfx-shaders';
import type { ReactorPostFX } from '../modules/reactor-postfx';
import { attachStage1Diagnostics } from '../modules/reactor-stage1-diagnostics';
import { attachStage1DevDebugBridge } from '../modules/reactor-stage1-debug-bridge';
import { getStage1AutomationController } from '../modules/reactor-stage1-diagnostics-registry';
import {
  captureCurrentGraphicsSnapshot,
  isValidGraphicsConfig,
} from '../modules/reactor-diagnostics-runtime';
import {
  captureStage1FrameSnapshot,
  collectStage1SceneStats,
  isObjectVisibleInHierarchy,
  isValidPngDataUrl,
} from '../modules/reactor-diagnostics-snapshot';
import {
  buildReactorDiagnosticsHtmlReport,
  escapeHtml,
} from '../modules/reactor-diagnostics-report';
import {
  createGraphicsQualityManager,
  type AdaptiveRuntimeOverrides,
} from '../modules/reactor-quality-manager';

// Minimal valid 1x1 PNG Base64 (starts with 89 50 4E 47 0D 0A 1A 0A -> "iVBORw0KGgo")
const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function ensureDomAndCanvasMock() {
  const makeCtx = (canvasObj: any) => {
    const base: Record<string, any> = {
      createImageData: (cw: number, ch: number) => ({
        width: cw,
        height: ch,
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        canvasObj.__imageData = img.data;
      },
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      measureText: () => ({ width: 40 }),
      canvas: canvasObj,
    };
    return new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => {};
      },
    });
  };

  if (typeof globalThis.document === 'undefined') {
    (globalThis as any).document = {
      hidden: false,
      visibilityState: 'visible',
      body: { appendChild: () => {}, removeChild: () => {} },
      createElement: (tag: string) =>
        tag === 'canvas'
          ? {
              width: 256,
              height: 256,
              clientWidth: 256,
              clientHeight: 256,
              toDataURL: () => VALID_PNG_DATA_URL,
              getContext: function () {
                return makeCtx(this);
              },
            }
          : { click: () => {}, style: {} },
    };
  }
}

function createDiagnosticsHarness() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
  const textureRegistry = new ReactorTextureRegistry();
  const materials = createReactorMaterials('crimson');
  const lighting = createReactorLighting(scene, 0xff1e2e);
  buildReactorGeometry(scene, materials, lighting, 'high');

  const prodEnv = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  scene.environment = prodEnv;

  const colorGradePass = new ShaderPass(ColorGradingVignetteShader);
  colorGradePass.enabled = true;
  colorGradePass.uniforms.uContrast.value = 1.045;
  colorGradePass.uniforms.uSaturation.value = 1.05;
  colorGradePass.uniforms.uVignette.value = 0.12;

  const bloomPass = {
    enabled: true,
    strength: 0.2,
    radius: 0.25,
    threshold: 0.68,
    resolution: new THREE.Vector2(640, 360),
    setSize: vi.fn(),
    dispose: vi.fn(),
  } as any;

  let currentRenderTarget: any = null;
  const mockGl = {
    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,
    isContextLost: () => false,
  };

  const mockCanvas = {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    toDataURL: vi.fn(() => VALID_PNG_DATA_URL),
  };

  const renderer = {
    domElement: mockCanvas,
    info: {
      autoReset: true,
      render: {
        calls: 42,
        triangles: 18400,
        points: 204,
        lines: 12,
        frame: 777,
      },
      memory: {
        geometries: 38,
        textures: 19,
      },
      reset: vi.fn(function (this: any) {
        this.render.calls = 0;
        this.render.triangles = 0;
        this.render.points = 0;
        this.render.lines = 0;
      }),
    },
    getContext: () => mockGl,
    getRenderTarget: () => currentRenderTarget,
    setRenderTarget: vi.fn((t: any) => {
      currentRenderTarget = t;
    }),
    getPixelRatio: () => 1.0,
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    compile: vi.fn(),
    shadowMap: { enabled: false, type: THREE.PCFSoftShadowMap, needsUpdate: false },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    render: vi.fn(() => {
      renderer.info.render.calls = 15;
      renderer.info.render.triangles = 12400;
      renderer.info.render.points = 120;
      renderer.info.render.lines = 4;
    }),
  } as unknown as THREE.WebGLRenderer;

  const postfx: ReactorPostFX = {
    composer: {
      render: vi.fn(() => {
        renderer.info.render.calls = 21;
        renderer.info.render.triangles = 12412;
      }),
      renderTarget1: { id: 'rt1' },
      passes: [bloomPass, colorGradePass],
    } as any,
    bloomPass,
    colorGradePass,
    gtaoPass: null,
    bokehPass: null,
    applyGraphicsConfig: vi.fn(),
    setAdaptiveRenderScale: vi.fn(),
    setAdaptiveOverrides: vi.fn(),
    updateSize: vi.fn(),
    getEffectiveDpr: () => 1.0,
    getEffectiveRenderScale: () => 1.0,
    dispose: vi.fn(),
  };

  let leaseActiveInHarness = false;
  const onRenderLeaseChange = vi.fn((active: boolean) => {
    leaseActiveInHarness = active;
  });

  const diag = attachStage1Diagnostics({
    scene,
    camera,
    renderer,
    materials,
    lighting,
    postfx,
    textureRegistry,
    onRenderLeaseChange,
  });
  let cleanupDevBridge: (() => void) | null = attachStage1DevDebugBridge(diag);
  const origDispose = diag.dispose.bind(diag);
  diag.dispose = () => {
    cleanupDevBridge?.();
    cleanupDevBridge = null;
    origDispose();
  };

  const runtimeConfig = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
  let effectiveRenderScale = 1.0;
  let pixelRatio = 1.0;
  let webglState: 'available' | 'lost' | 'unavailable' = 'available';
  let adaptiveOverrides: AdaptiveRuntimeOverrides = {
    renderScale: null,
    disableAo: false,
    bloomResolutionScale: null,
    particleDensityCap: null,
    disableVolumetricRays: false,
    dynamicPointLights: null,
    disableExtraLights: false,
  };

  (window as any).__reactorGpuAudit = {
    vendor: 'NVIDIA Corporation',
    renderer: 'NVIDIA GeForce RTX 4080',
    powerPreference: 'high-performance',
    capabilities: {
      isWebGL2: true,
      isSoftwareGl: false,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      maxSamples: 8,
      maxAnisotropy: 16,
      maxTextureSize: 16384,
      vendor: 'NVIDIA Corporation',
      rendererName: 'NVIDIA GeForce RTX 4080',
    },
    getEffectiveConfig: () => cloneGraphicsConfig(runtimeConfig),
    getEffectiveRenderScale: () => effectiveRenderScale,
    getPixelRatio: () => pixelRatio,
    getAdaptiveOverrides: () => ({ ...adaptiveOverrides }),
    getWebglState: () => webglState,
    getRuntimeDimensions: () => ({
      drawingBufferWidth: mockGl.drawingBufferWidth,
      drawingBufferHeight: mockGl.drawingBufferHeight,
      canvasWidth: mockCanvas.clientWidth,
      canvasHeight: mockCanvas.clientHeight,
      bloomTargetWidth: Math.round(bloomPass.resolution.x),
      bloomTargetHeight: Math.round(bloomPass.resolution.y),
    }),
    getInfo: () => ({
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      points: renderer.info.render.points,
      lines: renderer.info.render.lines,
      frame: renderer.info.render.frame,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    }),
  };

  const cleanup = () => {
    diag.dispose();
    lighting.dispose();
    materials.dispose();
    textureRegistry.disposeAll();
    colorGradePass.dispose();
    prodEnv.dispose();
  };

  return {
    scene,
    camera,
    renderer,
    mockGl,
    mockCanvas,
    materials,
    lighting,
    postfx,
    colorGradePass,
    bloomPass,
    textureRegistry,
    diag,
    onRenderLeaseChange,
    isLeaseActive: () => leaseActiveInHarness,
    setRuntimeScale: (s: number) => {
      effectiveRenderScale = s;
    },
    setWebglState: (st: 'available' | 'lost' | 'unavailable') => {
      webglState = st;
    },
    setAdaptive: (o: Partial<AdaptiveRuntimeOverrides>) => {
      adaptiveOverrides = { ...adaptiveOverrides, ...o };
    },
    replaceAdaptive: (next: AdaptiveRuntimeOverrides) => {
      adaptiveOverrides = { ...next };
    },
    cleanup,
  };
}

describe('ARC-065 — One-Click Automated Reactor Diagnostics (Rev 9)', () => {
  let prevWindow: any;
  let frameTickerId: any = null;

  beforeEach(() => {
    ensureDomAndCanvasMock();
    prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      devicePixelRatio: 1.0,
      __reactorFrameCount: 10,
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    };
    (globalThis as any).__isWebglContextLost = { value: false };
    setActivePinia(createPinia());
    releaseDiagnosticExecutionLock('arc065');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('bottleneck-sweep');
    setBottleneckStageInternal('auto');
    resetReactorDiagnosticsRunnerState();
  });

  afterEach(() => {
    if (frameTickerId) {
      clearInterval(frameTickerId);
      frameTickerId = null;
    }
    releaseDiagnosticExecutionLock('arc065');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('bottleneck-sweep');
    (globalThis as any).window = prevWindow;
  });

  it('1. validates all 28 real GraphicsConfig fields and rejects legacy/invented schemas', () => {
    expect(isValidGraphicsConfig(GRAPHICS_PRESETS.Eco)).toBe(true);
    expect(isValidGraphicsConfig(GRAPHICS_PRESETS.Balanced)).toBe(true);
    expect(isValidGraphicsConfig(GRAPHICS_PRESETS.Cinematic)).toBe(true);

    // Rejects invalid enum values from wrong schemas
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, pmremQuality: 'ultra' })
    ).toBe(false);
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, aoMode: 'ssao-lite' })
    ).toBe(false);
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, dynamicPointLights: 'minimal' })
    ).toBe(false);
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, particleDensity: 140 })
    ).toBe(false);
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, targetDpr: 1.5 })
    ).toBe(false);
    expect(
      isValidGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, glslPlasmaShader: 'yes' })
    ).toBe(false);
  });

  it('2. separates internal Stage1AutomationController from public window.__reactorStage1Debug and blocks manual overrides during automated runs', () => {
    const h = createDiagnosticsHarness();
    const pub = (window as any).__reactorStage1Debug;
    const internal = getStage1AutomationController();

    expect(pub).toBeDefined();
    expect(internal).toBeDefined();

    // Automation and render-lease methods must NOT exist on public window.__reactorStage1Debug
    expect(pub.beginAutomatedRun).toBeUndefined();
    expect(pub.applyAutomatedStageMode).toBeUndefined();
    expect(pub.restoreAutomatedRun).toBeUndefined();
    expect(pub.acquireRenderLease).toBeUndefined();
    expect(pub.releaseRenderLease).toBeUndefined();

    // Set initial manual overrides before automated run
    pub.setView('oblique');
    pub.setBloomOverride(false);
    pub.setDiagnosticMode('pmrem-only');

    const snap = internal!.beginAutomatedRun();
    expect(snap.activeView).toBe('oblique');
    expect(snap.bloomOverride).toBe(false);
    expect(snap.diagnosticMode).toBe('pmrem-only');

    // Manual DevTools commands are blocked during automated run
    expect(pub.setDiagnosticMode('neutral-direct-only')).toBe('production');
    expect(pub.setGrayscaleMode(true)).toBe(false);
    expect(pub.setBloomOverride(true)).toBeNull();
    expect(pub.setView('chamber')).toBe('default');

    // Internal controller can change stage mode without immediate render
    internal!.applyAutomatedStageMode('neutral-direct-only', true);
    expect(pub.getDiagnosticMode()).toBe('neutral-direct-only');
    expect(pub.isGrayscaleMode()).toBe(true);

    // Restore automated run restores exact pre-run manual overrides
    const rest = internal!.restoreAutomatedRun(snap);
    expect(rest.ok).toBe(true);
    expect(pub.getDiagnosticMode()).toBe('pmrem-only');
    expect(pub.isGrayscaleMode()).toBe(false);

    // Manual commands work again after restoration
    expect(pub.setDiagnosticMode('neutral-combined')).toBe('neutral-combined');
    h.cleanup();
  });

  it('3. unconditionally restores renderer.info.render counters, autoReset, and renderTarget on both success and failure', () => {
    const h = createDiagnosticsHarness();
    const initialTarget = { id: 'original-target' } as any;
    h.renderer.setRenderTarget(initialTarget);
    h.renderer.info.autoReset = true;
    h.renderer.info.render.calls = 88;
    h.renderer.info.render.triangles = 54321;
    h.renderer.info.render.points = 333;
    h.renderer.info.render.lines = 19;
    h.renderer.info.render.frame = 901;

    // A) Successful measurement
    const stats = collectStage1SceneStats({
      scene: h.scene,
      camera: h.camera,
      renderer: h.renderer,
      materials: h.materials,
      lighting: h.lighting,
      postfx: h.postfx,
      textureRegistry: h.textureRegistry,
    });

    expect(stats.rendererRender.sceneCalls).toBe(15);
    expect(stats.rendererRender.composerTotalCalls).toBe(21);
    // Original renderer.info counters and target MUST be restored unconditionally
    expect(h.renderer.getRenderTarget()).toBe(initialTarget);
    expect(h.renderer.info.autoReset).toBe(true);
    expect(h.renderer.info.render.calls).toBe(88);
    expect(h.renderer.info.render.triangles).toBe(54321);
    expect(h.renderer.info.render.points).toBe(333);
    expect(h.renderer.info.render.lines).toBe(19);
    expect(h.renderer.info.render.frame).toBe(901);

    // B) Failed measurement (composer throws)
    (h.postfx.composer.render as any).mockImplementationOnce(() => {
      throw new Error('Simulated composer error');
    });
    const snap = captureStage1FrameSnapshot(
      {
        scene: h.scene,
        camera: h.camera,
        renderer: h.renderer,
        materials: h.materials,
        lighting: h.lighting,
        postfx: h.postfx,
        textureRegistry: h.textureRegistry,
      },
      { diagnosticMode: 'production', grayscaleEnabled: false }
    );
    expect(snap.ok).toBe(false);
    expect(h.renderer.getRenderTarget()).toBe(initialTarget);
    expect(h.renderer.info.autoReset).toBe(true);
    expect(h.renderer.info.render.calls).toBe(88);
    expect(h.renderer.info.render.triangles).toBe(54321);

    h.cleanup();
  });

  it('4. validates PNG Data URLs including 8-byte PNG signature and rejects zero drawing buffer without canvas fallback', () => {
    expect(isValidPngDataUrl(VALID_PNG_DATA_URL)).toBe(true);
    expect(isValidPngDataUrl('data:image/jpeg;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB')).toBe(false);
    // Valid base64 length, but wrong 8-byte header (not PNG 89 50 4E 47 0D 0A 1A 0A)
    expect(
      isValidPngDataUrl('data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    ).toBe(false);

    const h = createDiagnosticsHarness();
    // Simulate zero drawingBufferWidth while canvas.width is still 1280
    h.mockGl.drawingBufferWidth = 0;
    h.mockCanvas.width = 1280;

    const settingsStore = useSettingsStore();
    const runtimeSnap = captureCurrentGraphicsSnapshot(settingsStore);
    expect(runtimeSnap.runtimeConfigAvailable).toBe(false);

    const frameSnap = captureStage1FrameSnapshot(
      {
        scene: h.scene,
        camera: h.camera,
        renderer: h.renderer,
        materials: h.materials,
        lighting: h.lighting,
        postfx: h.postfx,
        textureRegistry: h.textureRegistry,
      },
      { diagnosticMode: 'production', grayscaleEnabled: false }
    );
    expect(frameSnap.ok).toBe(false);
    expect(frameSnap.screenshotDataUrl).toBeNull();
    expect(frameSnap.failureReason).toContain('zero dimensions');

    h.cleanup();
  });

  it('5. counts 5 light classes with full ancestor hierarchy visibility and returns defensive copies from qualityManager', () => {
    const h = createDiagnosticsHarness();
    const parentGroup = new THREE.Group();
    const childPoint = new THREE.PointLight(0xffffff, 2.0);
    parentGroup.add(childPoint);
    h.scene.add(parentGroup);

    expect(isObjectVisibleInHierarchy(childPoint)).toBe(true);
    const statsBefore = collectStage1SceneStats({
      scene: h.scene,
      camera: h.camera,
      renderer: h.renderer,
      materials: h.materials,
      lighting: h.lighting,
      postfx: h.postfx,
      textureRegistry: h.textureRegistry,
    });
    // Studio rig has 4 DirectionalLights (keyLight, fillLight, topSpot, neutralRimLight) and 1 HemisphereLight
    expect(statsBefore.lights.directionalTotal).toBe(4);
    expect(statsBefore.lights.directionalActive).toBe(4);
    expect(statsBefore.lights.hemisphereTotal).toBe(1);
    expect(statsBefore.lights.hemisphereActive).toBe(1);

    parentGroup.visible = false;
    expect(isObjectVisibleInHierarchy(childPoint)).toBe(false);
    const statsAfter = collectStage1SceneStats({
      scene: h.scene,
      camera: h.camera,
      renderer: h.renderer,
      materials: h.materials,
      lighting: h.lighting,
      postfx: h.postfx,
      textureRegistry: h.textureRegistry,
    });
    expect(statsAfter.lights.pointActive).toBe(statsBefore.lights.pointActive - 1);

    // Defensive copies on GraphicsQualityManager
    const compileSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'compileEquirectangularShader')
      .mockImplementation(() => {});
    const fromSceneSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockImplementation(() => new THREE.WebGLRenderTarget(16, 16));
    const pmremDisposeSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'dispose')
      .mockImplementation(() => {});

    const qm = createGraphicsQualityManager({
      renderer: h.renderer,
      scene: h.scene,
      materials: h.materials,
      lighting: h.lighting,
      postfx: h.postfx,
      textureRegistry: h.textureRegistry,
      initialConfig: GRAPHICS_PRESETS.Balanced,
      capabilities: (window as any).__reactorGpuAudit.capabilities,
    });
    const cfgCopy = qm.getEffectiveConfig();
    cfgCopy.envMapIntensity = 999;
    expect(qm.getEffectiveConfig().envMapIntensity).toBe(GRAPHICS_PRESETS.Balanced.envMapIntensity);

    const ovCopy = qm.getAdaptiveOverrides();
    ovCopy.renderScale = 0.5;
    expect(qm.getAdaptiveOverrides().renderScale).toBeUndefined();

    qm.dispose();
    compileSpy.mockRestore();
    fromSceneSpy.mockRestore();
    pmremDisposeSpy.mockRestore();
    h.cleanup();
  });

  it('6. executes all 5 automated stages from Settings tab via DEV Render Lease without changing activeTab and restores state', async () => {
    const h = createDiagnosticsHarness();
    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    uiStore.activeTab = 'settings';

    // Pre-set manual overrides and bottleneck stage
    (window as any).__reactorStage1Debug.setDiagnosticMode('pmrem-only');
    setDiagnosticStage(3);
    expect(getActiveBottleneckStage()).toBe(3);

    // Simulate background RAF loop ticking when DEV Render Lease is active
    frameTickerId = setInterval(() => {
      if (h.isLeaseActive()) {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }, 10);

    const report = await runReactorDiagnostics();
    expect(report).not.toBeNull();
    expect(report!.overallStatus).toBe('PASS');
    expect(report!.restorationStatus).toBe('PASS');
    expect(report!.stages.length).toBe(5);
    expect(report!.stages.every((s) => s.status === 'PASS')).toBe(true);
    expect(report!.stages.every((s) => s.endFrameCount >= s.startFrameCount + 2)).toBe(true);

    // activeTab was never modified
    expect(uiStore.activeTab).toBe('settings');
    // User graphics preset was never modified
    expect(settingsStore.graphicsPreset).toBe('Balanced');
    // Lease was acquired and unconditionally released
    expect(h.onRenderLeaseChange).toHaveBeenCalledWith(true);
    expect(h.isLeaseActive()).toBe(false);
    // Pre-run diagnostic mode and bottleneck stage restored
    expect((window as any).__reactorStage1Debug.getDiagnosticMode()).toBe('pmrem-only');
    expect(getActiveBottleneckStage()).toBe(3);

    h.cleanup();
  });

  it('7. enforces shared execution lock against runPresetBenchmark, runDiagnosticSweep, and setDiagnosticStage', async () => {
    const h = createDiagnosticsHarness();
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Balanced');

    // When preset-benchmark holds the lock, ARC-065 refuses to start without touching state
    expect(tryAcquireDiagnosticExecutionLock('preset-benchmark')).toBe(true);
    const blockedReport = await runReactorDiagnostics();
    expect(blockedReport).toBeNull();
    expect(useReactorDiagnosticsRunner().lastError.value).toContain('already running');
    releaseDiagnosticExecutionLock('preset-benchmark');

    // When ARC-065 holds the lock, setDiagnosticStage, runPresetBenchmark, and runDiagnosticSweep are blocked
    expect(tryAcquireDiagnosticExecutionLock('arc065')).toBe(true);
    setDiagnosticStage(2);
    expect(getActiveBottleneckStage()).toBe('auto');

    await runPresetBenchmark();
    await runDiagnosticSweep();
    expect(settingsStore.graphicsPreset).toBe('Balanced');
    releaseDiagnosticExecutionLock('arc065');
    expect(getDiagnosticLockOwner()).toBeNull();

    h.cleanup();
  });

  it('8. detects mid-run CONFIG_DRIFT (resolution/scale change), invalidates screenshot, marks remaining stages SKIPPED, and yields PARTIAL', async () => {
    const h = createDiagnosticsHarness();
    const controller = getStage1AutomationController()!;
    let stageCaptures = 0;
    const origCapture = controller.captureStageSnapshot.bind(controller);
    controller.captureStageSnapshot = () => {
      stageCaptures++;
      const res = origCapture();
      // On Stage 3 capture, mutate runtime drawingBufferWidth right before Checkpoint C
      if (stageCaptures === 3) {
        h.mockGl.drawingBufferWidth = 960;
      }
      return res;
    };

    frameTickerId = setInterval(() => {
      if (h.isLeaseActive()) {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }, 10);

    const report = await runReactorDiagnostics();
    expect(report).not.toBeNull();
    expect(report!.overallStatus).toBe('PARTIAL');
    expect(report!.configDriftDetected).toBe(true);
    expect(report!.stages[0].status).toBe('PASS');
    expect(report!.stages[1].status).toBe('PASS');
    expect(report!.stages[2].status).toBe('CONFIG_DRIFT');
    expect(report!.stages[2].screenshotDataUrl).toBeNull();
    expect(report!.stages[3].status).toBe('SKIPPED');
    expect(report!.stages[4].status).toBe('SKIPPED');

    h.cleanup();
  });

  it('9. marks all 5 stages SKIPPED and overall FAIL when baseline runtime telemetry is unavailable (no Store fallback)', async () => {
    const h = createDiagnosticsHarness();
    // Simulate __reactorGpuAudit.getEffectiveConfig returning null (qualityManager unavailable)
    (window as any).__reactorGpuAudit.getEffectiveConfig = () => null;

    frameTickerId = setInterval(() => {
      if (h.isLeaseActive()) {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }, 10);

    const report = await runReactorDiagnostics();
    expect(report).not.toBeNull();
    expect(report!.overallStatus).toBe('FAIL');
    expect(report!.baselineRuntimeAvailable).toBe(false);
    expect(report!.stages.every((s) => s.status === 'SKIPPED')).toBe(true);

    h.cleanup();
  });

  it('10. forces overall status to FAIL if any restoration category fails even after 5 PASS stages', async () => {
    const h = createDiagnosticsHarness();

    frameTickerId = setInterval(() => {
      if (h.isLeaseActive()) {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }, 10);

    // Make final restoration render throw after the 5 stages complete
    let renderCalls = 0;
    (h.postfx.composer.render as any).mockImplementation(() => {
      renderCalls++;
      // 5 stages call collectStage1SceneStats -> composer.render() once each (calls 1..5);
      // call 6 is Category 6 (Final Render) inside restoreAutomatedRun
      if (renderCalls >= 6) {
        throw new Error('Simulated restoration final render failure');
      }
    });

    const report = await runReactorDiagnostics();
    expect(report).not.toBeNull();
    expect(report!.stages.every((s) => s.status === 'PASS')).toBe(true);
    expect(report!.restorationStatus).toBe('FAIL');
    expect(report!.restorationErrors.length).toBeGreaterThan(0);
    // Restoration error MUST prevent overall PASS
    expect(report!.overallStatus).toBe('FAIL');
    expect(h.isLeaseActive()).toBe(false);
    expect(getDiagnosticLockOwner()).toBeNull();

    h.cleanup();
  });

  it('11. relative waitForCompletedReactorFrames enforces startFrameCount + 2 and handles timeout/context loss', async () => {
    (window as any).__reactorFrameCount = 50;
    // Counter already >= 2, but waitForCompletedReactorFrames must wait for 50 + 2 = 52!
    const timeoutRes = await waitForCompletedReactorFrames(50, 2, 60);
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.failureReason).toContain('Timed out');

    (globalThis as any).__isWebglContextLost.value = true;
    const lostRes = await waitForCompletedReactorFrames(50, 2, 500);
    expect(lostRes.ok).toBe(false);
    expect(lostRes.failureReason).toContain('WebGL context lost');
  });

  it('12. escapes all dynamic HTML report fields against XSS and enforces PNG whitelist on stage images', async () => {
    const h = createDiagnosticsHarness();
    (window as any).__reactorGpuAudit.renderer = '<script>alert("xss-gpu")</script>';

    frameTickerId = setInterval(() => {
      if (h.isLeaseActive()) {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }, 10);

    const report = await runReactorDiagnostics();
    expect(report).not.toBeNull();
    report!.warnings.push('<img src=x onerror=alert(1)>');
    // Tamper stage 2 screenshot with malicious URL
    report!.stages[1].screenshotDataUrl = 'javascript:alert(1)';

    const html = buildReactorDiagnosticsHtmlReport(report!);
    expect(html).not.toContain('<script>alert("xss-gpu")</script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss-gpu&quot;)&lt;/script&gt;');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('src="javascript:alert(1)"');
    expect(escapeHtml(`"a"&'b'<c>`)).toBe('&quot;a&quot;&amp;&#39;b&#39;&lt;c&gt;');

    h.cleanup();
  });

  it('13. verifyProductionBundleDir passes on clean production bundle and detects leaked ARC-065 signatures while ignoring .map files', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { verifyProductionBundleDir } = await import('../../../../../scripts/verify-arc065-prod-bundle.js');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc065-bundle-test-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'index.js'), 'console.log("clean production bundle");');
      // .map files must be ignored even if they mention diagnostic identifiers
      fs.writeFileSync(path.join(tmpDir, 'index.js.map'), '{"names":["__reactorStage1Debug","Run Reactor Diagnostic"]}');
      const cleanRes = verifyProductionBundleDir(tmpDir);
      expect(cleanRes.ok).toBe(true);

      // Leaked signature in .js must fail
      fs.writeFileSync(path.join(tmpDir, 'leaked.js'), 'const x = "Run Reactor Diagnostic";');
      const leakedRes = verifyProductionBundleDir(tmpDir);
      expect(leakedRes.ok).toBe(false);
      expect(leakedRes.violations.some((v: string) => v.includes('Run Reactor Diagnostic'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('14. ARC-120: normalizes, validates, isolates, fingerprints, and escapes dynamicPointLights in diagnostics', async () => {
    const h = createDiagnosticsHarness();
    try {
      const settingsStore = useSettingsStore();
      settingsStore.applyGraphicsPreset('Balanced');
      const storeSource = {
        graphicsPreset: settingsStore.graphicsPreset,
        graphicsQuality: settingsStore.graphicsQuality,
        showcaseActive: settingsStore.showcaseActive,
        graphicsConfig: settingsStore.graphicsConfig,
      };
      const baseBridge = (window as any).__reactorGpuAudit;

      // A. Normalization: missing property -> null, explicit null -> null, valid tiers preserved
      h.replaceAdaptive({
        renderScale: null,
        disableAo: false,
        bloomResolutionScale: null,
        particleDensityCap: null,
        disableVolumetricRays: false,
        disableExtraLights: false,
      });
      const omittedSnap = captureCurrentGraphicsSnapshot(storeSource, baseBridge);
      expect(omittedSnap.runtimeConfigAvailable).toBe(true);
      expect(omittedSnap.runtimeParameters?.adaptiveOverrides.dynamicPointLights).toBeNull();

      h.setAdaptive({ dynamicPointLights: null });
      const nullSnap = captureCurrentGraphicsSnapshot(storeSource, baseBridge);
      expect(nullSnap.runtimeConfigAvailable).toBe(true);
      expect(nullSnap.runtimeParameters?.adaptiveOverrides.dynamicPointLights).toBeNull();

      for (const tier of ['eco', 'standard', 'full'] as const) {
        h.setAdaptive({ dynamicPointLights: tier });
        const snap = captureCurrentGraphicsSnapshot(storeSource, baseBridge);
        expect(snap.runtimeConfigAvailable).toBe(true);
        expect(snap.runtimeParameters?.adaptiveOverrides.dynamicPointLights).toBe(tier);
      }

      // B. Validation: reject invalid types and unsupported tier strings
      const invalidValues: unknown[] = [123, true, {}, '', 'ECO', 'minimal'];
      for (const invalidValue of invalidValues) {
        const invalidBridge = {
          ...baseBridge,
          getAdaptiveOverrides: () => ({
            renderScale: null,
            disableAo: false,
            bloomResolutionScale: null,
            particleDensityCap: null,
            disableVolumetricRays: false,
            disableExtraLights: false,
            dynamicPointLights: invalidValue,
          }),
        };
        const invalidSnap = captureCurrentGraphicsSnapshot(storeSource, invalidBridge);
        expect(invalidSnap.runtimeConfigAvailable).toBe(false);
        expect(invalidSnap.runtimeParameters).toBeNull();
        expect(invalidSnap.runtimeTelemetryError).toContain('adaptiveOverrides');
      }

      // C. Independence from disableExtraLights
      const independenceCases: Array<{
        dynamicPointLights: 'eco' | 'standard' | null;
        disableExtraLights: boolean;
      }> = [
        { dynamicPointLights: 'eco', disableExtraLights: false },
        { dynamicPointLights: null, disableExtraLights: true },
        { dynamicPointLights: 'standard', disableExtraLights: true },
      ];
      for (const c of independenceCases) {
        h.replaceAdaptive({
          renderScale: null,
          disableAo: false,
          bloomResolutionScale: null,
          particleDensityCap: null,
          disableVolumetricRays: false,
          dynamicPointLights: c.dynamicPointLights,
          disableExtraLights: c.disableExtraLights,
        });
        const snap = captureCurrentGraphicsSnapshot(storeSource, baseBridge);
        expect(snap.runtimeConfigAvailable).toBe(true);
        expect(snap.runtimeParameters?.adaptiveOverrides.dynamicPointLights).toBe(
          c.dynamicPointLights
        );
        expect(snap.runtimeParameters?.adaptiveOverrides.disableExtraLights).toBe(
          c.disableExtraLights
        );
      }

      // D. Fingerprint: changing only dynamicPointLights from null -> 'eco' changes fingerprint
      h.replaceAdaptive({
        renderScale: null,
        disableAo: false,
        bloomResolutionScale: null,
        particleDensityCap: null,
        disableVolumetricRays: false,
        dynamicPointLights: null,
        disableExtraLights: false,
      });
      const beforeFp = captureCurrentGraphicsSnapshot(storeSource, baseBridge);

      h.setAdaptive({ dynamicPointLights: 'eco' });
      const afterFp = captureCurrentGraphicsSnapshot(storeSource, baseBridge);

      expect(beforeFp.runtimeConfigAvailable).toBe(true);
      expect(afterFp.runtimeConfigAvailable).toBe(true);
      expect(afterFp.runtimeEffectiveConfig).toEqual(beforeFp.runtimeEffectiveConfig);
      expect(afterFp.fingerprint).not.toBe(beforeFp.fingerprint);

      // E. HTML serialization: verify escaped HTML entities (not unescaped JSON quotes)
      frameTickerId = setInterval(() => {
        if (h.isLeaseActive()) {
          (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
        }
      }, 10);

      const report = await runReactorDiagnostics();
      expect(report).not.toBeNull();
      const html = buildReactorDiagnosticsHtmlReport(report!);
      expect(html).toContain('&quot;dynamicPointLights&quot;:&quot;eco&quot;');
      expect(html).toContain('&quot;disableExtraLights&quot;:false');
      expect(html).not.toContain('"dynamicPointLights":"eco"');
    } finally {
      h.cleanup();
    }
  });
});
