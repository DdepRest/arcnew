import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { LuminosityHighPassShader } from 'three/examples/jsm/shaders/LuminosityHighPassShader.js';
import {
  ARC_GLSL_FINITE_HELPERS,
  buildSanitizedHighPassFragmentShader,
} from './reactor-postfx-nan-guard';

export const ARC_BLOOM_KERNEL_RADII = [3, 5, 7, 9, 11] as const;

export interface LinearGaussianKernel {
  kernelRadius: number;
  centerWeight: number;
  offsets: number[];
  weights: number[];
  originalTapCount: number;
  optimizedTapCount: number;
}

function gaussianPdf(x: number, sigma: number): number {
  return (0.39894 * Math.exp((-0.5 * x * x) / (sigma * sigma))) / sigma;
}

/**
 * Computes exact Three.js r174 UnrealBloomPass Gaussian weights (loop `i = 1 .. kernelRadius - 1`)
 * and pairs adjacent side taps using hardware bilinear interpolation.
 *
 * For kernelSizeArray = [3, 5, 7, 9, 11]:
 * - Original taps per direction: 5 + 9 + 13 + 17 + 21 = 65 (130 H+V)
 * - Paired taps per direction:   3 + 5 +  7 +  9 + 11 = 35 ( 70 H+V, ~46.2% reduction)
 */
export function computeLinearGaussianKernel(kernelRadius: number): LinearGaussianKernel {
  const r = Math.max(1, Math.round(kernelRadius));
  const rawWeights: number[] = [];
  for (let i = 0; i < r; i++) {
    rawWeights.push(gaussianPdf(i, r));
  }

  let totalWeight = rawWeights[0];
  for (let i = 1; i < r; i++) {
    totalWeight += 2.0 * rawWeights[i];
  }

  const normalized = rawWeights.map((w) => w / totalWeight);
  const centerWeight = normalized[0];
  const offsets: number[] = [];
  const weights: number[] = [];

  for (let i = 1; i < r; i += 2) {
    if (i + 1 < r) {
      const wA = normalized[i];
      const wB = normalized[i + 1];
      const wCombined = wA + wB;
      const offsetCombined = wCombined > 0 ? (i * wA + (i + 1) * wB) / wCombined : i;
      offsets.push(offsetCombined);
      weights.push(wCombined);
    } else {
      offsets.push(i);
      weights.push(normalized[i]);
    }
  }

  return {
    kernelRadius: r,
    centerWeight,
    offsets,
    weights,
    originalTapCount: 1 + 2 * (r - 1),
    optimizedTapCount: 1 + 2 * offsets.length,
  };
}

export function buildLinearBlurFragmentShader(kernel: LinearGaussianKernel): string {
  const tapLines = kernel.offsets.map((offset, i) => `        uvOffset = texelStep * ${offset.toFixed(9)}; diffuseSum += (arcSanitizeVec3(texture2D(colorTexture, vUv + uvOffset).rgb, vec3(0.0)) + arcSanitizeVec3(texture2D(colorTexture, vUv - uvOffset).rgb, vec3(0.0))) * ${kernel.weights[i].toFixed(9)};`).join('\n');
  return /* glsl */ `
      varying vec2 vUv; uniform sampler2D colorTexture; uniform vec2 invSize; uniform vec2 direction;
      ${ARC_GLSL_FINITE_HELPERS}
      void main() {
        vec2 texelStep = direction * invSize; vec2 uvOffset;
        vec3 diffuseSum = arcSanitizeVec3(texture2D(colorTexture, vUv).rgb, vec3(0.0)) * ${kernel.centerWeight.toFixed(9)};
${tapLines}
        gl_FragColor = vec4(arcSanitizeVec3(diffuseSum, vec3(0.0)), 1.0);
      }`;
}

export function computeBloomCompositeWeights(
  strength: number, radius: number, factors: readonly number[], tints: readonly THREE.Vector3[], out: THREE.Vector4[]
): void {
  for (let i = 0; i < factors.length; i++) {
    const f = factors[i], effective = strength * (f + (1.2 - 2.0 * f) * radius), t = tints[i];
    out[i].set(effective * t.x, effective * t.y, effective * t.z, effective);
  }
}

function createLinearSeparableBlurMaterial(kernelRadius: number): THREE.ShaderMaterial {
  const kernel = computeLinearGaussianKernel(kernelRadius);
  return new THREE.ShaderMaterial({
    blending: THREE.NoBlending, depthTest: false, depthWrite: false,
    uniforms: { colorTexture: { value: null }, invSize: { value: new THREE.Vector2(0.5, 0.5) }, direction: { value: new THREE.Vector2(1.0, 0.0) } },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: buildLinearBlurFragmentShader(kernel),
  });
}

function createBloomCompositeMaterial(nMips: number): THREE.ShaderMaterial {
  const bloomFactors = [1.0, 0.8, 0.6, 0.4, 0.2];
  const bloomTintColors = Array.from({ length: nMips }, () => new THREE.Vector3(1, 1, 1));
  const bloomWeights = Array.from({ length: nMips }, () => new THREE.Vector4(1, 1, 1, 1));
  computeBloomCompositeWeights(1.0, 0.0, bloomFactors, bloomTintColors, bloomWeights);
  return new THREE.ShaderMaterial({
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, defines: { NUM_MIPS: nMips },
    uniforms: {
      blurTexture1: { value: null }, blurTexture2: { value: null }, blurTexture3: { value: null }, blurTexture4: { value: null }, blurTexture5: { value: null },
      bloomStrength: { value: 1.0 }, bloomFactors: { value: bloomFactors }, bloomTintColors: { value: bloomTintColors }, bloomWeights: { value: bloomWeights }, bloomRadius: { value: 0.0 },
    },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform sampler2D blurTexture1; uniform sampler2D blurTexture2; uniform sampler2D blurTexture3; uniform sampler2D blurTexture4; uniform sampler2D blurTexture5; uniform vec4 bloomWeights[NUM_MIPS];
      ${ARC_GLSL_FINITE_HELPERS}
      void main() {
        vec3 b1 = arcSanitizeVec3(texture2D(blurTexture1, vUv).rgb, vec3(0.0));
        vec3 b2 = arcSanitizeVec3(texture2D(blurTexture2, vUv).rgb, vec3(0.0));
        vec3 b3 = arcSanitizeVec3(texture2D(blurTexture3, vUv).rgb, vec3(0.0));
        vec3 b4 = arcSanitizeVec3(texture2D(blurTexture4, vUv).rgb, vec3(0.0));
        vec3 b5 = arcSanitizeVec3(texture2D(blurTexture5, vUv).rgb, vec3(0.0));
        vec3 sum = bloomWeights[0].rgb * b1 + bloomWeights[1].rgb * b2 + bloomWeights[2].rgb * b3 + bloomWeights[3].rgb * b4 + bloomWeights[4].rgb * b5;
        gl_FragColor = vec4(arcSanitizeVec3(sum, vec3(0.0)), 1.0);
      }`,
  });
}

const BLUR_DIR_X = new THREE.Vector2(1.0, 0.0);
const BLUR_DIR_Y = new THREE.Vector2(0.0, 1.0);

/**
 * Optimized 5-mip separable Bloom pass using bilinear tap-paired Gaussian kernels
 * (130 -> 70 H+V texture samples across radii [3, 5, 7, 9, 11]).
 *
 * When `directCompositeOutput` is enabled, exports the composed bloom texture directly
 * to `ArcOutputColorGradePass` without executing an extra full-resolution CopyShader blit.
 */
export class ArcLinearBloomPass extends Pass {
  public readonly name = 'ArcLinearBloomPass';
  public resolution: THREE.Vector2;
  public strength: number;
  public radius: number;
  public threshold: number;
  public directCompositeOutput: boolean;

  private readonly nMips = 5;
  private readonly renderTargetBright: THREE.WebGLRenderTarget;
  private readonly renderTargetsHorizontal: THREE.WebGLRenderTarget[] = [];
  private readonly renderTargetsVertical: THREE.WebGLRenderTarget[] = [];
  private readonly highPassUniforms: Record<string, THREE.IUniform>;
  private readonly materialHighPassFilter: THREE.ShaderMaterial;
  private readonly separableBlurMaterials: THREE.ShaderMaterial[] = [];
  private readonly compositeMaterial: THREE.ShaderMaterial;
  private readonly materialCopy: THREE.ShaderMaterial;
  private readonly fsQuad: FullScreenQuad;
  private cachedStrength = NaN;
  private cachedRadius = NaN;
  private readonly cachedFactors: number[] = [];
  private readonly cachedTints: THREE.Vector3[] = [];
  private disposed = false;

  constructor(
    resolution: THREE.Vector2,
    strength: number,
    radius: number,
    threshold: number,
    directCompositeOutput = true
  ) {
    super();
    this.resolution = resolution ? resolution.clone() : new THREE.Vector2(256, 256);
    this.strength = strength;
    this.radius = radius;
    this.threshold = threshold;
    this.directCompositeOutput = directCompositeOutput;
    this.needsSwap = false;

    let resx = Math.max(1, Math.round(this.resolution.x / 2));
    let resy = Math.max(1, Math.round(this.resolution.y / 2));

    this.renderTargetBright = new THREE.WebGLRenderTarget(resx, resy, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.renderTargetBright.texture.name = 'ArcLinearBloomPass.bright';
    this.renderTargetBright.texture.generateMipmaps = false;

    for (let i = 0; i < this.nMips; i++) {
      const rtH = new THREE.WebGLRenderTarget(resx, resy, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        stencilBuffer: false,
      });
      rtH.texture.name = `ArcLinearBloomPass.h${i}`;
      rtH.texture.generateMipmaps = false;
      this.renderTargetsHorizontal.push(rtH);

      const rtV = new THREE.WebGLRenderTarget(resx, resy, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        stencilBuffer: false,
      });
      rtV.texture.name = `ArcLinearBloomPass.v${i}`;
      rtV.texture.generateMipmaps = false;
      this.renderTargetsVertical.push(rtV);

      const blurMat = createLinearSeparableBlurMaterial(ARC_BLOOM_KERNEL_RADII[i]);
      blurMat.uniforms.invSize.value.set(1 / resx, 1 / resy);
      this.separableBlurMaterials.push(blurMat);

      resx = Math.max(1, Math.round(resx / 2));
      resy = Math.max(1, Math.round(resy / 2));
    }

    this.highPassUniforms = THREE.UniformsUtils.clone(LuminosityHighPassShader.uniforms);
    this.highPassUniforms.luminosityThreshold.value = threshold;
    this.highPassUniforms.smoothWidth.value = 0.01;
    this.materialHighPassFilter = new THREE.ShaderMaterial({
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: this.highPassUniforms,
      vertexShader: LuminosityHighPassShader.vertexShader,
      fragmentShader: buildSanitizedHighPassFragmentShader(),
    });

    this.compositeMaterial = createBloomCompositeMaterial(this.nMips);
    this.compositeMaterial.uniforms.blurTexture1.value = this.renderTargetsVertical[0].texture;
    this.compositeMaterial.uniforms.blurTexture2.value = this.renderTargetsVertical[1].texture;
    this.compositeMaterial.uniforms.blurTexture3.value = this.renderTargetsVertical[2].texture;
    this.compositeMaterial.uniforms.blurTexture4.value = this.renderTargetsVertical[3].texture;
    this.compositeMaterial.uniforms.blurTexture5.value = this.renderTargetsVertical[4].texture;

    const copyUniforms = THREE.UniformsUtils.clone(CopyShader.uniforms);
    copyUniforms.opacity.value = 1.0;
    this.materialCopy = new THREE.ShaderMaterial({
      uniforms: copyUniforms,
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });

    this.fsQuad = new FullScreenQuad(this.materialHighPassFilter);
  }

  public getBloomTexture(): THREE.Texture {
    return this.renderTargetsHorizontal[0].texture;
  }

  private syncCompositeWeights(): void {
    const uniforms = this.compositeMaterial.uniforms;
    const factors = uniforms.bloomFactors.value as number[];
    const tints = uniforms.bloomTintColors.value as THREE.Vector3[];
    let dirty = this.strength !== this.cachedStrength || this.radius !== this.cachedRadius || this.cachedFactors.length !== factors.length;
    for (let i = 0; !dirty && i < factors.length; i++) {
      if (factors[i] !== this.cachedFactors[i] || !tints[i].equals(this.cachedTints[i])) dirty = true;
    }
    if (!dirty) return;
    this.cachedStrength = this.strength;
    this.cachedRadius = this.radius;
    uniforms.bloomStrength.value = this.strength;
    uniforms.bloomRadius.value = this.radius;
    for (let i = 0; i < factors.length; i++) {
      this.cachedFactors[i] = factors[i];
      if (!this.cachedTints[i]) this.cachedTints[i] = tints[i].clone();
      else this.cachedTints[i].copy(tints[i]);
    }
    computeBloomCompositeWeights(this.strength, this.radius, factors, tints, uniforms.bloomWeights.value as THREE.Vector4[]);
  }

  public override setSize(width: number, height: number): void {
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.resolution.set(safeW, safeH);

    let resx = Math.max(1, Math.round(safeW / 2));
    let resy = Math.max(1, Math.round(safeH / 2));
    this.renderTargetBright.setSize(resx, resy);

    for (let i = 0; i < this.nMips; i++) {
      this.renderTargetsHorizontal[i].setSize(resx, resy);
      this.renderTargetsVertical[i].setSize(resx, resy);
      this.separableBlurMaterials[i].uniforms.invSize.value.set(1 / resx, 1 / resy);
      resx = Math.max(1, Math.round(resx / 2));
      resy = Math.max(1, Math.round(resy / 2));
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    if (this.strength <= 0.0001) return;

    const oldAutoClear = renderer.autoClear;
    const oldRenderTarget = renderer.getRenderTarget();
    renderer.autoClear = false;

    try {
      // 1. Extract bright areas
      this.highPassUniforms.tDiffuse.value = readBuffer.texture;
      this.highPassUniforms.luminosityThreshold.value = this.threshold;
      this.fsQuad.material = this.materialHighPassFilter;
      renderer.setRenderTarget(this.renderTargetBright);
      this.fsQuad.render(renderer);

      // 2. Separable bilinear-paired Gaussian pyramid across 5 mips
      let inputRenderTarget = this.renderTargetBright;
      for (let i = 0; i < this.nMips; i++) {
        const blurMat = this.separableBlurMaterials[i];
        this.fsQuad.material = blurMat;

        blurMat.uniforms.colorTexture.value = inputRenderTarget.texture;
        blurMat.uniforms.direction.value = BLUR_DIR_X;
        renderer.setRenderTarget(this.renderTargetsHorizontal[i]);
        this.fsQuad.render(renderer);

        blurMat.uniforms.colorTexture.value = this.renderTargetsHorizontal[i].texture;
        blurMat.uniforms.direction.value = BLUR_DIR_Y;
        renderer.setRenderTarget(this.renderTargetsVertical[i]);
        this.fsQuad.render(renderer);

        inputRenderTarget = this.renderTargetsVertical[i];
      }

      // 3. Composite all 5 mips into renderTargetsHorizontal[0] (free after mip-0 V pass)
      this.syncCompositeWeights();
      this.fsQuad.material = this.compositeMaterial;
      renderer.setRenderTarget(this.renderTargetsHorizontal[0]);
      this.fsQuad.render(renderer);

      // 4. Additive blend onto readBuffer ONLY when fused output is disabled or rendering to screen
      if (!this.directCompositeOutput || this.renderToScreen) {
        this.materialCopy.uniforms.tDiffuse.value = this.renderTargetsHorizontal[0].texture;
        this.fsQuad.material = this.materialCopy;
        renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
        this.fsQuad.render(renderer);
      }
    } finally {
      renderer.autoClear = oldAutoClear;
      renderer.setRenderTarget(oldRenderTarget);
    }
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderTargetBright.dispose();
    for (let i = 0; i < this.nMips; i++) {
      this.renderTargetsHorizontal[i].dispose();
      this.renderTargetsVertical[i].dispose();
      this.separableBlurMaterials[i].dispose();
    }
    this.materialHighPassFilter.dispose();
    this.compositeMaterial.dispose();
    this.materialCopy.dispose();
    this.fsQuad.dispose();
  }
}
