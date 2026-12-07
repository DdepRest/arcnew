import { watch } from 'vue';
import { logger } from '../utils/logger';
import { useSettingsStore } from '../features/settings/stores/settings.store';
import { useUIStore } from '../stores/ui.store';
import { audioManager } from './useAudioManager';
import { checkBargeInStop, postProcessTranscriptionText } from './voice/voice-postprocess.util';
import {
  type VoiceFSMState,
  type VoiceMode,
  applyAudioDucking,
  canOpenDialogueWindow,
  clearActiveDialogueWindow,
  clearMonologueTimeout,
  dictationTranscript,
  getVoiceState,
  handleStopWordAction,
  isListening,
  isModelLoaded,
  isSpeakingVAD,
  isTranscribing,
  isWakeWordSuspended,
  isWorkletPaused,
  lastActiveDialogueTime,
  modelProgress,
  partialTranscript,
  refreshActiveDialogueWindow,
  rmsLevel,
  safeCloseAudioContext,
  stopCountdownTimer,
  transcribeProgress,
  transcript,
  transitionVoiceState,
  voiceMode,
  voiceRuntime,
  voiceState,
} from './voice/voice-fsm.state';
import {
  getEffectiveSttProvider,
  startMicCapturePipeline,
  teardownVoiceAudioNodes,
} from './voice/voice-audio-capture';
import { calibrateVoiceNoiseLevel } from './voice/voice-noise-calibration';
import {
  initWhisperWorkerModel,
  startNativeSpeechSession,
  startSherpaBackendSession,
} from './voice/voice-providers';
import {
  evaluateVoiceTrigger,
  isDialogueWindowActive,
} from './voice/voice-wake-trigger';
import { handleTranscriptionResult } from './voice/voice-transcription-handler';

export type { VoiceFSMState, VoiceMode };
export {
  getVoiceState,
  transitionVoiceState,
  isWakeWordSuspended,
  isWorkletPaused,
  voiceMode,
  canOpenDialogueWindow,
  applyAudioDucking,
  safeCloseAudioContext,
};

function attachFocusListenersOnce(): void {
  if (typeof window === 'undefined' || voiceRuntime.focusListenersAttached) return;
  voiceRuntime.focusListenersAttached = true;
  let lastFocusState: boolean | null = null;
  let lastFocusTransitionAt = 0;

  const handleVoiceBlur = () => {
    if (lastFocusState === false) return;
    const now = Date.now();
    if (now - lastFocusTransitionAt < 1500) return;
    lastFocusState = false;
    lastFocusTransitionAt = now;
  };

  const handleVoiceFocus = () => {
    if (lastFocusState === true) return;
    lastFocusState = true;
    lastFocusTransitionAt = Date.now();
    if (voiceRuntime.audioContext && voiceRuntime.audioContext.state === 'suspended') {
      try { voiceRuntime.audioContext.resume().catch(() => {}); } catch (_) {}
    }
  };

  if ((window as any).api?.onFocusChanged) {
    (window as any).api.onFocusChanged((focused: boolean) => (focused ? handleVoiceFocus() : handleVoiceBlur()));
  } else {
    window.addEventListener('blur', handleVoiceBlur);
    window.addEventListener('focus', handleVoiceFocus);
  }
}

export function useVoice() {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();

  if (typeof window !== 'undefined' && (window as any).api?.onSttReady && !voiceRuntime.readyUnsub) {
    voiceRuntime.readyUnsub = (window as any).api.onSttReady((data: any) => {
      console.log('[STT] Worker ready, clearing error banner:', data?.model);
      uiStore.sttErrorText = null;
    });
  }

  const postProcessTranscription = (text: string): string =>
    postProcessTranscriptionText(text, useSettingsStore().sttCorrections);

  const isTriggeredByText = (text: string, rawText?: string): boolean =>
    evaluateVoiceTrigger(text, rawText).shouldProcess;

  const startListening = async (): Promise<void> => {
    if (isListening.value || voiceRuntime.isStartingListening) return;
    voiceRuntime.isStartingListening = true;
    try {
      stopCountdownTimer();
      const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognitionAPI) console.warn('Voice: SpeechRecognition API is NOT available in this environment.');
      else logger.info('Voice: SpeechRecognition API is available.');

      if (!settingsStore.sttProvider) {
        settingsStore.sttProvider = (window as any).api ? 'sherpa' : 'native';
      }

      const provider = getEffectiveSttProvider(settingsStore);
      if (provider === 'native' || provider === 'sherpa') isModelLoaded.value = true;

      if (provider === 'sherpa' && (window as any).api) {
        const res = await startSherpaBackendSession(startListening);
        if (res === 'retry') return startListening();
        if (res === 'stop') return;
      }

      if (provider === 'native') {
        const nativeRes = startNativeSpeechSession(startListening);
        if (nativeRes !== 'fallback_whisper') return;
      }

      if (getEffectiveSttProvider(settingsStore) === 'whisper') {
        if (!isModelLoaded.value) {
          initWhisperWorkerModel().catch((err) => console.error('Voice: STT model init failed during startup:', err));
        }
        if (!voiceRuntime.worker) {
          try { await initWhisperWorkerModel(); } catch (err) {
            console.error('Voice: Fallback worker init failed:', err);
            return;
          }
        }
      }

      await startMicCapturePipeline();
    } finally {
      voiceRuntime.isStartingListening = false;
    }
  };

  const suspendWakeWord = (pauseWorklet: boolean = false) => {
    voiceRuntime.wasListeningBeforeSuspend = isListening.value;
    isWakeWordSuspended.value = true;
    isWorkletPaused.value = pauseWorklet;
    dictationTranscript.value = '';
    partialTranscript.value = '';
    clearActiveDialogueWindow();
    voiceRuntime.audioBuffer = [];
    if (typeof window !== 'undefined' && typeof (window as any).api?.resetSttBuffer === 'function') {
      (window as any).api.resetSttBuffer();
    }
    logger.info(`Voice: WakeWord suspended for isolated dictation (pauseWorklet=${pauseWorklet}).`);
  };

  const resumeWakeWord = async () => {
    isWakeWordSuspended.value = false;
    isWorkletPaused.value = false;
    dictationTranscript.value = '';
    partialTranscript.value = '';
    voiceRuntime.audioBuffer = [];
    if (typeof window !== 'undefined' && typeof (window as any).api?.resetSttBuffer === 'function') {
      (window as any).api.resetSttBuffer();
    }
    if (voiceRuntime.audioContext && voiceRuntime.audioContext.state === 'suspended') {
      try { await voiceRuntime.audioContext.resume(); } catch (_) {}
    }
    if (voiceRuntime.wasListeningBeforeSuspend && !isListening.value) {
      await startListening();
    }
    logger.info('Voice: WakeWord resumed after dictation.');
  };

  const stopListening = () => {
    voiceRuntime.isStartingListening = false;
    stopCountdownTimer();
    clearMonologueTimeout();
    clearActiveDialogueWindow();
    const curUiStore = useUIStore();
    const curSettingsStore = useSettingsStore();

    if (getEffectiveSttProvider(curSettingsStore) === 'sherpa' && typeof (window as any).api?.stopListening === 'function') {
      (window as any).api.stopListening();
    }
    if (voiceRuntime.nativeRecognition) {
      try { voiceRuntime.nativeRecognition.stop(); } catch (e) { logger.warn('Ignored error in catch', e); }
      voiceRuntime.nativeRecognition = null;
    }
    try { audioManager.stopMicrophone(); } catch (_) {}
    teardownVoiceAudioNodes();

    if (voiceRuntime.partialUnsub) { voiceRuntime.partialUnsub(); voiceRuntime.partialUnsub = null; }
    if (voiceRuntime.finalUnsub) { voiceRuntime.finalUnsub(); voiceRuntime.finalUnsub = null; }
    voiceRuntime.audioBuffer.length = 0;
    partialTranscript.value = '';

    logger.info('Voice: STT Listening stopped.');
    isListening.value = false;
    curUiStore.setListening(false);
    curUiStore.setReactorState('idle');
  };

  watch(() => settingsStore.sttModel, async (newModel, oldModel) => {
    if (newModel !== oldModel && settingsStore.sttProvider === 'whisper') {
      logger.info(`[Whisper] Model changed from ${oldModel} to ${newModel}, reloading...`);
      if (voiceRuntime.worker) {
        voiceRuntime.worker.postMessage({ type: 'unload' });
        voiceRuntime.worker.terminate();
        voiceRuntime.worker = null;
      }
      isTranscribing.value = false;
      isModelLoaded.value = false;
      await initWhisperWorkerModel();
    }
  });

  attachFocusListenersOnce();

  return {
    isListening,
    isModelLoaded,
    isTranscribing,
    transcribeProgress,
    transcript,
    partialTranscript,
    dictationTranscript,
    isWakeWordSuspended,
    isWorkletPaused,
    suspendWakeWord,
    resumeWakeWord,
    modelProgress,
    isSpeakingVAD,
    rmsLevel,
    isDialogueWindowActive,
    refreshActiveDialogueWindow,
    clearActiveDialogueWindow,
    lastActiveDialogueTime,
    startListening,
    stopListening,
    calibrateNoiseLevel: calibrateVoiceNoiseLevel,
    isTriggeredByText,
    evaluateVoiceTrigger,
    resetWakeWordLock: () => {
      voiceRuntime.wakeWordLockUntil = 0;
      transitionVoiceState('IDLE');
    },
    getWakeWordLockUntil: () => voiceRuntime.wakeWordLockUntil,
    voiceState,
    voiceMode,
    canOpenDialogueWindow,
    getVoiceState,
    setVoiceState: transitionVoiceState,
    checkBargeInStop,
    handleStopWordAction,
    handleTranscriptionResult,
    postProcessTranscription,
  };
}
