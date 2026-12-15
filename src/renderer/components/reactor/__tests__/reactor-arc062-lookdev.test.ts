import { describe, it, expect, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { buildStudioSoftboxScene } from "../modules/reactor-environment";
import { STUDIO_LIGHT_PRESETS, createReactorLighting } from "../modules/reactor-lighting";
import {
  BASE_ENV_MAP_INTENSITY,
  createReactorMaterials,
} from "../modules/reactor-materials";
import { ReactorTextureRegistry } from "../modules/reactor-texture-registry";
import { buildReactorGeometry } from "../modules/reactor-geometry";
import { mapBloomRadius } from "../modules/reactor-postfx-shaders";
import {
  createReactorEnergyIlluminationController,
  type EnergyIlluminationFrameInput,
} from "../modules/reactor-energy-illumination";
import {
  GRAPHICS_PRESETS,
  type GraphicsPmremQuality,
} from "../../../features/settings/logic/graphics-presets";
import type { ReactorPostFX } from "../modules/reactor-postfx";

function ensureCanvasMock() {
  const makeCtx = (canvasObj: {
    width: number;
    height: number;
    __imageData?: Uint8ClampedArray;
  }) => {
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

  if (typeof globalThis.document === "undefined") {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === "canvas") {
          return {
            width: 256,
            height: 256,
            getContext: function () {
              return makeCtx(this);
            },
          };
        }
        return {};
      },
    };
    return;
  }

  if (typeof HTMLCanvasElement !== "undefined") {
    const proto = HTMLCanvasElement.prototype as any;
    if (!proto.__arc062Mocked) {
      proto.__arc062Mocked = true;
      proto.getContext = function () {
        return makeCtx(this);
      };
    }
  }
}

function measureMeanLinearScalar(tex: THREE.CanvasTexture): number {
  const data = (tex.image as any)?.__imageData as Uint8ClampedArray | undefined;
  expect(data).toBeDefined();
  let sum = 0;
  let count = 0;
  for (let i = 0; i < data!.length; i += 4) {
    sum += data![i + 1] / 255;
    count++;
  }
  return sum / Math.max(1, count);
}

function createMockPostFx(): ReactorPostFX {
  return {
    composer: {} as any,
    bloomPass: { enabled: true, strength: 0.18, radius: 0.30, threshold: 0.52 } as any,
    gtaoPass: null,
    bokehPass: null,
    applyGraphicsConfig: vi.fn(),
    setAdaptiveRenderScale: vi.fn(),
    setAdaptiveOverrides: vi.fn(),
    updateSize: vi.fn(),
    getEffectiveDpr: () => 1,
    getEffectiveRenderScale: () => 1,
    dispose: vi.fn(),
  };
}

describe("ARC-062 — Reactor Lighting & Optical Clarity Recalibration", () => {
  beforeEach(() => {
    ensureCanvasMock();
  });

  it("1. eliminates high-HDR white razor softboxes and balances dark crimson environmental accents", () => {
    const maxChannelByQuality: Record<GraphicsPmremQuality, number> = {
      eco: 0,
      standard: 0,
      high: 0,
    };

    for (const quality of ["eco", "standard", "high"] as GraphicsPmremQuality[]) {
      const envScene = buildStudioSoftboxScene(quality);
      const panels: THREE.Mesh[] = [];
      envScene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) panels.push(obj);
      });

      expect((envScene.background as THREE.Color).getHex()).toBe(0x030406);
      expect(panels.length).toBe(quality === "eco" ? 6 : 9);

      let maxChan = 0;
      for (const panel of panels) {
        const mat = panel.material as THREE.MeshBasicMaterial;
        maxChan = Math.max(maxChan, mat.color.r, mat.color.g, mat.color.b);
      }
      maxChannelByQuality[quality] = maxChan;

      // No panel should exceed restrained linear HDR ceiling (was up to 2.69 pure white in ARC-060)
      expect(maxChan).toBeLessThanOrEqual(1.15);

      // Panel 4 (ventral bounce) carries restrained dark-crimson dominance (R > G, B)
      const ventralColor = (panels[3].material as THREE.MeshBasicMaterial).color;
      expect(ventralColor.r).toBeGreaterThan(ventralColor.g * 3.0);
      expect(ventralColor.r).toBeGreaterThan(ventralColor.b * 2.0);

      if (quality !== "eco") {
        // Panel 8 replaces the pure-white 0xffffff razor strip with dark crimson crown accent
        const crownColor = (panels[8].material as THREE.MeshBasicMaterial).color;
        expect(crownColor.r).toBeGreaterThan(crownColor.g * 4.0);
        expect(crownColor.r).toBeLessThanOrEqual(0.45);
      }

      envScene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          (obj.material as THREE.Material).dispose();
        }
      });
    }

    expect(maxChannelByQuality.eco).toBeLessThan(maxChannelByQuality.standard);
    expect(maxChannelByQuality.standard).toBeLessThan(maxChannelByQuality.high);
  });

  it("2. enforces restrained monotonic direct studio lighting across Eco, Balanced, and Cinematic", () => {
    expect(STUDIO_LIGHT_PRESETS.key.intensity.eco).toBeLessThan(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(STUDIO_LIGHT_PRESETS.key.intensity.standard).toBeLessThan(STUDIO_LIGHT_PRESETS.key.intensity.shadowed);
    expect(STUDIO_LIGHT_PRESETS.key.intensity.shadowed).toBeLessThanOrEqual(2.25);

    expect(STUDIO_LIGHT_PRESETS.topSpot.intensity.eco).toBeLessThan(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard).toBeLessThan(STUDIO_LIGHT_PRESETS.topSpot.intensity.shadowed);
    expect(STUDIO_LIGHT_PRESETS.topSpot.intensity.shadowed).toBeLessThanOrEqual(0.85);

    expect(STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco).toBeLessThan(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);
    expect(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard).toBeLessThan(STUDIO_LIGHT_PRESETS.neutralRim.intensity.shadowed);
    expect(STUDIO_LIGHT_PRESETS.neutralRim.intensity.shadowed).toBeLessThanOrEqual(0.95);

    expect(STUDIO_LIGHT_PRESETS.fill.intensity.shadowed).toBeLessThanOrEqual(0.75);
    expect(STUDIO_LIGHT_PRESETS.hemi.intensity.shadowed).toBeLessThanOrEqual(0.40);
  });

  it("3. recalibrates metallic PBR maps to industrial satin ranges with locked envMapIntensity and optical glass contract", () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials("crimson", bundle);

    const tiMean = measureMeanLinearScalar(bundle.brushedTitanium.roughness);
    const gunMean = measureMeanLinearScalar(bundle.gunmetalRoughness);
    const cuMean = measureMeanLinearScalar(bundle.copper.roughness);
    const htMean = measureMeanLinearScalar(bundle.heatTintedRoughness);
    const anoMean = measureMeanLinearScalar(bundle.anodized.roughness);
    const carbMean = measureMeanLinearScalar(bundle.carbon.roughness);
    const cerMean = measureMeanLinearScalar(bundle.ceramic.roughness);

    expect(anoMean).toBeGreaterThanOrEqual(0.46);
    expect(anoMean).toBeLessThanOrEqual(0.52);
    expect(gunMean).toBeGreaterThanOrEqual(0.35);
    expect(gunMean).toBeLessThanOrEqual(0.41);
    expect(tiMean).toBeGreaterThanOrEqual(0.31);
    expect(tiMean).toBeLessThanOrEqual(0.37);
    expect(cuMean).toBeGreaterThanOrEqual(0.37);
    expect(cuMean).toBeLessThanOrEqual(0.43);

    // Strict 7-class monotonic roughness hierarchy
    expect(tiMean).toBeLessThan(gunMean);
    expect(gunMean).toBeLessThan(cuMean);
    expect(cuMean).toBeLessThan(htMean);
    expect(htMean).toBeLessThan(anoMean);
    expect(anoMean).toBeLessThan(carbMean);
    expect(carbMean).toBeLessThan(cerMean);

    // Optical glass contract preserved with restrained glare
    expect(mats.opticGlass.customProgramCacheKey()).toBe("arc-optic-glass-fresnel-v1");
    expect(mats.opticGlass.transmission).toBe(0);
    expect(mats.opticGlass.premultipliedAlpha).toBe(true);
    expect(mats.opticGlass.depthWrite).toBe(false);
    expect(mats.opticGlass.reflectivity).toBeLessThanOrEqual(0.75);
    expect(mats.opticGlass.clearcoat).toBeLessThanOrEqual(0.65);
    expect(mats.opticGlass.opacity).toBeCloseTo(0.14, 4);

    // Base envMapIntensity restrained even at Cinematic (122%)
    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, null);
    expect(mats.anodizedBlack.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.anodizedBlack * 1.22, 4);
    expect(mats.anodizedBlack.envMapIntensity).toBeLessThan(0.95);
    expect(mats.opticGlass.envMapIntensity).toBeLessThan(1.05);

    mats.dispose();
    registry.disposeAll();
  });

  it("4. enforces localized Bloom threshold, radius cap (overriding state-driver wide radius), and strength ceilings with zero allocations", () => {
    expect(mapBloomRadius(0.2)).toBeCloseTo(0.12, 5);
    expect(mapBloomRadius(0.8)).toBeCloseTo(0.28, 5);

    const scene = new THREE.Scene();
    const materials = createReactorMaterials("crimson");
    const lighting = createReactorLighting(scene, 0xff1e2e);
    buildReactorGeometry(scene, materials, lighting, "high");
    const postfx = createMockPostFx();

    const coreSpillLight = scene.getObjectByName("arc-core-spill-light") as THREE.PointLight | null;
    const volumetricRaysMesh = scene.getObjectByName("arc-core-volumetric-rays") as THREE.Mesh | null;
    const vertexLights = [0, 1, 2].map((i) => scene.getObjectByName(`arc-vertex-light-${i}`) as THREE.PointLight);
    const outerClampLights = [0, 1, 2].map((i) => scene.getObjectByName(`arc-clamp-light-${i}`) as THREE.PointLight);

    const plasmaSpy = vi.spyOn(materials, "updateCorePlasmaEnergy");
    const energy = createReactorEnergyIlluminationController({
      materials,
      lighting,
      postfx,
      sceneRefs: { coreSpillLight, vertexLights, outerClampLights, volumetricRaysMesh },
    });

    const input: EnergyIlluminationFrameInput = {
      elapsedTime: 4.0,
      state: "listening",
      envelope: {
        smoothTotal: 0.85,
        smoothBass: 0.78,
        smoothMid: 0.72,
        smoothTreble: 0.65,
        coreEnergyReservoir: 0.85,
      },
      absorbedEnergy: 0.5,
      effectiveConfig: GRAPHICS_PRESETS.Eco,
      isGlowActive: true,
      masterGlow: 1.0,
      stageCenter: 1.0,
      stageTrench: 1.0,
      stageRings: 1.0,
      stageOuter: 1.0,
      coreIntensity: 0.9,
      bloomStrengthVisual: 0.85,
      glowIntensity: 0.9,
      coreJitter: 0.0,
      zoneFocus: { core: 1, lattice: 1, trench: 0.85, rings: 0.7, particles: 0.9 },
      manualPulseValue: 0.2,
      ramPulseMult: 1.05,
      reducedMotion: false,
    };

    const cases: Array<{
      preset: "Eco" | "Balanced" | "HighFidelity" | "Cinematic" | "Ultra";
      minThreshold: number;
      maxRadius: number;
      maxStrength: number;
    }> = [
      { preset: "Eco", minThreshold: 0.62, maxRadius: 0.17, maxStrength: 0.28 },
      { preset: "Balanced", minThreshold: 0.56, maxRadius: 0.19, maxStrength: 0.35 },
      { preset: "HighFidelity", minThreshold: 0.54, maxRadius: 0.20, maxStrength: 0.37 },
      { preset: "Cinematic", minThreshold: 0.52, maxRadius: 0.21, maxStrength: 0.40 },
      { preset: "Ultra", minThreshold: 0.50, maxRadius: 0.22, maxStrength: 0.43 },
    ];

    for (const c of cases) {
      input.effectiveConfig = GRAPHICS_PRESETS[c.preset];
      for (let i = 0; i < 25; i++) {
        postfx.bloomPass.radius = 0.32;
        postfx.bloomPass.threshold = 0.52;
        energy.updateEnergy(0.016, input);
      }
      expect(postfx.bloomPass.threshold, `${c.preset} threshold`).toBeGreaterThanOrEqual(c.minThreshold);
      expect(postfx.bloomPass.radius, `${c.preset} radius`).toBeLessThanOrEqual(c.maxRadius);
      expect(postfx.bloomPass.strength, `${c.preset} strength`).toBeLessThanOrEqual(c.maxStrength);
    }

    // Zero per-frame allocation check: persistent plasma input object reused across calls
    expect(plasmaSpy.mock.calls.length).toBeGreaterThan(2);
    expect(plasmaSpy.mock.calls[0][0]).toBe(plasmaSpy.mock.calls[1][0]);

    lighting.dispose();
    materials.dispose();
  });
});
