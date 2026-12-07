import * as THREE from 'three';
import {
  cloneGraphicsConfig,
  type GraphicsConfig,
  type GraphicsTextureResolution,
} from '../../../features/settings/logic/graphics-presets';

export type SupportedMsaaTier = 0 | 2 | 4 | 8 | 16;

const ALLOWED_MSAA_TIERS: readonly SupportedMsaaTier[] = [2, 4, 8, 16] as const;

export interface GpuCapabilities {
  isWebGL2: boolean;
  maxTextureSize: number;
  maxAnisotropy: number;
  /** Highest verified MSAA tier for the default color+depth format (RGBA16F + DEPTH_COMPONENT24 if HalfFloat supported, else RGBA8 + DEPTH_COMPONENT24) */
  maxSamples: SupportedMsaaTier;
  /** Verified MSAA tiers (subset of [2, 4, 8, 16]) supported by BOTH gl.RGBA16F and gl.DEPTH_COMPONENT24 */
  supportedMsaaTiersHalfFloat?: SupportedMsaaTier[];
  /** Verified MSAA tiers (subset of [2, 4, 8, 16]) supported by BOTH gl.RGBA8 and gl.DEPTH_COMPONENT24 */
  supportedMsaaTiersUnsignedByte?: SupportedMsaaTier[];
  supportsHalfFloatColorBuffer: boolean;
  supportsDisjointTimerQuery: boolean;
  supportsShadows: boolean;
  vendor: string;
  rendererName: string;
  isSoftwareGl: boolean;
}

const SOFTWARE_GL_PATTERN = /swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen|angle.*warp/i;

function querySingleInternalFormatSamples(
  gl: WebGL2RenderingContext | null,
  internalFormat: number
): SupportedMsaaTier[] {
  if (!gl || typeof gl.getInternalformatParameter !== 'function') {
    return [];
  }
  try {
    const rawList = gl.getInternalformatParameter(gl.RENDERBUFFER, internalFormat, gl.SAMPLES);
    if (!rawList || typeof rawList.length !== 'number' || rawList.length === 0) {
      return [];
    }
    return ALLOWED_MSAA_TIERS.filter((tier) => Array.prototype.includes.call(rawList, tier));
  } catch {
    return [];
  }
}

/**
 * Queries the intersection of WebGL2 multisampled renderbuffer sample counts supported by BOTH
 * the color internal format (RGBA16F or RGBA8) and the depth internal format (DEPTH_COMPONENT24).
 * Uses gl.getInternalformatParameter() as the sole authority without gating or clamping on global maxSamples.
 */
export function queryFormatSupportedMsaaTiers(
  gl: WebGL2RenderingContext | null,
  colorInternalFormat: number,
  depthInternalFormat: number,
  _rawMaxSamples = 0,
  isSoftwareGl = false
): SupportedMsaaTier[] {
  if (isSoftwareGl) return [];
  const colorTiers = querySingleInternalFormatSamples(gl, colorInternalFormat);
  if (colorTiers.length === 0) return [];
  const depthTiers = querySingleInternalFormatSamples(gl, depthInternalFormat);
  if (depthTiers.length === 0) return [];
  return colorTiers.filter((tier) => depthTiers.includes(tier));
}

/**
 * Resolves the highest verified MSAA tier <= requested for the active colorBufferPrecision.
 * Never rejects an explicit format list when caps.maxSamples is 0 (e.g., when HalfFloat lacks MSAA
 * while UnsignedByte supports 2x/4x/8x).
 */
export function resolveSupportedMsaaForFormat(
  requested: number,
  precision: 'halfFloat' | 'unsignedByte',
  caps: GpuCapabilities
): SupportedMsaaTier {
  if (!caps.isWebGL2 || caps.isSoftwareGl || !Number.isFinite(requested) || requested < 2) {
    return 0;
  }

  const defaultPrecision: 'halfFloat' | 'unsignedByte' = caps.supportsHalfFloatColorBuffer
    ? 'halfFloat'
    : 'unsignedByte';
  const effPrecision: 'halfFloat' | 'unsignedByte' =
    precision === 'halfFloat' && caps.supportsHalfFloatColorBuffer
      ? 'halfFloat'
      : 'unsignedByte';

  const explicitList =
    effPrecision === 'halfFloat'
      ? caps.supportedMsaaTiersHalfFloat
      : caps.supportedMsaaTiersUnsignedByte;

  if (Array.isArray(explicitList)) {
    let best: SupportedMsaaTier = 0;
    for (const tier of explicitList) {
      if ((tier === 2 || tier === 4 || tier === 8 || tier === 16) && tier <= requested && tier > best) {
        best = tier;
      }
    }
    return best;
  }

  // Backward-compatible fallback for synthetic/legacy GpuCapabilities objects without explicit lists:
  // Permitted ONLY when the effective format matches the default format represented by caps.maxSamples.
  if (effPrecision !== defaultPrecision || !Number.isFinite(caps.maxSamples) || caps.maxSamples < 2) {
    return 0;
  }
  const limit = Math.min(requested, caps.maxSamples);
  if (limit >= 16) return 16;
  if (limit >= 8) return 8;
  if (limit >= 4) return 4;
  if (limit >= 2) return 2;
  return 0;
}

export function detectGpuCapabilities(renderer: THREE.WebGLRenderer): GpuCapabilities {
  const gl = renderer.getContext();
  const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);

  let vendor = 'unknown-vendor';
  let rendererName = 'unknown-renderer';

  try {
    const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo && gl) {
      vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || vendor);
      rendererName = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || rendererName);
    } else if (gl) {
      vendor = String(gl.getParameter(gl.VENDOR) || vendor);
      rendererName = String(gl.getParameter(gl.RENDERER) || rendererName);
    }
  } catch {
    // Keep defaults if extension is restricted
  }

  const isSoftwareGl = SOFTWARE_GL_PATTERN.test(`${vendor} ${rendererName}`);

  const maxTextureSize = Math.max(512, renderer.capabilities?.maxTextureSize || 2048);
  const maxAnisotropy = Math.max(1, Math.min(16, renderer.capabilities?.getMaxAnisotropy?.() || 1));

  let supportsHalfFloatColorBuffer = false;
  let supportsDisjointTimerQuery = false;
  try {
    if (gl && isWebGL2) {
      supportsHalfFloatColorBuffer = Boolean(
        gl.getExtension('EXT_color_buffer_half_float') ||
        gl.getExtension('EXT_color_buffer_float')
      );
      supportsDisjointTimerQuery = Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2'));
    } else if (gl) {
      supportsHalfFloatColorBuffer = Boolean(gl.getExtension('EXT_color_buffer_half_float'));
    }
  } catch {
    supportsHalfFloatColorBuffer = false;
    supportsDisjointTimerQuery = false;
  }

  const gl2 = isWebGL2 && gl ? (gl as WebGL2RenderingContext) : null;
  const rgba8Format = gl2?.RGBA8 ?? 0x8058;
  const rgba16fFormat = gl2?.RGBA16F ?? 0x881a;
  const depth24Format = gl2?.DEPTH_COMPONENT24 ?? 0x81a6;

  const supportedMsaaTiersUnsignedByte = isWebGL2
    ? queryFormatSupportedMsaaTiers(gl2, rgba8Format, depth24Format, 0, isSoftwareGl)
    : [];
  const supportedMsaaTiersHalfFloat =
    isWebGL2 && supportsHalfFloatColorBuffer
      ? queryFormatSupportedMsaaTiers(gl2, rgba16fFormat, depth24Format, 0, isSoftwareGl)
      : [];

  const defaultTiers = supportsHalfFloatColorBuffer
    ? supportedMsaaTiersHalfFloat
    : supportedMsaaTiersUnsignedByte;
  const maxSamples: SupportedMsaaTier =
    defaultTiers.length > 0 ? defaultTiers[defaultTiers.length - 1] : 0;

  const supportsShadows = !isSoftwareGl && maxTextureSize >= 1024;

  return {
    isWebGL2,
    maxTextureSize,
    maxAnisotropy,
    maxSamples,
    supportedMsaaTiersHalfFloat,
    supportedMsaaTiersUnsignedByte,
    supportsHalfFloatColorBuffer,
    supportsDisjointTimerQuery,
    supportsShadows,
    vendor,
    rendererName,
    isSoftwareGl,
  };
}

function clampTextureRes(requested: GraphicsTextureResolution, maxCap: number): GraphicsTextureResolution {
  const tiers: GraphicsTextureResolution[] = [256, 512, 1024, 2048];
  let best: GraphicsTextureResolution = 256;
  for (const t of tiers) {
    if (t <= requested && t <= maxCap) {
      best = t;
    }
  }
  return best;
}

/**
 * Produces a runtime-safe GraphicsConfig clamped strictly to detected WebGL2/GPU capabilities.
 * Never mutates the input config.
 */
export function sanitizeConfigForCapabilities(
  config: GraphicsConfig,
  caps: GpuCapabilities
): GraphicsConfig {
  const safe = cloneGraphicsConfig(config);

  // HalfFloat fallback first so MSAA is validated against the actual resolved color buffer precision
  if (safe.colorBufferPrecision === 'halfFloat' && !caps.supportsHalfFloatColorBuffer) {
    safe.colorBufferPrecision = 'unsignedByte';
  }

  // Format-verified MSAA clamping (up to 16x when supported by BOTH color and depth renderbuffers)
  safe.msaaSamples = resolveSupportedMsaaForFormat(
    safe.msaaSamples,
    safe.colorBufferPrecision,
    caps
  );

  // Anisotropy clamping
  const allowedAniso: Array<1 | 2 | 4 | 8 | 16> = [1, 2, 4, 8, 16];
  let clampedAniso: 1 | 2 | 4 | 8 | 16 = 1;
  for (const a of allowedAniso) {
    if (a <= safe.anisotropy && a <= caps.maxAnisotropy) clampedAniso = a;
  }
  safe.anisotropy = clampedAniso;

  // Texture resolution clamping
  const maxTexTier = caps.isSoftwareGl ? Math.min(512, caps.maxTextureSize) : caps.maxTextureSize;
  safe.textureResolution = clampTextureRes(safe.textureResolution, maxTexTier);

  // Software WebGL protection: avoid heavy fullscreen AO / shadows / DOF stalls
  if (caps.isSoftwareGl || !caps.supportsShadows) {
    safe.shadowQuality = 'off';
  }
  if (caps.isSoftwareGl) {
    safe.aoMode = 'off';
    safe.dofEnabled = false;
    safe.volumetricRays = false;
    safe.dynamicPointLights = 'eco';
    safe.glslPlasmaShader = false;
    if (safe.particleDensity > 25) safe.particleDensity = 25;
    if (safe.renderScale > 1.0) safe.renderScale = 1.0;
    if (safe.targetDpr !== 1.0) safe.targetDpr = 1.0;
  }

  return safe;
}
