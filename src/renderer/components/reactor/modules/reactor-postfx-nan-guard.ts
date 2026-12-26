/**
 * ARC-NAN-GUARD: WebGL1/WebGL2-safe GLSL ES finite sanitization helpers and
 * surgical runtime patchers for Three.js r174 GTAOPass / Bloom / Output shaders.
 *
 * Root cause prevented:
 * - Three.js r174 GTAOShader.js executes unguarded `normalize(viewDelta)`,
 *   `normalize(cross(...))`, `sqrt(1. - cosHorizons^2)`, `acos(cosHorizons)`,
 *   `pow(0.0, scale)`, and `if (depth >= 1.0) discard;` into HalfFloat targets.
 * - A single NaN/Inf pixel blended into HalfFloat `readBuffer` expands across
 *   the 5-mip separable Gaussian bloom pyramid into an isotropic black rectangle
 *   covering the Reactor while DOM overlays remain intact above it.
 *
 * All comparisons avoid GLSL ES 3.0-only `isnan()`/`isinf()` so shaders compile
 * identically on WebGL1 (GLSL ES 1.00) and WebGL2 (GLSL ES 3.00).
 */

export const ARC_NAN_GUARD_MARKER = '/* ARC_NAN_GUARD_V1 */';

/** HalfFloat-safe finite ceiling (< 65504.0 IEEE-754 fp16 max). */
export const ARC_HALF_FLOAT_SAFE_MAX = '65000.0';

/** Conservative linear-HDR bloom input ceiling (lossless for real scene glow). */
export const ARC_BLOOM_INPUT_MAX = '1024.0';

/** Core WebGL1/WebGL2-safe non-negative finite & safe-math GLSL helpers. */
export const ARC_GLSL_FINITE_HELPERS = /* glsl */ `
${ARC_NAN_GUARD_MARKER}
float arcSanitizeFloat(float v, float fallback) {
  return (v >= 0.0 && v <= ${ARC_HALF_FLOAT_SAFE_MAX}) ? v : fallback;
}
float arcSanitizeSigned(float v, float fallback) {
  return (v >= -${ARC_HALF_FLOAT_SAFE_MAX} && v <= ${ARC_HALF_FLOAT_SAFE_MAX}) ? v : fallback;
}
vec3 arcSanitizeVec3(vec3 v, vec3 fallback) {
  return vec3(
    arcSanitizeFloat(v.r, fallback.r),
    arcSanitizeFloat(v.g, fallback.g),
    arcSanitizeFloat(v.b, fallback.b)
  );
}
vec3 arcSanitizeVec3Max(vec3 v, float maxVal, vec3 fallback) {
  return vec3(
    (v.r >= 0.0 && v.r <= maxVal) ? v.r : fallback.r,
    (v.g >= 0.0 && v.g <= maxVal) ? v.g : fallback.g,
    (v.b >= 0.0 && v.b <= maxVal) ? v.b : fallback.b
  );
}
vec3 arcSafeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  return (lenSq > 1e-8 && lenSq < 1e20) ? (v * inversesqrt(lenSq)) : fallback;
}
float arcSafePow(float base, float exponent) {
  return (base > 1e-6 && base <= ${ARC_HALF_FLOAT_SAFE_MAX}) ? pow(base, exponent) : 0.0;
}
`;

export interface PatchableShaderMaterial {
  fragmentShader?: string;
  needsUpdate?: boolean;
}

function isPatchableShaderMaterial(value: unknown): value is PatchableShaderMaterial {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PatchableShaderMaterial).fragmentShader === 'string' &&
    ((value as PatchableShaderMaterial).fragmentShader?.length ?? 0) > 0
  );
}

function injectHelpersAfterPacking(src: string): string {
  if (src.includes('#include <packing>')) {
    return src.replace('#include <packing>', `#include <packing>\n${ARC_GLSL_FINITE_HELPERS}`);
  }
  return `${ARC_GLSL_FINITE_HELPERS}\n${src}`;
}

/**
 * Pure transformer for Three.js r174 `GTAOShader.fragmentShader`.
 * Eliminates `NaN` generation (degenerate normalize, un-clamped acos/sqrt, pow(0.0, scale))
 * and replaces `discard;` with neutral white `vec4(1.0)` so suppressed clears never leak
 * stale/uninitialized HalfFloat pixels inside the scissor region.
 */
export function patchGtaoFragmentShader(source: string): string {
  if (!source || source.includes(ARC_NAN_GUARD_MARKER)) return source;

  let out = injectHelpersAfterPacking(source);

  out = out.replace(
    'return viewSpacePosition.xyz / viewSpacePosition.w;',
    'return (abs(viewSpacePosition.w) > 1e-6) ? (viewSpacePosition.xyz / viewSpacePosition.w) : vec3(0.0, 0.0, -1.0);'
  );
  out = out.replace(
    'return normalize(cross(dpdx, dpdy));',
    'return arcSafeNormalize(cross(dpdx, dpdy), vec3(0.0, 0.0, 1.0));'
  );
  out = out.replace(
    'return normalize(textureLod(tNormal, uv, 0.).rgb);',
    'return arcSafeNormalize(textureLod(tNormal, uv, 0.).rgb, vec3(0.0, 0.0, 1.0));'
  );
  out = out.replace(
    /if\s*\(\s*depth\s*>=\s*1\.0\s*\)\s*\{\s*discard;\s*return;\s*\}/,
    'if (depth >= 1.0) {\n\t\t\t\tgl_FragColor = vec4(1.0);\n\t\t\t\treturn;\n\t\t\t}'
  );
  out = out.replace(
    /if\s*\(\s*boxDistance\s*>\s*radiusToUse\s*\)\s*\{\s*discard;\s*return;\s*\}/,
    'if (boxDistance > radiusToUse) {\n\t\t\t\t\tgl_FragColor = vec4(1.0);\n\t\t\t\t\treturn;\n\t\t\t\t}'
  );
  out = out.replace(
    'vec3 tangent = normalize(vec3(randomVec.xy, 0.));',
    'vec3 tangent = arcSafeNormalize(vec3(randomVec.xy, 0.), vec3(1.0, 0.0, 0.0));'
  );
  out = out.replace(
    'sampleDir.xyz = normalize(kernelMatrix * sampleDir.xyz);',
    'sampleDir.xyz = arcSafeNormalize(kernelMatrix * sampleDir.xyz, vec3(1.0, 0.0, 0.0));'
  );
  out = out.replace(
    'vec3 viewDir = normalize(-viewPos.xyz);',
    'vec3 viewDir = arcSafeNormalize(-viewPos.xyz, vec3(0.0, 0.0, 1.0));'
  );
  out = out.replace(
    'vec3 sliceBitangent = normalize(cross(sampleDir.xyz, viewDir));',
    'vec3 sliceBitangent = arcSafeNormalize(cross(sampleDir.xyz, viewDir), vec3(0.0, 1.0, 0.0));'
  );
  out = out.replace(
    'vec3 normalInSlice = normalize(viewNormal - sliceBitangent * dot(viewNormal, sliceBitangent));',
    'vec3 normalInSlice = arcSafeNormalize(viewNormal - sliceBitangent * dot(viewNormal, sliceBitangent), viewDir);'
  );
  out = out.replace(
    /float sampleCosHorizon = dot\(viewDir, normalize\(viewDelta\)\);/g,
    'float sampleCosHorizon = dot(viewDir, arcSafeNormalize(viewDelta, -viewDir));'
  );
  out = out.replace(
    'vec2 sinHorizons = sqrt(1. - cosHorizons * cosHorizons);',
    'cosHorizons = clamp(vec2(arcSanitizeSigned(cosHorizons.x, -1.0), arcSanitizeSigned(cosHorizons.y, -1.0)), -1.0, 1.0);\n\t\t\t\tvec2 sinHorizons = sqrt(max(vec2(0.0), 1.0 - cosHorizons * cosHorizons));'
  );
  out = out.replace(
    'ao = clamp(ao / float(DIRECTIONS), 0., 1.);',
    'ao = clamp(arcSanitizeFloat(ao / float(DIRECTIONS), 1.0), 0.0, 1.0);'
  );
  out = out.replace(
    'ao = pow(ao, scale);',
    'ao = clamp(arcSanitizeFloat(arcSafePow(ao, scale), 1.0), 0.0, 1.0);'
  );

  return out;
}

/**
 * Pure transformer for Three.js r174 `PoissonDenoiseShader.fragmentShader`.
 * Sanitizes neighbor/center AO samples, guards `pow(0.0, normalPhi)`, guards
 * `normalize(...)`, and replaces `discard;` with neutral white `vec4(1.0)`.
 */
export function patchPdFragmentShader(source: string): string {
  if (!source || source.includes(ARC_NAN_GUARD_MARKER)) return source;

  let out = injectHelpersAfterPacking(source);

  out = out.replace(
    'return viewSpacePosition.xyz / viewSpacePosition.w;',
    'return (abs(viewSpacePosition.w) > 1e-6) ? (viewSpacePosition.xyz / viewSpacePosition.w) : vec3(0.0, 0.0, -1.0);'
  );
  out = out.replace(
    'return normalize(cross(dpdx, dpdy));',
    'return arcSafeNormalize(cross(dpdx, dpdy), vec3(0.0, 0.0, 1.0));'
  );
  out = out.replace(
    'return normalize(textureLod(tNormal, uv, 0.).rgb);',
    'return arcSafeNormalize(textureLod(tNormal, uv, 0.).rgb, vec3(0.0, 0.0, 1.0));'
  );
  out = out.replace(
    'vec3 neighborColor = sampleTexel.rgb;',
    'vec3 neighborColor = arcSanitizeVec3(sampleTexel.rgb, center);'
  );
  out = out.replace(
    'float normalSimilarity = pow(max(normalDiff, 0.), normalPhi);',
    'float normalSimilarity = clamp(arcSanitizeFloat(arcSafePow(max(normalDiff, 0.0), normalPhi), 0.0), 0.0, 1.0);'
  );
  out = out.replace(
    'float lumaSimilarity = max(1.0 - lumaDiff / lumaPhi, 0.0);',
    'float lumaSimilarity = clamp(arcSanitizeFloat(max(1.0 - lumaDiff / max(lumaPhi, 1e-5), 0.0), 0.0), 0.0, 1.0);'
  );
  out = out.replace(
    'float depthSimilarity = max(1. - depthDiff / depthPhi, 0.);',
    'float depthSimilarity = clamp(arcSanitizeFloat(max(1.0 - depthDiff / max(depthPhi, 1e-5), 0.0), 0.0), 0.0, 1.0);'
  );
  out = out.replace(
    /if\s*\(\s*depth\s*==\s*1\.\s*\|\|\s*dot\(viewNormal,\s*viewNormal\)\s*==\s*0\.\s*\)\s*\{\s*discard;\s*return;\s*\}/,
    'if (depth >= 1.0 || dot(viewNormal, viewNormal) < 1e-6) {\n\t\t\t\tgl_FragColor = vec4(1.0);\n\t\t\t\treturn;\n\t\t\t}'
  );
  out = out.replace(
    'vec3 center = texel.rgb;',
    'vec3 center = clamp(arcSanitizeVec3(texel.rgb, vec3(1.0)), 0.0, 1.0);'
  );
  out = out.replace(
    'vec3 denoised = texel.rgb;',
    'vec3 denoised = center;'
  );
  out = out.replace(
    /if\s*\(\s*totalWeight\s*>\s*0\.\s*\)\s*\{\s*denoised\s*\/=\s*totalWeight;\s*\}/,
    'denoised = (totalWeight > 1e-6) ? clamp(arcSanitizeVec3(denoised / totalWeight, vec3(1.0)), 0.0, 1.0) : vec3(1.0);'
  );

  return out;
}

/**
 * Pure transformer for stock Three.js r174 `GTAOBlendShader.fragmentShader`.
 */
export function patchGtaoBlendFragmentShader(source: string): string {
  if (!source || source.includes(ARC_NAN_GUARD_MARKER)) return source;

  let out = `${ARC_GLSL_FINITE_HELPERS}\n${source}`;
  out = out.replace(
    'vec4 texel = texture2D( tDiffuse, vUv );',
    'vec4 texel = texture2D( tDiffuse, vUv );\n\t\t\ttexel.rgb = clamp(arcSanitizeVec3(texel.rgb, vec3(1.0)), 0.0, 1.0);\n\t\t\ttexel.a = clamp(arcSanitizeFloat(texel.a, 1.0), 0.0, 1.0);'
  );
  return out;
}

/**
 * WebGL1/WebGL2-safe replacement for `LuminosityHighPassShader.fragmentShader`
 * that prevents non-finite/Inf pixels from entering the 5-mip Gaussian bloom pyramid.
 */
export function buildSanitizedHighPassFragmentShader(): string {
  return /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 defaultColor;
    uniform float defaultOpacity;
    uniform float luminosityThreshold;
    uniform float smoothWidth;
    varying vec2 vUv;
    ${ARC_GLSL_FINITE_HELPERS}
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      texel.rgb = arcSanitizeVec3Max(texel.rgb, ${ARC_BLOOM_INPUT_MAX}, vec3(0.0));
      texel.a = clamp(arcSanitizeFloat(texel.a, 0.0), 0.0, 1.0);
      float v = luminance(texel.xyz);
      vec4 outputColor = vec4(defaultColor.rgb, defaultOpacity);
      float alpha = smoothstep(luminosityThreshold, luminosityThreshold + max(smoothWidth, 1e-5), v);
      gl_FragColor = mix(outputColor, texel, clamp(arcSanitizeFloat(alpha, 0.0), 0.0, 1.0));
    }
  `;
}

export function patchGtaoMaterialForNaNSafety(material: unknown): boolean {
  if (!isPatchableShaderMaterial(material)) return false;
  const next = patchGtaoFragmentShader(material.fragmentShader!);
  if (next === material.fragmentShader) return false;
  material.fragmentShader = next;
  material.needsUpdate = true;
  return true;
}

export function patchPdMaterialForNaNSafety(material: unknown): boolean {
  if (!isPatchableShaderMaterial(material)) return false;
  const next = patchPdFragmentShader(material.fragmentShader!);
  if (next === material.fragmentShader) return false;
  material.fragmentShader = next;
  material.needsUpdate = true;
  return true;
}

export function patchGtaoBlendMaterialForNaNSafety(material: unknown): boolean {
  if (!isPatchableShaderMaterial(material)) return false;
  const next = patchGtaoBlendFragmentShader(material.fragmentShader!);
  if (next === material.fragmentShader) return false;
  material.fragmentShader = next;
  material.needsUpdate = true;
  return true;
}
