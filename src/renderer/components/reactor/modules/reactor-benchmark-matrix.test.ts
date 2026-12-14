import { describe, it, expect } from 'vitest';
import {
  GRAPHICS_PRESETS,
  cloneGraphicsConfig,
  type GraphicsConfig,
} from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import {
  OFAT_FACTOR_CATALOG,
  TOTAL_OFAT_CATALOG_SLOTS,
  buildBenchmarkMatrixPlan,
} from './reactor-benchmark-matrix';

function makeCaps(overrides: Partial<GpuCapabilities> = {}): GpuCapabilities {
  return {
    isWebGL2: true,
    maxSamples: 8,
    supportedMsaaTiersUnsignedByte: [0, 2, 4, 8],
    supportedMsaaTiersHalfFloat: [0, 2, 4, 8],
    maxAnisotropy: 16,
    maxTextureSize: 8192,
    supportsHalfFloatColorBuffer: true,
    supportsShadows: true,
    supportsDisjointTimerQuery: true,
    isSoftwareGl: false,
    rendererName: 'NVIDIA GeForce RTX 4060',
    vendor: 'NVIDIA',
    ...overrides,
  };
}

function diffConfigKeys(a: GraphicsConfig, b: GraphicsConfig): Array<keyof GraphicsConfig> {
  return (Object.keys(a) as Array<keyof GraphicsConfig>).filter((k) => a[k] !== b[k]);
}

describe('reactor-benchmark-matrix (ARC-098)', () => {
  it('defines 10 OFAT factors totaling 40 catalog slots', () => {
    expect(OFAT_FACTOR_CATALOG).toHaveLength(10);
    expect(TOTAL_OFAT_CATALOG_SLOTS).toBe(40);
  });

  it('guarantees strict single-factor isolation for every active OFAT case', () => {
    const baseline = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    const plan = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: makeCaps(),
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });

    expect(plan.totalCatalogSlots).toBe(40);
    expect(plan.evaluatedSlots).toBe(40);
    expect(plan.activeCases.length + plan.skippedCases.length).toBe(40);
    expect(plan.activeCases.length).toBeGreaterThan(20);

    for (const active of plan.activeCases) {
      const diffs = diffConfigKeys(plan.sanitizedBaseline, active.config);
      expect(diffs).toEqual([active.factor]);
      expect(active.config[active.factor]).toBe(active.requestedValue);
    }
  });

  it('includes MSAA 16x when supported by format and skips it as unsupported_by_gpu otherwise', () => {
    const baseline = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);

    const with16x = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: makeCaps({
        maxSamples: 16,
        supportedMsaaTiersHalfFloat: [0, 2, 4, 8, 16],
        supportedMsaaTiersUnsignedByte: [0, 2, 4, 8, 16],
      }),
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });
    expect(with16x.activeCases.some((c) => c.factor === 'msaaSamples' && c.requestedValue === 16)).toBe(true);

    const without16x = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: makeCaps({
        maxSamples: 8,
        supportedMsaaTiersHalfFloat: [0, 2, 4, 8],
      }),
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });
    const skipped16 = without16x.skippedCases.find(
      (c) => c.factor === 'msaaSamples' && c.requestedValue === 16
    );
    expect(skipped16?.reason).toBe('unsupported_by_gpu');
  });

  it('skips BOTH aoMode=light and aoMode=gtao as ao_pass_unavailable when GTAO pass or HalfFloat or hardware GL is unavailable', () => {
    const baseline = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);

    for (const scenario of [
      { hasGtaoPass: false, caps: makeCaps() },
      { hasGtaoPass: true, caps: makeCaps({ supportsHalfFloatColorBuffer: false }) },
      { hasGtaoPass: true, caps: makeCaps({ isSoftwareGl: true }) },
    ]) {
      const plan = buildBenchmarkMatrixPlan({
        baselineConfig: baseline,
        capabilities: scenario.caps,
        hasGtaoPass: scenario.hasGtaoPass,
        mode: 'full',
        ofatScope: 'all',
      });
      const lightSkip = plan.skippedCases.find((c) => c.factor === 'aoMode' && c.requestedValue === 'light');
      const gtaoSkip = plan.skippedCases.find((c) => c.factor === 'aoMode' && c.requestedValue === 'gtao');
      expect(lightSkip?.reason).toBe('ao_pass_unavailable');
      expect(gtaoSkip?.reason).toBe('ao_pass_unavailable');
      expect(plan.activeCases.some((c) => c.factor === 'aoMode' && c.requestedValue !== 'off')).toBe(false);
    }
  });

  it('skips all bloomResolutionScale slots as baseline_bloom_disabled when baseline.bloomEnabled === false without enabling bloom', () => {
    const baseline: GraphicsConfig = {
      ...cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced),
      bloomEnabled: false,
    };
    const plan = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: makeCaps(),
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });

    const bloomActive = plan.activeCases.filter((c) => c.factor === 'bloomResolutionScale');
    const bloomSkipped = plan.skippedCases.filter((c) => c.factor === 'bloomResolutionScale');
    expect(bloomActive).toHaveLength(0);
    expect(bloomSkipped).toHaveLength(5);
    expect(bloomSkipped.every((s) => s.reason === 'baseline_bloom_disabled')).toBe(true);
    expect(plan.activeCases.every((c) => c.config.bloomEnabled === false)).toBe(true);
  });

  it('distinguishes sanitized_by_capabilities from unsupported_by_gpu and matches_baseline under software GL', () => {
    const baseline = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    const swCaps = makeCaps({
      isSoftwareGl: true,
      maxSamples: 0,
      supportedMsaaTiersHalfFloat: [0],
      supportedMsaaTiersUnsignedByte: [0],
      maxTextureSize: 1024,
    });
    const plan = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: swCaps,
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });

    // Software GL clamps volumetricRays -> false, particleDensity <= 35, renderScale <= 1.0
    const volTrue = plan.skippedCases.find((c) => c.factor === 'volumetricRays' && c.requestedValue === true);
    const pd100 = plan.skippedCases.find((c) => c.factor === 'particleDensity' && c.requestedValue === 100);
    const rs125 = plan.skippedCases.find((c) => c.factor === 'renderScale' && c.requestedValue === 1.25);
    const tex2048 = plan.skippedCases.find((c) => c.factor === 'textureResolution' && c.requestedValue === 2048);
    const msaa4 = plan.skippedCases.find((c) => c.factor === 'msaaSamples' && c.requestedValue === 4);

    expect(volTrue?.reason).toBe('sanitized_by_capabilities');
    expect(pd100?.reason).toBe('sanitized_by_capabilities');
    expect(rs125?.reason).toBe('sanitized_by_capabilities');
    expect(tex2048?.reason).toBe('unsupported_by_gpu');
    expect(msaa4?.reason).toBe('unsupported_by_gpu');
  });

  it('builds dynamic quick (extremes) vs full (all) matrices and respects pass diagnostic case bounds', () => {
    const baseline = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    const caps = makeCaps();

    const quickPlan = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: caps,
      hasGtaoPass: true,
      mode: 'quick',
      ofatScope: 'extremes',
    });
    const fullPlan = buildBenchmarkMatrixPlan({
      baselineConfig: baseline,
      capabilities: caps,
      hasGtaoPass: true,
      mode: 'full',
      ofatScope: 'all',
    });

    expect(quickPlan.evaluatedSlots).toBe(20);
    expect(quickPlan.activeCases.length).toBeLessThan(fullPlan.activeCases.length);
    expect(quickPlan.passDiagnosticCases.length).toBeLessThanOrEqual(2);
    expect(quickPlan.passDiagnosticCases.length).toBeGreaterThanOrEqual(1);
    expect(fullPlan.passDiagnosticCases.length).toBeLessThanOrEqual(4);
    expect(fullPlan.passDiagnosticCases.length).toBeGreaterThanOrEqual(2);
  });
});
