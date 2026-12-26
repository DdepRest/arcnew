import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import { ARC_GLSL_FINITE_HELPERS } from './reactor-postfx-nan-guard';

/**
 * Subtle linear-HDR Color Grading & Optical Vignette shader (preserved contrast transform).
 * Contrast/dark-toe response is intentionally kept unchanged pending live A/B GPU captures.
 */
export const ColorGradingVignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uContrast: { value: 1.04 },
    uSaturation: { value: 1.04 },
    uVignette: { value: 0.14 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uVignette;
    varying vec2 vUv;

    ${ARC_GLSL_FINITE_HELPERS}
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = arcSanitizeVec3(texel.rgb, vec3(0.0));
      float outAlpha = clamp(arcSanitizeFloat(texel.a, 1.0), 0.0, 1.0);

      // Subtle filmic saturation & gentle midtone contrast in linear HDR without crushing darks
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = max(vec3(0.0), (col - vec3(0.02)) * uContrast + vec3(0.02));

      // Delicate optical edge vignette (applied gently to preserve transparent backdrop alpha)
      if (uVignette > 0.001) {
        vec2 centered = (vUv - 0.5) * 2.0;
        float distSq = dot(centered, centered);
        float vig = 1.0 - smoothstep(0.55, 1.85, distSq) * uVignette;
        col *= vig;
      }

      gl_FragColor = vec4(arcSanitizeVec3(col, vec3(0.0)), outAlpha);
    }
  `,
};

export interface ColorGradePassLike {
  enabled: boolean;
  uniforms: Record<string, THREE.IUniform>;
  dispose?: () => void;
}

const ARC_OUTPUT_VERTEX_SHADER = /* glsl */ `
  precision highp float;
  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;
  attribute vec3 position;
  attribute vec2 uv;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ARC_OUTPUT_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform sampler2D tBloom;
  uniform float uBloomEnabled;
  uniform float uGradeEnabled;
  uniform float uContrast;
  uniform float uSaturation;
  uniform float uVignette;
  uniform float uVignetteSoftness;

  #include <tonemapping_pars_fragment>
  #include <colorspace_pars_fragment>

  ${ARC_GLSL_FINITE_HELPERS}
  varying vec2 vUv;

  void main() {
    vec4 texel = texture2D(tDiffuse, vUv);
    vec3 col = arcSanitizeVec3(texel.rgb, vec3(0.0));
    float outAlpha = clamp(arcSanitizeFloat(texel.a, 1.0), 0.0, 1.0);

    if (uBloomEnabled > 0.5) {
      col += arcSanitizeVec3(texture2D(tBloom, vUv).rgb, vec3(0.0));
    }

    if (uGradeEnabled > 0.5) {
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = max(vec3(0.0), (col - vec3(0.02)) * uContrast + vec3(0.02));
      if (uVignette > 0.001) {
        vec2 centered = (vUv - 0.5) * 2.0;
        float distSq = dot(centered, centered);
        float vig = 1.0 - smoothstep(0.55, 0.55 + max(0.001, uVignetteSoftness), distSq) * uVignette;
        col *= vig;
      }
    }

    gl_FragColor = vec4(arcSanitizeVec3(col, vec3(0.0)), outAlpha);

    // Exact Three.js r174 OutputShader tone mapping sequence
    #ifdef LINEAR_TONE_MAPPING
      gl_FragColor.rgb = LinearToneMapping(gl_FragColor.rgb);
    #elif defined(REINHARD_TONE_MAPPING)
      gl_FragColor.rgb = ReinhardToneMapping(gl_FragColor.rgb);
    #elif defined(CINEON_TONE_MAPPING)
      gl_FragColor.rgb = CineonToneMapping(gl_FragColor.rgb);
    #elif defined(ACES_FILMIC_TONE_MAPPING)
      gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);
    #elif defined(AGX_TONE_MAPPING)
      gl_FragColor.rgb = AgXToneMapping(gl_FragColor.rgb);
    #elif defined(NEUTRAL_TONE_MAPPING)
      gl_FragColor.rgb = NeutralToneMapping(gl_FragColor.rgb);
    #elif defined(CUSTOM_TONE_MAPPING)
      gl_FragColor.rgb = CustomToneMapping(gl_FragColor.rgb);
    #endif

    // Exact Three.js r174 OutputShader color-space transfer
    #ifdef SRGB_TRANSFER
      gl_FragColor = sRGBTransferOETF(gl_FragColor);
    #endif
  }
`;

/**
 * Fused Output + Linear-HDR Bloom Composite + ColorGradingVignette pass replicating
 * exact Three.js r174 `OutputPass` defines/chunks (`tonemapping_pars_fragment`,
 * `colorspace_pars_fragment`, `toneMappingExposure`, `outputColorSpace`).
 */
export class ArcOutputColorGradePass extends Pass {
  public readonly name = 'ArcOutputColorGradePass';
  public readonly uniforms: Record<string, THREE.IUniform>;
  public readonly material: THREE.RawShaderMaterial;
  private readonly fsQuad: FullScreenQuad;
  private outputColorSpace: THREE.ColorSpace | null = null;
  private toneMapping: THREE.ToneMapping | null = null;
  private bloomTextureSource: (() => THREE.Texture | null) | null = null;
  private isBloomActive: (() => boolean) | null = null;
  private disposed = false;

  constructor(options?: { getBloomTexture?: () => THREE.Texture | null; isBloomEnabled?: () => boolean }) {
    super();
    this.bloomTextureSource = options?.getBloomTexture ?? null;
    this.isBloomActive = options?.isBloomEnabled ?? null;

    const vignetteUniform: THREE.IUniform<number> = { value: 0.14 };
    this.uniforms = {
      tDiffuse: { value: null },
      tBloom: { value: null },
      uBloomEnabled: { value: 0.0 },
      uGradeEnabled: { value: 1.0 },
      uContrast: { value: 1.04 },
      uSaturation: { value: 1.04 },
      uVignette: vignetteUniform,
      uVignetteStrength: vignetteUniform,
      uVignetteSoftness: { value: 1.3 },
      toneMappingExposure: { value: 1.0 },
    };

    this.material = new THREE.RawShaderMaterial({
      name: 'ArcOutputColorGradeShader',
      uniforms: this.uniforms,
      vertexShader: ARC_OUTPUT_VERTEX_SHADER,
      fragmentShader: ARC_OUTPUT_FRAGMENT_SHADER,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  public setBloomSource(
    getBloomTexture: (() => THREE.Texture | null) | null,
    isBloomEnabled: (() => boolean) | null
  ): void {
    this.bloomTextureSource = getBloomTexture;
    this.isBloomActive = isBloomEnabled;
  }

  public createColorGradeProxy(): ColorGradePassLike {
    const self = this;
    return {
      get enabled(): boolean {
        return Number(self.uniforms.uGradeEnabled.value) > 0.5;
      },
      set enabled(value: boolean) {
        self.uniforms.uGradeEnabled.value = value ? 1.0 : 0.0;
      },
      uniforms: self.uniforms,
      dispose: () => {},
    };
  }

  public syncOutputDefines(renderer: THREE.WebGLRenderer): void {
    if (this.outputColorSpace === renderer.outputColorSpace && this.toneMapping === renderer.toneMapping) {
      return;
    }
    this.outputColorSpace = renderer.outputColorSpace as THREE.ColorSpace;
    this.toneMapping = renderer.toneMapping;

    const defines: Record<string, string> = {};
    if (THREE.ColorManagement.getTransfer(this.outputColorSpace) === THREE.SRGBTransfer) {
      defines.SRGB_TRANSFER = '';
    }
    if (this.toneMapping === THREE.LinearToneMapping) defines.LINEAR_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.ReinhardToneMapping) defines.REINHARD_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.CineonToneMapping) defines.CINEON_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.ACESFilmicToneMapping) defines.ACES_FILMIC_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.AgXToneMapping) defines.AGX_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.NeutralToneMapping) defines.NEUTRAL_TONE_MAPPING = '';
    else if (this.toneMapping === THREE.CustomToneMapping) defines.CUSTOM_TONE_MAPPING = '';

    this.material.defines = defines;
    this.material.needsUpdate = true;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;

    const bloomTex = this.bloomTextureSource ? this.bloomTextureSource() : null;
    const bloomOn = Boolean(bloomTex && (!this.isBloomActive || this.isBloomActive()));
    this.uniforms.tBloom.value = bloomTex;
    this.uniforms.uBloomEnabled.value = bloomOn ? 1.0 : 0.0;

    this.syncOutputDefines(renderer);

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
      this.fsQuad.render(renderer);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) {
        renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      }
      this.fsQuad.render(renderer);
    }
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

/**
 * ARC-057 GTAO Poisson-denoise candidate configuration:
 * - radius reduced 5 -> 3 to curb 50%-resolution halo bleed on narrow machined bevels
 * - depthPhi strictly kept at 2 (higher depthPhi admits more samples across depth steps)
 * - normalPhi raised 3 -> 4.5 to strengthen normal-based edge rejection on chamfered planes
 */
export const GTAO_DENOISE_CONFIG = {
  lumaPhi: 10,
  depthPhi: 2,
  normalPhi: 4.5,
  radius: 3,
  samples: 8,
} as const;

export interface GtaoPassSettings {
  blendIntensity: number;
  gtaoMaterial: {
    radius: number;
    samples: number;
    distanceExponent: number;
    thickness: number;
    scale: number;
    distanceFallOff: number;
  };
}

export function resolveGtaoPassSettings(isFullGtao: boolean): GtaoPassSettings {
  return {
    blendIntensity: isFullGtao ? 0.42 : 0.36,
    gtaoMaterial: {
      radius: isFullGtao ? 0.46 : 0.38,
      samples: isFullGtao ? 14 : 8,
      distanceExponent: 1.6,
      thickness: 1.15,
      scale: 1.0,
      distanceFallOff: 0.9,
    },
  };
}

export function getPoissonDenoiseLuminance(rgb: [number, number, number]): number {
  return 0.2125 * rgb[0] + 0.7154 * rgb[1] + 0.0721 * rgb[2];
}

export interface PoissonDenoiseWeightInput {
  depthDiff: number;
  normalDot: number;
  lumaDiff?: number;
  depthPhi?: number;
  normalPhi?: number;
  lumaPhi?: number;
}

export function evaluatePoissonDenoiseWeight(params: PoissonDenoiseWeightInput): number {
  const depthPhi = Math.max(1e-4, params.depthPhi ?? GTAO_DENOISE_CONFIG.depthPhi);
  const normalPhi = Math.max(0, params.normalPhi ?? GTAO_DENOISE_CONFIG.normalPhi);
  const lumaPhi = Math.max(1e-4, params.lumaPhi ?? GTAO_DENOISE_CONFIG.lumaPhi);
  const lumaDiff = Math.abs(params.lumaDiff ?? 0);
  const depthDiff = Math.abs(params.depthDiff);

  const normalSimilarity = Math.pow(Math.max(params.normalDot, 0), normalPhi);
  const lumaSimilarity = Math.max(1.0 - lumaDiff / lumaPhi, 0.0);
  const depthSimilarity = Math.max(1.0 - depthDiff / depthPhi, 0.0);
  return lumaSimilarity * depthSimilarity * normalSimilarity;
}

export function mapBloomRadius(uiRadius: number): number {
  const clamped = Math.max(0.2, Math.min(0.8, uiRadius));
  return 0.12 + ((clamped - 0.2) / 0.6) * 0.16;
}

export function mapBloomThreshold(uiThreshold: number): number {
  return Math.max(0.35, Math.min(0.85, uiThreshold));
}

export function mapBaseBloomStrength(uiStrengthPct: number): number {
  const clamped = Math.max(50, Math.min(150, uiStrengthPct));
  return (clamped / 100) * 0.24;
}

export function resolveEffectiveFxaa(
  fxaaEnabled: boolean,
  resolvedMsaaSamples = 0,
  requestedMsaaSamples = resolvedMsaaSamples
): boolean {
  return Boolean(fxaaEnabled) || (requestedMsaaSamples > 0 && resolvedMsaaSamples === 0);
}

const INTEGRATED_GPU_PATTERN = /intel|uhd|iris|hd graphics|vega\s*\d|radeon\s*\(tm\)\s*graphics|adreno|mali/i;

export function resolveAutoDprCap(
  winDpr: number,
  caps: GpuCapabilities,
  headroomConfirmed = false
): number {
  const safeWinDpr = Math.max(1, winDpr || 1);
  if (
    headroomConfirmed &&
    !caps.isSoftwareGl &&
    caps.isWebGL2 &&
    caps.supportsHalfFloatColorBuffer &&
    !INTEGRATED_GPU_PATTERN.test(caps.rendererName)
  ) {
    return Math.min(safeWinDpr, 1.5);
  }
  return Math.min(safeWinDpr, 1.25);
}
