import { useSettingsStore } from '../features/settings/stores/settings.store';

export interface WebAudioDspChain {
  inputNode: GainNode;
  syncFromSettings: () => void;
}

/**
 * Builds an optional WebAudio analog timbre & master volume chain before the AnalyserNode.
 * When `settingsStore.voiceDspEnabled` is false (default), audio passes cleanly through
 * `inputNode -> masterGain -> analyserNode`.
 * When `settingsStore.voiceDspEnabled` is true, audio routes through an analog broadcast
 * warmth/presence BiquadFilter + DynamicsCompressor chain.
 */
export function createWebAudioDspChain(
  ctx: AudioContext,
  destinationNode: AudioNode
): WebAudioDspChain {
  const inputNode = ctx.createGain();
  const dryGain = ctx.createGain();
  const wetGain = ctx.createGain();
  const masterGain = ctx.createGain();

  // Analog broadcast timbre chain (active when voiceDspEnabled === true)
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 65;
  highpass.Q.value = 0.707;

  const bassWarmth = ctx.createBiquadFilter();
  bassWarmth.type = 'peaking';
  bassWarmth.frequency.value = 115;
  bassWarmth.Q.value = 0.85;
  bassWarmth.gain.value = 3.2;

  const mudCut = ctx.createBiquadFilter();
  mudCut.type = 'peaking';
  mudCut.frequency.value = 340;
  mudCut.Q.value = 1.1;
  mudCut.gain.value = -1.8;

  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 2800;
  presence.Q.value = 0.9;
  presence.gain.value = 2.4;

  const airRollOff = ctx.createBiquadFilter();
  airRollOff.type = 'highshelf';
  airRollOff.frequency.value = 10500;
  airRollOff.gain.value = -1.2;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -22;
  compressor.knee.value = 6;
  compressor.ratio.value = 3.2;
  compressor.attack.value = 0.006;
  compressor.release.value = 0.12;

  // Dry path: inputNode -> dryGain -> masterGain
  inputNode.connect(dryGain);
  dryGain.connect(masterGain);

  // Wet DSP path: inputNode -> filters -> compressor -> wetGain -> masterGain
  inputNode.connect(highpass);
  highpass.connect(bassWarmth);
  bassWarmth.connect(mudCut);
  mudCut.connect(presence);
  presence.connect(airRollOff);
  airRollOff.connect(compressor);
  compressor.connect(wetGain);
  wetGain.connect(masterGain);

  masterGain.connect(destinationNode);

  const syncFromSettings = () => {
    try {
      const settings = useSettingsStore();
      const rawVol = Number(settings.voiceVolume ?? 1.0);
      const normVol = Number.isFinite(rawVol)
        ? Math.max(0, Math.min(1.5, rawVol > 1.5 ? rawVol / 100 : rawVol))
        : 1.0;
      const dspOn = Boolean(settings.voiceDspEnabled);

      masterGain.gain.value = normVol;
      dryGain.gain.value = dspOn ? 0.0 : 1.0;
      wetGain.gain.value = dspOn ? 1.12 : 0.0;
    } catch {
      masterGain.gain.value = 1.0;
      dryGain.gain.value = 1.0;
      wetGain.gain.value = 0.0;
    }
  };

  syncFromSettings();

  return {
    inputNode,
    syncFromSettings
  };
}
