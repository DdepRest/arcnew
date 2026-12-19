import { describe, it, expect, vi } from 'vitest';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from './graphics-presets';
import {
  LIGHTING_ISOLATION_MATRIX,
  L_ALL_PERIPH_VARIANT,
  shouldTriggerPeripheralBundle,
  validateLightingPreflight,
  verifyLightingPinFingerprint,
} from './lighting-isolation-matrix';
import {
  MAX_LIGHTING_CONFIRMATORY_CANDIDATES,
  aggregateLightingStepSamples,
  createSkippedLightingScreeningResult,
  evaluateLightingPairedScreening,
  selectLightingConfirmatoryCandidates,
} from './lighting-isolation-stats';
import { formatLightingReportMarkdown } from './lighting-isolation-report';
import { executeTransactionalRestorationR1ToR8 } from './unified-gpu-diagnostics-restoration';
import {
  getDiagnosticLockOwner,
  isTransientGraphicsLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from './diagnostic-execution-lock';
import { getActiveBottleneckStage } from '../composables/useRenderBottleneckDiag';
import type { DiagnosticFrameSampleEvent } from '../../../components/reactor/modules/reactor-diagnostics-types';
import type { ReactorLightingGroupSnapshot } from '../../../components/reactor/modules/reactor-lighting-diag-override';
import {
  LIGHTING_ISOLATION_SCHEMA_VERSION,
  type LightingIsolationReport,
  type LightingVariantScreeningResult,
} from './lighting-isolation.types';

function makeEvents(count: number, frameMs: number): DiagnosticFrameSampleEvent[] {
  return Array.from({ length: count }, (_, i) => ({
    nowMs: i * frameMs,
    gpuTimingMode: 'frame',
    rawFrameIntervalMs: frameMs,
    boundedFrameIntervalMs: frameMs,
    activeRenderExclusionReason: null,
    isRenderSampleValid: true,
    cpuUpdateMs: 1.5,
    cpuSubmitMs: 2.0,
    particleCount: 1000,
    drawCalls: 42,
    cpuLoadPercent: 20,
    gpuLoadPercent: 60,
  }));
}

function makeLightingSnap(enabledCounts?: Partial<Record<string, number>>): ReactorLightingGroupSnapshot {
  const mkGroup = (groupId: any, totalCount: number) => {
    const enabledCount = enabledCounts?.[groupId] ?? totalCount;
    return {
      groupId,
      totalCount,
      enabledCount,
      avgIntensity: enabledCount > 0 ? 1 : 0,
      maxIntensity: enabledCount > 0 ? 1 : 0,
      color: { r: 0.5, g: 0.5, b: 0.5 },
      entries: Array.from({ length: totalCount }, (_, i) => ({
        visible: i < enabledCount,
        intensity: i < enabledCount ? 1 : 0,
        color: { r: 0.5, g: 0.5, b: 0.5 },
        castShadow: false,
      })),
    };
  };
  const mkStudio = (id: any) => ({ id, visible: true, intensity: 1, castShadow: id === 'keyLight' });
  return {
    activeLightCounts: { hemisphere: 1, directional: 4, point: 13, rectArea: 3, totalVisible: 21, totalInScene: 21 },
    studioLights: {
      hemiLight: mkStudio('hemiLight'),
      keyLight: mkStudio('keyLight'),
      fillLight: mkStudio('fillLight'),
      topSpot: mkStudio('topSpot'),
      neutralRimLight: mkStudio('neutralRimLight'),
    },
    groups: {
      trenchRectLights: mkGroup('trenchRectLights', 3),
      trenchLights: mkGroup('trenchLights', 3),
      vertexLights: mkGroup('vertexLights', 3),
      outerClampLights: mkGroup('outerClampLights', 3),
      coreLight: mkGroup('coreLight', 1),
      coreSpillLight: mkGroup('coreSpillLight', 1),
      innerChamberLight: mkGroup('innerChamberLight', 1),
      rimLight: mkGroup('rimLight', 1),
    },
  };
}

function makeScreeningRow(
  overrides: Partial<LightingVariantScreeningResult>
): LightingVariantScreeningResult {
  return {
    lightingVariantId: 'L2',
    label: 'Test',
    targetGroupId: 'trenchLights',
    lightType: 'PointLight',
    lightCount: 3,
    role: 'performance_ofat',
    isCoupled: false,
    coupledFactorNote: null,
    status: 'MEASURED',
    skipReason: null,
    baselinePreStepId: 'B0',
    variantStepId: 'L2',
    baselinePostStepId: 'B1',
    baselinePreP50Ms: 25,
    baselinePostP50Ms: 25,
    pairedBaselineP50Ms: 25,
    variantP50Ms: 20,
    deltaMedianMs: 5,
    deltaPercent: 20,
    fpsBeforeMedian: 40,
    fpsAfterMedian: 50,
    deltaFps: 10,
    pairSpreadMs: 0,
    noiseFloorMs: 0.5,
    significanceThresholdMs: 1.25,
    baselineDriftRatio: 0,
    measurementReliable: true,
    unreliableReasons: [],
    significantCandidate: true,
    cpuUpdateDeltaMs: 0,
    cpuSubmitDeltaMs: 0,
    unaccountedGapChangeMs: 5,
    drawCallsDelta: 0,
    ...overrides,
  };
}

describe('ARC-107 Lighting Isolation Logic', () => {
  it('registers lighting-isolation-diag as transient graphics lock owner', () => {
    expect(isTransientGraphicsLockOwner('lighting-isolation-diag')).toBe(true);
    expect(tryAcquireDiagnosticExecutionLock('lighting-isolation-diag')).toBe(true);
    expect(getDiagnosticLockOwner()).toBe('lighting-isolation-diag');
    releaseDiagnosticExecutionLock('lighting-isolation-diag');
    expect(getDiagnosticLockOwner()).toBeNull();
  });

  it('defines L1-L8 performance_ofat, L9-L10 radiometric_control, and L_ALL_PERIPH coupled_control', () => {
    expect(LIGHTING_ISOLATION_MATRIX.filter((v) => v.role === 'performance_ofat').length).toBe(8);
    expect(LIGHTING_ISOLATION_MATRIX.filter((v) => v.role === 'radiometric_control').map((v) => v.id)).toEqual([
      'L9',
      'L10',
    ]);
    expect(L_ALL_PERIPH_VARIANT.role).toBe('coupled_control');
    expect(L_ALL_PERIPH_VARIANT.isCoupled).toBe(true);
  });

  it('refuses preflight if dynamicPointLights !== full or required group lights are disabled', () => {
    const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const eco = cloneGraphicsConfig(GRAPHICS_PRESETS.Eco);
    expect(
      validateLightingPreflight({
        savedConfig: ultra,
        effectiveConfig: ultra,
        lightingSnapshot: makeLightingSnap(),
      })
    ).toBeNull();
    expect(
      validateLightingPreflight({
        savedConfig: eco,
        effectiveConfig: ultra,
        lightingSnapshot: makeLightingSnap(),
      })
    ).toMatch(/dynamicPointLights/);
    expect(
      validateLightingPreflight({
        savedConfig: ultra,
        effectiveConfig: ultra,
        lightingSnapshot: makeLightingSnap({ vertexLights: 2 }),
      })
    ).toMatch(/vertexLights/);
  });

  it('detects CONFIG_DRIFT via verifyLightingPinFingerprint', () => {
    const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const base = {
      effectiveConfig: ultra,
      effectiveDpr: 2,
      effectiveRenderScale: 1,
      drawingBufferWidth: 1200,
      drawingBufferHeight: 800,
      memoryTargetInfo: null,
      enabledPassLabels: ['BloomPass'],
    };
    expect(verifyLightingPinFingerprint(base, { ...base }).ok).toBe(true);
    const drifted = verifyLightingPinFingerprint(base, {
      ...base,
      effectiveConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Eco),
      effectiveDpr: 1,
    });
    expect(drifted.ok).toBe(false);
    expect(drifted.diffs.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps gpuTimeMs null when unsupported and p95/p99 null with < 120 samples', () => {
    const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const step = aggregateLightingStepSamples({
      stepId: 'B0',
      kind: 'baseline',
      lightingVariantId: null,
      role: 'baseline',
      label: 'Baseline',
      overrideApplied: null,
      appliedConfig: ultra,
      effectiveConfig: ultra,
      effectiveDpr: 1,
      effectiveRenderScale: 1,
      drawingBufferWidth: 800,
      drawingBufferHeight: 600,
      memoryTargetInfo: null,
      enabledPassLabels: [],
      lightingSnapshot: makeLightingSnap(),
      events: makeEvents(45, 25),
      startSnap: null,
      endSnap: null,
      textureReadiness: 'READY',
      textureWaitMs: 0,
      warmupFrames: 12,
      warmupDurationMs: 2000,
      measurementElapsedMs: 4500,
      minValidSamples: 40,
      gpuTimerSupported: false,
      trianglesLast: 1000,
    });
    expect(step.gpuTimeMs).toBeNull();
    expect(step.p95FrameMs).toBeNull();
    expect(step.p99FrameMs).toBeNull();
    expect(step.p50FrameMs).toBe(25);
    expect(step.lightingVariantId).toBeNull();
    expect(step.stepReliable).toBe(true);
  });

  it('clamps selectLightingConfirmatoryCandidates, reverses order, and excludes L9/L10/L_ALL_PERIPH', () => {
    expect(MAX_LIGHTING_CONFIRMATORY_CANDIDATES).toBe(3);
    const rows = [
      makeScreeningRow({ lightingVariantId: 'L1', deltaMedianMs: 2.5 }),
      makeScreeningRow({ lightingVariantId: 'L2', deltaMedianMs: 6.0 }),
      makeScreeningRow({ lightingVariantId: 'L3', deltaMedianMs: 4.0 }),
      makeScreeningRow({ lightingVariantId: 'L4', deltaMedianMs: 5.0 }),
      makeScreeningRow({ lightingVariantId: 'L9', role: 'radiometric_control', deltaMedianMs: 99 }),
      makeScreeningRow({ lightingVariantId: 'L10', role: 'radiometric_control', deltaMedianMs: 98 }),
      makeScreeningRow({ lightingVariantId: 'L_ALL_PERIPH', role: 'coupled_control', isCoupled: true, deltaMedianMs: 97 }),
    ];
    // Top 3 descending are L2(6), L4(5), L3(4) -> reversed for Stage 2: L3, L4, L2
    expect(selectLightingConfirmatoryCandidates(rows, 10).map((r) => r.lightingVariantId)).toEqual([
      'L3',
      'L4',
      'L2',
    ]);
    expect(selectLightingConfirmatoryCandidates(rows, 0)).toEqual([]);
    expect(selectLightingConfirmatoryCandidates(rows, Number.NaN).length).toBe(3);
  });

  it('triggers L_ALL_PERIPH only when L2/L3/L4 is significant and reliable', () => {
    expect(
      shouldTriggerPeripheralBundle([makeScreeningRow({ lightingVariantId: 'L5', deltaMedianMs: 8 })])
    ).toBe(false);
    expect(
      shouldTriggerPeripheralBundle([
        makeScreeningRow({ lightingVariantId: 'L3', measurementReliable: false, deltaMedianMs: 8 }),
      ])
    ).toBe(false);
    expect(
      shouldTriggerPeripheralBundle([makeScreeningRow({ lightingVariantId: 'L4', deltaMedianMs: 4 })])
    ).toBe(true);
  });

  it('clears all 3 transient getters in R3, restores preRunLightingSnapshot after R5, and audits in R8', () => {
    const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const preSnap = makeLightingSnap();
    let liveSnap = makeLightingSnap({ trenchLights: 0, rimLight: 0 });
    let transientCfg: any = cloneGraphicsConfig(ultra);
    let transientLightOv: any = { groupEnabled: { trenchLights: false } };
    let frozenEnergy: any = { state: 'idle' };
    const callOrder: string[] = [];

    const capturePort: any = {
      acquireValidationRenderGate: () => () => {},
      isValidationRenderGateActive: () => false,
      acquireQualityWatcherSuppression: () => () => {},
      isQualityWatcherSuppressed: () => false,
      setTransientDiagnosticConfig: vi.fn((v) => { callOrder.push('clearCfg'); transientCfg = v; }),
      getTransientDiagnosticConfig: () => transientCfg,
      setTransientLightingOverride: vi.fn((v) => { callOrder.push('clearLightOv'); transientLightOv = v; }),
      getTransientLightingOverride: () => transientLightOv,
      setDiagnosticFrozenEnergyState: vi.fn((v) => { callOrder.push('clearFrozen'); frozenEnergy = v; }),
      getDiagnosticFrozenEnergyState: () => frozenEnergy,
      getLightingGroupSnapshot: () => liveSnap,
      restoreLightingGroupSnapshot: vi.fn((snap) => { callOrder.push('restoreLightSnap'); liveSnap = snap; }),
      getQualityManagerSnapshot: () => ({
        baseConfig: cloneGraphicsConfig(ultra),
        showcaseOverrideActive: false,
        transientDiagnosticConfig: null,
        currentStep: 0,
        adaptiveOverrides: {},
        lowFpsStreak: 0,
        highFpsStreak: 0,
        activeReason: null,
        remainingWarmupMs: 0,
        remainingCooldownMs: 0,
      }),
      restoreQualityManagerSnapshot: vi.fn(() => { callOrder.push('restoreQM'); }),
      isValidationIsolationActive: () => false,
      isLazyIsolationHelperAllocated: () => false,
      getDiagnosticFrameSampleSubscriberCount: () => 0,
    };

    tryAcquireDiagnosticExecutionLock('lighting-isolation-diag');
    const outcome = executeTransactionalRestorationR1ToR8({
      snapshot: {
        graphicsPreset: 'Ultra',
        graphicsConfig: cloneGraphicsConfig(ultra),
        hasUserSelectedGraphicsPreset: true,
        graphicsQuality: 'High',
        renderScale: 1,
        adaptiveRuntimeState: {
          currentStep: 0,
          activeReason: null,
          lastStepChangeAtMs: 0,
          lowFpsStreak: 0,
          highFpsStreak: 0,
          overrides: {},
        } as any,
        rawGraphicsStorage: { presetV10: null, configV10: null, userSelectedV10: null },
        showcaseActive: false,
        showcaseRemainingSec: 0,
        showcasePreviousTab: null,
        showcaseEmergencyStopGenAtStart: 0,
        isShowcasePaused: false,
        qualityManagerSnapshot: capturePort.getQualityManagerSnapshot(),
        hadPreRunStage1ManualOverrides: false,
        baselineRawListenerCount: 0,
        baselineSampleSubscriberCount: 0,
        baselinePendingFrameWaiterCount: 0,
        initialGpuTimingMode: 'frame',
        uiActiveTab: 'settings',
        activeBottleneckStage: getActiveBottleneckStage(),
        ecoOverrideActiveAtStart: false,
      },
      capturePort,
      gpuBridge: null,
      settingsStore: {
        graphicsPreset: 'Ultra',
        graphicsConfig: cloneGraphicsConfig(ultra),
        hasUserSelectedGraphicsPreset: true,
        graphicsQuality: 'High',
        renderScale: 1,
        adaptiveRuntimeState: {
          currentStep: 0,
          activeReason: null,
          lastStepChangeAtMs: 0,
          lowFpsStreak: 0,
          highFpsStreak: 0,
          overrides: {},
        } as any,
        showcaseActive: false,
        showcaseRemainingSec: 0,
        showcasePreviousTab: null,
        isShowcasePaused: false,
        getShowcaseEmergencyStopGeneration: () => 0,
        restoreDiagnosticStateSnapshot: () => {},
        updateAdaptiveRuntimeState: () => {},
      },
      uiStore: { activeTab: 'settings' },
      ecoStore: { isDiagnosticEcoOverrideActive: false },
      getActiveRawListenerCleanup: () => null,
      clearActiveRawListenerCleanup: () => {},
      getActiveValidationSnapshot: () => null,
      clearActiveValidationSnapshot: () => {},
      getReleaseShowcasePauseToken: () => null,
      clearReleaseShowcasePauseToken: () => {},
      getReleaseValidationGate: () => null,
      clearReleaseValidationGate: () => {},
      getReleaseEcoOverride: () => null,
      clearReleaseEcoOverride: () => {},
      lockOwner: 'lighting-isolation-diag',
      preRunLightingSnapshot: preSnap,
      warnings: [],
    });

    expect(outcome.restorationStatus).toBe('PASS');
    expect(outcome.restorationErrors).toEqual([]);
    expect(callOrder.indexOf('clearCfg')).toBeLessThan(callOrder.indexOf('restoreQM'));
    expect(callOrder.indexOf('clearLightOv')).toBeLessThan(callOrder.indexOf('restoreQM'));
    expect(callOrder.indexOf('clearFrozen')).toBeLessThan(callOrder.indexOf('restoreQM'));
    expect(callOrder.indexOf('restoreQM')).toBeLessThan(callOrder.indexOf('restoreLightSnap'));
    expect(transientCfg).toBeNull();
    expect(transientLightOv).toBeNull();
    expect(frozenEnergy).toBeNull();

    // Ensure screening evaluator still computes properly
    const s = evaluateLightingPairedScreening({
      variant: LIGHTING_ISOLATION_MATRIX[1],
      bPre: { ...aggregateLightingStepSamples({ stepId: 'B0', kind: 'baseline', lightingVariantId: null, role: 'baseline', label: 'B0', overrideApplied: null, appliedConfig: ultra, effectiveConfig: ultra, effectiveDpr: 1, effectiveRenderScale: 1, drawingBufferWidth: 1, drawingBufferHeight: 1, memoryTargetInfo: null, enabledPassLabels: [], lightingSnapshot: preSnap, events: makeEvents(40, 25), startSnap: null, endSnap: null, textureReadiness: 'READY', textureWaitMs: 0, warmupFrames: 12, warmupDurationMs: 2000, measurementElapsedMs: 4500, minValidSamples: 40, gpuTimerSupported: false, trianglesLast: 1 }) },
      variantStep: { ...aggregateLightingStepSamples({ stepId: 'L2', kind: 'variant', lightingVariantId: 'L2', role: 'performance_ofat', label: 'L2', overrideApplied: { groupEnabled: { trenchLights: false } }, appliedConfig: ultra, effectiveConfig: ultra, effectiveDpr: 1, effectiveRenderScale: 1, drawingBufferWidth: 1, drawingBufferHeight: 1, memoryTargetInfo: null, enabledPassLabels: [], lightingSnapshot: preSnap, events: makeEvents(40, 20), startSnap: null, endSnap: null, textureReadiness: 'READY', textureWaitMs: 0, warmupFrames: 10, warmupDurationMs: 1500, measurementElapsedMs: 4500, minValidSamples: 40, gpuTimerSupported: false, trianglesLast: 1 }) },
      bPost: { ...aggregateLightingStepSamples({ stepId: 'B1', kind: 'baseline', lightingVariantId: null, role: 'baseline', label: 'B1', overrideApplied: null, appliedConfig: ultra, effectiveConfig: ultra, effectiveDpr: 1, effectiveRenderScale: 1, drawingBufferWidth: 1, drawingBufferHeight: 1, memoryTargetInfo: null, enabledPassLabels: [], lightingSnapshot: preSnap, events: makeEvents(40, 25), startSnap: null, endSnap: null, textureReadiness: 'READY', textureWaitMs: 0, warmupFrames: 10, warmupDurationMs: 1500, measurementElapsedMs: 4500, minValidSamples: 40, gpuTimerSupported: false, trianglesLast: 1 }) },
    });
    expect(s.deltaMedianMs).toBe(5);
    expect(s.significantCandidate).toBe(true);
  });

  it('keeps arc-107-v1 schema and 21 (5+16) inventory compatible for historical and restricted-GPU reports', () => {
    const ultra = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const l1Variant = LIGHTING_ISOLATION_MATRIX[0];
    const baseReport = (
      reportId: string,
      gpuRenderer: string,
      trenchRectEnabledCount: number,
      outcomeStatus: LightingIsolationReport['outcomeStatus'],
      l1Row: LightingVariantScreeningResult
    ): LightingIsolationReport => {
      const snap = makeLightingSnap({ trenchRectLights: trenchRectEnabledCount });
      snap.activeLightCounts.rectArea = trenchRectEnabledCount;
      snap.activeLightCounts.totalVisible = 18 + trenchRectEnabledCount;
      return {
        schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION,
        reportId,
        generatedAtIso: '2026-12-18T00:00:00.000Z',
        totalDurationMs: 12000,
        runState: 'completed',
        outcomeStatus,
        abortReason: null,
        environment: {
          gpuVendor: 'Test',
          gpuRenderer,
          isSoftwareGl: false,
          isWebGL2: true,
          maxTextureSize: 4096,
          maxAnisotropy: 8,
          maxSamples: 4,
          supportsHalfFloatColorBuffer: true,
          gpuTimerSupported: false,
          initialTimingMode: 'frame',
          configuredTargetFps: 60,
        } as any,
        baselineAudit: {
          savedPreset: 'Ultra',
          savedConfig: ultra,
          preRunEffectiveConfig: ultra,
          configDriftDetected: false,
          adaptiveStepAtStart: 0,
          adaptiveReasonAtStart: null,
          adaptiveOverridesAtStart: {},
        } as any,
        frozenEnergyState: null,
        inventorySummary: {
          totalLightsExpected: 21,
          studioLightCount: 5,
          dynamicLightCount: 16,
          aliasNote: 'outerClampLights aliases arc-clamp-light-0..2',
          studioLightsEnabledCount: 5,
          groups: {
            trenchRectLights: { totalCount: 3, enabledCount: trenchRectEnabledCount },
            trenchLights: { totalCount: 3, enabledCount: 3 },
            vertexLights: { totalCount: 3, enabledCount: 3 },
            outerClampLights: { totalCount: 3, enabledCount: 3 },
            coreLight: { totalCount: 1, enabledCount: 1 },
            coreSpillLight: { totalCount: 1, enabledCount: 1 },
            innerChamberLight: { totalCount: 1, enabledCount: 1 },
            rimLight: { totalCount: 1, enabledCount: 1 },
          },
        },
        preRunLightingSnapshot: snap,
        steps: [],
        screeningResults: [l1Row],
        radiometricControlResults: [],
        coupledControlTriggered: false,
        coupledControlResult: null,
        confirmatoryCandidates: [],
        confirmatoryResults: [],
        rankedConfirmedLightingGroups: [],
        restorationStatus: 'PASS',
        restorationDurationMs: 25,
        restorationSteps: [],
        restorationErrors: [],
        warnings: [],
      };
    };

    const historicalReport = baseReport(
      'hist-1',
      'NVIDIA GeForce RTX 4070',
      3,
      'completed_with_confirmed_lighting_bottleneck',
      makeScreeningRow({
        lightingVariantId: 'L1',
        label: l1Variant.label,
        targetGroupId: 'trenchRectLights',
        lightType: 'RectAreaLight',
        status: 'MEASURED',
        skipReason: null,
        pairedBaselineP50Ms: 133,
        variantP50Ms: 66.5,
        deltaMedianMs: 66.5,
        deltaPercent: 50,
      })
    );
    const historicalMd = formatLightingReportMarkdown(historicalReport);
    expect(historicalMd).toContain(`(${LIGHTING_ISOLATION_SCHEMA_VERSION})`);
    expect(historicalMd).toContain('21 lights (5 studio + 16 dynamic;');
    expect(historicalMd).toContain('| L1 |');
    expect(historicalMd).toContain('MEASURED');

    const restrictedReport = baseReport(
      'mali-1',
      'Mali-G57 MC2',
      0,
      'no_significant_lighting_bottleneck_confirmed',
      createSkippedLightingScreeningResult({
        variant: l1Variant,
        baselinePreStepId: 'B0',
        skipReason: 'rect_area_unavailable',
      })
    );
    expect(restrictedReport.inventorySummary?.totalLightsExpected).toBe(21);
    expect(restrictedReport.inventorySummary?.groups.trenchRectLights).toEqual({
      totalCount: 3,
      enabledCount: 0,
    });
    const restrictedMd = formatLightingReportMarkdown(restrictedReport);
    expect(restrictedMd).toContain(`(${LIGHTING_ISOLATION_SCHEMA_VERSION})`);
    expect(restrictedMd).toContain('21 lights (5 studio + 16 dynamic;');
    expect(restrictedMd).toContain('SKIPPED (rect_area_unavailable)');
  });

  it('ARC-114 Markdown exposes all 12 verdicts, role_unknown, all 3 categories, Stage 2, independent counters, and missing collections', () => {
    const extractMdRow = (md: string, id: string): string => {
      const line = md.split('\n').find((l) => l.startsWith(`| ${id} |`));
      expect(line, `expected Markdown row for ${id}`).toBeDefined();
      return line!;
    };

    const row = (id: string, overrides: Record<string, unknown>) =>
      makeScreeningRow({
        lightingVariantId: id,
        label: `Group ${id}`,
        baselinePreStepId: 'B0',
        baselinePostStepId: 'B1',
        pairedBaselineP50Ms: 66.5,
        variantP50Ms: 50.0,
        deltaMedianMs: 16.5,
        deltaPercent: 24.81,
        pairSpreadMs: 0.4,
        noiseFloorMs: 16.6,
        significanceThresholdMs: 24.9,
        baselineDriftRatio: 0.02,
        measurementReliable: true,
        unreliableReasons: [],
        significantCandidate: false,
        ...overrides,
      } as Partial<LightingVariantScreeningResult>);

    const report: any = {
      schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION,
      reportId: 'arc114-md',
      generatedAtIso: '2026-12-19T10:00:00.000Z',
      totalDurationMs: 12000,
      runState: 'completed',
      outcomeStatus: 'completed_with_confirmed_lighting_bottleneck',
      abortReason: null,
      environment: { gpuRenderer: 'Mali-G57 MC2', gpuTimerSupported: false },
      baselineAudit: { savedPreset: 'Ultra', savedConfig: { dynamicPointLights: 'full' } },
      inventorySummary: null,
      steps: [
        { stepId: 'B0', p50FrameMs: 66.5, iqrFrameMs: 16.6, sampleCount: 42 },
        { stepId: 'B1', p50FrameMs: 66.5, iqrFrameMs: 8.3, sampleCount: 39 },
      ],
      screeningResults: [
        row('V_SKIP', { status: 'SKIPPED', skipReason: 'rect_area_unavailable' }),
        row('V_ABORT', { status: 'ABORTED', skipReason: 'aborted_step' }),
        row('V_UNREL', {
          status: 'UNRELIABLE',
          measurementReliable: false,
          baselineDriftRatio: 0.182,
          unreliableReasons: ['baseline_drift (18.2% > 15%)'],
        }),
        row('V_REL_UNK', { measurementReliable: undefined }),
        row('V_NO_DELTA_NULL_T', { deltaMedianMs: null, significantCandidate: true }),
        row('V_NO_DELTA_NULL_F', { deltaMedianMs: null, significantCandidate: false }),
        row('V_NO_DELTA_NAN_T', { deltaMedianMs: Number.NaN, significantCandidate: true }),
        row('V_NO_DELTA_NAN_F', { deltaMedianMs: Number.NaN, significantCandidate: false }),
        row('V_VERDICT_MISS', { deltaMedianMs: 10, significantCandidate: undefined }),
        row('V_CAND_1', { deltaMedianMs: 30, significanceThresholdMs: 20, significantCandidate: true }),
        row('V_CAND_2', { deltaMedianMs: 28, significanceThresholdMs: 20, significantCandidate: true }),
        row('V_CAND_3', { deltaMedianMs: 26, significanceThresholdMs: 20, significantCandidate: true }),
        row('V_CAND_4', { deltaMedianMs: 25, significanceThresholdMs: 20, significantCandidate: true }),
        row('V_NON_POS', { deltaMedianMs: 0, significantCandidate: true }),
        row('V_NO_THR', { deltaMedianMs: 16.6, significanceThresholdMs: null, significantCandidate: false }),
        row('V_NO_SPEED', { deltaMedianMs: -2.5, significantCandidate: false }),
        row('V_BELOW', { deltaMedianMs: 16.6, significanceThresholdMs: 24.9, significantCandidate: false }),
        row('V_BELOW_EQ', { deltaMedianMs: 24.9, significanceThresholdMs: 24.9, significantCandidate: false }),
        row('V_NOT_SEL', { deltaMedianMs: 30, significanceThresholdMs: 20, significantCandidate: false }),
        row('V_ROLE_MISS', { role: undefined, deltaMedianMs: 30, significantCandidate: true }),
        row('V_ROLE_BAD', { role: 'mystery_role', deltaMedianMs: 30, significantCandidate: true }),
        row('V_ROLE_SKIP', { role: undefined, status: 'SKIPPED', skipReason: 'skip_unk' }),
        row('V_ROLE_ABORT', { role: 'unknown_role', status: 'ABORTED', skipReason: 'abort_unk' }),
      ],
      radiometricControlResults: [
        row('L9', { role: 'radiometric_control', label: 'Studio Eco', deltaMedianMs: 10 }),
      ],
      coupledControlResult: row('L_ALL_PERIPH', {
        role: 'coupled_control',
        label: 'All Peripheral',
        deltaMedianMs: 33,
      }),
      confirmatoryCandidates: ['WRONG_SOURCE_ONLY'],
      confirmatoryResults: [
        {
          lightingVariantId: 'V_CAND_1',
          label: 'Group V_CAND_1',
          role: 'performance_ofat',
          reverseOrderIndex: 1,
          screeningDeltaMedianMs: 30,
          screeningDeltaPercent: 45,
          confirmatoryBaselinePreP50Ms: 66.5,
          confirmatoryBaselinePostP50Ms: 66.5,
          confirmatoryPairedBaselineP50Ms: 66.5,
          confirmatoryVariantP50Ms: 36.5,
          confirmatoryDeltaMedianMs: 30,
          confirmatoryDeltaPercent: 45.11,
          confirmatoryNoiseFloorMs: 8.3,
          confirmatorySignificanceThresholdMs: 12.45,
          confirmatoryBaselineDriftRatio: 0.042,
          measurementReliable: true,
          unreliableReasons: [],
          effectConfirmed: true,
          confirmationReason: 'Confirmed in reverse order',
        },
        {
          lightingVariantId: 'V_CAND_2',
          label: 'Group V_CAND_2',
          role: 'performance_ofat',
          reverseOrderIndex: 2,
          screeningDeltaMedianMs: 28,
          screeningDeltaPercent: 42,
          confirmatoryBaselinePreP50Ms: 66.5,
          confirmatoryBaselinePostP50Ms: 66.5,
          confirmatoryPairedBaselineP50Ms: 66.5,
          confirmatoryVariantP50Ms: 55.0,
          confirmatoryDeltaMedianMs: 11.5,
          confirmatoryDeltaPercent: 17.29,
          confirmatoryNoiseFloorMs: 16.6,
          confirmatorySignificanceThresholdMs: 24.9,
          confirmatoryBaselineDriftRatio: 0.182,
          measurementReliable: false,
          unreliableReasons: ['baseline_drift (18.2% > 15%)'],
          effectConfirmed: false,
          confirmationReason: 'Failed reliability check',
        },
      ],
      rankedConfirmedLightingGroups: [
        {
          rank: 1,
          lightingVariantId: 'V_CAND_1',
          label: 'Group V_CAND_1',
          targetGroupId: 'trenchLights',
          lightType: 'PointLight',
          lightCount: 3,
          screeningDeltaMedianMs: 30,
          screeningDeltaPercent: 45,
          confirmatoryDeltaMedianMs: 30,
          confirmatoryDeltaPercent: 45.11,
          averagedConfirmedDeltaMs: 30,
          cpuUpdateDeltaMs: null,
          cpuSubmitDeltaMs: null,
          unaccountedGapChangeMs: null,
          drawCallsDelta: null,
        },
      ],
      restorationStatus: 'PASS',
      restorationSteps: [],
      restorationErrors: [],
      warnings: [],
    };

    const md = formatLightingReportMarkdown(report);

    expect(extractMdRow(md, 'V_SKIP')).toContain('| skipped |');
    expect(extractMdRow(md, 'V_SKIP')).toContain('SKIPPED (rect_area_unavailable)');
    expect(extractMdRow(md, 'V_ABORT')).toContain('| aborted |');

    const unrel = extractMdRow(md, 'V_UNREL');
    expect(unrel).toContain('| unreliable |');
    expect(unrel).toContain('18.2%');
    expect(unrel).not.toContain('0.182%');
    expect(unrel).toContain('baseline_drift (18.2% > 15%)');

    expect(extractMdRow(md, 'V_REL_UNK')).toContain('| reliability_unknown |');
    for (const id of ['V_NO_DELTA_NULL_T', 'V_NO_DELTA_NULL_F', 'V_NO_DELTA_NAN_T', 'V_NO_DELTA_NAN_F']) {
      const r = extractMdRow(md, id);
      expect(r).toContain('| no_delta_data |');
      expect(r).not.toContain('non_positive_delta');
      expect(r).not.toContain('below_threshold');
    }
    expect(extractMdRow(md, 'V_VERDICT_MISS')).toContain('| verdict_data_missing |');
    expect(extractMdRow(md, 'V_CAND_1')).toContain('| candidate |');
    expect(extractMdRow(md, 'V_NON_POS')).toContain('| non_positive_delta |');
    expect(extractMdRow(md, 'V_NON_POS')).not.toContain('no_speedup');

    const noThr = extractMdRow(md, 'V_NO_THR');
    expect(noThr).toContain('| no_threshold_data |');
    expect(noThr).not.toContain('below_threshold');

    const noSpeed = extractMdRow(md, 'V_NO_SPEED');
    expect(noSpeed).toContain('| no_speedup |');
    expect(noSpeed).not.toContain('non_positive_delta');

    const below = extractMdRow(md, 'V_BELOW');
    expect(below).toContain('| below_threshold |');
    expect(below).toContain('bPre(IQR=16.60 ms, n=42)');
    expect(below).toContain('bPost(IQR=8.30 ms, n=39)');
    expect(extractMdRow(md, 'V_BELOW_EQ')).toContain('| below_threshold |');
    expect(extractMdRow(md, 'V_NOT_SEL')).toContain('| not_selected |');

    expect(extractMdRow(md, 'V_ROLE_MISS')).toContain('role_unknown / Роль не определена');
    expect(extractMdRow(md, 'V_ROLE_MISS')).toContain('| role_unknown |');
    expect(extractMdRow(md, 'V_ROLE_BAD')).toContain('role_unknown / Роль не определена');
    expect(extractMdRow(md, 'V_ROLE_BAD')).toContain('| role_unknown |');
    expect(extractMdRow(md, 'V_ROLE_SKIP')).toContain('role_unknown / Роль не определена');
    expect(extractMdRow(md, 'V_ROLE_SKIP')).toContain('| skipped |');
    expect(extractMdRow(md, 'V_ROLE_ABORT')).toContain('role_unknown / Роль не определена');
    expect(extractMdRow(md, 'V_ROLE_ABORT')).toContain('| aborted |');

    expect(extractMdRow(md, 'L9')).toContain('control_only (excluded)');
    expect(extractMdRow(md, 'L_ALL_PERIPH')).toContain('control_only (excluded)');

    expect(md).toContain('**Прошли скрининг (performance_ofat)**: 4');
    expect(md).toContain('**Получили результат Stage 2**: 2 (V_CAND_1, V_CAND_2)');
    expect(md).toContain('**Подтверждены**: 1');
    expect(md).not.toContain('WRONG_SOURCE_ONLY');
    expect(md).toContain('## Radiometric Controls (L9–L10, Excluded from Ranking)');
    expect(md).toContain('## Coupled Control (L_ALL_PERIPH, Excluded from Ranking)');
    expect(md).toContain('## Confirmatory Results (Stage 2)');
    expect(md).toContain('Confirmed in reverse order');
    expect(md).toContain('Failed reliability check');
    expect(md).toContain('4.2%');

    const emptyMissingMd = formatLightingReportMarkdown({
      schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION,
      reportId: 'arc114-empty',
      generatedAtIso: '2026-12-19T10:00:00.000Z',
      outcomeStatus: 'no_significant_lighting_bottleneck_confirmed',
      restorationStatus: 'PASS',
      environment: { gpuRenderer: 'Mali-G57 MC2', gpuTimerSupported: false },
      baselineAudit: { savedPreset: 'Ultra', savedConfig: { dynamicPointLights: 'full' } },
      // Omit steps, screeningResults, radiometricControlResults, confirmatoryCandidates,
      // confirmatoryResults, rankedConfirmedLightingGroups, warnings
    } as any);
    expect(emptyMissingMd).toContain(
      'Stage 2 не требовался (прошли скрининг: 0, получили результат Stage 2: 0, подтверждены: 0)'
    );

    const interruptedMd = formatLightingReportMarkdown({
      schemaVersion: LIGHTING_ISOLATION_SCHEMA_VERSION,
      reportId: 'arc114-interrupted',
      generatedAtIso: '2026-12-19T10:00:00.000Z',
      outcomeStatus: 'aborted_or_failed',
      restorationStatus: 'PASS',
      environment: { gpuRenderer: 'Mali-G57 MC2', gpuTimerSupported: false },
      baselineAudit: { savedPreset: 'Ultra', savedConfig: { dynamicPointLights: 'full' } },
      screeningResults: [
        row('L2', {
          measurementReliable: true,
          significantCandidate: true,
          deltaMedianMs: 25,
          significanceThresholdMs: 12,
        }),
      ],
      confirmatoryResults: [],
    } as any);
    expect(interruptedMd).toContain(
      'Нет завершённых результатов Stage 2 (прошли скрининг: 1, получили результат Stage 2: 0, подтверждены: 0)'
    );
    expect(interruptedMd).not.toContain('Stage 2 не требовался');
    expect(interruptedMd).not.toContain('не запускался');
  });
});
