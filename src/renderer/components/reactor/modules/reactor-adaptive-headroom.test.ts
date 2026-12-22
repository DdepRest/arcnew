import { describe, it, expect, vi } from 'vitest';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import {
  evaluateAdaptiveSampleDecision,
  evaluateTimerlessRecoveryEligibility,
  hasFreshValidGpuSample,
  isStrictGpuHeadroomConfirmed,
} from './reactor-adaptive-headroom';
import { createGraphicsQualityManager } from './reactor-quality-manager';
import type { AdaptiveFrameSampleInput } from './reactor-quality-manager.types';

const MOCK_CAPS: GpuCapabilities = {
  isWebGL2: true,
  vendor: 'ARM',
  rendererName: 'Mali-G57 MC2',
  isSoftwareGl: false,
  maxSamples: 4,
  supportedMsaaTiersHalfFloat: [4],
  supportedMsaaTiersUnsignedByte: [4],
  maxAnisotropy: 16,
  maxTextureSize: 4096,
  supportsHalfFloatColorBuffer: true,
  supportsDisjointTimerQuery: true,
  supportsShadows: true,
};

function createQmHarness(caps: GpuCapabilities = MOCK_CAPS) {
  const setHeadroomConfirmed = vi.fn();
  const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
  const baseSnapshot = JSON.stringify(base);
  const qm = createGraphicsQualityManager({
    renderer: {} as any,
    scene: { environment: null } as any,
    materials: { applyGraphicsConfig: vi.fn(), applyPbrBundle: vi.fn() } as any,
    lighting: { applyGraphicsConfig: vi.fn() } as any,
    postfx: {
      setAdaptiveOverrides: vi.fn(),
      applyGraphicsConfig: vi.fn(),
      setHeadroomConfirmed,
    } as any,
    textureRegistry: {
      mapRequestedResolutionToTier: () => 'high',
      requestTier: vi.fn(),
      updateFiltering: vi.fn(),
      setPinnedForSession: vi.fn(),
      evictUnusedTiers: vi.fn(),
    } as any,
    studioEnv: {
      applyQuality: vi.fn(),
      getCurrentTexture: () => null,
      getCurrentQuality: () => 'high',
      isQualityCached: () => false,
      getLastApplyReport: () => null,
      dispose: vi.fn(),
    } as any,
    initialConfig: base,
    capabilities: caps,
  });
  return { qm, setHeadroomConfirmed, base, baseSnapshot };
}

function makeSample(overrides: Partial<AdaptiveFrameSampleInput> = {}): AdaptiveFrameSampleInput {
  return {
    fps: 60,
    threeUpdateTimeMs: 2.0,
    nowMs: 100_000,
    autoAdjustGraphics: true,
    isDiagnosticActive: false,
    isHighComputeLoad: false,
    isEcoIdleThrottled: false,
    expectedTargetFps: 60,
    intentionalThrottleReason: 'none',
    cpuUpdateMs: 1.5,
    cpuSubmitMs: 1.0,
    gpuTimeMs: 5.0,
    gpuSampleValid: true,
    gpuSampleAgeMs: 80,
    gpuTimerSupported: true,
    frameIntervalP95Ms: 17.0,
    gpuTimingMode: 'frame',
    ...overrides,
  };
}

describe('reactor-adaptive-headroom policy (ARC-112)', () => {
  it('validates GPU sample freshness and strict headroom boundaries', () => {
    const valid = {
      gpuTimerSupported: true,
      gpuSampleValid: true,
      gpuTimeMs: 10.8,
      gpuSampleAgeMs: 1000,
    };
    expect(hasFreshValidGpuSample(valid)).toBe(true);
    expect(hasFreshValidGpuSample({ ...valid, gpuSampleAgeMs: 1001 })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuSampleAgeMs: -1 })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuSampleAgeMs: null })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuSampleAgeMs: undefined })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuTimerSupported: false })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuSampleValid: false })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuTimeMs: -1 })).toBe(false);
    expect(hasFreshValidGpuSample({ ...valid, gpuTimeMs: Number.NaN })).toBe(false);

    const budget = 1000 / 60;
    expect(
      isStrictGpuHeadroomConfirmed({
        fpsRatio: 0.96,
        frameBudgetMs: budget,
        p95Ms: budget * 1.08,
        totalCpuMs: budget * 0.55,
        gpuMs: budget * 0.65,
      })
    ).toBe(true);
    expect(
      isStrictGpuHeadroomConfirmed({
        fpsRatio: 0.96,
        frameBudgetMs: budget,
        p95Ms: budget * 1.08,
        totalCpuMs: budget * 0.55,
        gpuMs: null,
      })
    ).toBe(false);
  });

  it('enforces exact boundaries and strict gpuTimerSupported === false for timerless recovery', () => {
    const budget = 1000 / 60;
    const validTimerless = {
      targetFps: 60,
      achievedAppFps: 60 * 0.96,
      frameIntervalP95Ms: budget * 1.08,
      cpuUpdateMs: budget * 0.3,
      cpuSubmitMs: budget * 0.25,
      gpuTimerSupported: false,
    };

    expect(evaluateTimerlessRecoveryEligibility(validTimerless)).toBe(true);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, gpuTimerSupported: true })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, gpuTimerSupported: undefined })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, achievedAppFps: 60 * 0.96 - 0.01 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, frameIntervalP95Ms: budget * 1.08 + 0.01 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, frameIntervalP95Ms: 0 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, frameIntervalP95Ms: -5 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, frameIntervalP95Ms: null })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuUpdateMs: null })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuSubmitMs: null })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuUpdateMs: -0.1 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuSubmitMs: -0.1 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuUpdateMs: budget * 0.31 })).toBe(false);
    expect(evaluateTimerlessRecoveryEligibility({ ...validTimerless, cpuSubmitMs: Number.NaN })).toBe(false);
  });

  it('exposes pre-reset streaks and timerlessRecoveryEligible without altering decisions (ARC-115)', () => {
    const degrade = evaluateAdaptiveSampleDecision({
      hasSplitTelemetry: true,
      targetFps: 60,
      fps: 12,
      frameIntervalP95Ms: 85,
      cpuUpdateMs: 2,
      cpuSubmitMs: 1,
      gpuTimerSupported: false,
      overBudget: true,
      strictHeadroomConfirmed: false,
      currentStep: 0,
      prevHeadroomStreak: 0,
      prevHeadroomConfirmed: false,
      prevLowFpsStreak: 6,
      prevHighFpsStreak: 0,
    });
    expect(degrade.action).toBe('degrade');
    expect(degrade.nextStep).toBe(1);
    expect(degrade.cooldownMs).toBe(2500);
    expect(degrade.lowFpsStreak).toBe(0);
    expect(degrade.preResetLowFpsStreak).toBe(8);
    expect(degrade.preResetHighFpsStreak).toBe(0);
    expect(degrade.timerlessRecoveryEligible).toBe(false);

    const recover = evaluateAdaptiveSampleDecision({
      hasSplitTelemetry: true,
      targetFps: 60,
      fps: 60,
      frameIntervalP95Ms: 17,
      cpuUpdateMs: 2,
      cpuSubmitMs: 1,
      gpuTimerSupported: false,
      overBudget: false,
      strictHeadroomConfirmed: false,
      currentStep: 1,
      prevHeadroomStreak: 0,
      prevHeadroomConfirmed: false,
      prevLowFpsStreak: 0,
      prevHighFpsStreak: 23,
    });
    expect(recover.action).toBe('recover');
    expect(recover.nextStep).toBe(0);
    expect(recover.cooldownMs).toBe(4000);
    expect(recover.highFpsStreak).toBe(0);
    expect(recover.preResetHighFpsStreak).toBe(24);
    expect(recover.timerlessRecoveryEligible).toBe(true);

    const none = evaluateAdaptiveSampleDecision({
      hasSplitTelemetry: true,
      targetFps: 60,
      fps: 60,
      frameIntervalP95Ms: 17,
      cpuUpdateMs: 2,
      cpuSubmitMs: 1,
      gpuTimerSupported: true,
      overBudget: false,
      strictHeadroomConfirmed: true,
      currentStep: 0,
      prevHeadroomStreak: 15,
      prevHeadroomConfirmed: false,
      prevLowFpsStreak: 0,
      prevHighFpsStreak: 0,
    });
    expect(none.action).toBe('none');
    expect(none.headroomConfirmed).toBe(true);
    expect(none.headroomStreak).toBe(16);
    expect(none.preResetLowFpsStreak).toBe(0);
    expect(none.preResetHighFpsStreak).toBe(0);
    expect(none.timerlessRecoveryEligible).toBe(false);
  });
});

describe('createGraphicsQualityManager headroom & timerless recovery (ARC-112)', () => {
  it('confirms strict headroom after 16 samples, clears on one unconfirmed sample (overBudget=false), and requires 16 fresh samples again', () => {
    const { qm, setHeadroomConfirmed } = createQmHarness();
    setHeadroomConfirmed.mockClear();
    let t = 100_000;

    for (let i = 0; i < 15; i++) {
      expect(qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t })).headroomConfirmed).toBe(false);
      t += 100;
    }
    expect(setHeadroomConfirmed).not.toHaveBeenCalled();

    expect(qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t })).headroomConfirmed).toBe(true);
    expect(setHeadroomConfirmed).toHaveBeenCalledTimes(1);
    expect(setHeadroomConfirmed).toHaveBeenLastCalledWith(true);
    t += 100;

    // Healthy (overBudget=false) but stale GPU sample must immediately clear headroom & reset streak
    const cleared = qm.evaluateAdaptiveFrameSample(
      makeSample({ nowMs: t, gpuSampleAgeMs: 1500, gpuSampleValid: true, gpuTimerSupported: true })
    );
    expect(cleared.headroomConfirmed).toBe(false);
    expect(setHeadroomConfirmed).toHaveBeenLastCalledWith(false);
    t += 100;

    // Requires a full 16 fresh consecutive samples again
    for (let i = 0; i < 15; i++) {
      expect(qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t })).headroomConfirmed).toBe(false);
      t += 100;
    }
    expect(qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t })).headroomConfirmed).toBe(true);
    expect(setHeadroomConfirmed).toHaveBeenLastCalledWith(true);
  });

  it('never enables Auto-DPR headroom at Step 0 from timerless samples', () => {
    const { qm, setHeadroomConfirmed } = createQmHarness();
    setHeadroomConfirmed.mockClear();
    let t = 100_000;

    for (let i = 0; i < 30; i++) {
      const res = qm.evaluateAdaptiveFrameSample(
        makeSample({
          nowMs: t,
          gpuTimerSupported: false,
          gpuSampleValid: false,
          gpuTimeMs: null,
          gpuSampleAgeMs: null,
        })
      );
      expect(res.headroomConfirmed).toBe(false);
      t += 100;
    }
    expect(setHeadroomConfirmed).not.toHaveBeenCalledWith(true);
  });

  it('degrades and recovers exactly one step on timerless devices at exact 3500ms/10000ms confirmation boundaries with 3500ms/6000ms cooldowns (ARC-135)', () => {
    const { qm, setHeadroomConfirmed, base, baseSnapshot } = createQmHarness();
    setHeadroomConfirmed.mockClear();
    const timerlessCommon: Partial<AdaptiveFrameSampleInput> = {
      expectedTargetFps: 60,
      cpuUpdateMs: 1.5,
      cpuSubmitMs: 1.0,
      gpuTimerSupported: false,
      gpuSampleValid: false,
      gpuTimeMs: null,
      gpuSampleAgeMs: null,
      frameIntervalSampleCount: 120,
      displayRefreshStatus: 'known',
      displayRefreshHz: 60,
    };
    const degradeSample: Partial<AdaptiveFrameSampleInput> = {
      ...timerlessCommon,
      fps: 48,
      frameIntervalP50Ms: 20.8,
      frameIntervalP95Ms: 22,
    };
    const recoverSample: Partial<AdaptiveFrameSampleInput> = {
      ...timerlessCommon,
      fps: 60,
      frameIntervalP50Ms: 16.6,
      frameIntervalP95Ms: 17.0,
    };

    // First sample after reset only establishes the timing anchor (does not accrue dtMs)
    let t = 100_000;
    const anchor = qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeSample, nowMs: t }));
    expect(anchor.changed).toBe(false);
    expect(anchor.step).toBe(0);
    expect(anchor.headroomConfirmed).toBe(false);

    // Sustained 3250 ms (< 3500 ms) must not degrade
    for (let elapsed = 250; elapsed < 3500; elapsed += 250) {
      t = 100_000 + elapsed;
      const res = qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeSample, nowMs: t }));
      expect(res.changed).toBe(false);
      expect(res.step).toBe(0);
      expect(res.headroomConfirmed).toBe(false);
    }

    // Exact 3500 ms boundary degrades one step via ARC-135 ladder
    t = 103_500;
    const degraded = qm.evaluateAdaptiveFrameSample(makeSample({ ...degradeSample, nowMs: t }));
    expect(degraded.changed).toBe(true);
    expect(degraded.step).toBe(1);
    expect(degraded.headroomConfirmed).toBe(false);
    expect(qm.getAdaptiveOverrides().dynamicPointLights).toBe('eco');

    // Inside 3500 ms degradation cooldown (103_750..106_750): recovery window must not accrue
    for (let ts = 103_750; ts < 107_000; ts += 250) {
      const res = qm.evaluateAdaptiveFrameSample(makeSample({ ...recoverSample, nowMs: ts }));
      expect(res.changed).toBe(false);
      expect(res.step).toBe(1);
      expect(res.headroomConfirmed).toBe(false);
    }
    expect(qm.getQualityManagerSnapshot().recoverSustainedMs).toBe(0);

    // At 107_000 cooldown expires (dtMs = 250 ms from 106_750); recovery reaches 10_000 ms at 116_750
    for (let ts = 107_000; ts < 116_750; ts += 250) {
      const res = qm.evaluateAdaptiveFrameSample(makeSample({ ...recoverSample, nowMs: ts }));
      expect(res.changed).toBe(false);
      expect(res.step).toBe(1);
      expect(res.headroomConfirmed).toBe(false);
    }
    expect(qm.getQualityManagerSnapshot().recoverSustainedMs).toBe(9750);

    const recovered = qm.evaluateAdaptiveFrameSample(makeSample({ ...recoverSample, nowMs: 116_750 }));
    expect(recovered.changed).toBe(true);
    expect(recovered.step).toBe(0);
    expect(recovered.headroomConfirmed).toBe(false);
    expect(setHeadroomConfirmed).not.toHaveBeenCalledWith(true);

    // Inside 6000 ms recovery cooldown (117_000..122_250): no transition and degrade window stays 0
    for (let ts = 117_000; ts < 122_750; ts += 250) {
      const res = qm.evaluateAdaptiveFrameSample(
        makeSample({ ...degradeSample, fps: 30, frameIntervalP50Ms: 33.3, frameIntervalP95Ms: 34, nowMs: ts })
      );
      expect(res.changed).toBe(false);
      expect(res.step).toBe(0);
      expect(res.headroomConfirmed).toBe(false);
    }
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(0);

    // At 122_750 cooldown expired (250 ms accrued, still well below 3500 ms)
    const afterCooldown = qm.evaluateAdaptiveFrameSample(
      makeSample({ ...degradeSample, fps: 30, frameIntervalP50Ms: 33.3, frameIntervalP95Ms: 34, nowMs: 122_750 })
    );
    expect(afterCooldown.changed).toBe(false);
    expect(afterCooldown.step).toBe(0);
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(250);
    expect(JSON.stringify(base)).toBe(baseSnapshot);
  });

  it('retains legacy 8-sample/24-sample streak behavior for gpuTimerSupported === true and undefined (ARC-135 gate)', () => {
    const timerBacked = createQmHarness();
    let t = 100_000;
    for (let i = 0; i < 7; i++) {
      expect(
        timerBacked.qm.evaluateAdaptiveFrameSample(
          makeSample({ nowMs: t, fps: 48, gpuTimeMs: 19, frameIntervalP95Ms: 22, gpuTimerSupported: true })
        ).step
      ).toBe(0);
      t += 100;
    }
    const degTrue = timerBacked.qm.evaluateAdaptiveFrameSample(
      makeSample({ nowMs: t, fps: 48, gpuTimeMs: 19, frameIntervalP95Ms: 22, gpuTimerSupported: true })
    );
    expect(degTrue.changed).toBe(true);
    expect(degTrue.step).toBe(1);
    expect(timerBacked.qm.getAdaptiveOverrides().dofEnabled).toBe(false);

    t += 2600;
    for (let i = 0; i < 23; i++) {
      expect(
        timerBacked.qm.evaluateAdaptiveFrameSample(
          makeSample({ nowMs: t, fps: 60, gpuTimeMs: 5.0, frameIntervalP95Ms: 17.0, gpuTimerSupported: true })
        ).step
      ).toBe(1);
      t += 100;
    }
    const recTrue = timerBacked.qm.evaluateAdaptiveFrameSample(
      makeSample({ nowMs: t, fps: 60, gpuTimeMs: 5.0, frameIntervalP95Ms: 17.0, gpuTimerSupported: true })
    );
    expect(recTrue.changed).toBe(true);
    expect(recTrue.step).toBe(0);

    // gpuTimerSupported === undefined must never route into the ARC-135 timerless policy
    const undef = createQmHarness();
    t = 100_000;
    for (let i = 0; i < 7; i++) {
      expect(
        undef.qm.evaluateAdaptiveFrameSample(
          makeSample({
            nowMs: t,
            fps: 48,
            gpuTimerSupported: undefined,
            gpuSampleValid: false,
            gpuTimeMs: null,
            gpuSampleAgeMs: null,
            frameIntervalP95Ms: 22,
          })
        ).step
      ).toBe(0);
      t += 100;
    }
    const degUndef = undef.qm.evaluateAdaptiveFrameSample(
      makeSample({
        nowMs: t,
        fps: 48,
        gpuTimerSupported: undefined,
        gpuSampleValid: false,
        gpuTimeMs: null,
        gpuSampleAgeMs: null,
        frameIntervalP95Ms: 22,
      })
    );
    expect(degUndef.changed).toBe(true);
    expect(degUndef.step).toBe(1);
    expect(undef.qm.getAdaptiveOverrides().dofEnabled).toBe(false);
    expect(undef.qm.getAdaptiveOverrides().dynamicPointLights).toBeUndefined();
  });

  it('blocks timerless recovery when GPU timer is supported with invalid/stale samples or when CPU/P95 telemetry is missing', () => {
    const { qm, setHeadroomConfirmed } = createQmHarness();
    setHeadroomConfirmed.mockClear();
    let t = 100_000;

    // Degrade to Step 1 (4 severe samples: fpsRatio < 0.68 -> +2 each = 8)
    for (let i = 0; i < 4; i++) {
      qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: t, fps: 35, gpuTimeMs: 25, frameIntervalP95Ms: 30 }));
      t += 100;
    }
    expect(qm.getDegradationStep()).toBe(1);
    t += 2600;

    // Supported timer with invalid/stale GPU sample must never use timerless recovery
    for (let i = 0; i < 30; i++) {
      const res = qm.evaluateAdaptiveFrameSample(
        makeSample({ nowMs: t, gpuTimerSupported: true, gpuSampleValid: false, gpuSampleAgeMs: 1500 })
      );
      expect(res.step).toBe(1);
      t += 100;
    }

    // Missing CPU/P95 telemetry on timerless device must never recover
    for (let i = 0; i < 30; i++) {
      const res = qm.evaluateAdaptiveFrameSample(
        makeSample({
          nowMs: t,
          gpuTimerSupported: false,
          gpuSampleValid: false,
          gpuTimeMs: null,
          gpuSampleAgeMs: null,
          frameIntervalP95Ms: null,
          cpuSubmitMs: null,
        })
      );
      expect(res.step).toBe(1);
      t += 100;
    }

    expect(setHeadroomConfirmed).not.toHaveBeenCalledWith(true);
  });
});
