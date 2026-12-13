import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { audioManager } from '../useAudioManager';
import {
  clearMonologueTimeout,
  isListening,
  isSpeakingVAD,
  isWorkletPaused,
  lastVadSpeechTime,
  partialTranscript,
  rmsLevel,
  stopCountdownTimer,
  voiceRuntime,
} from './voice-fsm.state';
import { VOICE_SAMPLE_RATE } from './voice-noise-calibration';
import { getEffectiveSttProvider, processWhisperAudioChunk } from './voice-whisper-chunk';

export { getEffectiveSttProvider } from './voice-whisper-chunk';

const SILENCE_DURATION_MS = 300;
let captureSessionGeneration = 0;

function isAudioContextClosed(ctx: AudioContext): boolean {
  return ctx.state === 'closed';
}

const CAPTURE_WORKLET_CODE = `
class AudioCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(512);
    this._pos = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const ch = input[0];
      let i = 0;
      while (i < ch.length) {
        const rem = 512 - this._pos;
        const copyLen = Math.min(rem, ch.length - i);
        this._buf.set(ch.subarray(i, i + copyLen), this._pos);
        this._pos += copyLen;
        i += copyLen;
        if (this._pos >= 512) {
          const out = this._buf.slice(0);
          this.port.postMessage(out, [out.buffer]);
          this._pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('audio-capture-processor', AudioCaptureProcessor);
`;

export function teardownVoiceAudioNodes(): void {
  captureSessionGeneration += 1;
  if (voiceRuntime.workletNode) {
    try {
      if ('port' in voiceRuntime.workletNode && voiceRuntime.workletNode.port) {
        voiceRuntime.workletNode.port.onmessage = null;
      }
      voiceRuntime.workletNode.disconnect();
    } catch (_) {}
    voiceRuntime.workletNode = null;
  }
  if (voiceRuntime.gainNode) {
    try { voiceRuntime.gainNode.disconnect(); } catch (_) {}
    voiceRuntime.gainNode = null;
  }
  if (voiceRuntime.mediaStream) {
    try { voiceRuntime.mediaStream.getTracks().forEach((t: MediaStreamTrack) => t.stop()); } catch (_) {}
    voiceRuntime.mediaStream = null;
  }
  if (voiceRuntime.audioContext) {
    if (voiceRuntime.audioContext.state !== 'closed') {
      try { voiceRuntime.audioContext.close().catch(() => {}); } catch (_) {}
    }
    voiceRuntime.audioContext = null;
  }
}

export async function startMicCapturePipeline(): Promise<void> {
  const settingsStore = useSettingsStore();
  const uiStore = useUIStore();
  teardownVoiceAudioNodes();
  const sessionGen = captureSessionGeneration;
  const isSessionStale = (): boolean => sessionGen !== captureSessionGeneration;

  try {
    stopCountdownTimer();
    clearMonologueTimeout();

    const baseAudioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: VOICE_SAMPLE_RATE,
    };

    let acquiredStream: MediaStream;
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({
        audio: settingsStore.sttSelectedMic
          ? { deviceId: { exact: settingsStore.sttSelectedMic }, ...baseAudioConstraints }
          : baseAudioConstraints,
      });
    } catch (micErr) {
      if (isSessionStale()) return;
      console.warn('Voice: Selected mic failed, falling back to default mic:', micErr);
      acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudioConstraints });
    }

    if (isSessionStale()) {
      try { acquiredStream.getTracks().forEach((t: MediaStreamTrack) => t.stop()); } catch (_) {}
      return;
    }
    voiceRuntime.mediaStream = acquiredStream;

    if (!voiceRuntime.audioContext || voiceRuntime.audioContext.state === 'closed') {
      voiceRuntime.audioContext = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE });
    }
    const audioContext = voiceRuntime.audioContext;
    if (audioContext.state === 'suspended') {
      try { await audioContext.resume(); } catch (resumeErr) { console.warn('Voice: AudioContext resume failed:', resumeErr); }
    }
    if (isSessionStale() || voiceRuntime.audioContext !== audioContext || isAudioContextClosed(audioContext)) {
      return;
    }

    const source = audioContext.createMediaStreamSource(acquiredStream);
    const gainNode = audioContext.createGain();
    voiceRuntime.gainNode = gainNode;
    gainNode.gain.value = 0;
    gainNode.connect(audioContext.destination);

    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    analyser.connect(gainNode);
    (window as any).sysAudioCtx = audioContext;
    audioManager.registerSttResources(acquiredStream, audioContext, analyser);

    let preSpeechBuffer: Float32Array[] = [];
    let electronAudioBuffer: Float32Array[] = [];
    let electronAudioSampleCount = 0;
    let soundDetectedSince: number | null = null;
    let lastSoundDetectedTime: number | null = null;
    let speechConfirmedInUtterance = false;
    let silenceStart: number | null = null;
    let isSpeaking = false;

    const handleAudioChunk = (inputData: Float32Array) => {
      if (isWorkletPaused.value) return;
      const chunk = new Float32Array(inputData);

      let sum = 0;
      for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
      const rms = Math.sqrt(sum / chunk.length);
      const currentThreshold = settingsStore.sttVolumeThreshold || 0.003;
      const now = Date.now();

      if (now - (window as any)._lastRmsUpdate > 66 || !(window as any)._lastRmsUpdate) {
        rmsLevel.value = rms;
        (window as any)._lastRmsUpdate = now;
      }

      let isSoundNow = (window as any)._isSoundNowStable || false;
      if (!isSoundNow && rms > currentThreshold) isSoundNow = true;
      else if (isSoundNow && rms < currentThreshold * 0.6) isSoundNow = false;
      (window as any)._isSoundNowStable = isSoundNow;

      if (isSoundNow) {
        lastSoundDetectedTime = now;
        if (soundDetectedSince === null) soundDetectedSince = now;
      } else if (lastSoundDetectedTime === null || now - lastSoundDetectedTime > 200) {
        soundDetectedSince = null;
      }

      const isElectronSherpa = getEffectiveSttProvider(settingsStore) === 'sherpa' && typeof (window as any).api?.streamAudioChunk === 'function';
      if (isElectronSherpa) {
        electronAudioBuffer.push(chunk);
        electronAudioSampleCount += chunk.length;
        if (electronAudioSampleCount >= 512) {
          const merged = new Float32Array(electronAudioSampleCount);
          let offset = 0;
          for (const b of electronAudioBuffer) {
            merged.set(b, offset);
            offset += b.length;
          }
          electronAudioBuffer = [];
          electronAudioSampleCount = 0;
          (window as any).api.streamAudioChunk(merged);
        }
        if (isSoundNow) {
          isSpeakingVAD.value = true;
          lastVadSpeechTime.value = now;
          (window as any)._vadMinDisplayTime = now;
        } else if (isSpeakingVAD.value && (!(window as any)._vadMinDisplayTime || now - (window as any)._vadMinDisplayTime > 300)) {
          isSpeakingVAD.value = false;
        }
        return;
      }

      const maxPreSpeechChunks = chunk.length <= 256 ? 40 : 8;
      if (!isSpeaking) {
        if (soundDetectedSince !== null && now - soundDetectedSince >= 90) {
          isSpeaking = true;
          isSpeakingVAD.value = true;
          lastVadSpeechTime.value = now;
          silenceStart = null;
          voiceRuntime.audioBuffer = [...preSpeechBuffer, chunk];
        } else {
          preSpeechBuffer.push(chunk);
          if (preSpeechBuffer.length > maxPreSpeechChunks) preSpeechBuffer.shift();
        }
      } else {
        voiceRuntime.audioBuffer.push(chunk);
        const textCandidate = partialTranscript.value?.trim() || '';
        if (!speechConfirmedInUtterance && isSpeakingVAD.value && textCandidate.length > 0) {
          speechConfirmedInUtterance = true;
          if (voiceRuntime.monologueTimeout === null) {
            voiceRuntime.monologueTimeout = setTimeout(() => {
              const currentPartial = (partialTranscript.value || '').trim();
              if (isSpeakingVAD.value === true && currentPartial.length > 0) {
                logger.info('Voice: Reached maximum speech command duration of 15.0s. Forcing transcription.');
                if (getEffectiveSttProvider(settingsStore) === 'sherpa' && typeof (window as any).api?.streamAudioEnd === 'function') {
                  (window as any).api.streamAudioEnd();
                } else {
                  processWhisperAudioChunk([...voiceRuntime.audioBuffer]);
                }
              } else if (getEffectiveSttProvider(settingsStore) === 'sherpa' && typeof (window as any).api?.streamAudioEnd === 'function') {
                (window as any).api.streamAudioEnd();
              }
              isSpeaking = false;
              speechConfirmedInUtterance = false;
              silenceStart = null;
              soundDetectedSince = null;
              lastSoundDetectedTime = null;
              voiceRuntime.audioBuffer = [];
              preSpeechBuffer = [];
              clearMonologueTimeout();
            }, 15000);
          }
        }

        if (isSoundNow) {
          silenceStart = null;
          if (!(window as any)._vadDebounceStart) (window as any)._vadDebounceStart = now;
          else if (now - (window as any)._vadDebounceStart > 200) {
            isSpeakingVAD.value = true;
            lastVadSpeechTime.value = now;
            (window as any)._vadMinDisplayTime = now;
          }
        } else {
          (window as any)._vadDebounceStart = null;
          if (!(window as any)._vadMinDisplayTime || now - (window as any)._vadMinDisplayTime > 500) {
            isSpeakingVAD.value = false;
          }
          if (!silenceStart) {
            silenceStart = now;
          } else if (now - silenceStart > SILENCE_DURATION_MS) {
            isSpeaking = false;
            speechConfirmedInUtterance = false;
            silenceStart = null;
            soundDetectedSince = null;
            lastSoundDetectedTime = null;
            if (getEffectiveSttProvider(settingsStore) === 'sherpa' && typeof (window as any).api?.streamAudioEnd === 'function') {
              (window as any).api.streamAudioEnd();
            } else {
              processWhisperAudioChunk(voiceRuntime.audioBuffer);
            }
            voiceRuntime.audioBuffer = [];
            preSpeechBuffer = [];
          }
        }
      }
    };

    const isPipelineInactive = (): boolean =>
      isSessionStale() ||
      voiceRuntime.audioContext !== audioContext ||
      isAudioContextClosed(audioContext) ||
      voiceRuntime.gainNode !== gainNode;

    try {
      let workletLoaded = false;
      if (audioContext.audioWorklet) {
        try {
          let blob: Blob | null = new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' });
          const blobUrl = URL.createObjectURL(blob);
          try { await audioContext.audioWorklet.addModule(blobUrl); } finally { URL.revokeObjectURL(blobUrl); blob = null; }
          if (isPipelineInactive()) {
            return;
          }
          voiceRuntime.workletNode = new AudioWorkletNode(audioContext, 'audio-capture-processor');
          voiceRuntime.workletNode.port.onmessage = (event: MessageEvent) => handleAudioChunk(event.data);
          source.connect(voiceRuntime.workletNode);
          voiceRuntime.workletNode.connect(gainNode);
          workletLoaded = true;
          logger.info('Voice: STT AudioWorkletNode successfully registered and active.');
        } catch (workletErr) {
          if (isPipelineInactive()) {
            return;
          }
          console.warn('Voice: AudioWorklet load failed, falling back to ScriptProcessor:', workletErr);
        }
      }
      if (!workletLoaded) {
        if (isPipelineInactive()) {
          return;
        }
        if (typeof audioContext.createScriptProcessor !== 'function') {
          throw new Error('AudioContext does not support AudioWorklet or ScriptProcessor');
        }
        const scriptProcessor = audioContext.createScriptProcessor(1024, 1, 1);
        scriptProcessor.onaudioprocess = (e) => handleAudioChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
        source.connect(scriptProcessor);
        scriptProcessor.connect(gainNode);
        voiceRuntime.workletNode = scriptProcessor;
        logger.info('Voice: STT ScriptProcessor fallback successfully registered and active.');
      }
    } catch (err) {
      if (isSessionStale()) return;
      console.error('Voice: Failed to initialize audio processing node.', err);
    }

    if (isPipelineInactive()) {
      return;
    }

    logger.info('Voice: STT Listening started.');
    isListening.value = true;
    uiStore.setListening(true);
    uiStore.setReactorState('listening');
  } catch (e: any) {
    if (isSessionStale()) return;
    console.warn('Voice: Microphone access failed or denied:', e?.message || e);
    isListening.value = false;
    uiStore.setListening(false);
    uiStore.setReactorState('idle');
    uiStore.speak('Доступ к микрофону запрещен или произошла ошибка инициализации. Убедитесь, что микрофон разрешен в настройках сайта.');
    teardownVoiceAudioNodes();
  }
}
