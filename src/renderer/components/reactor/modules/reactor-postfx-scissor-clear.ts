import * as THREE from 'three';

export interface ScissorRectLike {
  x: number;
  y: number;
  width: number;
  height: number;
  coverageRatio: number;
  active: boolean;
}

export interface GtaoScissorClearTargets {
  normalRenderTarget: THREE.WebGLRenderTarget;
  gtaoRenderTarget: THREE.WebGLRenderTarget;
  pdRenderTarget: THREE.WebGLRenderTarget;
}

export interface GtaoScissorClearScratch {
  readonly targets: [
    THREE.WebGLRenderTarget,
    THREE.WebGLRenderTarget,
    THREE.WebGLRenderTarget,
  ];
  readonly savedScissorTests: [boolean, boolean, boolean];
  readonly savedScissors: [THREE.Vector4, THREE.Vector4, THREE.Vector4];
  readonly savedClearColor: THREE.Color;
}

export function createGtaoScissorClearScratch(
  internals: GtaoScissorClearTargets
): GtaoScissorClearScratch {
  return {
    targets: [
      internals.normalRenderTarget,
      internals.gtaoRenderTarget,
      internals.pdRenderTarget,
    ],
    savedScissorTests: [false, false, false],
    savedScissors: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()],
    savedClearColor: new THREE.Color(),
  };
}

export function copyScissorRect(target: ScissorRectLike, source: Readonly<ScissorRectLike>): void {
  target.x = source.x;
  target.y = source.y;
  target.width = source.width;
  target.height = source.height;
  target.coverageRatio = source.coverageRatio;
  target.active = source.active;
}

/**
 * Returns true when `inner` lies completely inside `outer` (inclusive edges).
 * Callers must separately verify that the exterior of `inner` is already neutral.
 */
export function isRectContained(
  inner: Readonly<ScissorRectLike>,
  outer: Readonly<ScissorRectLike>
): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * Clears all three GTAO render targets to neutral values (`0x7777ff` + depth 1.0
 * on normalRenderTarget; `0xffffff` color-only on gtaoRenderTarget and pdRenderTarget).
 *
 * When `scissorRect` is null, clears the full targets (`scissorTest = false`).
 * When `scissorRect` is provided, clears strictly that rectangle (`scissorTest = true`).
 * Always saves and restores scissor, scissorTest, clearColor, clearAlpha, autoClear,
 * and active renderTarget in `finally`.
 */
export function clearGtaoTargetsNeutral(
  renderer: THREE.WebGLRenderer,
  internals: GtaoScissorClearTargets,
  scissorRect: Readonly<ScissorRectLike> | null,
  scratch: GtaoScissorClearScratch
): void {
  const { targets, savedScissorTests, savedScissors, savedClearColor } = scratch;
  targets[0] = internals.normalRenderTarget;
  targets[1] = internals.gtaoRenderTarget;
  targets[2] = internals.pdRenderTarget;

  for (let i = 0; i < 3; i++) {
    savedScissorTests[i] = targets[i].scissorTest;
    savedScissors[i].copy(targets[i].scissor);
  }
  const oldAutoClear = renderer.autoClear;
  const oldRenderTarget = renderer.getRenderTarget();
  renderer.getClearColor(savedClearColor);
  const oldClearAlpha = renderer.getClearAlpha();

  renderer.autoClear = false;
  try {
    if (scissorRect === null) {
      for (let i = 0; i < 3; i++) targets[i].scissorTest = false;
    } else {
      for (let i = 0; i < 3; i++) {
        targets[i].scissorTest = true;
        targets[i].scissor.set(
          scissorRect.x,
          scissorRect.y,
          scissorRect.width,
          scissorRect.height
        );
      }
    }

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
    for (let i = 0; i < 3; i++) {
      targets[i].scissor.copy(savedScissors[i]);
      targets[i].scissorTest = savedScissorTests[i];
    }
    renderer.setClearColor(savedClearColor, oldClearAlpha);
    renderer.autoClear = oldAutoClear;
    renderer.setRenderTarget(oldRenderTarget);
  }
}
