import { describe, it, expect, vi } from 'vitest';
import { GRAPHICS_PRESETS, cloneGraphicsConfig, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import {
  MIN_SAMPLES_FOR_TIMERLESS_DEGRADE,
  TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS,
  TIMERLESS_DEGRADE_CONFIRM_UNKNOWN_MS,
  TIMERLESS_DEGRADE_COOLDOWN_MS,
  TIMERLESS_RECOVER_CONFIRM_BASE_MS,
  TIMERLESS_STABLE_DECAY_MS,
  buildTimerlessOverrides,
  createInitialTimerlessPolicyState,
  evaluateTimerlessPolicySample,
  resolveNextEffectiveTimerlessStep,
  resolvePrevEffectiveTimerlessStep,
  resolveVsyncReference,
  type TimerlessPolicyState,
} from './reactor-adaptive-policy';
import { createGraphicsQualityManager } from './reactor-quality-manager';
import type {
  AdaptiveFrameSampleInput,
  AdaptiveTelemetryObserverEvent,
  QualityManagerStateSnapshot,
} from './reactor-quality-manager.types';

const MALI_CAPS: GpuCapabilities = {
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
  supportsDisjointTimerQuery: false,
  supportsShadows: true,
};

function createQmHarness(initial: GraphicsConfig = GRAPHICS_PRESETS.Ultra, caps: GpuCapabilities = MALI_CAPS) {
  const applyLighting = vi.fn();
  const applyPostFx = vi.fn();
  const setHeadroomConfirmed = vi.fn();
  const base = cloneGraphicsConfig(initial);
  const baseSnapshot = JSON.stringify(base);
  const qm = createGraphicsQualityManager({
    renderer: {} as any,
    scene: { environment: null } as any,
    materials: { applyGraphicsConfig: vi.fn(), applyPbrBundle: vi.fn() } as any,
    lighting: { applyGraphicsConfig: applyLighting } as any,
    postfx: { setAdaptiveOverrides: vi.fn(), applyGraphicsConfig: applyPostFx, setHeadroomConfirmed } as any,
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
  return { qm, applyLighting, applyPostFx, setHeadroomConfirmed, base, baseSnapshot };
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
    gpuTimeMs: null,
    gpuSampleValid: false,
    gpuSampleAgeMs: null,
    gpuTimerSupported: false,
    frameIntervalP50Ms: 16.6,
    frameIntervalSampleCount: 120,
    frameIntervalP95Ms: 17.2,
    displayRefreshHz: 60,
    displayRefreshStatus: 'known',
    gpuTimingMode: 'frame',
    ...overrides,
  };
}

function tickPolicy(
  qm: ReturnType<typeof createGraphicsQualityManager>,
  startMs: number,
  durationMs: number,
  stepMs: number,
  sampleOverrides: Partial<AdaptiveFrameSampleInput>
) {
  let last = qm.evaluateAdaptiveFrameSample(makeSample({ ...sampleOverrides, nowMs: startMs }));
  for (let elapsed = stepMs; elapsed <= durationMs; elapsed += stepMs) {
    last = qm.evaluateAdaptiveFrameSample(makeSample({ ...sampleOverrides, nowMs: startMs + elapsed }));
  }
  return { last, endMs: startMs + durationMs };
}

describe('ARC-135 VSync-stable timerless adaptive policy', () => {
  it('A: does not degrade healthy 60 FPS across 60/90/120/144 Hz and unknown; degrades 45 and 30 FPS after exact durations', () => {
    for (const refresh of [
      { status: 'known' as const, hz: 60 },
      { status: 'known' as const, hz: 90 },
      { status: 'known' as const, hz: 120 },
      { status: 'known' as const, hz: 144 },
      { status: 'unknown' as const, hz: null },
    ]) {
      const { qm } = createQmHarness();
      const { last } = tickPolicy(qm, 10_000, 10_000, 250, {
        fps: 60,
        frameIntervalP50Ms: 16.67,
        displayRefreshStatus: refresh.status,
        displayRefreshHz: refresh.hz,
      });
      expect(last.step).toBe(0);
      expect(last.changed).toBe(false);
    }

    // Invalid known refresh falls back to unknown semantics (4500 ms)
    const invalidRef = resolveVsyncReference(60, 10, 'known');
    expect(invalidRef.hasValidKnownRefresh).toBe(false);
    expect(invalidRef.vsyncPeriodMs).toBeNull();
    expect(invalidRef.referenceIntervalMs).toBeCloseTo(1000 / 60, 3);

    for (const fps of [45, 30]) {
      const known = createQmHarness();
      const p50 = 1000 / fps;
      tickPolicy(known.qm, 10_000, TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS - 250, 250, {
        fps, frameIntervalP50Ms: p50, displayRefreshStatus: 'known', displayRefreshHz: 60,
      });
      expect(known.qm.getDegradationStep()).toBe(0);
      const knownHit = known.qm.evaluateAdaptiveFrameSample(
        makeSample({ nowMs: 10_000 + TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS, fps, frameIntervalP50Ms: p50, displayRefreshStatus: 'known', displayRefreshHz: 60 })
      );
      expect(knownHit.changed).toBe(true);
      expect(knownHit.step).toBe(1);

      const unknown = createQmHarness();
      tickPolicy(unknown.qm, 10_000, TIMERLESS_DEGRADE_CONFIRM_UNKNOWN_MS - 250, 250, {
        fps, frameIntervalP50Ms: p50, displayRefreshStatus: 'unknown', displayRefreshHz: null,
      });
      expect(unknown.qm.getDegradationStep()).toBe(0);
      const unknownHit = unknown.qm.evaluateAdaptiveFrameSample(
        makeSample({ nowMs: 10_000 + TIMERLESS_DEGRADE_CONFIRM_UNKNOWN_MS, fps, frameIntervalP50Ms: p50, displayRefreshStatus: 'unknown', displayRefreshHz: null })
      );
      expect(unknownHit.changed).toBe(true);
      expect(unknownHit.step).toBe(1);
    }
  });

  it('B: enforces sampleCount >= 30, ignores single p50 or p95 spikes, and resets windows on sampleCount drop', () => {
    const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    let state: TimerlessPolicyState = createInitialTimerlessPolicyState();

    // Anchor sample
    state = evaluateTimerlessPolicySample({
      nowMs: 1000, fps: 30, expectedTargetFps: 60, frameIntervalP50Ms: 33.3, frameIntervalP95Ms: 40,
      frameIntervalSampleCount: 29, cpuUpdateMs: 1.5, cpuSubmitMs: 1, displayRefreshHz: 60, displayRefreshStatus: 'known',
      gpuTimerSupported: false, bottleneck: 'gpu-bound', currentStep: 0, currentOverrides: {}, sanitizedBase: base, caps: MALI_CAPS,
      isCooldownActive: false, state,
    }).state;

    for (const invalidCount of [null, undefined, Number.NaN, -1, MIN_SAMPLES_FOR_TIMERLESS_DEGRADE - 1]) {
      const r = evaluateTimerlessPolicySample({
        nowMs: 1250, fps: 30, expectedTargetFps: 60, frameIntervalP50Ms: 33.3, frameIntervalP95Ms: 40,
        frameIntervalSampleCount: invalidCount, cpuUpdateMs: 1.5, cpuSubmitMs: 1, displayRefreshHz: 60, displayRefreshStatus: 'known',
        gpuTimerSupported: false, bottleneck: 'gpu-bound', currentStep: 0, currentOverrides: {}, sanitizedBase: base, caps: MALI_CAPS,
        isCooldownActive: false, state: { ...state, lastEvalNowMs: 1000, degradeSustainedMs: 1000 },
      });
      expect(r.action).toBe('none');
      expect(r.state.degradeSustainedMs).toBe(0);
    }

    // One p50 spike at 2x period followed by healthy samples does not degrade
    const { qm } = createQmHarness();
    qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: 10_000, fps: 60, frameIntervalP50Ms: 16.6 }));
    qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: 10_250, fps: 60, frameIntervalP50Ms: 33.3 }));
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(250);
    qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: 10_500, fps: 60, frameIntervalP50Ms: 16.6 }));
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(0);
    expect(qm.getDegradationStep()).toBe(0);

    // p95 spike alone never degrades
    tickPolicy(qm, 20_000, 10_000, 250, { fps: 60, frameIntervalP50Ms: 16.6, frameIntervalP95Ms: 55 });
    expect(qm.getDegradationStep()).toBe(0);

    // sampleCount drop clears both windows and re-anchors without accruing dtMs
    let s = createInitialTimerlessPolicyState();
    s = { ...s, lastEvalNowMs: 5000, lastSampleCount: 100, degradeSustainedMs: 2000, recoverSustainedMs: 4000, stableStepMs: 5000 };
    const drop = evaluateTimerlessPolicySample({
      nowMs: 5250, fps: 30, expectedTargetFps: 60, frameIntervalP50Ms: 33.3, frameIntervalP95Ms: 40,
      frameIntervalSampleCount: 20, cpuUpdateMs: 1.5, cpuSubmitMs: 1, displayRefreshHz: 60, displayRefreshStatus: 'known',
      gpuTimerSupported: false, bottleneck: 'gpu-bound', currentStep: 0, currentOverrides: {}, sanitizedBase: base, caps: MALI_CAPS,
      isCooldownActive: false, state: s,
    });
    expect(drop.state.degradeSustainedMs).toBe(0);
    expect(drop.state.recoverSustainedMs).toBe(0);
    expect(drop.state.stableStepMs).toBe(5000);
    expect(drop.state.lastEvalNowMs).toBe(5250);
    expect(drop.state.lastSampleCount).toBe(20);
  });

  it('C: routes gpu-bound/mixed/unknown to ARC-135 ladder, cpu-bound to CPU ladder, and preserves true/undefined paths', () => {
    const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    for (const kind of ['gpu-bound', 'mixed', 'unknown'] as const) {
      expect(buildTimerlessOverrides(1, kind, base, MALI_CAPS)).toEqual({ dynamicPointLights: 'eco' });
      expect(buildTimerlessOverrides(2, kind, base, MALI_CAPS)).toEqual({ dynamicPointLights: 'eco', renderScale: 0.85 });
      expect(buildTimerlessOverrides(3, kind, base, MALI_CAPS)).toEqual({ dynamicPointLights: 'eco', renderScale: 0.85, shadowQuality: 'off' });
      expect(buildTimerlessOverrides(4, kind, base, MALI_CAPS)).toEqual({
        dynamicPointLights: 'eco', renderScale: 0.75, shadowQuality: 'off', msaaSamples: 0, fxaaEnabled: true,
      });
    }
    const cpuStep1 = buildTimerlessOverrides(1, 'cpu-bound', base, MALI_CAPS);
    expect(cpuStep1.volumetricRays).toBe(false);
    expect(cpuStep1.particleDensityCap).toBe(60);
    expect(cpuStep1.dynamicPointLights).toBeUndefined();

    // Strict gate: gpuTimerSupported === true keeps legacy streak path (4 severe samples)
    const timerBacked = createQmHarness();
    let t = 10_000;
    for (let i = 0; i < 4; i++) {
      timerBacked.qm.evaluateAdaptiveFrameSample(
        makeSample({ nowMs: t, fps: 12, gpuTimerSupported: true, gpuSampleValid: true, gpuTimeMs: 25, gpuSampleAgeMs: 40, frameIntervalP95Ms: 85 })
      );
      t += 100;
    }
    expect(timerBacked.qm.getDegradationStep()).toBe(1);
    expect(timerBacked.qm.getAdaptiveOverrides().dofEnabled).toBe(false);

    // Strict gate: gpuTimerSupported === undefined must NOT trigger timerless policy
    const undef = createQmHarness();
    t = 10_000;
    for (let i = 0; i < 4; i++) {
      undef.qm.evaluateAdaptiveFrameSample(
        makeSample({ nowMs: t, fps: 12, gpuTimerSupported: undefined, gpuSampleValid: false, gpuTimeMs: null, gpuSampleAgeMs: null, frameIntervalP95Ms: 85 })
      );
      t += 100;
    }
    expect(undef.qm.getDegradationStep()).toBe(1);
    expect(undef.qm.getAdaptiveOverrides().dofEnabled).toBe(false);
  });

  it('D: skips no-op stages for GPU and CPU ladders and handles ladder exhaustion without side effects', () => {
    const eco = cloneGraphicsConfig(GRAPHICS_PRESETS.Eco);
    expect(resolveNextEffectiveTimerlessStep(0, 'gpu-bound', eco, MALI_CAPS, {})?.step).toBe(4);
    expect(resolvePrevEffectiveTimerlessStep(4, 'gpu-bound', eco, MALI_CAPS, { renderScale: 0.75 })?.step).toBe(0);

    const balanced = { ...cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced), dynamicPointLights: 'standard' as const, renderScale: 0.85 as const, shadowQuality: 'contact' as const, msaaSamples: 2 as const };
    const s1 = resolveNextEffectiveTimerlessStep(0, 'gpu-bound', balanced, MALI_CAPS, {});
    expect(s1?.step).toBe(1);
    const s3 = resolveNextEffectiveTimerlessStep(1, 'gpu-bound', balanced, MALI_CAPS, s1?.overrides);
    expect(s3?.step).toBe(3); // Step 2 (renderScale 0.85) is a no-op and skipped
    expect(resolvePrevEffectiveTimerlessStep(3, 'gpu-bound', balanced, MALI_CAPS, s3?.overrides)?.step).toBe(1);

    const cpuBase = cloneGraphicsConfig(GRAPHICS_PRESETS.Eco);
    cpuBase.volumetricRays = false;
    cpuBase.particleDensity = 25;
    cpuBase.shadowQuality = 'off';
    cpuBase.dynamicPointLights = 'eco';
    cpuBase.renderScale = 0.85;
    expect(resolveNextEffectiveTimerlessStep(0, 'cpu-bound', cpuBase, MALI_CAPS, {})?.step).toBe(4);

    // Exhausted config: returns null, does not increment step, reapply, or emit step_degraded
    const exhaustedBase = cloneGraphicsConfig(GRAPHICS_PRESETS.Eco);
    exhaustedBase.renderScale = 0.75;
    exhaustedBase.msaaSamples = 0;
    exhaustedBase.shadowQuality = 'off';
    exhaustedBase.dynamicPointLights = 'eco';
    const h = createQmHarness(exhaustedBase);
    const events: AdaptiveTelemetryObserverEvent[] = [];
    h.qm.setAdaptiveTelemetryObserver?.((ev) => events.push(ev));
    h.applyLighting.mockClear();
    h.applyPostFx.mockClear();
    tickPolicy(h.qm, 10_000, TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS, 250, { fps: 30, frameIntervalP50Ms: 33.3 });
    expect(h.qm.getDegradationStep()).toBe(0);
    expect(h.applyLighting).not.toHaveBeenCalled();
    expect(h.applyPostFx).not.toHaveBeenCalled();
    expect(events.some((e) => e.kind === 'step_degraded')).toBe(false);
    expect(h.qm.getQualityManagerSnapshot().remainingCooldownMs).toBeGreaterThanOrEqual(TIMERLESS_DEGRADE_COOLDOWN_MS - 100);
  });

  it('E: doubles damping once per recover->degrade cycle, decays once per 60s, and never delays degradation', () => {
    const base = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    const mk = (nowMs: number, step: number, state: TimerlessPolicyState, fps: number, p50: number) =>
      evaluateTimerlessPolicySample({
        nowMs, fps, expectedTargetFps: 60, frameIntervalP50Ms: p50, frameIntervalP95Ms: p50 + 0.5,
        frameIntervalSampleCount: 120, cpuUpdateMs: 1.5, cpuSubmitMs: 1, displayRefreshHz: 60, displayRefreshStatus: 'known',
        gpuTimerSupported: false, bottleneck: 'gpu-bound', currentStep: step, currentOverrides: buildTimerlessOverrides(step, 'gpu-bound', base, MALI_CAPS),
        sanitizedBase: base, caps: MALI_CAPS, isCooldownActive: false, state,
      });

    // Simulate recent recovery from Step 1 -> Step 0 with damping 1
    let state: TimerlessPolicyState = {
      ...createInitialTimerlessPolicyState(),
      lastRecoveredFromStep: 1,
      msSinceLastRecover: 0,
      lastEvalNowMs: 10_000,
      lastSampleCount: 120,
    };
    const deg1 = mk(10_000 + 500, 0, { ...state, degradeSustainedMs: TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS - 500 }, 30, 33.3);
    expect(deg1.action).toBe('degrade');
    expect(deg1.cooldownMs).toBe(TIMERLESS_DEGRADE_COOLDOWN_MS);
    expect(deg1.state.oscillationDamping).toBe(2);
    expect(deg1.state.lastRecoveredFromStep).toBeNull();
    expect(deg1.state.msSinceLastRecover).toBeNull();

    // Second degrade without a new recovery must NOT double damping again, and damping never delays degradation
    const deg2 = mk(11_000, 1, { ...deg1.state, lastEvalNowMs: 10_500, degradeSustainedMs: TIMERLESS_DEGRADE_CONFIRM_KNOWN_MS - 500 }, 30, 33.3);
    expect(deg2.action).toBe('degrade');
    expect(deg2.state.oscillationDamping).toBe(2);

    // Decay happens ONCE per 60s stable interval (not every eval after threshold)
    let decayState: TimerlessPolicyState = {
      ...createInitialTimerlessPolicyState(),
      oscillationDamping: 4,
      stableStepMs: TIMERLESS_STABLE_DECAY_MS - 250,
      lastEvalNowMs: 20_000,
      lastSampleCount: 120,
    };
    const d1 = mk(20_250, 1, decayState, 54, 18.5); // neither degrade (<51) nor recover (>=57.6)
    expect(d1.state.oscillationDamping).toBe(2);
    expect(d1.state.stableStepMs).toBe(0);
    const d2 = mk(20_500, 1, d1.state, 54, 18.5);
    expect(d2.state.oscillationDamping).toBe(2);
    expect(d2.state.stableStepMs).toBe(250);

    // Recovery confirmation scales with damping
    const recBlocked = mk(
      30_250,
      1,
      { ...d2.state, oscillationDamping: 2, recoverSustainedMs: TIMERLESS_RECOVER_CONFIRM_BASE_MS, lastEvalNowMs: 30_000 },
      60,
      16.6
    );
    expect(recBlocked.action).toBe('none');
  });

  it('F: handles transient diagnostics, snapshot restoration, zero dtMs post-restore anchor, and legacy snapshots', () => {
    const { qm } = createQmHarness();
    tickPolicy(qm, 10_000, 1500, 250, { fps: 30, frameIntervalP50Ms: 33.3 });
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(1500);

    // Enter & exit transient diagnostic: clears degrade/recover windows & anchors, keeps damping & marker
    qm.setTransientDiagnosticConfig(GRAPHICS_PRESETS.Eco);
    expect(qm.getQualityManagerSnapshot().degradeSustainedMs).toBe(0);
    qm.setTransientDiagnosticConfig(null);
    const postDiag = qm.getQualityManagerSnapshot();
    expect(postDiag.degradeSustainedMs).toBe(0);
    expect(postDiag.recoverSustainedMs).toBe(0);
    expect('lastEvalNowMs' in postDiag).toBe(false);
    expect('lastSampleCount' in postDiag).toBe(false);

    // Restore snapshot with relative state: first post-restore sample only anchors
    const snap: QualityManagerStateSnapshot = {
      ...postDiag,
      currentStep: 1,
      adaptiveOverrides: { dynamicPointLights: 'eco' },
      oscillationDamping: 2,
      lastRecoveredFromStep: 2,
      msSinceLastRecover: 5000,
      degradeSustainedMs: 1000,
      recoverSustainedMs: 500,
      stableStepMs: 3000,
    };
    qm.restoreQualityManagerSnapshot(snap);
    qm.evaluateAdaptiveFrameSample(makeSample({ nowMs: 50_000, fps: 30, frameIntervalP50Ms: 33.3 }));
    const afterFirst = qm.getQualityManagerSnapshot();
    expect(afterFirst.oscillationDamping).toBe(2);
    expect(afterFirst.lastRecoveredFromStep).toBe(2);
    expect(afterFirst.msSinceLastRecover).toBe(5000);
    expect(afterFirst.degradeSustainedMs).toBe(1000);
    expect(afterFirst.recoverSustainedMs).toBe(500);
    expect(afterFirst.stableStepMs).toBe(3000);

    // Older snapshot without optional fields restores safely with defaults
    const legacySnap = {
      baseConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
      showcaseOverrideActive: false,
      transientDiagnosticConfig: null,
      currentStep: 0,
      adaptiveOverrides: {},
      lowFpsStreak: 0,
      highFpsStreak: 0,
      activeReason: null,
      remainingWarmupMs: 0,
      remainingCooldownMs: 0,
    };
    qm.restoreQualityManagerSnapshot(legacySnap);
    const restoredLegacy = qm.getQualityManagerSnapshot();
    expect(restoredLegacy.oscillationDamping).toBe(1);
    expect(restoredLegacy.lastRecoveredFromStep).toBeNull();
    expect(restoredLegacy.msSinceLastRecover).toBeNull();
    expect(restoredLegacy.degradeSustainedMs).toBe(0);
    expect(restoredLegacy.recoverSustainedMs).toBe(0);
    expect(restoredLegacy.stableStepMs).toBe(0);
  });
});
