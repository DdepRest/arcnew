import * as THREE from 'three';
import type { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';

export interface GtaoR174Internals {
  normalRenderTarget: THREE.WebGLRenderTarget;
  gtaoRenderTarget: THREE.WebGLRenderTarget;
  pdRenderTarget: THREE.WebGLRenderTarget;
  overrideVisibility: () => void;
  restoreVisibility: () => void;
}

export interface GtaoScissorRect {
  x: number;
  y: number;
  width: number;
  height: number;
  coverageRatio: number;
  active: boolean;
}

export interface GtaoScissorController {
  readonly isSupported: boolean;
  updateProjection: (
    camera: THREE.PerspectiveCamera,
    centerWorld: THREE.Vector3,
    boundingRadiusWorld: number,
    renderer: THREE.WebGLRenderer,
    enabled: boolean,
    marginPx?: number
  ) => GtaoScissorRect;
  invalidateBounds: (renderer?: THREE.WebGLRenderer) => void;
  invalidateExcludedObjects: () => void;
  getLastRect: () => GtaoScissorRect;
  dispose: () => void;
}

const sceneExcludedInvalidators = new WeakMap<THREE.Scene, Set<() => void>>();

export function invalidateGtaoExcludedObjectsForScene(scene: THREE.Scene | null | undefined): void {
  if (!scene) return;
  const set = sceneExcludedInvalidators.get(scene);
  if (!set) return;
  for (const fn of set) fn();
}

function isWebGLRenderTarget(value: unknown): value is THREE.WebGLRenderTarget {
  return (
    value instanceof THREE.WebGLRenderTarget ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { width?: unknown }).width === 'number' &&
      typeof (value as { height?: unknown }).height === 'number' &&
      'scissor' in value &&
      'scissorTest' in value)
  );
}

/**
 * Version-locked Three.js r174 runtime validator for GTAOPass internals without unrestricted `any`.
 * Returns null if any required internal render target or visibility method is missing.
 */
export function resolveGtaoR174Internals(pass: GTAOPass | null | undefined): GtaoR174Internals | null {
  if (!pass || typeof pass !== 'object') return null;
  const target: object = pass;
  const normalRt: unknown = Reflect.get(target, 'normalRenderTarget');
  const gtaoRt: unknown = Reflect.get(target, 'gtaoRenderTarget');
  const pdRt: unknown = Reflect.get(target, 'pdRenderTarget');
  const overrideVis: unknown = Reflect.get(target, 'overrideVisibility');
  const restoreVis: unknown = Reflect.get(target, 'restoreVisibility');

  if (
    !isWebGLRenderTarget(normalRt) ||
    !isWebGLRenderTarget(gtaoRt) ||
    !isWebGLRenderTarget(pdRt) ||
    typeof overrideVis !== 'function' ||
    typeof restoreVis !== 'function'
  ) {
    return null;
  }

  return {
    normalRenderTarget: normalRt,
    gtaoRenderTarget: gtaoRt,
    pdRenderTarget: pdRt,
    overrideVisibility: overrideVis as () => void,
    restoreVisibility: restoreVis as () => void,
  };
}

const _projCenter = new THREE.Vector3();
const _projEdgeX = new THREE.Vector3();
const _projEdgeY = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _oldClearColor = new THREE.Color();

/**
 * Projects a world-space bounding sphere into pixel scissor coordinates of the actual
 * GTAO render target dimensions (already reflecting renderScale, pixelRatio and gtaoResolutionScale).
 * Falls back to full-target (`active = false`) if invalid or coverage > 85%.
 */
export function computeProjectedGtaoScissor(
  camera: THREE.PerspectiveCamera,
  centerWorld: THREE.Vector3,
  boundingRadiusWorld: number,
  rtWidth: number,
  rtHeight: number,
  marginPx = 28
): GtaoScissorRect {
  const safeW = Math.max(1, Math.round(rtWidth));
  const safeH = Math.max(1, Math.round(rtHeight));
  const fullFallback: GtaoScissorRect = {
    x: 0,
    y: 0,
    width: safeW,
    height: safeH,
    coverageRatio: 1,
    active: false,
  };

  if (!Number.isFinite(boundingRadiusWorld) || boundingRadiusWorld <= 0) {
    return fullFallback;
  }

  camera.updateMatrixWorld();
  _projCenter.copy(centerWorld).project(camera);
  if (
    !Number.isFinite(_projCenter.x) ||
    !Number.isFinite(_projCenter.y) ||
    !Number.isFinite(_projCenter.z) ||
    _projCenter.z < -1 ||
    _projCenter.z > 1
  ) {
    return fullFallback;
  }

  _camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

  _projEdgeX.copy(centerWorld).addScaledVector(_camRight, boundingRadiusWorld).project(camera);
  _projEdgeY.copy(centerWorld).addScaledVector(_camUp, boundingRadiusWorld).project(camera);

  const halfNdcX = Math.abs(_projEdgeX.x - _projCenter.x);
  const halfNdcY = Math.abs(_projEdgeY.y - _projCenter.y);
  if (!Number.isFinite(halfNdcX) || !Number.isFinite(halfNdcY) || halfNdcX <= 0 || halfNdcY <= 0) {
    return fullFallback;
  }

  const cx = (_projCenter.x * 0.5 + 0.5) * safeW;
  const cy = (_projCenter.y * 0.5 + 0.5) * safeH;
  const rx = halfNdcX * 0.5 * safeW + Math.max(0, marginPx);
  const ry = halfNdcY * 0.5 * safeH + Math.max(0, marginPx);

  const minX = Math.max(0, Math.floor(cx - rx));
  const minY = Math.max(0, Math.floor(cy - ry));
  const maxX = Math.min(safeW, Math.ceil(cx + rx));
  const maxY = Math.min(safeH, Math.ceil(cy + ry));
  const width = maxX - minX;
  const height = maxY - minY;

  if (width <= 0 || height <= 0) {
    return fullFallback;
  }

  const coverageRatio = (width * height) / (safeW * safeH);
  if (!Number.isFinite(coverageRatio) || coverageRatio > 0.85) {
    return fullFallback;
  }

  return { x: minX, y: minY, width, height, coverageRatio, active: true };
}

function clearGtaoTargetsNeutral(
  renderer: THREE.WebGLRenderer,
  internals: GtaoR174Internals
): void {
  const targets = [internals.normalRenderTarget, internals.gtaoRenderTarget, internals.pdRenderTarget];
  const prevScissorTests = targets.map((rt) => rt.scissorTest);
  const oldAutoClear = renderer.autoClear;
  const oldRenderTarget = renderer.getRenderTarget();
  renderer.getClearColor(_oldClearColor);
  const oldClearAlpha = renderer.getClearAlpha();

  renderer.autoClear = false;
  try {
    for (const rt of targets) rt.scissorTest = false;

    renderer.setRenderTarget(internals.normalRenderTarget);
    renderer.setClearColor(0x7777ff, 1.0);
    renderer.clear(true, true, false);

    renderer.setRenderTarget(internals.gtaoRenderTarget);
    renderer.setClearColor(0xffffff, 1.0);
    renderer.clear(true, false, false);

    renderer.setRenderTarget(internals.pdRenderTarget);
    renderer.setClearColor(0xffffff, 1.0);
    renderer.clear(true, false, false);
  } finally {
    for (let i = 0; i < targets.length; i++) {
      targets[i].scissorTest = prevScissorTests[i];
    }
    renderer.setClearColor(_oldClearColor, oldClearAlpha);
    renderer.autoClear = oldAutoClear;
    renderer.setRenderTarget(oldRenderTarget);
  }
}

/**
 * Attaches a Three.js r174 GTAOPass scissor + non-AO mesh visibility controller.
 * - Scissor reduces fragment/rasterization area on normal, GTAO, and Poisson denoise targets.
 * - Non-AO visibility filtering (`userData.excludeFromGtao === true`) separately reduces
 *   normal/depth draw calls while preserving original Points/Line visibility semantics and
 *   restoring visibility even if rendering throws.
 */
export function attachGtaoScissorController(pass: GTAOPass | null): GtaoScissorController {
  const internals = resolveGtaoR174Internals(pass);
  let lastRect: GtaoScissorRect = { x: 0, y: 0, width: 0, height: 0, coverageRatio: 1, active: false };
  let needsNeutralClear = true;
  let lastRtW = 0;
  let lastRtH = 0;
  let disposed = false;

  if (!pass || !internals) {
    return {
      isSupported: false,
      updateProjection: () => lastRect,
      invalidateBounds: () => {},
      invalidateExcludedObjects: () => {},
      getLastRect: () => ({ ...lastRect }),
      dispose: () => {},
    };
  }

  const excludedObjects: THREE.Object3D[] = [];
  const hiddenExcludedObjects: THREE.Object3D[] = [];
  const hiddenPrevVisible: boolean[] = [];
  let excludedCacheDirty = true;

  const rawOverride = internals.overrideVisibility;
  const rawRestore = internals.restoreVisibility;
  const rawRender = pass.render;
  const origOverride = rawOverride.bind(pass);
  const origRestore = rawRestore.bind(pass);
  const origRender = rawRender.bind(pass);

  const rebuildExcludedCache = () => {
    excludedObjects.length = 0;
    pass.scene.traverse((obj) => {
      if (obj.userData && obj.userData.excludeFromGtao === true) {
        excludedObjects.push(obj);
      }
    });
    excludedCacheDirty = false;
  };

  const invalidateExcludedObjects = () => {
    excludedCacheDirty = true;
    excludedObjects.length = 0;
  };

  const sceneRef = pass.scene;
  let registrySet = sceneExcludedInvalidators.get(sceneRef);
  if (!registrySet) {
    registrySet = new Set();
    sceneExcludedInvalidators.set(sceneRef, registrySet);
  }
  registrySet.add(invalidateExcludedObjects);

  const restoreNonAo = () => {
    for (let i = 0; i < hiddenExcludedObjects.length; i++) {
      hiddenExcludedObjects[i].visible = hiddenPrevVisible[i];
    }
    hiddenExcludedObjects.length = 0;
    hiddenPrevVisible.length = 0;
  };

  const applyTargetsScissor = (rect: GtaoScissorRect) => {
    const targets = [internals.normalRenderTarget, internals.gtaoRenderTarget, internals.pdRenderTarget];
    for (const rt of targets) {
      rt.scissorTest = rect.active;
      if (rect.active) {
        rt.scissor.set(rect.x, rect.y, rect.width, rect.height);
      }
    }
  };

  const isDescendantOfScene = (obj: THREE.Object3D, scene: THREE.Scene): boolean => {
    for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) if (cur === scene) return true;
    return false;
  };

  pass.overrideVisibility = () => {
    if (excludedCacheDirty) rebuildExcludedCache();
    hiddenExcludedObjects.length = 0;
    hiddenPrevVisible.length = 0;
    origOverride();
    for (let i = 0; i < excludedObjects.length; i++) {
      const obj = excludedObjects[i];
      if (!isDescendantOfScene(obj, pass.scene)) { excludedCacheDirty = true; continue; }
      if (obj.visible) { hiddenExcludedObjects.push(obj); hiddenPrevVisible.push(true); obj.visible = false; }
    }
  };

  pass.restoreVisibility = () => {
    origRestore();
    restoreNonAo();
  };

  pass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
    try {
      origRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      if (hiddenExcludedObjects.length > 0) {
        try {
          origRestore();
        } catch {}
        restoreNonAo();
      }
    }
  };

  const updateProjection: GtaoScissorController['updateProjection'] = (
    camera,
    centerWorld,
    boundingRadiusWorld,
    renderer,
    enabled,
    marginPx = 28
  ) => {
    if (disposed) return lastRect;
    const rtW = Math.max(1, internals.normalRenderTarget.width);
    const rtH = Math.max(1, internals.normalRenderTarget.height);
    const resized = rtW !== lastRtW || rtH !== lastRtH;
    lastRtW = rtW;
    lastRtH = rtH;

    const nextRect: GtaoScissorRect = enabled
      ? computeProjectedGtaoScissor(camera, centerWorld, boundingRadiusWorld, rtW, rtH, marginPx)
      : { x: 0, y: 0, width: rtW, height: rtH, coverageRatio: 1, active: false };

    const rectChanged =
      resized ||
      nextRect.active !== lastRect.active ||
      nextRect.x !== lastRect.x ||
      nextRect.y !== lastRect.y ||
      nextRect.width !== lastRect.width ||
      nextRect.height !== lastRect.height;

    if (rectChanged) {
      needsNeutralClear = true;
    }

    if (needsNeutralClear && nextRect.active) {
      clearGtaoTargetsNeutral(renderer, internals);
      needsNeutralClear = false;
    }

    applyTargetsScissor(nextRect);
    lastRect = nextRect;
    return { ...lastRect };
  };

  return {
    isSupported: true,
    updateProjection,
    invalidateBounds: (renderer?: THREE.WebGLRenderer) => {
      needsNeutralClear = true;
      invalidateExcludedObjects();
      if (renderer && !disposed && lastRect.active) {
        clearGtaoTargetsNeutral(renderer, internals);
        needsNeutralClear = false;
      }
    },
    invalidateExcludedObjects,
    getLastRect: () => ({ ...lastRect }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const set = sceneExcludedInvalidators.get(sceneRef);
      if (set) {
        set.delete(invalidateExcludedObjects);
        if (set.size === 0) sceneExcludedInvalidators.delete(sceneRef);
      }
      applyTargetsScissor({ x: 0, y: 0, width: lastRtW, height: lastRtH, coverageRatio: 1, active: false });
      restoreNonAo();
      excludedObjects.length = 0;
      pass.overrideVisibility = rawOverride;
      pass.restoreVisibility = rawRestore;
      pass.render = rawRender;
    },
  };
}
