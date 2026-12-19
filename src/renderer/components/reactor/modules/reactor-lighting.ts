import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import {
  captureLightingGroupSnapshot,
  cloneLightingDiagOverride,
  computeStudioIntensitiesForMode,
  isLightingGroupEnabled,
  restoreLightingGroupSnapshotToLights,
  type CachedStudioIntensities,
  type ReactorLightingDiagOverride,
  type ReactorLightingGroupSnapshot,
  type ReactorLightingSceneRefs,
} from './reactor-lighting-diag-override';

let rectAreaLtcInitialized = false;

/** ARC-108 (C2): Disable high-cost trench RectAreaLight LTC shading only on confirmed Mali-G57 or Software GL. */
export function supportsHighCostRectAreaLights(caps?: GpuCapabilities | null): boolean {
  if (caps?.isSoftwareGl === true) return false;
  const rendererName = caps?.rendererName;
  if (typeof rendererName === 'string' && /mali-g57\b/i.test(rendererName)) return false;
  return true;
}

export interface ShadowMapTelemetry {
  manualShadowCachingEnabled: boolean;
  shadowInvalidationRequests: number;
  shadowMapActualRenders: number;
  shadowRenderEligibleFrames: number;
  hookedShadowCasters: number;
  currentShadowMapSize: number;
}

export interface ActiveLightCounts {
  hemisphere: number;
  directional: number;
  point: number;
  rectArea: number;
  totalVisible: number;
  totalInScene: number;
}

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
  isTrenchRectLightsAllowed: () => boolean;
  invalidateShadowMap?: (renderer: THREE.WebGLRenderer) => void;
  setManualShadowCaching?: (enabled: boolean, renderer?: THREE.WebGLRenderer) => void;
  isManualShadowCachingEnabled?: () => boolean;
  getCurrentShadowMapSize?: () => number;
  attachShadowCasterHooks?: (root: THREE.Object3D, getFrameId: () => number) => number;
  recordShadowEligibleFrame?: (renderer: THREE.WebGLRenderer) => void;
  getShadowTelemetry?: () => ShadowMapTelemetry;
  resetShadowTelemetry?: () => void;
  getActiveLightCounts?: (targetScene?: THREE.Scene) => ActiveLightCounts;
  setDiagnosticLightingOverride?: (override: ReactorLightingDiagOverride | null) => void;
  getDiagnosticLightingOverride?: () => ReactorLightingDiagOverride | null;
  getLightingGroupSnapshot?: (
    sceneRefs?: ReactorLightingSceneRefs | null,
    targetScene?: THREE.Scene
  ) => ReactorLightingGroupSnapshot;
  restoreLightingGroupSnapshot?: (
    snapshot: ReactorLightingGroupSnapshot,
    sceneRefs?: ReactorLightingSceneRefs | null
  ) => void;
  dispose: () => void;
}

export const STUDIO_LIGHT_PRESETS = {
  hemi: { skyColor: 0xcbd3e0, groundColor: 0x0e1118, intensity: { eco: 0.22, standard: 0.25, shadowed: 0.27 } },
  key: { color: 0xf2f0ed, position: [-11.5, 13.5, 16.5] as const, intensity: { eco: 1.54, standard: 1.74, shadowed: 1.88 } },
  fill: { color: 0xd2d8e2, position: [13.0, -10.5, 14.5] as const, intensity: { eco: 0.46, standard: 0.54, contact: 0.52, shadowed: 0.58 } },
  topSpot: { color: 0xe8edf5, position: [1.4, 16.5, 10.8] as const, intensity: { eco: 0.46, standard: 0.58, shadowed: 0.66 } },
  neutralRim: { color: 0xdbe3f0, position: [11.0, 9.5, -13.5] as const, target: [0, 0, 0] as const, intensity: { eco: 0.66, standard: 0.84, shadowed: 0.94 } },
} as const;

export function createReactorLighting(
  scene: THREE.Scene,
  initialColorHex: number
): ReactorLighting {
  const hemiLight = new THREE.HemisphereLight(
    STUDIO_LIGHT_PRESETS.hemi.skyColor,
    STUDIO_LIGHT_PRESETS.hemi.groundColor,
    STUDIO_LIGHT_PRESETS.hemi.intensity.standard
  );
  scene.add(hemiLight);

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

  const fillLight = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.fill.color,
    STUDIO_LIGHT_PRESETS.fill.intensity.standard
  );
  fillLight.position.set(...STUDIO_LIGHT_PRESETS.fill.position);
  fillLight.castShadow = false;
  scene.add(fillLight);

  const topSpot = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.topSpot.color,
    STUDIO_LIGHT_PRESETS.topSpot.intensity.standard
  );
  topSpot.position.set(...STUDIO_LIGHT_PRESETS.topSpot.position);
  topSpot.castShadow = false;
  scene.add(topSpot);

  const neutralRimLight = new THREE.DirectionalLight(
    STUDIO_LIGHT_PRESETS.neutralRim.color,
    STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard
  );
  neutralRimLight.position.set(...STUDIO_LIGHT_PRESETS.neutralRim.position);
  neutralRimLight.target.position.set(...STUDIO_LIGHT_PRESETS.neutralRim.target);
  neutralRimLight.castShadow = false;
  scene.add(neutralRimLight);
  scene.add(neutralRimLight.target);

  const rimLight = new THREE.PointLight(initialColorHex, 0.0, 15.5, 2.0);
  rimLight.position.set(0, 0, -4.2);
  rimLight.castShadow = false;
  scene.add(rimLight);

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
  let diagnosticLightingOverride: ReactorLightingDiagOverride | null = null;
  let lastProfileShowRectArea = false;
  const lastProfileStudioIntensities: CachedStudioIntensities = {
    hemi: STUDIO_LIGHT_PRESETS.hemi.intensity.standard,
    key: STUDIO_LIGHT_PRESETS.key.intensity.standard,
    fill: STUDIO_LIGHT_PRESETS.fill.intensity.standard,
    topSpot: STUDIO_LIGHT_PRESETS.topSpot.intensity.standard,
    neutralRim: STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard,
  };
  const studioEcoIntensities: CachedStudioIntensities = {
    hemi: STUDIO_LIGHT_PRESETS.hemi.intensity.eco,
    key: STUDIO_LIGHT_PRESETS.key.intensity.eco,
    fill: STUDIO_LIGHT_PRESETS.fill.intensity.eco,
    topSpot: STUDIO_LIGHT_PRESETS.topSpot.intensity.eco,
    neutralRim: STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco,
  };
  // ARC-098: All shadow casters in SHADOW_CASTER_NAMES are static meshes; manual shadow caching avoids redundant per-frame PCF shadow passes.
  let manualShadowCachingEnabled = true;
  let shadowInvalidationRequests = 0;
  let shadowMapActualRenders = 0;
  let shadowRenderEligibleFrames = 0;
  let lastShadowRenderFrameId = -1;
  const hookedCasters: Array<{
    obj: THREE.Object3D;
    original: THREE.Object3D['onAfterShadow'];
  }> = [];

  const restoreShadowCasterHooks = () => {
    for (let i = 0; i < hookedCasters.length; i++) {
      const entry = hookedCasters[i];
      entry.obj.onAfterShadow = entry.original;
    }
    hookedCasters.length = 0;
  };

  const attachShadowCasterHooks = (root: THREE.Object3D, getFrameId: () => number): number => {
    restoreShadowCasterHooks();
    root.traverse((obj) => {
      if (!obj.castShadow) return;
      if (!(obj instanceof THREE.Mesh)) return;
      const original = obj.onAfterShadow;
      obj.onAfterShadow = function chainedOnAfterShadow(
        renderer: THREE.WebGLRenderer, renderScene: THREE.Scene, camera: THREE.Camera,
        shadowCamera: THREE.Camera, geometry: THREE.BufferGeometry, depthMaterial: THREE.Material, group: THREE.Group
      ) {
        const frameId = getFrameId();
        if (frameId !== lastShadowRenderFrameId) { lastShadowRenderFrameId = frameId; shadowMapActualRenders += 1; }
        if (typeof original === 'function') original.call(this, renderer, renderScene, camera, shadowCamera, geometry, depthMaterial, group);
      };
      hookedCasters.push({ obj, original });
    });
    return hookedCasters.length;
  };

  const invalidateShadowMap = (renderer: THREE.WebGLRenderer) => {
    if (renderer?.shadowMap && renderer.shadowMap.enabled && keyLight.castShadow) {
      renderer.shadowMap.needsUpdate = true;
      shadowInvalidationRequests += 1;
    }
  };

  const setManualShadowCaching = (enabled: boolean, renderer?: THREE.WebGLRenderer) => {
    manualShadowCachingEnabled = Boolean(enabled);
    if (renderer?.shadowMap && renderer.shadowMap.enabled && keyLight.castShadow) {
      renderer.shadowMap.autoUpdate = !manualShadowCachingEnabled;
      if (manualShadowCachingEnabled) { renderer.shadowMap.needsUpdate = true; shadowInvalidationRequests += 1; }
    }
  };

  const recordShadowEligibleFrame = (renderer: THREE.WebGLRenderer) => {
    if (renderer?.shadowMap && renderer.shadowMap.enabled && keyLight.castShadow && (renderer.shadowMap.autoUpdate || renderer.shadowMap.needsUpdate)) {
      shadowRenderEligibleFrames += 1;
    }
  };

  const getShadowTelemetry = (): ShadowMapTelemetry => ({
    manualShadowCachingEnabled, shadowInvalidationRequests, shadowMapActualRenders,
    shadowRenderEligibleFrames, hookedShadowCasters: hookedCasters.length, currentShadowMapSize,
  });

  const resetShadowTelemetry = () => {
    shadowInvalidationRequests = 0; shadowMapActualRenders = 0; shadowRenderEligibleFrames = 0; lastShadowRenderFrameId = -1;
  };

  const getActiveLightCounts = (targetScene: THREE.Scene = scene): ActiveLightCounts => {
    const counts: ActiveLightCounts = { hemisphere: 0, directional: 0, point: 0, rectArea: 0, totalVisible: 0, totalInScene: 0 };
    targetScene.traverse((obj) => {
      if (!(obj instanceof THREE.Light)) return;
      counts.totalInScene += 1;
      if (!obj.visible) return;
      counts.totalVisible += 1;
      if (obj instanceof THREE.HemisphereLight) counts.hemisphere += 1;
      else if (obj instanceof THREE.DirectionalLight) counts.directional += 1;
      else if (obj instanceof THREE.PointLight) counts.point += 1;
      else if (obj instanceof THREE.RectAreaLight) counts.rectArea += 1;
    });
    return counts;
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
        shadowInvalidationRequests += 1;
      } else if (manualShadowCachingEnabled && lastShadowQuality !== quality) {
        renderer.shadowMap.needsUpdate = true;
        shadowInvalidationRequests += 1;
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

    lastProfileStudioIntensities.hemi = isEco ? STUDIO_LIGHT_PRESETS.hemi.intensity.eco : isShadowed ? STUDIO_LIGHT_PRESETS.hemi.intensity.shadowed : STUDIO_LIGHT_PRESETS.hemi.intensity.standard;
    lastProfileStudioIntensities.key = isEco ? STUDIO_LIGHT_PRESETS.key.intensity.eco : isShadowed ? STUDIO_LIGHT_PRESETS.key.intensity.shadowed : STUDIO_LIGHT_PRESETS.key.intensity.standard;
    lastProfileStudioIntensities.fill = isEco ? STUDIO_LIGHT_PRESETS.fill.intensity.eco : isShadowed ? STUDIO_LIGHT_PRESETS.fill.intensity.shadowed : config.shadowQuality === 'contact' ? STUDIO_LIGHT_PRESETS.fill.intensity.contact : STUDIO_LIGHT_PRESETS.fill.intensity.standard;
    lastProfileStudioIntensities.topSpot = isEco ? STUDIO_LIGHT_PRESETS.topSpot.intensity.eco : isShadowed ? STUDIO_LIGHT_PRESETS.topSpot.intensity.shadowed : STUDIO_LIGHT_PRESETS.topSpot.intensity.standard;
    lastProfileStudioIntensities.neutralRim = isEco ? STUDIO_LIGHT_PRESETS.neutralRim.intensity.eco : isShadowed ? STUDIO_LIGHT_PRESETS.neutralRim.intensity.shadowed : STUDIO_LIGHT_PRESETS.neutralRim.intensity.standard;
    topSpot.visible = true;
    neutralRimLight.visible = true;
    lastProfileShowRectArea =
      config.dynamicPointLights === 'full' && supportsHighCostRectAreaLights(caps);
    if (lastProfileShowRectArea && !rectAreaLtcInitialized) {
      try {
        RectAreaLightUniformsLib.init();
        rectAreaLtcInitialized = true;
      } catch {
        // Headless or mocked test environment where LTC texture init is unavailable
      }
    }
    applyDiagnosticLightingOverrideNow();
  };

  const applyDiagnosticLightingOverrideNow = () => {
    const nextStudio = computeStudioIntensitiesForMode(diagnosticLightingOverride?.studioIntensityMode, lastProfileStudioIntensities, studioEcoIntensities);
    hemiLight.intensity = nextStudio.hemi;
    keyLight.intensity = nextStudio.key;
    fillLight.intensity = nextStudio.fill;
    topSpot.intensity = nextStudio.topSpot;
    neutralRimLight.intensity = nextStudio.neutralRim;
    const rectVisible = lastProfileShowRectArea && isLightingGroupEnabled(diagnosticLightingOverride, 'trenchRectLights');
    for (const rl of trenchRectLights) {
      rl.visible = rectVisible;
      if (!rectVisible) rl.intensity = 0;
    }
  };

  const setDiagnosticLightingOverride = (override: ReactorLightingDiagOverride | null) => {
    diagnosticLightingOverride = cloneLightingDiagOverride(override);
    applyDiagnosticLightingOverrideNow();
  };
  const getDiagnosticLightingOverride = () => cloneLightingDiagOverride(diagnosticLightingOverride);
  const studioRef = { hemiLight, keyLight, fillLight, topSpot, neutralRimLight };
  const dynamicRef = { coreLight, innerChamberLight, rimLight, trenchLights, trenchRectLights };
  const getLightingGroupSnapshot = (sceneRefs?: ReactorLightingSceneRefs | null, targetScene: THREE.Scene = scene) =>
    captureLightingGroupSnapshot(studioRef, dynamicRef, sceneRefs, getActiveLightCounts(targetScene));
  const restoreLightingGroupSnapshot = (snapshot: ReactorLightingGroupSnapshot, sceneRefs?: ReactorLightingSceneRefs | null) =>
    restoreLightingGroupSnapshotToLights(studioRef, dynamicRef, sceneRefs, snapshot);

  const dispose = () => {
    restoreShadowCasterHooks();
    if (keyLight.shadow?.map) { keyLight.shadow.map.dispose(); keyLight.shadow.map = null; }
    const ownedLights: THREE.Light[] = [hemiLight, keyLight, fillLight, topSpot, neutralRimLight, rimLight, coreLight, innerChamberLight, ...trenchRectLights];
    for (const light of ownedLights) { light.parent?.remove(light); light.dispose?.(); }
    keyLight.target?.parent?.remove(keyLight.target);
    topSpot.target?.parent?.remove(topSpot.target);
    neutralRimLight.target?.parent?.remove(neutralRimLight.target);
    trenchLights.length = 0;
  };

  return {
    hemiLight, keyLight, fillLight, topSpot, neutralRimLight, rimLight, coreLight, innerChamberLight,
    trenchLights, trenchRectLights, applyGraphicsConfig, invalidateShadowMap, setManualShadowCaching,
    isManualShadowCachingEnabled: () => manualShadowCachingEnabled,
    getCurrentShadowMapSize: () => currentShadowMapSize,
    attachShadowCasterHooks, recordShadowEligibleFrame, getShadowTelemetry, resetShadowTelemetry,
    getActiveLightCounts, setDiagnosticLightingOverride, getDiagnosticLightingOverride,
    getLightingGroupSnapshot, restoreLightingGroupSnapshot,
    isTrenchRectLightsAllowed: () => lastProfileShowRectArea, dispose,
  };
}
