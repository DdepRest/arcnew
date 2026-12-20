import {
  cloneGraphicsConfig,
  type GraphicsAoMode,
  type GraphicsConfig,
  type GraphicsLightTier,
  type GraphicsPmremQuality,
  type GraphicsShadowQuality,
  type GraphicsTextureResolution,
} from '../../../features/settings/logic/graphics-presets';
import type {
  CapturedGraphicsConfigSnapshot,
  NormalizedAdaptiveOverrides,
  ReactorGpuAuditBridge,
  ReactorRuntimeDimensions,
} from './reactor-diagnostics-types';
import { getReactorGpuAuditBridge } from './reactor-stage1-diagnostics-registry';

const VALID_MSAA = new Set<number>([0, 2, 4, 8, 16]);
const VALID_TARGET_DPR = new Set<number | 'auto'>([1.0, 1.15, 1.25, 'auto']);
const VALID_RENDER_SCALE = new Set<number>([0.75, 0.85, 0.95, 1.0, 1.15, 1.25]);
const VALID_TEX_RES = new Set<GraphicsTextureResolution>([256, 512, 1024, 2048]);
const VALID_ANISO = new Set<number>([1, 2, 4, 8, 16]);
const VALID_PMREM = new Set<GraphicsPmremQuality>(['eco', 'standard', 'high']);
const VALID_BLOOM_SCALE = new Set<number>([0.35, 0.5, 0.65, 0.8, 1.0]);
const VALID_AO_MODE = new Set<GraphicsAoMode>(['off', 'light', 'gtao']);
const VALID_SHADOW = new Set<GraphicsShadowQuality>(['off', 'contact', 'soft1024', 'soft2048']);
const VALID_PRECISION = new Set<string>(['halfFloat', 'unsignedByte']);
const VALID_LIGHTS = new Set<GraphicsLightTier>(['eco', 'standard', 'full']);
const VALID_PARTICLES = new Set<number>([0, 25, 50, 60, 100]);

function isFiniteInRange(val: unknown, min: number, max: number): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function isPositiveInt(val: unknown, max = 16384): val is number {
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= max;
}

/**
 * Validates that an object strictly matches the 28-field `GraphicsConfig` contract
 * defined in `src/renderer/features/settings/logic/graphics-presets.ts`.
 */
export function isValidGraphicsConfig(cfg: unknown): cfg is GraphicsConfig {
  if (!cfg || typeof cfg !== 'object') return false;
  const c = cfg as Record<string, unknown>;

  if (typeof c.msaaSamples !== 'number' || !VALID_MSAA.has(c.msaaSamples)) return false;
  if (typeof c.fxaaEnabled !== 'boolean') return false;
  if (c.targetDpr !== 'auto' && (typeof c.targetDpr !== 'number' || !VALID_TARGET_DPR.has(c.targetDpr))) {
    return false;
  }
  if (typeof c.renderScale !== 'number' || !VALID_RENDER_SCALE.has(c.renderScale)) return false;

  if (
    typeof c.textureResolution !== 'number' ||
    !VALID_TEX_RES.has(c.textureResolution as GraphicsTextureResolution)
  ) {
    return false;
  }
  if (typeof c.anisotropy !== 'number' || !VALID_ANISO.has(c.anisotropy)) return false;
  if (typeof c.trilinearFiltering !== 'boolean') return false;
  if (typeof c.pmremQuality !== 'string' || !VALID_PMREM.has(c.pmremQuality as GraphicsPmremQuality)) {
    return false;
  }
  if (!isFiniteInRange(c.envMapIntensity, 50, 150)) return false;

  if (typeof c.bloomEnabled !== 'boolean') return false;
  if (!isFiniteInRange(c.bloomStrength, 50, 150)) return false;
  if (!isFiniteInRange(c.bloomRadius, 0.2, 0.8)) return false;
  if (!isFiniteInRange(c.bloomThreshold, 0.35, 0.85)) return false;
  if (typeof c.bloomResolutionScale !== 'number' || !VALID_BLOOM_SCALE.has(c.bloomResolutionScale)) {
    return false;
  }
  if (typeof c.aoMode !== 'string' || !VALID_AO_MODE.has(c.aoMode as GraphicsAoMode)) return false;
  if (
    typeof c.shadowQuality !== 'string' ||
    !VALID_SHADOW.has(c.shadowQuality as GraphicsShadowQuality)
  ) {
    return false;
  }
  if (typeof c.volumetricRays !== 'boolean') return false;
  if (typeof c.colorGrading !== 'boolean') return false;
  if (!isFiniteInRange(c.vignetteStrength, 0, 0.35)) return false;
  if (typeof c.dofEnabled !== 'boolean') return false;
  if (typeof c.colorBufferPrecision !== 'string' || !VALID_PRECISION.has(c.colorBufferPrecision)) {
    return false;
  }
  if (
    typeof c.dynamicPointLights !== 'string' ||
    !VALID_LIGHTS.has(c.dynamicPointLights as GraphicsLightTier)
  ) {
    return false;
  }

  if (typeof c.glslPlasmaShader !== 'boolean') return false;
  if (typeof c.sphericalHarmonics !== 'boolean') return false;
  if (typeof c.springPhysics !== 'boolean') return false;
  if (typeof c.shockwavesEnabled !== 'boolean') return false;
  if (typeof c.spatialAudioBands !== 'boolean') return false;
  if (typeof c.particleDensity !== 'number' || !VALID_PARTICLES.has(c.particleDensity)) {
    return false;
  }

  return true;
}

function validateAndNormalizeAdaptiveOverrides(
  raw: unknown
): NormalizedAdaptiveOverrides | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  let renderScale: number | null = null;
  if (r.renderScale !== undefined && r.renderScale !== null) {
    if (!isFiniteInRange(r.renderScale, 0.5, 1.5)) return null;
    renderScale = Number(r.renderScale.toFixed(4));
  }

  let bloomResolutionScale: number | null = null;
  if (r.bloomResolutionScale !== undefined && r.bloomResolutionScale !== null) {
    if (!isFiniteInRange(r.bloomResolutionScale, 0.25, 1.0)) return null;
    bloomResolutionScale = Number(r.bloomResolutionScale.toFixed(4));
  }

  let particleDensityCap: number | null = null;
  if (r.particleDensityCap !== undefined && r.particleDensityCap !== null) {
    if (typeof r.particleDensityCap !== 'number' || !VALID_PARTICLES.has(r.particleDensityCap)) {
      return null;
    }
    particleDensityCap = r.particleDensityCap;
  }

  let dynamicPointLights: GraphicsLightTier | null = null;
  if (r.dynamicPointLights !== undefined && r.dynamicPointLights !== null) {
    if (
      typeof r.dynamicPointLights !== 'string' ||
      !VALID_LIGHTS.has(r.dynamicPointLights as GraphicsLightTier)
    ) {
      return null;
    }
    dynamicPointLights = r.dynamicPointLights as GraphicsLightTier;
  }

  if (r.disableAo !== undefined && typeof r.disableAo !== 'boolean') return null;
  if (r.disableVolumetricRays !== undefined && typeof r.disableVolumetricRays !== 'boolean') {
    return null;
  }
  if (r.disableExtraLights !== undefined && typeof r.disableExtraLights !== 'boolean') return null;

  return {
    renderScale,
    disableAo: Boolean(r.disableAo),
    bloomResolutionScale,
    particleDensityCap,
    disableVolumetricRays: Boolean(r.disableVolumetricRays),
    dynamicPointLights,
    disableExtraLights: Boolean(r.disableExtraLights),
  };
}

function validateRuntimeDimensions(raw: unknown): ReactorRuntimeDimensions | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (
    !isPositiveInt(d.drawingBufferWidth) ||
    !isPositiveInt(d.drawingBufferHeight) ||
    !isPositiveInt(d.canvasWidth) ||
    !isPositiveInt(d.canvasHeight) ||
    !isPositiveInt(d.bloomTargetWidth) ||
    !isPositiveInt(d.bloomTargetHeight)
  ) {
    return null;
  }
  return {
    drawingBufferWidth: d.drawingBufferWidth,
    drawingBufferHeight: d.drawingBufferHeight,
    canvasWidth: d.canvasWidth,
    canvasHeight: d.canvasHeight,
    bloomTargetWidth: d.bloomTargetWidth,
    bloomTargetHeight: d.bloomTargetHeight,
  };
}

export interface GraphicsStoreSnapshotSource {
  graphicsPreset?: unknown;
  graphicsQuality?: unknown;
  showcaseActive?: unknown;
  graphicsConfig?: unknown;
}

/**
 * Captures and validates both the requested Store configuration and the live GPU runtime
 * effective configuration/parameters. Never substitutes Store config when runtime telemetry is missing.
 */
export function captureCurrentGraphicsSnapshot(
  storeSource: GraphicsStoreSnapshotSource,
  gpuBridgeOverride?: ReactorGpuAuditBridge | null
): CapturedGraphicsConfigSnapshot {
  const preset = String(storeSource.graphicsPreset ?? 'N/A');
  const qualityTier = String(storeSource.graphicsQuality ?? 'N/A');
  const showcaseActive = Boolean(storeSource.showcaseActive);

  const requestedStoreConfig = isValidGraphicsConfig(storeSource.graphicsConfig)
    ? cloneGraphicsConfig(storeSource.graphicsConfig)
    : null;
  const storeConfigValid = requestedStoreConfig !== null;

  const failSnapshot = (reason: string): CapturedGraphicsConfigSnapshot => ({
    preset,
    qualityTier,
    showcaseActive,
    requestedStoreConfig,
    storeConfigValid,
    runtimeConfigAvailable: false,
    runtimeTelemetryError: reason,
    runtimeEffectiveConfig: null,
    runtimeParameters: null,
    fingerprint: null,
  });

  if (!storeConfigValid || !requestedStoreConfig) {
    return failSnapshot('Requested Store GraphicsConfig failed schema validation');
  }

  try {
    const devWindowBridge =
      import.meta.env?.DEV && typeof window !== 'undefined'
        ? ((window as any).__reactorGpuAudit as ReactorGpuAuditBridge | undefined)
        : undefined;
    const audit = (
      gpuBridgeOverride !== undefined
        ? gpuBridgeOverride
        : (getReactorGpuAuditBridge() ?? devWindowBridge)
    ) as ReactorGpuAuditBridge | null | undefined;

    if (!audit || typeof audit !== 'object') {
      return failSnapshot('ReactorGpuAuditBridge is not initialized');
    }

    const webglState =
      typeof audit.getWebglState === 'function' ? audit.getWebglState() : 'unavailable';
    if (webglState !== 'available') {
      return failSnapshot(`WebGL runtime state is '${webglState}'`);
    }

    if (
      typeof audit.getEffectiveConfig !== 'function' ||
      typeof audit.getEffectiveRenderScale !== 'function' ||
      typeof audit.getPixelRatio !== 'function' ||
      typeof audit.getAdaptiveOverrides !== 'function' ||
      typeof audit.getRuntimeDimensions !== 'function'
    ) {
      return failSnapshot('window.__reactorGpuAudit is missing required runtime telemetry getters');
    }

    const rawEffectiveConfig = audit.getEffectiveConfig();
    if (!isValidGraphicsConfig(rawEffectiveConfig)) {
      return failSnapshot('Runtime effective GraphicsConfig is null or failed schema validation');
    }
    const runtimeEffectiveConfig = cloneGraphicsConfig(rawEffectiveConfig);

    const rawRenderScale = audit.getEffectiveRenderScale();
    if (!isFiniteInRange(rawRenderScale, 0.5, 1.5)) {
      return failSnapshot(`Invalid runtime effectiveRenderScale: ${String(rawRenderScale)}`);
    }

    const rawPixelRatio = audit.getPixelRatio();
    if (!isFiniteInRange(rawPixelRatio, 0.5, 4.0)) {
      return failSnapshot(`Invalid runtime rendererPixelRatio: ${String(rawPixelRatio)}`);
    }

    const adaptiveOverrides = validateAndNormalizeAdaptiveOverrides(audit.getAdaptiveOverrides());
    if (!adaptiveOverrides) {
      return failSnapshot('Invalid or missing runtime adaptiveOverrides');
    }

    const dimensions = validateRuntimeDimensions(audit.getRuntimeDimensions());
    if (!dimensions) {
      return failSnapshot(
        'Runtime GPU dimensions (drawingBuffer / canvas / bloomTarget) are missing or zero'
      );
    }

    const ratioW = dimensions.bloomTargetWidth / dimensions.drawingBufferWidth;
    const ratioH = dimensions.bloomTargetHeight / dimensions.drawingBufferHeight;
    const effectiveBloomResolutionScale = Number(((ratioW + ratioH) * 0.5).toFixed(2));
    if (!isFiniteInRange(effectiveBloomResolutionScale, 0.2, 1.05)) {
      return failSnapshot(
        `Invalid computed effectiveBloomResolutionScale: ${String(effectiveBloomResolutionScale)}`
      );
    }

    const effectiveRenderScale = Number(rawRenderScale.toFixed(4));
    const rendererPixelRatio = Number(rawPixelRatio.toFixed(4));

    const fingerprint = JSON.stringify({
      preset,
      qualityTier,
      showcaseActive,
      requestedStoreConfig,
      runtimeEffectiveConfig,
      effectiveRenderScale,
      rendererPixelRatio,
      effectiveBloomResolutionScale,
      adaptiveOverrides,
      dimensions,
    });

    return {
      preset,
      qualityTier,
      showcaseActive,
      requestedStoreConfig,
      storeConfigValid: true,
      runtimeConfigAvailable: true,
      runtimeTelemetryError: null,
      runtimeEffectiveConfig,
      runtimeParameters: {
        webglState,
        effectiveConfig: runtimeEffectiveConfig,
        effectiveRenderScale,
        rendererPixelRatio,
        effectiveBloomResolutionScale,
        adaptiveOverrides,
        dimensions,
      },
      fingerprint,
    };
  } catch (err: any) {
    return failSnapshot(
      `Exception while reading runtime GPU telemetry: ${err?.message || String(err)}`
    );
  }
}
