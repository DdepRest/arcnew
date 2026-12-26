import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ARC_GLSL_FINITE_HELPERS } from './reactor-postfx-nan-guard';

export interface DisposableResource {
  dispose: () => void;
}

export interface UniformLike {
  value: unknown;
}

export interface MaterialWithUniforms extends DisposableResource {
  blending: THREE.Blending;
  uniforms: Record<string, UniformLike | undefined>;
}

export interface RenderTargetLike extends DisposableResource {
  width: number;
  height: number;
  depthBuffer: boolean;
  stencilBuffer: boolean;
  texture: THREE.Texture;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isDisposable(value: unknown): value is DisposableResource {
  return isRecord(value) && typeof value.dispose === 'function';
}

export function isUniformLike(value: unknown): value is UniformLike {
  return isRecord(value) && 'value' in value;
}

export function isValidTexture(value: unknown): value is THREE.Texture {
  return isRecord(value) && (value instanceof THREE.Texture || 'minFilter' in value);
}

export function isRenderTargetLike(value: unknown): value is RenderTargetLike {
  return (
    isRecord(value) &&
    typeof value.width === 'number' &&
    typeof value.height === 'number' &&
    typeof value.depthBuffer === 'boolean' &&
    typeof value.stencilBuffer === 'boolean' &&
    typeof value.dispose === 'function' &&
    isValidTexture(value.texture)
  );
}

export function isMaterialWithUniforms(value: unknown): value is MaterialWithUniforms {
  return (
    isDisposable(value) &&
    typeof (value as { blending?: unknown }).blending === 'number' &&
    isRecord((value as { uniforms?: unknown }).uniforms)
  );
}

export function isNoBlendingMaterial(value: unknown): boolean {
  return isRecord(value) && (value as { blending?: unknown }).blending === THREE.NoBlending;
}

export function collectExtraDisposableMaterials(pass: object): DisposableResource[] {
  const result: DisposableResource[] = [];
  for (const key of ['gtaoMaterial', 'blendMaterial'] as const) {
    const candidate = Reflect.get(pass, key);
    if (isDisposable(candidate) && !result.includes(candidate)) {
      result.push(candidate);
    }
  }
  return result;
}

export function buildDepthlessTargetOptions(source: RenderTargetLike): THREE.RenderTargetOptions {
  const tex = source.texture;
  const options: THREE.RenderTargetOptions = {
    type: THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  };
  if (typeof tex.format === 'number') options.format = tex.format as THREE.PixelFormat;
  if (typeof tex.minFilter === 'number') options.minFilter = tex.minFilter as THREE.MinificationTextureFilter;
  if (typeof tex.magFilter === 'number') options.magFilter = tex.magFilter as THREE.MagnificationTextureFilter;
  if (typeof tex.wrapS === 'number') options.wrapS = tex.wrapS as THREE.Wrapping;
  if (typeof tex.wrapT === 'number') options.wrapT = tex.wrapT as THREE.Wrapping;
  if (typeof tex.colorSpace === 'string') options.colorSpace = tex.colorSpace;
  return options;
}

export function isValidReplacementTarget(value: unknown): value is THREE.WebGLRenderTarget {
  return (
    isRenderTargetLike(value) &&
    value.width > 0 &&
    value.height > 0 &&
    value.texture.type === THREE.HalfFloatType &&
    value.depthBuffer === false &&
    value.stencilBuffer === false
  );
}

export function setReflectOrThrow(target: object, key: string, value: unknown): void {
  if (!Reflect.set(target, key, value)) {
    throw new Error(`[ArcGtaoAdapter] Failed to assign property "${key}"`);
  }
}

export function safeDisposeResource(resource: DisposableResource | null | undefined, label: string): void {
  if (!resource) return;
  try {
    resource.dispose();
  } catch (err) {
    console.warn(`[ArcGtaoAdapter] Failed to dispose ${label}:`, err);
  }
}

export function restorePassStockFallback(pass: GTAOPass): void {
  try {
    pass.output = GTAOPass.OUTPUT.Default;
  } catch {}
  try {
    pass.needsSwap = true;
  } catch {}
}

/**
 * ARC-116B: Creates a fused NoBlending shader combining the resolved MSAA scene copy
 * and stock Three.js r174 GTAOBlendShader + CustomBlending multiply in one linear-HDR pass:
 *   RGB_out = RGB_scene * mix(1.0, RGB_AO, intensity)
 *   A_out   = A_scene * A_AO
 */
export function createFusedMsaaGtaoBlendMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'ArcFusedMsaaGtaoBlendShader',
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
    uniforms: {
      tScene: { value: null },
      tDiffuse: { value: null },
      intensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tScene;
      uniform sampler2D tDiffuse;
      uniform float intensity;
      varying vec2 vUv;
      ${ARC_GLSL_FINITE_HELPERS}
      void main() {
        vec4 sceneTexel = texture2D(tScene, vUv);
        vec4 aoTexel = texture2D(tDiffuse, vUv);
        sceneTexel.rgb = arcSanitizeVec3(sceneTexel.rgb, vec3(0.0));
        sceneTexel.a = clamp(arcSanitizeFloat(sceneTexel.a, 1.0), 0.0, 1.0);
        aoTexel.rgb = clamp(arcSanitizeVec3(aoTexel.rgb, vec3(1.0)), 0.0, 1.0);
        aoTexel.a = clamp(arcSanitizeFloat(aoTexel.a, 1.0), 0.0, 1.0);
        vec3 aoFactor = mix(vec3(1.0), aoTexel.rgb, intensity);
        aoFactor = clamp(arcSanitizeVec3(aoFactor, vec3(1.0)), 0.0, 1.0);
        gl_FragColor = vec4(sceneTexel.rgb * aoFactor, sceneTexel.a * aoTexel.a);
      }
    `,
  });
}

/**
 * Verifies that the deferred resolved scene target and destination readBuffer
 * are compatible before executing the fused NoBlending blend pass.
 */
export function areGtaoFuseTargetsCompatible(
  sourceTarget: RenderTargetLike | null | undefined,
  readBuffer: RenderTargetLike | null | undefined
): boolean {
  if (!isRenderTargetLike(sourceTarget) || !isRenderTargetLike(readBuffer)) {
    return false;
  }
  if (sourceTarget.width <= 0 || sourceTarget.height <= 0) {
    return false;
  }
  if (sourceTarget.width !== readBuffer.width || sourceTarget.height !== readBuffer.height) {
    return false;
  }
  const srcTex = sourceTarget.texture;
  const dstTex = readBuffer.texture;
  return (
    srcTex.type === dstTex.type &&
    srcTex.format === dstTex.format &&
    srcTex.colorSpace === dstTex.colorSpace
  );
}

export interface ShouldDeferMsaaCopyParams {
  composerPasses: ReadonlyArray<{ enabled?: boolean } | null | undefined>;
  composerRenderToScreen?: boolean;
  msaaPass: { getSceneTargetSamples: () => number } | null | undefined;
  gtaoPass: { enabled?: boolean; output?: number } | null | undefined;
  gtaoAdapter: { mode: string } | null | undefined;
  hasDeferredCallbacks: boolean;
}

/**
 * Pure integration predicate deciding whether ArcMsaaScenePass may defer its CopyShader blit
 * to the immediately following in-place GTAOPass.
 *
 * Does NOT trust `gtaoPass.renderToScreen` (which EffectComposer only updates immediately before
 * invoking that pass). Instead derives whether GTAO would become the last enabled screen pass
 * directly from `composerPasses` and `composerRenderToScreen`.
 */
export function shouldDeferMsaaCopyToGtao(params: ShouldDeferMsaaCopyParams): boolean {
  const { composerPasses, composerRenderToScreen = true, msaaPass, gtaoPass, gtaoAdapter, hasDeferredCallbacks } = params;
  if (!hasDeferredCallbacks) return false;
  if (!msaaPass || msaaPass.getSceneTargetSamples() <= 0) return false;
  if (!gtaoPass || gtaoPass.enabled !== true) return false;
  if (!gtaoAdapter || gtaoAdapter.mode !== 'in-place') return false;
  if (gtaoPass.output !== GTAOPass.OUTPUT.Default) return false;

  const msaaIdx = composerPasses.indexOf(msaaPass as unknown as { enabled?: boolean });
  const gtaoIdx = composerPasses.indexOf(gtaoPass as unknown as { enabled?: boolean });
  if (msaaIdx < 0 || gtaoIdx <= msaaIdx) return false;

  for (let i = msaaIdx + 1; i < gtaoIdx; i++) {
    const between = composerPasses[i];
    if (between && between.enabled !== false) {
      return false;
    }
  }

  if (composerRenderToScreen) {
    let hasEnabledPassAfterGtao = false;
    for (let i = gtaoIdx + 1; i < composerPasses.length; i++) {
      const after = composerPasses[i];
      if (after && after.enabled !== false) {
        hasEnabledPassAfterGtao = true;
        break;
      }
    }
    if (!hasEnabledPassAfterGtao) {
      return false;
    }
  }

  return true;
}
