import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useSettingsStore } from '../stores/settings.store';
import {
  computeTtsSubsystemStatus,
  type TtsDependenciesDiag,
  type TtsDictionariesDiag,
  type TtsEngineKind,
  type TtsServerStatusKind
} from '../logic/voice-status';
import type { VoiceModelSetupState } from '../../../../shared/utils/voice-model-state-machine';
export interface TtsSummaryStripItem {
  label: string;
  value: string;
  valueKind?: 'prose' | 'metric' | 'code';
  detail?: string;
  tone?: 'default' | 'accent' | 'ok' | 'warn' | 'err' | 'off';
}

export function useTtsSection() {
  const settingsStore = useSettingsStore();
  const presets = ref<{ id: string; name: string }[]>([]);
  const currentTier = ref('Не проверен');
  const confirmedActiveEngine = ref<TtsEngineKind | null>(null);
  const lastErrorReason = ref<string | null>(null);
  const sileroServerStatus = ref<TtsServerStatusKind>('unknown');
  const dictionariesDiag = ref<TtsDictionariesDiag | null>(null);
  const dependenciesDiag = ref<TtsDependenciesDiag | null>(null);
  const sileroModelInstalled = ref<boolean | null>(null);
  const voiceSetupState = ref<VoiceModelSetupState | null>(null);
  const reloadingDictionaries = ref(false);
  const isElectronMode = typeof window !== 'undefined' && Boolean((window as any).api);

  let isMounted = true;
  let statsInterval: ReturnType<typeof setInterval> | null = null;
  let presetsRefreshTimeout: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeEngineChanged: (() => void) | null = null;

  const applyTtsEngineState = (state?: { provider?: string; activeEngine?: string | null; lastErrorReason?: string | null } | null) => {
    if (!state || !isMounted) return;
    const eng = state.activeEngine;
    confirmedActiveEngine.value =
      eng === 'silero' || eng === 'edge' || eng === 'system' || eng === 'unavailable' ? eng : null;
    lastErrorReason.value = typeof state.lastErrorReason === 'string' && state.lastErrorReason ? state.lastErrorReason : null;
  };

  const checkSileroServer = async () => {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (!api?.getTtsServerStatus) {
      if (!isMounted) return;
      sileroServerStatus.value = 'unknown';
      dictionariesDiag.value = null;
      dependenciesDiag.value = null;
      return;
    }
    if (!isMounted) return;
    sileroServerStatus.value = 'checking';
    try {
      const status = await api.getTtsServerStatus();
      if (!isMounted) return;
      sileroServerStatus.value = status?.online || status?.status === 'ready' ? 'online' : 'offline';
      dictionariesDiag.value = status?.dictionaries ?? null;
      dependenciesDiag.value = status?.dependencies ?? null;
      if (typeof status?.modelInstalled === 'boolean') {
        sileroModelInstalled.value = status.modelInstalled;
      }
      if (typeof api.getVoiceSetupStatus === 'function') {
        const setupSnap = await api.getVoiceSetupStatus().catch(() => null);
        if (!isMounted) return;
        if (setupSnap?.overallSetupState) voiceSetupState.value = setupSnap.overallSetupState;
      }
    } catch {
      if (!isMounted) return;
      sileroServerStatus.value = 'offline';
      dictionariesDiag.value = null;
      dependenciesDiag.value = null;
    }
  };

  const reloadDictionaries = async () => {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (!api?.reloadTtsDictionaries || reloadingDictionaries.value) return;
    reloadingDictionaries.value = true;
    try {
      const res = await api.reloadTtsDictionaries();
      if (!isMounted) return;
      if (res?.dictionaries) {
        dictionariesDiag.value = res.dictionaries;
      } else {
        await checkSileroServer();
      }
    } catch {
      if (!isMounted) return;
      await checkSileroServer();
    } finally {
      if (isMounted) reloadingDictionaries.value = false;
    }
  };

  const fetchTtsPresets = async () => {
    try {
      if (typeof (window as any).api?.getTtsPresets === 'function') {
        const p = await (window as any).api.getTtsPresets();
        if (!isMounted) return;
        if (p && p.length) {
          presets.value = p;
          if (!p.some((item: any) => item.id === settingsStore.voicePresetId)) {
            settingsStore.voicePresetId = p[0].id;
          }
        }
      }
    } catch (e) {
      console.warn('Ignored error in catch', e);
    }
  };

  const onProviderValueChange = async (raw: string | number | boolean) => {
    const str = String(raw);
    const v = (!['auto', 'silero', 'edge', 'native'].includes(str) ? 'auto' : str) as 'auto' | 'silero' | 'edge' | 'native';
    settingsStore.ttsProvider = v;
    confirmedActiveEngine.value = null;
    if (typeof window !== 'undefined' && window.api?.setTtsProvider) {
      const state = await window.api.setTtsProvider(v);
      if (!isMounted) return;
      applyTtsEngineState(state);
      void checkSileroServer();
      if (v === 'silero' || v === 'auto') {
        if (presetsRefreshTimeout) {
          clearTimeout(presetsRefreshTimeout);
          presetsRefreshTimeout = null;
        }
        presetsRefreshTimeout = setTimeout(() => {
          presetsRefreshTimeout = null;
          if (!isMounted) return;
          void fetchTtsPresets();
        }, 1800);
      }
    }
  };

  const onSampleRateChange = (val: number | string | boolean) => {
    settingsStore.ttsSampleRate = Number(val) as 8000 | 24000 | 48000;
  };

  const restartServer = async () => {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (api?.restartTtsServer) {
      sileroServerStatus.value = 'checking';
      confirmedActiveEngine.value = null;
      await api.restartTtsServer();
      if (!isMounted) return;
      await checkSileroServer();
      if (!isMounted) return;
      if (typeof api.getTtsActiveEngine === 'function') {
        const state = await api.getTtsActiveEngine();
        if (!isMounted) return;
        applyTtsEngineState(state);
      }
      await fetchTtsPresets();
    }
  };

  const voiceVolumePercent = computed({
    get: () => Math.round(settingsStore.voiceVolume <= 1 ? settingsStore.voiceVolume * 100 : settingsStore.voiceVolume),
    set: (val: number) => { settingsStore.voiceVolume = val / 100; }
  });

  const ttsStatus = computed(() =>
    computeTtsSubsystemStatus({
      configuredProvider: settingsStore.ttsProvider,
      sileroServerStatus: sileroServerStatus.value,
      confirmedActiveEngine: confirmedActiveEngine.value,
      isElectronAvailable: isElectronMode,
      allowCloudTtsFallback: settingsStore.allowCloudTtsFallback,
      forcedOfflineMode: settingsStore.forcedOfflineMode,
      lastErrorReason: lastErrorReason.value,
      dictionariesDiag: dictionariesDiag.value,
      dependenciesDiag: dependenciesDiag.value,
      sileroModelInstalled: sileroModelInstalled.value,
      voiceSetupState: voiceSetupState.value
    })
  );

  const cloudFallbackActive = computed(
    () => settingsStore.allowCloudTtsFallback && !settingsStore.forcedOfflineMode
  );

  const providerOptions = computed(() => [
    {
      label: cloudFallbackActive.value
        ? 'Auto (Silero → Edge Cloud → SAPI)'
        : 'Auto (Silero → SAPI · локально)',
      value: 'auto'
    },
    { label: 'Silero TTS v5.6 (RU)', value: 'silero' },
    {
      label: settingsStore.forcedOfflineMode
        ? 'Edge TTS (Заблокирован в офлайн)'
        : 'Edge TTS (Microsoft Cloud)',
      value: 'edge',
      disabled: settingsStore.forcedOfflineMode
    },
    { label: 'Native SAPI / Системный', value: 'native' },
    { label: 'Piper ONNX (Planned v1.1)', value: 'piper', disabled: true },
    { label: 'Kokoro 82M (Planned v1.1)', value: 'kokoro', disabled: true }
  ]);

  const serverDotClass = computed(() => {
    if (sileroServerStatus.value === 'online') return 'bg-[var(--status-ok)]';
    if (ttsStatus.value.serverStatusTone === 'warn') return 'bg-[var(--status-warn)]';
    if (sileroServerStatus.value === 'offline') return 'bg-[var(--status-err)]';
    if (sileroServerStatus.value === 'checking') return 'bg-[var(--status-warn)]';
    return 'bg-[var(--arc-text-muted)]';
  });

  const dictDotClass = computed(() => {
    if (ttsStatus.value.dictionariesTone === 'ok') return 'bg-[var(--status-ok)]';
    if (ttsStatus.value.dictionariesTone === 'warn') return 'bg-[var(--status-warn)]';
    if (ttsStatus.value.dictionariesTone === 'err') return 'bg-[var(--status-err)]';
    return 'bg-[var(--arc-text-muted)]';
  });

  const depsDotClass = computed(() => {
    if (ttsStatus.value.dependenciesTone === 'ok') return 'bg-[var(--status-ok)]';
    if (ttsStatus.value.dependenciesTone === 'warn') return 'bg-[var(--status-warn)]';
    if (ttsStatus.value.dependenciesTone === 'err') return 'bg-[var(--status-err)]';
    return 'bg-[var(--arc-text-muted)]';
  });

  const summaryItems = computed<TtsSummaryStripItem[]>(() => [
    {
      label: 'Выбранный режим',
      value: ttsStatus.value.configuredDisplay,
      valueKind: 'prose',
      detail: ttsStatus.value.serverStatusLabel,
      tone: 'accent'
    },
    {
      label: 'Активный движок',
      value: ttsStatus.value.activeEngineLabel,
      valueKind: 'prose',
      detail: ttsStatus.value.activeEngineDetail,
      tone: ttsStatus.value.activeEngineTone
    },
    {
      label: 'Голосовой профиль',
      value: settingsStore.voicePresetId || 'aidar',
      valueKind: 'code',
      detail: `${settingsStore.ttsSampleRate} Гц · ${currentTier.value}`,
      tone: 'default'
    },
    {
      label: 'Акустика тракта',
      value: `${voiceVolumePercent.value}% · ${settingsStore.ttsSpeed}x`,
      valueKind: 'metric',
      detail: `Тон: ${settingsStore.ttsPitch > 0 ? '+' : ''}${settingsStore.ttsPitch}%`,
      tone: voiceVolumePercent.value > 0 ? 'accent' : 'off'
    }
  ]);

  const refreshTier = async () => {
    try {
      if (typeof (window as any).api?.getTtsTier === 'function') {
        const tier = await (window as any).api.getTtsTier();
        if (!isMounted) return;
        currentTier.value = tier === 'heavy' ? 'Base' : tier === 'medium' ? 'E2-TTS (Medium)' : tier === 'light' ? 'E2-TTS' : 'SAPI';
      }
    } catch (e) {
      console.warn('Ignored error in catch', e);
    }
  };

  onMounted(async () => {
    isMounted = true;
    if ((window as any).api) {
      try {
        await checkSileroServer();
        if (!isMounted) return;
        if (typeof window.api.getTtsActiveEngine === 'function') {
          const state = await window.api.getTtsActiveEngine();
          if (!isMounted) return;
          applyTtsEngineState(state);
        }
        if (typeof window.api.onTtsEngineChanged === 'function') {
          unsubscribeEngineChanged = window.api.onTtsEngineChanged((state) => {
            if (!isMounted) return;
            if (state?.provider && ['auto', 'silero', 'edge', 'native'].includes(state.provider)) {
              settingsStore.ttsProvider = state.provider;
            }
            applyTtsEngineState(state);
          });
        }
      } catch (e) {
        console.warn('Ignored TTS engine state error', e);
      }
      if (!isMounted) return;
      await fetchTtsPresets();
      if (!isMounted) return;
      void refreshTier();
      statsInterval = setInterval(refreshTier, 5000);
    }
  });

  onUnmounted(() => {
    isMounted = false;
    unsubscribeEngineChanged?.();
    unsubscribeEngineChanged = null;
    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }
    if (presetsRefreshTimeout) {
      clearTimeout(presetsRefreshTimeout);
      presetsRefreshTimeout = null;
    }
  });

  return {
    settingsStore,
    presets,
    currentTier,
    confirmedActiveEngine,
    lastErrorReason,
    sileroServerStatus,
    dictionariesDiag,
    dependenciesDiag,
    sileroModelInstalled,
    voiceSetupState,
    reloadingDictionaries,
    voiceVolumePercent,
    ttsStatus,
    cloudFallbackActive,
    providerOptions,
    serverDotClass,
    dictDotClass,
    depsDotClass,
    summaryItems,
    checkSileroServer,
    reloadDictionaries,
    fetchTtsPresets,
    onProviderValueChange,
    onSampleRateChange,
    restartServer
  };
}
