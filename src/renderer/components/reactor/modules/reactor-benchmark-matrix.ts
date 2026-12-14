import {
  cloneGraphicsConfig,
  type GraphicsConfig,
} from '../../../features/settings/logic/graphics-presets';
import {
  resolveSupportedMsaaForFormat,
  sanitizeConfigForCapabilities,
  type GpuCapabilities,
  type SupportedMsaaTier,
} from './reactor-gpu-capabilities';
import type {
  BenchmarkMatrixPlan,
  BenchmarkOfatCasePlan,
  BenchmarkOfatFactorId,
  BenchmarkOfatScope,
  BenchmarkPassDiagnosticCasePlan,
  BenchmarkSkippedCase,
  BenchmarkSuiteMode,
} from './reactor-benchmark.types';

interface FactorCatalogEntry<K extends BenchmarkOfatFactorId = BenchmarkOfatFactorId> {
  factor: K;
  allValues: ReadonlyArray<GraphicsConfig[K]>;
  resolveExtremes: (
    sanitizedBaseline: GraphicsConfig,
    caps: GpuCapabilities
  ) => ReadonlyArray<GraphicsConfig[K]>;
}

function getHighestSupportedMsaa(
  precision: GraphicsConfig['colorBufferPrecision'],
  caps: GpuCapabilities
): SupportedMsaaTier {
  const tiers: readonly SupportedMsaaTier[] = [16, 8, 4, 2];
  for (const tier of tiers) {
    if (resolveSupportedMsaaForFormat(tier, precision, caps) === tier) {
      return tier;
    }
  }
  return 0;
}

export const OFAT_FACTOR_CATALOG: ReadonlyArray<FactorCatalogEntry> = [
  {
    factor: 'renderScale',
    allValues: [0.75, 0.85, 0.95, 1.0, 1.15, 1.25],
    resolveExtremes: () => [0.75, 1.25],
  },
  {
    factor: 'msaaSamples',
    allValues: [0, 2, 4, 8, 16],
    resolveExtremes: (base, caps) => {
      const highest = getHighestSupportedMsaa(base.colorBufferPrecision, caps);
      return highest > 0 ? [0, highest] : [0, 2];
    },
  },
  {
    factor: 'aoMode',
    allValues: ['off', 'light', 'gtao'],
    resolveExtremes: () => ['off', 'gtao'],
  },
  {
    factor: 'shadowQuality',
    allValues: ['off', 'contact', 'soft1024', 'soft2048'],
    resolveExtremes: () => ['off', 'soft2048'],
  },
  {
    factor: 'bloomResolutionScale',
    allValues: [0.35, 0.5, 0.65, 0.8, 1.0],
    resolveExtremes: () => [0.35, 1.0],
  },
  {
    factor: 'dynamicPointLights',
    allValues: ['eco', 'standard', 'full'],
    resolveExtremes: () => ['eco', 'full'],
  },
  {
    factor: 'volumetricRays',
    allValues: [false, true],
    resolveExtremes: () => [false, true],
  },
  {
    factor: 'particleDensity',
    allValues: [0, 25, 50, 60, 100],
    resolveExtremes: () => [0, 100],
  },
  {
    factor: 'textureResolution',
    allValues: [256, 512, 1024, 2048],
    resolveExtremes: (_base, caps) => [256, caps.maxTextureSize >= 2048 ? 2048 : 1024],
  },
  {
    factor: 'pmremQuality',
    allValues: ['eco', 'standard', 'high'],
    resolveExtremes: () => ['eco', 'high'],
  },
];

export const TOTAL_OFAT_CATALOG_SLOTS = OFAT_FACTOR_CATALOG.reduce(
  (sum, entry) => sum + entry.allValues.length,
  0
);

function formatFactorValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  return String(value);
}

function makeCaseId(factor: BenchmarkOfatFactorId, value: unknown): string {
  return `OFAT-${factor}-${formatFactorValue(value)}`;
}

function makeCaseLabel(factor: BenchmarkOfatFactorId, value: unknown): string {
  return `${factor}=${formatFactorValue(value)}`;
}

function buildConfigFingerprint(cfg: GraphicsConfig): string {
  return [
    cfg.renderScale,
    cfg.msaaSamples,
    cfg.fxaaEnabled ? 1 : 0,
    cfg.aoMode,
    cfg.shadowQuality,
    cfg.bloomEnabled ? 1 : 0,
    cfg.bloomResolutionScale,
    cfg.dynamicPointLights,
    cfg.volumetricRays ? 1 : 0,
    cfg.particleDensity,
    cfg.textureResolution,
    cfg.pmremQuality,
    cfg.colorBufferPrecision,
    cfg.dofEnabled ? 1 : 0,
  ].join('|');
}

function evaluateSingleOfatSlot<K extends BenchmarkOfatFactorId>(
  factor: K,
  value: GraphicsConfig[K],
  sanitizedBaseline: GraphicsConfig,
  caps: GpuCapabilities,
  hasGtaoPass: boolean
): { active?: BenchmarkOfatCasePlan; skipped?: BenchmarkSkippedCase } {
  const id = makeCaseId(factor, value);
  const label = makeCaseLabel(factor, value);

  if (factor === 'bloomResolutionScale' && !sanitizedBaseline.bloomEnabled) {
    return {
      skipped: {
        id,
        label,
        factor,
        requestedValue: value,
        reason: 'baseline_bloom_disabled',
        detail: 'Baseline has bloomEnabled=false; skipping bloomResolutionScale without altering bloomEnabled',
      },
    };
  }

  if (factor === 'aoMode' && value !== 'off') {
    if (!hasGtaoPass || !caps.supportsHalfFloatColorBuffer || caps.isSoftwareGl) {
      return {
        skipped: {
          id,
          label,
          factor,
          requestedValue: value,
          reason: 'ao_pass_unavailable',
          detail: 'GTAOPass is unavailable (requires hardware WebGL2 HalfFloat and initialized gtaoPass)',
        },
      };
    }
  }

  if (factor === 'msaaSamples' && typeof value === 'number' && value > 0) {
    const resolved = resolveSupportedMsaaForFormat(value, sanitizedBaseline.colorBufferPrecision, caps);
    if (resolved !== value) {
      return {
        skipped: {
          id,
          label,
          factor,
          requestedValue: value,
          reason: 'unsupported_by_gpu',
          detail: `MSAA ${value}x unsupported for ${sanitizedBaseline.colorBufferPrecision} (resolved=${resolved}x)`,
        },
      };
    }
  }

  if (factor === 'shadowQuality' && value !== 'off' && !caps.supportsShadows) {
    return {
      skipped: {
        id,
        label,
        factor,
        requestedValue: value,
        reason: 'unsupported_by_gpu',
        detail: 'Shadows unsupported by detected GPU capabilities',
      },
    };
  }

  if (factor === 'textureResolution' && typeof value === 'number' && value > caps.maxTextureSize) {
    return {
      skipped: {
        id,
        label,
        factor,
        requestedValue: value,
        reason: 'unsupported_by_gpu',
        detail: `Texture tier ${value}px exceeds maxTextureSize=${caps.maxTextureSize}`,
      },
    };
  }

  const candidate = cloneGraphicsConfig(sanitizedBaseline);
  (candidate as Record<BenchmarkOfatFactorId, unknown>)[factor] = value;
  const sanitizedCandidate = sanitizeConfigForCapabilities(candidate, caps);

  if (sanitizedCandidate[factor] !== value) {
    return {
      skipped: {
        id,
        label,
        factor,
        requestedValue: value,
        reason: 'sanitized_by_capabilities',
        detail: `Requested ${label} was clamped to ${formatFactorValue(sanitizedCandidate[factor])} by capability policy`,
      },
    };
  }

  if (sanitizedCandidate[factor] === sanitizedBaseline[factor]) {
    return {
      skipped: {
        id,
        label,
        factor,
        requestedValue: value,
        reason: 'matches_baseline',
        detail: `Matches sanitized baseline (${label})`,
      },
    };
  }

  return {
    active: {
      id,
      label,
      factor,
      requestedValue: value,
      config: sanitizedCandidate,
    },
  };
}

function buildPassDiagnosticCases(
  mode: BenchmarkSuiteMode,
  sanitizedBaseline: GraphicsConfig,
  activeOfatCases: BenchmarkOfatCasePlan[]
): BenchmarkPassDiagnosticCasePlan[] {
  const maxCases = mode === 'quick' ? 2 : 4;
  const result: BenchmarkPassDiagnosticCasePlan[] = [];
  const seen = new Set<string>();

  const pushUnique = (plan: BenchmarkPassDiagnosticCasePlan) => {
    if (result.length >= maxCases) return;
    const fp = buildConfigFingerprint(plan.config);
    if (seen.has(fp)) return;
    seen.add(fp);
    result.push(plan);
  };

  pushUnique({
    id: 'PASS-baseline',
    label: 'Pass Diag: Baseline',
    sourceCaseId: 'baseline',
    config: cloneGraphicsConfig(sanitizedBaseline),
  });

  const preferredIds: string[] = [
    'OFAT-aoMode-gtao',
    'OFAT-aoMode-off',
    'OFAT-bloomResolutionScale-1',
    'OFAT-bloomResolutionScale-0.35',
    'OFAT-msaaSamples-0',
    'OFAT-renderScale-1.25',
    'OFAT-renderScale-0.75',
  ];

  for (const preferredId of preferredIds) {
    if (result.length >= maxCases) break;
    const found = activeOfatCases.find((c) => c.id === preferredId);
    if (found) {
      pushUnique({
        id: `PASS-${found.factor}-${formatFactorValue(found.requestedValue)}`,
        label: `Pass Diag: ${found.label}`,
        sourceCaseId: found.id,
        config: cloneGraphicsConfig(found.config),
      });
    }
  }

  return result;
}

export function buildBenchmarkMatrixPlan(params: {
  baselineConfig: GraphicsConfig;
  capabilities: GpuCapabilities;
  hasGtaoPass: boolean;
  mode: BenchmarkSuiteMode;
  ofatScope?: BenchmarkOfatScope;
}): BenchmarkMatrixPlan {
  const scope: BenchmarkOfatScope =
    params.ofatScope ?? (params.mode === 'quick' ? 'extremes' : 'all');
  const sanitizedBaseline = sanitizeConfigForCapabilities(
    params.baselineConfig,
    params.capabilities
  );

  const activeCases: BenchmarkOfatCasePlan[] = [];
  const skippedCases: BenchmarkSkippedCase[] = [];
  let evaluatedSlots = 0;

  for (const entry of OFAT_FACTOR_CATALOG) {
    const rawValues =
      scope === 'extremes'
        ? entry.resolveExtremes(sanitizedBaseline, params.capabilities)
        : entry.allValues;

    const uniqueValues: Array<GraphicsConfig[BenchmarkOfatFactorId]> = [];
    for (const v of rawValues) {
      if (!uniqueValues.includes(v)) uniqueValues.push(v);
    }

    for (const value of uniqueValues) {
      evaluatedSlots += 1;
      const evaluated = evaluateSingleOfatSlot(
        entry.factor,
        value,
        sanitizedBaseline,
        params.capabilities,
        params.hasGtaoPass
      );
      if (evaluated.active) activeCases.push(evaluated.active);
      if (evaluated.skipped) skippedCases.push(evaluated.skipped);
    }
  }

  const passDiagnosticCases = buildPassDiagnosticCases(
    params.mode,
    sanitizedBaseline,
    activeCases
  );

  return {
    scope,
    totalCatalogSlots: TOTAL_OFAT_CATALOG_SLOTS,
    evaluatedSlots,
    sanitizedBaseline,
    activeCases,
    skippedCases,
    passDiagnosticCases,
  };
}
