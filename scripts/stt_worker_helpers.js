// Helper utilities for scripts/stt_worker.js: pre-speech ring buffer, offline decode, and text reconciliation.

const PRE_SPEECH_CAPACITY = 5600; // 350 ms at 16kHz

function createPreSpeechBuffer() {
  const ring = new Float32Array(PRE_SPEECH_CAPACITY);
  let count = 0;
  let writeIdx = 0;

  return {
    push(samples) {
      for (let i = 0; i < samples.length; i++) {
        ring[writeIdx] = samples[i];
        writeIdx = (writeIdx + 1) % PRE_SPEECH_CAPACITY;
        if (count < PRE_SPEECH_CAPACITY) count++;
      }
    },
    drain() {
      if (count === 0) return new Float32Array(0);
      const out = new Float32Array(count);
      const startIdx = (writeIdx - count + PRE_SPEECH_CAPACITY) % PRE_SPEECH_CAPACITY;
      for (let i = 0; i < count; i++) {
        out[i] = ring[(startIdx + i) % PRE_SPEECH_CAPACITY];
      }
      count = 0;
      writeIdx = 0;
      return out;
    },
    clear() {
      count = 0;
      writeIdx = 0;
    },
  };
}

function decodeWithOfflineRecognizer(recognizer, samples, label) {
  try {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: 16000 });
    recognizer.decode(stream);
    const res = recognizer.getResult(stream);
    if (res && res.text && res.text.trim()) {
      return res.text.trim();
    }
  } catch (err) {
    console.warn(`[STT] ${label} decode error:`, err.message || err);
  }
  return '';
}

function reconcileTranscriptText(rawText, fallbackSherpaText, bridgeState) {
  let text = rawText;

  // Cross-check offline engine (GigaAM/Whisper) against streaming Sherpa
  if (text && fallbackSherpaText) {
    const rawLower = text.toLowerCase();
    const sherpaLower = fallbackSherpaText.toLowerCase();

    if (/^то\s+(ты|вы|такой|такая|это|здесь|там|говорит|создал|автор)/i.test(rawLower)) {
      if (/кто\s+(ты|вы|такой|такая|это|здесь|там|говорит|создал|автор)/i.test(sherpaLower)) {
        text = text.replace(/^то\b/i, 'кто');
      }
    }

    if (/(?:^|\s)представьте(?:сь)?(?:\s|$|[.,!?])/i.test(rawLower) && /(?:^|\s)представься(?:\s|$|[.,!?])/i.test(sherpaLower)) {
      text = text.replace(/представьте(?:сь)?/gi, 'представься');
    }

    const wakePattern = /^(?:арк|arc|а\.р\.к\.|a\.r\.c\.)(?:\s+|$|[.,!?])/i;
    if (wakePattern.test(sherpaLower) && !wakePattern.test(rawLower)) {
      text = 'Арк, ' + text;
    }

    if (/(?:^|\s)(?:как\s+)?(?:джон|дон)(?:\s|$|[.,!?])/i.test(rawLower) && /(?:^|\s)дела(?:\s|$|[.,!?])/i.test(sherpaLower)) {
      text = text.replace(/\b(?:как\s+)?(?:джон|дон)\b/gi, 'как дела');
    }
  }

  // Standalone acoustic fixes
  if (/(?:^|\b)(?:арк|arc|а\.р\.к\.|a\.r\.c\.)?\s*представьте(?:сь)?(?:\s*|[.,!?]*)$/i.test(text.trim())) {
    text = text.replace(/представьте(?:сь)?/gi, 'представься');
  }

  if (/(?:^|\b)(?:арк|arc|а\.р\.к\.|a\.r\.c\.)?\s*как\s+(?:джон|дон)[.,!?]*$/i.test(text.trim())) {
    text = text.replace(/как\s+(?:джон|дон)/gi, 'как дела');
  } else if (/(?:^|\s)как\s+(?:джон|дон)(?:\s|$|[.,!?])/i.test(text)) {
    text = text.replace(/\bкак\s+(?:джон|дон)\b/gi, 'как дела');
  }

  // Multi-segment wake-word bridge
  const isStandaloneWake = /^(?:арк|arc|а\.р\.к\.|a\.r\.c\.)[.,!?]*$/i.test(text.trim());
  const now = Date.now();
  if (isStandaloneWake) {
    bridgeState.lastWakeWordSegmentTime = now;
  } else if (bridgeState.lastWakeWordSegmentTime > 0 && (now - bridgeState.lastWakeWordSegmentTime) < 4000) {
    const wakePattern = /^(?:арк|arc|а\.р\.к\.|a\.r\.c\.)(?:\s+|$|[.,!?])/i;
    if (!wakePattern.test(text.trim())) {
      text = 'Арк, ' + text;
    }
    bridgeState.lastWakeWordSegmentTime = 0;
  }

  return text;
}

module.exports = {
  createPreSpeechBuffer,
  decodeWithOfflineRecognizer,
  reconcileTranscriptText,
};
