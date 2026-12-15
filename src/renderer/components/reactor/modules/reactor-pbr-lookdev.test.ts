import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  ReactorTextureRegistry,
  type ReactorPbrTextureBundle,
} from './reactor-texture-registry';
import {
  BASE_ENV_MAP_INTENSITY,
  createReactorMaterials,
} from './reactor-materials';
import {
  createReactorLighting,
  STUDIO_LIGHT_PRESETS,
} from './reactor-lighting';
import { GRAPHICS_PRESETS } from '../../../features/settings/logic/graphics-presets';

/**
 * Exact IEC 61966-2-1 sRGB [0..1] -> Linear [0..1] decode function
 * matching Three.js SRGBColorSpace hardware decoding.
 */
function srgbToLinear(srgb: number): number {
  const c = Math.max(0, Math.min(1, srgb));
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

function ensureCanvas2dBufferMock() {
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

  if (typeof globalThis.document === 'undefined') {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          const obj: any = {
            width: 256,
            height: 256,
            getContext: function () {
              return makeCtx(this);
            },
          };
          return obj;
        }
        return {};
      },
    };
    return;
  }

  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype as any;
    proto.__arcMocked = true;
    proto.getContext = function () {
      return makeCtx(this);
    };
  }
}

function measureDecodedLinearAlbedoStats(tex: THREE.CanvasTexture): {
  min: number;
  max: number;
  mean: number;
} {
  const data = (tex.image as any).__imageData as Uint8ClampedArray;
  expect(data).toBeInstanceOf(Uint8ClampedArray);
  const pixelCount = data.length / 4;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;

  for (let i = 0; i < pixelCount; i++) {
    const r = srgbToLinear(data[i * 4] / 255);
    const g = srgbToLinear(data[i * 4 + 1] / 255);
    const b = srgbToLinear(data[i * 4 + 2] / 255);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (luma < min) min = luma;
    if (luma > max) max = luma;
    sum += luma;
  }

  return { min, max, mean: sum / pixelCount };
}

function measureLinearScalarMapStats(tex: THREE.CanvasTexture): {
  min: number;
  max: number;
  mean: number;
} {
  const data = (tex.image as any).__imageData as Uint8ClampedArray;
  expect(data).toBeInstanceOf(Uint8ClampedArray);
  const pixelCount = data.length / 4;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;

  for (let i = 0; i < pixelCount; i++) {
    const val = data[i * 4 + 1] / 255;
    if (val < min) min = val;
    if (val > max) max = val;
    sum += val;
  }

  return { min, max, mean: sum / pixelCount };
}

describe('ARC-055 — Black Aerospace Readability, Structural Depth & Optical Glass', () => {
  beforeEach(() => {
    ensureCanvas2dBufferMock();
  });

  it('1. validates decoded linear albedo range, F0 floor, and monotonic 6-level obsidian reflectance ordering', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('crimson');

    const carbonAlbedo = measureDecodedLinearAlbedoStats(bundle.carbon.albedo);
    const ceramicAlbedo = measureDecodedLinearAlbedoStats(bundle.ceramic.albedo);
    const anodizedAlbedo = measureDecodedLinearAlbedoStats(bundle.anodized.albedo);
    const titaniumAlbedo = measureDecodedLinearAlbedoStats(bundle.brushedTitanium.albedo);
    const copperAlbedo = measureDecodedLinearAlbedoStats(bundle.copper.albedo);

    // ARC-055 calibrated obsidian linear bounds (allowing +/- 0.003 for 8-bit sRGB quantization)
    expect(carbonAlbedo.min).toBeGreaterThanOrEqual(0.008);
    expect(carbonAlbedo.max).toBeLessThanOrEqual(0.024);
    expect(carbonAlbedo.mean).toBeGreaterThanOrEqual(0.012);
    expect(carbonAlbedo.mean).toBeLessThanOrEqual(0.019);

    expect(ceramicAlbedo.min).toBeGreaterThanOrEqual(0.018);
    expect(ceramicAlbedo.max).toBeLessThanOrEqual(0.034);
    expect(ceramicAlbedo.mean).toBeGreaterThanOrEqual(0.022);
    expect(ceramicAlbedo.mean).toBeLessThanOrEqual(0.029);

    expect(anodizedAlbedo.min).toBeGreaterThanOrEqual(0.041);
    expect(anodizedAlbedo.max).toBeLessThanOrEqual(0.065);
    expect(anodizedAlbedo.mean).toBeGreaterThanOrEqual(0.049);
    expect(anodizedAlbedo.mean).toBeLessThanOrEqual(0.056);

    // Physical anodized specular floor F0 = mix(0.04, albedo, metalness) >= 0.038
    expect(mats.anodizedBlack.metalness).toBeCloseTo(0.88, 4);
    expect(mats.ringFrameMat.metalness).toBeCloseTo(0.91, 4);
    expect(mats.heatTintedMetal.metalness).toBeCloseTo(0.89, 4);
    expect(mats.brushedTitanium.metalness).toBeCloseTo(0.92, 4);
    expect(mats.darkCarbon.metalness).toBeCloseTo(0.08, 4);
    expect(mats.darkCeramic.metalness).toBeCloseTo(0.03, 4);
    expect(mats.copperWinding.metalness).toBeCloseTo(0.91, 4);
    expect(mats.singularityFacetedMat.metalness).toBeCloseTo(0.94, 4);
    expect(mats.singularityFacetedMat.roughness).toBeCloseTo(0.42, 4);
    expect(mats.neonTubeMat.metalness).toBeCloseTo(0.26, 4);
    expect(mats.neonTubeMat.roughness).toBeCloseTo(0.13, 4);
    expect(mats.coreDiodeMat.metalness).toBeCloseTo(0.28, 4);
    expect(mats.coreDiodeMat.roughness).toBeCloseTo(0.11, 4);
    expect(mats.arcCenterLogoMat.color.getHex()).toBe(0xffffff);
    expect(mats.arcCenterLogoMat.opacity).toBeLessThanOrEqual(0.86);

    const anodizedF0 = 0.04 * (1 - mats.anodizedBlack.metalness) + anodizedAlbedo.mean * mats.anodizedBlack.metalness;
    expect(anodizedF0).toBeGreaterThanOrEqual(0.038);

    // Tempered shroud (heatTintedMetal, 0x454e5e) linear luma ~0.0752
    const shroudLinearLuma =
      0.2126 * mats.heatTintedMetal.color.r +
      0.7152 * mats.heatTintedMetal.color.g +
      0.0722 * mats.heatTintedMetal.color.b;
    expect(shroudLinearLuma).toBeGreaterThanOrEqual(0.071);
    expect(shroudLinearLuma).toBeLessThanOrEqual(0.080);

    // Dark Gunmetal (ringFrameMat, 0x505a6b) linear luma ~0.1008 (>=1.85x over Obsidian Titanium)
    const gunmetalLinearLuma =
      0.2126 * mats.ringFrameMat.color.r +
      0.7152 * mats.ringFrameMat.color.g +
      0.0722 * mats.ringFrameMat.color.b;
    expect(gunmetalLinearLuma).toBeGreaterThanOrEqual(0.096);
    expect(gunmetalLinearLuma).toBeLessThanOrEqual(0.106);
    expect(gunmetalLinearLuma / anodizedAlbedo.mean).toBeGreaterThanOrEqual(1.85);

    // Selective Brushed Titanium linear 0.125..0.166 (center ~0.144, Rec.709 luma ~0.1423)
    expect(titaniumAlbedo.min).toBeGreaterThanOrEqual(0.120);
    expect(titaniumAlbedo.max).toBeLessThanOrEqual(0.171);
    expect(titaniumAlbedo.mean).toBeGreaterThanOrEqual(0.136);
    expect(titaniumAlbedo.mean).toBeLessThanOrEqual(0.149);

    // Smoked Copper luma ~0.128 (rare functional bronze-copper)
    expect(copperAlbedo.mean).toBeGreaterThanOrEqual(0.115);
    expect(copperAlbedo.mean).toBeLessThanOrEqual(0.140);

    // Strict monotonic reflectance hierarchy:
    // carbon < ceramic < anodized < heatTintedMetal < ringFrameMat (dark gunmetal) < brushedTitanium
    expect(carbonAlbedo.mean).toBeLessThan(ceramicAlbedo.mean);
    expect(ceramicAlbedo.mean).toBeLessThan(anodizedAlbedo.mean);
    expect(anodizedAlbedo.mean).toBeLessThan(shroudLinearLuma);
    expect(shroudLinearLuma).toBeLessThan(gunmetalLinearLuma);
    expect(gunmetalLinearLuma).toBeLessThan(titaniumAlbedo.mean);

    mats.dispose();
    registry.disposeAll();
  });

  it('2. enforces SRGBColorSpace on albedos and NoColorSpace on normal/roughness/ao across tiers', async () => {
    const registry = new ReactorTextureRegistry();
    const bootstrap = registry.getBootstrapBundle(4, true);

    const tier512 = await new Promise<ReactorPbrTextureBundle>((resolve) => {
      registry.requestTier(512, 8, true, resolve);
    });

    for (const bundle of [bootstrap, tier512]) {
      for (const set of [
        bundle.anodized,
        bundle.brushedTitanium,
        bundle.carbon,
        bundle.ceramic,
        bundle.copper,
      ]) {
        expect(set.albedo.colorSpace).toBe(THREE.SRGBColorSpace);
        expect(set.normal.colorSpace).toBe(THREE.NoColorSpace);
        expect(set.roughness.colorSpace).toBe(THREE.NoColorSpace);
        if (set.ao) {
          expect(set.ao.colorSpace).toBe(THREE.NoColorSpace);
        }
      }
      for (const extraRough of [bundle.gunmetalRoughness, bundle.heatTintedRoughness]) {
        expect(extraRough.colorSpace).toBe(THREE.NoColorSpace);
        expect(extraRough.wrapS).toBe(THREE.RepeatWrapping);
        expect(extraRough.wrapT).toBe(THREE.RepeatWrapping);
        expect(extraRough.repeat.x).toBe(2);
        expect(extraRough.repeat.y).toBe(2);
        expect((extraRough.image as any).width).toBe(bundle.tier);
      }
    }

    registry.disposeAll();
  });

  it('3. prevents roughness double-multiplication and enforces 7-class roughness separation with independent gunmetal/heatTinted maps', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('crimson', bundle);

    // Every material with a roughnessMap must have scalar roughness === 1.0
    for (const mat of [
      mats.anodizedBlack,
      mats.brushedTitanium,
      mats.ringFrameMat,
      mats.darkCarbon,
      mats.darkCeramic,
      mats.copperWinding,
      mats.heatTintedMetal,
    ]) {
      expect(mat.roughnessMap).toBeTruthy();
      expect(mat.roughness).toBe(1.0);
    }

    // ringFrameMat and heatTintedMetal share anodized.normal but bind independent roughnessMaps
    expect(mats.ringFrameMat.normalMap).toBe(bundle.anodized.normal);
    expect(mats.ringFrameMat.roughnessMap).toBe(bundle.gunmetalRoughness);
    expect(mats.ringFrameMat.roughnessMap).not.toBe(bundle.anodized.roughness);
    expect(mats.ringFrameMat.map).toBeNull();
    expect(mats.ringFrameMat.color.getHex()).toBe(0x505a6b);

    expect(mats.heatTintedMetal.normalMap).toBe(bundle.anodized.normal);
    expect(mats.heatTintedMetal.roughnessMap).toBe(bundle.heatTintedRoughness);
    expect(mats.heatTintedMetal.roughnessMap).not.toBe(bundle.anodized.roughness);
    expect(mats.heatTintedMetal.roughnessMap).not.toBe(bundle.gunmetalRoughness);

    // Measure actual min, max, mean across all 7 textured roughness maps
    const titaniumRough = measureLinearScalarMapStats(bundle.brushedTitanium.roughness);
    const gunmetalRough = measureLinearScalarMapStats(bundle.gunmetalRoughness);
    const copperRough = measureLinearScalarMapStats(bundle.copper.roughness);
    const heatTintedRough = measureLinearScalarMapStats(bundle.heatTintedRoughness);
    const anodizedRough = measureLinearScalarMapStats(bundle.anodized.roughness);
    const carbonRough = measureLinearScalarMapStats(bundle.carbon.roughness);
    const ceramicRough = measureLinearScalarMapStats(bundle.ceramic.roughness);

    expect(titaniumRough.min).toBeGreaterThanOrEqual(0.30);
    expect(titaniumRough.max).toBeLessThanOrEqual(0.38);
    expect(gunmetalRough.min).toBeGreaterThanOrEqual(0.34);
    expect(gunmetalRough.max).toBeLessThanOrEqual(0.42);
    expect(copperRough.min).toBeGreaterThanOrEqual(0.36);
    expect(copperRough.max).toBeLessThanOrEqual(0.44);
    expect(heatTintedRough.min).toBeGreaterThanOrEqual(0.39);
    expect(heatTintedRough.max).toBeLessThanOrEqual(0.47);
    expect(anodizedRough.min).toBeGreaterThanOrEqual(0.45);
    expect(anodizedRough.max).toBeLessThanOrEqual(0.53);
    expect(carbonRough.min).toBeGreaterThanOrEqual(0.51);
    expect(carbonRough.max).toBeLessThanOrEqual(0.65);
    expect(ceramicRough.min).toBeGreaterThanOrEqual(0.82);
    expect(ceramicRough.max).toBeLessThanOrEqual(0.94);

    // Strict 7-class effective roughness ordering + separate optical glass class (0.08, no roughnessMap)
    expect(mats.opticGlass.roughnessMap).toBeNull();
    expect(mats.opticGlass.roughness).toBeCloseTo(0.08, 4);
    expect(titaniumRough.mean).toBeLessThan(gunmetalRough.mean);
    expect(gunmetalRough.mean).toBeLessThan(copperRough.mean);
    expect(copperRough.mean).toBeLessThan(heatTintedRough.mean);
    expect(heatTintedRough.mean).toBeLessThan(anodizedRough.mean);
    expect(anodizedRough.mean).toBeLessThan(carbonRough.mean);
    expect(carbonRough.mean).toBeLessThan(ceramicRough.mean);

    mats.dispose();
    registry.disposeAll();
  });

  it('4. guarantees procedural fallback, opticGlass physical Fresnel contract, envMapIntensity sync, and STUDIO_LIGHT_PRESETS parity', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('crimson', bundle);
    expect(bundle.tier).toBe(256);

    // Verify opticGlass single-pass alpha-blended contract
    expect(mats.opticGlass.transmission).toBe(0);
    expect(mats.opticGlass.premultipliedAlpha).toBe(true);
    expect(mats.opticGlass.depthWrite).toBe(false);
    expect(mats.opticGlass.reflectivity).toBeCloseTo(0.72, 4);
    expect(mats.opticGlass.ior).toBeGreaterThanOrEqual(1.64);
    expect(mats.opticGlass.roughness).toBeCloseTo(0.08, 4);
    expect(mats.opticGlass.clearcoatRoughness).toBeCloseTo(0.08, 4);
    expect(mats.opticGlass.customProgramCacheKey()).toBe('arc-optic-glass-fresnel-v1');

    const shaderStub = { fragmentShader: THREE.ShaderLib.physical.fragmentShader } as any;
    mats.opticGlass.onBeforeCompile(shaderStub, {} as any);
    expect(shaderStub.fragmentShader).toContain('pow( 1.0 - arcDotNV, 2.50 )');
    expect(shaderStub.fragmentShader).not.toContain('#include <premultiplied_alpha_fragment>');

    // Verify envMapIntensity scaling across Eco, Balanced, HighFidelity, Cinematic, Ultra
    for (const preset of [
      GRAPHICS_PRESETS.Eco,
      GRAPHICS_PRESETS.Balanced,
      GRAPHICS_PRESETS.HighFidelity,
      GRAPHICS_PRESETS.Cinematic,
      GRAPHICS_PRESETS.Ultra,
    ]) {
      mats.applyGraphicsConfig(preset, null);
      const gain = Math.max(0.4, Math.min(2.0, preset.envMapIntensity / 100));
      expect(mats.anodizedBlack.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.anodizedBlack * gain, 4);
      expect(mats.brushedTitanium.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.brushedTitanium * gain, 4);
      expect(mats.ringFrameMat.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.ringFrameMat * gain, 4);
      expect(mats.darkCarbon.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.darkCarbon * gain, 4);
      expect(mats.darkCeramic.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.darkCeramic * gain, 4);
      expect(mats.copperWinding.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.copperWinding * gain, 4);
      expect(mats.heatTintedMetal.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.heatTintedMetal * gain, 4);
      expect(mats.opticGlass.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.opticGlass * gain, 4);
      expect(mats.outerGlassRingMat.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.outerGlassRingMat * gain, 4);
      expect(mats.singularityFacetedMat.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.singularityFacetedMat * gain, 4);
      expect(mats.neonTubeMat.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.neonTubeMat * gain, 4);
      expect(mats.coreDiodeMat.envMapIntensity).toBeCloseTo(BASE_ENV_MAP_INTENSITY.coreDiodeMat * gain, 4);
      expect(mats.opticGlass.transmission).toBe(0);
      expect(mats.opticGlass.opacity).toBeCloseTo(0.14, 4);
      expect(mats.brushedTitanium.anisotropy).toBeCloseTo(preset.pmremQuality === 'eco' ? 0.0 : 0.55, 4);
    }

    // Verify STUDIO_LIGHT_PRESETS ARC-090 values and createReactorLighting() parity
    expect(STUDIO_LIGHT_PRESETS.key.intensity).toEqual({ eco: 1.54, standard: 1.74, shadowed: 1.88 });
    expect(STUDIO_LIGHT_PRESETS.fill.intensity).toEqual({ eco: 0.46, standard: 0.54, contact: 0.52, shadowed: 0.58 });
    expect(STUDIO_LIGHT_PRESETS.topSpot.intensity).toEqual({ eco: 0.46, standard: 0.58, shadowed: 0.66 });
    expect(STUDIO_LIGHT_PRESETS.neutralRim.intensity).toEqual({ eco: 0.66, standard: 0.84, shadowed: 0.94 });
    const scene = new THREE.Scene();
    const lighting = createReactorLighting(scene, 0xff2222);
    expect(lighting.hemiLight.groundColor.getHex()).toBe(0x0e1118);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.standard);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);

    const mockRenderer = {
      shadowMap: { enabled: false, type: THREE.PCFSoftShadowMap, needsUpdate: false },
    } as unknown as THREE.WebGLRenderer;

    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, mockRenderer, null);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.eco);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.eco);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.eco);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco);

    // Balanced uses shadowQuality: 'contact' -> fillLight selects contact intensity (0.52)
    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, mockRenderer, null);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.standard);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.contact);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.standard);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard);

    // Non-contact unshadowed standard config -> fillLight selects standard intensity (0.54)
    lighting.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, shadowQuality: 'off' }, mockRenderer, null);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.standard);

    lighting.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, mockRenderer, null);
    expect(lighting.keyLight.intensity).toBe(STUDIO_LIGHT_PRESETS.key.intensity.shadowed);
    expect(lighting.fillLight.intensity).toBe(STUDIO_LIGHT_PRESETS.fill.intensity.shadowed);
    expect(lighting.topSpot.intensity).toBe(STUDIO_LIGHT_PRESETS.topSpot.intensity.shadowed);
    expect(lighting.neutralRimLight.intensity).toBe(STUDIO_LIGHT_PRESETS.neutralRim.intensity.shadowed);

    mats.dispose();
    registry.disposeAll();
  });

  it('5. ensures zero shared-texture leaks or double-disposal when materials and registry dispose', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('crimson', bundle);

    const disposeCounts = new Map<THREE.Texture, number>();
    const trackTex = (tex?: THREE.Texture) => {
      if (!tex || disposeCounts.has(tex)) return;
      disposeCounts.set(tex, 0);
      const origDispose = tex.dispose.bind(tex);
      tex.dispose = () => {
        disposeCounts.set(tex, (disposeCounts.get(tex) ?? 0) + 1);
        origDispose();
      };
    };
    for (const set of [
      bundle.anodized,
      bundle.brushedTitanium,
      bundle.carbon,
      bundle.ceramic,
      bundle.copper,
    ]) {
      for (const tex of [set.albedo, set.normal, set.roughness, set.ao]) trackTex(tex);
    }
    trackTex(bundle.gunmetalRoughness);
    trackTex(bundle.heatTintedRoughness);

    mats.dispose();
    for (const count of disposeCounts.values()) {
      expect(count).toBe(0);
    }

    registry.disposeAll();
    for (const count of disposeCounts.values()) {
      expect(count).toBe(1);
    }
    expect(registry.getCachedTierCount()).toBe(0);
  });
});

