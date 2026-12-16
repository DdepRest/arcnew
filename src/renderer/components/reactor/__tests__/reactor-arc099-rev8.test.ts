import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as THREE from 'three';
import { createPinia, setActivePinia } from 'pinia';
import { createReactorPostFX } from '../modules/reactor-postfx';
import { setArc098PipelineFlags, resetArc098PipelineFlags } from '../modules/reactor-postfx-msaa';
import { createGraphicsQualityManager } from '../modules/reactor-quality-manager';
import { GRAPHICS_PRESETS, SHOWCASE_CONFIG_OVERRIDE, cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities, SupportedMsaaTier } from '../modules/reactor-gpu-capabilities';
import { useSystemStore, normalizeFetchedSystemMetrics } from '../../../stores/system.store';
import {
  createInitialStages,
  createInitialPresets,
  summarizeBottleneckBuffer,
  chooseRecommendedPreset,
  computeBottleneckDeltas,
} from '../../../features/settings/logic/render-bottleneck-helpers';

function makeMockCaps(maxSamples: SupportedMsaaTier = 8): GpuCapabilities {
  const tiers: SupportedMsaaTier[] = ([2, 4, 8] as const).filter((s) => s <= maxSamples);
  return {
    isWebGL2: true,
    maxTextureSize: 8192,
    maxAnisotropy: 16,
    maxSamples,
    supportedMsaaTiersHalfFloat: maxSamples > 0 ? tiers : [],
    supportedMsaaTiersUnsignedByte: maxSamples > 0 ? tiers : [],
    supportsHalfFloatColorBuffer: true,
    supportsDisjointTimerQuery: true,
    supportsShadows: true,
    vendor: 'NVIDIA Corporation',
    rendererName: 'NVIDIA GeForce RTX 4070',
    isSoftwareGl: false,
  };
}

function makeMockRenderer(maxSamples = 8): THREE.WebGLRenderer {
  let dpr = 1;
  return {
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    getPixelRatio: () => dpr,
    setPixelRatio: (v: number) => { dpr = v; },
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    setSize: vi.fn(),
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280 * dpr, 720 * dpr),
    capabilities: { isWebGL2: true, maxSamples },
    getRenderTarget: () => null,
    setRenderTarget: vi.fn(),
    getClearColor: (c: THREE.Color) => c.setHex(0),
    getClearAlpha: () => 1,
    setClearColor: vi.fn(),
    setClearAlpha: vi.fn(),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn(),
    getContext: () => null,
  } as unknown as THREE.WebGLRenderer;
}

describe('ARC-099 Rev.8 — MSAA DepthBuffer, Lazy GTAO, QualityManager Precedence & Null Telemetry', () => {
  beforeEach(() => {
    resetArc098PipelineFlags();
    setActivePinia(createPinia());
  });

  it('1. enforces Single-Resolve MSAA composer depthBuffer toggles, clamped-MSAA FXAA fallback, and lazy GTAOPass live getter', () => {
    setArc098PipelineFlags({ singleResolveMsaa: true });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 100);
    const renderer = makeMockRenderer(4);
    const caps = makeMockCaps(4);

    // Start in Eco (msaa=0, aoMode='off'): composer needs depthBuffer=true and gtaoPass must stay null
    const postfx = createReactorPostFX(scene, camera, renderer, 1280, 720, GRAPHICS_PRESETS.Eco, caps);
    try {
      expect(postfx.composer.renderTarget1.samples).toBe(0);
      expect(postfx.composer.renderTarget1.depthBuffer).toBe(true);
      expect(postfx.composer.renderTarget2.depthBuffer).toBe(true);
      expect(postfx.gtaoPass).toBeNull();

      // Transition Eco -> Balanced (msaa=2, aoMode='light'): composer drops depthBuffer, GTAO allocates lazily right after ArcMsaaScenePass
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, caps);
      expect(postfx.composer.renderTarget1.samples).toBe(0);
      expect(postfx.composer.renderTarget1.depthBuffer).toBe(false);
      expect(postfx.composer.renderTarget2.depthBuffer).toBe(false);
      expect(postfx.gtaoPass).not.toBeNull();
      expect(postfx.gtaoPass!.enabled).toBe(true);
      const msaaIdx = postfx.composer.passes.findIndex((p) => (p as any)?.name === 'ArcMsaaScenePass');
      const gtaoIdx = postfx.composer.passes.indexOf(postfx.gtaoPass!);
      expect(msaaIdx).toBeGreaterThanOrEqual(0);
      expect(gtaoIdx).toBe(msaaIdx + 1);

      // Transition Balanced -> Cinematic (4x) -> Eco (0x): depthBuffer flips back to true
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
      expect(postfx.composer.renderTarget1.depthBuffer).toBe(false);
      postfx.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Eco, fxaaEnabled: false }, caps);
      expect(postfx.composer.renderTarget1.depthBuffer).toBe(true);
      expect(postfx.composer.renderTarget2.depthBuffer).toBe(true);
      expect(postfx.getAntialiasingState().fxaaPassEnabled).toBe(false); // Requested 0x + fxaa=false -> FXAA stays off

      // Hardware clamp: GPU reports maxSamples=0, config requests 4x with fxaaEnabled=false -> FXAA fallback activates
      const zeroCaps = makeMockCaps(0);
      const clampedUltra = { ...GRAPHICS_PRESETS.Ultra, msaaSamples: 0 as const, fxaaEnabled: false };
      postfx.applyGraphicsConfig(clampedUltra, zeroCaps, { requestedMsaaSamples: 4 });
      expect(postfx.getAntialiasingState().fxaaPassEnabled).toBe(true);
    } finally {
      postfx.dispose();
    }
  });

  it('2. forwards requestedMsaaSamples from all 4 QualityManager precedence sources to PostFX', () => {
    const renderer = makeMockRenderer(8);
    const scene = new THREE.Scene();
    const caps = makeMockCaps(8);
    const applyCalls: Array<{ effMsaa: number; requested?: number }> = [];
    const mockPostfx: any = {
      setAdaptiveOverrides: vi.fn(),
      setHeadroomConfirmed: vi.fn(),
      applyGraphicsConfig: vi.fn((cfg: any, _caps: any, opts?: { requestedMsaaSamples?: number }) => {
        applyCalls.push({ effMsaa: cfg.msaaSamples, requested: opts?.requestedMsaaSamples });
      }),
    };
    const qm = createGraphicsQualityManager({
      renderer,
      scene,
      materials: { applyGraphicsConfig: vi.fn(), applyPbrBundle: vi.fn() } as any,
      lighting: { applyGraphicsConfig: vi.fn() } as any,
      postfx: mockPostfx,
      textureRegistry: {
        mapRequestedResolutionToTier: (r: number) => r,
        requestTier: vi.fn(),
        updateFiltering: vi.fn(),
        setPinnedForSession: vi.fn(),
      } as any,
      studioEnv: { applyQuality: vi.fn(), dispose: vi.fn() } as any,
      initialConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced), // 2x
      capabilities: caps,
    });

    // 1. baseConfig
    expect(applyCalls[applyCalls.length - 1].requested).toBe(GRAPHICS_PRESETS.Balanced.msaaSamples);

    // 2. showcaseOverrideActive overrides baseConfig
    qm.setShowcaseOverride(true);
    expect(applyCalls[applyCalls.length - 1].requested).toBe(SHOWCASE_CONFIG_OVERRIDE.msaaSamples);

    // 3. benchmarkBaseConfig overrides showcaseOverrideActive
    qm.setBenchmarkBaseConfig(cloneGraphicsConfig(GRAPHICS_PRESETS.Eco)); // 0x
    expect(applyCalls[applyCalls.length - 1].requested).toBe(0);

    // 4. transientDiagnosticConfig overrides benchmark & showcase
    qm.setTransientDiagnosticConfig(cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra)); // 8x on cap=8
    expect(applyCalls[applyCalls.length - 1].requested).toBe(GRAPHICS_PRESETS.Ultra.msaaSamples);

    qm.dispose();
  });

  it('3. initializes system.store with null metrics and preserves null for missing hardware sensors', () => {
    const store = useSystemStore();
    expect(store.metrics.cpuLoad).toBeNull();
    expect(store.metrics.memoryUsage).toBeNull();
    expect(store.metrics.temperature).toBeNull();
    expect(store.metrics.cpuTemperature).toBeNull();
    expect(store.metrics.gpuTemperature).toBeNull();
    expect(store.metrics.vramUsedMb).toBeNull();
    expect(store.metrics.vramTotalMb).toBeNull();

    const normalized = normalizeFetchedSystemMetrics({
      cpuLoad: 24,
      memoryUsage: 51,
      temperature: null,
      cpuTemperature: null,
      gpuTemperature: null,
      vramUsedMb: null,
      vramTotalMb: 0, // <= 0 -> treated as unavailable (null)
      uptime: 120,
    });
    expect(normalized.cpuLoad).toBe(24);
    expect(normalized.memoryUsage).toBe(51);
    expect(normalized.temperature).toBeNull();
    expect(normalized.vramTotalMb).toBeNull();
  });

  it('4. initializes bottleneck helpers with nulls and enforces N>=120 / N>=300 percentile thresholds', () => {
    const stages = createInitialStages();
    const presets = createInitialPresets();
    expect(stages[1].avgFps).toBeNull();
    expect(presets.Balanced.p95FrameTimeMs).toBeNull();
    expect(presets.Balanced.p99FrameTimeMs).toBeNull();
    expect(chooseRecommendedPreset(presets).recommendedPreset).toBeNull();
    expect(computeBottleneckDeltas(stages).fps2vs1).toBeNull();

    const smallSamples = Array.from({ length: 50 }, (_, i) => ({
      fps: 60, frameTime: 16 + (i % 5), threeUpdateTime: 2, drawCalls: 40, particleCount: 100, cpu: null, gpu: null,
    }));
    const smallSummary = summarizeBottleneckBuffer(smallSamples);
    expect(smallSummary.p95FrameTimeMs).toBeNull();
    expect(smallSummary.p99FrameTimeMs).toBeNull();
    expect(smallSummary.cpuPercent).toBeNull();

    const largeSamples = Array.from({ length: 300 }, (_, i) => ({
      fps: 60, frameTime: i + 1, threeUpdateTime: 2, drawCalls: 40, particleCount: 100, cpu: 20, gpu: 30,
    }));
    const largeSummary = summarizeBottleneckBuffer(largeSamples);
    expect(largeSummary.p95FrameTimeMs).toBe(285);
    expect(largeSummary.p99FrameTimeMs).toBe(297);
  });
});
