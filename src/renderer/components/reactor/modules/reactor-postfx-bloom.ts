import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { LuminosityHighPassShader } from 'three/examples/jsm/shaders/LuminosityHighPassShader.js';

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

function createLinearSeparableBlurMaterial(kernelRadius: number): THREE.ShaderMaterial {
  const kernel = computeLinearGaussianKernel(kernelRadius);
  const pairCount = kernel.offsets.length;

  return new THREE.ShaderMaterial({
    defines: {
      PAIR_COUNT: pairCount,
    },
    uniforms: {
      colorTexture: { value: null },
      invSize: { value: new THREE.Vector2(0.5, 0.5) },
      direction: { value: new THREE.Vector2(1.0, 0.0) },
      centerWeight: { value: kernel.centerWeight },
      tapOffsets: { value: kernel.offsets.slice() },
      tapWeights: { value: kernel.weights.slice() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D colorTexture;
      uniform vec2 invSize;
      uniform vec2 direction;
      uniform float centerWeight;
      uniform float tapOffsets[PAIR_COUNT];
      uniform float tapWeights[PAIR_COUNT];

      void main() {
        vec3 diffuseSum = texture2D(colorTexture, vUv).rgb * centerWeight;
        for (int i = 0; i < PAIR_COUNT; i++) {
          vec2 uvOffset = direction * invSize * tapOffsets[i];
          vec3 s1 = texture2D(colorTexture, vUv + uvOffset).rgb;
          vec3 s2 = texture2D(colorTexture, vUv - uvOffset).rgb;
          diffuseSum += (s1 + s2) * tapWeights[i];
        }
        gl_FragColor = vec4(diffuseSum, 1.0);
      }
    `,
  });
}

function createBloomCompositeMaterial(nMips: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    defines: { NUM_MIPS: nMips },
    uniforms: {
      blurTexture1: { value: null },
      blurTexture2: { value: null },
      blurTexture3: { value: null },
      blurTexture4: { value: null },
      blurTexture5: { value: null },
      bloomStrength: { value: 1.0 },
      bloomFactors: { value: [1.0, 0.8, 0.6, 0.4, 0.2] },
      bloomTintColors: {
        value: [
          new THREE.Vector3(1, 1, 1),
          new THREE.Vector3(1, 1, 1),
          new THREE.Vector3(1, 1, 1),
          new THREE.Vector3(1, 1, 1),
          new THREE.Vector3(1, 1, 1),
        ],
      },
      bloomRadius: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D blurTexture1;
      uniform sampler2D blurTexture2;
      uniform sampler2D blurTexture3;
      uniform sampler2D blurTexture4;
      uniform sampler2D blurTexture5;
      uniform float bloomStrength;
      uniform float bloomRadius;
      uniform float bloomFactors[NUM_MIPS];
      uniform vec3 bloomTintColors[NUM_MIPS];

      float lerpBloomFactor(const in float factor) {
        float mirrorFactor = 1.2 - factor;
        return mix(factor, mirrorFactor, bloomRadius);
      }

      void main() {
        gl_FragColor = bloomStrength * (
          lerpBloomFactor(bloomFactors[0]) * vec4(bloomTintColors[0], 1.0) * texture2D(blurTexture1, vUv) +
          lerpBloomFactor(bloomFactors[1]) * vec4(bloomTintColors[1], 1.0) * texture2D(blurTexture2, vUv) +
          lerpBloomFactor(bloomFactors[2]) * vec4(bloomTintColors[2], 1.0) * texture2D(blurTexture3, vUv) +
          lerpBloomFactor(bloomFactors[3]) * vec4(bloomTintColors[3], 1.0) * texture2D(blurTexture4, vUv) +
          lerpBloomFactor(bloomFactors[4]) * vec4(bloomTintColors[4], 1.0) * texture2D(blurTexture5, vUv)
        );
      }
    `,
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
  private readonly clearColor = new THREE.Color(0, 0, 0);
  private readonly oldClearColor = new THREE.Color();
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
      uniforms: this.highPassUniforms,
      vertexShader: LuminosityHighPassShader.vertexShader,
      fragmentShader: LuminosityHighPassShader.fragmentShader,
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

  public setSize(width: number, height: number): void {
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

  public render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    renderer.getClearColor(this.oldClearColor);
    const oldClearAlpha = renderer.getClearAlpha();
    const oldAutoClear = renderer.autoClear;
    const oldRenderTarget = renderer.getRenderTarget();

    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);

    try {
      // 1. Extract bright areas
      this.highPassUniforms.tDiffuse.value = readBuffer.texture;
      this.highPassUniforms.luminosityThreshold.value = this.threshold;
      this.fsQuad.material = this.materialHighPassFilter;
      renderer.setRenderTarget(this.renderTargetBright);
      renderer.clear();
      this.fsQuad.render(renderer);

      // 2. Separable bilinear-paired Gaussian pyramid across 5 mips
      let inputRenderTarget = this.renderTargetBright;
      for (let i = 0; i < this.nMips; i++) {
        const blurMat = this.separableBlurMaterials[i];
        this.fsQuad.material = blurMat;

        blurMat.uniforms.colorTexture.value = inputRenderTarget.texture;
        blurMat.uniforms.direction.value = BLUR_DIR_X;
        renderer.setRenderTarget(this.renderTargetsHorizontal[i]);
        renderer.clear();
        this.fsQuad.render(renderer);

        blurMat.uniforms.colorTexture.value = this.renderTargetsHorizontal[i].texture;
        blurMat.uniforms.direction.value = BLUR_DIR_Y;
        renderer.setRenderTarget(this.renderTargetsVertical[i]);
        renderer.clear();
        this.fsQuad.render(renderer);

        inputRenderTarget = this.renderTargetsVertical[i];
      }

      // 3. Composite all 5 mips into renderTargetsHorizontal[0] (free after mip-0 V pass)
      this.compositeMaterial.uniforms.bloomStrength.value = this.strength;
      this.compositeMaterial.uniforms.bloomRadius.value = this.radius;
      this.fsQuad.material = this.compositeMaterial;
      renderer.setRenderTarget(this.renderTargetsHorizontal[0]);
      renderer.clear();
      this.fsQuad.render(renderer);

      // 4. Additive blend onto readBuffer ONLY when fused output is disabled or rendering to screen
      if (!this.directCompositeOutput || this.renderToScreen) {
        this.materialCopy.uniforms.tDiffuse.value = this.renderTargetsHorizontal[0].texture;
        this.fsQuad.material = this.materialCopy;
        renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
        this.fsQuad.render(renderer);
      }
    } finally {
      renderer.setClearColor(this.oldClearColor, oldClearAlpha);
      renderer.autoClear = oldAutoClear;
      renderer.setRenderTarget(oldRenderTarget);
    }
  }

  public dispose(): void {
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
