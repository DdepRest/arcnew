import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { isTranscribing, transcribeProgress, voiceRuntime } from './voice-fsm.state';

export function getEffectiveSttProvider(store: any): string {
  const isElectron = typeof window !== 'undefined' && Boolean((window as any).api);
  if (isElectron) return 'sherpa';
  return store?.sttProvider || 'native';
}

export async function processWhisperAudioChunk(buffers: Float32Array[]): Promise<void> {
  if (buffers.length === 0 || isTranscribing.value) return;
  isTranscribing.value = true;
  transcribeProgress.value = 0;

  const intervalId = setInterval(() => {
    if (!isTranscribing.value) {
      clearInterval(intervalId);
      return;
    }
    if (transcribeProgress.value < 90) {
      transcribeProgress.value = Math.min(90, transcribeProgress.value + Math.floor(Math.random() * 12) + 6);
    }
  }, 120);

  logger.info('Voice: Processing audio chunk of length', buffers.length);
  if (buffers.length < 2) {
    logger.info('Voice: Chunk too short, discarding.');
    isTranscribing.value = false;
    return;
  }

  const settingsStore = useSettingsStore();
  let firstActiveIndex = -1;
  let lastActiveIndex = -1;
  const currentThreshold = settingsStore.sttVolumeThreshold || 0.003;

  for (let i = 0; i < buffers.length; i++) {
    const buf = buffers[i];
    let sum = 0;
    for (let j = 0; j < buf.length; j++) sum += buf[j] * buf[j];
    if (Math.sqrt(sum / buf.length) > currentThreshold) {
      if (firstActiveIndex === -1) firstActiveIndex = i;
      lastActiveIndex = i;
    }
  }

  let trimmedBuffers = buffers;
  if (firstActiveIndex !== -1) {
    const start = Math.max(0, firstActiveIndex - 2);
    const end = Math.min(buffers.length - 1, lastActiveIndex + 2);
    trimmedBuffers = buffers.slice(start, end + 1);
    logger.info(`Voice VAD: Trimmed silence. Original chunks: ${buffers.length}, Active chunks: ${trimmedBuffers.length}`);
  }

  if (trimmedBuffers.length < 2) {
    logger.info('Voice: Chunk too short after trimming, discarding.');
    isTranscribing.value = false;
    return;
  }

  if (settingsStore.sttNoiseReduction) {
    let maxRms = 0;
    for (const buf of trimmedBuffers) {
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      if (rms > maxRms) maxRms = rms;
    }
    const limit = settingsStore.sttVolumeThreshold || 0.015;
    if (maxRms < limit * 0.7) {
      logger.info(`Voice: Segment discarded as noise floor (Max RMS: ${maxRms.toFixed(5)} < limit: ${(limit * 0.7).toFixed(5)})`);
      isTranscribing.value = false;
      return;
    }
  }

  let totalLength = 0;
  for (const b of trimmedBuffers) totalLength += b.length;
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const b of trimmedBuffers) {
    merged.set(b, offset);
    offset += b.length;
  }

  let maxVal = 0;
  for (let i = 0; i < merged.length; i++) {
    const val = Math.abs(merged[i]);
    if (val > maxVal) maxVal = val;
  }
  if (maxVal > 0.005) {
    const scale = 0.9 / maxVal;
    for (let i = 0; i < merged.length; i++) merged[i] *= scale;
    logger.info(`Voice: Normalized audio from max peak ${maxVal.toFixed(4)} to 0.9 for higher quality STT`);
  }

  if (getEffectiveSttProvider(settingsStore) !== 'whisper') {
    logger.info(`Voice: processChunk called but provider is ${settingsStore.sttProvider}. Skipping Whisper transcription.`);
    isTranscribing.value = false;
    return;
  }

  try {
    logger.info('Voice: Calling transcriber...');
    if (!voiceRuntime.worker) {
      console.error('Voice: Whisper worker not initialized!');
      isTranscribing.value = false;
      return;
    }
    voiceRuntime.worker.postMessage({ type: 'transcribe', payload: { audio: merged, language: 'russian' } });
  } catch (error) {
    console.error('Voice: Transcription error:', error);
    isTranscribing.value = false;
  }
}
