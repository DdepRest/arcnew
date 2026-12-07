import { describe, it, expect, beforeEach, vi } from "vitest";
import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { STUDIO_LIGHT_PRESETS, createReactorLighting } from "../modules/reactor-lighting";
import { createReactorMaterials } from "../modules/reactor-materials";
import { buildReactorGeometry } from "../modules/reactor-geometry";
import { ReactorTextureRegistry } from "../modules/reactor-texture-registry";
import { attachStage1Diagnostics } from "../modules/reactor-stage1-diagnostics";
import { attachStage1DevDebugBridge } from "../modules/reactor-stage1-debug-bridge";
import { ColorGradingVignetteShader } from "../modules/reactor-postfx-shaders";
import type { ReactorPostFX } from "../modules/reactor-postfx";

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

function createTestHarness(options?: { colorGradeEnabled?: boolean; saturation?: number }) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
  const registry = new ReactorTextureRegistry();
  const materials = createReactorMaterials("crimson");
  const lighting = createReactorLighting(scene, 0xff1e2e);
  buildReactorGeometry(scene, materials, lighting, "high");

  const prodEnv = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  const envDisposeSpy = vi.spyOn(prodEnv, "dispose");
  scene.environment = prodEnv;

  const colorGradePass = new ShaderPass(ColorGradingVignetteShader);
  colorGradePass.enabled = options?.colorGradeEnabled ?? true;
  colorGradePass.uniforms.uContrast.value = 1.045;
  colorGradePass.uniforms.uSaturation.value = options?.saturation ?? 1.05;
  colorGradePass.uniforms.uVignette.value = 0.14;

  const bloomPass = { enabled: true, strength: 0.22, radius: 0.16, threshold: 0.70 } as any;
  const passes = [bloomPass, colorGradePass];
  const postfx: ReactorPostFX = {
    composer: { render: vi.fn(), renderTarget1: null, passes } as any,
    bloomPass,
    colorGradePass,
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

  // Seed live red local lights & emissives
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
  const envelopeMesh = scene.getObjectByName("arc-plasma-outer-envelope") as THREE.Mesh;
  envelopeMesh.visible = true;

  const diag = attachStage1Diagnostics({
    scene,
    camera,
    renderer: {} as any,
    materials,
    lighting,
    postfx,
    textureRegistry: registry,
  });
  let cleanupDevBridge: (() => void) | null = attachStage1DevDebugBridge(diag);
  const origDispose = diag.dispose.bind(diag);
  diag.dispose = () => {
    cleanupDevBridge?.();
    cleanupDevBridge = null;
    origDispose();
  };

  const cleanup = () => {
    diag.dispose();
    lighting.dispose();
    materials.dispose();
    registry.disposeAll();
    colorGradePass.dispose();
    prodEnv.dispose();
  };

  return {
    scene,
    camera,
    materials,
    lighting,
    postfx,
    colorGradePass,
    prodEnv,
    envDisposeSpy,
    spillLight,
    raysMesh,
    envelopeMesh,
    diag,
    cleanup,
  };
}

describe("ARC-064 — Stage 1 Diagnostic Isolation & A/B Render Reliability", () => {
  beforeEach(() => ensureCanvasMock());

  it("1. Test A Grayscale uses existing ColorGradingVignetteShader without adding passes and restores exact state", () => {
    // Case A: Balanced/Cinematic where colorGradePass starts enabled with uSaturation = 1.05
    const balanced = createTestHarness({ colorGradeEnabled: true, saturation: 1.05 });
    const passCountBefore = (balanced.postfx.composer as any).passes.length;

    expect(balanced.diag.isGrayscaleMode()).toBe(false);
    expect(balanced.diag.setGrayscaleMode(true)).toBe(true);
    expect(balanced.diag.isGrayscaleMode()).toBe(true);
    expect((balanced.postfx.composer as any).passes.length).toBe(passCountBefore);
    expect(balanced.colorGradePass.enabled).toBe(true);
    expect(balanced.colorGradePass.uniforms.uSaturation.value).toBe(0);
    expect(balanced.colorGradePass.uniforms.uContrast.value).toBe(1.045);
    expect(balanced.colorGradePass.uniforms.uVignette.value).toBe(0.14);

    // Survives simulated syncTargetsAndPasses() overwrite (e.g. window resize) on next animation frame
    balanced.colorGradePass.enabled = false;
    balanced.colorGradePass.uniforms.uSaturation.value = 1.05;
    balanced.diag.applyPostUpdateAndRender();
    expect(balanced.colorGradePass.enabled).toBe(true);
    expect(balanced.colorGradePass.uniforms.uSaturation.value).toBe(0);

    // Exact restoration on disable
    expect(balanced.diag.setGrayscaleMode(false)).toBe(false);
    expect(balanced.colorGradePass.enabled).toBe(true);
    expect(balanced.colorGradePass.uniforms.uSaturation.value).toBe(1.05);
    balanced.cleanup();

    // Case B: Eco where colorGradePass starts disabled with uSaturation = 1.0
    const eco = createTestHarness({ colorGradeEnabled: false, saturation: 1.0 });
    expect(eco.diag.setGrayscaleMode(true)).toBe(true);
    expect(eco.colorGradePass.enabled).toBe(true);
    expect(eco.colorGradePass.uniforms.uSaturation.value).toBe(0);

    expect(eco.diag.setGrayscaleMode(false)).toBe(false);
    expect(eco.colorGradePass.enabled).toBe(false);
    expect(eco.colorGradePass.uniforms.uSaturation.value).toBe(1.0);
    eco.cleanup();
  });

  it("2. isolates neutral-combined, neutral-direct-only (safe PMREM ref), and pmrem-only modes cleanly", () => {
    const h = createTestHarness();
    const { scene, lighting, postfx, prodEnv, envDisposeSpy, spillLight, raysMesh, materials, diag } = h;

    // A) neutral-combined: keeps production PMREM + 5 neutral direct lights, mutes red/emissives/Bloom
    expect(diag.setDiagnosticMode("neutral-combined")).toBe("neutral-combined");
    expect(diag.getDiagnosticMode()).toBe("neutral-combined");
    expect(scene.environment).toBe(prodEnv);
    expect(lighting.hemiLight.intensity).toBe(STUDIO_LIGHT_PRESETS.hemi.intensity.standard);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.standard);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);
    expect(lighting.coreLight.intensity).toBe(0);
    expect(spillLight.intensity).toBe(0);
    expect(materials.neonTubeMat.emissiveIntensity).toBe(0);
    expect(raysMesh.visible).toBe(false);
    expect(postfx.bloomPass.enabled).toBe(false);
    expect(postfx.bloomPass.strength).toBe(0);

    // B) neutral-direct-only: keeps 5 neutral direct lights, disables scene.environment without disposing
    expect(diag.setDiagnosticMode("neutral-direct-only")).toBe("neutral-direct-only");
    expect(scene.environment).toBeNull();
    expect(envDisposeSpy).not.toHaveBeenCalled();
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);
    expect(lighting.coreLight.intensity).toBe(0);
    expect(postfx.bloomPass.enabled).toBe(false);

    // C) pmrem-only: restores exact scene.environment ref, disables EVERY direct light
    expect(diag.setDiagnosticMode("pmrem-only")).toBe("pmrem-only");
    expect(scene.environment).toBe(prodEnv);
    expect(lighting.hemiLight.intensity).toBe(0);
    expect(lighting.keyLight.intensity).toBe(0);
    expect(lighting.fillLight.intensity).toBe(0);
    expect(lighting.topSpot.intensity).toBe(0);
    expect(lighting.neutralRimLight.intensity).toBe(0);
    expect(lighting.coreLight.intensity).toBe(0);
    expect(spillLight.intensity).toBe(0);
    expect(materials.neonTubeMat.emissiveIntensity).toBe(0);
    expect(postfx.bloomPass.enabled).toBe(false);

    // D) production: exact full restoration without disposing prodEnv
    expect(diag.setDiagnosticMode("production")).toBe("production");
    expect(scene.environment).toBe(prodEnv);
    expect(envDisposeSpy).not.toHaveBeenCalled();
    expect(lighting.hemiLight.intensity).toBe(STUDIO_LIGHT_PRESETS.hemi.intensity.standard);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.standard);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);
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

    h.cleanup();
  });

  it("3. handles material arrays (non-first emissive & additive entries) and shared materials without drift", () => {
    const h = createTestHarness();
    const { scene, diag } = h;

    const geo = new THREE.BoxGeometry(1, 1, 1);
    const opaqueMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissiveIntensity: 0 });
    const emissiveIndex1Mat = new THREE.MeshStandardMaterial({
      color: 0x111111,
      emissive: 0xff1e2e,
      emissiveIntensity: 2.35,
    });
    const additiveIndex1Mat = new THREE.MeshBasicMaterial({
      color: 0xff2233,
      blending: THREE.AdditiveBlending,
      transparent: true,
    });
    const sharedEmissiveMat = new THREE.MeshStandardMaterial({
      color: 0x101010,
      emissive: 0xff3030,
      emissiveIntensity: 1.75,
    });

    const multiEmissiveMesh = new THREE.Mesh(geo, [opaqueMat, emissiveIndex1Mat]);
    multiEmissiveMesh.name = "test-multi-emissive-mesh";

    const multiAdditiveMesh = new THREE.Mesh(geo, [sharedEmissiveMat, additiveIndex1Mat]);
    multiAdditiveMesh.name = "test-multi-additive-mesh";

    const sharedPeerMesh = new THREE.Mesh(geo, sharedEmissiveMat);
    sharedPeerMesh.name = "test-shared-peer-mesh";

    scene.add(multiEmissiveMesh, multiAdditiveMesh, sharedPeerMesh);

    // Enter neutral-direct-only -> index 1 emissive muted, index 1 additive mesh hidden, shared emissive muted once
    diag.setDiagnosticMode("neutral-direct-only");
    expect(emissiveIndex1Mat.emissiveIntensity).toBe(0);
    expect(multiEmissiveMesh.visible).toBe(true);
    expect(multiAdditiveMesh.visible).toBe(false);
    expect(sharedEmissiveMat.emissiveIntensity).toBe(0);
    expect(sharedPeerMesh.visible).toBe(true);

    // Reapply across another frame -> still muted, original values preserved
    diag.applyPostUpdateAndRender();
    expect(emissiveIndex1Mat.emissiveIntensity).toBe(0);
    expect(sharedEmissiveMat.emissiveIntensity).toBe(0);
    expect(multiAdditiveMesh.visible).toBe(false);

    // Switch directly to pmrem-only, then back to production -> exact original values restored
    diag.setDiagnosticMode("pmrem-only");
    expect(emissiveIndex1Mat.emissiveIntensity).toBe(0);
    expect(sharedEmissiveMat.emissiveIntensity).toBe(0);
    expect(multiAdditiveMesh.visible).toBe(false);

    diag.setDiagnosticMode("production");
    expect(emissiveIndex1Mat.emissiveIntensity).toBe(2.35);
    expect(sharedEmissiveMat.emissiveIntensity).toBe(1.75);
    expect(multiEmissiveMesh.visible).toBe(true);
    expect(multiAdditiveMesh.visible).toBe(true);
    expect(sharedPeerMesh.visible).toBe(true);

    geo.dispose();
    opaqueMat.dispose();
    emissiveIndex1Mat.dispose();
    additiveIndex1Mat.dispose();
    sharedEmissiveMat.dispose();
    h.cleanup();
  });

  it("4. stays effective across repeated stateDriver animation frames, direct mode chains, and backward-compatible alias", () => {
    const h = createTestHarness();
    const { scene, lighting, postfx, prodEnv, spillLight, raysMesh, envelopeMesh, materials, colorGradePass, diag } = h;

    // Backward-compatible alias maps cleanly to neutral-combined / production
    expect(diag.setNeutralOnlyLightingMode(true)).toBe(true);
    expect(diag.getDiagnosticMode()).toBe("neutral-combined");
    expect(diag.setNeutralOnlyLightingMode(false)).toBe(false);
    expect(diag.getDiagnosticMode()).toBe("production");

    // Combine neutral-direct-only + orthogonal Test A Grayscale
    diag.setDiagnosticMode("neutral-direct-only");
    diag.setGrayscaleMode(true);

    // Simulate 5 continuous animation frames where stateDriver overwrites lights, emissives, overlays & Bloom
    for (let frame = 0; frame < 5; frame++) {
      lighting.coreLight.intensity = 1.6 + frame * 0.1;
      spillLight.intensity = 2.0;
      materials.neonTubeMat.emissiveIntensity = 1.5;
      raysMesh.visible = true;
      envelopeMesh.visible = true;
      postfx.bloomPass.enabled = true;
      postfx.bloomPass.strength = 0.24;

      diag.applyPostUpdateAndRender();

      expect(scene.environment).toBeNull();
      expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
      expect(lighting.coreLight.intensity).toBe(0);
      expect(spillLight.intensity).toBe(0);
      expect(materials.neonTubeMat.emissiveIntensity).toBe(0);
      expect(raysMesh.visible).toBe(false);
      expect(envelopeMesh.visible).toBe(false);
      expect(postfx.bloomPass.enabled).toBe(false);
      expect(postfx.bloomPass.strength).toBe(0);
      expect(colorGradePass.enabled).toBe(true);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(0);
    }

    // Direct mode chaining without intermediate production resets must remain lossless & idempotent
    diag.setDiagnosticMode("pmrem-only");
    diag.setDiagnosticMode("pmrem-only");
    expect(scene.environment).toBe(prodEnv);
    expect(lighting.keyLight.intensity).toBe(0);
    expect(colorGradePass.uniforms.uSaturation.value).toBe(0); // grayscale stays orthogonal

    diag.setDiagnosticMode("neutral-combined");
    expect(scene.environment).toBe(prodEnv);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.coreLight.intensity).toBe(0);

    // If an external PMREM update re-attaches a new live environment while in neutral-direct-only,
    // diagnostics capture and later restore the new live reference rather than a stale one.
    const liveEnv2 = new THREE.DataTexture(new Uint8Array([64, 64, 64, 255]), 1, 1);
    diag.setDiagnosticMode("neutral-direct-only");
    expect(scene.environment).toBeNull();
    scene.environment = liveEnv2;
    diag.applyPostUpdateAndRender();
    expect(scene.environment).toBeNull();
    diag.setDiagnosticMode("production");
    expect(scene.environment).toBe(liveEnv2);

    // Restore original prodEnv before cleanup
    scene.environment = prodEnv;
    liveEnv2.dispose();
    h.cleanup();
  });

  it("5. restores full scene, environment, and colorGradePass cleanly on dispose() and repeated calls", () => {
    const h = createTestHarness({ colorGradeEnabled: true, saturation: 1.05 });
    const { scene, lighting, postfx, prodEnv, envDisposeSpy, spillLight, raysMesh, materials, colorGradePass, diag } = h;

    diag.setDiagnosticMode("neutral-direct-only");
    diag.setGrayscaleMode(true);
    expect(scene.environment).toBeNull();
    expect(colorGradePass.uniforms.uSaturation.value).toBe(0);

    // Calling dispose() directly from active isolation + grayscale must restore everything cleanly
    diag.dispose();
    diag.dispose(); // idempotent second dispose

    expect(scene.environment).toBe(prodEnv);
    expect(envDisposeSpy).not.toHaveBeenCalled();
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.coreLight.intensity).toBe(1.4);
    expect(spillLight.intensity).toBe(1.9);
    expect(materials.neonTubeMat.emissiveIntensity).toBe(1.45);
    expect(raysMesh.visible).toBe(true);
    expect(postfx.bloomPass.enabled).toBe(true);
    expect(postfx.bloomPass.strength).toBe(0.22);
    expect(colorGradePass.enabled).toBe(true);
    expect(colorGradePass.uniforms.uSaturation.value).toBe(1.05);

    lighting.dispose();
    materials.dispose();
    colorGradePass.dispose();
    prodEnv.dispose();
  });

  it("6. exposes DEV window.__reactorStage1Debug API, keeps legacy studio mode mutually exclusive, and resets completely", () => {
    const prevWindow = (globalThis as any).window;
    const mockWin: Record<string, any> = {};
    (globalThis as any).window = mockWin;

    try {
      const h = createTestHarness({ colorGradeEnabled: true, saturation: 1.05 });
      const { scene, lighting, postfx, prodEnv, colorGradePass, diag } = h;
      const debugApi = mockWin.__reactorStage1Debug;

      expect(debugApi).toBeDefined();
      expect(typeof debugApi.setDiagnosticMode).toBe("function");
      expect(typeof debugApi.getDiagnosticMode).toBe("function");
      expect(typeof debugApi.setGrayscaleMode).toBe("function");
      expect(typeof debugApi.isGrayscaleMode).toBe("function");
      expect(typeof debugApi.setNeutralOnlyLightingMode).toBe("function");
      expect(typeof debugApi.reset).toBe("function");

      // Switch into neutral-direct-only, then legacy neutralStudioMode -> must restore scene.environment first
      debugApi.setDiagnosticMode("neutral-direct-only");
      expect(scene.environment).toBeNull();
      debugApi.setNeutralStudioMode(true, false);
      expect(debugApi.getDiagnosticMode()).toBe("production");
      expect(scene.environment).toBe(prodEnv);

      // Switch back to pmrem-only + grayscale, then call reset() -> full restoration
      debugApi.setDiagnosticMode("pmrem-only");
      debugApi.setGrayscaleMode(true);
      expect(lighting.keyLight.intensity).toBe(0);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(0);

      debugApi.reset();
      debugApi.reset(); // idempotent repeat
      expect(debugApi.getDiagnosticMode()).toBe("production");
      expect(debugApi.isGrayscaleMode()).toBe(false);
      expect(scene.environment).toBe(prodEnv);
      expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
      expect(postfx.bloomPass.enabled).toBe(true);
      expect(postfx.bloomPass.strength).toBe(0.22);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(1.05);

      diag.dispose();
      expect(mockWin.__reactorStage1Debug).toBeUndefined();
      lighting.dispose();
      h.materials.dispose();
      colorGradePass.dispose();
      prodEnv.dispose();
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });

  it("7. terminates active legacy neutralStudio mode on production transition while preserving orthogonal grayscale", () => {
    const prevWindow = (globalThis as any).window;
    const mockWin: Record<string, any> = {};
    (globalThis as any).window = mockWin;

    try {
      const h = createTestHarness({ colorGradeEnabled: true, saturation: 1.05 });
      const { scene, lighting, postfx, materials, colorGradePass, spillLight, diag } = h;
      const debugApi = mockWin.__reactorStage1Debug;

      const originalBg = new THREE.Color(0x050608);
      scene.background = originalBg;

      // Case A: Enable legacy neutral studio (with swatches) + orthogonal grayscale, then setDiagnosticMode('production')
      debugApi.setGrayscaleMode(true);
      debugApi.setNeutralStudioMode(true, true);

      expect(scene.getObjectByName("arc-stage1-neutral-studio-rig")).toBeDefined();
      expect(scene.getObjectByName("arc-stage1-material-swatches")).toBeDefined();
      expect(scene.background).not.toBe(originalBg);
      expect(lighting.keyLight.intensity).toBe(0);
      expect(lighting.coreLight.intensity).toBe(0);
      expect(spillLight.intensity).toBe(0);
      expect(materials.neonTubeMat.emissiveIntensity).toBe(0);
      expect(postfx.bloomPass.enabled).toBe(false);
      expect(postfx.bloomPass.strength).toBe(0);
      expect(debugApi.getDiagnosticMode()).toBe("production");

      // Entering 'production' must still terminate legacy neutral studio even though activeDiagnosticMode is already 'production'
      expect(debugApi.setDiagnosticMode("production")).toBe("production");
      expect(debugApi.getDiagnosticMode()).toBe("production");
      expect(scene.getObjectByName("arc-stage1-neutral-studio-rig")).toBeUndefined();
      expect(scene.getObjectByName("arc-stage1-material-swatches")).toBeUndefined();
      expect(scene.background).toBe(originalBg);
      expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
      expect(lighting.coreLight.intensity).toBe(1.4);
      expect(spillLight.intensity).toBe(1.9);
      expect(materials.neonTubeMat.emissiveIntensity).toBe(1.45);
      expect(postfx.bloomPass.enabled).toBe(true);
      expect(postfx.bloomPass.strength).toBe(0.22);

      // Orthogonal grayscale must remain active across the lighting transition
      expect(debugApi.isGrayscaleMode()).toBe(true);
      expect(colorGradePass.enabled).toBe(true);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(0);

      // Subsequent animation frame must NOT re-attach legacy studio rig or swatches
      diag.applyPostUpdateAndRender();
      expect(scene.getObjectByName("arc-stage1-neutral-studio-rig")).toBeUndefined();
      expect(scene.getObjectByName("arc-stage1-material-swatches")).toBeUndefined();
      expect(scene.background).toBe(originalBg);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(0);

      // Case B: Repeat using setNeutralOnlyLightingMode(false) while legacy neutral studio is active (with null background)
      scene.background = null;
      debugApi.setNeutralStudioMode(true, true);
      expect(scene.getObjectByName("arc-stage1-neutral-studio-rig")).toBeDefined();
      expect(scene.getObjectByName("arc-stage1-material-swatches")).toBeDefined();
      expect(scene.background).not.toBeNull();

      expect(debugApi.setNeutralOnlyLightingMode(false)).toBe(false);
      expect(debugApi.getDiagnosticMode()).toBe("production");
      expect(scene.getObjectByName("arc-stage1-neutral-studio-rig")).toBeUndefined();
      expect(scene.getObjectByName("arc-stage1-material-swatches")).toBeUndefined();
      expect(scene.background).toBeNull();
      expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
      expect(lighting.coreLight.intensity).toBe(1.4);
      expect(materials.neonTubeMat.emissiveIntensity).toBe(1.45);
      expect(postfx.bloomPass.enabled).toBe(true);
      expect(postfx.bloomPass.strength).toBe(0.22);
      expect(debugApi.isGrayscaleMode()).toBe(true);
      expect(colorGradePass.uniforms.uSaturation.value).toBe(0);

      // Repeated calls remain idempotent
      expect(debugApi.setDiagnosticMode("production")).toBe("production");
      expect(debugApi.setNeutralOnlyLightingMode(false)).toBe(false);
      expect(scene.background).toBeNull();
      expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
      expect(postfx.bloomPass.enabled).toBe(true);
      expect(postfx.bloomPass.strength).toBe(0.22);
      expect(debugApi.isGrayscaleMode()).toBe(true);

      h.cleanup();
      expect(mockWin.__reactorStage1Debug).toBeUndefined();
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });
});
