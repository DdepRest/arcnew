import { describe, it, expect, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { STUDIO_LIGHT_PRESETS, createReactorLighting } from "../modules/reactor-lighting";
import { createReactorMaterials } from "../modules/reactor-materials";
import { buildReactorGeometry } from "../modules/reactor-geometry";
import { ReactorTextureRegistry } from "../modules/reactor-texture-registry";
import { attachStage1Diagnostics } from "../modules/reactor-stage1-diagnostics";
import { GRAPHICS_PRESETS } from "../../../features/settings/logic/graphics-presets";
import type { ReactorPostFX } from "../modules/reactor-postfx";
import type { GpuCapabilities } from "../modules/reactor-gpu-capabilities";

function ensureCanvasMock() {
  const makeCtx = (canvasObj: { width: number; height: number; __imageData?: Uint8ClampedArray }) => {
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
      createElement: (tag: string) =>
        tag === "canvas"
          ? {
              width: 256,
              height: 256,
              getContext: function () {
                return makeCtx(this);
              },
            }
          : {},
    };
  }
}

function createMockPostFx(): ReactorPostFX {
  return {
    composer: { render: vi.fn(), renderTarget1: null } as any,
    bloomPass: { enabled: true, strength: 0.22, radius: 0.16, threshold: 0.70 } as any,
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

describe("ARC-063 Stage 1 — Neutral Studio Illumination, Neutral Rim Light & Test B Diagnostics", () => {
  beforeEach(() => ensureCanvasMock());

  it("1. verifies full Neutral Rim Light specification, preserved topSpot role, and single-owner disposal", () => {
    const scene = new THREE.Scene();
    const lighting = createReactorLighting(scene, 0xff1e2e);

    // Light type, color, coordinates, target, and zero shadow overhead
    expect(lighting.neutralRimLight).toBeInstanceOf(THREE.DirectionalLight);
    expect(lighting.neutralRimLight.color.getHex()).toBe(0xdbe3f0);
    expect(lighting.neutralRimLight.position.toArray()).toEqual([11.0, 9.5, -13.5]);
    expect(lighting.neutralRimLight.target.position.toArray()).toEqual([0, 0, 0]);
    expect(lighting.neutralRimLight.castShadow).toBe(false);
    expect(lighting.neutralRimLight.parent).toBe(scene);
    expect(lighting.neutralRimLight.target.parent).toBe(scene);

    // Zero frontal +Z washout: light sits strictly behind XY plane (dot(frontNormal, dirToLight) < 0)
    const dirToRim = lighting.neutralRimLight.position.clone().normalize();
    expect(new THREE.Vector3(0, 0, 1).dot(dirToRim)).toBeLessThan(0);

    // topSpot role preserved independently
    expect(lighting.topSpot.position.toArray()).toEqual([1.4, 16.5, 10.8]);
    expect(lighting.topSpot).not.toBe(lighting.neutralRimLight);

    // Neutral ground bounce restored (zero crimson tint)
    expect(lighting.hemiLight.color.getHex()).toBe(0xcbd3e0);
    expect(lighting.hemiLight.groundColor.getHex()).toBe(0x161a24);

    // Profile tier scaling including Eco, Balanced, Cinematic, and Software WebGL
    const mockRenderer = {
      shadowMap: { enabled: false, type: THREE.PCFSoftShadowMap, needsUpdate: false },
    } as unknown as THREE.WebGLRenderer;

    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, mockRenderer, null);
    expect(lighting.neutralRimLight.visible).toBe(true);
    expect(lighting.neutralRimLight.intensity).toBe(0.60);
    expect(lighting.keyLight.intensity).toBe(1.86);
    expect(lighting.fillLight.intensity).toBe(0.63);
    expect(lighting.topSpot.intensity).toBe(0.56);
    expect(lighting.hemiLight.intensity).toBe(0.34);

    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, mockRenderer, null);
    expect(lighting.neutralRimLight.visible).toBe(true);
    expect(lighting.neutralRimLight.intensity).toBe(0.82);
    expect(lighting.keyLight.intensity).toBe(2.10);
    expect(lighting.fillLight.intensity).toBe(0.68); // contact shadow tier

    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, mockRenderer, null);
    expect(lighting.neutralRimLight.visible).toBe(true);
    expect(lighting.neutralRimLight.intensity).toBe(0.94);
    expect(lighting.keyLight.intensity).toBe(2.24);
    expect(lighting.fillLight.intensity).toBe(0.75);
    expect(lighting.topSpot.intensity).toBe(0.82);
    expect(lighting.hemiLight.intensity).toBe(0.40);

    const swCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 4096,
      maxAnisotropy: 1,
      maxSamples: 0,
      supportsHalfFloatColorBuffer: false,
      supportsDisjointTimerQuery: false,
      supportsShadows: false,
      vendor: "Google",
      rendererName: "SwiftShader",
      isSoftwareGl: true,
    };
    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, mockRenderer, swCaps);
    expect(lighting.neutralRimLight.visible).toBe(true);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco);

    // Single-owner disposal removes both neutralRimLight and its target
    const rimDisposeSpy = vi.spyOn(lighting.neutralRimLight, "dispose");
    lighting.dispose();
    expect(rimDisposeSpy).toHaveBeenCalledTimes(1);
    expect(lighting.neutralRimLight.parent).toBeNull();
    expect(lighting.neutralRimLight.target.parent).toBeNull();
  });

  it("2. validates Test B (Neutral-Only Lighting Render) diagnostic override preserves production neutral rig and restores red lights cleanly", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    const registry = new ReactorTextureRegistry();
    const materials = createReactorMaterials("crimson");
    const lighting = createReactorLighting(scene, 0xff1e2e);
    buildReactorGeometry(scene, materials, lighting, "high");
    const postfx = createMockPostFx();

    // Activate red local lights & emissives to simulate live Idle/Listening frame
    lighting.coreLight.intensity = 1.4;
    lighting.innerChamberLight.intensity = 1.2;
    lighting.rimLight.intensity = 0.7;
    lighting.trenchLights[0].intensity = 1.1;
    lighting.trenchRectLights[0].intensity = 1.8;
    const spillLight = scene.getObjectByName("arc-core-spill-light") as THREE.PointLight;
    spillLight.intensity = 1.9;
    materials.neonTubeMat.emissiveIntensity = 1.45;
    const raysMesh = scene.getObjectByName("arc-core-volumetric-rays") as THREE.Mesh;
    raysMesh.visible = true;

    const diag = attachStage1Diagnostics({
      scene,
      camera,
      renderer: {} as any,
      materials,
      lighting,
      postfx,
      textureRegistry: registry,
    });

    // Enable Test B — Neutral-Only Lighting Render
    expect(diag.setNeutralOnlyLightingMode(true)).toBe(true);

    // Production neutral lights stay 100% active at exact production intensities
    expect(lighting.hemiLight.intensity).toBe(STUDIO_LIGHT_PRESETS.hemi.intensity.standard);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.standard);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);

    // All red local lights, emissives, volumetric rays, and Bloom are muted
    expect(lighting.coreLight.intensity).toBe(0);
    expect(lighting.innerChamberLight.intensity).toBe(0);
    expect(lighting.rimLight.intensity).toBe(0);
    expect(lighting.trenchLights[0].intensity).toBe(0);
    expect(lighting.trenchRectLights[0].intensity).toBe(0);
    expect(spillLight.intensity).toBe(0);
    expect(materials.neonTubeMat.emissiveIntensity).toBe(0);
    expect(raysMesh.visible).toBe(false);
    expect(postfx.bloomPass.enabled).toBe(false);
    expect(postfx.bloomPass.strength).toBe(0);

    // Disable Test B — restores all saved red lights, emissives, visibility, and Bloom cleanly
    expect(diag.setNeutralOnlyLightingMode(false)).toBe(false);
    expect(lighting.coreLight.intensity).toBe(1.4);
    expect(lighting.innerChamberLight.intensity).toBe(1.2);
    expect(lighting.rimLight.intensity).toBe(0.7);
    expect(lighting.trenchLights[0].intensity).toBe(1.1);
    expect(lighting.trenchRectLights[0].intensity).toBe(1.8);
    expect(spillLight.intensity).toBe(1.9);
    expect(materials.neonTubeMat.emissiveIntensity).toBe(1.45);
    expect(raysMesh.visible).toBe(true);
    expect(postfx.bloomPass.enabled).toBe(true);
    expect(postfx.bloomPass.strength).toBe(0.22);

    diag.dispose();
    lighting.dispose();
    materials.dispose();
    registry.disposeAll();
  });
});
