import type {
  GraphicsAoMode,
  GraphicsConfig,
  GraphicsLightTier,
  GraphicsShadowQuality,
} from '../../../features/settings/logic/graphics-presets';
import {
  resolveSupportedMsaaForFormat,
  type GpuCapabilities,
  type SupportedMsaaTier,
} from './reactor-gpu-capabilities';
import type { AdaptiveRuntimeOverrides } from './reactor-quality-manager.types';

export type BottleneckClass = 'gpu-bound' | 'cpu-bound' | 'mixed' | 'unknown';

export interface BottleneckSampleInput {
  targetFps: number;
  achievedAppFps: number | null;
  frameIntervalP95Ms: number | null;
  cpuUpdateMs: number | null;
  cpuSubmitMs: number | null;
  gpuTimeMs: number | null;
  gpuSampleValid: boolean;
  gpuSampleAgeMs: number | null;
  gpuTimerSupported: boolean;
}

export interface BottleneckClassification {
  kind: BottleneckClass;
  confidence: number;
  frameBudgetMs: number;
  totalCpuMs: number | null;
  overBudget: boolean;
  headroomConfirmed: boolean;
  reason: string;
}

const BLOOM_SCALES: ReadonlyArray<GraphicsConfig['bloomResolutionScale']> = [0.35, 0.5, 0.65, 0.8, 1.0];
const SHADOW_ORDER: ReadonlyArray<GraphicsShadowQuality> = ['off', 'contact', 'soft1024', 'soft2048'];
const AO_ORDER: ReadonlyArray<GraphicsAoMode> = ['off', 'light', 'gtao'];
const LIGHT_ORDER: ReadonlyArray<GraphicsLightTier> = ['eco', 'standard', 'full'];
const NORMAL_RENDER_SCALES: ReadonlyArray<GraphicsConfig['renderScale']> = [0.85, 0.95, 1.0, 1.15, 1.25];
const GPU_SAMPLE_STALE_MS = 1000;

function stepDownInList<T>(current: T, ordered: ReadonlyArray<T>): T {
  const idx = ordered.indexOf(current);
  return idx <= 0 ? ordered[0] : ordered[idx - 1];
}

export function stepDownMsaaOneNotch(
  currentMsaa: SupportedMsaaTier,
  precision: 'halfFloat' | 'unsignedByte',
  caps: GpuCapabilities
): SupportedMsaaTier {
  if (currentMsaa <= 0) return 0;
  const effPrecision = precision === 'halfFloat' && caps.supportsHalfFloatColorBuffer ? 'halfFloat' : 'unsignedByte';
  const explicitList =
    effPrecision === 'halfFloat' ? caps.supportedMsaaTiersHalfFloat : caps.supportedMsaaTiersUnsignedByte;
  const candidates: SupportedMsaaTier[] = Array.isArray(explicitList)
    ? [0, ...explicitList.filter((t) => t === 2 || t === 4 || t === 8 || t === 16)]
    : ([0, 2, 4, 8, 16].filter((t) => t === 0 || t <= caps.maxSamples) as SupportedMsaaTier[]);
  let lower: SupportedMsaaTier = 0;
  for (const tier of candidates) {
    if (tier < currentMsaa && tier > lower) lower = tier;
  }
  return lower;
}

export function classifyBottleneck(input: BottleneckSampleInput): BottleneckClassification {
  const safeTargetFps = Math.max(24, Math.min(360, Number.isFinite(input.targetFps) ? input.targetFps : 60));
  const frameBudgetMs = 1000 / safeTargetFps;
  const hasCpu =
    typeof input.cpuUpdateMs === 'number' && Number.isFinite(input.cpuUpdateMs) &&
    typeof input.cpuSubmitMs === 'number' && Number.isFinite(input.cpuSubmitMs);
  const totalCpuMs = hasCpu ? Math.max(0, input.cpuUpdateMs!) + Math.max(0, input.cpuSubmitMs!) : null;
  const hasFps = typeof input.achievedAppFps === 'number' && Number.isFinite(input.achievedAppFps) && input.achievedAppFps > 0.1;
  if (!hasFps || totalCpuMs === null) {
    return { kind: 'unknown', confidence: 0, frameBudgetMs, totalCpuMs, overBudget: false, headroomConfirmed: false, reason: 'Insufficient runtime telemetry' };
  }
  const p95Ms = typeof input.frameIntervalP95Ms === 'number' && Number.isFinite(input.frameIntervalP95Ms) && input.frameIntervalP95Ms > 0
    ? input.frameIntervalP95Ms
    : null;

  const hasValidGpu =
    input.gpuTimerSupported && input.gpuSampleValid &&
    typeof input.gpuTimeMs === 'number' && Number.isFinite(input.gpuTimeMs) && input.gpuTimeMs >= 0 &&
    (input.gpuSampleAgeMs === null || input.gpuSampleAgeMs <= GPU_SAMPLE_STALE_MS);
  const gpuMs = hasValidGpu ? input.gpuTimeMs! : null;
  const cpuPressure = totalCpuMs / frameBudgetMs;
  const fpsRatio = input.achievedAppFps! / safeTargetFps;
  const overBudget =
    fpsRatio < 0.88 ||
    (p95Ms !== null && p95Ms > frameBudgetMs * 1.18) ||
    (gpuMs !== null && gpuMs > frameBudgetMs * 0.92) ||
    totalCpuMs > frameBudgetMs * 0.85;
  const headroomConfirmed =
    fpsRatio >= 0.96 &&
    p95Ms !== null &&
    p95Ms <= frameBudgetMs * 1.08 &&
    totalCpuMs <= frameBudgetMs * 0.55 &&
    (gpuMs !== null ? gpuMs <= frameBudgetMs * 0.65 : true);

  if (gpuMs !== null) {
    const gpuPressure = gpuMs / frameBudgetMs;
    const gpuHigh = gpuPressure >= 0.82;
    const cpuHigh = cpuPressure >= 0.72;

    if (gpuHigh && cpuHigh) {
      return {
        kind: 'mixed',
        confidence: 0.85,
        frameBudgetMs,
        totalCpuMs,
        overBudget,
        headroomConfirmed,
        reason: `GPU ${gpuMs.toFixed(1)}ms & CPU ${totalCpuMs.toFixed(1)}ms / ${frameBudgetMs.toFixed(1)}ms`,
      };
    }
    if (gpuMs > totalCpuMs * 1.25 && (gpuHigh || overBudget)) {
      const conf = Math.min(0.95, 0.65 + Math.min(0.3, (gpuMs - totalCpuMs) / frameBudgetMs));
      return {
        kind: 'gpu-bound',
        confidence: conf,
        frameBudgetMs,
        totalCpuMs,
        overBudget,
        headroomConfirmed,
        reason: `GPU ${gpuMs.toFixed(1)}ms > CPU ${totalCpuMs.toFixed(1)}ms`,
      };
    }
    if (totalCpuMs > gpuMs * 1.25 && (cpuHigh || overBudget)) {
      const conf = Math.min(0.95, 0.65 + Math.min(0.3, (totalCpuMs - gpuMs) / frameBudgetMs));
      return {
        kind: 'cpu-bound',
        confidence: conf,
        frameBudgetMs,
        totalCpuMs,
        overBudget,
        headroomConfirmed,
        reason: `CPU ${totalCpuMs.toFixed(1)}ms > GPU ${gpuMs.toFixed(1)}ms`,
      };
    }
    return {
      kind: overBudget ? 'mixed' : 'unknown',
      confidence: overBudget ? 0.6 : 0.4,
      frameBudgetMs,
      totalCpuMs,
      overBudget,
      headroomConfirmed,
      reason: overBudget ? 'Balanced GPU/CPU load' : 'Within frame budget',
    };
  }

  // Fallback without valid WebGL2 GPU timer sample: infer conservatively from CPU vs frame time
  if (!overBudget) {
    return {
      kind: 'unknown',
      confidence: 0.35,
      frameBudgetMs,
      totalCpuMs,
      overBudget: false,
      headroomConfirmed,
      reason: 'Within budget (no GPU timer)',
    };
  }
  if (cpuPressure >= 0.72) {
    return {
      kind: 'cpu-bound',
      confidence: 0.7,
      frameBudgetMs,
      totalCpuMs,
      overBudget: true,
      headroomConfirmed: false,
      reason: `CPU ${totalCpuMs.toFixed(1)}ms >= 72% of ${frameBudgetMs.toFixed(1)}ms (no GPU timer)`,
    };
  }
  if (cpuPressure <= 0.42 && fpsRatio < 0.88) {
    return {
      kind: 'gpu-bound',
      confidence: 0.65,
      frameBudgetMs,
      totalCpuMs,
      overBudget: true,
      headroomConfirmed: false,
      reason: `Low CPU ${totalCpuMs.toFixed(1)}ms with ${Math.round(input.achievedAppFps!)} FPS (inferred GPU)`,
    };
  }
  return {
    kind: 'unknown',
    confidence: 0.4,
    frameBudgetMs,
    totalCpuMs,
    overBudget: true,
    headroomConfirmed: false,
    reason: 'Over budget without valid GPU timer',
  };
}

/**
 * Builds runtime-only AdaptiveRuntimeOverrides tailored to the detected bottleneck class.
 * - `gpu-bound`: reduces peripheral fill-rate (DOF, volumetric, bloom & GTAO scale) before touching renderScale/MSAA
 *   to preserve central core/logo/ARC-096 sharpness as long as possible.
 * - `cpu-bound`: uses CPU-oriented controls at Steps 1-2 (`particleDensityCap`, `volumetricRays`, `shadowQuality`,
 *   and early `dynamicPointLights: 'eco'` at Step 2) and measured `renderScale` reduction at Steps 3-4 (0.85 / 0.75);
 *   NEVER uses 2*dt animation skips or secondary detail throttling.
 * - `mixed` / `unknown`: conservative balanced ladder (matches legacy 4-step behavior).
 */
export function buildBottleneckAwareOverrides(
  step: number,
  bottleneck: BottleneckClass,
  sanitizedBase: GraphicsConfig,
  caps: GpuCapabilities
): AdaptiveRuntimeOverrides {
  if (step <= 0) return {};

  const step1Bloom = stepDownInList(sanitizedBase.bloomResolutionScale, BLOOM_SCALES);
  const step2Shadow = stepDownInList(sanitizedBase.shadowQuality, SHADOW_ORDER);
  const step2RenderScale: GraphicsConfig['renderScale'] =
    sanitizedBase.renderScale <= 0.85
      ? sanitizedBase.renderScale
      : stepDownInList(sanitizedBase.renderScale, NORMAL_RENDER_SCALES);
  const step3Ao = stepDownInList(sanitizedBase.aoMode, AO_ORDER);
  const step3Msaa = stepDownMsaaOneNotch(sanitizedBase.msaaSamples, sanitizedBase.colorBufferPrecision, caps);

  if (bottleneck === 'cpu-bound') {
    if (step === 1) {
      return {
        volumetricRays: false,
        particleDensityCap: Math.min(sanitizedBase.particleDensity, 60) as GraphicsConfig['particleDensity'],
      };
    }
    if (step === 2) {
      return {
        volumetricRays: false,
        particleDensityCap: Math.min(sanitizedBase.particleDensity, 50) as GraphicsConfig['particleDensity'],
        shadowQuality: step2Shadow,
        dynamicPointLights: 'eco',
      };
    }
    if (step === 3) {
      return {
        volumetricRays: false,
        particleDensityCap: Math.min(sanitizedBase.particleDensity, 25) as GraphicsConfig['particleDensity'],
        shadowQuality: 'off',
        dynamicPointLights: 'eco',
        renderScale: sanitizedBase.renderScale < 0.85 ? sanitizedBase.renderScale : 0.85,
      };
    }
    return {
      volumetricRays: false,
      particleDensityCap: Math.min(sanitizedBase.particleDensity, 25) as GraphicsConfig['particleDensity'],
      shadowQuality: 'off',
      dynamicPointLights: 'eco',
      renderScale: sanitizedBase.renderScale < 0.75 ? sanitizedBase.renderScale : 0.75,
    };
  }

  if (bottleneck === 'gpu-bound') {
    if (step === 1) {
      return {
        dofEnabled: false,
        volumetricRays: false,
        bloomResolutionScale: step1Bloom,
        gtaoResolutionScale: 0.35,
      };
    }
    if (step === 2) {
      return {
        dofEnabled: false,
        volumetricRays: false,
        bloomResolutionScale: stepDownInList(step1Bloom, BLOOM_SCALES),
        gtaoResolutionScale: 0.25,
        shadowQuality: step2Shadow,
      };
    }
    if (step === 3) {
      return {
        dofEnabled: false,
        volumetricRays: false,
        bloomResolutionScale: 0.35,
        gtaoResolutionScale: 0.25,
        shadowQuality: step2Shadow,
        aoMode: step3Ao,
        renderScale: step2RenderScale,
        msaaSamples: step3Msaa,
        fxaaEnabled: step3Msaa === 0 ? true : undefined,
      };
    }
    const emergencyScale: GraphicsConfig['renderScale'] =
      sanitizedBase.renderScale < 0.75 ? sanitizedBase.renderScale : 0.75;
    return {
      dofEnabled: false,
      volumetricRays: false,
      bloomResolutionScale: 0.35,
      gtaoResolutionScale: 0.25,
      shadowQuality: 'off',
      aoMode: 'off',
      renderScale: emergencyScale,
      msaaSamples: 0,
      fxaaEnabled: true,
      dynamicPointLights: 'eco',
      particleDensityCap: 25,
    };
  }

  // Balanced fallback ('mixed' | 'unknown') preserving established 4-step degradation order
  if (step === 1) {
    return { dofEnabled: false, volumetricRays: false, bloomResolutionScale: step1Bloom };
  }
  if (step === 2) {
    return {
      dofEnabled: false,
      volumetricRays: false,
      bloomResolutionScale: step1Bloom,
      shadowQuality: step2Shadow,
      renderScale: step2RenderScale,
    };
  }
  if (step === 3) {
    return {
      dofEnabled: false,
      volumetricRays: false,
      bloomResolutionScale: step1Bloom,
      shadowQuality: step2Shadow,
      renderScale: step2RenderScale,
      aoMode: step3Ao,
      msaaSamples: step3Msaa,
      fxaaEnabled: step3Msaa === 0 ? true : undefined,
    };
  }
  const emergencyScale: GraphicsConfig['renderScale'] =
    sanitizedBase.renderScale < 0.75 ? sanitizedBase.renderScale : 0.75;
  return {
    dofEnabled: false,
    volumetricRays: false,
    bloomResolutionScale: 0.35,
    shadowQuality: 'off',
    aoMode: 'off',
    renderScale: emergencyScale,
    msaaSamples: 0,
    fxaaEnabled: true,
    dynamicPointLights: 'eco',
    particleDensityCap: 25,
  };
}

export function applyAdaptiveOverridesToConfig(
  safe: GraphicsConfig,
  overrides: AdaptiveRuntimeOverrides,
  caps: GpuCapabilities
): GraphicsConfig {
  if (overrides.dofEnabled === false) safe.dofEnabled = false;
  if (overrides.volumetricRays === false || overrides.disableVolumetricRays) safe.volumetricRays = false;
  if (overrides.bloomResolutionScale != null && overrides.bloomResolutionScale < safe.bloomResolutionScale) {
    safe.bloomResolutionScale = overrides.bloomResolutionScale;
  }
  if (overrides.shadowQuality != null) {
    const targetIdx = SHADOW_ORDER.indexOf(overrides.shadowQuality);
    if (targetIdx >= 0 && targetIdx < SHADOW_ORDER.indexOf(safe.shadowQuality)) safe.shadowQuality = overrides.shadowQuality;
  }
  if (overrides.renderScale != null && overrides.renderScale < safe.renderScale) {
    safe.renderScale = overrides.renderScale as GraphicsConfig['renderScale'];
  }
  if (overrides.disableAo) safe.aoMode = 'off';
  else if (overrides.aoMode != null) {
    const targetIdx = AO_ORDER.indexOf(overrides.aoMode);
    if (targetIdx >= 0 && targetIdx < AO_ORDER.indexOf(safe.aoMode)) safe.aoMode = overrides.aoMode;
  }
  if (overrides.msaaSamples != null && overrides.msaaSamples < safe.msaaSamples) {
    safe.msaaSamples = resolveSupportedMsaaForFormat(overrides.msaaSamples, safe.colorBufferPrecision, caps);
  }
  if (safe.msaaSamples === 0 && overrides.fxaaEnabled === true) safe.fxaaEnabled = true;
  if (overrides.dynamicPointLights != null) {
    const targetIdx = LIGHT_ORDER.indexOf(overrides.dynamicPointLights);
    if (targetIdx >= 0 && targetIdx < LIGHT_ORDER.indexOf(safe.dynamicPointLights)) safe.dynamicPointLights = overrides.dynamicPointLights;
  } else if (overrides.disableExtraLights && safe.dynamicPointLights === 'full') safe.dynamicPointLights = 'standard';
  if (typeof overrides.particleDensityCap === 'number' && safe.particleDensity > overrides.particleDensityCap) {
    safe.particleDensity = overrides.particleDensityCap;
  }
  return safe;
}

export function buildLegacyBottleneckFallback(
  expectedTargetFps: number,
  fps: number | null,
  threeUpdateTimeMs: number | null
): BottleneckClassification {
  const frameBudgetMs = 1000 / Math.max(24, expectedTargetFps || 60);
  if (fps === null || !Number.isFinite(fps) || fps <= 0) {
    return { kind: 'unknown', confidence: 0, frameBudgetMs, totalCpuMs: threeUpdateTimeMs ?? null, overBudget: false, headroomConfirmed: false, reason: 'Insufficient legacy telemetry' };
  }
  return {
    kind: 'unknown', confidence: 0.4, frameBudgetMs, totalCpuMs: threeUpdateTimeMs ?? null,
    overBudget: fps < expectedTargetFps * 0.87, headroomConfirmed: fps >= expectedTargetFps * 0.96, reason: 'Legacy unsplit telemetry sample',
  };
}
