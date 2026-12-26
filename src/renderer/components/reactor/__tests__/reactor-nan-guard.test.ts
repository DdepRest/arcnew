import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GTAOShader, GTAOBlendShader } from 'three/examples/jsm/shaders/GTAOShader.js';
import { PoissonDenoiseShader } from 'three/examples/jsm/shaders/PoissonDenoiseShader.js';
import {
  ARC_NAN_GUARD_MARKER,
  buildSanitizedHighPassFragmentShader,
  patchGtaoBlendFragmentShader,
  patchGtaoBlendMaterialForNaNSafety,
  patchGtaoFragmentShader,
  patchGtaoMaterialForNaNSafety,
  patchPdFragmentShader,
  patchPdMaterialForNaNSafety,
} from '../modules/reactor-postfx-nan-guard';
import { createFusedMsaaGtaoBlendMaterial } from '../modules/reactor-postfx-gtao-blend';
import {
  buildLinearBlurFragmentShader,
  computeLinearGaussianKernel,
} from '../modules/reactor-postfx-bloom';
import { ColorGradingVignetteShader } from '../modules/reactor-postfx-shaders';

describe('ARC-NAN-GUARD: Three.js r174 GTAO / Denoise / Blend / Bloom Shader Hardening', () => {
  it('patches real Three.js r174 GTAOShader to eliminate NaNs and stale discard pixels', () => {
    const patched = patchGtaoFragmentShader(GTAOShader.fragmentShader);

    expect(patched).toContain(ARC_NAN_GUARD_MARKER);
    expect(patched).not.toContain('isnan(');
    expect(patched).not.toContain('isinf(');

    // No bare discard remains; background/clipped pixels overwrite with neutral white vec4(1.0)
    expect(patched).not.toMatch(/\bdiscard\s*;/);
    expect(patched).toContain('gl_FragColor = vec4(1.0);');

    // Every normalize(...) and pow(...) inside GTAOShader is guarded
    expect(patched).not.toMatch(/dot\(viewDir,\s*normalize\(viewDelta\)\)/);
    expect(patched).not.toMatch(/normalize\(vec3\(randomVec\.xy/);
    expect(patched).not.toMatch(/normalize\(viewNormal\s*-\s*sliceBitangent/);
    expect(patched).not.toMatch(/normalize\(cross\(dpdx,\s*dpdy\)\)/);
    expect(patched).not.toMatch(/normalize\(textureLod\(tNormal/);
    expect(patched).not.toMatch(/sqrt\(1\.\s*-\s*cosHorizons\s*\*\s*cosHorizons\)/);
    expect(patched).not.toMatch(/\bao\s*=\s*pow\(ao,\s*scale\)/);

    expect(patched).toContain('arcSafeNormalize(viewDelta, -viewDir)');
    expect(patched).toContain('cosHorizons = clamp(vec2(arcSanitizeSigned(cosHorizons.x, -1.0)');
    expect(patched).toContain('sqrt(max(vec2(0.0), 1.0 - cosHorizons * cosHorizons))');
    expect(patched).toContain('arcSafePow(ao, scale)');

    // Idempotent second call
    expect(patchGtaoFragmentShader(patched)).toBe(patched);
  });

  it('patches real Three.js r174 PoissonDenoiseShader to sanitize neighbors and eliminate discard', () => {
    const patched = patchPdFragmentShader(PoissonDenoiseShader.fragmentShader);

    expect(patched).toContain(ARC_NAN_GUARD_MARKER);
    expect(patched).not.toContain('isnan(');
    expect(patched).not.toContain('isinf(');
    expect(patched).not.toMatch(/\bdiscard\s*;/);
    expect(patched).toContain('vec3 neighborColor = arcSanitizeVec3(sampleTexel.rgb, center);');
    expect(patched).toContain('arcSafePow(max(normalDiff, 0.0), normalPhi)');
    expect(patched).toContain('vec3 center = clamp(arcSanitizeVec3(texel.rgb, vec3(1.0)), 0.0, 1.0);');
    expect(patched).toContain('gl_FragColor = vec4(1.0);');

    // Idempotent second call
    expect(patchPdFragmentShader(patched)).toBe(patched);
  });

  it('patches stock GTAOBlendShader and material patchers mark needsUpdate once', () => {
    const patched = patchGtaoBlendFragmentShader(GTAOBlendShader.fragmentShader);
    expect(patched).toContain(ARC_NAN_GUARD_MARKER);
    expect(patched).toContain('arcSanitizeVec3(texel.rgb, vec3(1.0))');
    expect(patchGtaoBlendFragmentShader(patched)).toBe(patched);

    const gtaoMat = { fragmentShader: GTAOShader.fragmentShader, needsUpdate: false };
    expect(patchGtaoMaterialForNaNSafety(gtaoMat)).toBe(true);
    expect(gtaoMat.needsUpdate).toBe(true);
    gtaoMat.needsUpdate = false;
    expect(patchGtaoMaterialForNaNSafety(gtaoMat)).toBe(false);
    expect(gtaoMat.needsUpdate).toBe(false);

    const pdMat = { fragmentShader: PoissonDenoiseShader.fragmentShader, needsUpdate: false };
    expect(patchPdMaterialForNaNSafety(pdMat)).toBe(true);
    expect(pdMat.needsUpdate).toBe(true);

    const blendMat = { fragmentShader: GTAOBlendShader.fragmentShader, needsUpdate: false };
    expect(patchGtaoBlendMaterialForNaNSafety(blendMat)).toBe(true);
    expect(blendMat.needsUpdate).toBe(true);

    // Gracefully ignores mock/empty materials
    expect(patchGtaoMaterialForNaNSafety({})).toBe(false);
    expect(patchPdMaterialForNaNSafety(null)).toBe(false);
  });

  it('sanitizes ArcFusedMsaaGtaoBlendShader, HighPass, LinearBlur, and ColorGradingVignetteShader', () => {
    const fused = createFusedMsaaGtaoBlendMaterial();
    expect(fused.fragmentShader).toContain(ARC_NAN_GUARD_MARKER);
    expect(fused.fragmentShader).toContain('arcSanitizeVec3(sceneTexel.rgb, vec3(0.0))');
    expect(fused.fragmentShader).toContain('arcSanitizeVec3(aoTexel.rgb, vec3(1.0))');
    // ARC-116B contract preserved verbatim
    expect(fused.fragmentShader).toContain('mix(vec3(1.0), aoTexel.rgb, intensity)');
    expect(fused.fragmentShader).toContain('sceneTexel.rgb * aoFactor');
    expect(fused.fragmentShader).toContain('sceneTexel.a * aoTexel.a');
    fused.dispose();

    const highPass = buildSanitizedHighPassFragmentShader();
    expect(highPass).toContain(ARC_NAN_GUARD_MARKER);
    expect(highPass).toContain('arcSanitizeVec3Max(texel.rgb, 1024.0, vec3(0.0))');
    expect(highPass).toContain('luminance(texel.xyz)');
    expect(highPass).not.toContain('isnan(');

    const blur = buildLinearBlurFragmentShader(computeLinearGaussianKernel(5));
    expect(blur).toContain(ARC_NAN_GUARD_MARKER);
    expect(blur).toContain('arcSanitizeVec3(texture2D(colorTexture, vUv + uvOffset).rgb, vec3(0.0))');
    expect(blur).toContain('gl_FragColor = vec4(arcSanitizeVec3(diffuseSum, vec3(0.0)), 1.0);');

    expect(ColorGradingVignetteShader.fragmentShader).toContain(ARC_NAN_GUARD_MARKER);
    expect(ColorGradingVignetteShader.fragmentShader).toContain('arcSanitizeVec3(texel.rgb, vec3(0.0))');
  });

  it('keeps custom Reactor shaders free of unguarded pow(0.0, non-int) calls', () => {
    const modulesDir = path.resolve(__dirname, '../modules');
    const materialsSrc = fs.readFileSync(path.join(modulesDir, 'reactor-materials.ts'), 'utf8');
    const plasmaSrc = fs.readFileSync(path.join(modulesDir, 'reactor-core-plasma-shaders.ts'), 'utf8');
    const postfxShadersSrc = fs.readFileSync(path.join(modulesDir, 'reactor-postfx-shaders.ts'), 'utf8');

    expect(materialsSrc).toContain('pow( max( 1.0 - arcDotNV, 1e-4 ), 2.50 )');
    expect(plasmaSrc).toContain('pow(max(saturate(dot(arcN, arcV)), 1e-4), 0.45)');
    expect(plasmaSrc).toContain('pow(max(max(arcEnvMapSample.r, max(arcEnvMapSample.g, arcEnvMapSample.b)), 1e-4), 0.55)');
    expect(postfxShadersSrc).toContain('col += arcSanitizeVec3(texture2D(tBloom, vUv).rgb, vec3(0.0));');
  });
});
