import { describe, it, expect, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { createReactorLighting } from "../modules/reactor-lighting";
import { createReactorMaterials } from "../modules/reactor-materials";
import { buildReactorGeometry } from "../modules/reactor-geometry";
import { createReactorParticles } from "../modules/reactor-particles";
import { CORE_PLASMA_SHADER_CONFIG } from "../modules/reactor-core-plasma-shaders";
import {
  computeParticleLayerCounts,
  evaluateCaptureFade,
  createReactorParticleFlowController,
} from "../modules/reactor-particle-flow";
import { createReactorEnergyIlluminationController } from "../modules/reactor-energy-illumination";
import { GRAPHICS_PRESETS } from "../../../features/settings/logic/graphics-presets";
import { sanitizeConfigForCapabilities, type GpuCapabilities } from "../modules/reactor-gpu-capabilities";

function ensureCanvasMock() {
  const makeCtx = () =>
    new Proxy(
      {
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: () => {},
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createLinearGradient: () => ({ addColorStop: () => {} }),
        measureText: () => ({ width: 40 }),
      },
      {
        get(target, prop) {
          return prop in target ? (target as any)[prop] : () => {};
        },
        set() {
          return true;
        },
      }
    );

  if (typeof globalThis.document === "undefined") {
    (globalThis as any).document = {
      createElement: () => ({ width: 256, height: 256, getContext: () => makeCtx() }),
    };
  }
}

function createMockPostFX() {
  return {
    composer: { render: vi.fn() } as any,
    renderPass: {} as any,
    saoPass: { enabled: false } as any,
    bloomPass: { enabled: true, strength: 0.24, radius: 0.22, threshold: 0.56 } as any,
    syncTargetsAndPasses: vi.fn(),
    handleResize: vi.fn(),
    dispose: vi.fn(),
  };
}

describe("ARC-061 — Reactor Energy Illumination & Magnetic Particle Flow", () => {
  beforeEach(() => {
    ensureCanvasMock();
  });

  it("1 & 4. enforces monotonic magnetic convergence in LISTENING without r=3.2 reversal", () => {
    const scene = new THREE.Scene();
    const materials = createReactorMaterials("red");
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, materials, lighting, "high");
    const particles = createReactorParticles(scene, 0xff1e2e, geometry.reactorGroup);
    const energy = createReactorEnergyIlluminationController({ materials, lighting, postfx: createMockPostFX() as any });
    const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });

    const pos = (particles.sparksSystem.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
    pos[0] = 3.45; pos[1] = 0.0; pos[3] = 3.15; pos[4] = 0.0; pos[6] = 2.0; pos[7] = 0.0;
    const r0_a = Math.hypot(pos[0], pos[1]), r0_b = Math.hypot(pos[3], pos[4]), r0_c = Math.hypot(pos[6], pos[7]);

    const env = energy.stepAudioEnvelope(0.016, { bassTarget: 0.5, midTarget: 0.4, trebleTarget: 0.3, currentAudioTarget: 0.6 }, true);
    const frameInput = {
      elapsedTime: 0, state: "listening", voiceState: "LISTENING", envelope: env, particleDensity: 100,
      coreCenterWorld: { x: 0, y: 0 }, reducedMotion: false, accentColor: materials.currentColor,
      particleIntensity: 0.8, signatureEmission: 0.88, signatureParticleFocus: 0.92, stageRings: 1.0,
    };
    for (let step = 0; step < 8; step++) {
      frameInput.elapsedTime = step * 0.016;
      flow.updateFrame(0.016, frameInput);
    }

    expect(Math.hypot(pos[0], pos[1])).toBeLessThan(r0_a);
    expect(Math.hypot(pos[3], pos[4])).toBeLessThan(r0_b);
    expect(Math.hypot(pos[6], pos[7])).toBeLessThan(r0_c);
    particles.dispose(); lighting.dispose(); materials.dispose();
  });

  it("2. accelerates inward speed and absorbedEnergy with active microphone signal vs silence", () => {
    const runTrial = (audioLevel: number) => {
      const scene = new THREE.Scene();
      const reactorGroup = new THREE.Group();
      scene.add(reactorGroup);
      const particles = createReactorParticles(scene, 0xff1e2e, reactorGroup);
      const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });
      const pos = (particles.sparksSystem.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
      for (let i = 0; i < 40; i++) {
        const ang = (i / 40) * Math.PI * 2;
        const r = i === 5 ? 3.2 : 1.66 + (i % 5) * 0.05;
        pos[i * 3] = Math.cos(ang) * r;
        pos[i * 3 + 1] = Math.sin(ang) * r;
      }
      const startR = Math.hypot(pos[15], pos[16]);
      let totalAbsorbed = 0;
      for (let f = 0; f < 15; f++) {
        const res = flow.updateFrame(0.016, {
          elapsedTime: f * 0.016,
          state: "listening",
          voiceState: "LISTENING",
          envelope: { smoothBass: audioLevel, smoothMid: audioLevel, smoothTreble: audioLevel, smoothTotal: audioLevel },
          particleDensity: 100,
          coreCenterWorld: { x: 0, y: 0 },
          reducedMotion: false,
          accentColor: new THREE.Color(0xff1e2e),
          particleIntensity: 0.85,
          signatureEmission: 0.88,
          signatureParticleFocus: 0.92,
          stageRings: 1.0,
        });
        totalAbsorbed += res.absorbedEnergy;
      }
      const deltaR = startR - Math.hypot(pos[15], pos[16]);
      particles.dispose();
      return { deltaR, totalAbsorbed };
    };

    const silent = runTrial(0.0);
    const activeMic = runTrial(0.85);
    expect(silent.deltaR).toBeGreaterThan(0);
    expect(activeMic.deltaR).toBeGreaterThan(silent.deltaR);
    expect(activeMic.totalAbsorbed).toBeGreaterThan(silent.totalAbsorbed);
  });

  it("3. produces distinct radial velocity signs in LISTENING vs IDLE vs SPEAKING", () => {
    const measureRadialDelta = (state: string, bass: number) => {
      const scene = new THREE.Scene();
      const reactorGroup = new THREE.Group();
      const particles = createReactorParticles(scene, 0xff1e2e, reactorGroup);
      const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });
      const pos = (particles.sparksSystem.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
      pos[0] = 2.6;
      pos[1] = 0.0;
      flow.updateFrame(0.02, {
        elapsedTime: 1.0,
        state,
        voiceState: state.toUpperCase(),
        envelope: { smoothBass: bass, smoothMid: bass, smoothTreble: bass, smoothTotal: bass },
        particleDensity: 100,
        coreCenterWorld: { x: 0, y: 0 },
        reducedMotion: false,
        accentColor: new THREE.Color(0xff1e2e),
        particleIntensity: 0.8,
        signatureEmission: 0.88,
        signatureParticleFocus: 0.9,
        stageRings: 1.0,
      });
      const dr = Math.hypot(pos[0], pos[1]) - 2.6;
      particles.dispose();
      return dr;
    };

    const drListening = measureRadialDelta("listening", 0.7);
    const drIdle = measureRadialDelta("idle", 0.0);
    const drSpeaking = measureRadialDelta("speaking", 0.85);
    expect(drListening).toBeLessThan(-0.02);
    expect(Math.abs(drIdle)).toBeLessThan(Math.abs(drListening));
    expect(drSpeaking).toBeGreaterThan(0.01);

    // ARC-089: Verify 0.90 listening size multiplier on dust, bokeh, and stream (core sparks unchanged)
    for (const audioLvl of [0.0, 0.5]) {
      const measureLayerSizes = (state: string, voiceState: string) => {
        const scene = new THREE.Scene();
        const reactorGroup = new THREE.Group();
        const particles = createReactorParticles(scene, 0xff1e2e, reactorGroup);
        const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });
        flow.updateFrame(0.016, {
          elapsedTime: 1.0,
          state,
          voiceState,
          envelope: { smoothBass: audioLvl, smoothMid: audioLvl, smoothTreble: audioLvl, smoothTotal: audioLvl },
          particleDensity: 100,
          coreCenterWorld: { x: 0, y: 0 },
          reducedMotion: false,
          accentColor: new THREE.Color(0xff1e2e),
          particleIntensity: 0.8,
          signatureEmission: 0.88,
          signatureParticleFocus: 0.9,
          stageRings: 1.0,
        });
        const sizes = {
          dust: (particles.dustParticles.material as THREE.PointsMaterial).size,
          bokeh: (particles.bokehSystem.material as THREE.PointsMaterial).size,
          stream: (particles.sparksSystem.material as THREE.PointsMaterial).size,
          sparks: (particles.energySparksSystem.material as THREE.PointsMaterial).size,
        };
        particles.dispose();
        return sizes;
      };

      const nonListening = measureLayerSizes("idle", "IDLE");
      const listening = measureLayerSizes("listening", "LISTENING");

      expect(nonListening.dust).toBeCloseTo(0.26 + audioLvl * 0.05, 5);
      expect(listening.dust).toBeCloseTo((0.26 + audioLvl * 0.05) * 0.90, 5);
      expect(nonListening.bokeh).toBeCloseTo(0.76 + audioLvl * 0.14, 5);
      expect(listening.bokeh).toBeCloseTo((0.76 + audioLvl * 0.14) * 0.90, 5);
      expect(nonListening.stream).toBeCloseTo(0.38 + audioLvl * 0.12, 5);
      expect(listening.stream).toBeCloseTo((0.38 + audioLvl * 0.12) * 0.90, 5);
      expect(listening.sparks).toBeCloseTo(0.24 + audioLvl * 0.11, 5);
      expect(listening.sparks).toBeCloseTo(nonListening.sparks, 5);
    }
  });

  it("5 & 6. evaluates exact captureFade smoothstep(1.42, 1.68), 450 particleDensity scaling with stable object identity, and local parenting", () => {
    expect(evaluateCaptureFade(1.68)).toBeCloseTo(1.0, 5);
    expect(evaluateCaptureFade(1.55)).toBeCloseTo(0.5, 5);
    expect(evaluateCaptureFade(1.42)).toBeCloseTo(0.0, 5);
    expect(evaluateCaptureFade(1.35)).toBe(0.0);

    const c0 = computeParticleLayerCounts(0, false);
    expect(c0.total).toBe(0);
    const c25 = computeParticleLayerCounts(25, false);
    expect(c25).toBe(c0);
    expect(c25).toMatchObject({ dust: 29, bokeh: 6, stream: 52, sparks: 25, total: 112 });
    expect(computeParticleLayerCounts(50, false)).toMatchObject({ dust: 58, bokeh: 12, stream: 105, sparks: 50, total: 225 });
    expect(computeParticleLayerCounts(60, false)).toMatchObject({ dust: 70, bokeh: 14, stream: 126, sparks: 60, total: 270 });
    expect(computeParticleLayerCounts(100, false)).toMatchObject({ dust: 116, bokeh: 24, stream: 210, sparks: 100, total: 450 });

    const scene = new THREE.Scene();
    const reactorGroup = new THREE.Group();
    scene.add(reactorGroup);
    const particles = createReactorParticles(scene, 0xef4444, reactorGroup);
    expect(particles.dustParticles.parent).toBe(scene);
    expect(particles.bokehSystem.parent).toBe(scene);
    expect(particles.sparksSystem.parent).toBe(reactorGroup);
    expect(particles.energySparksSystem.parent).toBe(reactorGroup);

    const applied25 = particles.applyParticleDensity(25, false);
    expect(applied25).toMatchObject({ dust: 29, bokeh: 6, stream: 52, sparks: 25, total: 112 });
    const applied100 = particles.applyParticleDensity(100, false);
    expect(applied100).toBe(applied25);
    expect(applied100).toMatchObject({ dust: 116, bokeh: 24, stream: 210, sparks: 100, total: 450 });

    const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });
    const pos = (particles.sparksSystem.geometry.attributes.position as THREE.BufferAttribute).array as Float32Array;
    pos[0] = 1.43; pos[1] = 0.0;
    flow.updateFrame(0.05, {
      elapsedTime: 0.5,
      state: "listening",
      voiceState: "LISTENING",
      envelope: { smoothBass: 0.8, smoothMid: 0.8, smoothTreble: 0.8, smoothTotal: 0.8 },
      particleDensity: 100,
      coreCenterWorld: { x: 0, y: 0 },
      reducedMotion: false,
      accentColor: new THREE.Color(0xff1e2e),
      particleIntensity: 0.9,
      signatureEmission: 0.9,
      signatureParticleFocus: 0.9,
      stageRings: 1.0,
    });
    expect(Math.hypot(pos[0], pos[1])).toBeGreaterThanOrEqual(1.42);
    particles.dispose();
  });

  it("7, 8, 9 & 10. validates reusable result object identity, 4-band audio, lighting tiers, trenchRectLights symmetry, volumetricRays & Bloom", () => {
    const scene = new THREE.Scene();
    const materials = createReactorMaterials("red");
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, materials, lighting, "high");
    const particles = createReactorParticles(scene, 0xff1e2e, geometry.reactorGroup);
    const postfx = createMockPostFX();

    let volumetricRaysMesh: THREE.Mesh | null = null;
    let coreSpillLight: THREE.PointLight | null = null;
    const vertexLights: THREE.PointLight[] = [];
    const outerClampLights: THREE.PointLight[] = [];
    geometry.reactorGroup.traverse((c) => {
      if (c.name === "arc-core-volumetric-rays") volumetricRaysMesh = c as THREE.Mesh;
      if (c.name === "arc-core-spill-light") coreSpillLight = c as THREE.PointLight;
      if (c.name.startsWith("arc-vertex-light-")) vertexLights.push(c as THREE.PointLight);
      if (c.name.startsWith("arc-clamp-light-")) outerClampLights.push(c as THREE.PointLight);
    });

    expect(lighting.trenchRectLights).toHaveLength(3);
    const q0 = lighting.trenchRectLights[0].quaternion;
    for (let i = 0; i < 3; i++) {
      expect(lighting.trenchRectLights[i].parent?.name).toBe(`arc-trench-${i}`);
      expect(lighting.trenchRectLights[i].quaternion.x).toBeCloseTo(q0.x, 4);
      expect(lighting.trenchRectLights[i].quaternion.y).toBeCloseTo(q0.y, 4);
      expect(lighting.trenchRectLights[i].quaternion.z).toBeCloseTo(q0.z, 4);
      expect(lighting.trenchRectLights[i].quaternion.w).toBeCloseTo(q0.w, 4);
    }

    const energy = createReactorEnergyIlluminationController({
      materials,
      lighting,
      postfx: postfx as any,
      coreSpillLight,
      volumetricRaysMesh,
      vertexLights,
      outerClampLights,
    });
    const flow = createReactorParticleFlowController({ particles, coreMotesObj: null });

    const rawTargets = { bassTarget: 0.7, midTarget: 0.5, trebleTarget: 0.6, currentAudioTarget: 0.65 };
    const envRef1 = energy.stepAudioEnvelope(0.016, rawTargets, true);
    const flowInput = {
      elapsedTime: 0,
      state: "listening",
      voiceState: "LISTENING",
      envelope: envRef1,
      particleDensity: 100,
      coreCenterWorld: { x: 0, y: 0 },
      reducedMotion: false,
      accentColor: materials.currentColor,
      particleIntensity: 0.85,
      signatureEmission: 0.88,
      signatureParticleFocus: 0.92,
      stageRings: 1.0,
    };
    let stepRef1: any = null;
    let countsRef1: any = null;
    for (let f = 0; f < 60; f++) {
      const env = energy.stepAudioEnvelope(0.016, rawTargets, true);
      expect(env).toBe(envRef1);
      flowInput.elapsedTime = f * 0.016;
      const step = flow.updateFrame(0.016, flowInput);
      if (f === 0) {
        stepRef1 = step;
        countsRef1 = step.activeCounts;
      }
      expect(step).toBe(stepRef1);
      expect(step.activeCounts).toBe(countsRef1);
    }
    expect(envRef1.smoothBass).toBeGreaterThan(0.5);
    expect(envRef1.smoothMid).toBeGreaterThan(0.35);
    expect(envRef1.smoothTreble).toBeGreaterThan(0.45);
    expect(envRef1.smoothTotal).toBeGreaterThan(0.5);

    const plasmaEnergySpy = vi.spyOn(materials, "updateCorePlasmaEnergy");
    const energyInput = {
      elapsedTime: 1.0,
      state: "listening",
      envelope: envRef1,
      absorbedEnergy: 0.5,
      effectiveConfig: GRAPHICS_PRESETS.Eco,
      isGlowActive: true,
      masterGlow: 1.0,
      stageCenter: 1.0,
      stageTrench: 1.0,
      stageRings: 1.0,
      stageOuter: 1.0,
      coreIntensity: 0.85,
      bloomStrengthVisual: 0.75,
      glowIntensity: 0.88,
      coreJitter: 0.02,
      zoneFocus: { core: 1, lattice: 1, trench: 0.8, rings: 0.6, particles: 0.9 },
      manualPulseValue: 0,
      ramPulseMult: 1,
      reducedMotion: false,
    };
    const mockRenderer = {
      shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false, type: THREE.PCFSoftShadowMap },
    } as unknown as THREE.WebGLRenderer;
    const desktopCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 4096,
      maxAnisotropy: 16,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: false,
      supportsShadows: true,
      vendor: "NVIDIA",
      rendererName: "NVIDIA GeForce RTX 4070",
      isSoftwareGl: false,
    };
    const maliG57Caps: GpuCapabilities = {
      ...desktopCaps,
      maxAnisotropy: 4,
      maxSamples: 0,
      vendor: "ARM",
      rendererName: "Mali-G57 MC2",
    };
    const runWithPreset = (
      preset: "Eco" | "Balanced" | "HighFidelity" | "Cinematic" | "Ultra",
      caps: GpuCapabilities = desktopCaps
    ) => {
      const cfg = GRAPHICS_PRESETS[preset];
      materials.applyGraphicsConfig(cfg);
      lighting.applyGraphicsConfig(cfg, mockRenderer, caps);
      energyInput.effectiveConfig = cfg;
      for (let i = 0; i < 20; i++) energy.updateEnergy(0.016, energyInput);
    };

    runWithPreset("Eco");
    expect(lighting.coreLight.visible).toBe(true);
    expect(lighting.innerChamberLight.visible).toBe(false);
    expect(lighting.trenchRectLights[0].visible).toBe(false);
    expect(volumetricRaysMesh!.visible).toBe(false);
    expect(postfx.bloomPass.threshold).toBeCloseTo(0.62, 4);
    expect(postfx.bloomPass.radius).toBeLessThanOrEqual(0.17);
    expect(postfx.bloomPass.strength).toBeLessThanOrEqual(0.28);

    runWithPreset("Balanced");
    expect(lighting.innerChamberLight.visible).toBe(true);
    expect(outerClampLights[0].visible).toBe(true);
    expect(lighting.trenchRectLights[0].visible).toBe(false);
    expect(volumetricRaysMesh!.visible).toBe(false);
    expect(postfx.bloomPass.threshold).toBeCloseTo(0.56, 4);
    expect(postfx.bloomPass.radius).toBeLessThanOrEqual(0.19);
    expect(postfx.bloomPass.strength).toBeLessThanOrEqual(0.35);

    runWithPreset("Cinematic");
    expect(lighting.trenchRectLights[0].visible).toBe(true);
    expect(lighting.trenchRectLights[0].intensity).toBeGreaterThan(0.5);
    expect(volumetricRaysMesh!.visible).toBe(true);
    expect(postfx.bloomPass.threshold).toBeCloseTo(0.52, 4);
    expect(postfx.bloomPass.radius).toBeLessThanOrEqual(0.21);
    expect(postfx.bloomPass.strength).toBeLessThanOrEqual(0.40);
    expect(CORE_PLASMA_SHADER_CONFIG.cacheVersion).toBe("v5");
    expect(plasmaEnergySpy.mock.calls.length).toBeGreaterThan(2);
    expect(plasmaEnergySpy.mock.calls[0][0]).toBe(plasmaEnergySpy.mock.calls[1][0]);

    // ARC-108: confirmed Mali-G57 disables trenchRectLights even on Cinematic/Ultra while keeping trench point lights active
    for (const preset of ["Cinematic", "Ultra"] as const) {
      runWithPreset(preset, maliG57Caps);
      expect(lighting.isTrenchRectLightsAllowed()).toBe(false);
      expect(lighting.trenchRectLights[0].visible).toBe(false);
      expect(lighting.trenchRectLights[0].intensity).toBe(0);
      expect(lighting.trenchLights[0].visible).toBe(true);
      expect(lighting.trenchLights[0].intensity).toBeGreaterThan(0);
    }

    particles.dispose();
    lighting.dispose();
    materials.dispose();
  });

  it("11 & 12. sanitizes Software WebGL config and enforces single-owner dispose()", () => {
    const swCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 4096,
      maxAnisotropy: 1,
      maxSamples: 0,
      supportsHalfFloatColorBuffer: false,
      supportsDisjointTimerQuery: false,
      supportsShadows: false,
      vendor: "Google",
      rendererName: "Google SwiftShader",
      isSoftwareGl: true,
    };
    const sanitized = sanitizeConfigForCapabilities(GRAPHICS_PRESETS.Cinematic, swCaps);
    expect(sanitized.dynamicPointLights).toBe("eco");
    expect(sanitized.particleDensity).toBeLessThanOrEqual(25);
    expect(sanitized.glslPlasmaShader).toBe(false);
    expect(sanitized.volumetricRays).toBe(false);

    const scene = new THREE.Scene();
    const materials = createReactorMaterials("red");
    const lighting = createReactorLighting(scene, 0xff1e2e);
    buildReactorGeometry(scene, materials, lighting, "high");

    const trenchPointDisposeSpy = vi.spyOn(lighting.trenchLights[0], "dispose");
    const rectLightDisposeSpy = vi.spyOn(lighting.trenchRectLights[0], "dispose");

    lighting.dispose();
    expect(rectLightDisposeSpy).toHaveBeenCalledTimes(1);
    expect(trenchPointDisposeSpy).not.toHaveBeenCalled();
    materials.dispose();
  });
});
