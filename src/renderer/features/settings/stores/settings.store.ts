import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { TabName } from '../../../../shared/types/ui';
import {
  createSettingsGraphicsSlice,
  cloneAdaptiveRuntimeState,
  type LegacyGraphicsQuality,
  type GraphicsRenderScale,
  type AdaptiveRuntimeState,
  type DiagnosticStoreRestorationPayload
} from './settings-graphics.slice';
import { createSettingsVoiceSlice } from './settings-voice.slice';
import { createSettingsWidgetsSlice } from './settings-widgets.slice';
import {
  createSyncToastManager,
  createThemeColorsComputed,
  runSettingsMigration,
  createSettingsResetter
} from './settings-defaults-migration';

export {
  cloneAdaptiveRuntimeState,
  type LegacyGraphicsQuality,
  type GraphicsRenderScale,
  type AdaptiveRuntimeState,
  type DiagnosticStoreRestorationPayload
};

export const useSettingsStore = defineStore('settings', () => {
  const language = ref<'RU' | 'EN'>('RU');
  const darkMode = ref(true);
  const ecoMode = ref<'auto' | 'always' | 'off'>('auto');
  const tabBarPosition = ref<'top' | 'bottom'>('bottom');
  const pinnedTabs = ref<TabName[]>(['core', 'chat', 'objectives', 'settings']);

  const directives = ref({
    creativity: 50,
    analytical: 80,
    aggression: 10,
    empathy: 30
  });

  const reactorPower = ref(1.0);
  const reactorSpeed = ref(1.0);
  const reactorColorTheme = ref<'red' | 'blue' | 'purple' | 'green' | 'gold'>('red');
  const isAudioReactive = ref(true);

  const autoStart = ref(false);
  const runInBackground = ref(true);
  const firstRunCompleted = ref(false);
  const onboardingVersion = ref(1);
  const requireConfirm = ref(true);
  const dialogTrashRetentionDays = ref<number | null>(null);

  const forcedOfflineMode = ref(false);
  const useLocalLLM = ref(false);
  const cloudLlmInGameMode = ref(true);
  const cloudLlmInBackgroundEco = cloudLlmInGameMode;
  const localLLMPriority = ref<'fallback' | 'primary'>('fallback');
  const localLLMModel = ref('llama3.2');
  const builtinLLMModel = ref('LFM3-1.7B-Q4_K_M.gguf');
  const llmAutoUnloadMinutes = ref(10);
  const llmMaxContextSize = ref(2048);
  const llmGpuOffloadMode = ref<'auto' | 'cpu' | 'gpu' | 'split'>('auto');
  const llmGpuLayers = ref(-1);
  const llmContextSummarization = ref(true);
  const useSmartRouting = ref(false);
  const smartRoutingThreshold = ref(30);
  const aiPreprocessEnabled = ref(false);
  const llmStreamingEnabled = ref(true);
  const smartCacheEnabled = ref<boolean>(
    typeof localStorage !== 'undefined' ? localStorage.getItem('arc_smart_cache_enabled') === 'true' : false
  );
  watch(smartCacheEnabled, (val) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem('arc_smart_cache_enabled', String(val));
  });
  const autoDownloadLargeModels = ref(false);
  const ollamaKeepAlive = ref<'5m' | '15m' | '30m' | '1h' | 'never'>('5m');
  const enableWebSearch = ref(true);
  const searchProvider = ref<'duckduckgo' | 'tavily' | 'serper'>('duckduckgo');
  const pendingHighlightId = ref<string | null>(null);
  const pendingHighlightQuery = ref<string | null>(null);
  const setPendingHighlight = (id: string | null, query: string | null = null) => {
    pendingHighlightId.value = id;
    pendingHighlightQuery.value = query;
  };

  const syncToast = createSyncToastManager();
  const graphics = createSettingsGraphicsSlice(syncToast.triggerSyncToast);
  const voice = createSettingsVoiceSlice(forcedOfflineMode);
  const widgets = createSettingsWidgetsSlice();

  const isMigrated = ref(false);
  runSettingsMigration({
    isMigrated,
    llmStreamingEnabled,
    voiceVolume: voice.voiceVolume,
    sttVolumeThreshold: voice.sttVolumeThreshold,
    widgetModes: widgets.widgetModes,
    widgetCompact: widgets.widgetCompact,
    widgetPreset: widgets.widgetPreset
  });

  watch(language, (newVal, oldVal) => {
    if (newVal !== oldVal) {
      syncToast.triggerSyncToast(
        newVal === 'RU' ? 'Язык интерфейса: RU' : 'Interface Language: EN',
        () => { language.value = oldVal; }
      );
    }
  });

  watch(autoStart, (newVal, oldVal) => {
    if (newVal !== oldVal) {
      syncToast.triggerSyncToast(
        newVal ? 'Автозапуск включен' : 'Автозапуск отключен',
        () => { autoStart.value = oldVal; },
        true
      );
    }
  });

  watch(runInBackground, (newVal, oldVal) => {
    if (newVal !== oldVal) {
      syncToast.triggerSyncToast(
        newVal ? 'Фоновый режим включен' : 'Фоновый режим отключен',
        () => { runInBackground.value = oldVal; },
        true
      );
    }
  });

  async function syncTrashConfigFromMain() {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (!api?.dialogGetTrashConfig) return;
    try {
      const cfg = await api.dialogGetTrashConfig();
      if (cfg && (cfg.retentionDays === null || (Number.isInteger(cfg.retentionDays) && cfg.retentionDays >= 1))) {
        dialogTrashRetentionDays.value = cfg.retentionDays;
      }
    } catch (e) {
      console.error('[Store] Failed to load dialog trash config:', e);
    }
  }

  async function setDialogTrashRetentionDays(
    days: number | null
  ): Promise<{ success: boolean; retentionDays?: number | null; error?: string }> {
    if (days !== null && (!Number.isFinite(days) || !Number.isInteger(days) || days < 1)) {
      return { success: false, error: 'Укажите целое положительное число дней (не менее 1)' };
    }
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (api?.dialogSetTrashConfig) {
      const res = await api.dialogSetTrashConfig(days);
      if (!res?.success) {
        return { success: false, error: res?.error || 'Не удалось сохранить срок хранения корзины' };
      }
      dialogTrashRetentionDays.value = res.config?.retentionDays ?? days;
      return { success: true, retentionDays: dialogTrashRetentionDays.value };
    }
    dialogTrashRetentionDays.value = days;
    return { success: true, retentionDays: days };
  }

  void syncTrashConfigFromMain();

  const themeColors = createThemeColorsComputed();

  const resetToDefaults = createSettingsResetter(
    {
      language, darkMode, voiceVolume: voice.voiceVolume, sttVolumeThreshold: voice.sttVolumeThreshold,
      sttSelectedMic: voice.sttSelectedMic, tabBarPosition, pinnedTabs, directives,
      reactorPower, reactorSpeed, reactorColorTheme, isAudioReactive, autoStart, runInBackground,
      graphicsQuality: graphics.graphicsQuality, autoAdjustGraphics: graphics.autoAdjustGraphics,
      voiceFeedback: voice.voiceFeedback, requireConfirm, dialogTrashRetentionDays,
      forcedOfflineMode, useLocalLLM, cloudLlmInGameMode, localLLMPriority, localLLMModel,
      builtinLLMModel, llmAutoUnloadMinutes, llmMaxContextSize, llmGpuOffloadMode, llmGpuLayers,
      llmContextSummarization, useSmartRouting, smartRoutingThreshold,
      sttModel: voice.sttModel, sttProvider: voice.sttProvider, sttKeywordsEnabled: voice.sttKeywordsEnabled,
      sttKeyword: voice.sttKeyword, sttNoiseReduction: voice.sttNoiseReduction,
      wakeWords: voice.wakeWords, sttCorrections: voice.sttCorrections,
      autoSpeak: voice.autoSpeak, autoDuckMusic: voice.autoDuckMusic,
      audioDuckingPercentage: voice.audioDuckingPercentage, aiPreprocessEnabled, llmStreamingEnabled,
      smartCacheEnabled, autoDownloadLargeModels, allowCloudTtsFallback: voice.allowCloudTtsFallback,
      voicePresetId: voice.voicePresetId, voiceCalibratedPitch: voice.voiceCalibratedPitch,
      f5ttsServerUrl: voice.f5ttsServerUrl, voiceAdaptiveEnabled: voice.voiceAdaptiveEnabled,
      voiceManualTier: voice.voiceManualTier, voiceCalibratedProcessList: voice.voiceCalibratedProcessList,
      voiceAutoDetectExe: voice.voiceAutoDetectExe, voiceTurboGpuThreshold: voice.voiceTurboGpuThreshold,
      voiceCacheEnabled: voice.voiceCacheEnabled, voiceAutoClearCache: voice.voiceAutoClearCache,
      voiceDspEnabled: voice.voiceDspEnabled, voiceCacheRamLimit: voice.voiceCacheRamLimit,
      voiceCacheDiskLimitMb: voice.voiceCacheDiskLimitMb, voiceCalibrationStatus: voice.voiceCalibrationStatus,
      voiceStreamingEnabled: voice.voiceStreamingEnabled, voiceMaxSentenceLen: voice.voiceMaxSentenceLen,
      voiceSentenceSplitHonour: voice.voiceSentenceSplitHonour, voiceRuITN: voice.voiceRuITN,
      voiceRuRawCodeMode: voice.voiceRuRawCodeMode, ttsSpeed: voice.ttsSpeed, ttsPitch: voice.ttsPitch,
      ttsSampleRate: voice.ttsSampleRate, ttsPutAccent: voice.ttsPutAccent, ttsPutYo: voice.ttsPutYo,
      showFpsOverlay: graphics.showFpsOverlay, fpsGraphInterval: graphics.fpsGraphInterval,
      logFpsToConsole: graphics.logFpsToConsole, targetFps: graphics.targetFps,
      disableVsync: graphics.disableVsync, renderScale: graphics.renderScale,
      tasksFullscreen: widgets.tasksFullscreen, vkAudioUrl: widgets.vkAudioUrl,
      showMusicWidget: widgets.showMusicWidget, autoHideMusicWidget: widgets.autoHideMusicWidget,
      showTechnicalHUD: widgets.showTechnicalHUD, showTimelineWidget: widgets.showTimelineWidget,
      showSmartRouterWidget: widgets.showSmartRouterWidget, widgetsLocked: widgets.widgetsLocked,
      widgetsDim: widgets.widgetsDim, widgetDimOpacity: widgets.widgetDimOpacity,
      widgetSizes: widgets.widgetSizes, widgetCompact: widgets.widgetCompact,
      widgetModes: widgets.widgetModes, widgetPreset: widgets.widgetPreset,
      firstRunCompleted, onboardingVersion
    },
    {
      applyGraphicsPreset: graphics.applyGraphicsPreset,
      setDialogTrashRetentionDays,
      triggerSyncToast: syncToast.triggerSyncToast
    }
  );

  return {
    language, darkMode, ecoMode, directives, reactorPower, reactorSpeed, reactorColorTheme,
    isAudioReactive, autoStart, runInBackground, requireConfirm, dialogTrashRetentionDays,
    syncTrashConfigFromMain, setDialogTrashRetentionDays, forcedOfflineMode, useLocalLLM,
    cloudLlmInGameMode, cloudLlmInBackgroundEco, localLLMPriority, localLLMModel, builtinLLMModel,
    llmAutoUnloadMinutes, llmMaxContextSize, llmGpuOffloadMode, llmGpuLayers,
    llmContextSummarization, useSmartRouting, smartRoutingThreshold, aiPreprocessEnabled,
    llmStreamingEnabled, smartCacheEnabled, autoDownloadLargeModels, ollamaKeepAlive,
    enableWebSearch, searchProvider, resetToDefaults, themeColors, tabBarPosition, pinnedTabs,
    pendingHighlightId, pendingHighlightQuery, setPendingHighlight, firstRunCompleted,
    onboardingVersion,
    ...voice,
    ...graphics,
    ...widgets,
    ...syncToast
  };
});
