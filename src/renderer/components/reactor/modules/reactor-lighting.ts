import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';

let rectAreaLtcInitialized = false;

export interface ReactorLighting {
  hemiLight: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  fillLight: THREE.DirectionalLight;
  topSpot: THREE.DirectionalLight;
  neutralRimLight: THREE.DirectionalLight;
  rimLight: THREE.PointLight;
  coreLight: THREE.PointLight;
  innerChamberLight: THREE.PointLight;
  trenchLights: THREE.PointLight[];
  trenchRectLights: THREE.RectAreaLight[];
  applyGraphicsConfig: (
    config: GraphicsConfig,
    renderer: THREE.WebGLRenderer,
    caps?: GpuCapabilities | null
  ) => void;
  invalidateShadowMap?: (renderer: THREE.WebGLRenderer) => void;
  setManualShadowCaching?: (enabled: boolean, renderer?: THREE.WebGLRenderer) => void;
  isManualShadowCachingEnabled?: () => boolean;
  getCurrentShadowMapSize?: () => number;
  dispose: () => void;
}

/**
 * Single source of truth for studio lighting colors, grazing positions, and tier intensities.
 * Both `createReactorLighting()` and `applyGraphicsConfig()` read from this table so initial
 * bootstrap intensities and runtime tier switches never diverge.
 */
export const STUDIO_LIGHT_PRESETS = {
  hemi: {
    skyColor: 0xcbd3e0,
    groundColor: 0x0e1118,
    intensity: { eco: 0.22, standard: 0.25, shadowed: 0.27 },
  },
  key: {
    color: 0xf2f0ed,
    position: [-11.5, 13.5, 16.5] as const,
    intensity: { eco: 1.54, standard: 1.74, shadowed: 1.88 },
  },
  fill: {
    color: 0xd2d8e2,
    position: [13.0, -10.5, 14.5] as const,
    intensity: { eco: 0.46, standard: 0.54, contact: 0.52, shadowed: 0.58 },
  },
  topSpot: {
    color: 0xe8edf5,
    position: [1.4, 16.5, 10.8] as const,
    intensity: { eco: 0.46, standard: 0.58, shadowed: 0.66 },
  },
  neutralRim: {
    color: 0xdbe3f0,
    position: [11.0, 9.5, -13.5] as const,
    target: [0, 0, 0] as const,
    intensity: { eco: 0.66, standard: 0.84, shadowed: 0.94 },
  },
} as const;

/**
 * Studio 4-source industrial lighting rig:
 *  A. Key Light — directional neutral-warm with controlled PCFSoftShadowMap (Cinematic / Showcase)
 *  B. Fill Light — cool technical Hemisphere + low-right DirectionalLight preserving shadow legibility
 *  C. Rim Light — back-edge accent light separating outer silhouette from deep black space
 *  D. Core Light — local dynamic PointLights inside the chamber reacting to AI state & audio
 */
export function createReactorLighting(
  scene: THREE.Scene,
  initialColorHex: number
): ReactorLighting {
  if (!rectAreaLtcInitialized) {
    try {
      RectAreaLightUniformsLib.init();
      rectAreaLtcInitialized = true;
    } catch {
      // Headless or mocked test environment where LTC texture init is unavailable
    }
  }
  // Restrained neutral hemisphere lifts recessed ceramic cavities out of pure #000000 while keeping deep shadow contrast
  const hemiLight = new THREE.HemisphereLight(
    STUDIO_LIGHT_PRESETS.hemi.skyColor,
    STUDIO_LIGHT_PRESETS.hemi.groundColor,
    STUDIO_LIGHT_PRESETS.hemi.intensity.standard
  );
  scene.add(hemiLight);

  // A. Key Light (sole shadow caster, neutral-warm studio grazing angle to expose machined armor bevels)
  const keyLight = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.key.color,
    STUDIO_LIGHT_PRESETS.key.intensity.standard
  );
  keyLight.position.set(...STUDIO_LIGHT_PRESETS.key.position);
  keyLight.castShadow = false;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 6;
  keyLight.shadow.camera.far = 42;
  keyLight.shadow.camera.left = -7.2;
  keyLight.shadow.camera.right = 7.2;
  keyLight.shadow.camera.top = 7.2;
  keyLight.shadow.camera.bottom = -7.2;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.025;
  keyLight.shadow.radius = 2.5;
  scene.add(keyLight);

  // B. Neutral studio Fill Light from lower-right grazing angle (reveals diagonal conduit rails & chamber steps)
  const fillLight = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.fill.color,
    STUDIO_LIGHT_PRESETS.fill.intensity.standard
  );
  fillLight.position.set(...STUDIO_LIGHT_PRESETS.fill.position);
  fillLight.castShadow = false;
  scene.add(fillLight);

  // Overhead bevel-grazing light exposing the upper armored power bridge spine & central chamber crown
  const topSpot = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.topSpot.color,
    STUDIO_LIGHT_PRESETS.topSpot.intensity.standard
  );
  topSpot.position.set(...STUDIO_LIGHT_PRESETS.topSpot.position);
  topSpot.castShadow = false;
  scene.add(topSpot);

  // Dedicated cool-neutral back-edge rim light separating outer metallic arcs & clamps without frontal wash
  const neutralRimLight = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.neutralRim.color,
    STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard
  );
  neutralRimLight.position.set(...STUDIO_LIGHT_PRESETS.neutralRim.position);
  neutralRimLight.target.position.set(...STUDIO_LIGHT_PRESETS.neutralRim.target);
  neutralRimLight.castShadow = false;
  scene.add(neutralRimLight);
  scene.add(neutralRimLight.target);

  // C. Controlled Back-Rim Light separating outer silhouette and internal turbine layers from deep black space
  const rimLight = new THREE.PointLight(initialColorHex, 0.0, 15.5, 2.0);
  rimLight.position.set(0, 0, -4.2);
  rimLight.castShadow = false;
  scene.add(rimLight);

  // D. Local Core & Chamber Dynamic Lights (primary plasma core glow + localized red illumination on chamber, channels & glass edges)
  const coreLight = new THREE.PointLight(initialColorHex, 0.0, 7.2, 1.55);
  coreLight.position.z = 0.26;
  coreLight.castShadow = false;

  const innerChamberLight = new THREE.PointLight(initialColorHex, 0.0, 8.0, 1.60);
  innerChamberLight.position.z = -0.14;
  innerChamberLight.castShadow = false;

  const trenchLights: THREE.PointLight[] = [];
  const trenchRectLights: THREE.RectAreaLight[] = [];
  for (let i = 0; i < 3; i++) {
    const rectLight = new THREE.RectAreaLight(initialColorHex, 0.0, 2.36, 0.16);
    rectLight.name = `arc-trench-rect-light-${i}`;
    rectLight.visible = false;
    trenchRectLights.push(rectLight);
  }

  let currentShadowMapSize = 0;
  let lastShadowQuality: string | null = null;
  // Manual shadow map caching stays OFF by default until hardware profiling confirms benefit and zero visual artifacts.
  let manualShadowCachingEnabled = false;

  const invalidateShadowMap = (renderer: THREE.WebGLRenderer) => {
    if (renderer?.shadowMap && renderer.shadowMap.enabled && keyLight.castShadow) {
      renderer.shadowMap.needsUpdate = true;
    }
  };

  const setManualShadowCaching = (enabled: boolean, renderer?: THREE.WebGLRenderer) => {
    manualShadowCachingEnabled = Boolean(enabled);
    if (renderer?.shadowMap && renderer.shadowMap.enabled && keyLight.castShadow) {
      renderer.shadowMap.autoUpdate = !manualShadowCachingEnabled;
      if (manualShadowCachingEnabled) {
        renderer.shadowMap.needsUpdate = true;
      }
    }
  };

  const applyGraphicsConfig = (
    config: GraphicsConfig,
    renderer: THREE.WebGLRenderer,
    caps?: GpuCapabilities | null
  ) => {
    const canShadow = !caps?.isSoftwareGl && (caps?.supportsShadows ?? true);
    const quality = canShadow ? config.shadowQuality : 'off';
    const isShadowed = quality === 'soft1024' || quality === 'soft2048';
    const isEco = config.dynamicPointLights === 'eco';

    if (isShadowed) {
      const requestedSize = quality === 'soft2048' ? 2048 : 1024;
      const safeSize = Math.min(requestedSize, caps?.maxTextureSize ?? 2048);

      renderer.shadowMap.enabled = true;
      renderer.shadowMap.autoUpdate = !manualShadowCachingEnabled;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      keyLight.castShadow = true;
      keyLight.shadow.radius = quality === 'soft2048' ? 2.0 : 2.8;

      if (currentShadowMapSize !== safeSize) {
        currentShadowMapSize = safeSize;
        if (keyLight.shadow.map) {
          keyLight.shadow.map.dispose();
          keyLight.shadow.map = null;
        }
        keyLight.shadow.mapSize.set(safeSize, safeSize);
        renderer.shadowMap.needsUpdate = true;
      } else if (manualShadowCachingEnabled && lastShadowQuality !== quality) {
        renderer.shadowMap.needsUpdate = true;
      }
    } else {
      keyLight.castShadow = false;
      if (renderer.shadowMap.enabled) {
        renderer.shadowMap.enabled = false;
      }
      if (keyLight.shadow.map) {
        keyLight.shadow.map.dispose();
        keyLight.shadow.map = null;
        currentShadowMapSize = 0;
      }
    }
    lastShadowQuality = quality;

    // Balance neutral studio key/fill/hemi/topSpot deterministically from STUDIO_LIGHT_PRESETS
    hemiLight.intensity = isEco
      ? STUDIO_LIGHT_PRESETS.hemi.intensity.eco
      : isShadowed
        ? STUDIO_LIGHT_PRESETS.hemi.intensity.shadowed
        : STUDIO_LIGHT_PRESETS.hemi.intensity.standard;

    keyLight.intensity = isEco
      ? STUDIO_LIGHT_PRESETS.key.intensity.eco
      : isShadowed
        ? STUDIO_LIGHT_PRESETS.key.intensity.shadowed
        : STUDIO_LIGHT_PRESETS.key.intensity.standard;

    fillLight.intensity = isEco
      ? STUDIO_LIGHT_PRESETS.fill.intensity.eco
      : isShadowed
        ? STUDIO_LIGHT_PRESETS.fill.intensity.shadowed
        : config.shadowQuality === 'contact'
          ? STUDIO_LIGHT_PRESETS.fill.intensity.contact
          : STUDIO_LIGHT_PRESETS.fill.intensity.standard;

    topSpot.visible = true;
    topSpot.intensity = isEco
      ? STUDIO_LIGHT_PRESETS.topSpot.intensity.eco
      : isShadowed
        ? STUDIO_LIGHT_PRESETS.topSpot.intensity.shadowed
        : STUDIO_LIGHT_PRESETS.topSpot.intensity.standard;

    neutralRimLight.visible = true;
    neutralRimLight.intensity = isEco
      ? STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco
      : isShadowed
        ? STUDIO_LIGHT_PRESETS.neutralRim.intensity.shadowed
        : STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard;

    const showRectArea = config.dynamicPointLights === 'full' && !caps?.isSoftwareGl;
    for (const rl of trenchRectLights) {
      rl.visible = showRectArea;
    }
  };

  /**
   * Single-owner disposal: removes and disposes ONLY light resources created and owned by ReactorLighting.
   * Does not dispose trenchLights, coreSpillLight, vertexLights, or outerClampLights (owned by geometry nodes).
   */
  const dispose = () => {
    if (keyLight.shadow?.map) {
      keyLight.shadow.map.dispose();
      keyLight.shadow.map = null;
    }
    const ownedLights: THREE.Light[] = [
      hemiLight,
      keyLight,
      fillLight,
      topSpot,
      neutralRimLight,
      rimLight,
      coreLight,
      innerChamberLight,
      ...trenchRectLights,
    ];
    for (const light of ownedLights) {
      light.parent?.remove(light);
      light.dispose?.();
    }
    keyLight.target?.parent?.remove(keyLight.target);
    topSpot.target?.parent?.remove(topSpot.target);
    neutralRimLight.target?.parent?.remove(neutralRimLight.target);
    trenchLights.length = 0;
  };

  return {
    hemiLight,
    keyLight,
    fillLight,
    topSpot,
    neutralRimLight,
    rimLight,
    coreLight,
    innerChamberLight,
    trenchLights,
    trenchRectLights,
    applyGraphicsConfig,
    invalidateShadowMap,
    setManualShadowCaching,
    isManualShadowCachingEnabled: () => manualShadowCachingEnabled,
    getCurrentShadowMapSize: () => currentShadowMapSize,
    dispose,
  };
}
