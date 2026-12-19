import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createReactorLighting, STUDIO_LIGHT_PRESETS } from '../modules/reactor-lighting';
import {
  createReactorEnergyIlluminationController,
  type AudioEnvelopeState,
  type EnergyIlluminationSceneRefs,
} from '../modules/reactor-energy-illumination';
import {
  CORE_SPILL_WARM_TINT_FACTOR,
  CORE_SPILL_WARM_TINT_HEX,
  DYNAMIC_LIGHTING_GROUP_IDS,
  compareLightingSnapshotsForRestoration,
  createCanonicalFrozenEnergyState,
  type ReactorLightingGroupId,
} from '../modules/reactor-lighting-diag-override';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';

function makeMockRenderer() {
  return {
    shadowMap: {
      enabled: true,
      autoUpdate: true,
      needsUpdate: false,
      type: THREE.PCFSoftShadowMap,
    },
  } as unknown as THREE.WebGLRenderer;
}

function makeMockMaterials(initialColorHex = 0x00ffaa) {
  const currentColor = new THREE.Color(initialColorHex);
  const mkMat = () =>
    ({
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      opacity: 1,
    }) as any;
  return {
    currentColor,
    targetColor: new THREE.Color(initialColorHex),
    coreMat: mkMat(),
    innerCoreMat: mkMat(),
    coreEnergyMat: mkMat(),
    ringMat: mkMat(),
    ringMatDim: mkMat(),
    trenchStripMat: mkMat(),
    conduitRunnerMat: mkMat(),
    conduitRunnerTrailMat: mkMat(),
    glowShellMat: mkMat(),
    ringShaderMat: null,
    corePlasmaMat: null,
  } as any;
}

function makeSceneFixture() {
  const scene = new THREE.Scene();
  const lighting = createReactorLighting(scene, 0xff2244);
  scene.add(lighting.coreLight, lighting.innerChamberLight, ...lighting.trenchRectLights);
  for (let i = 0; i < 3; i++) {
    const tl = new THREE.PointLight(0xff2244, 0.8, 10);
    tl.name = `arc-trench-light-${i}`;
    lighting.trenchLights.push(tl);
    scene.add(tl);
  }
  const coreSpillLight = new THREE.PointLight(0xff2244, 0.9, 10);
  coreSpillLight.name = 'arc-core-spill-light';
  const vertexLights = [0, 1, 2].map((i) => {
    const l = new THREE.PointLight(0xff2244, 0.8, 12);
    l.name = `arc-vertex-light-${i}`;
    return l;
  });
  const outerClampLights = [0, 1, 2].map((i) => {
    const l = new THREE.PointLight(0xff2244, 0.7, 14);
    l.name = `arc-clamp-light-${i}`;
    return l;
  });
  scene.add(coreSpillLight, ...vertexLights, ...outerClampLights);

  const refs: EnergyIlluminationSceneRefs = {
    coreSpillLight,
    vertexLights,
    outerClampLights,
    volumetricRaysMesh: null,
  };
  const materials = makeMockMaterials(0x11aaee);
  const postfx = {
    bloomPass: { strength: 0, threshold: 0, radius: 0 },
    setBloomParams: () => {},
  } as any;
  const energy = createReactorEnergyIlluminationController({
    materials,
    lighting,
    postfx,
    sceneRefs: refs,
  });
  const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
  const renderer = makeMockRenderer();
  lighting.applyGraphicsConfig(ultra, renderer, {
    isSoftwareGl: false,
    supportsShadows: true,
    maxTextureSize: 4096,
  } as any);

  return { scene, lighting, refs, materials, energy, ultra, renderer };
}

function makeFrozenInput(frozenColor: { r: number; g: number; b: number }, ultra: any) {
  const frozen = createCanonicalFrozenEnergyState(frozenColor, false);
  return {
    frozen,
    frameInput: {
      elapsedTime: 1.5,
      state: frozen.state,
      envelope: { ...frozen.envelope } as AudioEnvelopeState,
      absorbedEnergy: frozen.absorbedEnergy,
      effectiveConfig: ultra,
      isGlowActive: frozen.isGlowActive,
      masterGlow: frozen.masterGlow,
      stageCenter: frozen.stageCenter,
      stageTrench: frozen.stageTrench,
      stageRings: frozen.stageRings,
      stageOuter: frozen.stageOuter,
      coreIntensity: frozen.coreIntensity,
      bloomStrengthVisual: frozen.bloomStrengthVisual,
      glowIntensity: frozen.glowIntensity,
      coreJitter: frozen.coreJitter,
      zoneFocus: { ...frozen.zoneFocus },
      manualPulseValue: frozen.manualPulseValue,
      ramPulseMult: frozen.ramPulseMult,
      reducedMotion: frozen.reducedMotion,
      freezeReservoir: true,
      lightColorOverride: { ...frozen.lightColor },
    },
  };
}

describe('ARC-107 Reactor Lighting Isolation', () => {
  it('counts 21 lights total with outerClampLights aliasing arc-clamp-light-0..2', () => {
    const { lighting, refs } = makeSceneFixture();
    const snap = lighting.getLightingGroupSnapshot!(refs);
    expect(snap.activeLightCounts.totalInScene).toBe(21);
    expect(snap.groups.trenchRectLights.totalCount).toBe(3);
    expect(snap.groups.trenchLights.totalCount).toBe(3);
    expect(snap.groups.vertexLights.totalCount).toBe(3);
    expect(snap.groups.outerClampLights.totalCount).toBe(3);
    expect(snap.groups.coreLight.totalCount).toBe(1);
    expect(snap.groups.coreSpillLight.totalCount).toBe(1);
    expect(snap.groups.innerChamberLight.totalCount).toBe(1);
    expect(snap.groups.rimLight.totalCount).toBe(1);
    expect(refs.outerClampLights.map((l) => l.name)).toEqual([
      'arc-clamp-light-0',
      'arc-clamp-light-1',
      'arc-clamp-light-2',
    ]);
  });

  it('toggles each of the 8 dynamic groups independently without affecting others', () => {
    const { lighting, refs, energy, ultra } = makeSceneFixture();
    const { frameInput } = makeFrozenInput({ r: 0.2, g: 0.6, b: 0.9 }, ultra);

    for (const targetGroup of DYNAMIC_LIGHTING_GROUP_IDS) {
      lighting.setDiagnosticLightingOverride!({ groupEnabled: { [targetGroup]: false } });
      energy.updateEnergy(0.016, frameInput);
      const snap = lighting.getLightingGroupSnapshot!(refs);

      expect(snap.groups[targetGroup].enabledCount, `${targetGroup} should be disabled`).toBe(0);
      expect(snap.groups[targetGroup].maxIntensity, `${targetGroup} intensity should be 0`).toBe(0);
      for (const other of DYNAMIC_LIGHTING_GROUP_IDS) {
        if (other === targetGroup) continue;
        expect(snap.groups[other].enabledCount, `${other} must stay enabled when ${targetGroup} is off`).toBe(
          snap.groups[other].totalCount
        );
      }
    }
    lighting.setDiagnosticLightingOverride!(null);
  });

  it('preserves two separate color invariants when materials.currentColor mutates', () => {
    const { lighting, refs, materials, energy, ultra } = makeSceneFixture();
    const frozenRgb = { r: 0.12, g: 0.48, b: 0.85 };
    const { frameInput } = makeFrozenInput(frozenRgb, ultra);

    // Mutate live material color drastically after capturing frozen color
    materials.currentColor.setRGB(0.95, 0.05, 0.05);
    energy.updateEnergy(0.016, frameInput);

    const expectedBase = new THREE.Color().setRGB(frozenRgb.r, frozenRgb.g, frozenRgb.b);
    const expectedSpill = expectedBase
      .clone()
      .lerp(new THREE.Color(CORE_SPILL_WARM_TINT_HEX), CORE_SPILL_WARM_TINT_FACTOR);

    // 7 non-spill dynamic groups strictly match frozenEnergyState.lightColor
    const nonSpillGroups: ReactorLightingGroupId[] = [
      'coreLight',
      'innerChamberLight',
      'rimLight',
      'trenchLights',
      'vertexLights',
      'outerClampLights',
    ];
    const snap = lighting.getLightingGroupSnapshot!(refs);
    for (const g of nonSpillGroups) {
      const c = snap.groups[g].color!;
      expect(c.r).toBeCloseTo(expectedBase.r, 5);
      expect(c.g).toBeCloseTo(expectedBase.g, 5);
      expect(c.b).toBeCloseTo(expectedBase.b, 5);
    }

    // coreSpillLight strictly preserves its warm-tint transformation
    const spillColor = refs.coreSpillLight!.color;
    expect(spillColor.r).toBeCloseTo(expectedSpill.r, 5);
    expect(spillColor.g).toBeCloseTo(expectedSpill.g, 5);
    expect(spillColor.b).toBeCloseTo(expectedSpill.b, 5);
    expect(Math.abs(spillColor.r - expectedBase.r)).toBeGreaterThan(0.05);
  });

  it('freezes energy reservoir when freezeReservoir is true and resumes when false', () => {
    const { refs, energy, ultra } = makeSceneFixture();
    const { frameInput } = makeFrozenInput({ r: 0.3, g: 0.3, b: 0.9 }, ultra);
    const before = frameInput.envelope.coreEnergyReservoir;

    frameInput.envelope.smoothTotal = 0.95;
    frameInput.freezeReservoir = true;
    energy.updateEnergy(0.25, frameInput);
    expect(frameInput.envelope.coreEnergyReservoir).toBe(before);

    frameInput.freezeReservoir = false;
    frameInput.lightColorOverride = undefined;
    energy.updateEnergy(0.25, frameInput);
    expect(frameInput.envelope.coreEnergyReservoir).toBeGreaterThan(before);
    expect(refs.coreSpillLight).toBeTruthy();
  });

  it('applies Studio eco/zero overrides immediately without touching visible or keyLight.castShadow', () => {
    const { lighting, refs, ultra, renderer } = makeSceneFixture();
    const initialCastShadow = lighting.keyLight.castShadow;
    const initialVisible = {
      hemi: lighting.hemiLight.visible,
      key: lighting.keyLight.visible,
      fill: lighting.fillLight.visible,
      top: lighting.topSpot.visible,
      rim: lighting.neutralRimLight.visible,
    };

    lighting.setDiagnosticLightingOverride!({ studioIntensityMode: 'eco' });
    expect(lighting.hemiLight.intensity).toBeCloseTo(STUDIO_LIGHT_PRESETS.hemi.intensity.eco, 5);
    expect(lighting.keyLight.intensity).toBeCloseTo(STUDIO_LIGHT_PRESETS.key.intensity.eco, 5);
    expect(lighting.keyLight.castShadow).toBe(initialCastShadow);

    lighting.setDiagnosticLightingOverride!({ studioIntensityMode: 'zero' });
    expect(lighting.hemiLight.intensity).toBe(0);
    expect(lighting.keyLight.intensity).toBe(0);
    expect(lighting.fillLight.intensity).toBe(0);
    expect(lighting.topSpot.intensity).toBe(0);
    expect(lighting.neutralRimLight.intensity).toBe(0);
    expect(lighting.hemiLight.visible).toBe(initialVisible.hemi);
    expect(lighting.keyLight.visible).toBe(initialVisible.key);
    expect(lighting.fillLight.visible).toBe(initialVisible.fill);
    expect(lighting.topSpot.visible).toBe(initialVisible.top);
    expect(lighting.neutralRimLight.visible).toBe(initialVisible.rim);
    expect(lighting.keyLight.castShadow).toBe(initialCastShadow);

    // applyGraphicsConfig() must reapply active diagnostic override
    lighting.applyGraphicsConfig(ultra, renderer, {
      isSoftwareGl: false,
      supportsShadows: true,
      maxTextureSize: 4096,
    } as any);
    expect(lighting.keyLight.intensity).toBe(0);

    // Clearing restores profile intensities
    lighting.setDiagnosticLightingOverride!(null);
    expect(lighting.keyLight.intensity).toBeCloseTo(STUDIO_LIGHT_PRESETS.key.intensity.shadowed, 5);
    expect(lighting.getLightingGroupSnapshot!(refs).studioLights.keyLight.castShadow).toBe(
      initialCastShadow
    );
  });

  it('restores arbitrary preRunLightingSnapshot verbatim', () => {
    const { lighting, refs } = makeSceneFixture();
    // Create an arbitrary non-21-visible snapshot state
    lighting.trenchRectLights[0].visible = false;
    lighting.trenchRectLights[0].intensity = 0;
    lighting.rimLight.intensity = 0.42;
    lighting.rimLight.color.setRGB(0.25, 0.75, 0.5);
    const saved = lighting.getLightingGroupSnapshot!(refs);

    // Mutate lights during simulated diagnostic run
    lighting.setDiagnosticLightingOverride!({
      groupEnabled: { trenchRectLights: false, rimLight: false },
      studioIntensityMode: 'zero',
    });
    lighting.rimLight.visible = false;
    lighting.rimLight.intensity = 0;
    lighting.rimLight.color.setRGB(0, 0, 0);

    lighting.setDiagnosticLightingOverride!(null);
    lighting.restoreLightingGroupSnapshot!(saved, refs);
    const after = lighting.getLightingGroupSnapshot!(refs);
    expect(compareLightingSnapshotsForRestoration(saved, after)).toEqual({ ok: true, errors: [] });
  });
});
