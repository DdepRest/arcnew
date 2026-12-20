import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  ARC_BLOOM_KERNEL_RADII,
  ArcLinearBloomPass,
  buildLinearBlurFragmentShader,
  computeBloomCompositeWeights,
  computeLinearGaussianKernel,
} from '../modules/reactor-postfx-bloom';
import {
  createCoreVolumetricRays,
  updateCoreVolumetricRays,
} from '../modules/reactor-volumetric-rays';
import { computeReactorGtaoWorldBounds } from '../modules/reactor-state-driver-dirty';
import { createReactorParticleFlowController } from '../modules/reactor-particle-flow';
import { createReactorParticles } from '../modules/reactor-particles';
import { createReactorMaterials } from '../modules/reactor-materials';
import { createReactorLighting } from '../modules/reactor-lighting';
import { buildReactorGeometry } from '../modules/reactor-geometry';
import { createReactorStateDriver } from '../modules/reactor-state-driver';
import { ReactorTextureRegistry } from '../modules/reactor-texture-registry';
import { clearStaticTextureCache } from '../reactorTextures';
import { GRAPHICS_PRESETS, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';

function ensureCanvas2dMock(): void {
  const makeCtx = (canvas: any) => {
    const base: Record<string, any> = {
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: canvas.__imageData ?? new Uint8ClampedArray(w * h * 4) }),
      putImageData: (imgData: ImageData) => { canvas.__imageData = imgData.data; },
      measureText: () => ({ width: 16 }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      canvas,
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
      createElement: (tag: string) => (tag === 'canvas' ? { width: 256, height: 256, getContext() { return makeCtx(this); } } : {}),
    };
    return;
  }
  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype as any;
    proto.getContext = function () { return makeCtx(this); };
  }
}

function expandThreeShaderIncludes(glsl: string): string {
  let out = glsl;
  for (let pass = 0; pass < 6; pass++) {
    const next = out.replace(/#include\s+<([^>]+)>/g, (_m, name: string) => THREE.ShaderChunk[name] ?? '');
    if (next === out) break;
    out = next;
  }
  return out;
}

function stripIfdefBlock(glsl: string, macro: string): string {
  const lines = glsl.split('\n');
  const out: string[] = [];
  const stack: Array<{ active: boolean; isTarget: boolean }> = [];
  const isActive = () => stack.every((s) => s.active);
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#if(def|ndef)?\b/.test(trimmed)) {
      const isTarget = trimmed === `#ifdef ${macro}` || trimmed === `#if defined(${macro})`;
      stack.push({ active: !isTarget, isTarget });
      continue;
    }
    if (trimmed === '#else' && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.isTarget) top.active = true;
      continue;
    }
    if (trimmed === '#endif' && stack.length > 0) {
      stack.pop();
      continue;
    }
    if (isActive()) out.push(line);
  }
  return out.join('\n');
}

function makeParticleInput(particleDensity = 80) {
  return {
    elapsedTime: 1.25,
    state: 'listening',
    voiceState: 'LISTENING',
    envelope: { smoothTotal: 0.4, smoothBass: 0.3, smoothMid: 0.25, smoothTreble: 0.2 },
    particleDensity,
    coreCenterWorld: { x: 0, y: 0 },
    reducedMotion: false,
    accentColor: new THREE.Color(0xef4444),
    particleIntensity: 1.0,
    signatureEmission: 1.0,
    signatureParticleFocus: 1.0,
    stageRings: 1.0,
  };
}

function createMockRenderer(): THREE.WebGLRenderer {
  let rt: THREE.WebGLRenderTarget | null = null;
  let autoClear = true;
  return {
    get autoClear() { return autoClear; },
    set autoClear(v: boolean) { autoClear = v; },
    getRenderTarget: vi.fn(() => rt),
    setRenderTarget: vi.fn((next: THREE.WebGLRenderTarget | null) => { rt = next; }),
    render: vi.fn(),
    getContext: vi.fn(() => ({ isContextLost: () => false })),
  } as unknown as THREE.WebGLRenderer;
}

describe('ARC-119 — Consolidated Lossless Reactor Runtime Optimization', () => {
  beforeEach(() => {
    ensureCanvas2dMock();
    clearStaticTextureCache();
  });

  afterEach(() => {
    clearStaticTextureCache();
  });

  it('K1: bakes exact Gaussian kernel constants, hoists texelStep, and preserves composite vec4 alpha', () => {
    for (const radius of ARC_BLOOM_KERNEL_RADII) {
      const kernel = computeLinearGaussianKernel(radius);
      const glsl = buildLinearBlurFragmentShader(kernel);
      expect(glsl.match(/direction \* invSize/g)?.length).toBe(1);
      expect(glsl).not.toContain('tapOffsets');
      expect(glsl).not.toContain('tapWeights');
      expect(glsl).not.toContain('for (');
      expect(glsl).toContain(kernel.centerWeight.toFixed(9));
      for (let i = 0; i < kernel.offsets.length; i++) {
        expect(glsl).toContain(`texelStep * ${kernel.offsets[i].toFixed(9)}`);
        expect(glsl).toContain(`* ${kernel.weights[i].toFixed(9)};`);
      }
    }

    const factors = [1.0, 0.8, 0.6, 0.4, 0.2];
    const tints = [
      new THREE.Vector3(1.0, 0.9, 0.8),
      new THREE.Vector3(0.95, 0.85, 0.75),
      new THREE.Vector3(0.9, 0.8, 0.7),
      new THREE.Vector3(0.85, 0.75, 0.65),
      new THREE.Vector3(0.8, 0.7, 0.6),
    ];
    const out = Array.from({ length: 5 }, () => new THREE.Vector4());
    const strength = 0.42;
    const radius = 0.37;
    computeBloomCompositeWeights(strength, radius, factors, tints, out);
    for (let i = 0; i < 5; i++) {
      const mirror = 1.2 - factors[i];
      const lbf = factors[i] + (mirror - factors[i]) * radius;
      const expectedAlpha = strength * lbf;
      expect(out[i].w).toBeCloseTo(expectedAlpha, 12);
      expect(out[i].x).toBeCloseTo(expectedAlpha * tints[i].x, 12);
      expect(out[i].y).toBeCloseTo(expectedAlpha * tints[i].y, 12);
      expect(out[i].z).toBeCloseTo(expectedAlpha * tints[i].z, 12);
    }

    // Fallback additive path still renders with CopyShader AdditiveBlending and nonzero composite alpha
    const bloom = new ArcLinearBloomPass(new THREE.Vector2(320, 180), 0.35, 0.25, 0.55, false);
    const copyMat = Reflect.get(bloom, 'materialCopy') as THREE.ShaderMaterial;
    const composite = Reflect.get(bloom, 'compositeMaterial') as THREE.ShaderMaterial;
    const renderer = createMockRenderer();
    const readBuf = new THREE.WebGLRenderTarget(320, 180);
    const writeBuf = new THREE.WebGLRenderTarget(320, 180);
    expect(copyMat.blending).toBe(THREE.AdditiveBlending);
    bloom.render(renderer, writeBuf, readBuf);
    const weights = composite.uniforms.bloomWeights.value as THREE.Vector4[];
    expect(weights.every((w) => w.w > 0)).toBe(true);
    expect(renderer.setRenderTarget).toHaveBeenCalledWith(readBuf);
    bloom.dispose();
    readBuf.dispose();
    writeBuf.dispose();
  });

  it('K2: strips emissiveMap only in procedural modes; assembled standard VS/FS omits USE_EMISSIVEMAP paths', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const envRef = mats.plasmaOuterEnvelopeMat.emissiveMap;

    for (const preset of [GRAPHICS_PRESETS.Balanced, GRAPHICS_PRESETS.Cinematic]) {
      mats.applyGraphicsConfig(preset, null);
      expect(mats.singularityCoreEmissiveMat.emissiveMap).toBeNull();
      expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(envRef);

      const stub = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      } as any;
      mats.singularityCoreEmissiveMat.onBeforeCompile(stub, {} as any);

      const assembledVs = stripIfdefBlock(expandThreeShaderIncludes(stub.vertexShader), 'USE_EMISSIVEMAP');
      const assembledFs = stripIfdefBlock(expandThreeShaderIncludes(stub.fragmentShader), 'USE_EMISSIVEMAP');
      for (const source of [assembledVs, assembledFs]) {
        expect(source).not.toContain('USE_EMISSIVEMAP');
        expect(source).not.toContain('emissiveMapTransform');
        expect(source).not.toContain('vEmissiveMapUv');
        expect(source).not.toContain('emissiveMap');
      }
      expect(assembledFs).toContain('uCoreThermalMap');
    }

    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, null);
    expect(mats.singularityCoreEmissiveMat.emissiveMap).toBeTruthy();

    mats.dispose();
    registry.disposeAll();
  });

  it('K4: matches volumetric rays trig identities across [0, 2pi), quadrants, times, and r = 0', () => {
    const mesh = createCoreVolumetricRays(0xef4444);
    const mat = mesh.material as THREE.ShaderMaterial;
    expect(mat.fragmentShader).not.toMatch(/\b(atan|cos|sin)\s*\(/);
    expect(mat.uniforms.uPhasePrimary).toBeDefined();
    expect(mat.uniforms.uPhaseSecondary).toBeDefined();
    expect(mat.uniforms.uTime).toBeUndefined();

    const evalRef = (x: number, y: number, t: number) => {
      const theta = Math.atan2(y, x);
      const p = 0.5 + 0.5 * Math.cos(theta * 6.0 - t * 0.28);
      const s = 0.5 + 0.5 * Math.sin(theta * 3.0 + t * 0.18);
      return [p, s] as const;
    };
    const evalPoly = (x: number, y: number, t: number) => {
      const r = Math.hypot(x, y);
      const invR = 1.0 / Math.max(r, 1e-6);
      const c = x * invR;
      const s = y * invR;
      const c2 = c * c;
      const s2 = s * s;
      const c3 = c * (c2 - 3.0 * s2);
      const s3 = s * (3.0 * c2 - s2);
      const c6 = c3 * c3 - s3 * s3;
      const s6 = 2.0 * c3 * s3;
      const p1x = Math.cos(t * 0.28);
      const p1y = Math.sin(t * 0.28);
      const p2x = Math.cos(t * 0.18);
      const p2y = Math.sin(t * 0.18);
      return [0.5 + 0.5 * (c6 * p1x + s6 * p1y), 0.5 + 0.5 * (s3 * p2x + c3 * p2y)] as const;
    };

    const angles: number[] = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
    for (let i = 0; i < 360; i++) angles.push((i * Math.PI * 2) / 360);
    for (const t of [-12.5, -0.37, 0, 1.75, 42.3, 1234.5]) {
      updateCoreVolumetricRays(mesh, { enabled: true, color: new THREE.Color(0xef4444), intensity: 0.8, time: t, midLevel: 0.3 });
      expect((mat.uniforms.uPhasePrimary.value as THREE.Vector2).x).toBeCloseTo(Math.cos(t * 0.28), 12);
      expect((mat.uniforms.uPhasePrimary.value as THREE.Vector2).y).toBeCloseTo(Math.sin(t * 0.28), 12);
      expect((mat.uniforms.uPhaseSecondary.value as THREE.Vector2).x).toBeCloseTo(Math.cos(t * 0.18), 12);
      expect((mat.uniforms.uPhaseSecondary.value as THREE.Vector2).y).toBeCloseTo(Math.sin(t * 0.18), 12);
      for (const a of angles) {
        const x = Math.cos(a) * 0.8;
        const y = Math.sin(a) * 0.8;
        const [rp, rs] = evalRef(x, y, t);
        const [pp, ps] = evalPoly(x, y, t);
        expect(Math.abs(rp - pp)).toBeLessThan(1e-5);
        expect(Math.abs(rs - ps)).toBeLessThan(1e-5);
      }
      const [z0p, z0s] = evalPoly(0, 0, t);
      expect(Number.isFinite(z0p) && Number.isFinite(z0s)).toBe(true);
    }

    mesh.geometry.dispose();
    mat.dispose();
  });

  it('K3: computeReactorGtaoWorldBounds updates ancestors only without descending into subtree', () => {
    const root = new THREE.Group();
    const parent = new THREE.Group();
    const reactorGroup = new THREE.Group();
    const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    root.position.set(3, -1, 2);
    parent.position.set(1, 2, 0);
    parent.scale.set(2, 2, 2);
    reactorGroup.add(child);
    parent.add(reactorGroup);
    root.add(parent);

    const parentUpdateWorldSpy = vi.spyOn(parent, 'updateWorldMatrix');
    const parentSubtreeSpy = vi.spyOn(parent, 'updateMatrixWorld');
    const childSubtreeSpy = vi.spyOn(child, 'updateMatrixWorld');

    const center = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const radius = computeReactorGtaoWorldBounds(reactorGroup, new THREE.Vector3(1, 0, 0), 5.0, center, scale);

    expect(parentUpdateWorldSpy).toHaveBeenCalledWith(true, false);
    expect(parentSubtreeSpy).not.toHaveBeenCalled();
    expect(childSubtreeSpy).not.toHaveBeenCalled();
    expect(center.x).toBeCloseTo(3 + 1 + 2 * 1, 6);
    expect(center.y).toBeCloseTo(-1 + 2, 6);
    expect(center.z).toBeCloseTo(2, 6);
    expect(radius).toBeGreaterThan(10);

    child.geometry.dispose();
  });

  it('K6: reuses identical updateRanges object per BufferAttribute across renderer clearUpdateRanges()', () => {
    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    const mats = createReactorMaterials('crimson', null);
    const particles = createReactorParticles(scene, reactorGroup, mats);
    const streamPos = particles.sparksSystem.geometry.attributes.position as THREE.BufferAttribute;
    const streamCol = particles.sparksSystem.geometry.attributes.color as THREE.BufferAttribute;
    const sparksPos = particles.energySparksSystem.geometry.attributes.position as THREE.BufferAttribute;

    const seededRng = () => 0.42;
    const ctrl = createReactorParticleFlowController(particles, { rng: seededRng });
    const input = makeParticleInput(80);

    // 1. Initial frame updates even with dt === 0 because snapshot is invalid
    ctrl.updateFrame(0, input);
    const firstStreamPosRange = streamPos.updateRanges[0];
    const firstStreamColRange = streamCol.updateRanges[0];
    const firstSparksPosRange = sparksPos.updateRanges[0];
    expect(firstStreamPosRange).toBeDefined();
    expect(firstStreamPosRange).not.toBe(firstStreamColRange);
    expect(firstStreamPosRange).not.toBe(firstSparksPosRange);
    const count80 = firstStreamPosRange.count;
    expect(count80).toBeGreaterThan(0);

    // 2. Simulate WebGLAttributes.updateBuffer() clearing ranges after upload
    streamPos.clearUpdateRanges();
    streamCol.clearUpdateRanges();
    sparksPos.clearUpdateRanges();
    expect(streamPos.updateRanges.length).toBe(0);

    // 3. Next nonzero-dt frame restores strictly identical range object reference
    ctrl.updateFrame(0.016, input);
    expect(streamPos.updateRanges.length).toBe(1);
    expect(streamPos.updateRanges[0]).toBe(firstStreamPosRange);
    expect(streamCol.updateRanges[0]).toBe(firstStreamColRange);
    expect(sparksPos.updateRanges[0]).toBe(firstSparksPosRange);

    // 4. Changing active particle count mutates the SAME object in place
    streamPos.clearUpdateRanges();
    ctrl.updateFrame(0.016, makeParticleInput(40));
    expect(streamPos.updateRanges[0]).toBe(firstStreamPosRange);
    expect(streamPos.updateRanges[0].count).toBeLessThan(count80);
    expect(streamPos.updateRanges[0].start).toBe(0);

    // 5. Verify position/color values remain finite and deterministic
    const posArr = streamPos.array as Float32Array;
    const colArr = streamCol.array as Float32Array;
    for (let i = 0; i < streamPos.updateRanges[0].count; i++) {
      expect(Number.isFinite(posArr[i])).toBe(true);
      expect(Number.isFinite(colArr[i])).toBe(true);
    }

    particles.dispose();
    mats.dispose();
  });

  it('K8: freezes only the 9 approved static objects and propagates rotating parent transforms', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    camera.position.set(2.2, 1.6, 41.2);
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');

    const names = [
      'arc-central-hud-mesh',
      'arc-central-letters-logo',
      'arc-inner-plasma-tube-0',
      'arc-inner-plasma-tube-1',
      'arc-inner-plasma-tube-2',
      'arc-turbine-secondary-carrier',
      'arc-turbine-primary-blades',
      'arc-turbine-secondary-stator',
      'arc-core-volumetric-rays',
    ];
    const frozen = names.map((n) => {
      const obj = scene.getObjectByName(n);
      expect(obj, `${n} must exist`).toBeTruthy();
      return obj!;
    });

    for (const obj of frozen) {
      expect(obj.matrixAutoUpdate, `${obj.name} matrixAutoUpdate`).toBe(false);
    }

    const initialMatrices = frozen.map((obj) => obj.matrix.clone());
    const bladeInst = scene.getObjectByName('arc-turbine-primary-blades')!;
    const statorInst = scene.getObjectByName('arc-turbine-secondary-stator')!;
    const secondaryCarrier = scene.getObjectByName('arc-turbine-secondary-carrier')!;

    scene.updateMatrixWorld(true);
    const bladeWorld0 = bladeInst.matrixWorld.clone();
    const statorWorld0 = statorInst.matrixWorld.clone();
    const carrierWorld0 = secondaryCarrier.matrixWorld.clone();

    let activeState = 'idle';
    let activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Cinematic };
    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: createMockRenderer(),
      materials: mats,
      lighting,
      geometry,
      particles: { sparks: null, dustParticles: null, containmentLattice: null, dataNodes: null, nebulaMat: null, nebulaMesh: null } as any,
      postfx: { composer: { render: () => {} }, bloomPass: { enabled: true, strength: 0.2, radius: 0.25, threshold: 0.58 } } as any,
      getSettingsStore: () => ({ reactorColorTheme: 'red', graphicsQuality: 'High', graphicsConfig: activeConfig, reactorPower: 1.0, reactorSpeed: 1.0 }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({ bassTarget: 0.5, midTarget: 0.4, trebleTarget: 0.3, currentAudioTarget: 0.5 }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    for (const s of ['idle', 'listening', 'speaking', 'alert']) {
      activeState = s;
      for (let i = 0; i < 6; i++) driver.updateFrame(0.05);
    }
    scene.updateMatrixWorld(true);

    frozen.forEach((obj, i) => {
      expect(obj.matrix.equals(initialMatrices[i]), `${obj.name} local matrix unchanged`).toBe(true);
    });
    expect(bladeInst.matrixWorld.equals(bladeWorld0)).toBe(false);
    expect(statorInst.matrixWorld.equals(statorWorld0)).toBe(false);
    expect(secondaryCarrier.matrixWorld.equals(carrierWorld0)).toBe(false);

    mats.dispose();
    registry.disposeAll();
  });
});
