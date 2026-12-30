import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';

export const VOICE_SAMPLE_RATE = 16000;

export async function calibrateVoiceNoiseLevel(): Promise<number> {
  const settingsStore = useSettingsStore();
  settingsStore.voiceCalibrationStatus = 'in_progress';
  let tempMediaStream: MediaStream | null = null;
  let tempAudioContext: AudioContext | null = null;
  let analyserNode: AnalyserNode | null = null;
  let tempGain: GainNode | null = null;
  const rmsValues: number[] = [];

  try {
    const baseAudio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: VOICE_SAMPLE_RATE };
    try {
      tempMediaStream = await navigator.mediaDevices.getUserMedia({
        audio: settingsStore.sttSelectedMic ? { deviceId: { exact: settingsStore.sttSelectedMic }, ...baseAudio } : baseAudio,
      });
    } catch (micErr) {
      console.warn('[Calibration] Selected microphone failed, falling back to default device:', micErr);
      try {
        tempMediaStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      } catch {
        throw new Error('Не удалось получить доступ к микрофону. Проверьте разрешения.');
      }
    }
    try { tempAudioContext = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE }); }
    catch { tempAudioContext = new AudioContext(); }

    const source = tempAudioContext.createMediaStreamSource(tempMediaStream);
    analyserNode = tempAudioContext.createAnalyser();
    analyserNode.fftSize = 2048;
    tempGain = tempAudioContext.createGain();
    tempGain.gain.setValueAtTime(0, tempAudioContext.currentTime);
    source.connect(analyserNode);
    analyserNode.connect(tempGain);

    const bufferLength = analyserNode.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    const startTime = Date.now();
    while (Date.now() - startTime < 2500) {
      analyserNode.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < bufferLength; i++) {
        const floatVal = (dataArray[i] - 128) / 128.0;
        sum += floatVal * floatVal;
      }
      const rms = Math.sqrt(sum / bufferLength);
      if (!isNaN(rms)) rmsValues.push(rms);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } catch (err: any) {
    console.error('Calibration failed completely:', err);
    settingsStore.voiceCalibrationStatus = 'absent';
    settingsStore.triggerSyncToast('Ошибка калибровки: ' + (err.message || 'Сбой микрофона'), () => {}, true, { hideAction: true });
    throw err;
  } finally {
    if (analyserNode) try { analyserNode.disconnect(); } catch (_) {}
    if (tempGain) try { tempGain.disconnect(); } catch (_) {}
    if (tempMediaStream) try { tempMediaStream.getTracks().forEach((track) => track.stop()); } catch (_) {}
    if (tempAudioContext && tempAudioContext.state !== 'closed') {
      try { tempAudioContext.close().catch(() => {}); } catch (_) {}
    }
  }

  let recommendedThreshold = 0.003;
  if (rmsValues.length > 0) {
    rmsValues.sort((a, b) => a - b);
    const noiseFloor = rmsValues[Math.floor(rmsValues.length * 0.4)];
    recommendedThreshold = Math.max(0.0015, Math.min(0.025, noiseFloor * 1.5 + 0.0005));
    logger.info(`[VAD Calibration] Finished. RMS Sample Count: ${rmsValues.length}. Noise Floor (40th pct): ${noiseFloor.toFixed(5)}. Configured Threshold: ${recommendedThreshold}`);
  } else {
    console.warn('[VAD Calibration] No RMS readings collected. Falling back to default threshold: 0.003');
  }

  settingsStore.sttVolumeThreshold = parseFloat(recommendedThreshold.toFixed(5));
  settingsStore.voiceCalibrationStatus = 'ready';
  return settingsStore.sttVolumeThreshold;
}
