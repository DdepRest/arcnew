import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GRAPHICS_PRESETS } from '../../../features/settings/logic/graphics-presets';
import {
  CORE_JITTER_WORLD_MARGIN,
  SHADOW_JITTER_THROTTLE_MS,
  createReactorBaseTransformTracker,
} from '../modules/reactor-state-driver-dirty';
import {
  captureParticleFlowSnapshot,
  createParticleFlowSnapshot,
  matchesParticleFlowSnapshot,
  sinTripleAngle,
  type ParticleFlowInputSnapshot,
} from '../modules/reactor-particle-math';
import {
  createReactorParticleFlowController,
  type ParticleFlowFrameInput,
  type ParticleLayerActiveCounts,
} from '../modules/reactor-particle-flow';
import {
  createReactorEnergyIlluminationController,
  type EnergyIlluminationFrameInput,
} from '../modules/reactor-energy-illumination';
import {
  attachGtaoScissorController,
  invalidateGtaoExcludedObjectsForScene,
} from '../modules/reactor-postfx-scissor';
import { createReactorStateDriver } from '../modules/reactor-state-driver';
import { createReactorMaterials } from '../modules/reactor-materials';
import { createReactorParticles } from '../modules/reactor-particles';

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
    if (!proto.__arc106Mocked) {
      proto.__arc106Mocked = true;
      proto.getContext = function () {
        return makeCtx(this);
      };
    }
  }
}

function makeParticleInput(overrides: Partial<ParticleFlowFrameInput> = {}): ParticleFlowFrameInput {
  return {
    elapsedTime: 1.5,
    state: 'idle',
    voiceState: 'idle',
    envelope: {
      smoothTotal: 0.25,
      smoothBass: 0.15,
      smoothMid: 0.2,
      smoothTreble: 0.1,
    },
    particleDensity: 100,
    coreCenterWorld: { x: 0.2, y: -0.1 },
    reducedMotion: false,
    accentColor: new THREE.Color(0.9, 0.2, 0.25),
    particleIntensity: 1.0,
    signatureEmission: 1.0,
    signatureParticleFocus: 1.0,
    stageRings: 1.0,
    useLegacyBudget: false,
    ...overrides,
  };
}

function makeEnergyInput(overrides: Partial<EnergyIlluminationFrameInput> = {}): EnergyIlluminationFrameInput {
  return {
    elapsedTime: 2.0,
    state: 'idle',
    envelope: {
      smoothTotal: 0,
      smoothBass: 0,
      smoothMid: 0,
      smoothTreble: 0,
      coreEnergyReservoir: 0,
    },
    absorbedEnergy: 0,
    effectiveConfig: { ...GRAPHICS_PRESETS.Balanced },
    isGlowActive: true,
    masterGlow: 1.0,
    stageCenter: 1.0,
    stageTrench: 1.0,
    stageRings: 1.0,
    stageOuter: 1.0,
    coreIntensity: 0.5,
    bloomStrengthVisual: 0.5,
    glowIntensity: 1.0,
    coreJitter: 0,
    zoneFocus: { core: 1, lattice: 1, trench: 1, rings: 1, particles: 1 },
    manualPulseValue: 0,
    ramPulseMult: 1,
    reducedMotion: false,
    ...overrides,
  };
}

function makeGtaoPassMock(scene: THREE.Scene, origOverride = vi.fn(), origRestore = vi.fn()) {
  const normalRenderTarget = new THREE.WebGLRenderTarget(320, 180);
  const gtaoRenderTarget = new THREE.WebGLRenderTarget(320, 180);
  const pdRenderTarget = new THREE.WebGLRenderTarget(320, 180);
  const pass: any = {
    scene,
    normalRenderTarget,
    gtaoRenderTarget,
    pdRenderTarget,
    overrideVisibility: origOverride,
    restoreVisibility: origRestore,
    render: vi.fn(),
  };
  return pass;
}

function makeMockRenderer(): THREE.WebGLRenderer {
  const clearColor = new THREE.Color(0x000000);
  return {
    domElement: { width: 1280, height: 720 },
    getRenderTarget: vi.fn(() => null),
    setRenderTarget: vi.fn(),
    getClearColor: vi.fn((out: THREE.Color) => out.copy(clearColor)),
    getClearAlpha: vi.fn(() => 1),
    setClearColor: vi.fn(),
    clear: vi.fn(),
    getPixelRatio: vi.fn(() => 1),
    info: { render: { calls: 0 } },
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
  } as unknown as THREE.WebGLRenderer;
}

describe('ARC-106: Transform & Jitter Dirty Tracking', () => {
  it('prevents jitter accumulation in smoothed base position', () => {
    const group = new THREE.Group();
    group.position.set(0, 0, 0);
    const tracker = createReactorBaseTransformTracker(group);

    for (let i = 0; i < 40; i++) {
      const res = tracker.step({
        reactorGroup: group,
        targetX3d: 0,
        targetY3d: 0,
        delta: 0.016,
        jitterActive: true,
        nextJitterX: 0.035,
        nextJitterY: -0.035,
        nowMs: i * 16,
      });
      expect(res.basePosX).toBe(0);
      expect(res.basePosY).toBe(0);
      expect(group.position.x).toBeCloseTo(0.035, 6);
      expect(group.position.y).toBeCloseTo(-0.035, 6);
      expect(res.baseTransformChanged).toBe(false);
    }
  });

  it('reconciles external position overwrite without subtracting stale jitter', () => {
    const group = new THREE.Group();
    const tracker = createReactorBaseTransformTracker(group);

    tracker.step({
      reactorGroup: group,
      targetX3d: 0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: true,
      nextJitterX: 0.03,
      nextJitterY: -0.02,
      nowMs: 100,
    });

    // External caller writes authoritative world position
    group.position.set(2.5, -1.5, 0);
    const res = tracker.step({
      reactorGroup: group,
      targetX3d: 2.5,
      targetY3d: -1.5,
      delta: 0.016,
      jitterActive: false,
      nextJitterX: 0,
      nextJitterY: 0,
      nowMs: 116,
    });

    expect(res.externalOverwrite).toBe(true);
    expect(res.baseTransformChanged).toBe(true);
    expect(res.shadowInvalidationRequired).toBe(true);
    expect(res.basePosX).toBeCloseTo(2.5, 6);
    expect(res.basePosY).toBeCloseTo(-1.5, 6);
    expect(group.position.x).toBeCloseTo(2.5, 6);
    expect(group.position.y).toBeCloseTo(-1.5, 6);
  });

  it('invalidates shadows on base changes, jitter start/end, and throttles continuous jitter at 135 ms', () => {
    const group = new THREE.Group();
    const tracker = createReactorBaseTransformTracker(group);

    // Base change triggers immediate shadow invalidation
    const baseMove = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.25,
      jitterActive: false,
      nextJitterX: 0,
      nextJitterY: 0,
      nowMs: 0,
    });
    expect(baseMove.baseTransformChanged).toBe(true);
    expect(baseMove.shadowInvalidationRequired).toBe(true);

    // Settle base immediately via direct initialization
    group.position.set(1.0, 0, 0);
    tracker.initializeFromObject(group);

    // Jitter inactive -> active: 1 immediate invalidation, no baseTransformChanged
    const jStart = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: true,
      nextJitterX: 0.02,
      nextJitterY: 0.01,
      nowMs: 1000,
    });
    expect(jStart.baseTransformChanged).toBe(false);
    expect(jStart.shadowInvalidationRequired).toBe(true);

    // Within 135 ms window: suppressed
    const jMid = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: true,
      nextJitterX: -0.02,
      nextJitterY: -0.01,
      nowMs: 1000 + SHADOW_JITTER_THROTTLE_MS - 1,
    });
    expect(jMid.baseTransformChanged).toBe(false);
    expect(jMid.shadowInvalidationRequired).toBe(false);

    // At 135 ms: throttled invalidation fires
    const jThrottle = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: true,
      nextJitterX: 0.015,
      nextJitterY: -0.02,
      nowMs: 1000 + SHADOW_JITTER_THROTTLE_MS,
    });
    expect(jThrottle.baseTransformChanged).toBe(false);
    expect(jThrottle.shadowInvalidationRequired).toBe(true);

    // Jitter active -> inactive: final immediate invalidation
    const jEnd = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: false,
      nextJitterX: 0,
      nextJitterY: 0,
      nowMs: 1000 + SHADOW_JITTER_THROTTLE_MS + 16,
    });
    expect(jEnd.baseTransformChanged).toBe(false);
    expect(jEnd.shadowInvalidationRequired).toBe(true);

    // Next stable frame without jitter: neither flag fires
    const stable = tracker.step({
      reactorGroup: group,
      targetX3d: 1.0,
      targetY3d: 0,
      delta: 0.016,
      jitterActive: false,
      nextJitterX: 0,
      nextJitterY: 0,
      nowMs: 1000 + SHADOW_JITTER_THROTTLE_MS + 32,
    });
    expect(stable.baseTransformChanged).toBe(false);
    expect(stable.shadowInvalidationRequired).toBe(false);
  });

  it('uses unscaled world margin CORE_JITTER_WORLD_MARGIN = hypot(0.035, 0.035) with parent transform', () => {
    expect(CORE_JITTER_WORLD_MARGIN).toBeCloseTo(Math.hypot(0.035, 0.035), 10);
    const parent = new THREE.Group();
    parent.position.set(10, -5, 2);
    parent.scale.setScalar(2);
    const group = new THREE.Group();
    parent.add(group);
    parent.updateMatrixWorld();

    const tracker = createReactorBaseTransformTracker(group);
    const res = tracker.step({
      reactorGroup: group,
      targetX3d: 1,
      targetY3d: 2,
      delta: 0.25,
      jitterActive: true,
      nextJitterX: 0.035,
      nextJitterY: 0.035,
      nowMs: 10,
    });
    const baseWorld = new THREE.Vector3(res.basePosX, res.basePosY, res.basePosZ).applyMatrix4(parent.matrixWorld);
    expect(baseWorld.x).toBeCloseTo(10 + res.basePosX * 2, 6);
    expect(baseWorld.y).toBeCloseTo(-5 + res.basePosY * 2, 6);
    const maxScale = Math.max(group.scale.x, group.scale.y, group.scale.z, 0.1);
    expect(7.2 * maxScale + CORE_JITTER_WORLD_MARGIN).toBeCloseTo(7.2 + Math.hypot(0.035, 0.035), 10);
  });
});

describe('ARC-106: Dynamic Lighting & Bloom Deadband', () => {
  it('keeps active-tier light visible when intensity fades to zero, snaps to exact 0, and respects disabled tier/glowActive', () => {
    const coreLight = new THREE.PointLight(0xffffff, 0.00005);
    const innerChamberLight = new THREE.PointLight(0xffffff, 0.5);
    const rimLight = new THREE.PointLight(0xffffff, 0.5);
    const coreSpillLight = new THREE.PointLight(0xffffff, 0.5);

    const activeColor = new THREE.Color(0.9, 0.2, 0.2);
    const materials = { currentColor: activeColor, updateCorePlasmaEnergy: vi.fn() } as any;
    const lighting = {
      coreLight,
      innerChamberLight,
      rimLight,
      trenchLights: [],
      trenchRectLights: [],
    } as any;
    const bloomPass = { threshold: 0.5, radius: 0.4, strength: 0.00005 };
    const postfx = { bloomPass } as any;

    const ctrl = createReactorEnergyIlluminationController({
      materials,
      lighting,
      postfx,
      coreSpillLight,
      vertexLights: [],
      outerClampLights: [],
    });

    // Active tier + glowActive true + stageCenter=0 -> targetCore=0, light stays visible & snaps to exact 0
    ctrl.updateEnergy(0.016, makeEnergyInput({
      stageCenter: 0,
      stageTrench: 0,
      stageRings: 0,
      stageOuter: 0,
      masterGlow: 0,
      coreIntensity: 0,
      bloomStrengthVisual: 0,
      effectiveConfig: { ...GRAPHICS_PRESETS.Balanced, dynamicPointLights: 'standard' },
    }));
    expect(coreLight.visible).toBe(true);
    expect(coreLight.intensity).toBe(0);
    expect(innerChamberLight.visible).toBe(true);
    expect(bloomPass.strength).toBe(0);

    // Eco tier disables non-core lights
    ctrl.updateEnergy(0.016, makeEnergyInput({
      effectiveConfig: { ...GRAPHICS_PRESETS.Eco, dynamicPointLights: 'eco' },
    }));
    expect(coreLight.visible).toBe(true);
    expect(innerChamberLight.visible).toBe(false);
    expect(innerChamberLight.intensity).toBe(0);
    expect(coreSpillLight.visible).toBe(false);

    // glowActive === false hides even core light
    ctrl.updateEnergy(0.016, makeEnergyInput({
      isGlowActive: false,
      effectiveConfig: { ...GRAPHICS_PRESETS.Balanced, dynamicPointLights: 'standard' },
    }));
    expect(coreLight.visible).toBe(false);
    expect(coreLight.intensity).toBe(0);
  });

  it('caches spill color work and suppresses redundant bloom writes within deadband', () => {
    const activeColor = new THREE.Color(0.8, 0.1, 0.2);
    const copySpy = vi.spyOn(THREE.Color.prototype, 'lerp');
    const coreSpillLight = new THREE.PointLight(0xffffff, 1);
    const materials = { currentColor: activeColor, updateCorePlasmaEnergy: vi.fn() } as any;
    const lighting = {
      coreLight: new THREE.PointLight(),
      innerChamberLight: new THREE.PointLight(),
      rimLight: new THREE.PointLight(),
      trenchLights: [],
      trenchRectLights: [],
    } as any;

    let bloomWrites = 0;
    let bloomVal = 0;
    const bloomPass = {
      threshold: 0.5,
      radius: 0.4,
      get strength() { return bloomVal; },
      set strength(v: number) { bloomWrites++; bloomVal = v; },
    };
    const ctrl = createReactorEnergyIlluminationController({
      materials,
      lighting,
      postfx: { bloomPass } as any,
      coreSpillLight,
      vertexLights: [],
      outerClampLights: [],
    });

    const input = makeEnergyInput({
      effectiveConfig: { ...GRAPHICS_PRESETS.Ultra, dynamicPointLights: 'full', glslPlasmaShader: true },
      masterGlow: 0,
    });
    ctrl.updateEnergy(0.016, input);
    const lerpCallsAfterFirst = copySpy.mock.calls.length;
    const bloomWritesAfterFirst = bloomWrites;

    // Identical RGB and 0 target bloom: no extra lerp, no extra bloom write
    ctrl.updateEnergy(0.016, input);
    expect(copySpy.mock.calls.length).toBe(lerpCallsAfterFirst);
    expect(bloomWrites).toBe(bloomWritesAfterFirst);

    // RGB change triggers spill color recomputation
    activeColor.setRGB(0.2, 0.9, 0.3);
    ctrl.updateEnergy(0.016, input);
    expect(copySpy.mock.calls.length).toBeGreaterThan(lerpCallsAfterFirst);
    copySpy.mockRestore();
  });
});

describe('ARC-106: GTAO Excluded-Object Cache', () => {
  it('reuses cached excluded objects without traversing every frame, restores visibility on throw, honors initial invisibility, refreshes on invalidation, and restores methods on dispose', () => {
    const scene = new THREE.Scene();
    const visibleExcluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    visibleExcluded.userData.excludeFromGtao = true;
    visibleExcluded.visible = true;

    const hiddenExcluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    hiddenExcluded.userData.excludeFromGtao = true;
    hiddenExcluded.visible = false;

    const normalMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(visibleExcluded, hiddenExcluded, normalMesh);

    const traverseSpy = vi.spyOn(scene, 'traverse');
    let shouldThrow = false;
    const origOverride = vi.fn(() => {
      if (shouldThrow) throw new Error('origOverride boom');
    });
    const origRestore = vi.fn();
    const pass = makeGtaoPassMock(scene, origOverride, origRestore);
    const renderer = makeMockRenderer();
    const controller = attachGtaoScissorController(pass);

    // Frame 1 builds cache
    pass.overrideVisibility();
    expect(visibleExcluded.visible).toBe(false);
    expect(hiddenExcluded.visible).toBe(false);
    expect(normalMesh.visible).toBe(true);
    pass.restoreVisibility();
    expect(visibleExcluded.visible).toBe(true);
    expect(hiddenExcluded.visible).toBe(false);
    const traverseAfterFirst = traverseSpy.mock.calls.length;

    // Frames 2 & 3 reuse cache (no scene.traverse)
    pass.overrideVisibility();
    pass.restoreVisibility();
    pass.overrideVisibility();
    pass.restoreVisibility();
    expect(traverseSpy.mock.calls.length).toBe(traverseAfterFirst);

    // Exception safety inside origOverride()
    shouldThrow = true;
    expect(() => pass.overrideVisibility()).toThrow('origOverride boom');
    expect(visibleExcluded.visible).toBe(true);
    expect(hiddenExcluded.visible).toBe(false);
    shouldThrow = false;

    // Adding a new excluded object + scene-level invalidation refreshes cache
    const addedExcluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    addedExcluded.userData.excludeFromGtao = true;
    addedExcluded.visible = true;
    scene.add(addedExcluded);
    invalidateGtaoExcludedObjectsForScene(scene);

    pass.overrideVisibility();
    expect(addedExcluded.visible).toBe(false);
    expect(traverseSpy.mock.calls.length).toBe(traverseAfterFirst + 1);
    pass.restoreVisibility();
    expect(addedExcluded.visible).toBe(true);

    // Exception safety inside pass.render() after overrideVisibility hid excluded objects
    const origRenderThrow = vi.fn(() => {
      passThrow.overrideVisibility();
      throw new Error('render boom');
    });
    const passThrow = makeGtaoPassMock(scene, vi.fn(), vi.fn());
    passThrow.render = origRenderThrow;
    const ctrlThrow = attachGtaoScissorController(passThrow);
    expect(() => passThrow.render(renderer, null, null, 0.016, false)).toThrow('render boom');
    expect(visibleExcluded.visible).toBe(true);
    expect(hiddenExcluded.visible).toBe(false);
    ctrlThrow.dispose();

    // Removing a cached object marks cache dirty and skips it; next call performs lazy rebuild
    const traverseBeforeRemove = traverseSpy.mock.calls.length;
    scene.remove(visibleExcluded);
    pass.overrideVisibility();
    pass.restoreVisibility();
    expect(traverseSpy.mock.calls.length).toBe(traverseBeforeRemove);
    pass.overrideVisibility();
    pass.restoreVisibility();
    expect(traverseSpy.mock.calls.length).toBe(traverseBeforeRemove + 1);

    // dispose() restores original pass methods
    controller.dispose();
    expect(pass.overrideVisibility).toBe(origOverride);
    expect(pass.restoreVisibility).toBe(origRestore);
  });
});

describe('ARC-106: nodeScreensInst Off-State Dirty Guard', () => {
  it('writes zero colors once on !isGlowActive, skips repeated off frames, and resumes on reactivation', () => {
    ensureCanvas2dMock();
    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    scene.add(reactorGroup);
    const materials = createReactorMaterials('arc-red');
    const particles = createReactorParticles(scene, reactorGroup, materials);
    const nodeScreens = new THREE.InstancedMesh(
      new THREE.BoxGeometry(),
      new THREE.MeshStandardMaterial(),
      4
    );
    nodeScreens.name = 'arc-instanced-node-screens';
    nodeScreens.setColorAt(0, new THREE.Color(1, 1, 1));
    reactorGroup.add(nodeScreens);

    const setColorSpy = vi.spyOn(nodeScreens, 'setColorAt');
    let needsUpdateWrites = 0;
    const origColorAttr = nodeScreens.instanceColor!;
    Object.defineProperty(origColorAttr, 'needsUpdate', {
      configurable: true,
      get: () => false,
      set: (v: boolean) => { if (v) needsUpdateWrites++; },
    });

    const mockSettings = {
      reactorPower: 0,
      isAudioReactive: false,
      reducedMotion: false,
      activeTheme: 'arc-red',
      graphicsConfig: { ...GRAPHICS_PRESETS.Balanced },
    };
    const driver = createReactorStateDriver({
      scene,
      camera: new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100),
      renderer: makeMockRenderer(),
      materials,
      lighting: {
        coreLight: new THREE.PointLight(),
        innerChamberLight: new THREE.PointLight(),
        rimLight: new THREE.PointLight(),
        trenchLights: [],
        trenchRectLights: [],
        updateLighting: vi.fn(),
      } as any,
      particles,
      postfx: {
        bloomPass: { strength: 0.2, threshold: 0.5, radius: 0.4 },
        composer: { render: vi.fn() },
      } as any,
      geometry: {
        reactorGroup,
        lightRunners: [],
        internalTurbine: new THREE.Group(),
        internalTurbineSecondary: new THREE.Group(),
        plasmaFilaments: new THREE.Group(),
      } as any,
      getEffectiveConfig: () => mockSettings.graphicsConfig,
      getEffectiveConfigRef: () => mockSettings.graphicsConfig,
      externalTelemetryOwned: true,
      getReactorState: () => 'idle',
      getVoiceState: () => 'idle',
      getIntensity: () => 0,
      getCoreCenter: () => ({ x: 0, y: 0 }),
      getCoreScale: () => 1,
      getSettingsStore: () => mockSettings,
      getSystemStore: () => ({ cpuUsage: 0, ramUsage: 0, gpuUsage: 0 }),
      getUIStore: () => ({ reactorState: 'idle', updateProfilerStats: vi.fn() }),
      getAudioTargets: () => ({ bassTarget: 0, midTarget: 0, trebleTarget: 0, currentAudioTarget: 0 }),
    });

    // Drive powerEnvelope cleanly down to 0 so isGlowActive becomes false on this exact frame (first off frame)
    setColorSpy.mockClear();
    needsUpdateWrites = 0;
    driver.updateScene(5.0);
    expect(setColorSpy).toHaveBeenCalledTimes(4);
    expect(needsUpdateWrites).toBe(1);

    // Repeated off frames skip loop and needsUpdate
    setColorSpy.mockClear();
    needsUpdateWrites = 0;
    driver.updateScene(0.016);
    driver.updateScene(0.016);
    expect(setColorSpy).toHaveBeenCalledTimes(0);
    expect(needsUpdateWrites).toBe(0);

    // Reactivation resumes normal updates
    mockSettings.reactorPower = 1;
    driver.updateScene(0.016);
    expect(setColorSpy).toHaveBeenCalledTimes(4);
    expect(needsUpdateWrites).toBe(1);

    particles.dispose();
  });
});

describe('ARC-106: Particle Flow Math & dt === 0 Snapshot Guard', () => {
  it('matches sin(3 * atan2(py, px)) across full circle', () => {
    for (let i = 0; i < 64; i++) {
      const ang = (i / 64) * Math.PI * 2 - Math.PI;
      const rx = Math.cos(ang);
      const ry = Math.sin(ang);
      expect(sinTripleAngle(rx, ry)).toBeCloseTo(Math.sin(3 * Math.atan2(ry, rx)), 12);
    }
  });

  it('preserves exact listening heat = 1.0 parity inside [4.62, 6.2] mid-band', () => {
    ensureCanvas2dMock();
    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    scene.add(reactorGroup);
    const materials = createReactorMaterials('arc-red');
    const particles = createReactorParticles(scene, reactorGroup, materials);
    const streamPos = particles.sparksSystem!.geometry.attributes.position as THREE.BufferAttribute;
    const streamCol = particles.sparksSystem!.geometry.attributes.color as THREE.BufferAttribute;
    streamPos.setXYZ(0, 5.2, 0.0, 0.0);

    const ctrl = createReactorParticleFlowController(particles);
    const input = makeParticleInput({
      state: 'listening',
      voiceState: 'listening',
      elapsedTime: 0,
      envelope: { smoothTotal: 1.0, smoothBass: 0.5, smoothMid: 0.5, smoothTreble: 0.5 },
      accentColor: new THREE.Color(1, 1, 1),
    });
    ctrl.updateFrame(0, input);

    // With rDist = 5.2 in [4.62, 6.2], fade=1, heat=1, wave=0.5, capShift=0
    const wave = 0.5 + 0.5 * Math.sin(0 + (particles.sparksSystem!.userData.phases as Float32Array)[0]);
    const streamLumAudio = 0.78 + 1.0 * 0.52 + 0.5 * 0.42 + 0.5 * 0.32;
    const expectedLum = (0.55 + wave * 0.75) * 1.0 * streamLumAudio;
    expect(streamCol.getX(0)).toBeCloseTo(expectedLum, 4);
    particles.dispose();
  });

  it('updates on first frame, suppresses uploads on identical dt === 0, and always updates on nonzero dt', () => {
    ensureCanvas2dMock();
    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    scene.add(reactorGroup);
    const materials = createReactorMaterials('arc-red');
    const particles = createReactorParticles(scene, reactorGroup, materials);
    const posAttr = particles.sparksSystem!.geometry.attributes.position as THREE.BufferAttribute;
    let rangeWrites = 0;
    const origAddRange = posAttr.addUpdateRange.bind(posAttr);
    posAttr.addUpdateRange = (start: number, count: number) => {
      rangeWrites++;
      origAddRange(start, count);
    };

    const ctrl = createReactorParticleFlowController(particles);
    const input = makeParticleInput();

    // First frame always updates even with dt === 0
    ctrl.updateFrame(0, input);
    expect(rangeWrites).toBeGreaterThan(0);

    // Identical dt === 0 skips uploads
    rangeWrites = 0;
    ctrl.updateFrame(0, input);
    expect(rangeWrites).toBe(0);

    // Nonzero dt always updates even with identical inputs
    rangeWrites = 0;
    ctrl.updateFrame(0.016, input);
    expect(rangeWrites).toBeGreaterThan(0);

    particles.dispose();
  });

  describe('invalidates dt === 0 snapshot on mutation of each of the 23 snapshot fields', () => {
    const baseAc: ParticleLayerActiveCounts = {
      dust: 116, bokeh: 24, ambientTotal: 140, stream: 210, sparks: 100, total: 450,
      dustActive: 116, bokehActive: 24, ambientTotalActive: 140, streamActive: 210, sparksActive: 100, totalActive: 450,
    };

    const cases: Array<[string, (input: ParticleFlowFrameInput, ac: ParticleLayerActiveCounts) => void]> = [
      ['elapsedTime', (i) => { i.elapsedTime += 0.01; }],
      ['state', (i) => { i.state = 'speaking'; }],
      ['voiceState', (i) => { i.voiceState = 'listening'; }],
      ['smoothTotal', (i) => { i.envelope.smoothTotal += 0.05; }],
      ['smoothBass', (i) => { i.envelope.smoothBass += 0.05; }],
      ['smoothMid', (i) => { i.envelope.smoothMid += 0.05; }],
      ['smoothTreble', (i) => { i.envelope.smoothTreble += 0.05; }],
      ['particleDensity', (i) => { i.particleDensity = 80; }],
      ['coreCenterWorld.x', (i) => { i.coreCenterWorld.x += 0.01; }],
      ['coreCenterWorld.y', (i) => { i.coreCenterWorld.y += 0.01; }],
      ['reducedMotion', (i) => { i.reducedMotion = true; }],
      ['accentColor.r', (i) => { i.accentColor.r = 0.5; }],
      ['accentColor.g', (i) => { i.accentColor.g = 0.5; }],
      ['accentColor.b', (i) => { i.accentColor.b = 0.5; }],
      ['particleIntensity', (i) => { i.particleIntensity = 0.8; }],
      ['signatureEmission', (i) => { i.signatureEmission = 0.7; }],
      ['signatureParticleFocus', (i) => { i.signatureParticleFocus = 0.6; }],
      ['stageRings', (i) => { i.stageRings = 0.5; }],
      ['useLegacyBudget', (i) => { i.useLegacyBudget = true; }],
      ['ac.dust', (_i, a) => { a.dust -= 1; }],
      ['ac.bokeh', (_i, a) => { a.bokeh -= 1; }],
      ['ac.stream', (_i, a) => { a.stream -= 1; }],
      ['ac.sparks', (_i, a) => { a.sparks -= 1; }],
    ];

    it.each(cases)('detects change in %s', (_label, mutate) => {
      const snap: ParticleFlowInputSnapshot = createParticleFlowSnapshot();
      const baseInput = makeParticleInput();
      const ac: ParticleLayerActiveCounts = { ...baseAc };
      captureParticleFlowSnapshot(snap, baseInput, ac);
      expect(matchesParticleFlowSnapshot(snap, baseInput, ac)).toBe(true);

      const mutatedInput = makeParticleInput({
        envelope: { ...baseInput.envelope },
        coreCenterWorld: { ...baseInput.coreCenterWorld },
        accentColor: baseInput.accentColor.clone(),
      });
      const mutatedAc: ParticleLayerActiveCounts = { ...baseAc };
      mutate(mutatedInput, mutatedAc);
      expect(matchesParticleFlowSnapshot(snap, mutatedInput, mutatedAc)).toBe(false);
    });
  });
});
