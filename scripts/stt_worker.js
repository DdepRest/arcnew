const {
  createPreSpeechBuffer,
  decodeWithOfflineRecognizer,
  reconcileTranscriptText,
} = require('./stt_worker_helpers.js');

let sherpa = null;
let sileroVad = null;
let gigaamRecognizer = null;
let whisperRecognizer = null;
let sherpaOnline = null;
let sherpaStream = null;

let isGigaamReady = false;
let isWhisperReady = false;
let isVadReady = false;
let cachedWhisperConfig = null;

function ensureWhisperReady() {
  if (isWhisperReady && whisperRecognizer) return true;
  if (!cachedWhisperConfig) return false;
  try {
    if (!sherpa) sherpa = require('sherpa-onnx-node');
    whisperRecognizer = new sherpa.OfflineRecognizer(cachedWhisperConfig);
    isWhisperReady = true;
    console.log('[STT Worker] Whisper Small int8 initialized lazily (floor engine)');
    if (process.send) process.send({ type: 'engine_ready', engine: 'whisper' });
    return true;
  } catch (eWhisper) {
    console.warn('[STT Worker] Lazy Whisper init failed:', eWhisper.message || eWhisper);
    whisperRecognizer = null;
    isWhisperReady = false;
    return false;
  }
}

let speechAudioBuffer = [];
let isSpeakingActive = false;
let sttEngineSetting = 'gigaam'; // 'gigaam' | 'legacy'
const wakeBridgeState = { lastWakeWordSegmentTime: 0 };
let lastEmittedPartial = '';
let lastPartialEmitTime = 0;
let lastGigaPartialDecodeTime = 0;
const preSpeech = createPreSpeechBuffer();

try {
  sherpa = require('sherpa-onnx-node');
} catch (err) {
  if (process.send) {
    process.send({
      type: 'init_result',
      success: false,
      error: 'Cannot load sherpa-onnx-node: ' + (err.message || String(err)),
    });
  }
}

function emitPartial(text, now = Date.now(), throttleMs = 0) {
  if (!text || !process.send) return;
  if (text !== lastEmittedPartial || (throttleMs > 0 && now - lastPartialEmitTime >= throttleMs)) {
    lastEmittedPartial = text;
    lastPartialEmitTime = now;
    process.send({ type: 'partial', text });
  }
}

function flushActiveUtterance(samples, fallbackText) {
  decodeSpeechSegment(samples, fallbackText);
  speechAudioBuffer = [];
  isSpeakingActive = false;
  lastEmittedPartial = '';
  lastGigaPartialDecodeTime = 0;
  preSpeech.clear();
  if (sherpaOnline && sherpaStream) {
    try { sherpaOnline.reset(sherpaStream); } catch (_) {}
  }
}

function handleInit(msg) {
  try {
    if (!sherpa) sherpa = require('sherpa-onnx-node');
    if (msg.sttEngine) sttEngineSetting = msg.sttEngine;
    if (msg.whisperConfig) cachedWhisperConfig = msg.whisperConfig;
    if (sttEngineSetting !== 'gigaam') ensureWhisperReady();

    if (msg.vadConfig) {
      try {
        sileroVad = new sherpa.Vad(msg.vadConfig, 30);
        isVadReady = true;
        console.log('[STT Worker] Silero VAD initialized successfully');
      } catch (eVad) {
        console.warn('[STT Worker] Silero VAD init failed, falling back to basic endpointing:', eVad.message || eVad);
        sileroVad = null;
        isVadReady = false;
      }
    }

    const isPureGigaamMode = sttEngineSetting === 'gigaam';
    if (!isPureGigaamMode && msg.sherpaConfig) {
      try {
        sherpaOnline = new sherpa.OnlineRecognizer(msg.sherpaConfig);
        sherpaStream = sherpaOnline.createStream();
        console.log('[STT Worker] Sherpa Zipformer initialized successfully');
      } catch (eSherpa) {
        console.warn('[STT Worker] Sherpa Zipformer init failed:', eSherpa.message || eSherpa);
        sherpaOnline = null;
        sherpaStream = null;
      }
    }

    if (msg.gigaamConfig) {
      try {
        gigaamRecognizer = new sherpa.OfflineRecognizer(msg.gigaamConfig);
        isGigaamReady = true;
        console.log('[STT Worker] GigaAM CTC 220M initialized successfully (single active engine)');
        if (process.send) process.send({ type: 'engine_ready', engine: 'gigaam' });
      } catch (eGiga) {
        console.warn('[STT Worker] GigaAM CTC init failed:', eGiga.message || eGiga);
        gigaamRecognizer = null;
        isGigaamReady = false;
        ensureWhisperReady();
      }
    } else if (sttEngineSetting === 'gigaam') {
      ensureWhisperReady();
    }

    if (!isGigaamReady && !isWhisperReady && cachedWhisperConfig) ensureWhisperReady();

    if (!isGigaamReady && !isWhisperReady && !sherpaOnline) {
      console.error('[STT Worker] Invariant violated: Zero STT engines initialized!');
      if (process.send) {
        process.send({
          type: 'zero_engines_error',
          error: 'Не удалось инициализировать ни один движок STT (неснимаемый пол)',
        });
      }
    }

    if (process.send) {
      const payload = {
        success: true,
        hasGigaam: isGigaamReady,
        hasWhisper: isWhisperReady,
        hasVad: isVadReady,
        hasSherpa: !!sherpaOnline,
      };
      process.send({ type: 'init_result', ...payload });
      process.send({ type: 'worker-ready', ...payload });
    }
  } catch (e) {
    if (process.send) process.send({ type: 'init_result', success: false, error: e.message || String(e) });
    setTimeout(() => process.exit(0), 30);
  }
}

function handleAudioChunk(msg) {
  try {
    const rawSamples = msg.samples;
    const samples = rawSamples instanceof Float32Array ? rawSamples : new Float32Array(rawSamples);
    if (samples.length === 0) return;
    const sampleRate = msg.sampleRate || 16000;

    let partialText = '';
    if (sherpaOnline && sherpaStream) {
      sherpaStream.acceptWaveform({ samples, sampleRate });
      while (sherpaOnline.isReady(sherpaStream)) sherpaOnline.decode(sherpaStream);
      const result = sherpaOnline.getResult(sherpaStream);
      partialText = (result && result.text) ? result.text.trim() : '';
      if (partialText) emitPartial(partialText, Date.now(), 180);
    }

    if (sileroVad && isVadReady) {
      sileroVad.acceptWaveform(samples);
      if (sileroVad.isDetected()) {
        if (!isSpeakingActive) {
          isSpeakingActive = true;
          const pre = preSpeech.drain();
          for (let i = 0; i < pre.length; i++) speechAudioBuffer.push(pre[i]);
          if (process.send && !sherpaOnline) process.send({ type: 'partial', text: 'СЛУШАЮ...' });
        }
        for (let i = 0; i < samples.length; i++) speechAudioBuffer.push(samples[i]);
        if (!sherpaOnline && sttEngineSetting === 'gigaam' && gigaamRecognizer && isGigaamReady && speechAudioBuffer.length >= 6400) {
          const nowGiga = Date.now();
          if (nowGiga - lastGigaPartialDecodeTime >= 350) {
            lastGigaPartialDecodeTime = nowGiga;
            try {
              const stream = gigaamRecognizer.createStream();
              if (stream && typeof stream.acceptWaveform === 'function') {
                stream.acceptWaveform({ samples: new Float32Array(speechAudioBuffer), sampleRate });
                gigaamRecognizer.decode(stream);
                const gigaRes = gigaamRecognizer.getResult(stream);
                const gigaPartial = (gigaRes && gigaRes.text) ? gigaRes.text.trim() : '';
                if (gigaPartial && gigaPartial !== lastEmittedPartial) emitPartial(gigaPartial, nowGiga, 0);
              }
            } catch (_) {}
          }
        }
      } else if (isSpeakingActive) {
        for (let i = 0; i < samples.length; i++) speechAudioBuffer.push(samples[i]);
      } else {
        preSpeech.push(samples);
      }

      if (speechAudioBuffer.length >= 144000) {
        flushActiveUtterance(new Float32Array(speechAudioBuffer), partialText);
        try { sileroVad.reset(); } catch (_) {}
      }

      while (!sileroVad.isEmpty()) {
        const segment = sileroVad.front(false);
        sileroVad.pop();
        const segSamples = speechAudioBuffer.length > 0
          ? new Float32Array(speechAudioBuffer)
          : (segment && segment.samples && segment.samples.length > 0 ? new Float32Array(segment.samples) : null);
        if (segSamples) flushActiveUtterance(segSamples, partialText);
        else flushActiveUtterance(new Float32Array(0), '');
      }
    } else {
      for (let i = 0; i < samples.length; i++) speechAudioBuffer.push(samples[i]);
      if ((sherpaOnline && sherpaStream && sherpaOnline.isEndpoint(sherpaStream)) || speechAudioBuffer.length >= 144000) {
        flushActiveUtterance(new Float32Array(speechAudioBuffer), partialText);
      }
    }
  } catch (err) {
    if (process.send) process.send({ type: 'error', error: err.message || String(err) });
  }
}

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') return handleInit(msg);
  if (msg.type === 'chunk') return handleAudioChunk(msg);
  if (msg.type === 'ping') {
    if (process.send) process.send({ type: 'pong', mem: process.memoryUsage() });
    return;
  }
  if (msg.type === 'load_gigaam') {
    try {
      if (!sherpa) sherpa = require('sherpa-onnx-node');
      if (msg.gigaamConfig) {
        gigaamRecognizer = new sherpa.OfflineRecognizer(msg.gigaamConfig);
        isGigaamReady = true;
        console.log('[STT Worker] Hot-swapped GigaAM CTC 220M engine successfully');
        if (process.send) process.send({ type: 'engine_ready', engine: 'gigaam' });
      }
    } catch (eGiga) {
      console.warn('[STT Worker] Hot-swap GigaAM failed:', eGiga.message || eGiga);
      gigaamRecognizer = null;
      isGigaamReady = false;
      if (process.send) process.send({ type: 'gigaam_load_failed', error: eGiga.message || String(eGiga) });
    }
  } else if (msg.type === 'fallback_to_whisper') {
    console.log('[STT Worker] Fallback to Whisper floor requested');
    if (sherpaOnline && sherpaStream) {
      try { sherpaOnline.reset(sherpaStream); } catch (_) {}
    }
    sttEngineSetting = 'legacy';
    ensureWhisperReady();
    if (isWhisperReady && process.send) process.send({ type: 'engine_ready', engine: 'whisper' });
  } else if (msg.type === 'set_engine' && msg.sttEngine) {
    sttEngineSetting = msg.sttEngine;
    console.log(`[STT Worker] STT engine mode set to: ${sttEngineSetting}`);
    if (sttEngineSetting === 'legacy') ensureWhisperReady();
  } else if (msg.type === 'reset_buffer') {
    if (sherpaOnline && sherpaStream) { try { sherpaOnline.reset(sherpaStream); } catch (_) {} }
    if (sileroVad && isVadReady) { try { sileroVad.reset(); } catch (_) {} }
    speechAudioBuffer = [];
    preSpeech.clear();
    isSpeakingActive = false;
    lastGigaPartialDecodeTime = 0;
  } else if (msg.type === 'end_stream') {
    try {
      let segmentDecoded = false;
      if (sileroVad && isVadReady) {
        sileroVad.flush();
        while (!sileroVad.isEmpty()) {
          const segment = sileroVad.front(false);
          sileroVad.pop();
          if (speechAudioBuffer.length > 0) {
            decodeSpeechSegment(new Float32Array(speechAudioBuffer), '');
            segmentDecoded = true;
          } else if (segment && segment.samples && segment.samples.length > 0) {
            decodeSpeechSegment(new Float32Array(segment.samples), '');
            segmentDecoded = true;
          }
        }
      }
      if (!segmentDecoded && speechAudioBuffer.length > 0) {
        let partialText = '';
        if (sherpaOnline && sherpaStream) {
          sherpaStream.inputFinished();
          while (sherpaOnline.isReady(sherpaStream)) sherpaOnline.decode(sherpaStream);
          const result = sherpaOnline.getResult(sherpaStream);
          partialText = (result && result.text) ? result.text.trim() : '';
          sherpaOnline.reset(sherpaStream);
        }
        decodeSpeechSegment(new Float32Array(speechAudioBuffer), partialText);
      }
      speechAudioBuffer = [];
    } catch (err) {
      console.error('[STT Worker] end_stream error:', err);
    }
  }
});

function decodeSpeechSegment(samples, fallbackSherpaText) {
  if (!samples || samples.length < 1600) {
    if (fallbackSherpaText && process.send) {
      process.send({ type: 'final', text: fallbackSherpaText, engine: 'sherpa', latencyMs: 0 });
    }
    return;
  }

  const startTime = Date.now();
  let finalRawText = '';
  let engineUsed = 'sherpa';

  if (sttEngineSetting === 'gigaam') {
    if (gigaamRecognizer && isGigaamReady) {
      finalRawText = decodeWithOfflineRecognizer(gigaamRecognizer, samples, 'GigaAM');
      if (finalRawText) engineUsed = 'gigaam';
      else ensureWhisperReady();
    } else {
      ensureWhisperReady();
    }
    if (!finalRawText && whisperRecognizer && isWhisperReady) {
      console.log('[STT Worker] Whisper floor active, decoding...');
      finalRawText = decodeWithOfflineRecognizer(whisperRecognizer, samples, 'Floor Whisper');
      if (finalRawText) engineUsed = 'whisper';
    }
  } else {
    if (!isWhisperReady && cachedWhisperConfig) ensureWhisperReady();
    if (whisperRecognizer && isWhisperReady) {
      finalRawText = decodeWithOfflineRecognizer(whisperRecognizer, samples, 'Whisper');
      if (finalRawText) engineUsed = 'whisper';
    }
    if (!finalRawText && fallbackSherpaText) {
      finalRawText = fallbackSherpaText;
      engineUsed = 'sherpa';
    }
  }

  finalRawText = reconcileTranscriptText(finalRawText, fallbackSherpaText, wakeBridgeState);
  const latencyMs = Date.now() - startTime;
  console.log(`[STT] engine=${engineUsed}, latency_ms=${latencyMs}`);

  if (finalRawText && process.send) {
    process.send({ type: 'final', text: finalRawText, engine: engineUsed, latencyMs });
  }
}
