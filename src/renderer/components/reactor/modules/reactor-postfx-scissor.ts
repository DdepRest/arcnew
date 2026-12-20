import * as THREE from 'three';
import type { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import {
  clearGtaoTargetsNeutral,
  copyScissorRect,
  createGtaoScissorClearScratch,
  isRectContained,
} from './reactor-postfx-scissor-clear';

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
  ) => Readonly<GtaoScissorRect>;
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

function setFullFallback(out: GtaoScissorRect, safeW: number, safeH: number): GtaoScissorRect {
  out.x = 0; out.y = 0; out.width = safeW; out.height = safeH; out.coverageRatio = 1; out.active = false;
  return out;
}

function computeProjectedGtaoScissorInto(
  camera: THREE.PerspectiveCamera,
  centerWorld: THREE.Vector3,
  boundingRadiusWorld: number,
  rtWidth: number,
  rtHeight: number,
  marginPx: number,
  out: GtaoScissorRect
): GtaoScissorRect {
  const safeW = Math.max(1, Math.round(rtWidth));
  const safeH = Math.max(1, Math.round(rtHeight));
  if (!Number.isFinite(boundingRadiusWorld) || boundingRadiusWorld <= 0) {
    return setFullFallback(out, safeW, safeH);
  }
  camera.updateMatrixWorld();
  _projCenter.copy(centerWorld).project(camera);
  if (
    !Number.isFinite(_projCenter.x) || !Number.isFinite(_projCenter.y) ||
    !Number.isFinite(_projCenter.z) || _projCenter.z < -1 || _projCenter.z > 1
  ) {
    return setFullFallback(out, safeW, safeH);
  }
  _camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  _camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  _projEdgeX.copy(centerWorld).addScaledVector(_camRight, boundingRadiusWorld).project(camera);
  _projEdgeY.copy(centerWorld).addScaledVector(_camUp, boundingRadiusWorld).project(camera);
  const halfNdcX = Math.abs(_projEdgeX.x - _projCenter.x);
  const halfNdcY = Math.abs(_projEdgeY.y - _projCenter.y);
  if (!Number.isFinite(halfNdcX) || !Number.isFinite(halfNdcY) || halfNdcX <= 0 || halfNdcY <= 0) {
    return setFullFallback(out, safeW, safeH);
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
  if (width <= 0 || height <= 0) return setFullFallback(out, safeW, safeH);
  const coverageRatio = (width * height) / (safeW * safeH);
  if (!Number.isFinite(coverageRatio) || coverageRatio > 0.85) return setFullFallback(out, safeW, safeH);
  out.x = minX; out.y = minY; out.width = width; out.height = height; out.coverageRatio = coverageRatio; out.active = true;
  return out;
}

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
  return computeProjectedGtaoScissorInto(
    camera, centerWorld, boundingRadiusWorld, rtWidth, rtHeight, marginPx,
    { x: 0, y: 0, width: 0, height: 0, coverageRatio: 1, active: false }
  );
}

/**
 * Attaches a Three.js r174 GTAOPass scissor + non-AO mesh visibility controller.
 * - Tracks `forceFullClear` and `hasCleanActiveRect` explicitly to preserve the
 *   neutral-exterior invariant while avoiding redundant full-target clears.
 * - Non-AO visibility filtering (`userData.excludeFromGtao === true`) keeps the
 *   `isDescendantOfScene` membership check and restores visibility on throw.
 */
export function attachGtaoScissorController(pass: GTAOPass | null): GtaoScissorController {
  const internals = resolveGtaoR174Internals(pass);
  const lastRect: GtaoScissorRect = { x: 0, y: 0, width: 0, height: 0, coverageRatio: 1, active: false };
  const nextRect: GtaoScissorRect = { x: 0, y: 0, width: 0, height: 0, coverageRatio: 1, active: false };
  const outputRect: GtaoScissorRect = { x: 0, y: 0, width: 0, height: 0, coverageRatio: 1, active: false };
  let forceFullClear = true;
  let hasCleanActiveRect = false;
  let lastRtW = 0;
  let lastRtH = 0;
  let disposed = false;

  if (!pass || !internals) {
    return {
      isSupported: false,
      updateProjection: () => outputRect,
      invalidateBounds: () => {},
      invalidateExcludedObjects: () => {},
      getLastRect: () => ({ ...lastRect }),
      dispose: () => {},
    };
  }

  const clearScratch = createGtaoScissorClearScratch(internals);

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

  const applyTargetsScissor = (rect: Readonly<GtaoScissorRect>) => {
    const { targets } = clearScratch;
    targets[0] = internals.normalRenderTarget;
    targets[1] = internals.gtaoRenderTarget;
    targets[2] = internals.pdRenderTarget;
    for (let i = 0; i < 3; i++) {
      const rt = targets[i];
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
    if (disposed) return outputRect;
    const rtW = Math.max(1, internals.normalRenderTarget.width);
    const rtH = Math.max(1, internals.normalRenderTarget.height);
    const resized = rtW !== lastRtW || rtH !== lastRtH;
    lastRtW = rtW;
    lastRtH = rtH;

    if (resized) {
      forceFullClear = true;
      hasCleanActiveRect = false;
    }

    if (enabled) {
      computeProjectedGtaoScissorInto(camera, centerWorld, boundingRadiusWorld, rtW, rtH, marginPx, nextRect);
    } else {
      setFullFallback(nextRect, rtW, rtH);
    }

    if (!nextRect.active) {
      if (lastRect.active) {
        forceFullClear = true;
        hasCleanActiveRect = false;
      }
    } else {
      const canUsePartial =
        !forceFullClear && hasCleanActiveRect && lastRect.active && lastRect.width > 0 && lastRect.height > 0;
      if (!canUsePartial) {
        try {
          clearGtaoTargetsNeutral(renderer, internals, null, clearScratch);
        } catch (err) {
          forceFullClear = true;
          hasCleanActiveRect = false;
          throw err;
        }
        forceFullClear = false;
        hasCleanActiveRect = true;
      } else if (!isRectContained(lastRect, nextRect)) {
        try {
          clearGtaoTargetsNeutral(renderer, internals, lastRect, clearScratch);
        } catch (err) {
          forceFullClear = true;
          hasCleanActiveRect = false;
          throw err;
        }
      }
    }

    applyTargetsScissor(nextRect);
    copyScissorRect(lastRect, nextRect);
    copyScissorRect(outputRect, lastRect);
    return outputRect;
  };

  return {
    isSupported: true,
    updateProjection,
    invalidateBounds: (renderer?: THREE.WebGLRenderer) => {
      forceFullClear = true;
      hasCleanActiveRect = false;
      invalidateExcludedObjects();
      if (renderer && !disposed && lastRect.active) {
        clearGtaoTargetsNeutral(renderer, internals, null, clearScratch);
        forceFullClear = false;
        hasCleanActiveRect = true;
      }
    },
    invalidateExcludedObjects,
    getLastRect: () => ({ ...lastRect }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      forceFullClear = true;
      hasCleanActiveRect = false;
      const set = sceneExcludedInvalidators.get(sceneRef);
      if (set) {
        set.delete(invalidateExcludedObjects);
        if (set.size === 0) sceneExcludedInvalidators.delete(sceneRef);
      }
      applyTargetsScissor(setFullFallback(nextRect, lastRtW, lastRtH));
      restoreNonAo();
      excludedObjects.length = 0;
      pass.overrideVisibility = rawOverride;
      pass.restoreVisibility = rawRestore;
      pass.render = rawRender;
    },
  };
}
