import { describe, it, expect, vi } from 'vitest';
import {
  createDisplayRefreshSource,
  createFramePacer,
  resolveReactorSchedule,
  type DisplayRefreshState,
  type ScheduleResolutionInput,
} from './reactor-frame-scheduler';

function makeInput(overrides: Partial<ScheduleResolutionInput> = {}): ScheduleResolutionInput {
  return {
    isHidden: false,
    isContextLost: false,
    isDiagnosticActive: false,
    policyMode: 'ACTIVE',
    policyTargetFps: 60,
    isOperatorOverride: false,
    isEcoIdleThrottled: false,
    isHighComputeLoad: false,
    userTargetFps: 'auto',
    appliedDisableVsync: false,
    displayRefreshState: { status: 'known', hz: 144, source: 'electron_display', updatedAtMs: 100 },
    ...overrides,
  };
}

describe('reactor-frame-scheduler (ARC-097)', () => {
  it('never promotes displayRefreshState from observed RAF cadence and ignores timer-throttled/long-pause ticks', () => {
    const source = createDisplayRefreshSource();
    const onChange = vi.fn();
    source.subscribe(onChange);

    expect(source.getCurrent().status).toBe('unknown');

    // Feed 20 clean 144 Hz RAF ticks (~6.944 ms)
    let t = 1000;
    for (let i = 0; i < 20; i++) {
      source.recordRafTimestamp(t, false);
      t += 1000 / 144;
    }

    expect(source.getCurrent().status).toBe('unknown');
    expect(source.getCurrent().hz).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    const cadence = source.getObservedRafCadence();
    expect(cadence.hz).not.toBeNull();
    expect(cadence.hz!).toBeGreaterThan(140);
    expect(cadence.hz!).toBeLessThan(148);

    // Timer-throttled ticks and >500ms gaps must be excluded
    source.resetObservedRaf();
    source.recordRafTimestamp(2000, true);
    source.recordRafTimestamp(2066, true);
    source.recordRafTimestamp(2132, true);
    source.recordRafTimestamp(2198, true);
    source.recordRafTimestamp(2264, true);
    expect(source.getObservedRafCadence().sampleCount).toBe(0);

    source.recordRafTimestamp(3000, false);
    source.recordRafTimestamp(3900, false); // >500ms gap ignored
    expect(source.getObservedRafCadence().sampleCount).toBe(0);

    // Only native Electron source promotes displayRefreshState to 'known'
    expect(source.setNativeRefreshHz(144, 'electron_display', 4000)).toBe(true);
    expect(source.getCurrent()).toEqual({
      status: 'known',
      hz: 144,
      source: 'electron_display',
      updatedAtMs: 4000,
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('resolves AUTO as 60 FPS across 60/120/144/240 Hz displays and keeps UNLIMITED uncapped', () => {
    for (const hz of [60, 120, 144, 240]) {
      const displayRefreshState: DisplayRefreshState = {
        status: 'known',
        hz,
        source: 'electron_display',
        updatedAtMs: 100,
      };
      const autoSched = resolveReactorSchedule(makeInput({
        userTargetFps: 'auto',
        displayRefreshState,
        appliedDisableVsync: false,
      }));
      expect(autoSched.displayCap).toBe(hz);
      expect(autoSched.schedulerTargetFps).toBe(60);
      expect(autoSched.effectiveFps).toBe(60);
      expect(autoSched.budgetTargetFps).toBe(60);
      expect(autoSched.bypassPacerForVsync).toBe(hz === 60);
      expect(autoSched.shouldUseTimerHybrid).toBe(false);
    }

    // Verify AUTO actively paces to ~60 FPS on 144 Hz and 240 Hz displays
    for (const hz of [144, 240]) {
      const pacer = createFramePacer();
      const autoSched = resolveReactorSchedule(makeInput({
        userTargetFps: 'auto',
        displayRefreshState: { status: 'known', hz, source: 'electron_display', updatedAtMs: 0 },
      }));
      let rendered = 0;
      const stepMs = 1000 / hz;
      for (let i = 0; i <= hz; i++) {
        if (pacer.shouldRenderFrame(1000 + i * stepMs, autoSched).shouldRender) rendered++;
      }
      expect(rendered).toBeGreaterThanOrEqual(59);
      expect(rendered).toBeLessThanOrEqual(62);
    }

    // UNLIMITED with VSync ON vs VSync OFF vs unknown Hz
    const known144: DisplayRefreshState = {
      status: 'known',
      hz: 144,
      source: 'electron_display',
      updatedAtMs: 100,
    };
    const unlimitedVsyncOn = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      appliedDisableVsync: false,
      userTargetFps: 'unlimited',
    }));
    expect(unlimitedVsyncOn.displayCap).toBe(144);
    expect(unlimitedVsyncOn.schedulerTargetFps).toBeNull();
    expect(unlimitedVsyncOn.effectiveFps).toBe(144);
    expect(unlimitedVsyncOn.budgetTargetFps).toBe(60);
    expect(unlimitedVsyncOn.bypassPacerForVsync).toBe(true);

    const unlimitedVsyncOff = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      appliedDisableVsync: true,
      userTargetFps: 'unlimited',
    }));
    expect(unlimitedVsyncOff.displayCap).toBeNull();
    expect(unlimitedVsyncOff.schedulerTargetFps).toBeNull();
    expect(unlimitedVsyncOff.effectiveFps).toBeNull();
    expect(unlimitedVsyncOff.budgetTargetFps).toBe(60);

    const unlimitedUnknownHz = resolveReactorSchedule(makeInput({
      displayRefreshState: { status: 'unknown', hz: null, source: 'unknown', updatedAtMs: null },
      appliedDisableVsync: false,
      userTargetFps: 'unlimited',
    }));
    expect(unlimitedUnknownHz.displayCap).toBeNull();
    expect(unlimitedUnknownHz.effectiveFps).toBeNull();
    expect(unlimitedUnknownHz.budgetTargetFps).toBe(60);

    // UNLIMITED + active cap < 60 -> uses stricter active cap for budgetTargetFps
    const unlimitedBg = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      userTargetFps: 'unlimited',
      policyMode: 'BACKGROUND',
      policyTargetFps: 30,
    }));
    expect(unlimitedBg.effectiveFps).toBe(30);
    expect(unlimitedBg.budgetTargetFps).toBe(30);

    // Diagnostic mode with UNLIMITED also keeps budgetTargetFps = 60 (not 144)
    const diagUnlimited = resolveReactorSchedule(makeInput({
      isDiagnosticActive: true,
      displayRefreshState: known144,
      userTargetFps: 'unlimited',
      appliedDisableVsync: false,
    }));
    expect(diagUnlimited.effectiveFps).toBe(144);
    expect(diagUnlimited.budgetTargetFps).toBe(60);
  });

  it('enforces PerformanceStore policies and operator ACTIVE override without ignoring policyTargetFps', () => {
    const known144: DisplayRefreshState = {
      status: 'known',
      hz: 144,
      source: 'electron_display',
      updatedAtMs: 100,
    };

    // Automatic ACTIVE mode leaves headroom to userCap = 120 / unlimited
    const autoActive120 = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      userTargetFps: '120',
      policyMode: 'ACTIVE',
      policyTargetFps: 60,
      isOperatorOverride: false,
    }));
    expect(autoActive120.effectiveFps).toBe(120);
    expect(autoActive120.budgetTargetFps).toBe(120);

    // Operator override ACTIVE (60 FPS) enforces 60 FPS even with userTargetFps = 120 or unlimited,
    // while suppressing automatic Eco idle (15) and High compute load (20)
    const opActive120 = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      userTargetFps: '120',
      isOperatorOverride: true,
      isEcoIdleThrottled: true,
      isHighComputeLoad: true,
      policyMode: 'ACTIVE',
      policyTargetFps: 60,
    }));
    expect(opActive120.schedulerTargetFps).toBe(60);
    expect(opActive120.effectiveFps).toBe(60);
    expect(opActive120.budgetTargetFps).toBe(60);
    expect(opActive120.intentionalThrottleReason).toBe('none');

    const opActiveUnlimited = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      userTargetFps: 'unlimited',
      isOperatorOverride: true,
      policyMode: 'ACTIVE',
      policyTargetFps: 60,
    }));
    expect(opActiveUnlimited.schedulerTargetFps).toBe(60);
    expect(opActiveUnlimited.effectiveFps).toBe(60);
    expect(opActiveUnlimited.budgetTargetFps).toBe(60);

    // Operator override with sub-60 policy sets intentionalThrottleReason = 'policy_override'
    const opBg = resolveReactorSchedule(makeInput({
      displayRefreshState: known144,
      userTargetFps: 'unlimited',
      isOperatorOverride: true,
      policyMode: 'BACKGROUND',
      policyTargetFps: 30,
    }));
    expect(opBg.effectiveFps).toBe(30);
    expect(opBg.budgetTargetFps).toBe(30);
    expect(opBg.intentionalThrottleReason).toBe('policy_override');

    // BACKGROUND policy (30 FPS) enforced even when ecoMode is off (isEcoIdleThrottled = false)
    const bg = resolveReactorSchedule(makeInput({
      policyMode: 'BACKGROUND',
      policyTargetFps: 30,
      isEcoIdleThrottled: false,
    }));
    expect(bg.effectiveFps).toBe(30);
    expect(bg.shouldUseTimerHybrid).toBe(true);
    expect(bg.intentionalThrottleReason).toBe('background_policy');

    // GAME_MODE (15 FPS), BATTERY_SAVER (24 FPS), REMOTE_DESKTOP (30 FPS)
    expect(resolveReactorSchedule(makeInput({ policyMode: 'GAME_MODE', policyTargetFps: 15 })).effectiveFps).toBe(15);
    expect(resolveReactorSchedule(makeInput({ policyMode: 'BATTERY_SAVER', policyTargetFps: 24 })).effectiveFps).toBe(24);
    expect(resolveReactorSchedule(makeInput({ policyMode: 'REMOTE_DESKTOP', policyTargetFps: 30 })).effectiveFps).toBe(30);

    // Without operator override, compute load (20) and eco idle (15) apply
    const eco = resolveReactorSchedule(makeInput({ isEcoIdleThrottled: true, isHighComputeLoad: true }));
    expect(eco.effectiveFps).toBe(15);
    expect(eco.shouldUseTimerHybrid).toBe(true);

    // Diagnostic lease bypasses eco/policy throttling (and honors AUTO = 60)
    const diag = resolveReactorSchedule(makeInput({
      isDiagnosticActive: true,
      policyMode: 'GAME_MODE',
      policyTargetFps: 15,
      isEcoIdleThrottled: true,
      userTargetFps: 'auto',
    }));
    expect(diag.effectiveFps).toBe(60);
    expect(diag.budgetTargetFps).toBe(60);
    expect(diag.intentionalThrottleReason).toBe('diagnostic');

    // Hidden / context lost pauses completely
    expect(resolveReactorSchedule(makeInput({ isHidden: true })).paused).toBe(true);
    expect(resolveReactorSchedule(makeInput({ isContextLost: true })).paused).toBe(true);
  });

  it('paces 60 FPS and 120 FPS accurately on 144 Hz display using fractional phase accumulator without 1.2ms drift', () => {
    const pacer60 = createFramePacer();
    const sched60 = resolveReactorSchedule(makeInput({
      userTargetFps: '60',
      displayRefreshState: { status: 'known', hz: 144, source: 'electron_display', updatedAtMs: 0 },
    }));
    expect(sched60.bypassPacerForVsync).toBe(false);

    let rendered60 = 0;
    const step144 = 1000 / 144;
    for (let i = 0; i <= 144; i++) {
      const res = pacer60.shouldRenderFrame(1000 + i * step144, sched60);
      if (res.shouldRender) rendered60++;
    }
    // Over 1 second (inclusive of initial frame), should be ~60-61 frames (NOT 72 FPS caused by 1.2ms jitter)
    expect(rendered60).toBeGreaterThanOrEqual(59);
    expect(rendered60).toBeLessThanOrEqual(62);

    const pacer120 = createFramePacer();
    const sched120 = resolveReactorSchedule(makeInput({
      userTargetFps: '120',
      displayRefreshState: { status: 'known', hz: 144, source: 'electron_display', updatedAtMs: 0 },
    }));
    let rendered120 = 0;
    for (let i = 0; i <= 144; i++) {
      const res = pacer120.shouldRenderFrame(2000 + i * step144, sched120);
      if (res.shouldRender) rendered120++;
    }
    expect(rendered120).toBeGreaterThanOrEqual(118);
    expect(rendered120).toBeLessThanOrEqual(122);
  });

  it('bypasses accumulator at native VSync and handles long pauses without catch-up bursts', () => {
    const pacer = createFramePacer();
    const vsyncSched = resolveReactorSchedule(makeInput({
      userTargetFps: '144',
      displayRefreshState: { status: 'known', hz: 144, source: 'electron_display', updatedAtMs: 0 },
    }));
    expect(vsyncSched.bypassPacerForVsync).toBe(true);

    let rendered = 0;
    for (let i = 0; i < 10; i++) {
      if (pacer.shouldRenderFrame(1000 + i * (1000 / 144), vsyncSched).shouldRender) rendered++;
    }
    expect(rendered).toBe(10);

    // 30 FPS long pause (>500ms) renders once and does not burst on next 16ms tick
    const pacer30 = createFramePacer();
    const sched30 = resolveReactorSchedule(makeInput({ userTargetFps: '30' }));
    expect(pacer30.shouldRenderFrame(1000, sched30).shouldRender).toBe(true);
    expect(pacer30.shouldRenderFrame(2200, sched30).shouldRender).toBe(true);
    expect(pacer30.shouldRenderFrame(2216, sched30).shouldRender).toBe(false);
  });
});

