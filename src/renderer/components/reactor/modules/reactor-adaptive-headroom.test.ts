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

  it('degrades normally and recovers exactly one step on timerless devices only on the 24th eligible sample with cooldown', () => {
    const { qm, setHeadroomConfirmed, base, baseSnapshot } = createQmHarness();
    setHeadroomConfirmed.mockClear();
    let t = 100_000;

    // Trigger GPU-bound degradation to Step 1 (lowFpsStreak >= 8 via fpsRatio < 0.87 -> 8 samples)
    for (let i = 0; i < 8; i++) {
      qm.evaluateAdaptiveFrameSample(
        makeSample({
          nowMs: t,
          fps: 48,
          frameIntervalP95Ms: 22,
          cpuUpdateMs: 1.5,
          cpuSubmitMs: 1.0,
          gpuTimerSupported: false,
          gpuSampleValid: false,
          gpuTimeMs: null,
          gpuSampleAgeMs: null,
        })
      );
      t += 100;
    }
    expect(qm.getDegradationStep()).toBe(1);

    // Wait past 2500 ms degradation cooldown
    t += 2600;
    for (let i = 0; i < 23; i++) {
      const res = qm.evaluateAdaptiveFrameSample(
        makeSample({
          nowMs: t,
          gpuTimerSupported: false,
          gpuSampleValid: false,
          gpuTimeMs: null,
          gpuSampleAgeMs: null,
        })
      );
      expect(res.step).toBe(1);
      expect(res.headroomConfirmed).toBe(false);
      t += 100;
    }

    const recovered = qm.evaluateAdaptiveFrameSample(
      makeSample({
        nowMs: t,
        gpuTimerSupported: false,
        gpuSampleValid: false,
        gpuTimeMs: null,
        gpuSampleAgeMs: null,
      })
    );
    expect(recovered.changed).toBe(true);
    expect(recovered.step).toBe(0);
    expect(recovered.headroomConfirmed).toBe(false);
    expect(setHeadroomConfirmed).not.toHaveBeenCalledWith(true);

    // Deterministic cooldown: next sample within 4000 ms is ignored
    const duringCooldown = qm.evaluateAdaptiveFrameSample(
      makeSample({ nowMs: t + 1000, fps: 30, gpuTimerSupported: false, gpuTimeMs: null, gpuSampleValid: false })
    );
    expect(duringCooldown.changed).toBe(false);
    expect(JSON.stringify(base)).toBe(baseSnapshot);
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
