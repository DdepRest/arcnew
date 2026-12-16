import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { GRAPHICS_PRESETS } from '../../../features/settings/logic/graphics-presets';
import {
  ArcMsaaScenePass,
  ARC098_PIPELINE_FLAGS,
  resetArc098PipelineFlags,
  setArc098PipelineFlags,
} from '../modules/reactor-postfx-msaa';
import {
  ARC_BLOOM_KERNEL_RADII,
  ArcLinearBloomPass,
  computeLinearGaussianKernel,
} from '../modules/reactor-postfx-bloom';
import {
  attachGtaoScissorController,
  computeProjectedGtaoScissor,
  resolveGtaoR174Internals,
} from '../modules/reactor-postfx-scissor';
import { ArcOutputColorGradePass, resolveEffectiveFxaa } from '../modules/reactor-postfx-shaders';
import { createReactorLighting } from '../modules/reactor-lighting';
import {
  bakeInstancedMeshGeometries,
  mergeGeometryBatch,
} from '../modules/reactor-geometry-primitives';
import { ReactorTextureRegistry } from '../modules/reactor-texture-registry';
import { createReactorMaterials } from '../modules/reactor-materials';
import { createReactorParticles } from '../modules/reactor-particles';
import { createReactorParticleFlowController } from '../modules/reactor-particle-flow';
import {
  FloatRingBuffer,
  estimateGpuResourceMemoryBytes,
  buildRuntimeProfilerSnapshot,
} from '../modules/reactor-runtime-profiler-metrics';
import { createReactorRuntimeProfiler } from '../modules/reactor-runtime-profiler';
import { evaluateAntialiasingInvariants } from '../../../features/settings/logic/unified-gpu-diagnostics-phases';

function ensureCanvas2dMock(): void {
  const makeCtx = (canvas: any) => {
    const base: Record<string, any> = {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: canvas.__imageData ?? new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (imgData: ImageData) => {
        canvas.__imageData = imgData.data;
      },
      measureText: () => ({ width: 10 }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
      shadowColor: '',
      shadowBlur: 0,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
    };
    return new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        const fn = vi.fn();
        target[prop as string] = fn;
        return fn;
      },
    });
  };

  if (typeof document === 'undefined') {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          const canvas: any = { width: 256, height: 256 };
          canvas.getContext = () => makeCtx(canvas);
          return canvas;
        }
        return {};
      },
    };
    return;
  }

  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype as any;
    if (!proto.__arc098Mocked) {
      proto.__arc098Mocked = true;
      proto.getContext = function () {
        return makeCtx(this);
      };
    }
  }
}

function createMockRenderer(): THREE.WebGLRenderer {
  const clearColor = new THREE.Color(0x000000);
  let clearAlpha = 1;
  let currentRt: THREE.WebGLRenderTarget | null = null;
  let autoClear = true;
  const renderer: any = {
    domElement: { width: 1280, height: 720 },
    capabilities: { isWebGL2: true, maxSamples: 8, maxTextureSize: 8192, getMaxAnisotropy: () => 16 },
    info: {
      autoReset: true,
      render: { calls: 12, triangles: 8000, points: 500, lines: 0, frame: 1 },
      memory: { geometries: 14, textures: 24 },
      reset: vi.fn(),
    },
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false, type: THREE.PCFSoftShadowMap },
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.06,
    get autoClear() {
      return autoClear;
    },
    set autoClear(v: boolean) {
      autoClear = v;
    },
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: true,
    getRenderTarget: vi.fn(() => currentRt),
    setRenderTarget: vi.fn((rt: THREE.WebGLRenderTarget | null) => {
      currentRt = rt;
    }),
    getClearColor: vi.fn((target: THREE.Color) => target.copy(clearColor)),
    getClearAlpha: vi.fn(() => clearAlpha),
    setClearColor: vi.fn((col: THREE.Color | number, alpha?: number) => {
      if (col instanceof THREE.Color) clearColor.copy(col);
      else clearColor.set(col);
      if (typeof alpha === 'number') clearAlpha = alpha;
    }),
    setClearAlpha: vi.fn((a: number) => {
      clearAlpha = a;
    }),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn(),
    getContext: vi.fn(() => null),
    getPixelRatio: vi.fn(() => 1),
  };
  return renderer as THREE.WebGLRenderer;
}

describe('ARC-098 — Comprehensive Reactor GPU Performance Optimization', () => {
  beforeEach(() => {
    ensureCanvas2dMock();
    resetArc098PipelineFlags();
  });

  // 1. Single-Resolve MSAA & Phase 4 AA Contract
  it('1. validates ArcMsaaScenePass single-resolve MSAA contract, restore, and Phase 4 AA audit', () => {
    expect(ARC098_PIPELINE_FLAGS.singleResolveMsaa).toBe(true);
    setArc098PipelineFlags({ singleResolveMsaa: false });
    expect(ARC098_PIPELINE_FLAGS.singleResolveMsaa).toBe(false);
    resetArc098PipelineFlags();
    expect(ARC098_PIPELINE_FLAGS.singleResolveMsaa).toBe(true);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 100);
    const renderer = createMockRenderer();
    const pass = new ArcMsaaScenePass(scene, camera, 1280, 720, 4, THREE.HalfFloatType);

    expect(pass.needsSwap).toBe(false);
    expect(pass.getSceneTargetSamples()).toBe(4);
    expect(pass.getSceneTargetTextureType()).toBe(THREE.HalfFloatType);

    const readBuf = new THREE.WebGLRenderTarget(1280, 720, { samples: 0, depthBuffer: false, type: THREE.HalfFloatType });
    const writeBuf = new THREE.WebGLRenderTarget(1280, 720, { samples: 0, depthBuffer: false, type: THREE.HalfFloatType });

    pass.render(renderer, writeBuf, readBuf);
    const setTargetCalls = (renderer.setRenderTarget as any).mock.calls.map((c: any[]) => c[0]);
    expect(setTargetCalls[0]).toBe(pass.getSceneMsaaTarget());
    expect(setTargetCalls[1]).toBe(readBuf);
    expect(renderer.autoClear).toBe(true);

    // Context restored rebuilds MSAA target with requested sample count
    const oldTarget = pass.getSceneMsaaTarget();
    pass.handleContextRestored(4);
    expect(pass.getSceneMsaaTarget()).not.toBe(oldTarget);
    expect(pass.getSceneTargetSamples()).toBe(4);

    // Emergency depth fallback activates when targetSamples===0 and readBuffer has depthBuffer===false
    pass.configure(0, THREE.HalfFloatType);
    expect(pass.isEmergencyDepthFallbackActive()).toBe(false);
    pass.render(renderer, writeBuf, readBuf);
    expect(pass.isEmergencyDepthFallbackActive()).toBe(true);
    const depthReadBuf = new THREE.WebGLRenderTarget(1280, 720, { samples: 0, depthBuffer: true, type: THREE.HalfFloatType });
    pass.render(renderer, writeBuf, depthReadBuf);
    expect(pass.isEmergencyDepthFallbackActive()).toBe(false);

    // 3-arg resolveEffectiveFxaa honors hardware MSAA clamp fallback vs Eco intentional off
    expect(resolveEffectiveFxaa(false, 0, 4)).toBe(true);
    expect(resolveEffectiveFxaa(false, 0, 0)).toBe(false);
    expect(resolveEffectiveFxaa(false, 2, 4)).toBe(false);
    expect(resolveEffectiveFxaa(true, 4, 4)).toBe(true);

    // Phase 4 AA audit accepts singleResolveMsaa (sceneTarget=4, RT1=0, RT2=0) AND legacy dual-RT (RT1=4, RT2=4)
    expect(
      evaluateAntialiasingInvariants(
        {
          singleResolveMsaa: true,
          sceneTargetSamples: 4,
          renderTarget1Samples: 0,
          renderTarget2Samples: 0,
          renderTarget1TextureType: THREE.HalfFloatType,
          renderTarget2TextureType: THREE.HalfFloatType,
          fxaaPassEnabled: false,
        },
        4,
        THREE.HalfFloatType,
        false
      )
    ).toBe(true);

    expect(
      evaluateAntialiasingInvariants(
        {
          singleResolveMsaa: false,
          renderTarget1Samples: 4,
          renderTarget2Samples: 4,
          renderTarget1TextureType: THREE.HalfFloatType,
          renderTarget2TextureType: THREE.HalfFloatType,
          fxaaPassEnabled: false,
        },
        4,
        THREE.HalfFloatType,
        false
      )
    ).toBe(true);

    expect(
      evaluateAntialiasingInvariants(
        {
          singleResolveMsaa: true,
          sceneTargetSamples: 4,
          renderTarget1Samples: 4,
          renderTarget2Samples: 0,
          renderTarget1TextureType: THREE.HalfFloatType,
          renderTarget2TextureType: THREE.HalfFloatType,
          fxaaPassEnabled: false,
        },
        4,
        THREE.HalfFloatType,
        false
      )
    ).toBe(false);

    // Idempotent dispose
    pass.dispose();
    pass.dispose();
    readBuf.dispose();
    writeBuf.dispose();
  });

  // 2. Fused Output + ColorGrade + Stage 1 Grayscale
  it('2. validates ArcOutputColorGradePass defines sync, bloom composite, and Stage 1 grayscale compatibility', () => {
    const bloomTex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
    let bloomActive = true;
    const outputPass = new ArcOutputColorGradePass({
      getBloomTexture: () => bloomTex,
      isBloomEnabled: () => bloomActive,
    });
    const proxy = outputPass.createColorGradeProxy();
    const renderer = createMockRenderer();
    const readBuf = new THREE.WebGLRenderTarget(64, 64);
    const writeBuf = new THREE.WebGLRenderTarget(64, 64);

    // Disabling colorGrade proxy sets uGradeEnabled=0 without disabling output pass tone-mapping/sRGB
    proxy.enabled = false;
    expect(proxy.enabled).toBe(false);
    expect(outputPass.uniforms.uGradeEnabled.value).toBe(0.0);
    expect(outputPass.enabled).toBe(true);

    // Stage 1 grayscale uses uSaturation=0 and uVignette alias
    proxy.enabled = true;
    proxy.uniforms.uSaturation.value = 0.0;
    proxy.uniforms.uVignette.value = 0.0;
    expect(outputPass.uniforms.uSaturation.value).toBe(0.0);
    expect(outputPass.uniforms.uVignetteStrength.value).toBe(0.0);

    outputPass.renderToScreen = true;
    outputPass.render(renderer, writeBuf, readBuf);
    expect(outputPass.uniforms.tBloom.value).toBe(bloomTex);
    expect(outputPass.uniforms.uBloomEnabled.value).toBe(1.0);
    expect(outputPass.material.defines).toHaveProperty('ACES_FILMIC_TONE_MAPPING');
    expect(outputPass.material.defines).toHaveProperty('SRGB_TRANSFER');

    bloomActive = false;
    renderer.toneMapping = THREE.AgXToneMapping;
    outputPass.render(renderer, writeBuf, readBuf);
    expect(outputPass.uniforms.uBloomEnabled.value).toBe(0.0);
    expect(outputPass.material.defines).toHaveProperty('AGX_TONE_MAPPING');

    outputPass.dispose();
    bloomTex.dispose();
    readBuf.dispose();
    writeBuf.dispose();
  });

  // 3. Linear-Sampled Gaussian Bloom Math Parity
  it('3. verifies linear-sampled Gaussian bloom tap reduction (65->35, 130->70 H+V) and exact convolution parity', () => {
    let origTotal = 0;
    let optTotal = 0;

    // 1D deterministic signal to verify exact linear-interpolated convolution parity
    const signalLen = 64;
    const signal = new Float64Array(signalLen);
    for (let i = 0; i < signalLen; i++) {
      signal[i] = Math.sin(i * 0.37) * 0.6 + (i === 32 ? 2.5 : 0.15);
    }
    const sampleLinear = (pos: number): number => {
      const clamped = Math.max(0, Math.min(signalLen - 1, pos));
      const i0 = Math.floor(clamped);
      const i1 = Math.min(signalLen - 1, i0 + 1);
      const f = clamped - i0;
      return signal[i0] * (1 - f) + signal[i1] * f;
    };

    for (const r of ARC_BLOOM_KERNEL_RADII) {
      const k = computeLinearGaussianKernel(r);
      origTotal += k.originalTapCount;
      optTotal += k.optimizedTapCount;

      const weightSum = k.centerWeight + 2 * k.weights.reduce((a, b) => a + b, 0);
      expect(weightSum).toBeCloseTo(1.0, 6);

      // Discrete reference convolution at center pixel x=32
      const raw: number[] = [];
      for (let i = 0; i < r; i++) raw.push((0.39894 * Math.exp((-0.5 * i * i) / (r * r))) / r);
      const normDenom = raw[0] + 2 * raw.slice(1).reduce((a, b) => a + b, 0);
      const norm = raw.map((w) => w / normDenom);

      const x = 32;
      let discrete = signal[x] * norm[0];
      for (let i = 1; i < r; i++) discrete += (signal[x + i] + signal[x - i]) * norm[i];

      let linear = signal[x] * k.centerWeight;
      for (let i = 0; i < k.offsets.length; i++) {
        linear += (sampleLinear(x + k.offsets[i]) + sampleLinear(x - k.offsets[i])) * k.weights[i];
      }
      expect(Math.abs(discrete - linear)).toBeLessThan(1e-6);
    }

    expect(origTotal).toBe(65);
    expect(optTotal).toBe(35);
    expect(origTotal * 2).toBe(130);
    expect(optTotal * 2).toBe(70);

    const bloomPass = new ArcLinearBloomPass(new THREE.Vector2(640, 360), 0.25, 0.35, 0.55);
    bloomPass.directCompositeOutput = true;
    expect(bloomPass.getBloomTexture()).toBeInstanceOf(THREE.Texture);
    bloomPass.dispose();
  });

  // 4. GTAO r174 Adapter, Scissor Projection & Exception-Safe excludeFromGtao
  it('4. validates GTAO r174 adapter, scissor bounds, >85% fallback, and exception-safe excludeFromGtao', () => {
    // Missing internals -> safe null fallback
    expect(resolveGtaoR174Internals({} as any)).toBeNull();

    const normalRt = new THREE.WebGLRenderTarget(640, 360);
    const gtaoRt = new THREE.WebGLRenderTarget(640, 360);
    const pdRt = new THREE.WebGLRenderTarget(640, 360);
    const scene = new THREE.Scene();
    const normalMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const glassOverlay = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    glassOverlay.userData.excludeFromGtao = true;
    scene.add(normalMesh, glassOverlay);

    const mockGtaoPass: any = {
      scene,
      normalRenderTarget: normalRt,
      gtaoRenderTarget: gtaoRt,
      pdRenderTarget: pdRt,
      overrideVisibility: vi.fn(),
      restoreVisibility: vi.fn(),
      render: vi.fn(),
    };

    const internals = resolveGtaoR174Internals(mockGtaoPass);
    expect(internals).not.toBeNull();

    const camera = new THREE.PerspectiveCamera(45, 3440 / 1440, 0.5, 500);
    camera.position.set(0, 0, 26);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    // Ultrawide 3440x1440 at half-res (1720x720): reactor occupies compact central region (<85%)
    const rect = computeProjectedGtaoScissor(camera, new THREE.Vector3(0, 0, 0), 6.0, 1720, 720, 24);
    expect(rect.active).toBe(true);
    expect(rect.coverageRatio).toBeLessThan(0.85);
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);

    // Huge radius covering >85% falls back to full viewport (active=false)
    const fullRect = computeProjectedGtaoScissor(camera, new THREE.Vector3(0, 0, 0), 25.0, 1720, 720, 24);
    expect(fullRect.active).toBe(false);

    // Controller applies scissor & hides excludeFromGtao meshes cleanly even if inner pass throws
    const renderer = createMockRenderer();
    const ctrl = attachGtaoScissorController(mockGtaoPass);
    expect(ctrl.isSupported).toBe(true);

    ctrl.updateProjection(camera, new THREE.Vector3(0, 0, 0), 6.0, renderer, true, 24);
    expect(normalRt.scissorTest).toBe(true);
    expect(gtaoRt.scissorTest).toBe(true);
    expect(pdRt.scissorTest).toBe(true);
    expect(renderer.clear).toHaveBeenCalled();

    // Trigger overrideVisibility -> glassOverlay hidden, restoreVisibility -> restored
    mockGtaoPass.overrideVisibility();
    expect(glassOverlay.visible).toBe(false);
    expect(normalMesh.visible).toBe(true);
    mockGtaoPass.restoreVisibility();
    expect(glassOverlay.visible).toBe(true);

    // Exception during overrideVisibility still restores visibility
    const throwingPass: any = {
      scene,
      normalRenderTarget: normalRt,
      gtaoRenderTarget: gtaoRt,
      pdRenderTarget: pdRt,
      overrideVisibility: () => {
        throw new Error('simulated override error');
      },
      restoreVisibility: vi.fn(),
      render: vi.fn(),
    };
    const ctrl2 = attachGtaoScissorController(throwingPass);
    expect(() => throwingPass.overrideVisibility()).toThrow('simulated override error');
    expect(glassOverlay.visible).toBe(true);

    ctrl.dispose();
    ctrl2.dispose();
    normalRt.dispose();
    gtaoRt.dispose();
    pdRt.dispose();
  });

  // 5. Shadow Caching, Chained onAfterShadow Telemetry & Active Light Counts
  it('5. verifies default manual shadow caching, chained onAfterShadow deduplication, and active light counts', () => {
    const scene = new THREE.Scene();
    const renderer = createMockRenderer();
    const lighting = createReactorLighting(scene, 0xef4444);

    expect(lighting.isManualShadowCachingEnabled?.()).toBe(true);
    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.HighFidelity, renderer);
    expect(renderer.shadowMap.autoUpdate).toBe(false);
    expect(renderer.shadowMap.needsUpdate).toBe(true);

    const meshA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const meshB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    meshA.castShadow = true;
    meshB.castShadow = true;
    const prevHookSpy = vi.fn();
    meshA.onAfterShadow = prevHookSpy;
    scene.add(meshA, meshB);

    let frameId = 1;
    const hookedCount = lighting.attachShadowCasterHooks?.(scene, () => frameId) ?? 0;
    expect(hookedCount).toBe(2);

    // Two casters firing in the same frame count as 1 actual shadow map render, preserving original hook
    lighting.recordShadowEligibleFrame?.(renderer);
    meshA.onAfterShadow(renderer, scene, new THREE.PerspectiveCamera(), new THREE.OrthographicCamera(), meshA.geometry, new THREE.MeshDepthMaterial(), null as any);
    meshB.onAfterShadow(renderer, scene, new THREE.PerspectiveCamera(), new THREE.OrthographicCamera(), meshB.geometry, new THREE.MeshDepthMaterial(), null as any);
    expect(prevHookSpy).toHaveBeenCalledTimes(1);

    const tel = lighting.getShadowTelemetry?.();
    expect(tel?.shadowMapActualRenders).toBe(1);
    expect(tel?.shadowRenderEligibleFrames).toBe(1);
    expect(tel?.shadowInvalidationRequests).toBeGreaterThanOrEqual(1);

    // Next frame without shadow render increments eligible frames only
    frameId = 2;
    lighting.recordShadowEligibleFrame?.(renderer);
    expect(lighting.getShadowTelemetry?.().shadowRenderEligibleFrames).toBe(2);
    expect(lighting.getShadowTelemetry?.().shadowMapActualRenders).toBe(1);

    const lights = lighting.getActiveLightCounts?.(scene);
    expect(lights).toBeDefined();
    expect(lights!.directional).toBeGreaterThanOrEqual(4);
    expect(lights!.hemisphere).toBe(1);
    expect(lights!.point).toBeGreaterThanOrEqual(1);
    expect(lights!.totalInScene).toBeGreaterThanOrEqual(6);

    // Dispose restores original onAfterShadow hook cleanly
    lighting.dispose();
    expect(meshA.onAfterShadow).toBe(prevHookSpy);
  });

  // 6. Geometry Welding & Safe InstancedMesh Baking
  it('6. validates mergeGeometryBatch vertex welding (preserving uv/uv2/normals) and bakeInstancedMeshGeometries', () => {
    const parent = new THREE.Group();
    const box1 = new THREE.BoxGeometry(1, 1, 1);
    box1.setAttribute('uv2', new THREE.BufferAttribute(new Float32Array(box1.attributes.uv.array), 2));
    const box2 = new THREE.BoxGeometry(1, 1, 1);
    box2.setAttribute('uv2', new THREE.BufferAttribute(new Float32Array(box2.attributes.uv.array), 2));
    const mat = new THREE.MeshStandardMaterial();
    const m1 = new THREE.Mesh(box1, mat);
    const m2 = new THREE.Mesh(box2, mat);
    m2.position.set(2, 0, 0);
    parent.add(m1, m2);
    parent.updateMatrixWorld(true);

    const merged = mergeGeometryBatch([m1, m2], mat, parent, 'arc-merged-test-weld');
    expect(merged).not.toBeNull();
    expect(merged!.name).toBe('arc-merged-test-weld');
    expect(merged!.geometry.index).not.toBeNull();
    expect(merged!.geometry.attributes.uv).toBeDefined();
    expect(merged!.geometry.attributes.uv2).toBeDefined();
    expect(merged!.geometry.attributes.normal).toBeDefined();
    // Hard box corners stay sharp (24 unique position+normal+uv vertices per box = 48)
    expect(merged!.geometry.attributes.position.count).toBe(48);

    // InstancedMesh baking composes matrixWorld * instanceMatrix without disposing shared source geometry
    const sharedGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const disposeSpy = vi.spyOn(sharedGeo, 'dispose');
    const inst = new THREE.InstancedMesh(sharedGeo, mat, 3);
    inst.position.set(1, 0, 0);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 3; i++) {
      dummy.position.set(i * 2, 0, 0);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    parent.add(inst);

    const baked = bakeInstancedMeshGeometries(inst, parent);
    expect(baked.length).toBe(3);
    expect(disposeSpy).not.toHaveBeenCalled();

    // Verify instance 2 was translated by parent(0) + inst(1) + instance(4) = 5 along X
    baked[2].computeBoundingBox();
    const center = new THREE.Vector3();
    baked[2].boundingBox!.getCenter(center);
    expect(center.x).toBeCloseTo(5.0, 4);

    for (const g of baked) g.dispose();
    merged!.geometry.dispose();
    sharedGeo.dispose();
    mat.dispose();
  });

  // 7. ORM Packing & Safe 2-Tier LRU Eviction
  it('7. validates ORM channel packing (R=AO, G=Roughness), deduplicated VRAM, and safe 2-tier LRU eviction', async () => {
    const registry = new ReactorTextureRegistry();
    const b256 = registry.getBootstrapBundle(4, true);

    // Anodized, brushedTitanium, and carbon share packed ORM texture object for roughness & ao
    expect(b256.anodized.ao).toBe(b256.anodized.roughness);
    expect(b256.brushedTitanium.ao).toBe(b256.brushedTitanium.roughness);
    expect(b256.carbon.ao).toBe(b256.carbon.roughness);
    expect(b256.ceramic.ao).toBeUndefined();
    expect(b256.copper.ao).toBeUndefined();

    // Verify R (AO) and G (Roughness) hold distinct packed channels on anodized ORM
    const ormData = (b256.anodized.roughness.image as any).__imageData as Uint8ClampedArray;
    expect(ormData).toBeInstanceOf(Uint8ClampedArray);
    let rSum = 0;
    let gSum = 0;
    const pixels = ormData.length / 4;
    for (let i = 0; i < pixels; i++) {
      rSum += ormData[i * 4] / 255;
      gSum += ormData[i * 4 + 1] / 255;
    }
    expect(rSum / pixels).toBeGreaterThan(0.8); // AO near 0.90-1.0
    expect(gSum / pixels).toBeCloseTo(0.49, 1); // Anodized roughness ~0.49

    const mats = createReactorMaterials('crimson', b256);

    // Load 512 and 1024 tiers -> cache holds 3 tiers until evictUnusedTiers runs
    const b512 = await new Promise<any>((res) => registry.requestTier(512, 4, true, res));
    mats.applyPbrBundle(b512);
    const b1024 = await new Promise<any>((res) => registry.requestTier(1024, 4, true, res));

    // While pinned for validation session, eviction must NOT evict
    registry.setPinnedForSession(true);
    expect(registry.evictUnusedTiers(mats)).toEqual([]);
    registry.setPinnedForSession(false);

    // While materials still reference b512 and active is 1024, 256 is evicted, leaving max 2 cached tiers (512 & 1024)
    const evicted = registry.evictUnusedTiers(mats);
    expect(evicted).toEqual([256]);
    expect(registry.getCachedTierCount()).toBe(2);

    // Rebind to 1024; still <= 2 cached tiers
    mats.applyPbrBundle(b1024);
    expect(registry.evictUnusedTiers(mats)).toEqual([]);

    mats.dispose();
    registry.disposeAll();
  }, 15000);

  // 8. Particles DynamicDrawUsage, Partial Upload Range & Dead Buffer Removal
  it('8. validates particle DynamicDrawUsage, addUpdateRange partial uploads, and dead buffer removal', () => {
    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    const mats = createReactorMaterials('crimson', null);
    const particles = createReactorParticles(scene, reactorGroup, mats);

    expect(particles.containmentLattice).toBeNull();
    expect(particles.dataNodes).toBeNull();

    for (const sys of [
      particles.dustParticles,
      particles.bokehSystem,
      particles.sparksSystem,
      particles.energySparksSystem,
    ]) {
      const pos = sys.geometry.getAttribute('position') as THREE.BufferAttribute;
      const col = sys.geometry.getAttribute('color') as THREE.BufferAttribute;
      expect(pos.usage).toBe(THREE.DynamicDrawUsage);
      expect(col.usage).toBe(THREE.DynamicDrawUsage);
    }

    const flow = createReactorParticleFlowController(particles);
    const result = flow.updateFrame(0.016, {
      elapsedTime: 1.0,
      state: 'idle',
      voiceState: 'idle',
      envelope: {
        smoothTotal: 0.25,
        smoothBass: 0.2,
        smoothMid: 0.15,
        smoothTreble: 0.1,
      },
      particleDensity: GRAPHICS_PRESETS.Eco.particleDensity,
      coreCenterWorld: { x: 0, y: 0 },
      reducedMotion: false,
      accentColor: new THREE.Color(0xef4444),
      particleIntensity: 0.5,
      signatureEmission: 0.5,
      signatureParticleFocus: 0.5,
      stageRings: 1,
    });
    expect(result.activeCounts.totalActive).toBeGreaterThan(0);

    // Eco preset uses reduced drawRange; updateRanges must cover only activeCount * 3 elements
    const streamPos = particles.sparksSystem.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(streamPos.updateRanges.length).toBe(1);
    expect(streamPos.updateRanges[0].start).toBe(0);
    expect(streamPos.updateRanges[0].count).toBe(particles.sparksSystem.geometry.drawRange.count * 3);

    particles.dispose();
    mats.dispose();
  });

  // 9. Profiler p50, Single-Resolve Memory Estimate & Telemetry Providers
  it('9. validates p50 median, singleResolveMsaa memory delta, and snapshot telemetry providers', () => {
    const ring = new FloatRingBuffer();
    for (const v of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) ring.push(v);
    const dist = ring.summarize();
    expect(dist.p50).toBe(50);
    expect(dist.p95).toBeNull();
    expect(dist.p99).toBeNull();
    expect(dist.avg).toBeCloseTo(55, 4);

    const fullRing = new FloatRingBuffer();
    for (let i = 1; i <= 300; i++) fullRing.push(i);
    const fullDist = fullRing.summarize();
    expect(fullDist.p95).toBe(285);
    expect(fullDist.p99).toBe(297);

    const legacyMem = estimateGpuResourceMemoryBytes({
      composerWidth: 3440,
      composerHeight: 1440,
      composerSamples: 4,
      composerIsHalfFloat: true,
      singleResolveMsaa: false,
      gtaoEnabled: true,
      gtaoWidth: 1720,
      gtaoHeight: 720,
      bloomEnabled: true,
      bloomWidth: 1720,
      bloomHeight: 720,
      bokehAllocated: false,
      shadowEnabled: true,
      shadowMapSize: 2048,
      pmremQuality: 'high',
      texturesBytes: 12_000_000,
    });
    const singleResolveMem = estimateGpuResourceMemoryBytes({
      composerWidth: 3440,
      composerHeight: 1440,
      composerSamples: 4,
      composerIsHalfFloat: true,
      singleResolveMsaa: true,
      gtaoEnabled: true,
      gtaoWidth: 1720,
      gtaoHeight: 720,
      bloomEnabled: true,
      bloomWidth: 1720,
      bloomHeight: 720,
      bokehAllocated: false,
      shadowEnabled: true,
      shadowMapSize: 2048,
      pmremQuality: 'high',
      texturesBytes: 12_000_000,
    });
    expect(singleResolveMem.composerTargetsBytes).toBeLessThan(legacyMem.composerTargetsBytes);
    expect(singleResolveMem.renderTargetsBytes).toBeLessThan(legacyMem.renderTargetsBytes);
    expect(singleResolveMem.texturesBytes).toBe(12_000_000);

    const renderer = createMockRenderer();
    const profiler = createReactorRuntimeProfiler(renderer);
    profiler.setTelemetryProviders?.({
      getShadowTelemetry: () => ({
        manualShadowCachingEnabled: true,
        shadowInvalidationRequests: 2,
        shadowMapActualRenders: 1,
        shadowRenderEligibleFrames: 60,
        hookedShadowCasters: 10,
        currentShadowMapSize: 1024,
      }),
      getActiveLightCounts: () => ({
        hemisphere: 1,
        directional: 4,
        point: 6,
        rectArea: 3,
        totalVisible: 14,
        totalInScene: 14,
      }),
      getAntialiasingSummary: () => ({
        singleResolveMsaa: true,
        requestedMsaaSamples: 4,
        runtimeEffectiveMsaa: 4,
        sceneTargetSamples: 4,
        composerReadSamples: 0,
        composerWriteSamples: 0,
      }),
    });

    const snap = profiler.getSnapshot();
    expect(snap.shadowTelemetry?.shadowMapActualRenders).toBe(1);
    expect(snap.activeLightCounts?.totalVisible).toBe(14);
    expect(snap.antialiasingSummary?.singleResolveMsaa).toBe(true);
    expect(snap.antialiasingSummary?.composerReadSamples).toBe(0);

    // Direct buildRuntimeProfilerSnapshot sanity check
    const emptySnap = buildRuntimeProfilerSnapshot({
      gpuTimerSupported: false,
      gpuTimingMode: 'frame',
      gpuSampleValid: false,
      lastGpuTimeMs: null,
      lastGpuSampleAtMs: null,
      nowMs: 1000,
      gpuSampleMaxAgeMs: 1000,
      rawActiveFrameInterval: dist,
      boundedFrameInterval: dist,
      intervalCounters: {
        allRawIntervalCount: 0,
        allLongStallCount: 0,
        hiddenIntervalCount: 0,
        droppedIntervalCount: 0,
        throttledIntervalCount: 0,
        rawFrameIntervalCount: 0,
        activeLongStallCount: 0,
      },
      cpuUpdate: dist,
      cpuSubmit: dist,
      gpuTime: dist,
      diagnosticPassTimingsMs: {},
      rendererInfo: { calls: 0, triangles: 0, points: 0, lines: 0, geometries: 0, textures: 0 },
      estimatedResourceMemoryBytes: singleResolveMem,
    });
    expect(emptySnap.rawActiveFrameInterval.p50).toBe(50);

    // Transactional mergeGeometryBatch: non-identity targetParent + rollback on singular parent
    const parent = new THREE.Group();
    parent.position.set(10, 5, -3);
    parent.rotation.y = Math.PI / 4;
    parent.scale.set(2, 2, 2);
    const mat = new THREE.MeshStandardMaterial();
    const box1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    box1.position.set(1, 0, 0);
    parent.add(box1);
    const merged = mergeGeometryBatch([box1], mat, parent, 'localMerged');
    expect(merged).not.toBeNull();
    merged!.geometry.computeBoundingBox();
    const center = new THREE.Vector3();
    merged!.geometry.boundingBox!.getCenter(center);
    expect(center.x).toBeCloseTo(1, 3);
    expect(center.y).toBeCloseTo(0, 3);
    expect(center.z).toBeCloseTo(0, 3);

    const singularParent = new THREE.Group();
    singularParent.scale.set(0, 1, 1);
    const intact = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    singularParent.add(intact);
    expect(mergeGeometryBatch([intact], mat, singularParent, 'shouldAbort')).toBeNull();
    expect(intact.parent).toBe(singularParent);

    profiler.dispose();
  });
});
