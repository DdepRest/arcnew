import { ref, watch, type Ref } from 'vue';

export function createSettingsVoiceSlice(forcedOfflineMode: Ref<boolean>) {
  const voiceVolume = ref(1.0);
  const sttVolumeThreshold = ref(0.003);
  const sttSelectedMic = ref('');
  const voiceFeedback = ref(true);

  const sttModel = ref('whisper-small');
  const sttEngine = ref<'gigaam' | 'legacy'>('gigaam');
  const sttProvider = ref<'sherpa' | 'native' | 'whisper'>(
    typeof window !== 'undefined' && (window as any).api ? 'sherpa' : 'native'
  );
  const sttKeywordsEnabled = ref(true);
  const sttKeyword = ref('A.R.C.');
  const sttNoiseReduction = ref(true);
  const wakeWords = ref<string[]>(['A.R.C.', 'Арк', 'Алекс', 'Джарвис', 'Компьютер']);
  const sttCorrections = ref<Record<string, string>>({});

  const autoSpeak = ref(true);
  const autoDuckMusic = ref<boolean>(
    typeof localStorage !== 'undefined' ? localStorage.getItem('arc_auto_duck_music') !== 'false' : true
  );
  watch(autoDuckMusic, (val) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem('arc_auto_duck_music', String(val));
  });

  const audioDuckingPercentage = ref<number>(
    typeof localStorage !== 'undefined' && localStorage.getItem('arc_audio_ducking_pct')
      ? Math.max(10, Math.min(95, Number(localStorage.getItem('arc_audio_ducking_pct')) || 70))
      : 70
  );
  watch(audioDuckingPercentage, (val) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem('arc_audio_ducking_pct', String(val));
  });

  const initialTtsProviderRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('arc_tts_provider') : null;
  let persistedTtsProvider: string = initialTtsProviderRaw || 'auto';
  if (!['auto', 'silero', 'edge', 'native'].includes(persistedTtsProvider)) {
    persistedTtsProvider = 'auto';
  }
  const ttsProvider = ref<'auto' | 'silero' | 'edge' | 'native' | 'piper' | 'kokoro'>(persistedTtsProvider as any);
  const allowCloudTtsFallback = ref<boolean>(
    typeof localStorage !== 'undefined' && localStorage.getItem('arc_allow_cloud_tts_fallback') === 'true'
  );

  const syncTtsPolicyToMain = (safeProvider: string) => {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (api?.setTtsPolicy) {
      api.setTtsPolicy({
        provider: safeProvider,
        allowCloudTtsFallback: Boolean(allowCloudTtsFallback.value),
        forcedOfflineMode: Boolean(forcedOfflineMode.value)
      }).catch(() => {});
    } else if (api?.setTtsProvider) {
      api.setTtsProvider(safeProvider).catch(() => {});
    }
  };
  syncTtsPolicyToMain(ttsProvider.value);

  watch([ttsProvider, allowCloudTtsFallback, forcedOfflineMode], ([val, cloudFallback]) => {
    const safeVal = !['auto', 'silero', 'edge', 'native'].includes(val as string) ? 'auto' : val;
    if (safeVal !== val) {
      ttsProvider.value = safeVal as any;
      return;
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('arc_tts_provider', safeVal);
      localStorage.setItem('arc_allow_cloud_tts_fallback', String(Boolean(cloudFallback)));
    }
    syncTtsPolicyToMain(safeVal);
  });

  // Neural TTS Voice Synth settings (Voice Rework v2)
  const voicePresetId = ref('eugene');
  const voiceCalibratedPitch = ref(0);
  const f5ttsServerUrl = ref('http://localhost:8002');
  const voiceAdaptiveEnabled = ref(true);
  const voiceManualTier = ref<'turbo' | 'standard' | 'eco' | 'auto'>('auto');
  const voiceCalibratedProcessList = ref<string[]>([]);
  const voiceAutoDetectExe = ref(true);
  const voiceTurboGpuThreshold = ref(50);
  const voiceCacheEnabled = ref(true);
  const voiceAutoClearCache = ref(false);
  const voiceDspEnabled = ref(false);
  const voiceCacheRamLimit = ref(100);
  const voiceCacheDiskLimitMb = ref(250);
  const voiceCalibrationStatus = ref<'absent' | 'in_progress' | 'ready'>('absent');
  const voiceStreamingEnabled = ref(true);
  const voiceMaxSentenceLen = ref(120);
  const voiceSentenceSplitHonour = ref(true);
  const voiceRuITN = ref(true);
  const voiceRuRawCodeMode = ref(true);

  // Legacy (Keep for migration)
  const ttsSpeed = ref(0.95);
  const ttsPitch = ref(-5);
  const ttsSampleRate = ref(48000);
  const ttsPutAccent = ref(true);
  const ttsPutYo = ref(true);

  const addWakeWord = (word: string) => {
    if (word && word.trim() && !wakeWords.value.includes(word.trim())) {
      wakeWords.value.push(word.trim());
    }
  };

  const removeWakeWord = (index: number) => {
    if (index >= 0 && index < wakeWords.value.length) {
      wakeWords.value.splice(index, 1);
    }
  };

  const addSttCorrection = (wrong: string, correct: string) => {
    const w = wrong?.trim();
    const c = correct?.trim();
    if (w && c) {
      sttCorrections.value = { ...sttCorrections.value, [w]: c };
    }
  };

  const removeSttCorrection = (wrong: string) => {
    const updated = { ...sttCorrections.value };
    delete updated[wrong];
    sttCorrections.value = updated;
  };

  const clearSttCorrections = () => {
    sttCorrections.value = {};
  };

  return {
    voiceVolume,
    sttVolumeThreshold,
    sttSelectedMic,
    voiceFeedback,
    sttModel,
    sttEngine,
    sttProvider,
    sttKeywordsEnabled,
    sttKeyword,
    sttNoiseReduction,
    wakeWords,
    addWakeWord,
    removeWakeWord,
    sttCorrections,
    addSttCorrection,
    removeSttCorrection,
    clearSttCorrections,
    autoSpeak,
    autoDuckMusic,
    audioDuckingPercentage,
    ttsProvider,
    allowCloudTtsFallback,
    voicePresetId,
    voiceCalibratedPitch,
    f5ttsServerUrl,
    voiceAdaptiveEnabled,
    voiceManualTier,
    voiceCalibratedProcessList,
    voiceAutoDetectExe,
    voiceTurboGpuThreshold,
    voiceCacheEnabled,
    voiceAutoClearCache,
    voiceDspEnabled,
    voiceCacheRamLimit,
    voiceCacheDiskLimitMb,
    voiceCalibrationStatus,
    voiceStreamingEnabled,
    voiceMaxSentenceLen,
    voiceSentenceSplitHonour,
    voiceRuITN,
    voiceRuRawCodeMode,
    ttsSpeed,
    ttsPitch,
    ttsSampleRate,
    ttsPutAccent,
    ttsPutYo,
  };
}
