import { cloneGraphicsConfig, type GraphicsConfig } from './graphics-presets';
import type { ReactorGpuAuditBridge } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { QualityManagerStateSnapshot } from '../../../components/reactor/modules/reactor-quality-manager';
import type {
  MaliConfigDiffEntry,
  MaliDualConfigAudit,
  MaliExcludedFactorNote,
  MaliIsolationReport,
  MaliVariantDefinition,
} from './mali-isolation.types';

export const MALI_ISOLATION_VARIANTS: readonly MaliVariantDefinition[] = [
  {
    id: 'V1',
    label: 'targetDpr = 1.0',
    category: 'Resolution',
    parameterSummary: 'targetDpr: 1.0',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { targetDpr: 1.0 },
    isDprProbe: true,
  },
  {
    id: 'V2',
    label: 'renderScale = 0.85',
    category: 'Resolution',
    parameterSummary: 'renderScale: 0.85',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { renderScale: 0.85 },
  },
  {
    id: 'V3',
    label: 'renderScale = 0.75',
    category: 'Resolution',
    parameterSummary: 'renderScale: 0.75',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { renderScale: 0.75 },
  },
  {
    id: 'V4',
    label: 'aoMode = off',
    category: 'PostFX / AO',
    parameterSummary: 'aoMode: off',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { aoMode: 'off' },
  },
  {
    id: 'V5',
    label: 'shadowQuality = off',
    category: 'Shadows & Lighting',
    parameterSummary: 'shadowQuality: off',
    isCoupled: true,
    coupledFactorNote:
      'Coupled: disables shadow map & PCF filtering and switches 5 studio lights from shadowed to standard shading.',
    configPatch: { shadowQuality: 'off' },
  },
  {
    id: 'V6',
    label: 'volumetricRays = false',
    category: 'Shader / Volumetrics',
    parameterSummary: 'volumetricRays: false',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { volumetricRays: false },
  },
  {
    id: 'V7',
    label: 'bloomEnabled = false',
    category: 'PostFX / Bloom',
    parameterSummary: 'bloomEnabled: false',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { bloomEnabled: false },
  },
  {
    id: 'V8',
    label: 'msaaSamples = 0',
    category: 'Antialiasing',
    parameterSummary: 'msaaSamples: 0',
    isCoupled: true,
    coupledFactorNote:
      'Coupled (Single-Resolve MSAA): removes multisampled sceneMsaaTarget & fullscreen CopyShader resolve quad, moving depthBuffer onto composer RT1/RT2; FXAA remains off if fxaaEnabled is false.',
    configPatch: { msaaSamples: 0 },
  },
  {
    id: 'V9',
    label: 'dynamicPointLights = eco',
    category: 'Lighting',
    parameterSummary: 'dynamicPointLights: eco',
    isCoupled: true,
    coupledFactorNote:
      'Coupled: hides RectAreaLight/chamber/rim/perimeter point lights and switches 5 studio lights to eco mode.',
    configPatch: { dynamicPointLights: 'eco' },
  },
  {
    id: 'V10',
    label: 'particleDensity = 25',
    category: 'Geometry / Particles',
    parameterSummary: 'particleDensity: 25',
    isCoupled: false,
    coupledFactorNote: null,
    configPatch: { particleDensity: 25 },
  },
  {
    id: 'V11',
    label: 'glslPlasmaShader = false',
    category: 'Core Shader',
    parameterSummary: 'glslPlasmaShader: false',
    isCoupled: true,
    coupledFactorNote:
      'Coupled: disables custom core GLSL shaders, adjusts outer shell roughness/metalness, and disables coreSpillLight.',
    configPatch: { glslPlasmaShader: false },
  },
] as const;

export const MALI_EXCLUDED_FACTORS: readonly MaliExcludedFactorNote[] = [
  {
    factor: 'shockwavesEnabled',
    reason:
      'Modifies energyWaveMat opacity scalar only while keeping the mesh draw call active; cannot isolate render-pass cost.',
  },
  {
    factor: 'sphericalHarmonics',
    reason: 'Zero runtime reads in src/renderer/components/reactor/**.',
  },
] as const;

export function buildMaliVariantConfig(
  savedConfig: GraphicsConfig,
  variant: MaliVariantDefinition
): GraphicsConfig {
  const cloned = cloneGraphicsConfig(savedConfig);
  return {
    ...cloned,
    ...variant.configPatch,
  };
}

export function computeBaselineFingerprint(cfg: GraphicsConfig): string {
  const keys = Object.keys(cfg).sort() as Array<keyof GraphicsConfig>;
  return keys.map((k) => `${String(k)}=${JSON.stringify(cfg[k])}`).join('|');
}

export function computeDualConfigAudit(params: {
  savedPreset: string;
  savedConfig: GraphicsConfig;
  preRunEffectiveConfig: GraphicsConfig;
  qmSnapshot: QualityManagerStateSnapshot;
}): MaliDualConfigAudit {
  const saved = cloneGraphicsConfig(params.savedConfig);
  const effective = cloneGraphicsConfig(params.preRunEffectiveConfig);
  const diffs: MaliConfigDiffEntry[] = [];
  const keys = Object.keys(saved) as Array<keyof GraphicsConfig>;
  for (const field of keys) {
    if (JSON.stringify(saved[field]) !== JSON.stringify(effective[field])) {
      diffs.push({
        field,
        savedValue: saved[field],
        effectiveValue: effective[field],
      });
    }
  }
  const overrides = { ...params.qmSnapshot.adaptiveOverrides };
  const hasAdaptiveOverrideKeys = Object.values(overrides).some((v) => v !== undefined && v !== null);
  const preRunAdaptiveDriftDetected =
    params.qmSnapshot.currentStep > 0 ||
    hasAdaptiveOverrideKeys ||
    diffs.length > 0;

  return {
    savedPreset: params.savedPreset,
    savedConfig: saved,
    preRunEffectiveConfig: effective,
    preRunAdaptiveOverrides: overrides,
    preRunAdaptiveStep: params.qmSnapshot.currentStep,
    preRunAdaptiveReason: params.qmSnapshot.activeReason,
    savedVsEffectiveDiffs: diffs,
    preRunAdaptiveDriftDetected,
    baselineFingerprint: computeBaselineFingerprint(saved),
  };
}

export function createEmptyDualConfigAudit(
  cfg: GraphicsConfig,
  preset: string
): MaliDualConfigAudit {
  const safe = cloneGraphicsConfig(cfg);
  return {
    savedPreset: preset,
    savedConfig: safe,
    preRunEffectiveConfig: safe,
    preRunAdaptiveOverrides: {},
    preRunAdaptiveStep: 0,
    preRunAdaptiveReason: null,
    savedVsEffectiveDiffs: [],
    preRunAdaptiveDriftDetected: false,
    baselineFingerprint: '',
  };
}

export function buildMaliEnvironmentInfo(
  gpuBridge: ReactorGpuAuditBridge | null,
  initialMode: 'frame' | 'pass_diagnostic' | null,
  runtimeMode: 'frame' | null
) {
  const caps = gpuBridge?.capabilities;
  const disp = gpuBridge?.getDisplayRefreshState?.() ?? null;
  const raf = gpuBridge?.getObservedRafCadence?.() ?? null;
  return {
    gpuVendor: gpuBridge?.vendor ?? 'unavailable',
    gpuRenderer: gpuBridge?.renderer ?? 'unavailable',
    isWebGL2: Boolean(caps?.isWebGL2),
    isSoftwareGl: Boolean(caps?.isSoftwareGl),
    maxSamples: caps?.maxSamples ?? 0,
    maxTextureSize: caps?.maxTextureSize ?? 0,
    maxAnisotropy: caps?.maxAnisotropy ?? 0,
    supportsHalfFloatColorBuffer: Boolean(caps?.supportsHalfFloatColorBuffer),
    gpuTimerSupported: Boolean(caps?.supportsDisjointTimerQuery),
    initialGpuTimingMode: initialMode,
    runtimeGpuTimingModeDuringRun: runtimeMode,
    displayRefreshStatus: disp?.status ?? null,
    displayRefreshHz: disp?.hz ?? null,
    observedRafHz: raf?.hz ?? null,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
  };
}

export function createFailedPreflightReport(params: {
  schemaVersion: MaliIsolationReport['schemaVersion'];
  reportId: string;
  generatedAtIso: string;
  totalDurationMs: number;
  abortReason: string;
  gpuBridge: ReactorGpuAuditBridge | null;
  initialTimingMode: 'frame' | 'pass_diagnostic' | null;
  savedConfig: GraphicsConfig;
  savedPreset: string;
}): MaliIsolationReport {
  return {
    schemaVersion: params.schemaVersion,
    reportId: params.reportId,
    generatedAtIso: params.generatedAtIso,
    totalDurationMs: params.totalDurationMs,
    runState: 'failed',
    outcomeStatus: 'aborted_or_failed',
    abortReason: params.abortReason,
    environment: buildMaliEnvironmentInfo(params.gpuBridge, params.initialTimingMode, null),
    baselineAudit: createEmptyDualConfigAudit(params.savedConfig, params.savedPreset),
    excludedFactors: [...MALI_EXCLUDED_FACTORS],
    steps: [],
    screeningResults: [],
    confirmatoryCandidates: [],
    confirmatoryResults: [],
    rankedConfirmedBottlenecks: [],
    restorationStatus: 'PASS',
    restorationSteps: [],
    restorationErrors: [],
    warnings: [params.abortReason],
  };
}

export function createSkippedDprScreeningResult(params: {
  variant: MaliVariantDefinition;
  baselineTargetDpr: GraphicsConfig['targetDpr'];
  variantTargetDpr: GraphicsConfig['targetDpr'];
  prevBase: {
    stepId: string;
    effectiveDpr: number;
    drawingBufferWidth: number;
    drawingBufferHeight: number;
    p50FrameMs: number | null;
  };
  variantEffectiveDpr: number;
  variantW: number;
  variantH: number;
  areaDeltaPercent: number;
}): import('./mali-isolation.types').MaliVariantScreeningResult {
  const { variant, prevBase } = params;
  return {
    variantId: variant.id,
    label: variant.label,
    category: variant.category,
    parameterSummary: variant.parameterSummary,
    isCoupled: variant.isCoupled,
    coupledFactorNote: variant.coupledFactorNote,
    status: 'SKIPPED',
    skipReason: 'effective_dpr_unchanged',
    dprProbeDetails: {
      baselineTargetDpr: params.baselineTargetDpr,
      variantTargetDpr: params.variantTargetDpr,
      baselineEffectiveDpr: prevBase.effectiveDpr,
      variantEffectiveDpr: params.variantEffectiveDpr,
      baselineDrawingBufferWidth: prevBase.drawingBufferWidth,
      baselineDrawingBufferHeight: prevBase.drawingBufferHeight,
      variantDrawingBufferWidth: params.variantW,
      variantDrawingBufferHeight: params.variantH,
      drawingBufferAreaDeltaPercent: params.areaDeltaPercent,
    },
    baselinePreStepId: prevBase.stepId,
    variantStepId: null,
    baselinePostStepId: null,
    baselinePreP50Ms: prevBase.p50FrameMs,
    baselinePostP50Ms: null,
    pairedBaselineP50Ms: null,
    variantP50Ms: null,
    deltaMedianMs: null,
    deltaPercent: null,
    fpsBeforeMedian: null,
    fpsAfterMedian: null,
    deltaFps: null,
    pairSpreadMs: null,
    noiseFloorMs: null,
    significanceThresholdMs: null,
    baselineDriftRatio: null,
    measurementReliable: false,
    unreliableReasons: ['effective_dpr_unchanged'],
    significantCandidate: false,
    cpuUpdateDeltaMs: null,
    cpuSubmitDeltaMs: null,
    unaccountedGapChangeMs: null,
    drawCallsDelta: null,
    memoryTargetInfo: null,
  };
}

export function formatMaliReportMarkdown(report: MaliIsolationReport): string {
  const lines: string[] = [
    `# ARC-100 Mali-G57 Bottleneck Isolation Report (${report.schemaVersion})`,
    `- Report ID: ${report.reportId} | Generated: ${report.generatedAtIso}`,
    `- Run State: ${report.runState} (${report.outcomeStatus}) | Restoration: ${report.restorationStatus}`,
    `- GPU: ${report.environment.gpuRenderer} (WebGL2=${report.environment.isWebGL2}, maxSamples=${report.environment.maxSamples}, timer=${report.environment.gpuTimerSupported})`,
    `- Baseline Preset: ${report.baselineAudit.savedPreset} (adaptiveDrift=${report.baselineAudit.preRunAdaptiveDriftDetected})`,
  ];
  if (report.abortReason) lines.push(`- Abort Reason: ${report.abortReason}`);
  lines.push('', '## Confirmed Bottlenecks');
  if (report.rankedConfirmedBottlenecks.length === 0) {
    lines.push('No statistically confirmed bottleneck exceeding noise floor.');
  } else {
    for (const item of report.rankedConfirmedBottlenecks) {
      lines.push(
        `${item.rank}. ${item.variantId} (${item.label}): avg delta=${item.averagedConfirmedDeltaMs ?? 'null'} ms ` +
        `[screen=${item.screeningDeltaMedianMs ?? 'null'} ms (${item.screeningDeltaPercent ?? 'null'}%), ` +
        `confirm=${item.confirmatoryDeltaMedianMs ?? 'null'} ms (${item.confirmatoryDeltaPercent ?? 'null'}%)]` +
        (item.isCoupled && item.coupledFactorNote ? ` — ${item.coupledFactorNote}` : '')
      );
    }
  }
  lines.push('', '## Screening Results (B -> V -> B)');
  for (const r of report.screeningResults) {
    lines.push(
      `- ${r.variantId} ${r.label}: status=${r.status}, baseP50=${r.pairedBaselineP50Ms ?? 'null'} ms, ` +
      `varP50=${r.variantP50Ms ?? 'null'} ms, delta=${r.deltaMedianMs ?? 'null'} ms (${r.deltaPercent ?? 'null'}%), ` +
      `threshold=${r.significanceThresholdMs ?? 'null'} ms${r.skipReason ? ` (${r.skipReason})` : ''}`
    );
  }
  return lines.join('\n');
}

