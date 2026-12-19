import { describe, it, expect } from 'vitest';
import {
  applyAdaptiveOverridesToConfig,
  buildLegacyBottleneckFallback,
  classifyBottleneck,
  buildBottleneckAwareOverrides,
} from './reactor-bottleneck-classifier';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';

const MOCK_CAPS: GpuCapabilities = {
  isWebGL2: true,
  vendor: 'NVIDIA',
  rendererName: 'NVIDIA GeForce RTX 5070',
  isSoftwareGl: false,
  maxSamples: 8,
  supportedMsaaTiersHalfFloat: [2, 4, 8],
  supportedMsaaTiersUnsignedByte: [2, 4, 8],
  maxAnisotropy: 16,
  maxTextureSize: 8192,
  supportsHalfFloatColorBuffer: true,
  supportsDisjointTimerQuery: true,
  supportsShadows: true,
};

describe('reactor-bottleneck-classifier (ARC-097)', () => {
  it('classifies gpu-bound, cpu-bound, mixed, and healthy headroom accurately with valid GPU timer', () => {
    const gpuBound = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 42,
      frameIntervalP95Ms: 25,
      cpuUpdateMs: 1.5,
      cpuSubmitMs: 1.2,
      gpuTimeMs: 19.8,
      gpuSampleValid: true,
      gpuSampleAgeMs: 120,
      gpuTimerSupported: true,
    });
    expect(gpuBound.kind).toBe('gpu-bound');
    expect(gpuBound.overBudget).toBe(true);
    expect(gpuBound.headroomConfirmed).toBe(false);

    const cpuBound = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 45,
      frameIntervalP95Ms: 24,
      cpuUpdateMs: 11.5,
      cpuSubmitMs: 4.5,
      gpuTimeMs: 4.0,
      gpuSampleValid: true,
      gpuSampleAgeMs: 100,
      gpuTimerSupported: true,
    });
    expect(cpuBound.kind).toBe('cpu-bound');
    expect(cpuBound.overBudget).toBe(true);

    const mixed = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 40,
      frameIntervalP95Ms: 26,
      cpuUpdateMs: 9.0,
      cpuSubmitMs: 4.5,
      gpuTimeMs: 15.5,
      gpuSampleValid: true,
      gpuSampleAgeMs: 90,
      gpuTimerSupported: true,
    });
    expect(mixed.kind).toBe('mixed');
    expect(mixed.overBudget).toBe(true);

    const healthy = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 60,
      frameIntervalP95Ms: 16.9,
      cpuUpdateMs: 1.4,
      cpuSubmitMs: 0.9,
      gpuTimeMs: 4.2,
      gpuSampleValid: true,
      gpuSampleAgeMs: 80,
      gpuTimerSupported: true,
    });
    expect(healthy.overBudget).toBe(false);
    expect(healthy.headroomConfirmed).toBe(true);
  });

  it('rejects stale (>1000ms) or invalid GPU samples and falls back conservatively when GPU timer is absent', () => {
    const staleGpu = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 44,
      frameIntervalP95Ms: 23,
      cpuUpdateMs: 11.0,
      cpuSubmitMs: 3.0,
      gpuTimeMs: 22.0, // stale GPU reading must be ignored
      gpuSampleValid: true,
      gpuSampleAgeMs: 1500,
      gpuTimerSupported: true,
    });
    expect(staleGpu.kind).toBe('cpu-bound');

    const inferredGpuNoTimer = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: 40,
      frameIntervalP95Ms: 26,
      cpuUpdateMs: 1.8,
      cpuSubmitMs: 1.1,
      gpuTimeMs: null,
      gpuSampleValid: false,
      gpuSampleAgeMs: null,
      gpuTimerSupported: false,
    });
    expect(inferredGpuNoTimer.kind).toBe('gpu-bound');
    expect(inferredGpuNoTimer.overBudget).toBe(true);
  });

  it('builds GPU-first peripheral overrides preserving renderScale on steps 1-2 and safe CPU-only overrides without animation skips', () => {
    const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const snapshotBefore = JSON.stringify(base);

    const gpuStep1 = buildBottleneckAwareOverrides(1, 'gpu-bound', base, MOCK_CAPS);
    expect(gpuStep1.dofEnabled).toBe(false);
    expect(gpuStep1.volumetricRays).toBe(false);
    expect(gpuStep1.gtaoResolutionScale).toBe(0.35);
    expect(gpuStep1.renderScale).toBeUndefined();
    expect(gpuStep1.msaaSamples).toBeUndefined();

    const gpuStep2 = buildBottleneckAwareOverrides(2, 'gpu-bound', base, MOCK_CAPS);
    expect(gpuStep2.gtaoResolutionScale).toBe(0.25);
    expect(gpuStep2.renderScale).toBeUndefined();

    const gpuStep3 = buildBottleneckAwareOverrides(3, 'gpu-bound', base, MOCK_CAPS);
    expect(gpuStep3.renderScale).toBeDefined();
    expect(gpuStep3.msaaSamples).toBeLessThan(base.msaaSamples);

    for (const step of [1, 2, 3, 4]) {
      const cpuOverrides = buildBottleneckAwareOverrides(step, 'cpu-bound', base, MOCK_CAPS);
      if (step <= 2) {
        expect(cpuOverrides.renderScale).toBeUndefined();
      } else {
        expect(cpuOverrides.renderScale).toBe(step === 3 ? 0.85 : 0.75);
      }
      expect(cpuOverrides.msaaSamples).toBeUndefined();
      expect(cpuOverrides.volumetricRays).toBe(false);
      expect(cpuOverrides.particleDensityCap).toBeDefined();
      expect('secondaryDetailThrottle' in (cpuOverrides as any)).toBe(false);
      expect('animationSkip' in (cpuOverrides as any)).toBe(false);
    }

    expect(buildBottleneckAwareOverrides(0, 'gpu-bound', base, MOCK_CAPS)).toEqual({});
    // Saved GraphicsConfig must never be mutated
    expect(JSON.stringify(base)).toBe(snapshotBefore);
  });

  it('handles nullable telemetry metrics safely when achievedAppFps, p95, or CPU timings are unavailable', () => {
    const unknown = classifyBottleneck({
      targetFps: 60,
      achievedAppFps: null,
      frameIntervalP95Ms: null,
      cpuUpdateMs: null,
      cpuSubmitMs: null,
      gpuTimeMs: null,
      gpuSampleValid: false,
      gpuSampleAgeMs: null,
      gpuTimerSupported: false,
    });
    expect(unknown.overBudget).toBe(false);
    expect(unknown.headroomConfirmed).toBe(false);
    expect(unknown.kind).toBe('unknown');
    expect(unknown.totalCpuMs).toBeNull();
  });

  it('activates dynamicPointLights=eco at CPU-bound Step 2 and measured renderScale 0.85/0.75 at Steps 3-4 monotonically while preserving saved config and non-CPU paths (ARC-104/ARC-105)', () => {
    const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const snapshotBefore = JSON.stringify(base);

    // Step 1 keeps light tier and renderScale untouched
    const cpuStep1 = buildBottleneckAwareOverrides(1, 'cpu-bound', base, MOCK_CAPS);
    expect(cpuStep1.dynamicPointLights).toBeUndefined();
    expect(cpuStep1.renderScale).toBeUndefined();
    expect(cpuStep1.volumetricRays).toBe(false);
    expect(cpuStep1.particleDensityCap).toBe(60);
    const effStep1 = applyAdaptiveOverridesToConfig(cloneGraphicsConfig(base), cpuStep1, MOCK_CAPS);
    expect(effStep1.dynamicPointLights).toBe(base.dynamicPointLights);
    expect(effStep1.renderScale).toBe(base.renderScale);

    // Step 2 switches dynamicPointLights to 'eco' while keeping volumetric, particle, shadow overrides and renderScale untouched
    const cpuStep2 = buildBottleneckAwareOverrides(2, 'cpu-bound', base, MOCK_CAPS);
    expect(cpuStep2.volumetricRays).toBe(false);
    expect(cpuStep2.particleDensityCap).toBe(50);
    expect(cpuStep2.shadowQuality).toBe('soft1024');
    expect(cpuStep2.dynamicPointLights).toBe('eco');
    expect(cpuStep2.renderScale).toBeUndefined();
    const effStep2 = applyAdaptiveOverridesToConfig(cloneGraphicsConfig(base), cpuStep2, MOCK_CAPS);
    expect(effStep2.dynamicPointLights).toBe('eco');
    expect(effStep2.shadowQuality).toBe('soft1024');
    expect(effStep2.renderScale).toBe(base.renderScale);

    // Steps 3 and 4 remain monotonically at 'eco' and apply measured renderScale targets 0.85 -> 0.75
    const cpuStep3 = buildBottleneckAwareOverrides(3, 'cpu-bound', base, MOCK_CAPS);
    const cpuStep4 = buildBottleneckAwareOverrides(4, 'cpu-bound', base, MOCK_CAPS);
    expect(cpuStep3.dynamicPointLights).toBe('eco');
    expect(cpuStep3.shadowQuality).toBe('off');
    expect(cpuStep3.particleDensityCap).toBe(25);
    expect(cpuStep3.renderScale).toBe(0.85);
    expect(cpuStep4.dynamicPointLights).toBe('eco');
    expect(cpuStep4.shadowQuality).toBe('off');
    expect(cpuStep4.particleDensityCap).toBe(25);
    expect(cpuStep4.renderScale).toBe(0.75);
    expect(cpuStep4.renderScale!).toBeLessThan(cpuStep3.renderScale!);

    const effStep3 = applyAdaptiveOverridesToConfig(cloneGraphicsConfig(base), cpuStep3, MOCK_CAPS);
    const effStep4 = applyAdaptiveOverridesToConfig(cloneGraphicsConfig(base), cpuStep4, MOCK_CAPS);
    expect(effStep3.dynamicPointLights).toBe('eco');
    expect(effStep3.renderScale).toBe(0.85);
    expect(effStep4.dynamicPointLights).toBe('eco');
    expect(effStep4.renderScale).toBe(0.75);

    // Base already at or below 0.75 must never be upscaled by Step 3 or Step 4
    const lowScaleBase = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    lowScaleBase.renderScale = 0.75;
    const lowStep3 = buildBottleneckAwareOverrides(3, 'cpu-bound', lowScaleBase, MOCK_CAPS);
    const lowStep4 = buildBottleneckAwareOverrides(4, 'cpu-bound', lowScaleBase, MOCK_CAPS);
    expect(lowStep3.renderScale).toBe(0.75);
    expect(lowStep4.renderScale).toBe(0.75);
    expect(applyAdaptiveOverridesToConfig(cloneGraphicsConfig(lowScaleBase), lowStep3, MOCK_CAPS).renderScale).toBe(0.75);
    expect(applyAdaptiveOverridesToConfig(cloneGraphicsConfig(lowScaleBase), lowStep4, MOCK_CAPS).renderScale).toBe(0.75);

    const belowFloorBase = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    (belowFloorBase as { renderScale: number }).renderScale = 0.65;
    const belowStep3 = buildBottleneckAwareOverrides(3, 'cpu-bound', belowFloorBase, MOCK_CAPS);
    const belowStep4 = buildBottleneckAwareOverrides(4, 'cpu-bound', belowFloorBase, MOCK_CAPS);
    expect(belowStep3.renderScale).toBe(0.65);
    expect(belowStep4.renderScale).toBe(0.65);
    expect(applyAdaptiveOverridesToConfig(cloneGraphicsConfig(belowFloorBase), belowStep3, MOCK_CAPS).renderScale).toBe(0.65);
    expect(applyAdaptiveOverridesToConfig(cloneGraphicsConfig(belowFloorBase), belowStep4, MOCK_CAPS).renderScale).toBe(0.65);

    // Base at 0.85 remains 0.85 at Step 3 and steps down to 0.75 at Step 4
    const ecoScaleBase = cloneGraphicsConfig(GRAPHICS_PRESETS.Eco);
    expect(ecoScaleBase.renderScale).toBe(0.85);
    expect(buildBottleneckAwareOverrides(3, 'cpu-bound', ecoScaleBase, MOCK_CAPS).renderScale).toBe(0.85);
    expect(buildBottleneckAwareOverrides(4, 'cpu-bound', ecoScaleBase, MOCK_CAPS).renderScale).toBe(0.75);

    // GPU-bound, mixed, and unknown ladders remain unchanged at Step 1-4
    for (const kind of ['gpu-bound', 'mixed', 'unknown'] as const) {
      expect(buildBottleneckAwareOverrides(1, kind, base, MOCK_CAPS).dynamicPointLights).toBeUndefined();
      expect(buildBottleneckAwareOverrides(2, kind, base, MOCK_CAPS).dynamicPointLights).toBeUndefined();
      expect(buildBottleneckAwareOverrides(3, kind, base, MOCK_CAPS).dynamicPointLights).toBeUndefined();
      expect(buildBottleneckAwareOverrides(4, kind, base, MOCK_CAPS).dynamicPointLights).toBe('eco');
    }
    expect(buildBottleneckAwareOverrides(1, 'gpu-bound', base, MOCK_CAPS).renderScale).toBeUndefined();
    expect(buildBottleneckAwareOverrides(2, 'gpu-bound', base, MOCK_CAPS).renderScale).toBeUndefined();
    expect(buildBottleneckAwareOverrides(3, 'gpu-bound', base, MOCK_CAPS).renderScale).toBe(1.0);
    expect(buildBottleneckAwareOverrides(4, 'gpu-bound', base, MOCK_CAPS).renderScale).toBe(0.75);
    expect(buildBottleneckAwareOverrides(1, 'mixed', base, MOCK_CAPS).renderScale).toBeUndefined();
    expect(buildBottleneckAwareOverrides(2, 'mixed', base, MOCK_CAPS).renderScale).toBe(1.0);
    expect(buildBottleneckAwareOverrides(3, 'mixed', base, MOCK_CAPS).renderScale).toBe(1.0);
    expect(buildBottleneckAwareOverrides(4, 'mixed', base, MOCK_CAPS).renderScale).toBe(0.75);
    expect(buildBottleneckAwareOverrides(1, 'unknown', base, MOCK_CAPS).renderScale).toBeUndefined();
    expect(buildBottleneckAwareOverrides(2, 'unknown', base, MOCK_CAPS).renderScale).toBe(1.0);
    expect(buildBottleneckAwareOverrides(3, 'unknown', base, MOCK_CAPS).renderScale).toBe(1.0);
    expect(buildBottleneckAwareOverrides(4, 'unknown', base, MOCK_CAPS).renderScale).toBe(0.75);

    // Saved GraphicsConfig remains untouched
    expect(JSON.stringify(base)).toBe(snapshotBefore);
  });

  it('requires fresh valid GPU timer evidence for headroomConfirmed and rejects legacy fallback (ARC-112)', () => {
    const baseHealthy = {
      targetFps: 60,
      achievedAppFps: 60,
      frameIntervalP95Ms: 16.9,
      cpuUpdateMs: 1.4,
      cpuSubmitMs: 0.9,
      gpuTimeMs: 4.2,
      gpuSampleValid: true,
      gpuSampleAgeMs: 1000,
      gpuTimerSupported: true,
    };

    // Exact freshness boundary (1000 ms) is accepted; 1001 ms is rejected
    expect(classifyBottleneck(baseHealthy).headroomConfirmed).toBe(true);
    expect(classifyBottleneck({ ...baseHealthy, gpuSampleAgeMs: 1001 }).headroomConfirmed).toBe(false);

    // Unsupported timer or invalid sample never confirm headroom
    expect(classifyBottleneck({ ...baseHealthy, gpuTimerSupported: false }).headroomConfirmed).toBe(false);
    expect(classifyBottleneck({ ...baseHealthy, gpuSampleValid: false }).headroomConfirmed).toBe(false);

    // Null, undefined, negative, or non-finite sample age rejects headroom
    for (const age of [null, undefined, -1, Number.NaN, Number.POSITIVE_INFINITY] as Array<number | null | undefined>) {
      expect(classifyBottleneck({ ...baseHealthy, gpuSampleAgeMs: age as number | null }).headroomConfirmed).toBe(false);
    }

    // Null, negative, or non-finite GPU time rejects headroom
    for (const gpu of [null, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(classifyBottleneck({ ...baseHealthy, gpuTimeMs: gpu }).headroomConfirmed).toBe(false);
    }

    // Legacy unsplit telemetry never confirms headroom, even at 120 FPS / 60 target
    const legacyHigh = buildLegacyBottleneckFallback(60, 120, 2.0);
    expect(legacyHigh.headroomConfirmed).toBe(false);
    expect(legacyHigh.overBudget).toBe(false);
    expect(legacyHigh.kind).toBe('unknown');

    const legacyLow = buildLegacyBottleneckFallback(60, 40, 2.0);
    expect(legacyLow.headroomConfirmed).toBe(false);
    expect(legacyLow.overBudget).toBe(true);
  });
});
