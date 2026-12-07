import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { useChatStore } from '../../features/chat/stores/chat.store';
import { useSessionsStore } from '../../features/chat/stores/sessions.store';
import { sanitizeRawContent } from '../../features/chat/utils/markdown';
import { restorePunctuation } from '../../../shared/utils/russian-punctuator';
import { isStopCommand, isGratitudeCommand } from '../../../shared/utils/stop-command';
import { generateGratitudeResponse } from '../../features/commands/commands.utils';
import { checkBargeInStop, cleanVoiceText, postProcessTranscriptionText } from './voice-postprocess.util';
import {
  cancelVoiceKvPrefill,
  clearActiveDialogueWindow,
  dialogueWindowOpenedAt,
  dictationTranscript,
  handleStopWordAction,
  isWakeWordSuspended,
  lastVadSpeechTime,
  refreshActiveDialogueWindow,
  transcript,
  transitionVoiceState,
  voiceMode,
  voiceRuntime,
} from './voice-fsm.state';
import {
  evaluateVoiceTrigger,
  getCanonicalWakeWords,
  hasLeadingWakeWordInPartial,
  isDialogueWindowActive,
} from './voice-wake-trigger';

let lastTranscriptionText = '';
let lastTranscriptionTime = 0;

export function scheduleVoiceKvPrefill(rawPartialText: string): void {
  if (
    !rawPartialText ||
    rawPartialText === 'СЛУШАЮ...' ||
    isWakeWordSuspended.value ||
    typeof window === 'undefined' ||
    typeof (window as any).api?.aiPrefillPartial !== 'function'
  ) {
    return;
  }

  const cleaned = cleanVoiceText(rawPartialText);
  if (!cleaned) return;
  const settingsStore = useSettingsStore();
  const processed = postProcessTranscriptionText(cleaned, settingsStore.sttCorrections);
  const lower = processed.toLowerCase().trim();
  if (!lower) return;

  if (checkBargeInStop(lower) || isStopCommand(lower) || isGratitudeCommand(lower)) {
    cancelVoiceKvPrefill('stop_or_closer_partial');
    return;
  }

  const wakeHit = hasLeadingWakeWordInPartial(processed) || hasLeadingWakeWordInPartial(rawPartialText);
  if (!(!settingsStore.sttKeywordsEnabled || wakeHit || isDialogueWindowActive())) return;

  if (!voiceRuntime.currentPrefillUtteranceId) {
    voiceRuntime.currentPrefillUtteranceId = `utt_${Date.now()}`;
  }

  let context: Array<{ role: string; content: string }> = [];
  try {
    const chatStore = useChatStore();
    const sessionsStore = useSessionsStore();
    context = (chatStore.messages || []).slice(-9).map((m: any) => ({
      role: m.role,
      content: sanitizeRawContent(m.content || ''),
    }));
    const currentSession = (sessionsStore.sessions || []).find((s: any) => s.id === sessionsStore.activeSessionId);
    if (currentSession && currentSession.summary) {
      context.unshift({ role: 'system', content: `Краткое содержание предыдущего диалога: ${currentSession.summary}` });
    }
  } catch {}

  Promise.resolve(
    (window as any).api.aiPrefillPartial({
      partialText: processed,
      context,
      settings: {
        useLocalLLM: settingsStore.useLocalLLM,
        localLLMModel: settingsStore.localLLMModel,
        localLLMPriority: (settingsStore as any).localLLMPriority,
        builtinLLMModel: settingsStore.builtinLLMModel,
        language: settingsStore.language,
        forcedOfflineMode: settingsStore.forcedOfflineMode,
        systemPrompt: (settingsStore as any).systemPrompt,
        wakeWords: getCanonicalWakeWords(),
      },
      utteranceId: voiceRuntime.currentPrefillUtteranceId,
    })
  ).catch(() => {});
}

export function handleTranscriptionResult(text: string, rawText?: string): void {
  if (!text || !text.trim()) return;
  if (isWakeWordSuspended.value) {
    const formatted = restorePunctuation(text.trim());
    if (formatted) {
      dictationTranscript.value = dictationTranscript.value ? `${dictationTranscript.value} ${formatted}` : formatted;
    }
    return;
  }

  const now = Date.now();
  const cleanLower = text.toLowerCase().trim().replace(/[.,!?]/g, '').trim();
  if (cleanLower === lastTranscriptionText && now - lastTranscriptionTime < 1500) {
    console.warn('Voice: Suppressed rapid duplicate transcription result:', text);
    return;
  }
  lastTranscriptionText = cleanLower;
  lastTranscriptionTime = now;

  logger.info('Voice: Cleaned transcript:', text);
  const settingsStore = useSettingsStore();
  const uiStore = useUIStore();

  const closeByGratitude = (stopTtsFirst: boolean) => {
    if (stopTtsFirst) uiStore.stopTTS();
    voiceRuntime.isGratitudeClosing = true;
    voiceMode.value = 'WAKE_WORD_ONLY';
    const phrase = generateGratitudeResponse(useSettingsStore().language === 'EN');
    logger.info(`Gratitude response: "${phrase}"`);
    uiStore.speak(phrase);
    clearActiveDialogueWindow();
    transitionVoiceState('IDLE');
    uiStore.setReactorState('idle');
    logger.info('Voice: Closed by gratitude closer');
    logger.info('[VoiceFSM] Closed by gratitude closer');
  };

  if (isGratitudeCommand(cleanLower) || isGratitudeCommand(text) || (rawText && isGratitudeCommand(rawText))) {
    closeByGratitude(true);
    return;
  }

  if (uiStore.reactorState === 'speaking') {
    const isTtsActuallyActive =
      Boolean((window as any).audioManager?.isTtsPlaying?.()) || Date.now() - (uiStore.lastSpokenTime || 0) < 1500;
    if (!isTtsActuallyActive) {
      logger.warn('Voice: Auto-recovered stale speaking state (isTtsPlaying=false)');
      uiStore.setReactorState('idle');
    } else {
      if (checkBargeInStop(cleanLower) || isStopCommand(cleanLower)) {
        handleStopWordAction(cleanLower, 'TTS Barge-in');
      } else {
        logger.info('Voice: Smart Barge-in (Final): Ignored final chunk during TTS playback (no stop word):', text);
      }
      return;
    }
  }

  let commandWithoutWakeWord = cleanLower;
  for (const w of ['арк', 'arc', 'а.р.к.', 'a.r.c.']) {
    if (commandWithoutWakeWord.startsWith(w + ' ')) commandWithoutWakeWord = commandWithoutWakeWord.substring(w.length + 1).trim();
    else if (commandWithoutWakeWord.endsWith(' ' + w)) commandWithoutWakeWord = commandWithoutWakeWord.substring(0, commandWithoutWakeWord.length - (w.length + 1)).trim();
  }

  if (checkBargeInStop(cleanLower) || checkBargeInStop(commandWithoutWakeWord) || isStopCommand(cleanLower) || isStopCommand(commandWithoutWakeWord)) {
    handleStopWordAction(cleanLower, 'Final Transcript');
    return;
  }

  if (isGratitudeCommand(cleanLower) || isGratitudeCommand(commandWithoutWakeWord) || isGratitudeCommand(text)) {
    closeByGratitude(true);
    return;
  }

  if (uiStore.isSoftPaused) {
    const resumePhrases = ['продолжи', 'дальше', 'читай', 'говори', 'продолжай', 'resume', 'continue'];
    if (resumePhrases.includes(commandWithoutWakeWord)) {
      logger.info('Voice: Resume phrase detected. Resuming audio.');
      window.dispatchEvent(new CustomEvent('arc:resume-audio'));
      uiStore.setSoftPaused(false);
      return;
    }
    logger.info('Voice: Query does not match resume phrase during soft pause. Stopping audio and processing new command.');
    window.dispatchEvent(new CustomEvent('arc:stop-audio'));
  }

  const { shouldProcess, wakeWordFound, bareWakeWordHit, dialogueActive, cleanedCommand: initialCleanedCommand } = evaluateVoiceTrigger(text, rawText);
  if (bareWakeWordHit) {
    voiceRuntime.isGratitudeClosing = false;
    refreshActiveDialogueWindow();
    logger.info('Voice: Bare wake word ("АРК") detected. Active dialogue window opened and background audio ducked.');
    return;
  }

  if (!shouldProcess) return;
  let cleanedCommand = initialCleanedCommand;

  if (isGratitudeCommand(cleanedCommand) || isGratitudeCommand(cleanLower)) {
    clearActiveDialogueWindow();
    transitionVoiceState('IDLE');
    uiStore.setReactorState('idle');
    logger.info('Voice: Closed by gratitude closer');
    logger.info('[VoiceFSM] Closed by gratitude closer');
    return;
  }

  const cleanPunct = cleanedCommand.replace(/^[.,!?:;—–\s]+/, '');
  const closerMatch = cleanPunct.match(/^(?:(?:все[,.\s]+)?(?:спасибо(?:чки)?|благодарю|благодарствую|спасибки|пасиб(?:о)?|от\s+души|thanks|thank\s+you|thx|cgfcbf)(?:\s+(?:большое|огромное))?|(?:большое|огромное)\s+спасибо(?:чки)?|спасибо(?:\s+большое)?\s+все)(?:[,\s]+)(.+)$/i);
  if (closerMatch && closerMatch[1]) {
    cleanedCommand = closerMatch[1].trim();
    logger.info(`[VoiceFSM] Stripped leading closer, processing remainder: "${cleanedCommand}"`);
  }

  if (checkBargeInStop(cleanedCommand) || isStopCommand(cleanedCommand)) {
    handleStopWordAction(cleanedCommand, 'CleanedCommand');
    return;
  }

  if (dialogueActive && !wakeWordFound) {
    const words = cleanedCommand.trim().split(/\s+/).filter((w) => /[a-zA-Zа-яА-ЯёЁ0-9]/.test(w));
    const isValidFollowUpLen = words.length >= 2 || (words.length === 1 && words[0].length >= 4);
    const vadConfirmedAfterOpen = lastVadSpeechTime.value >= dialogueWindowOpenedAt.value - 500;
    if (!vadConfirmedAfterOpen || !isValidFollowUpLen) {
      logger.info(`[Voice:DialogueWindow] Ignored phantom command: "${cleanedCommand}" (words: ${words.length}, postOpenVAD: ${vadConfirmedAfterOpen}).`);
      return;
    }
  }

  const cleanCommand = cleanedCommand.replace(/[^\w\dа-яёА-ЯЁ]/gi, '');
  if (cleanCommand.length > 0) {
    voiceRuntime.pendingVoiceReply = true;
    refreshActiveDialogueWindow();
    transitionVoiceState('PROCESSING');
    const formattedCommand = restorePunctuation(cleanedCommand);
    logger.info(`Voice: ${wakeWordFound ? 'Wake word' : dialogueActive ? 'Active dialogue window (15s)' : 'Direct mic'} triggered. Command:`, formattedCommand);
    transcript.value = formattedCommand;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc:voice-command', { detail: { text: formattedCommand } }));
    }
  } else if (wakeWordFound) {
    voiceRuntime.pendingVoiceReply = true;
    refreshActiveDialogueWindow();
    if (dialogueActive) {
      logger.info('Voice: Repeated wake word during active dialogue window. Window extended, no command emitted.');
    } else if (settingsStore.sttKeywordsEnabled) {
      logger.info('Voice: Wake word triggered without command. Responding...');
      transitionVoiceState('PROCESSING');
      const wakeWordResponses = ['Слушаю.', 'Да.', 'На связи.', 'Я здесь.'];
      uiStore.speak(wakeWordResponses[Math.floor(Math.random() * wakeWordResponses.length)]);
    }
  }
}
