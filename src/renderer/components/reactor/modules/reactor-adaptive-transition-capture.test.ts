import { describe, it, expect, vi } from 'vitest';
import { GRAPHICS_PRESETS, cloneGraphicsConfig, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { QualityManagerStateSnapshot } from './reactor-quality-manager.types';
import {
  ADAPTIVE_CAPTURE_SAMPLE_LIMIT,
  ADAPTIVE_CAPTURE_TRANSITION_LIMIT,
  createAdaptiveTransitionCapture,
  type AdaptiveCaptureEvalInput,
} from './reactor-adaptive-transition-capture';

const MALI_CAPS: GpuCapabilities = {
  isWebGL2: true,
  vendor: 'ARM',
  rendererName: 'Mali-G57 MC2',
  isSoftwareGl: false,
  maxSamples: 4,
  supportedMsaaTiersHalfFloat: [4],
  supportedMsaaTiersUnsignedByte: [0],
  maxAnisotropy: 16,
  maxTextureSize: 4096,
  supportsHalfFloatColorBuffer: true,
  supportsDisjointTimerQuery: false,
  supportsShadows: true,
};

function createHarness(initial: GraphicsConfig = GRAPHICS_PRESETS.Ultra, caps: GpuCapabilities = MALI_CAPS) {
  let userBase = cloneGraphicsConfig(initial);
  let effective = cloneGraphicsConfig(initial);
  let qmBase = cloneGraphicsConfig(initial);
  let currentStep = 0;
  let autoAdjust = true;
  let throttle: 'none' | 'diagnostic' | 'hidden' = 'none';
  let diagActive = false;
  let benchActive = false;
  let snapshotReads = 0;
  let runtimeReady = true;
  let nowMs = 10_000;
  let qmRelative = {
    oscillationDamping: 1 as 1 | 2 | 4,
    lastRecoveredFromStep: null as number | null,
    msSinceLastRecover: null as number | null,
    degradeSustainedMs: 0,
    recoverSustainedMs: 0,
    stableStepMs: 0,
  };

  const capture = createAdaptiveTransitionCapture({
    getUserBaseConfig: () => (runtimeReady ? userBase : null),
    getEffectiveConfig: () => (runtimeReady ? effective : null),
    getRequestedMsaaSamples: () => userBase.msaaSamples,
    getCapabilities: () => (runtimeReady ? caps : null),
    getQualityManagerSnapshot: (): QualityManagerStateSnapshot | null => {
      if (!runtimeReady) return null;
      snapshotReads++;
      return {
        baseConfig: cloneGraphicsConfig(qmBase),
        showcaseOverrideActive: false,
        transientDiagnosticConfig: null,
        currentStep,
        adaptiveOverrides: {},
        lowFpsStreak: 0,
        highFpsStreak: 0,
        activeReason: null,
        remainingWarmupMs: 0,
        remainingCooldownMs: 0,
        ...qmRelative,
      };
    },
    getCurrentStep: () => (runtimeReady ? currentStep : null),
    getBottleneck: () => 'gpu-bound',
    getActiveReason: () => (currentStep > 0 ? `Step ${currentStep}` : null),
    getAutoAdjustGraphics: () => autoAdjust,
    getGpuTimerSupported: () => false,
    getThrottleState: () => ({
      intentionalThrottleReason: throttle,
      isDiagnosticActive: diagActive,
      isBenchmarkModeActive: benchActive,
    }),
    getNowMs: () => nowMs,
  });

  const makeEval = (overrides: Partial<AdaptiveCaptureEvalInput> = {}): AdaptiveCaptureEvalInput => ({
    nowMs,
    currentStep,
    bottleneck: 'gpu-bound',
    activeReason: currentStep > 0 ? `Step ${currentStep}` : null,
    autoAdjustGraphics: autoAdjust,
    intentionalThrottleReason: throttle,
    isDiagnosticActive: diagActive,
    isBenchmarkModeActive: benchActive,
    fps: 60,
    frameIntervalP50Ms: 16.6,
    frameIntervalP95Ms: 17.0,
    frameIntervalSampleCount: 120,
    cpuUpdateMs: 1.5,
    cpuSubmitMs: 1.0,
    budgetTargetFps: 60,
    effectiveTargetFps: 60,
    displayRefreshStatus: 'known',
    displayRefreshHz: 60,
    ...overrides,
  });

  return {
    capture,
    makeEval,
    setUserBase: (cfg: GraphicsConfig) => { userBase = cloneGraphicsConfig(cfg); },
    setEffective: (cfg: GraphicsConfig) => { effective = cloneGraphicsConfig(cfg); },
    setQmBase: (cfg: GraphicsConfig) => { qmBase = cloneGraphicsConfig(cfg); },
    setStep: (s: number) => { currentStep = s; },
    setAuto: (v: boolean) => { autoAdjust = v; },
    setThrottle: (r: 'none' | 'diagnostic' | 'hidden', d = false, b = false) => {
      throttle = r; diagActive = d; benchActive = b;
    },
    setRelative: (rel: typeof qmRelative) => { qmRelative = rel; },
    setReady: (v: boolean) => { runtimeReady = v; },
    setNow: (ms: number) => { nowMs = ms; },
    getSnapshotReads: () => snapshotReads,
    resetSnapshotReads: () => { snapshotReads = 0; },
  };
}

describe('ARC-137 read-only adaptive transition capture', () => {
  it('A: preserves strict ordering and unique transitionSeq for simultaneous events at the same nowMs', () => {
    const h = createHarness(GRAPHICS_PRESETS.Ultra);
    h.setStep(1);
    const degradedEff = cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra);
    degradedEff.dynamicPointLights = 'eco';
    h.setEffective(degradedEff);
    expect(h.capture.start(10_000)).toEqual({ started: true });

    // Trigger all 5 event kinds at nowMs = 15_000
    const nextBase = cloneGraphicsConfig(GRAPHICS_PRESETS.HighFidelity);
    h.setUserBase(nextBase);
    h.setQmBase(nextBase);
    h.setEffective(nextBase);
    h.setAuto(false);
    h.setThrottle('diagnostic', true, true);
    h.setStep(0);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 15_000 }));

    const report = h.capture.getReport();
    const sameTick = report.transitions.filter((t) => t.nowMs === 15_000);
    expect(sameTick.map((t) => t.kind)).toEqual([
      'config_changed_externally',
      'auto_adjust_toggled',
      'throttle_changed',
      'step_recovered',
      'base_restored',
    ]);
    expect(sameTick.map((t) => t.seq)).toEqual([2, 3, 4, 5, 6]);
    expect(report.samples[0].sampleSeq).toBe(1);
    expect(report.samples[0].currentStep).toBe(0);
    expect(report.samples[0].matchesBaseConfig).toBe(true);
  });

  it('B: keeps deltaSincePrevStepTransitionMs independent of intermediate non-step events', () => {
    const h = createHarness();
    h.capture.start(10_000);

    h.setStep(1);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 13_500 }));
    // Intermediate throttle changes
    h.setThrottle('diagnostic', true, false);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 15_000 }));
    h.setThrottle('none', false, false);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 16_000 }));

    h.setStep(2);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 17_000 }));

    const tr = h.capture.getReport().transitions;
    const deg1 = tr.find((t) => t.seq === 2)!;
    const deg2 = tr.find((t) => t.seq === 5)!;
    expect(deg1.deltaSincePrevStepTransitionMs).toBeNull();
    expect(deg2.deltaSincePrevTransitionMs).toBe(1000);
    expect(deg2.deltaSincePrevStepTransitionMs).toBe(3500);
  });

  it('C: separates initial/current/effective configs, handles Balanced FXAA fallback, baseConfigUnchanged, and colorBufferPrecision cache invalidation', () => {
    const balanced = { ...cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced), msaaSamples: 2 as const, fxaaEnabled: false, colorBufferPrecision: 'halfFloat' as const };
    const h = createHarness(balanced);
    h.capture.start(10_000);

    // Balanced requests 2x -> resolves to 0x on Mali -> effective FXAA is true on BOTH sanitized base & effective
    const effBalanced = { ...cloneGraphicsConfig(balanced), msaaSamples: 0 as const, fxaaEnabled: false };
    h.setEffective(effBalanced);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 11_000 }));
    const s0 = h.capture.getReport().samples[0];
    expect(s0.effectiveConfig.effectiveFxaaEnabled).toBe(true);
    expect(s0.matchesBaseConfig).toBe(true);

    // External preset change updates currentBaseConfig, never initialBaseConfig
    const newBase = { ...cloneGraphicsConfig(GRAPHICS_PRESETS.HighFidelity), msaaSamples: 4 as const, colorBufferPrecision: 'halfFloat' as const };
    h.setUserBase(newBase);
    // Keep qmBase stale to test baseConfigUnchanged === false
    h.capture.recordEvaluation(h.makeEval({ nowMs: 12_000 }));
    const report1 = h.capture.getReport();
    expect(report1.session?.initialBaseConfig.msaaSamples).toBe(0);
    const ext = report1.transitions.find((t) => t.kind === 'config_changed_externally')!;
    expect(ext.baseConfigUnchanged).toBe(false);

    // Change colorBufferPrecision from halfFloat -> unsignedByte where supportedMsaaTiersUnsignedByte=[0]
    h.setQmBase(newBase);
    const precChanged = { ...cloneGraphicsConfig(newBase), colorBufferPrecision: 'unsignedByte' as const };
    h.setUserBase(precChanged);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 13_000 }));
    const extEvents = h.capture.getReport().transitions.filter((t) => t.kind === 'config_changed_externally');
    expect(extEvents.length).toBe(2);
    expect('colorBufferPrecision' in extEvents[1].effectiveConfig!).toBe(false);
  });

  it('D: tracks isDiagnosticActive and isBenchmarkModeActive independently via throttle_changed', () => {
    const h = createHarness();
    h.capture.start(10_000);

    h.setThrottle('none', true, false);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 10_500 }));
    h.setThrottle('none', true, true);
    h.capture.recordEvaluation(h.makeEval({ nowMs: 11_000 }));

    const th = h.capture.getReport().transitions.filter((t) => t.kind === 'throttle_changed');
    expect(th).toHaveLength(2);
    expect(th[0].isDiagnosticActive).toBe(true);
    expect(th[0].isBenchmarkModeActive).toBe(false);
    expect(th[1].isBenchmarkModeActive).toBe(true);
  });

  it('E: enforces idempotent start/stop, reset, not-ready guard, and captures final policySnapshot before teardown', () => {
    const h = createHarness();
    h.setReady(false);
    expect(h.capture.start(1000)).toEqual({ started: false, reason: 'runtime_not_ready' });
    expect(h.capture.isActive()).toBe(false);

    h.setReady(true);
    expect(h.capture.start(10_000)).toEqual({ started: true });
    expect(h.capture.start(10_100)).toEqual({ started: false, reason: 'already_active' });

    h.setRelative({
      oscillationDamping: 2,
      lastRecoveredFromStep: 1,
      msSinceLastRecover: 4000,
      degradeSustainedMs: 750,
      recoverSustainedMs: 0,
      stableStepMs: 0,
    });
    expect(h.capture.stop('unmounted', 12_000)).toEqual({ stopped: true });
    expect(h.capture.stop('manual', 12_100)).toEqual({ stopped: false, reason: 'not_active' });

    const stopEv = h.capture.getReport().transitions.at(-1)!;
    expect(stopEv.kind).toBe('session_stop');
    expect(stopEv.policySnapshot?.oscillationDamping).toBe(2);
    expect(stopEv.policySnapshot?.degradeSustainedMs).toBe(750);

    h.capture.reset();
    expect(h.capture.getReport().session).toBeNull();
    expect(h.capture.getReport().transitions).toEqual([]);
    expect(h.capture.getReport().samples).toEqual([]);
  });

  it('F: bounds transition (120) and sample (240) rings and throttles samples to >= 1000 ms', () => {
    const h = createHarness();
    h.capture.start(0);
    for (let i = 1; i <= 260; i++) {
      const t = i * 500;
      if (i <= 140) {
        h.setStep(i % 2 === 0 ? 0 : 1);
      }
      h.capture.recordEvaluation(h.makeEval({ nowMs: t }));
    }
    const report = h.capture.getReport();
    expect(report.transitions.length).toBe(ADAPTIVE_CAPTURE_TRANSITION_LIMIT);
    expect(report.droppedTransitions).toBeGreaterThan(0);
    expect(report.samples.length).toBeLessThanOrEqual(ADAPTIVE_CAPTURE_SAMPLE_LIMIT);
    for (let i = 1; i < report.samples.length; i++) {
      expect(report.samples[i].nowMs - report.samples[i - 1].nowMs).toBeGreaterThanOrEqual(1000);
      expect(report.samples[i].sampleSeq).toBe(report.samples[i - 1].sampleSeq + 1);
    }
  });

  it('G: never reads QM snapshot on ordinary ticks, clones reports safely, and isolates dependency exceptions', () => {
    const h = createHarness();
    h.capture.start(10_000);
    h.resetSnapshotReads();

    for (let i = 1; i <= 10; i++) {
      h.capture.recordEvaluation(h.makeEval({ nowMs: 10_000 + i * 250 }));
    }
    expect(h.getSnapshotReads()).toBe(0);

    const r1 = h.capture.getReport();
    r1.session!.initialBaseConfig.renderScale = 0.5;
    r1.transitions[0].kind = 'session_stop';
    const r2 = h.capture.getReport();
    expect(r2.session!.initialBaseConfig.renderScale).toBe(GRAPHICS_PRESETS.Ultra.renderScale);
    expect(r2.transitions[0].kind).toBe('session_start');

    const throwing = createAdaptiveTransitionCapture({
      getUserBaseConfig: () => { throw new Error('boom'); },
      getEffectiveConfig: () => null,
      getRequestedMsaaSamples: () => null,
      getCapabilities: () => null,
      getQualityManagerSnapshot: () => null,
      getCurrentStep: () => null,
      getBottleneck: () => 'unknown',
      getActiveReason: () => null,
      getAutoAdjustGraphics: () => true,
      getGpuTimerSupported: () => null,
      getThrottleState: () => ({ intentionalThrottleReason: 'none', isDiagnosticActive: false, isBenchmarkModeActive: false }),
    });
    expect(throwing.start(100)).toEqual({ started: false, reason: 'runtime_not_ready' });
    expect(() => throwing.recordEvaluation(h.makeEval({ nowMs: 200 }))).not.toThrow();
    expect(typeof h.capture.toMarkdown()).toBe('string');
  });
});
