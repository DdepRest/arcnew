import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { audioDuckingManager } from '../../audio/audio-ducking-manager';
import { checkBargeInStop, cleanVoiceText, postProcessTranscriptionText } from './voice-postprocess.util';
import {
  PARTIAL_EVAL_THROTTLE_MS,
  handleStopWordAction,
  isListening,
  isModelLoaded,
  isTranscribing,
  isWakeWordSuspended,
  lastVadSpeechTime,
  modelProgress,
  partialTranscript,
  refreshActiveDialogueWindow,
  transcribeProgress,
  voiceRuntime,
} from './voice-fsm.state';
import { getEffectiveSttProvider } from './voice-audio-capture';
import {
  hasLeadingWakeWordInPartial,
  isDialogueWindowActive,
} from './voice-wake-trigger';
import {
  handleTranscriptionResult,
  scheduleVoiceKvPrefill,
} from './voice-transcription-handler';

export async function initWhisperWorkerModel(): Promise<void> {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  let requestedModel = settingsStore.sttModel || 'tiny';
  if (requestedModel.includes('zipformer')) {
    requestedModel = 'tiny';
    settingsStore.sttModel = 'tiny';
  }

  if (voiceRuntime.worker) {
    if (voiceRuntime.currentLoadedModel !== requestedModel) {
      logger.info(`[Whisper] Model changed from ${voiceRuntime.currentLoadedModel} to ${requestedModel}, reloading...`);
      voiceRuntime.worker.postMessage({ type: 'unload' });
      voiceRuntime.worker.terminate();
      voiceRuntime.worker = null;
      isTranscribing.value = false;
      isModelLoaded.value = false;
    } else {
      return;
    }
  }

  voiceRuntime.currentLoadedModel = requestedModel;
  const isRealElectron = typeof window !== 'undefined' && Boolean((window as any).api);
  if (isRealElectron) {
    logger.info('Voice: Electron mode detected. Using Sherpa via IPC, skipping Web Worker.');
    return;
  }
  if (getEffectiveSttProvider(settingsStore) !== 'whisper') return;

  uiStore.setSttLoading(0, settingsStore.sttModel || 'tiny');

  return new Promise<void>((resolve, reject) => {
    try {
      logger.info('Voice: Loading Whisper worker...');
      voiceRuntime.worker = new Worker(new URL('../../workers/whisper.worker.ts', import.meta.url), { type: 'module' });
      voiceRuntime.worker.addEventListener('message', (e) => {
        const { type, payload } = e.data;
        if (type === 'progress' && payload.status === 'progress') {
          const prog = Math.round(payload.progress);
          modelProgress.value = prog;
          uiStore.setSttLoading(prog, settingsStore.sttModel || 'tiny');
        } else if (type === 'loaded') {
          logger.info('Voice: Whisper model loaded successfully in worker.');
          isModelLoaded.value = true;
          uiStore.setSttLoading(100, settingsStore.sttModel || 'tiny');
          resolve();
        } else if (type === 'error_cache_corrupted') {
          logger.info('Voice: Corrupted cache detected via worker. Clearing transformers-cache and retrying...');
          voiceRuntime.worker?.postMessage({ type: 'clear_cache' });
        } else if (type === 'cache_cleared') {
          const modelName = useSettingsStore().sttModel || 'tiny';
          voiceRuntime.worker?.postMessage({ type: 'load', payload: { sttModel: modelName } });
        } else if (type === 'error') {
          const errMsg = String(payload || '');
          if ((errMsg.includes('Removing initializer') && errMsg.includes('not used by any node')) || errMsg.includes('Unable to determine content-length')) {
            return;
          }
          console.error('Voice: Worker Error:', payload);
          uiStore.setSttLoading(null);
          reject(new Error(payload));
        } else if (type === 'result') {
          logger.info('Voice: Transcriber result:', payload);
          transcribeProgress.value = 100;
          if (payload && payload.text) {
            const rawText = String(payload.text);
            const text = postProcessTranscriptionText(cleanVoiceText(rawText.toLowerCase().trim()), useSettingsStore().sttCorrections);
            if (text) handleTranscriptionResult(text, rawText);
          }
          isTranscribing.value = false;
        }
      });

      const modelName = settingsStore.sttModel || 'tiny';
      voiceRuntime.worker.postMessage({ type: 'load', payload: { sttModel: modelName } });
    } catch (err) {
      console.error('Voice: Failed to init worker', err);
      uiStore.setSttLoading(null);
      reject(err);
    }
  });
}

function reportSherpaUnavailable(settingsStore: any): boolean {
  const isSherpa = getEffectiveSttProvider(settingsStore) === 'sherpa' || /sherpa|zipformer|turbo/i.test(settingsStore.sttModel || '');
  const errorMessage = isSherpa
    ? `Модель ${settingsStore.sttModel || 'Sherpa'} не загружена. Перейдите в Model Hub для загрузки файлов модели.`
    : `STT модель недоступна. Переключение на Whisper.`;
  try {
    useUIStore().setSttError(errorMessage);
  } catch {}
  if (typeof window !== 'undefined' && window.dispatchEvent) {
    window.dispatchEvent(new CustomEvent('show-notification', { detail: { type: 'warning', message: errorMessage, duration: 5000 } }));
  } else if (typeof alert !== 'undefined') {
    alert(errorMessage);
  }
  if (typeof window !== 'undefined' && Boolean((window as any).api)) {
    isListening.value = false;
    return false;
  }
  settingsStore.sttProvider = 'whisper';
  voiceRuntime.isStartingListening = false;
  return true;
}

export async function startSherpaBackendSession(restartFn: () => Promise<void>): Promise<'ok' | 'stop' | 'retry'> {
  const settingsStore = useSettingsStore();
  if (typeof (window as any).api.startListening === 'function') {
    try {
      const res = await (window as any).api.startListening(settingsStore.sttModel);
      if (res === false || (res && res.success === false)) {
        console.warn('Voice: Sherpa STT backend unavailable. Falling back to built-in Whisper.');
        return reportSherpaUnavailable(settingsStore) ? 'retry' : 'stop';
      }
    } catch (err) {
      console.error('Voice: Failed calling startListening on backend:', err);
      return reportSherpaUnavailable(settingsStore) ? 'retry' : 'stop';
    }
  }

  if (voiceRuntime.partialUnsub) voiceRuntime.partialUnsub();
  if (typeof (window as any).api.onSttPartial === 'function') {
    voiceRuntime.partialUnsub = (window as any).api.onSttPartial((text: string) => {
      const now = Date.now();
      if (now - voiceRuntime.lastPartialEvalTime < PARTIAL_EVAL_THROTTLE_MS) return;
      voiceRuntime.lastPartialEvalTime = now;

      const cleanedPartial = text.replace(/\*MUSIC\*/gi, '').trim();
      partialTranscript.value = cleanedPartial;

      if (!isWakeWordSuspended.value && checkBargeInStop(cleanedPartial)) {
        handleStopWordAction(cleanedPartial, 'Partial');
        return;
      }

      const uiStore = useUIStore();
      if (uiStore.reactorState === 'speaking') {
        const isTtsActuallyActive =
          Boolean((window as any).audioManager?.isTtsPlaying?.()) || Date.now() - (uiStore.lastSpokenTime || 0) < 1500;
        if (!isTtsActuallyActive) uiStore.setReactorState('idle');
        else return;
      }

      if (hasLeadingWakeWordInPartial(cleanedPartial)) {
        lastVadSpeechTime.value = now;
        if (!isDialogueWindowActive() || !audioDuckingManager.isAudioDucked) {
          voiceRuntime.isGratitudeClosing = false;
          refreshActiveDialogueWindow();
          logger.info('Voice (Partial): Wake word detected in stream — immediately ducking background audio.');
        }
      }
      scheduleVoiceKvPrefill(cleanedPartial);
    });
  }

  if (voiceRuntime.finalUnsub) voiceRuntime.finalUnsub();
  if (typeof (window as any).api.onSttFinal === 'function') {
    voiceRuntime.finalUnsub = (window as any).api.onSttFinal((text: string) => {
      partialTranscript.value = '';
      voiceRuntime.currentPrefillUtteranceId = '';
      if (!text.trim()) return;
      lastVadSpeechTime.value = Date.now();
      const processed = postProcessTranscriptionText(cleanVoiceText(text), useSettingsStore().sttCorrections);
      if (!isWakeWordSuspended.value && (checkBargeInStop(processed) || checkBargeInStop(text))) {
        handleStopWordAction(processed || text, 'Final');
        return;
      }
      handleTranscriptionResult(processed, String(text));
    });
  }
  return 'ok';
}

export function startNativeSpeechSession(restartFn: () => Promise<void>): 'started' | 'fallback_whisper' | 'stop' {
  const settingsStore = useSettingsStore();
  const uiStore = useUIStore();
  const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

  if (!SpeechRecognition) {
    console.warn('Voice: Native Speech Recognition not supported in this browser/environment.');
    if ((window as any).api) {
      console.warn('Voice: Native STT not supported in Electron. Switching to local Sherpa STT engine.');
      settingsStore.sttProvider = 'sherpa';
      voiceRuntime.isStartingListening = false;
      restartFn();
      return 'stop';
    }
    if (confirm('Нативное распознавание недоступно. Использовать локальную модель Whisper? (Требует загрузки ~100MB)')) {
      settingsStore.sttProvider = 'whisper';
      return 'fallback_whisper';
    }
    return 'stop';
  }

  logger.info('Voice: Using Native Web Speech API (Edge Transcription) for maximum speed.');
  try {
    const recognition = new SpeechRecognition();
    recognition.lang = 'ru-RU';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onstart = () => {
      isListening.value = true;
      uiStore.setListening(true);
      uiStore.setReactorState('listening');
    };

    recognition.onresult = (event: any) => {
      lastVadSpeechTime.value = Date.now();
      let interimTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          const text = event.results[i][0].transcript;
          logger.info('Voice (Native Final):', text);
          partialTranscript.value = '';
          const processed = postProcessTranscriptionText(cleanVoiceText(text), useSettingsStore().sttCorrections);
          handleTranscriptionResult(processed, text);
        } else {
          interimTranscript += event.results[i][0].transcript;
        }
      }
      if (interimTranscript) {
        partialTranscript.value = interimTranscript;
        if (!isWakeWordSuspended.value && checkBargeInStop(interimTranscript)) {
          handleStopWordAction(interimTranscript, 'Native');
          return;
        }
        if (hasLeadingWakeWordInPartial(interimTranscript) && (!isDialogueWindowActive() || !audioDuckingManager.isAudioDucked)) {
          voiceRuntime.isGratitudeClosing = false;
          refreshActiveDialogueWindow();
          logger.info('Voice (Native Interim): Wake word detected — immediately ducking background audio.');
        }
        scheduleVoiceKvPrefill(interimTranscript);
      }
    };

    recognition.onerror = (event: any) => {
      console.error('Voice (Native) Error:', event.error);
      if (event.error === 'network') {
        console.warn('Voice: Network error in Native STT. Falling back to next available engine.');
        isListening.value = false;
        uiStore.setListening(false);
        uiStore.setReactorState('idle');
        voiceRuntime.nativeRecognition = null;
        if (settingsStore.sttProvider === 'native') {
          if ((window as any).api) {
            settingsStore.sttProvider = 'sherpa';
            uiStore.speak('Сетевая ошибка нативного распознавания. Переключаюсь на быстрый движок Sherpa.');
          } else {
            settingsStore.sttProvider = 'whisper';
            uiStore.speak('Сетевая ошибка нативного распознавания. Переключаюсь на локальную модель Whisper.');
          }
          setTimeout(() => restartFn(), 500);
        }
        return;
      }
      if (['no-speech', 'aborted', 'audio-capture', 'bad-grammar'].includes(event.error)) {
        logger.info(`Voice (Native): Transient error '${event.error}', keeping recognition session alive.`);
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        uiStore.speak('Доступ к микрофону запрещен или не поддерживается.');
      }
      isListening.value = false;
      uiStore.setListening(false);
      uiStore.setReactorState('idle');
    };

    recognition.onend = () => {
      if (isListening.value && voiceRuntime.nativeRecognition) {
        setTimeout(() => {
          if (isListening.value && voiceRuntime.nativeRecognition) {
            try { voiceRuntime.nativeRecognition.start(); } catch (e) { console.warn('Voice (Native): Keep-alive restart handled:', e); }
          }
        }, 150);
      }
    };

    recognition.start();
    voiceRuntime.nativeRecognition = recognition;
    return 'started';
  } catch (e) {
    console.error('Failed to start native recognition:', e);
    return 'stop';
  }
}
