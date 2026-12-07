import { ref } from 'vue';
import { logger } from '../../utils/logger';
import { useUIStore } from '../../stores/ui.store';
import { useModelDownloadStore } from '../../features/modelDownload/stores/modelDownload.store';
import { audioDuckingManager } from '../../audio/audio-ducking-manager';

export type VoiceFSMState = 'IDLE' | 'TRIGGERED' | 'PROCESSING';
export type VoiceMode = 'WAKE_WORD_ONLY' | 'ACTIVE_DIALOGUE';

export const ACTIVE_DIALOGUE_DURATION_MS = 15000;
export const WAKE_WORD_COOLDOWN_MS = 3000;
export const PARTIAL_EVAL_THROTTLE_MS = 250;

export const voiceState = ref<VoiceFSMState>('IDLE');
export const voiceMode = ref<VoiceMode>('WAKE_WORD_ONLY');
export const isListening = ref(false);
export const isModelLoaded = ref(false);
export const isTranscribing = ref(false);
export const transcribeProgress = ref(0);
export const transcript = ref('');
export const partialTranscript = ref('');
export const dictationTranscript = ref('');
export const modelProgress = ref(0);
export const isWakeWordSuspended = ref(false);
export const isWorkletPaused = ref(false);
export const isSpeakingVAD = ref(false);
export const rmsLevel = ref(0);
export const lastActiveDialogueTime = ref<number>(0);
export const dialogueWindowOpenedAt = ref<number>(0);
export const lastVadSpeechTime = ref<number>(0);

export const voiceRuntime = {
  wasListeningBeforeSuspend: false,
  isStartingListening: false,
  countdownInterval: null as number | null,
  lastStopWordTime: 0,
  monologueTimeout: null as ReturnType<typeof setTimeout> | null,
  isGratitudeClosing: false,
  pendingVoiceReply: false,
  processingStartedAt: 0,
  currentPrefillUtteranceId: '',
  worker: null as Worker | null,
  currentLoadedModel: null as string | null,
  audioContext: null as AudioContext | null,
  mediaStream: null as MediaStream | null,
  workletNode: null as any,
  gainNode: null as GainNode | null,
  nativeRecognition: null as any,
  audioBuffer: [] as Float32Array[],
  lastPartialEvalTime: 0,
  wakeWordLockUntil: 0,
  partialUnsub: null as any,
  finalUnsub: null as any,
  readyUnsub: null as any,
  focusListenersAttached: false,
};

export function getVoiceState(): VoiceFSMState {
  return voiceState.value;
}

export function transitionVoiceState(newState: VoiceFSMState) {
  if (voiceState.value === newState) return;
  const oldState = voiceState.value;
  voiceState.value = newState;
  if (newState === 'PROCESSING') {
    voiceRuntime.processingStartedAt = Date.now();
  } else if (newState === 'IDLE') {
    voiceRuntime.processingStartedAt = 0;
  }
  logger.info(`[VoiceFSM] Transition: ${oldState} -> ${newState}`);

  const isBusy = newState !== 'IDLE';
  if (typeof window !== 'undefined') {
    if ((window as any).api && typeof (window as any).api.setVoiceBusy === 'function') {
      (window as any).api.setVoiceBusy(isBusy);
    }
    try {
      const downloadStore = useModelDownloadStore();
      downloadStore.setPausedForVoice(isBusy);
    } catch {}
  }
}

export function canOpenDialogueWindow(): boolean {
  if (voiceRuntime.isGratitudeClosing) {
    return false;
  }
  return voiceMode.value === 'ACTIVE_DIALOGUE' || voiceRuntime.pendingVoiceReply;
}

export function clearMonologueTimeout() {
  if (voiceRuntime.monologueTimeout !== null) {
    clearTimeout(voiceRuntime.monologueTimeout);
    voiceRuntime.monologueTimeout = null;
  }
}

export function stopCountdownTimer() {
  if (voiceRuntime.countdownInterval !== null) {
    clearInterval(voiceRuntime.countdownInterval);
    voiceRuntime.countdownInterval = null;
  }
}

export function cancelVoiceKvPrefill(reason: string = 'voice_cancel'): void {
  voiceRuntime.currentPrefillUtteranceId = '';
  if (typeof window !== 'undefined' && typeof (window as any).api?.aiCancelPrefill === 'function') {
    Promise.resolve((window as any).api.aiCancelPrefill(reason)).catch(() => {});
  }
}

export function applyAudioDucking(enable: boolean) {
  if (enable) {
    audioDuckingManager.duck();
  } else {
    audioDuckingManager.restore();
  }
}

export function updateCountdownUI() {
  const uiStore = useUIStore();
  if (lastActiveDialogueTime.value <= 0) {
    uiStore.setConversationCountdown(0);
    stopCountdownTimer();
    return;
  }
  const now = Date.now();
  const isTtsSpeaking =
    uiStore.reactorState === 'speaking' ||
    Boolean(typeof window !== 'undefined' && (window as any).audioManager?.isTtsPlaying?.());
  const isProcessingActive =
    voiceState.value === 'PROCESSING' &&
    voiceRuntime.processingStartedAt > 0 &&
    now - voiceRuntime.processingStartedAt < 75000;

  if (isTtsSpeaking || isProcessingActive) {
    lastActiveDialogueTime.value = now;
    dialogueWindowOpenedAt.value = now;
    uiStore.setConversationCountdown(15);
    return;
  }

  const elapsedSec = (now - lastActiveDialogueTime.value) / 1000;
  const remainingSec = Math.max(0, 15 - Math.floor(elapsedSec));
  uiStore.setConversationCountdown(remainingSec);
  if (remainingSec <= 0) {
    lastActiveDialogueTime.value = 0;
    dialogueWindowOpenedAt.value = 0;
    stopCountdownTimer();
    applyAudioDucking(false);
    if (voiceState.value !== 'IDLE') {
      transitionVoiceState('IDLE');
      logger.info('[VoiceFSM] Auto-reset to IDLE on dialogue window timeout');
    }
    if (voiceMode.value === 'ACTIVE_DIALOGUE' && !voiceRuntime.pendingVoiceReply) {
      voiceMode.value = 'WAKE_WORD_ONLY';
    }
  }
}

export function refreshActiveDialogueWindow() {
  voiceMode.value = 'ACTIVE_DIALOGUE';
  const now = Date.now();
  dialogueWindowOpenedAt.value = now;
  lastActiveDialogueTime.value = now;
  stopCountdownTimer();
  updateCountdownUI();
  voiceRuntime.countdownInterval = globalThis.setInterval(updateCountdownUI, 500) as unknown as number;
  applyAudioDucking(true);
  logger.info('Voice: Active dialogue window refreshed (15s active window).');
}

export function clearActiveDialogueWindow() {
  voiceRuntime.pendingVoiceReply = false;
  cancelVoiceKvPrefill('clear_dialogue_window');
  applyAudioDucking(false);
  const isActive = lastActiveDialogueTime.value > 0 || dialogueWindowOpenedAt.value > 0;
  if (!isActive) return;

  lastActiveDialogueTime.value = 0;
  dialogueWindowOpenedAt.value = 0;
  stopCountdownTimer();
  updateCountdownUI();
  transitionVoiceState('IDLE');
  logger.info('Voice: Active dialogue window cleared.');
}

export function handleStopWordAction(sourceText: string, contextTag: string = ''): void {
  const now = Date.now();
  if (now - voiceRuntime.lastStopWordTime < 1000) return;
  voiceRuntime.lastStopWordTime = now;

  console.log(`[Voice] Stop word detected: "${sourceText}"`);
  logger.info(`Voice: Stop word detected${contextTag ? ` (${contextTag})` : ''}: "${sourceText}". Silencing dialogue.`);

  cancelVoiceKvPrefill('stop_word');
  clearActiveDialogueWindow();
  voiceRuntime.wakeWordLockUntil = Date.now() + 5000;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arc:stop-audio'));
  }
  const uiStore = useUIStore();
  uiStore.setSoftPaused(false);
  uiStore.setReactorState('idle');
}

export function safeCloseAudioContext(ctx: AudioContext | null | undefined): void {
  if (!ctx) return;
  try {
    if ((ctx as any).__arcClosed || (ctx as any).state === 'closed') return;
    (ctx as any).__arcClosed = true;
    try {
      if ((ctx as any).state !== 'closed') {
        const p = ctx.close();
        if (p && typeof p.then === 'function') p.then(() => {}).catch(() => {});
        else if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) {}
  } catch (_) {}
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('arc:clear-dialogue-window', () => {
    clearActiveDialogueWindow();
  });
  window.addEventListener('arc:tts-finish', () => {
    transitionVoiceState('IDLE');
    try {
      const uiStore = useUIStore();
      if (uiStore.reactorState === 'speaking') uiStore.setReactorState('idle');
    } catch (_) {}
    if (typeof (window as any)?.api?.resetSttBuffer === 'function') {
      (window as any).api.resetSttBuffer();
    }
    voiceRuntime.audioBuffer = [];
    if (voiceRuntime.isGratitudeClosing) {
      voiceRuntime.isGratitudeClosing = false;
      voiceRuntime.pendingVoiceReply = false;
      clearActiveDialogueWindow();
      logger.info('Voice: Suppressed dialogue window reopening due to gratitude closing.');
    } else if (canOpenDialogueWindow()) {
      voiceRuntime.pendingVoiceReply = false;
      refreshActiveDialogueWindow();
    } else {
      logger.info('Voice: Suppressed dialogue window refresh on tts-finish (canOpenDialogueWindow is false).');
    }
  });
  window.addEventListener('arc:stop-audio', () => {
    transitionVoiceState('IDLE');
    try {
      const uiStore = useUIStore();
      if (uiStore.reactorState === 'speaking') uiStore.setReactorState('idle');
    } catch (_) {}
    if (typeof (window as any)?.api?.resetSttBuffer === 'function') {
      (window as any).api.resetSttBuffer();
    }
    voiceRuntime.audioBuffer = [];
    clearActiveDialogueWindow();
  });
}
