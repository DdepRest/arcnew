import { logger } from '../../utils/logger';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { isGratitudeCommand } from '../../../shared/utils/stop-command';
import { generateGratitudeResponse } from '../../features/commands/commands.utils';
import {
  ACTIVE_DIALOGUE_DURATION_MS,
  WAKE_WORD_COOLDOWN_MS,
  clearActiveDialogueWindow,
  isWakeWordSuspended,
  lastActiveDialogueTime,
  transitionVoiceState,
  updateCountdownUI,
  voiceMode,
  voiceRuntime,
  voiceState,
} from './voice-fsm.state';

let lastWakeLogText = '';
let lastWakeLogTime = 0;

function shouldLogWakeMiss(raw: string, clean: string): boolean {
  const key = `${raw}|${clean}`;
  const now = Date.now();
  if (key === lastWakeLogText && now - lastWakeLogTime < 1500) return false;
  lastWakeLogText = key;
  lastWakeLogTime = now;
  return true;
}

export function isDialogueWindowActive(): boolean {
  if (voiceMode.value === 'WAKE_WORD_ONLY' || lastActiveDialogueTime.value <= 0) return false;
  const now = Date.now();
  const isActive = now - lastActiveDialogueTime.value < ACTIVE_DIALOGUE_DURATION_MS;
  if (!isActive && lastActiveDialogueTime.value > 0) {
    lastActiveDialogueTime.value = 0;
    updateCountdownUI();
  }
  return isActive;
}

export function getCanonicalWakeWords(): string[] {
  const settingsStore = useSettingsStore();
  const storeWords = (settingsStore.wakeWords || [])
    .map((w: string) => w.toLowerCase().trim())
    .filter((w: string) => w.length >= 3 || w === 'arc' || w === 'арк');

  if (storeWords.length === 0) {
    storeWords.push(settingsStore.sttKeyword?.toLowerCase().trim() || 'a.r.c.');
  }
  return [...new Set([...storeWords, 'a.r.c.', 'а.р.к.', 'алекс', 'джарвис', 'компьютер', 'арк', 'arc', 'ark'])];
}

function normalizeWakeTokens(str: string): string[] {
  return str
    .toLowerCase()
    .replace(/a\.r\.c\./gi, 'arc')
    .replace(/а\.р\.к\./gi, 'арк')
    .replace(/\ba\s+r\s+c\b/gi, 'arc')
    .replace(/(?:^|\s)[аa]\s*[-–—]?\s*[рr]\s*[-–—]?\s*[кk]?(?=\s|$)/giu, ' арк ')
    .replace(/[.,!?;:«»"'()—–\-_/]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

export function evaluateVoiceTrigger(text: string, rawText?: string): {
  shouldProcess: boolean;
  wakeWordFound: boolean;
  bareWakeWordHit?: boolean;
  dialogueActive: boolean;
  cleanedCommand: string;
} {
  if (isWakeWordSuspended.value) {
    return { shouldProcess: false, wakeWordFound: false, bareWakeWordHit: false, dialogueActive: false, cleanedCommand: text };
  }
  const dialogueActive = isDialogueWindowActive();
  const now = Date.now();
  const rawLower = (rawText || text).toLowerCase().trim();
  const cleanLower = text.toLowerCase().trim();

  if (isGratitudeCommand(cleanLower) || isGratitudeCommand(rawLower) || isGratitudeCommand(text)) {
    clearActiveDialogueWindow();
    transitionVoiceState('IDLE');
    const uiStore = useUIStore();
    uiStore.stopTTS();
    voiceRuntime.isGratitudeClosing = true;
    voiceMode.value = 'WAKE_WORD_ONLY';
    const phrase = generateGratitudeResponse(useSettingsStore().language === 'EN');
    logger.info(`Gratitude response: "${phrase}"`);
    uiStore.speak(phrase);
    uiStore.setReactorState('idle');
    logger.info('[VoiceFSM] Closed by gratitude closer in evaluateVoiceTrigger');
    return { shouldProcess: false, wakeWordFound: false, bareWakeWordHit: false, dialogueActive: false, cleanedCommand: text };
  }

  if (now < voiceRuntime.wakeWordLockUntil || voiceState.value !== 'IDLE') {
    return { shouldProcess: dialogueActive, wakeWordFound: false, bareWakeWordHit: false, dialogueActive, cleanedCommand: text };
  }

  const settingsStore = useSettingsStore();
  let command = text;
  let wakeWordFound = false;
  let bareWakeWordHit = false;
  let matchedWakeWord: string | null = null;
  let matchedSource: 'raw' | 'clean' | null = null;
  let isAliasMatch = false;

  const coreWakeWords = getCanonicalWakeWords();
  const aliases = ['арк', 'a.r.c.', 'arc', 'ark', 'a r c', 'орг', 'харк', 'орк'];
  const cleanTokens = normalizeWakeTokens(cleanLower);
  const rawTokens = normalizeWakeTokens(rawLower);
  const validWakeTokens = new Set([
    'арк', 'arc', 'ark', 'арок', 'орг', 'харк', 'орк',
    ...coreWakeWords.map((w) => w.toLowerCase().replace(/a\.r\.c\./gi, 'arc').replace(/а\.р\.к\./gi, 'арк')),
  ]);

  let wakeWordIndex = -1;
  let matchedToken = '';

  const findInWindow = (tokens: string[], start: number, end: number, src: 'raw' | 'clean', requireTrailing: boolean) => {
    for (let i = start; i < end; i++) {
      if (validWakeTokens.has(tokens[i]) && (!requireTrailing || i + 1 < tokens.length)) {
        wakeWordIndex = i;
        matchedToken = tokens[i];
        matchedSource = src;
        return true;
      }
    }
    return false;
  };

  if (!findInWindow(cleanTokens, 0, Math.min(3, cleanTokens.length), 'clean', false)) {
    if (!findInWindow(rawTokens, 0, Math.min(3, rawTokens.length), 'raw', false)) {
      if (!findInWindow(cleanTokens, 3, cleanTokens.length, 'clean', true)) {
        findInWindow(rawTokens, 3, rawTokens.length, 'raw', true);
      }
    }
  }

  if (wakeWordIndex !== -1) {
    wakeWordFound = true;
    matchedWakeWord = matchedToken;
    isAliasMatch = aliases.includes(matchedToken) || matchedToken === 'arc' || matchedToken === 'ark';
  }

  if (wakeWordFound && matchedWakeWord) {
    const tokens = matchedSource === 'raw' ? rawTokens : cleanTokens;
    const negationWords = ['не', 'нет', 'без', 'это', 'ни', 'нельзя'];
    let isNegated =
      (wakeWordIndex > 0 && negationWords.includes(tokens[wakeWordIndex - 1])) ||
      (wakeWordIndex >= 2 && negationWords.includes(tokens[wakeWordIndex - 2]));

    const lowerBeforeWake = text.toLowerCase().substring(0, text.toLowerCase().indexOf(matchedWakeWord));
    if (/\b(?:без\s+(?:слова|вейкворда|триггера|команды)|не\s+(?:говори|называй|используй)|без|не)\b/i.test(lowerBeforeWake)) {
      isNegated = true;
    }

    if (isNegated) {
      console.log(`[WakeWord] Rejected by context filter: "${text}" (reason: negation)`);
      logger.info(`[WakeWord] Rejected by context filter: "${text}" (reason: negation)`);
      clearActiveDialogueWindow();
      voiceRuntime.wakeWordLockUntil = Date.now() + 5000;
      transitionVoiceState('IDLE');
      return { shouldProcess: false, wakeWordFound: false, dialogueActive: false, cleanedCommand: text };
    }

    if (wakeWordIndex >= 3) {
      const escapedToken = matchedWakeWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const afterWakeMatch = text.match(new RegExp(`\\b${escapedToken}\\b[\\s,:!—–\\-]+(.+)$`, 'i'));
      const remainderAfterWake = afterWakeMatch ? afterWakeMatch[1].trim() : '';
      const meaningfulWords = remainderAfterWake.split(/\s+/).filter((w) => /[a-zA-Zа-яёА-ЯЁ0-9]/.test(w));
      if (meaningfulWords.length < 1 || remainderAfterWake.length < 2) {
        logger.info(`[WakeWord] Rejected by position filter: "${text}" (reason: position >= 3 without command, index=${wakeWordIndex})`);
        wakeWordFound = false;
      }
    }

    if (wakeWordFound) {
      const leadingWakeRegex = /^(?:(?:привет|здравствуй|здравствуйте|добрый\s+(?:день|вечер|утро)|слушай|эй|ок|hello|hi)[,\s]+)*(?:a\.r\.c\.|арк|arc|ark|арок|орг|харк|орк)(?=[^а-яёА-ЯЁa-zA-Z0-9]|$)[,\s:!—–\-]*/i;
      if (wakeWordIndex < 3 && leadingWakeRegex.test(command)) {
        command = command.replace(leadingWakeRegex, '').trim();
      } else if (matchedWakeWord) {
        const escaped = matchedWakeWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hitRegex = new RegExp(`^(?:.*?\\s+)?${escaped}(?=[^а-яёА-ЯЁa-zA-Z0-9]|$)[,\\s:!—–\\-]*`, 'i');
        command = command.replace(hitRegex, '').trim();
      }
      command = command.replace(/(?<=^|[^а-яёА-ЯЁa-zA-Z0-9])(?:a\.r\.c\.|a\s+r\s+c|arc)(?=[^а-яёА-ЯЁa-zA-Z0-9]|$)/gi, 'АРК');
      command = command.replace(/^[\s.,!?'"–—:\-]+/, '').trim();
      command = command.replace(/[.,!?;:«»"']+$/, '').trim();
    }

    const remainderLetters = command.replace(/[^\w\dа-яёА-ЯЁ]/gi, '').trim();
    if (wakeWordFound && remainderLetters.length < 2) {
      bareWakeWordHit = wakeWordIndex >= 0 && wakeWordIndex < 3;
      console.log(`[WakeWord] Rejected by context filter: "${text}" (reason: empty remainder)`);
      logger.info(`[WakeWord] Rejected by context filter: "${text}" (reason: empty remainder)`);
      wakeWordFound = false;
    }
  }

  const logMiss = !wakeWordFound ? shouldLogWakeMiss(rawText || '', text) : false;
  if (wakeWordFound) {
    voiceRuntime.isGratitudeClosing = false;
    voiceMode.value = 'ACTIVE_DIALOGUE';
    voiceRuntime.wakeWordLockUntil = Date.now() + WAKE_WORD_COOLDOWN_MS;
    transitionVoiceState('TRIGGERED');
    logger.info(`[WakeWord] hit: true | word: "${matchedWakeWord}" | source: ${matchedSource} | isAlias: ${isAliasMatch}`);
    console.log(`[WakeWord] hit: true | word: "${matchedWakeWord}" | source: ${matchedSource} | isAlias: ${isAliasMatch}`);
  } else if (logMiss) {
    logger.info(`[WakeWord] hit: false | raw: "${rawText || ''}" | clean: "${text}"`);
  }
  if (wakeWordFound || logMiss) {
    logger.info(`[Voice:evaluateVoiceTrigger] raw="${rawText || ''}" clean="${text}" -> hit=${wakeWordFound} (word="${matchedWakeWord || 'none'}", src=${matchedSource || 'none'}, isAlias=${isAliasMatch})`);
  }

  const shouldProcess = settingsStore.sttKeywordsEnabled ? (wakeWordFound || dialogueActive) : true;
  return { shouldProcess, wakeWordFound, bareWakeWordHit, dialogueActive, cleanedCommand: command };
}

export function hasLeadingWakeWordInPartial(text: string): boolean {
  if (!text || isWakeWordSuspended.value || voiceState.value !== 'IDLE' || Date.now() < voiceRuntime.wakeWordLockUntil) {
    return false;
  }
  const tokens = normalizeWakeTokens(text);
  if (tokens.length === 0) return false;
  const validWake = new Set([
    'арк', 'arc', 'ark', 'арок', 'орг', 'харк', 'орк',
    ...getCanonicalWakeWords().map((w) => w.toLowerCase().replace(/a\.r\.c\./gi, 'arc').replace(/а\.р\.к\./gi, 'арк')),
  ]);
  const negations = new Set(['не', 'нет', 'без', 'это', 'ни', 'нельзя']);
  const maxScan = Math.min(3, tokens.length);
  for (let i = 0; i < maxScan; i++) {
    if (validWake.has(tokens[i])) {
      if (i > 0 && negations.has(tokens[i - 1])) return false;
      if (i >= 2 && negations.has(tokens[i - 2])) return false;
      return true;
    }
  }
  return false;
}
