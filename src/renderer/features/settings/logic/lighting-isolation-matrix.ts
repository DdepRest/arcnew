import type { GraphicsConfig } from './graphics-presets';
import type {
  ReactorLightingGroupId,
  ReactorLightingGroupSnapshot,
  ReactorStudioLightId,
} from '../../../components/reactor/modules/reactor-lighting-diag-override';
import type {
  LightingInventorySummary,
  LightingPinFingerprint,
  LightingVariantDefinition,
  LightingVariantScreeningResult,
} from './lighting-isolation.types';

export const LIGHTING_ISOLATION_INVENTORY_TOTAL = 21 as const;
export const PERIPHERAL_BUNDLE_TRIGGER_IDS = ['L2', 'L3', 'L4'] as const;

export const LIGHTING_ISOLATION_MATRIX: readonly LightingVariantDefinition[] = [
  {
    id: 'L1',
    label: 'Trench RectAreaLights (3)',
    targetGroupId: 'trenchRectLights',
    lightType: 'RectAreaLight',
    lightCount: 3,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    requiresRectAreaCapability: true,
    override: { groupEnabled: { trenchRectLights: false } },
  },
  {
    id: 'L2',
    label: 'Trench PointLights (3)',
    targetGroupId: 'trenchLights',
    lightType: 'PointLight',
    lightCount: 3,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    override: { groupEnabled: { trenchLights: false } },
  },
  {
    id: 'L3',
    label: 'Vertex PointLights (3)',
    targetGroupId: 'vertexLights',
    lightType: 'PointLight',
    lightCount: 3,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    override: { groupEnabled: { vertexLights: false } },
  },
  {
    id: 'L4',
    label: 'Outer Clamp PointLights (3)',
    targetGroupId: 'outerClampLights',
    lightType: 'PointLight',
    lightCount: 3,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: 'outerClampLights aliases scene objects arc-clamp-light-0..2 (no double counting).',
    override: { groupEnabled: { outerClampLights: false } },
  },
  {
    id: 'L5',
    label: 'Core PointLight (1)',
    targetGroupId: 'coreLight',
    lightType: 'PointLight',
    lightCount: 1,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    override: { groupEnabled: { coreLight: false } },
  },
  {
    id: 'L6',
    label: 'Core Spill PointLight (1)',
    targetGroupId: 'coreSpillLight',
    lightType: 'PointLight',
    lightCount: 1,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: 'Warm-tint transform preserved in production path (lerp 0xff6020, 0.22).',
    override: { groupEnabled: { coreSpillLight: false } },
  },
  {
    id: 'L7',
    label: 'Inner Chamber PointLight (1)',
    targetGroupId: 'innerChamberLight',
    lightType: 'PointLight',
    lightCount: 1,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    override: { groupEnabled: { innerChamberLight: false } },
  },
  {
    id: 'L8',
    label: 'Rim PointLight (1)',
    targetGroupId: 'rimLight',
    lightType: 'PointLight',
    lightCount: 1,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    override: { groupEnabled: { rimLight: false } },
  },
  {
    id: 'L9',
    label: 'Studio Lights Eco Intensity (5)',
    targetGroupId: 'studio_lights',
    lightType: 'Hemisphere/Directional',
    lightCount: 5,
    role: 'radiometric_control',
    isCoupled: false,
    coupledFactorNote: 'Radiometric control only (visible and keyLight.castShadow unchanged). Excluded from OFAT ranking.',
    override: { studioIntensityMode: 'eco' },
  },
  {
    id: 'L10',
    label: 'Studio Lights Zero Intensity (5)',
    targetGroupId: 'studio_lights',
    lightType: 'Hemisphere/Directional',
    lightCount: 5,
    role: 'radiometric_control',
    isCoupled: false,
    coupledFactorNote: 'Radiometric control only (visible and keyLight.castShadow unchanged). Excluded from OFAT ranking.',
    override: { studioIntensityMode: 'zero' },
  },
] as const;

export const L_ALL_PERIPH_VARIANT: LightingVariantDefinition = {
  id: 'L_ALL_PERIPH',
  label: 'All Peripheral PointLights (9)',
  targetGroupId: 'peripheral_bundle',
  lightType: 'PointLight',
  lightCount: 9,
  role: 'coupled_control',
  isCoupled: true,
  coupledFactorNote: 'Coupled control disabling trenchLights (3) + vertexLights (3) + outerClampLights (3) together. Excluded from OFAT ranking.',
  override: {
    groupEnabled: {
      trenchLights: false,
      vertexLights: false,
      outerClampLights: false,
    },
  },
};

export const ALL_LIGHTING_VARIANTS_BY_ID = new Map<string, LightingVariantDefinition>([
  ...LIGHTING_ISOLATION_MATRIX.map((v) => [v.id, v] as const),
  [L_ALL_PERIPH_VARIANT.id, L_ALL_PERIPH_VARIANT] as const,
]);

export function shouldTriggerPeripheralBundle(
  screeningResults: readonly LightingVariantScreeningResult[]
): boolean {
  return screeningResults.some(
    (r) =>
      (PERIPHERAL_BUNDLE_TRIGGER_IDS as readonly string[]).includes(r.lightingVariantId) &&
      r.role === 'performance_ofat' &&
      r.measurementReliable &&
      r.significantCandidate &&
      (r.deltaMedianMs ?? 0) > 0
  );
}

export function buildLightingInventorySummary(
  snap: ReactorLightingGroupSnapshot
): LightingInventorySummary {
  const studioIds: ReactorStudioLightId[] = [
    'hemiLight',
    'keyLight',
    'fillLight',
    'topSpot',
    'neutralRimLight',
  ];
  const groupIds: ReactorLightingGroupId[] = [
    'trenchRectLights',
    'trenchLights',
    'vertexLights',
    'outerClampLights',
    'coreLight',
    'coreSpillLight',
    'innerChamberLight',
    'rimLight',
  ];
  const groups = {} as Record<ReactorLightingGroupId, { totalCount: number; enabledCount: number }>;
  for (const id of groupIds) {
    const g = snap.groups[id];
    groups[id] = { totalCount: g.totalCount, enabledCount: g.enabledCount };
  }
  return {
    totalLightsExpected: 21,
    studioLightCount: 5,
    dynamicLightCount: 16,
    aliasNote: 'outerClampLights === arc-clamp-light-0..2 (3 lights, counted once).',
    groups,
    studioLightsEnabledCount: studioIds.filter((id) => snap.studioLights[id].visible).length,
  };
}

export function validateLightingPreflight(params: {
  savedConfig: GraphicsConfig;
  effectiveConfig: GraphicsConfig;
  lightingSnapshot: ReactorLightingGroupSnapshot | null;
}): string | null {
  if (params.savedConfig.dynamicPointLights !== 'full') {
    return `Preflight refused: savedConfig.dynamicPointLights must be 'full' (got '${params.savedConfig.dynamicPointLights}').`;
  }
  if (params.effectiveConfig.dynamicPointLights !== 'full') {
    return `Preflight refused: effectiveConfig.dynamicPointLights must be 'full' (got '${params.effectiveConfig.dynamicPointLights}').`;
  }
  if (!params.lightingSnapshot) {
    return 'Preflight refused: Reactor lighting snapshot port is unavailable.';
  }
  const requiredDynamicGroups: Array<{ id: ReactorLightingGroupId; minEnabled: number }> = [
    { id: 'trenchLights', minEnabled: 3 },
    { id: 'vertexLights', minEnabled: 3 },
    { id: 'outerClampLights', minEnabled: 3 },
    { id: 'coreLight', minEnabled: 1 },
    { id: 'coreSpillLight', minEnabled: 1 },
    { id: 'innerChamberLight', minEnabled: 1 },
    { id: 'rimLight', minEnabled: 1 },
  ];
  for (const req of requiredDynamicGroups) {
    const g = params.lightingSnapshot.groups[req.id];
    if (!g || g.enabledCount < req.minEnabled) {
      return `Preflight refused: lighting group '${req.id}' has ${g?.enabledCount ?? 0}/${req.minEnabled} enabled lights.`;
    }
  }
  return null;
}

export function verifyLightingPinFingerprint(
  baseline: LightingPinFingerprint,
  current: LightingPinFingerprint
): { ok: boolean; diffs: string[] } {
  const diffs: string[] = [];
  if (JSON.stringify(baseline.effectiveConfig) !== JSON.stringify(current.effectiveConfig)) {
    diffs.push('effectiveConfig changed');
  }
  if (Math.abs(baseline.effectiveDpr - current.effectiveDpr) > 1e-4) {
    diffs.push(`effectiveDpr (${baseline.effectiveDpr} -> ${current.effectiveDpr})`);
  }
  if (Math.abs(baseline.effectiveRenderScale - current.effectiveRenderScale) > 1e-4) {
    diffs.push(`effectiveRenderScale (${baseline.effectiveRenderScale} -> ${current.effectiveRenderScale})`);
  }
  if (
    baseline.drawingBufferWidth !== current.drawingBufferWidth ||
    baseline.drawingBufferHeight !== current.drawingBufferHeight
  ) {
    diffs.push(
      `drawingBuffer (${baseline.drawingBufferWidth}x${baseline.drawingBufferHeight} -> ${current.drawingBufferWidth}x${current.drawingBufferHeight})`
    );
  }
  if (JSON.stringify(baseline.memoryTargetInfo) !== JSON.stringify(current.memoryTargetInfo)) {
    diffs.push('memoryTargetInfo changed');
  }
  if (JSON.stringify(baseline.enabledPassLabels) !== JSON.stringify(current.enabledPassLabels)) {
    diffs.push('enabledPassLabels changed');
  }
  return { ok: diffs.length === 0, diffs };
}
