import { describe, it, expect } from 'vitest';
import {
  STATE_SIGNATURES,
  resolveSignatureForState,
  createDefaultSignature,
  lerpSignature,
  computeOverloadPulseInjection,
  computeAlarmZoneModulation,
  computeDeterministicCoreJitterOffset,
  computeCorePatternBoost,
  computeConduitRunnerProgress,
} from './reactor-signatures';

describe('Reactor State Signatures (ARC-066)', () => {
  it('should define separate signature profiles for all core states including distinct alert, error, and success', () => {
    expect(STATE_SIGNATURES.idle).toBeDefined();
    expect(STATE_SIGNATURES.listening).toBeDefined();
    expect(STATE_SIGNATURES.processing).toBeDefined();
    expect(STATE_SIGNATURES.speaking).toBeDefined();
    expect(STATE_SIGNATURES.alert).toBeDefined();
    expect(STATE_SIGNATURES.error).toBeDefined();
    expect(STATE_SIGNATURES.success).toBeDefined();

    // ALERT and ERROR must be separate objects with distinct operational parameters
    expect(STATE_SIGNATURES.error).not.toBe(STATE_SIGNATURES.alert);
    expect(STATE_SIGNATURES.error.runnerSpeed).toBeLessThan(STATE_SIGNATURES.alert.runnerSpeed);
    expect(STATE_SIGNATURES.error.particleEmission).toBeLessThan(STATE_SIGNATURES.alert.particleEmission);
    expect(STATE_SIGNATURES.error.turbineRPM).toBeLessThan(STATE_SIGNATURES.alert.turbineRPM);
    expect(STATE_SIGNATURES.error.pulseRate).toBeLessThan(STATE_SIGNATURES.alert.pulseRate);

    // ERROR dustDriftVector must preserve original coordinates
    expect(STATE_SIGNATURES.error.dustDriftVector).toEqual({
      x: 0.08,
      y: -0.05,
      z: 0.0,
      pullTowardsCenter: false,
    });

    // Listening must flow inward (-1) and pull dust towards center
    expect(STATE_SIGNATURES.listening.runnerDirection).toBe(-1);
    expect(STATE_SIGNATURES.listening.dustDriftVector.pullTowardsCenter).toBe(true);

    // Processing must have max turbine RPM (3.0) and irregular search rhythm
    expect(STATE_SIGNATURES.processing.turbineRPM).toBe(3.0);
    expect(STATE_SIGNATURES.processing.pulsePattern).toBe('irregular');

    // Speaking must have audio reactive pattern, outward flow, and 1.85 particle focus
    expect(STATE_SIGNATURES.speaking.runnerDirection).toBe(1);
    expect(STATE_SIGNATURES.speaking.pulsePattern).toBe('audio_reactive');
    expect(STATE_SIGNATURES.speaking.zoneFocus.particles).toBe(1.85);
  });

  it('should resolve signature correctly for all states and processing aliases without mapping error to alert', () => {
    expect(resolveSignatureForState('idle')).toBe(STATE_SIGNATURES.idle);
    expect(resolveSignatureForState('listening')).toBe(STATE_SIGNATURES.listening);
    expect(resolveSignatureForState('processing')).toBe(STATE_SIGNATURES.processing);
    expect(resolveSignatureForState('route_generation')).toBe(STATE_SIGNATURES.processing);
    expect(resolveSignatureForState('loading_llm')).toBe(STATE_SIGNATURES.processing);
    expect(resolveSignatureForState('loading_whisper')).toBe(STATE_SIGNATURES.processing);
    expect(resolveSignatureForState('rollback_in_progress')).toBe(STATE_SIGNATURES.processing);
    expect(resolveSignatureForState('speaking')).toBe(STATE_SIGNATURES.speaking);
    expect(resolveSignatureForState('alert')).toBe(STATE_SIGNATURES.alert);
    expect(resolveSignatureForState('error')).toBe(STATE_SIGNATURES.error);
    expect(resolveSignatureForState('error')).not.toBe(STATE_SIGNATURES.alert);
    expect(resolveSignatureForState('success')).toBe(STATE_SIGNATURES.success);
  });

  it('should smoothly interpolate vector using exponential lerp and near-instantaneously for error', () => {
    const current = createDefaultSignature();
    const target = STATE_SIGNATURES.processing;

    expect(current.turbineRPM).toBeCloseTo(0.35, 2);
    lerpSignature(current, target, 0.1, false);
    expect(current.turbineRPM).toBeGreaterThan(0.35);
    expect(current.turbineRPM).toBeLessThan(3.0);

    for (let i = 0; i < 20; i++) {
      lerpSignature(current, target, 0.1, false);
    }
    expect(current.turbineRPM).toBeCloseTo(3.0, 1);

    const errCurrent = createDefaultSignature();
    lerpSignature(errCurrent, STATE_SIGNATURES.error, 0.08, true);
    expect(errCurrent.coreJitter).toBeGreaterThan(0.7);
  });

  it('should enforce hue-invariance across all states (Theme Matrix Test)', () => {
    for (const stateKey in STATE_SIGNATURES) {
      const sig = STATE_SIGNATURES[stateKey as keyof typeof STATE_SIGNATURES];
      expect((sig as any).paletteColorHex).toBeUndefined();
      expect((sig as any).hex).toBeUndefined();
      expect((sig as any).color).toBeUndefined();
      expect((sig as any).hue).toBeUndefined();
    }
  });

  it('should verify pairwise vectors are distinct by >= 2.0 on >= 2 channels across core states including alert and error', () => {
    const coreStates = ['idle', 'listening', 'processing', 'speaking', 'alert', 'error'] as const;

    for (let i = 0; i < coreStates.length; i++) {
      for (let j = i + 1; j < coreStates.length; j++) {
        const s1 = STATE_SIGNATURES[coreStates[i]];
        const s2 = STATE_SIGNATURES[coreStates[j]];

        const scalarPairs: [number, number][] = [
          [s1.glowIntensity, s2.glowIntensity],
          [s1.runnerSpeed, s2.runnerSpeed],
          [s1.particleEmission, s2.particleEmission],
          [s1.turbineRPM, s2.turbineRPM],
          [s1.pulseRate, s2.pulseRate],
          [s1.bloomBias, s2.bloomBias],
          [s1.coreJitter, s2.coreJitter],
          [s1.apertureOpen, s2.apertureOpen],
          [s1.zoneFocus.core, s2.zoneFocus.core],
          [s1.zoneFocus.lattice, s2.zoneFocus.lattice],
          [s1.zoneFocus.trench, s2.zoneFocus.trench],
          [s1.zoneFocus.rings, s2.zoneFocus.rings],
          [s1.zoneFocus.particles, s2.zoneFocus.particles],
        ];

        const twoXDiffChannels = scalarPairs.filter(([v1, v2]) => {
          const min = Math.min(v1, v2);
          const max = Math.max(v1, v2);
          return min > 0 ? max / min >= 2.0 : max >= 0.5;
        });

        expect(
          twoXDiffChannels.length,
          `Pair (${coreStates[i]}, ${coreStates[j]}) failed >= 2.0 distinction on >= 2 channels`
        ).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('should evaluate conduit-runner precedence with ERROR localized in [0.04, 0.22] normally and [0.08, 0.12] under reduced motion, while ALERT maintains full circulation', () => {
    let maxErrorNormalU = 0;
    let minErrorNormalU = 1;
    let maxErrorReducedU = 0;
    let minErrorReducedU = 1;
    let maxAlertNormalU = 0;
    let maxAlertReducedU = 0;
    let maxProcessingU = 0;

    for (let step = 0; step < 120; step++) {
      const t = step * 0.05;
      for (const idx of [0, 1, 2]) {
        const uErrNorm = computeConduitRunnerProgress(
          'error',
          STATE_SIGNATURES.error.pulsePattern,
          STATE_SIGNATURES.error.runnerSpeed,
          t,
          idx,
          0.0,
          false
        );
        const uErrRed = computeConduitRunnerProgress(
          'error',
          STATE_SIGNATURES.error.pulsePattern,
          STATE_SIGNATURES.error.runnerSpeed,
          t,
          idx,
          0.0,
          true
        );
        maxErrorNormalU = Math.max(maxErrorNormalU, uErrNorm);
        minErrorNormalU = Math.min(minErrorNormalU, uErrNorm);
        maxErrorReducedU = Math.max(maxErrorReducedU, uErrRed);
        minErrorReducedU = Math.min(minErrorReducedU, uErrRed);
      }

      const uAlertNorm = computeConduitRunnerProgress(
        'alert',
        STATE_SIGNATURES.alert.pulsePattern,
        STATE_SIGNATURES.alert.runnerSpeed,
        t,
        0,
        0.0,
        false
      );
      const uAlertRed = computeConduitRunnerProgress(
        'alert',
        STATE_SIGNATURES.alert.pulsePattern,
        STATE_SIGNATURES.alert.runnerSpeed,
        t,
        0,
        0.0,
        true
      );
      const uProc = computeConduitRunnerProgress(
        'processing',
        STATE_SIGNATURES.processing.pulsePattern,
        STATE_SIGNATURES.processing.runnerSpeed,
        t,
        0,
        0.0,
        false
      );

      maxAlertNormalU = Math.max(maxAlertNormalU, uAlertNorm);
      maxAlertReducedU = Math.max(maxAlertReducedU, uAlertRed);
      maxProcessingU = Math.max(maxProcessingU, uProc);
    }

    // Normal-motion ERROR stays within [0.04, 0.22] and never reaches 0.95
    expect(minErrorNormalU).toBeGreaterThanOrEqual(0.04);
    expect(maxErrorNormalU).toBeLessThanOrEqual(0.22);
    expect(maxErrorNormalU).toBeLessThan(0.95);

    // Reduced-motion ERROR stays within [0.08, 0.12] and never reaches 0.95
    expect(minErrorReducedU).toBeGreaterThanOrEqual(0.08);
    expect(maxErrorReducedU).toBeLessThanOrEqual(0.12);
    expect(maxErrorReducedU).toBeLessThan(0.95);

    // ALERT (both normal and reduced motion) and PROCESSING traverse full conduit length and cross >= 0.95
    expect(maxAlertNormalU).toBeGreaterThanOrEqual(0.95);
    expect(maxAlertReducedU).toBeGreaterThanOrEqual(0.95);
    expect(maxProcessingU).toBeGreaterThanOrEqual(0.95);

    // Reduced-motion ALERT removes sinusoidal phase modulation compared to normal-motion ALERT
    const uAlertNormSample = computeConduitRunnerProgress('alert', 'irregular', 0.45, 0.35, 0, 0, false);
    const uAlertRedSample = computeConduitRunnerProgress('alert', 'irregular', 0.45, 0.35, 0, 0, true);
    expect(uAlertNormSample).not.toBeCloseTo(uAlertRedSample, 4);

    // LISTENING moves inward (u decreases as time advances within a cycle)
    const uListen0 = computeConduitRunnerProgress('listening', 'regular', 0.85, 0.1, 0, 0, false);
    const uListen1 = computeConduitRunnerProgress('listening', 'regular', 0.85, 0.2, 0, 0, false);
    expect(uListen1).toBeLessThan(uListen0);

    // SPEAKING accelerates outward with mid audio
    const uSpeakSilent = computeConduitRunnerProgress('speaking', 'audio_reactive', 1.2, 0.15, 0, 0.0, false);
    const uSpeakActive = computeConduitRunnerProgress('speaking', 'audio_reactive', 1.2, 0.15, 0, 0.6, false);
    expect(uSpeakActive).not.toBeCloseTo(uSpeakSilent, 4);

    // IDLE and SUCCESS use steady outward propagation
    const uIdle0 = computeConduitRunnerProgress('idle', 'regular', 0.25, 0.2, 0, 0, false);
    const uIdle1 = computeConduitRunnerProgress('idle', 'regular', 0.25, 0.6, 0, 0, false);
    const uSuccess0 = computeConduitRunnerProgress('success', 'regular', 1.5, 0.1, 0, 0, false);
    const uSuccess1 = computeConduitRunnerProgress('success', 'regular', 1.5, 0.2, 0, 0, false);
    expect(uIdle1).toBeGreaterThan(uIdle0);
    expect(uSuccess1).toBeGreaterThan(uSuccess0);
  });

  it('regression: ERROR and ALERT immediately use their own trajectories upon transitioning from LISTENING while runnerDirection is negative', () => {
    const midLerpToError = {
      ...STATE_SIGNATURES.listening,
      dustDriftVector: { ...STATE_SIGNATURES.listening.dustDriftVector },
      zoneFocus: { ...STATE_SIGNATURES.listening.zoneFocus },
    };
    lerpSignature(midLerpToError, STATE_SIGNATURES.error, 0.005, true);
    expect(midLerpToError.runnerDirection).toBeLessThan(0);

    for (let step = 0; step < 40; step++) {
      const t = step * 0.04;
      const uErrorFromListening = computeConduitRunnerProgress(
        'error',
        midLerpToError.pulsePattern,
        midLerpToError.runnerSpeed,
        t,
        0,
        0,
        false
      );
      expect(uErrorFromListening).toBeGreaterThanOrEqual(0.04);
      expect(uErrorFromListening).toBeLessThanOrEqual(0.22);
      expect(uErrorFromListening).toBeLessThan(0.95);
    }

    const midLerpToAlert = {
      ...STATE_SIGNATURES.listening,
      dustDriftVector: { ...STATE_SIGNATURES.listening.dustDriftVector },
      zoneFocus: { ...STATE_SIGNATURES.listening.zoneFocus },
    };
    lerpSignature(midLerpToAlert, STATE_SIGNATURES.alert, 0.005, true);
    expect(midLerpToAlert.runnerDirection).toBeLessThan(0);

    const uAlertT0 = computeConduitRunnerProgress(
      'alert',
      midLerpToAlert.pulsePattern,
      midLerpToAlert.runnerSpeed,
      0.05,
      0,
      0,
      true
    );
    const uAlertT1 = computeConduitRunnerProgress(
      'alert',
      midLerpToAlert.pulsePattern,
      midLerpToAlert.runnerSpeed,
      0.15,
      0,
      0,
      true
    );
    expect(uAlertT1).toBeGreaterThan(uAlertT0);
  });

  it('should provide deterministic alarm modulation across all 5 pure functions and respect prefers-reduced-motion including trench zone', () => {
    const t = 3.456;

    // 1. Overload pulse injection: deterministic & subdued under reduced motion
    const ovAlert1 = computeOverloadPulseInjection('alert', t, false);
    const ovAlert2 = computeOverloadPulseInjection('alert', t, false);
    const ovError = computeOverloadPulseInjection('error', t, false);
    expect(ovAlert1).toBe(ovAlert2);
    expect(ovAlert1).not.toBe(ovError);
    expect(computeOverloadPulseInjection('idle', t, false)).toBe(0);
    expect(computeOverloadPulseInjection('alert', t, true)).toBeLessThanOrEqual(0.16);
    expect(computeOverloadPulseInjection('error', t, true)).toBeLessThanOrEqual(0.11);

    // 2. Alarm zone modulation: deterministic, phase-separated for lattice, trench, and rings, and subdued under reduced motion
    const zLat1 = computeAlarmZoneModulation('alert', t, 3.2, 'lattice', false);
    const zLat2 = computeAlarmZoneModulation('alert', t, 3.2, 'lattice', false);
    const zTrench1 = computeAlarmZoneModulation('alert', t, 3.2, 'trench', false);
    const zTrench2 = computeAlarmZoneModulation('alert', t, 3.2, 'trench', false);
    const zRing = computeAlarmZoneModulation('alert', t, 3.2, 'rings', false);
    const zErrTrench = computeAlarmZoneModulation('error', t, 1.4, 'trench', false);
    const zErrTrenchReduced = computeAlarmZoneModulation('error', t, 1.4, 'trench', true);
    expect(zLat1).toBe(zLat2);
    expect(zTrench1).toBe(zTrench2);
    expect(zLat1).not.toBe(zTrench1);
    expect(zTrench1).not.toBe(zRing);
    expect(zTrench1).not.toBe(zErrTrench);
    expect(zErrTrenchReduced).toBeGreaterThanOrEqual(0.68);
    expect(zErrTrenchReduced).toBeLessThanOrEqual(0.80);
    expect(computeAlarmZoneModulation('idle', t, 0.1, 'trench', false)).toBe(1.0);

    // 3. Deterministic core jitter: repeatable per axis and zero under reduced motion
    const jx1 = computeDeterministicCoreJitterOffset(t, 0.75, 'x', false);
    const jx2 = computeDeterministicCoreJitterOffset(t, 0.75, 'x', false);
    const jy1 = computeDeterministicCoreJitterOffset(t, 0.75, 'y', false);
    expect(jx1).toBe(jx2);
    expect(jx1).not.toBe(jy1);
    expect(computeDeterministicCoreJitterOffset(t, 0.75, 'x', true)).toBe(0.0);
    expect(computeDeterministicCoreJitterOffset(t, 0.75, 'y', true)).toBe(0.0);

    // 4. Core pattern boost: deterministic for alert, error, processing, speaking, listening, idle, success
    const bErr1 = computeCorePatternBoost('error', 'irregular', 1.4, t, 0, 0, 0, false);
    const bErr2 = computeCorePatternBoost('error', 'irregular', 1.4, t, 0, 0, 0, false);
    const bAlert = computeCorePatternBoost('alert', 'irregular', 3.2, t, 0, 0, 0, false);
    const bProc = computeCorePatternBoost('processing', 'irregular', 1.8, t, 0, 0, 0, false);
    expect(bErr1).toBe(bErr2);
    expect(bErr1).not.toBe(bAlert);
    expect(bErr1).not.toBe(bProc);
    expect(Math.abs(computeCorePatternBoost('error', 'irregular', 1.4, t, 0, 0, 0, true))).toBeLessThanOrEqual(0.19);
    expect(Math.abs(computeCorePatternBoost('alert', 'irregular', 3.2, t, 0, 0, 0, true))).toBeLessThanOrEqual(0.23);

    // 5. Conduit runner progress: deterministic repeatability in both normal and reduced motion
    const cNorm1 = computeConduitRunnerProgress('error', 'irregular', 0.08, t, 1, 0, false);
    const cNorm2 = computeConduitRunnerProgress('error', 'irregular', 0.08, t, 1, 0, false);
    const cRed1 = computeConduitRunnerProgress('error', 'irregular', 0.08, t, 1, 0, true);
    const cRed2 = computeConduitRunnerProgress('error', 'irregular', 0.08, t, 1, 0, true);
    expect(cNorm1).toBe(cNorm2);
    expect(cRed1).toBe(cRed2);
  });
});
