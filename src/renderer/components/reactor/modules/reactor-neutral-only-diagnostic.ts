import * as THREE from 'three';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorPostFX } from './reactor-postfx';

export type Stage1DiagnosticMode =
  | 'production'
  | 'neutral-combined'
  | 'neutral-direct-only'
  | 'pmrem-only';

export type EmissiveMaterial = THREE.Material & { emissiveIntensity: number };

export interface Stage1IsolationHelper {
  applyIsolation: (mode: Stage1DiagnosticMode) => void;
  restoreIsolation: () => void;
  applyGrayscale: () => void;
  restoreGrayscale: () => void;
  applyLegacyStudio: (showSwatches: boolean) => void;
  restoreLegacyStudio: () => void;
  disposeLegacyStudio: () => void;
}

const ENERGY_OVERLAY_NAMES = new Set<string>([
  'arc-core-volumetric-rays',
  'arc-plasma-white-core',
  'arc-plasma-outer-envelope',
  'arc-plasma-containment-field',
  'arc-inner-wire-triangle',
  'arc-triangular-core-basic',
  'arc-core-hud-lens',
]);

function isRenderableWithMaterial(
  obj: THREE.Object3D
): obj is THREE.Mesh | THREE.Line | THREE.Sprite {
  return obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Sprite;
}

function isEmissiveMaterial(mat: THREE.Material | null | undefined): mat is EmissiveMaterial {
  if (!mat) return false;
  if (mat instanceof THREE.MeshStandardMaterial) return true;
  return typeof (mat as Partial<EmissiveMaterial>).emissiveIntensity === 'number';
}

function hasAdditiveMaterial(obj: THREE.Object3D): boolean {
  if (!isRenderableWithMaterial(obj) || !obj.material) return false;
  const mat = obj.material;
  if (Array.isArray(mat)) {
    for (let i = 0; i < mat.length; i++) {
      if (mat[i]?.blending === THREE.AdditiveBlending) return true;
    }
    return false;
  }
  return mat.blending === THREE.AdditiveBlending;
}

function isRedEnergyOverlay(obj: THREE.Object3D): boolean {
  return obj instanceof THREE.Points || ENERGY_OVERLAY_NAMES.has(obj.name) || hasAdditiveMaterial(obj);
}

/**
 * Zero-allocation helper to mute every emissive material entry on single materials
 * or material arrays, recording each material's original intensity exactly once.
 */
export function suppressMaterialEmissives(
  material: THREE.Material | THREE.Material[] | null | undefined,
  savedEmissives: Map<EmissiveMaterial, number>
): void {
  if (!material) return;
  if (Array.isArray(material)) {
    for (let i = 0; i < material.length; i++) {
      const entry = material[i];
      if (isEmissiveMaterial(entry) && entry.emissiveIntensity > 0) {
        if (!savedEmissives.has(entry)) savedEmissives.set(entry, entry.emissiveIntensity);
        entry.emissiveIntensity = 0;
      }
    }
    return;
  }
  if (isEmissiveMaterial(material) && material.emissiveIntensity > 0) {
    if (!savedEmissives.has(material)) savedEmissives.set(material, material.emissiveIntensity);
    material.emissiveIntensity = 0;
  }
}

/**
 * ARC-064 Stage 1 Isolation, Test A Grayscale & Legacy Studio DEV diagnostic helper.
 * Supports mutually exclusive lighting/PMREM isolation modes plus orthogonal
 * grayscale via the existing ColorGradingVignetteShader pass with zero per-frame
 * heap allocations, exact PMREM reference preservation, and full reversibility.
 */
export function createStage1IsolationHelper(
  scene: THREE.Scene,
  lighting: ReactorLighting,
  materials: ReactorMaterials,
  postfx: ReactorPostFX
): Stage1IsolationHelper {
  const productionNeutralLights = new Set<THREE.Light>([
    lighting.hemiLight,
    lighting.keyLight,
    lighting.fillLight,
    lighting.topSpot,
    lighting.neutralRimLight,
  ]);

  // Isolation mode snapshots
  const savedLightIntensities = new Map<THREE.Light, number>();
  const savedEmissives = new Map<EmissiveMaterial, number>();
  const savedHiddenObjects = new Map<THREE.Object3D, boolean>();
  let hasSavedBloom = false;
  let savedBloomEnabled = false;
  let savedBloomStrength = 0;
  let hasSavedEnvironment = false;
  let savedEnvironment: THREE.Texture | null = null;
  let activeTraverseMode: Stage1DiagnosticMode = 'production';

  // Test A Grayscale snapshots
  let hasSavedGrayscale = false;
  let savedColorGradeEnabled = false;
  let savedColorGradeSaturation = 1.0;

  // Legacy synthetic studio rig snapshots
  let studioRig: THREE.Group | null = null;
  let swatchStrip: THREE.Group | null = null;
  let hasSavedBackground = false;
  let savedBackground: THREE.Color | THREE.Texture | null = null;
  const savedStudioLights = new Map<THREE.Light, number>();
  const savedStudioEmissives = new Map<EmissiveMaterial, number>();
  let hasSavedStudioBloom = false;
  let savedStudioBloomEnabled = false;
  let savedStudioBloomStrength = 0;

  // Persistent pre-bound visitors to guarantee zero per-frame closure allocations.
  const visitIsolationObject = (obj: THREE.Object3D) => {
    if (obj instanceof THREE.Light) {
      if (activeTraverseMode === 'pmrem-only' || !productionNeutralLights.has(obj)) {
        if (!savedLightIntensities.has(obj)) savedLightIntensities.set(obj, obj.intensity);
        obj.intensity = 0;
      }
    }
    if (isRedEnergyOverlay(obj)) {
      if (!savedHiddenObjects.has(obj)) savedHiddenObjects.set(obj, obj.visible);
      obj.visible = false;
    }
    if (isRenderableWithMaterial(obj)) {
      suppressMaterialEmissives(obj.material, savedEmissives);
    }
  };

  const visitStudioObject = (obj: THREE.Object3D) => {
    if (obj instanceof THREE.Light && !obj.parent?.name.startsWith('arc-stage1-neutral-studio')) {
      if (!savedStudioLights.has(obj)) savedStudioLights.set(obj, obj.intensity);
      obj.intensity = 0;
    }
    if (isRenderableWithMaterial(obj)) {
      suppressMaterialEmissives(obj.material, savedStudioEmissives);
    }
  };

  const ensureStudioRig = () => {
    if (studioRig) return studioRig;
    const rig = new THREE.Group();
    rig.name = 'arc-stage1-neutral-studio-rig';
    const key = new THREE.DirectionalLight(0xfffaf2, 2.75);
    key.position.set(18, 22, 26);
    const fill = new THREE.DirectionalLight(0xeef4ff, 1.45);
    fill.position.set(-22, 8, 18);
    const rim = new THREE.DirectionalLight(0xffffff, 1.85);
    rim.position.set(-6, -20, 14);
    const hemi = new THREE.HemisphereLight(0xf6f8fc, 0x262a34, 0.85);
    rig.add(key, fill, rim, hemi);
    studioRig = rig;
    return rig;
  };

  const ensureSwatchStrip = () => {
    if (swatchStrip) return swatchStrip;
    const strip = new THREE.Group();
    strip.name = 'arc-stage1-material-swatches';
    const sphereGeo = new THREE.SphereGeometry(0.42, 32, 24);
    const uv = sphereGeo.getAttribute('uv');
    if (uv && !sphereGeo.getAttribute('uv2')) sphereGeo.setAttribute('uv2', uv.clone());

    const swatchMats: Array<[string, THREE.Material]> = [
      ['swatch-anodized', materials.anodizedBlack],
      ['swatch-titanium', materials.brushedTitanium],
      ['swatch-ceramic', materials.darkCeramic],
      ['swatch-carbon', materials.darkCarbon],
      ['swatch-copper', materials.copperWinding],
      ['swatch-glass', materials.opticGlass],
    ];
    for (let i = 0; i < swatchMats.length; i++) {
      const [name, mat] = swatchMats[i];
      const m = new THREE.Mesh(sphereGeo, mat);
      m.name = name;
      m.position.set((i - 2.5) * 1.15, -6.75, 0.6);
      strip.add(m);
    }
    swatchStrip = strip;
    return strip;
  };

  const applyIsolation = (mode: Stage1DiagnosticMode) => {
    if (mode === 'production') return;

    if (!hasSavedBloom) {
      hasSavedBloom = true;
      savedBloomEnabled = postfx.bloomPass.enabled;
      savedBloomStrength = postfx.bloomPass.strength;
    }
    postfx.bloomPass.enabled = false;
    postfx.bloomPass.strength = 0;

    if (mode === 'neutral-direct-only') {
      if (!hasSavedEnvironment) {
        savedEnvironment = scene.environment;
        hasSavedEnvironment = true;
      } else if (scene.environment !== null) {
        savedEnvironment = scene.environment;
      }
      scene.environment = null;
    } else if (hasSavedEnvironment) {
      scene.environment = savedEnvironment;
      savedEnvironment = null;
      hasSavedEnvironment = false;
    }

    activeTraverseMode = mode;
    scene.traverse(visitIsolationObject);
  };

  const restoreIsolation = () => {
    savedLightIntensities.forEach((intensity, light) => {
      light.intensity = intensity;
    });
    savedLightIntensities.clear();

    savedEmissives.forEach((val, mat) => {
      mat.emissiveIntensity = val;
    });
    savedEmissives.clear();

    savedHiddenObjects.forEach((wasVisible, obj) => {
      obj.visible = wasVisible;
    });
    savedHiddenObjects.clear();

    if (hasSavedBloom) {
      postfx.bloomPass.enabled = savedBloomEnabled;
      postfx.bloomPass.strength = savedBloomStrength;
      hasSavedBloom = false;
    }
    if (hasSavedEnvironment) {
      scene.environment = savedEnvironment;
      savedEnvironment = null;
      hasSavedEnvironment = false;
    }
    activeTraverseMode = 'production';
  };

  const applyGrayscale = () => {
    const pass = postfx.colorGradePass;
    const uSat = pass?.uniforms?.uSaturation;
    if (!pass || !uSat) return;

    if (!hasSavedGrayscale) {
      hasSavedGrayscale = true;
      savedColorGradeEnabled = pass.enabled;
      savedColorGradeSaturation = uSat.value;
    }
    pass.enabled = true;
    uSat.value = 0.0;
  };

  const restoreGrayscale = () => {
    if (!hasSavedGrayscale) return;
    const pass = postfx.colorGradePass;
    const uSat = pass?.uniforms?.uSaturation;
    if (pass && uSat) {
      pass.enabled = savedColorGradeEnabled;
      uSat.value = savedColorGradeSaturation;
    }
    hasSavedGrayscale = false;
  };

  const applyLegacyStudio = (showSwatches: boolean) => {
    if (!hasSavedBackground) {
      hasSavedBackground = true;
      savedBackground = scene.background;
      scene.background = new THREE.Color(0x16181d);
    }
    if (!hasSavedStudioBloom) {
      hasSavedStudioBloom = true;
      savedStudioBloomEnabled = postfx.bloomPass.enabled;
      savedStudioBloomStrength = postfx.bloomPass.strength;
    }
    postfx.bloomPass.enabled = false;
    postfx.bloomPass.strength = 0;

    scene.traverse(visitStudioObject);

    const rig = ensureStudioRig();
    if (!rig.parent) scene.add(rig);

    if (showSwatches) {
      const strip = ensureSwatchStrip();
      if (!strip.parent) scene.add(strip);
    } else if (swatchStrip?.parent) {
      scene.remove(swatchStrip);
    }
  };

  const restoreLegacyStudio = () => {
    savedStudioLights.forEach((intensity, light) => {
      light.intensity = intensity;
    });
    savedStudioLights.clear();

    savedStudioEmissives.forEach((val, mat) => {
      mat.emissiveIntensity = val;
    });
    savedStudioEmissives.clear();

    if (hasSavedStudioBloom) {
      postfx.bloomPass.enabled = savedStudioBloomEnabled;
      postfx.bloomPass.strength = savedStudioBloomStrength;
      hasSavedStudioBloom = false;
    }
    if (studioRig?.parent) scene.remove(studioRig);
    if (swatchStrip?.parent) scene.remove(swatchStrip);
    if (hasSavedBackground) {
      scene.background = savedBackground;
      savedBackground = null;
      hasSavedBackground = false;
    }
  };

  const disposeLegacyStudio = () => {
    restoreLegacyStudio();
    if (swatchStrip) {
      const disposedGeos = new Set<THREE.BufferGeometry>();
      swatchStrip.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry && !disposedGeos.has(obj.geometry)) {
          disposedGeos.add(obj.geometry);
          obj.geometry.dispose();
        }
      });
      swatchStrip = null;
    }
    studioRig = null;
  };

  return {
    applyIsolation,
    restoreIsolation,
    applyGrayscale,
    restoreGrayscale,
    applyLegacyStudio,
    restoreLegacyStudio,
    disposeLegacyStudio,
  };
}
