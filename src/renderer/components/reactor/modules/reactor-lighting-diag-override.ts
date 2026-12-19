import type * as THREE from 'three';
import type { ActiveLightCounts } from './reactor-lighting';
import { STATE_SIGNATURES, type ZoneFocusMultipliers } from './reactor-signatures';
import type { AudioEnvelopeState } from './reactor-energy-illumination';

export const DYNAMIC_LIGHTING_GROUP_IDS = [
  'coreLight',
  'coreSpillLight',
  'innerChamberLight',
  'rimLight',
  'trenchLights',
  'trenchRectLights',
  'vertexLights',
  'outerClampLights',
] as const;

export type ReactorLightingGroupId = (typeof DYNAMIC_LIGHTING_GROUP_IDS)[number];

export type ReactorStudioLightId =
  | 'hemiLight'
  | 'keyLight'
  | 'fillLight'
  | 'topSpot'
  | 'neutralRimLight';

export type ReactorStudioIntensityMode = 'profile' | 'eco' | 'half' | 'zero';

export interface ReactorRgbColor {
  r: number;
  g: number;
  b: number;
}

export interface ReactorLightingDiagOverride {
  groupEnabled?: Partial<Record<ReactorLightingGroupId, boolean>>;
  studioIntensityMode?: ReactorStudioIntensityMode;
}

export interface ReactorFrozenEnergyState {
  state: string;
  isGlowActive: boolean;
  masterGlow: number;
  stageCenter: number;
  stageTrench: number;
  stageRings: number;
  stageOuter: number;
  absorbedEnergy: number;
  coreIntensity: number;
  bloomStrengthVisual: number;
  glowIntensity: number;
  coreJitter: number;
  zoneFocus: ZoneFocusMultipliers;
  manualPulseValue: number;
  ramPulseMult: number;
  reducedMotion: boolean;
  envelope: AudioEnvelopeState;
  lightColor: ReactorRgbColor;
}

export interface ReactorLightingSceneRefs {
  coreSpillLight: THREE.PointLight | null;
  vertexLights: THREE.PointLight[];
  outerClampLights: THREE.PointLight[];
}

export interface ReactorLightEntrySnapshot {
  visible: boolean;
  intensity: number;
  color: ReactorRgbColor;
  castShadow?: boolean;
}

export interface ReactorStudioLightState {
  id: ReactorStudioLightId;
  visible: boolean;
  intensity: number;
  castShadow: boolean;
}

export interface ReactorLightingGroupState {
  groupId: ReactorLightingGroupId;
  totalCount: number;
  enabledCount: number;
  avgIntensity: number;
  maxIntensity: number;
  color: ReactorRgbColor | null;
  entries: ReactorLightEntrySnapshot[];
}

export interface ReactorLightingGroupSnapshot {
  activeLightCounts: ActiveLightCounts;
  studioLights: Record<ReactorStudioLightId, ReactorStudioLightState>;
  groups: Record<ReactorLightingGroupId, ReactorLightingGroupState>;
}

export interface CachedStudioIntensities {
  hemi: number;
  key: number;
  fill: number;
  topSpot: number;
  neutralRim: number;
}

export interface StudioEcoIntensities {
  hemi: number;
  key: number;
  fill: number;
  topSpot: number;
  neutralRim: number;
}

export interface StudioLightsCollection {
  hemiLight: THREE.HemisphereLight;
  keyLight: THREE.DirectionalLight;
  fillLight: THREE.DirectionalLight;
  topSpot: THREE.DirectionalLight;
  neutralRimLight: THREE.DirectionalLight;
}

export interface DynamicLightsCollection {
  coreLight: THREE.PointLight;
  innerChamberLight: THREE.PointLight;
  rimLight: THREE.PointLight;
  trenchLights: THREE.PointLight[];
  trenchRectLights: THREE.RectAreaLight[];
}

export const CORE_SPILL_WARM_TINT_HEX = 0xff6020;
export const CORE_SPILL_WARM_TINT_FACTOR = 0.22;

export function createCanonicalFrozenEnergyState(
  lightColor: ReactorRgbColor,
  reducedMotion: boolean
): ReactorFrozenEnergyState {
  const idle = STATE_SIGNATURES.idle;
  return {
    state: 'idle',
    isGlowActive: true,
    masterGlow: 1.0,
    stageCenter: 1.0,
    stageTrench: 1.0,
    stageRings: 1.0,
    stageOuter: 1.0,
    absorbedEnergy: 0.0,
    coreIntensity: 0.6,
    bloomStrengthVisual: 0.5,
    glowIntensity: idle.glowIntensity,
    coreJitter: idle.coreJitter,
    zoneFocus: { ...idle.zoneFocus },
    manualPulseValue: 0.0,
    ramPulseMult: 1.0,
    reducedMotion: Boolean(reducedMotion),
    envelope: {
      smoothTotal: 0.0,
      smoothBass: 0.0,
      smoothMid: 0.0,
      smoothTreble: 0.0,
      coreEnergyReservoir: 0.0,
    },
    lightColor: {
      r: Number.isFinite(lightColor.r) ? lightColor.r : 0,
      g: Number.isFinite(lightColor.g) ? lightColor.g : 0,
      b: Number.isFinite(lightColor.b) ? lightColor.b : 0,
    },
  };
}

export function cloneLightingDiagOverride(
  override: ReactorLightingDiagOverride | null | undefined
): ReactorLightingDiagOverride | null {
  if (!override) return null;
  return {
    ...(override.groupEnabled ? { groupEnabled: { ...override.groupEnabled } } : {}),
    ...(override.studioIntensityMode !== undefined
      ? { studioIntensityMode: override.studioIntensityMode }
      : {}),
  };
}

export function cloneFrozenEnergyState(
  state: ReactorFrozenEnergyState | null | undefined
): ReactorFrozenEnergyState | null {
  if (!state) return null;
  return {
    ...state,
    zoneFocus: { ...state.zoneFocus },
    envelope: { ...state.envelope },
    lightColor: { ...state.lightColor },
  };
}

export function isLightingGroupEnabled(
  override: ReactorLightingDiagOverride | null | undefined,
  groupId: ReactorLightingGroupId
): boolean {
  return override?.groupEnabled?.[groupId] !== false;
}

export function computeStudioIntensitiesForMode(
  mode: ReactorStudioIntensityMode | undefined,
  cached: CachedStudioIntensities,
  eco: StudioEcoIntensities
): CachedStudioIntensities {
  if (!mode || mode === 'profile') return { ...cached };
  if (mode === 'eco') return { ...eco };
  if (mode === 'half') {
    return {
      hemi: cached.hemi * 0.5,
      key: cached.key * 0.5,
      fill: cached.fill * 0.5,
      topSpot: cached.topSpot * 0.5,
      neutralRim: cached.neutralRim * 0.5,
    };
  }
  return { hemi: 0, key: 0, fill: 0, topSpot: 0, neutralRim: 0 };
}

function resolveGroupLights(
  dynamic: DynamicLightsCollection,
  sceneRefs: ReactorLightingSceneRefs | null | undefined,
  groupId: ReactorLightingGroupId
): Array<THREE.Light | null | undefined> {
  switch (groupId) {
    case 'coreLight':
      return [dynamic.coreLight];
    case 'coreSpillLight':
      return sceneRefs?.coreSpillLight ? [sceneRefs.coreSpillLight] : [];
    case 'innerChamberLight':
      return [dynamic.innerChamberLight];
    case 'rimLight':
      return [dynamic.rimLight];
    case 'trenchLights':
      return dynamic.trenchLights;
    case 'trenchRectLights':
      return dynamic.trenchRectLights;
    case 'vertexLights':
      return sceneRefs?.vertexLights ?? [];
    case 'outerClampLights':
      return sceneRefs?.outerClampLights ?? [];
  }
}

export function captureLightingGroupSnapshot(
  studio: StudioLightsCollection,
  dynamic: DynamicLightsCollection,
  sceneRefs: ReactorLightingSceneRefs | null | undefined,
  activeLightCounts: ActiveLightCounts
): ReactorLightingGroupSnapshot {
  const studioLights: Record<ReactorStudioLightId, ReactorStudioLightState> = {
    hemiLight: {
      id: 'hemiLight',
      visible: studio.hemiLight.visible,
      intensity: studio.hemiLight.intensity,
      castShadow: Boolean(studio.hemiLight.castShadow),
    },
    keyLight: {
      id: 'keyLight',
      visible: studio.keyLight.visible,
      intensity: studio.keyLight.intensity,
      castShadow: Boolean(studio.keyLight.castShadow),
    },
    fillLight: {
      id: 'fillLight',
      visible: studio.fillLight.visible,
      intensity: studio.fillLight.intensity,
      castShadow: Boolean(studio.fillLight.castShadow),
    },
    topSpot: {
      id: 'topSpot',
      visible: studio.topSpot.visible,
      intensity: studio.topSpot.intensity,
      castShadow: Boolean(studio.topSpot.castShadow),
    },
    neutralRimLight: {
      id: 'neutralRimLight',
      visible: studio.neutralRimLight.visible,
      intensity: studio.neutralRimLight.intensity,
      castShadow: Boolean(studio.neutralRimLight.castShadow),
    },
  };

  const groups = {} as Record<ReactorLightingGroupId, ReactorLightingGroupState>;
  for (const groupId of DYNAMIC_LIGHTING_GROUP_IDS) {
    const raw = resolveGroupLights(dynamic, sceneRefs, groupId);
    const entries: ReactorLightEntrySnapshot[] = [];
    let enabledCount = 0;
    let sumIntensity = 0;
    let maxIntensity = 0;
    let firstColor: ReactorRgbColor | null = null;
    for (let i = 0; i < raw.length; i++) {
      const light = raw[i];
      if (!light) continue;
      const color: ReactorRgbColor = { r: light.color.r, g: light.color.g, b: light.color.b };
      if (!firstColor) firstColor = color;
      if (light.visible) enabledCount += 1;
      sumIntensity += light.intensity;
      if (light.intensity > maxIntensity) maxIntensity = light.intensity;
      entries.push({
        visible: light.visible,
        intensity: light.intensity,
        color,
        castShadow: Boolean(light.castShadow),
      });
    }
    groups[groupId] = {
      groupId,
      totalCount: entries.length,
      enabledCount,
      avgIntensity: entries.length > 0 ? sumIntensity / entries.length : 0,
      maxIntensity,
      color: firstColor,
      entries,
    };
  }

  return {
    activeLightCounts: { ...activeLightCounts },
    studioLights,
    groups,
  };
}

export function restoreLightingGroupSnapshotToLights(
  studio: StudioLightsCollection,
  dynamic: DynamicLightsCollection,
  sceneRefs: ReactorLightingSceneRefs | null | undefined,
  snapshot: ReactorLightingGroupSnapshot
): void {
  const studioIds: ReactorStudioLightId[] = [
    'hemiLight',
    'keyLight',
    'fillLight',
    'topSpot',
    'neutralRimLight',
  ];
  for (const id of studioIds) {
    const saved = snapshot.studioLights[id];
    const light = studio[id];
    if (!saved || !light) continue;
    light.visible = saved.visible;
    light.intensity = saved.intensity;
    light.castShadow = saved.castShadow;
  }

  for (const groupId of DYNAMIC_LIGHTING_GROUP_IDS) {
    const savedGroup = snapshot.groups[groupId];
    if (!savedGroup) continue;
    const raw = resolveGroupLights(dynamic, sceneRefs, groupId);
    let entryIdx = 0;
    for (let i = 0; i < raw.length; i++) {
      const light = raw[i];
      if (!light) continue;
      const entry = savedGroup.entries[entryIdx++];
      if (!entry) break;
      light.visible = entry.visible;
      light.intensity = entry.intensity;
      light.color.setRGB(entry.color.r, entry.color.g, entry.color.b);
    }
  }
}

export function compareLightingSnapshotsForRestoration(
  expected: ReactorLightingGroupSnapshot,
  actual: ReactorLightingGroupSnapshot,
  studioIntensityTolerance = 1e-4
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const studioIds: ReactorStudioLightId[] = [
    'hemiLight',
    'keyLight',
    'fillLight',
    'topSpot',
    'neutralRimLight',
  ];
  for (const id of studioIds) {
    const exp = expected.studioLights[id];
    const act = actual.studioLights[id];
    if (act.visible !== exp.visible) {
      errors.push(`Studio ${id}.visible mismatch (expected ${exp.visible}, got ${act.visible})`);
    }
    if (act.castShadow !== exp.castShadow) {
      errors.push(`Studio ${id}.castShadow mismatch (expected ${exp.castShadow}, got ${act.castShadow})`);
    }
    if (Math.abs(act.intensity - exp.intensity) > studioIntensityTolerance) {
      errors.push(`Studio ${id}.intensity mismatch (expected ${exp.intensity.toFixed(4)}, got ${act.intensity.toFixed(4)})`);
    }
  }
  for (const groupId of DYNAMIC_LIGHTING_GROUP_IDS) {
    const exp = expected.groups[groupId];
    const act = actual.groups[groupId];
    if (act.totalCount !== exp.totalCount) {
      errors.push(`Group ${groupId}.totalCount mismatch (expected ${exp.totalCount}, got ${act.totalCount})`);
    }
    if (act.enabledCount !== exp.enabledCount) {
      errors.push(`Group ${groupId}.enabledCount mismatch (expected ${exp.enabledCount}, got ${act.enabledCount})`);
    }
  }
  return { ok: errors.length === 0, errors };
}
