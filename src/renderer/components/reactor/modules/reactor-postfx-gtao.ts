import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import {
  areGtaoFuseTargetsCompatible,
  buildDepthlessTargetOptions,
  collectExtraDisposableMaterials,
  createFusedMsaaGtaoBlendMaterial,
  isDisposable,
  isMaterialWithUniforms,
  isNoBlendingMaterial,
  isRecord,
  isRenderTargetLike,
  isUniformLike,
  isValidReplacementTarget,
  restorePassStockFallback,
  safeDisposeResource,
  setReflectOrThrow,
  type DisposableResource,
  type MaterialWithUniforms,
  type RenderTargetLike,
  type UniformLike,
} from './reactor-postfx-gtao-blend';
import {
  patchGtaoBlendMaterialForNaNSafety,
  patchGtaoMaterialForNaNSafety,
  patchPdMaterialForNaNSafety,
} from './reactor-postfx-nan-guard';

export type ArcGtaoAdapterMode = 'in-place' | 'fallback-default';

export interface ArcGtaoAdapterResult {
  readonly isSupported: boolean;
  readonly mode: ArcGtaoAdapterMode;
  dispose: () => void;
}

type GtaoRenderPassFn = (
  renderer: THREE.WebGLRenderer,
  passMaterial: THREE.Material,
  renderTarget: THREE.WebGLRenderTarget | null,
  clearColor?: THREE.ColorRepresentation,
  clearAlpha?: number
) => void;

type GtaoRenderFn = (
  renderer: THREE.WebGLRenderer,
  writeBuffer: THREE.WebGLRenderTarget,
  readBuffer: THREE.WebGLRenderTarget,
  deltaTime?: number,
  maskActive?: boolean
) => void;

interface GtaoAdapterInternals {
  normalRenderTarget: RenderTargetLike;
  gtaoRenderTarget: RenderTargetLike;
  pdRenderTarget: RenderTargetLike;
  gtaoMaterial: DisposableResource;
  pdMaterial: MaterialWithUniforms;
  blendMaterial: MaterialWithUniforms;
  copyMaterial: object;
  renderPass: GtaoRenderPassFn;
  render: GtaoRenderFn;
  pdDiffuseUniform: UniformLike;
  blendIntensityUniform: UniformLike;
  blendDiffuseUniform: UniformLike;
}

export interface ArcGtaoAdapterOptions {
  /** Optional render-target factory hook for unit tests; defaults to THREE.WebGLRenderTarget. */
  createRenderTarget?: (
    width: number,
    height: number,
    options: THREE.RenderTargetOptions
  ) => THREE.WebGLRenderTarget;
  /** ARC-116B: Atomic pair — consumes deferred MSAA scene target once (must be paired with flush). */
  consumeDeferredSceneTarget?: () => THREE.WebGLRenderTarget | null;
  /** ARC-116B: Flushes a deferred MSAA scene target to readBuffer using the shared copy helper. */
  flushDeferredSceneTarget?: (
    renderer: THREE.WebGLRenderer,
    sourceTarget: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ) => void;
  /** Optional factory hook for unit tests; defaults to createFusedMsaaGtaoBlendMaterial. */
  createFusedBlendMaterial?: () => THREE.ShaderMaterial;
}

function resolveGtaoAdapterInternals(pass: object): GtaoAdapterInternals | null {
  const normalRt = Reflect.get(pass, 'normalRenderTarget');
  const gtaoRt = Reflect.get(pass, 'gtaoRenderTarget');
  const pdRt = Reflect.get(pass, 'pdRenderTarget');
  const gtaoMat = Reflect.get(pass, 'gtaoMaterial');
  const pdMat = Reflect.get(pass, 'pdMaterial');
  const blendMat = Reflect.get(pass, 'blendMaterial');
  const copyMat = Reflect.get(pass, 'copyMaterial');
  const renderPass = Reflect.get(pass, 'renderPass');
  const render = Reflect.get(pass, 'render');

  if (
    !isRenderTargetLike(normalRt) ||
    !isRenderTargetLike(gtaoRt) ||
    !isRenderTargetLike(pdRt) ||
    !isDisposable(gtaoMat) ||
    !isMaterialWithUniforms(pdMat) ||
    !isMaterialWithUniforms(blendMat) ||
    !isRecord(copyMat) ||
    typeof renderPass !== 'function' ||
    typeof render !== 'function'
  ) {
    return null;
  }

  const pdDiffuseUniform = pdMat.uniforms.tDiffuse;
  const blendIntensityUniform = blendMat.uniforms.intensity;
  const blendDiffuseUniform = blendMat.uniforms.tDiffuse;
  if (!isUniformLike(pdDiffuseUniform) || !isUniformLike(blendIntensityUniform) || !isUniformLike(blendDiffuseUniform)) {
    return null;
  }
  return {
    normalRenderTarget: normalRt, gtaoRenderTarget: gtaoRt, pdRenderTarget: pdRt,
    gtaoMaterial: gtaoMat, pdMaterial: pdMat, blendMaterial: blendMat, copyMaterial: copyMat,
    renderPass: renderPass as GtaoRenderPassFn, render: render as GtaoRenderFn,
    pdDiffuseUniform, blendIntensityUniform, blendDiffuseUniform,
  };
}

/**
 * ARC-111 / ARC-116A / ARC-116B Three.js r174 GTAOPass adapter:
 * - Duty A (always active, including fallback): owns one-time disposal of `gtaoMaterial`
 *   and `blendMaterial`, which stock r174 `GTAOPass.dispose()` omits.
 * - Duty B (when r174 internals validate and transaction succeeds): replaces `gtaoRenderTarget`
 *   and `pdRenderTarget` with depthless HalfFloat targets, suppresses the two redundant
 *   intermediate NoBlending clears (ARC-116A), and blends AO in-place onto `readBuffer`
 *   (`needsSwap = false`) — fusing the deferred MSAA scene copy when compatible (ARC-116B).
 */
export function attachArcGtaoAdapter(
  pass: GTAOPass | null | undefined,
  options?: ArcGtaoAdapterOptions
): ArcGtaoAdapterResult {
  if (!pass || typeof pass !== 'object') {
    return { isSupported: false, mode: 'fallback-default', dispose: () => {} };
  }

  const target: object = pass;
  const extraMaterials = collectExtraDisposableMaterials(target);
  let disposed = false;

  const disposeExtraMaterialsOnce = () => {
    for (let i = 0; i < extraMaterials.length; i++) {
      safeDisposeResource(extraMaterials[i], 'extra material');
    }
    extraMaterials.length = 0;
  };

  const makeFallbackResult = (): ArcGtaoAdapterResult => ({
    isSupported: false,
    mode: 'fallback-default',
    dispose: () => {
      if (disposed) return;
      disposed = true;
      disposeExtraMaterialsOnce();
    },
  });

  const internals = resolveGtaoAdapterInternals(target);
  if (!internals) {
    restorePassStockFallback(pass);
    return makeFallbackResult();
  }

  // ARC-NAN-GUARD: harden Three.js r174 GTAO / PoissonDenoise / stock Blend shaders
  // against HalfFloat NaN generation and stale `discard;` pixels under suppressed clears.
  patchGtaoMaterialForNaNSafety(internals.gtaoMaterial);
  patchPdMaterialForNaNSafety(internals.pdMaterial);
  patchGtaoBlendMaterialForNaNSafety(internals.blendMaterial);

  const createRt =
    options?.createRenderTarget ??
    ((w: number, h: number, opts: THREE.RenderTargetOptions) => new THREE.WebGLRenderTarget(w, h, opts));
  const createFusedMat = options?.createFusedBlendMaterial ?? createFusedMsaaGtaoBlendMaterial;
  const canConsumeDeferred =
    typeof options?.consumeDeferredSceneTarget === 'function' &&
    typeof options?.flushDeferredSceneTarget === 'function';

  // PHASE 1: Prepare both replacement targets and commit fields atomically.
  const origGtaoRt = internals.gtaoRenderTarget;
  const origPdRt = internals.pdRenderTarget;
  const origPdDiffuseTex = internals.pdDiffuseUniform.value;
  const origPdBlending = internals.pdMaterial.blending;
  const origRender = internals.render;
  const origRenderPass = internals.renderPass;
  let suppressIntermediateClears = false;
  let fusedBlendMaterial: THREE.ShaderMaterial | null = null;
  let fusedMaterialFailed = false;

  const ensureFusedBlendMaterial = (): THREE.ShaderMaterial | null => {
    if (fusedBlendMaterial) return fusedBlendMaterial;
    if (fusedMaterialFailed || disposed) return null;
    try {
      const mat = createFusedMat();
      if (!isMaterialWithUniforms(mat) || !mat.uniforms.tScene || !mat.uniforms.tDiffuse || !mat.uniforms.intensity) {
        safeDisposeResource(mat, 'invalid fused blend material');
        fusedMaterialFailed = true;
        return null;
      }
      fusedBlendMaterial = mat;
      return mat;
    } catch (err) {
      fusedMaterialFailed = true;
      console.warn('[ArcGtaoAdapter] Fused MSAA+GTAO blend material unavailable, using stock blend:', err);
      return null;
    }
  };

  const wrappedRenderPass: GtaoRenderPassFn = (renderer, passMaterial, renderTarget, clearColor, clearAlpha) => {
    if (suppressIntermediateClears) {
      const gtaoRt = Reflect.get(target, 'gtaoRenderTarget');
      const pdRt = Reflect.get(target, 'pdRenderTarget');
      const gtaoMat = Reflect.get(target, 'gtaoMaterial');
      const pdMat = Reflect.get(target, 'pdMaterial');
      const isMatch =
        (renderTarget === gtaoRt && passMaterial === gtaoMat) ||
        (renderTarget === pdRt && passMaterial === pdMat);
      if (isMatch && isNoBlendingMaterial(gtaoMat) && isNoBlendingMaterial(pdMat)) {
        origRenderPass.call(pass, renderer, passMaterial, renderTarget, undefined, undefined);
        return;
      }
    }
    origRenderPass.call(pass, renderer, passMaterial, renderTarget, clearColor, clearAlpha);
  };

  let nextGtaoRt: THREE.WebGLRenderTarget | null = null;
  let nextPdRt: THREE.WebGLRenderTarget | null = null;
  let committed = false;

  try {
    const gtaoW = Math.max(1, Math.round(origGtaoRt.width));
    const gtaoH = Math.max(1, Math.round(origGtaoRt.height));
    const pdW = Math.max(1, Math.round(origPdRt.width));
    const pdH = Math.max(1, Math.round(origPdRt.height));
    nextGtaoRt = createRt(gtaoW, gtaoH, buildDepthlessTargetOptions(origGtaoRt));
    nextPdRt = createRt(pdW, pdH, buildDepthlessTargetOptions(origPdRt));
    if (!isValidReplacementTarget(nextGtaoRt) || !isValidReplacementTarget(nextPdRt)) {
      throw new Error('[ArcGtaoAdapter] Replacement render target failed validation');
    }
    if (origGtaoRt.texture.name) nextGtaoRt.texture.name = origGtaoRt.texture.name;
    if (origPdRt.texture.name) nextPdRt.texture.name = origPdRt.texture.name;
    setReflectOrThrow(target, 'gtaoRenderTarget', nextGtaoRt);
    setReflectOrThrow(target, 'pdRenderTarget', nextPdRt);
    internals.pdDiffuseUniform.value = nextGtaoRt.texture;
    internals.pdMaterial.blending = THREE.NoBlending;
    setReflectOrThrow(target, 'renderPass', wrappedRenderPass);
    committed = true;
  } catch (err) {
    if (!committed) {
      try { Reflect.set(target, 'gtaoRenderTarget', origGtaoRt); } catch {}
      try { Reflect.set(target, 'pdRenderTarget', origPdRt); } catch {}
      try { internals.pdDiffuseUniform.value = origPdDiffuseTex; } catch {}
      try { internals.pdMaterial.blending = origPdBlending; } catch {}
      try { Reflect.set(target, 'renderPass', origRenderPass); } catch {}
      safeDisposeResource(nextGtaoRt, 'replacement gtaoRenderTarget');
      safeDisposeResource(nextPdRt, 'replacement pdRenderTarget');
      restorePassStockFallback(pass);
      console.warn('[ArcGtaoAdapter] Falling back to stock GTAOPass:', err);
      return makeFallbackResult();
    }
  }

  // PHASE 2: Dispose original targets independently; failures never roll back active adapter.
  safeDisposeResource(origGtaoRt, 'original gtaoRenderTarget');
  safeDisposeResource(origPdRt, 'original pdRenderTarget');

  const initialOutput = pass.output;
  const initialNeedsSwap = pass.needsSwap;
  const savedClearColor = new THREE.Color();

  const wrappedRender: GtaoRenderFn = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
    const prevOutput = pass.output;
    const prevRenderTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(savedClearColor);
    const savedClearAlpha = renderer.getClearAlpha();
    const deferredScene = canConsumeDeferred ? (options!.consumeDeferredSceneTarget!() ?? null) : null;

    const shouldDelegateStock = prevOutput !== GTAOPass.OUTPUT.Default || pass.renderToScreen === true;
    if (shouldDelegateStock) {
      pass.needsSwap = true;
      pass.output = prevOutput;
      try {
        if (deferredScene) {
          options!.flushDeferredSceneTarget!(renderer, deferredScene, readBuffer);
        }
        origRender.call(pass, renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      } finally {
        pass.output = prevOutput;
        renderer.setRenderTarget(prevRenderTarget);
        renderer.autoClear = prevAutoClear;
        renderer.setClearColor(savedClearColor, savedClearAlpha);
      }
      return;
    }

    // In-place path: strictly offscreen Default output -> readBuffer with needsSwap = false.
    pass.needsSwap = false;
    suppressIntermediateClears = true;
    try {
      pass.output = GTAOPass.OUTPUT.Off;
      origRender.call(pass, renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      suppressIntermediateClears = false;
      const currentPdRt = Reflect.get(target, 'pdRenderTarget');
      if (!isRenderTargetLike(currentPdRt)) {
        throw new Error('[ArcGtaoAdapter] Active pdRenderTarget is unavailable for AO blend');
      }

      if (deferredScene) {
        const compatible = areGtaoFuseTargetsCompatible(deferredScene, readBuffer);
        const fusedMat = compatible ? ensureFusedBlendMaterial() : null;
        if (compatible && fusedMat) {
          fusedMat.uniforms.tScene.value = deferredScene.texture;
          fusedMat.uniforms.tDiffuse.value = currentPdRt.texture;
          fusedMat.uniforms.intensity.value = pass.blendIntensity;
          origRenderPass.call(pass, renderer, fusedMat, readBuffer);
          return;
        }
        options!.flushDeferredSceneTarget!(renderer, deferredScene, readBuffer);
      }

      internals.blendIntensityUniform.value = pass.blendIntensity;
      internals.blendDiffuseUniform.value = currentPdRt.texture;
      origRenderPass.call(pass, renderer, internals.blendMaterial as unknown as THREE.Material, readBuffer);
    } finally {
      suppressIntermediateClears = false;
      pass.output = prevOutput;
      renderer.setRenderTarget(prevRenderTarget);
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(savedClearColor, savedClearAlpha);
    }
  };

  pass.render = wrappedRender as typeof pass.render;
  if (pass.output === GTAOPass.OUTPUT.Default && !pass.renderToScreen) pass.needsSwap = false;

  return {
    isSupported: true,
    mode: 'in-place',
    dispose: () => {
      if (disposed) return;
      disposed = true;
      suppressIntermediateClears = false;
      try { Reflect.set(target, 'renderPass', origRenderPass); } catch {}
      try { pass.render = origRender as typeof pass.render; } catch {}
      try { pass.output = initialOutput; } catch {}
      try { pass.needsSwap = initialNeedsSwap; } catch {}
      safeDisposeResource(fusedBlendMaterial, 'fused blend material');
      fusedBlendMaterial = null;
      disposeExtraMaterialsOnce();
    },
  };
}
