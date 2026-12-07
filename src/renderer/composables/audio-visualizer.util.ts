export const VISUALIZER_WORKLET_CODE = [
  'class VisualizerWorklet extends AudioWorkletProcessor {',
  '  constructor() { super(); this._lastUpdate = currentTime; this._wasSilent = true; }',
  '  process(inputs) {',
  '    const input = inputs[0];',
  '    if (input && input.length > 0 && currentTime - this._lastUpdate > 0.05) {',
  '      this._lastUpdate = currentTime; const ch = input[0]; let sum = 0;',
  '      for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];',
  '      const rms = Math.sqrt(sum / ch.length);',
  '      if (rms > 0.001) { this._wasSilent = false; this.port.postMessage({ volume: rms }); }',
  '      else if (!this._wasSilent) { this._wasSilent = true; this.port.postMessage({ volume: 0 }); }',
  '    }',
  '    return true;',
  '  }',
  '}',
  "registerProcessor('visualizer-worklet', VisualizerWorklet);"
].join('\n');

export async function createVisualizerWorkletNode(
  audioContext: AudioContext,
  onVolume: (volume: number) => void,
  ttsMediaSourceNode: MediaElementAudioSourceNode | null
): Promise<AudioWorkletNode | null> {
  try {
    if (!audioContext.audioWorklet) return null;
    let blob: Blob | null = new Blob([VISUALIZER_WORKLET_CODE], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    try {
      await audioContext.audioWorklet.addModule(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
      blob = null;
    }
    const node = new AudioWorkletNode(audioContext, 'visualizer-worklet');
    node.port.onmessage = (event) => onVolume(event.data.volume);
    if (ttsMediaSourceNode) ttsMediaSourceNode.connect(node);
    return node;
  } catch (e) {
    console.warn('Failed to load Visualizer AudioWorklet', e);
    return null;
  }
}

export function bindMicAnalyser(stream: MediaStream, ctx: AudioContext, existingAnalyser?: AnalyserNode): AnalyserNode | null {
  try {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    let micAnalyser: AnalyserNode;
    if (existingAnalyser) {
      micAnalyser = existingAnalyser;
    } else {
      const micSource = ctx.createMediaStreamSource(stream);
      micAnalyser = ctx.createAnalyser();
      micAnalyser.fftSize = 256;
      micSource.connect(micAnalyser);
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;
      micAnalyser.connect(muteGain);
      muteGain.connect(ctx.destination);
    }
    micAnalyser.smoothingTimeConstant = 0.4;
    micAnalyser.minDecibels = -85;
    micAnalyser.maxDecibels = -20;
    return micAnalyser;
  } catch (err) {
    console.warn('[AudioManager] Failed to bind mic analyser:', err);
    return null;
  }
}

export function closeMicStreamAndContext(stream: MediaStream | null, ctx: AudioContext | null): void {
  if (stream) {
    try { stream.getTracks().forEach(track => track.stop()); } catch (_) {}
  }
  if (ctx) {
    try {
      if (!(ctx as any).__arcClosed && ctx.state !== 'closed') {
        (ctx as any).__arcClosed = true;
        const p = ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) {}
  }
}

export function computeFrequencyBands(
  analyser: AnalyserNode | null,
  mode: 'tts' | 'mic',
  buffer: Uint8Array<ArrayBuffer> | null,
  result: { bass: number; mid: number; treble: number; total: number }
): { buffer: Uint8Array<ArrayBuffer> | null; result: { bass: number; mid: number; treble: number; total: number } } {
  if (!analyser) {
    result.bass = 0; result.mid = 0; result.treble = 0; result.total = 0;
    return { buffer, result };
  }
  const binCount = analyser.frequencyBinCount;
  let targetArray = buffer;
  if (!targetArray || targetArray.length !== binCount) {
    targetArray = new Uint8Array(binCount);
  }
  analyser.getByteFrequencyData(targetArray);
  const totalBins = targetArray.length;
  const sumBins = (start: number, end: number) => {
    let sum = 0;
    for (let i = start; i < end; i++) sum += targetArray![i];
    return end > start ? sum / (end - start) / 255.0 : 0;
  };
  if (mode === 'mic') {
    const boost = (v: number) => (v > 0.025 ? Math.min(1.0, (v - 0.025) * 2.6) : 0);
    result.bass = boost(sumBins(1, Math.min(7, totalBins)));
    result.mid = boost(sumBins(7, Math.min(28, totalBins)));
    result.treble = boost(sumBins(28, Math.min(64, totalBins)));
    result.total = boost(sumBins(1, Math.min(48, totalBins)));
    return { buffer: targetArray, result };
  }
  const bEnd = Math.min(8, totalBins);
  const mEnd = Math.min(36, totalBins);
  const tEnd = Math.min(64, totalBins);
  result.bass = sumBins(0, bEnd);
  result.mid = sumBins(bEnd, mEnd);
  result.treble = sumBins(mEnd, tEnd);
  result.total = sumBins(0, totalBins);
  return { buffer: targetArray, result };
}
