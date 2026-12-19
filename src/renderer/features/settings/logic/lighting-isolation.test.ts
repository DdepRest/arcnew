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
});
