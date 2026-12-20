import type * as THREE from 'three';

export const BASE_TRANSFORM_EPS = 1e-4;
export const CORE_JITTER_MAX_AMPLITUDE = 0.035;
export const CORE_JITTER_WORLD_MARGIN = Math.hypot(CORE_JITTER_MAX_AMPLITUDE, CORE_JITTER_MAX_AMPLITUDE);
export const SHADOW_JITTER_THROTTLE_MS = 135;

export interface BaseTransformStepResult {
  baseTransformChanged: boolean;
  shadowInvalidationRequired: boolean;
  lightingConfigChanged: boolean;
  externalOverwrite: boolean;
  basePosX: number;
  basePosY: number;
  basePosZ: number;
}

export interface BaseTransformStepInput {
  reactorGroup: THREE.Object3D;
  targetX3d: number;
  targetY3d: number;
  delta: number;
  jitterActive: boolean;
  nextJitterX: number;
  nextJitterY: number;
  nowMs: number;
  smoothingRate?: number;
  shadowQuality?: string | null;
  dynamicPointLights?: string | null;
}

export interface ReactorBaseTransformTracker {
  initializeFromObject: (
    reactorGroup: THREE.Object3D,
    lightingConfig?: { shadowQuality?: string | null; dynamicPointLights?: string | null }
  ) => void;
  step: (input: BaseTransformStepInput) => BaseTransformStepResult;
  getBasePosition: () => { x: number; y: number; z: number };
}

/**
 * Computes conservative world-space center and bounding radius for GTAO scissor projection.
 * - Base center is transformed through reactorGroup.parent.matrixWorld without jitter.
 * - Base radius scales by localMaxScale * parentMaxScale.
 * - Local coreJitter envelope (applied in parent space on reactorGroup.position) scales
 *   conservatively by parentMaxScale only (independent of reactorGroup's own local scale).
 * - In production, reactorGroup is attached directly to scene (identity parent scale = 1).
 */
export function computeReactorGtaoWorldBounds(
  reactorGroup: THREE.Object3D,
  baseLocal: THREE.Vector3,
  baseRadius: number,
  outCenterWorld: THREE.Vector3,
  outParentScale: THREE.Vector3
): number {
  const parent = reactorGroup.parent;
  let parentMaxScale = 1;
  if (parent) {
    parent.updateWorldMatrix(true, false);
    outCenterWorld.copy(baseLocal).applyMatrix4(parent.matrixWorld);
    outParentScale.setFromMatrixScale(parent.matrixWorld);
    parentMaxScale = Math.max(
      Math.abs(outParentScale.x),
      Math.abs(outParentScale.y),
      Math.abs(outParentScale.z),
      0.1
    );
  } else {
    outCenterWorld.copy(baseLocal);
  }
  const localMaxScale = Math.max(
    Math.abs(reactorGroup.scale.x),
    Math.abs(reactorGroup.scale.y),
    Math.abs(reactorGroup.scale.z),
    0.1
  );
  return baseRadius * localMaxScale * parentMaxScale + CORE_JITTER_WORLD_MARGIN * parentMaxScale;
}

/**
 * Separates the smoothed base Reactor transform from deterministic coreJitter offsets.
 * - Detects external writes to reactorGroup.position without subtracting stale jitter offsets.
 * - Computes baseTransformChanged strictly against the previous base transform snapshot.
 * - Throttles shadow invalidation during continuous jitter while preserving immediate
 *   invalidation on base changes, external overwrites, jitter start/end transitions,
 *   and effective lighting configuration changes (shadowQuality, dynamicPointLights).
 */
export function createReactorBaseTransformTracker(
  initialObject?: THREE.Object3D | null,
  initialLightingConfig?: { shadowQuality?: string | null; dynamicPointLights?: string | null }
): ReactorBaseTransformTracker {
  let basePosX = 0;
  let basePosY = 0;
  let lastJitterX = 0;
  let lastJitterY = 0;

  let prevBasePx = 0;
  let prevBasePy = 0;
  let prevBasePz = 0;
  let prevBaseSx = 1;
  let prevBaseSy = 1;
  let prevBaseSz = 1;
  let prevBaseRx = 0;
  let prevBaseRy = 0;
  let prevBaseRz = 0;

  let wasJitterActive = false;
  let lastJitterShadowInvalidateMs = -Infinity;

  let hasLightingConfigSnapshot = false;
  let prevShadowQuality: string | null = null;
  let prevDynamicPointLights: string | null = null;

  const reusableResult: BaseTransformStepResult = {
    baseTransformChanged: false,
    shadowInvalidationRequired: false,
    lightingConfigChanged: false,
    externalOverwrite: false,
    basePosX: 0,
    basePosY: 0,
    basePosZ: 0,
  };

  const setLightingSnapshot = (cfg?: {
    shadowQuality?: string | null;
    dynamicPointLights?: string | null;
  }) => {
    if (!cfg) return;
    hasLightingConfigSnapshot = true;
    prevShadowQuality = cfg.shadowQuality ?? null;
    prevDynamicPointLights = cfg.dynamicPointLights ?? null;
  };

  const initializeFromObject = (
    rg: THREE.Object3D,
    lightingConfig?: { shadowQuality?: string | null; dynamicPointLights?: string | null }
  ) => {
    basePosX = rg.position.x;
    basePosY = rg.position.y;
    lastJitterX = 0;
    lastJitterY = 0;
    prevBasePx = rg.position.x;
    prevBasePy = rg.position.y;
    prevBasePz = rg.position.z;
    prevBaseSx = rg.scale.x;
    prevBaseSy = rg.scale.y;
    prevBaseSz = rg.scale.z;
    prevBaseRx = rg.rotation.x;
    prevBaseRy = rg.rotation.y;
    prevBaseRz = rg.rotation.z;
    wasJitterActive = false;
    lastJitterShadowInvalidateMs = -Infinity;
    if (lightingConfig) {
      setLightingSnapshot(lightingConfig);
    }
  };

  if (initialObject) {
    initializeFromObject(initialObject, initialLightingConfig);
  } else if (initialLightingConfig) {
    setLightingSnapshot(initialLightingConfig);
  }

  const step = (input: BaseTransformStepInput): BaseTransformStepResult => {
    const {
      reactorGroup: rg,
      targetX3d,
      targetY3d,
      delta,
      jitterActive,
      nowMs,
      smoothingRate = 4.0,
    } = input;
    const nextJitterX = jitterActive ? input.nextJitterX : 0;
    const nextJitterY = jitterActive ? input.nextJitterY : 0;

    // a. Detect external writes against previously expected basePos + lastJitter
    const expectedX = basePosX + lastJitterX;
    const expectedY = basePosY + lastJitterY;
    const externalOverwrite =
      Math.abs(rg.position.x - expectedX) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.position.y - expectedY) > BASE_TRANSFORM_EPS;

    // b. If overwritten externally, treat actual position as authoritative base and drop stale jitter
    if (externalOverwrite) {
      basePosX = rg.position.x;
      basePosY = rg.position.y;
      lastJitterX = 0;
      lastJitterY = 0;
    }

    // c. Smooth base position independently of jitter
    const alpha = smoothingRate * delta;
    basePosX += (targetX3d - basePosX) * alpha;
    basePosY += (targetY3d - basePosY) * alpha;

    // d & e. Apply final position as base + new jitter and record applied offsets
    rg.position.x = basePosX + nextJitterX;
    rg.position.y = basePosY + nextJitterY;
    lastJitterX = nextJitterX;
    lastJitterY = nextJitterY;

    // Compare strictly base transform against previous base snapshot
    const baseTransformChanged =
      Math.abs(basePosX - prevBasePx) > BASE_TRANSFORM_EPS ||
      Math.abs(basePosY - prevBasePy) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.position.z - prevBasePz) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.scale.x - prevBaseSx) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.scale.y - prevBaseSy) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.scale.z - prevBaseSz) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.rotation.x - prevBaseRx) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.rotation.y - prevBaseRy) > BASE_TRANSFORM_EPS ||
      Math.abs(rg.rotation.z - prevBaseRz) > BASE_TRANSFORM_EPS;

    if (baseTransformChanged) {
      prevBasePx = basePosX;
      prevBasePy = basePosY;
      prevBasePz = rg.position.z;
      prevBaseSx = rg.scale.x;
      prevBaseSy = rg.scale.y;
      prevBaseSz = rg.scale.z;
      prevBaseRx = rg.rotation.x;
      prevBaseRy = rg.rotation.y;
      prevBaseRz = rg.rotation.z;
    }

    // Shadow invalidation policy (transform & jitter)
    let shadowInvalidationRequired = false;
    if (externalOverwrite || baseTransformChanged) {
      shadowInvalidationRequired = true;
      if (jitterActive) {
        lastJitterShadowInvalidateMs = nowMs;
      }
    } else if (jitterActive && !wasJitterActive) {
      // inactive -> active: one immediate invalidation
      shadowInvalidationRequired = true;
      lastJitterShadowInvalidateMs = nowMs;
    } else if (!jitterActive && wasJitterActive) {
      // active -> inactive: one final immediate invalidation
      shadowInvalidationRequired = true;
      lastJitterShadowInvalidateMs = -Infinity;
    } else if (
      jitterActive &&
      nowMs - lastJitterShadowInvalidateMs >= SHADOW_JITTER_THROTTLE_MS
    ) {
      // continuous jitter: throttled invalidation
      shadowInvalidationRequired = true;
      lastJitterShadowInvalidateMs = nowMs;
    }

    wasJitterActive = jitterActive;

    // Independent effective lighting configuration tracking
    let lightingConfigChanged = false;
    if (input.shadowQuality !== undefined || input.dynamicPointLights !== undefined) {
      const nextShadowQuality = input.shadowQuality ?? null;
      const nextDynamicPointLights = input.dynamicPointLights ?? null;
      if (!hasLightingConfigSnapshot) {
        hasLightingConfigSnapshot = true;
        prevShadowQuality = nextShadowQuality;
        prevDynamicPointLights = nextDynamicPointLights;
      } else if (
        nextShadowQuality !== prevShadowQuality ||
        nextDynamicPointLights !== prevDynamicPointLights
      ) {
        prevShadowQuality = nextShadowQuality;
        prevDynamicPointLights = nextDynamicPointLights;
        lightingConfigChanged = true;
        shadowInvalidationRequired = true;
      }
    }

    reusableResult.baseTransformChanged = baseTransformChanged;
    reusableResult.shadowInvalidationRequired = shadowInvalidationRequired;
    reusableResult.lightingConfigChanged = lightingConfigChanged;
    reusableResult.externalOverwrite = externalOverwrite;
    reusableResult.basePosX = basePosX;
    reusableResult.basePosY = basePosY;
    reusableResult.basePosZ = rg.position.z;
    return reusableResult;
  };

  return {
    initializeFromObject,
    step,
    getBasePosition: () => ({ x: basePosX, y: basePosY, z: prevBasePz }),
  };
}
