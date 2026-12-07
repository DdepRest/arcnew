import { ref, computed, type Ref } from 'vue';
import { useAiConfigStore } from '../../../stores/aiConfig';
import type { GraphicsPreset } from '../logic/graphics-presets';

export function createSyncToastManager() {
  const lastChangedState = ref<{
    label: string;
    undo: () => void;
    isCritical?: boolean;
    variant?: 'synced' | 'error' | 'warn';
    actionLabel?: string;
    hideAction?: boolean;
    badgeLabel?: string;
  } | null>(null);
  const lastChangedToastVisible = ref(false);
  let toastTimer: any = null;

  function triggerSyncToast(
    label: string,
    undoFn: () => void,
    isCritical = false,
    options?: {
      variant?: 'synced' | 'error' | 'warn';
      actionLabel?: string;
      hideAction?: boolean;
      badgeLabel?: string;
    }
  ) {
    if (toastTimer) clearTimeout(toastTimer);
    lastChangedState.value = {
      label,
      undo: () => {
        undoFn();
        lastChangedToastVisible.value = false;
      },
      isCritical,
      variant: options?.variant || 'synced',
      actionLabel: options?.actionLabel,
      hideAction: options?.hideAction,
      badgeLabel: options?.badgeLabel
    };
    lastChangedToastVisible.value = true;
    const duration = options?.variant === 'error'
      ? 7000
      : options?.variant === 'warn'
        ? 6000
        : (isCritical ? 5000 : 3000);
    toastTimer = setTimeout(() => {
      lastChangedToastVisible.value = false;
    }, duration);
  }

  function dismissSyncToast() {
    lastChangedToastVisible.value = false;
  }

  return { lastChangedState, lastChangedToastVisible, triggerSyncToast, dismissSyncToast };
}

export function createThemeColorsComputed() {
  return computed(() => ({
    text: 'text-[var(--accent-color,#ef4444)]',
    textLight: 'text-[var(--accent-text,#f87171)]',
    bg: 'bg-[var(--accent-color,#ef4444)]',
    border: 'border-[var(--accent-border,rgba(239,68,68,0.3))]',
    dropShadow: 'drop-shadow-[var(--accent-glow,0_0_8px_rgba(239,68,68,0.8))]',
    shadow: 'shadow-[var(--accent-glow,0_0_8px_rgba(239,68,68,0.8))]',
    shadowGlow: 'shadow-[var(--accent-glow,0_0_12px_rgba(239,68,68,0.8))]',
    bgGlow: 'bg-[var(--accent-bg-alpha,rgba(239,68,68,0.5))]',
    gradientFrom: 'from-[var(--accent-color,#ef4444)]',
    gradientB: 'from-[var(--accent-text,#f87171)] to-[var(--accent-color,#ef4444)]'
  }));
}

export function runSettingsMigration(params: {
  isMigrated: Ref<boolean>;
  llmStreamingEnabled: Ref<boolean>;
  voiceVolume: Ref<number>;
  sttVolumeThreshold: Ref<number>;
  widgetModes: Ref<Record<string, 'ambient' | 'compact' | 'expanded'>>;
  widgetCompact: Ref<Record<string, boolean>>;
  widgetPreset: Ref<'minimal' | 'standard' | 'full' | 'custom'>;
}) {
  try {
    if (params.llmStreamingEnabled.value === false) {
      const aiConfig = useAiConfigStore();
      const hasCloudProvider = (aiConfig.providers || []).some((p: any) => p.type === 'cloud' && p.enabled !== false);
      if (hasCloudProvider) {
        params.llmStreamingEnabled.value = true;
        console.info('[Settings] Auto-enabled llmStreamingEnabled for cloud providers (migration)');
      }
    }
    if (typeof localStorage === 'undefined') {
      params.isMigrated.value = true;
      return;
    }
    if (localStorage.getItem('arc_settings_v4_migrated') === 'true') {
      params.isMigrated.value = true;
      return;
    }
    if (params.voiceVolume.value > 1.0 && params.voiceVolume.value <= 100) {
      params.voiceVolume.value = params.voiceVolume.value / 100;
    } else if (params.voiceVolume.value < 0) {
      params.voiceVolume.value = 1.0;
    }
    if (params.sttVolumeThreshold.value < 0.001) {
      params.sttVolumeThreshold.value = 0.001;
    } else if (params.sttVolumeThreshold.value > 0.1) {
      params.sttVolumeThreshold.value = 0.1;
    }
    localStorage.setItem('arc_settings_v4_migrated', 'true');

    if (!localStorage.getItem('arc_settings_v9_monolith_migrated')) {
      const compactAll = { 'tech-hud': true, 'timeline': true, 'smart-router': true, 'profiler': true, 'music': true, 'fps': true };
      const modeCompactAll = {
        'tech-hud': 'compact', 'timeline': 'compact', 'smart-router': 'compact',
        'profiler': 'compact', 'music': 'compact', 'fps': 'compact'
      } as const;
      params.widgetModes.value = { ...modeCompactAll };
      params.widgetCompact.value = { ...compactAll };
      params.widgetPreset.value = 'standard';
      localStorage.setItem('arc_settings_v9_monolith_migrated', 'true');
    }
    params.isMigrated.value = true;
    console.log('A.R.C. Settings v4 migration applied successfully.');
  } catch (e) {
    console.warn('A.R.C. Settings migration skipped or unsupported:', e);
  }
}

export function createSettingsResetter(
  refsMap: Record<string, Ref<any>>,
  actions: {
    applyGraphicsPreset: (preset: GraphicsPreset) => void;
    setDialogTrashRetentionDays: (days: number | null) => Promise<any>;
    triggerSyncToast: ReturnType<typeof createSyncToastManager>['triggerSyncToast'];
  }
) {
  const cloneVal = (v: any) => (Array.isArray(v) ? [...v] : v && typeof v === 'object' ? { ...v } : v);

  return function resetToDefaults() {
    const keepFirstRun = refsMap.firstRunCompleted.value;
    const keepOnboardingVer = refsMap.onboardingVersion.value;
    const previous: Record<string, any> = {};
    for (const [key, r] of Object.entries(refsMap)) {
      previous[key] = cloneVal(r.value);
    }

    const compactAll = { 'tech-hud': true, 'timeline': true, 'smart-router': true, 'profiler': true, 'music': true, 'fps': true };
    const modeCompactAll = {
      'tech-hud': 'compact', 'timeline': 'compact', 'smart-router': 'compact',
      'profiler': 'compact', 'music': 'compact', 'fps': 'compact'
    };
    const defaultApiProvider = typeof window !== 'undefined' && (window as any).api ? 'sherpa' : 'native';

    const defaults: Record<string, any> = {
      language: 'RU', darkMode: true, voiceVolume: 1.0, sttVolumeThreshold: 0.003, sttSelectedMic: '',
      tabBarPosition: 'bottom', pinnedTabs: ['core', 'chat', 'objectives', 'settings'],
      directives: { creativity: 50, analytical: 80, aggression: 10, empathy: 30 },
      reactorPower: 1.0, reactorSpeed: 1.0, reactorColorTheme: 'red', isAudioReactive: true,
      autoStart: false, runInBackground: true, autoAdjustGraphics: true,
      voiceFeedback: true, requireConfirm: true, dialogTrashRetentionDays: null,
      forcedOfflineMode: false, useLocalLLM: false, cloudLlmInGameMode: true,
      localLLMPriority: 'fallback', localLLMModel: 'llama3.2', builtinLLMModel: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
      llmAutoUnloadMinutes: 10, llmMaxContextSize: 2048, llmGpuOffloadMode: 'auto', llmGpuLayers: -1,
      llmContextSummarization: true, useSmartRouting: false, smartRoutingThreshold: 30,
      sttModel: 'whisper-small', sttProvider: defaultApiProvider, sttKeywordsEnabled: true,
      sttKeyword: 'A.R.C.', sttNoiseReduction: true, wakeWords: ['A.R.C.', 'Арк', 'Hey ARC'],
      sttCorrections: {}, autoSpeak: true, autoDuckMusic: true, audioDuckingPercentage: 70,
      aiPreprocessEnabled: false, llmStreamingEnabled: true, smartCacheEnabled: false,
      autoDownloadLargeModels: false, allowCloudTtsFallback: false,
      voicePresetId: 'eugene', voiceCalibratedPitch: 0, f5ttsServerUrl: 'http://localhost:8002',
      voiceAdaptiveEnabled: true, voiceManualTier: 'auto', voiceCalibratedProcessList: [],
      voiceAutoDetectExe: true, voiceTurboGpuThreshold: 50, voiceCacheEnabled: true,
      voiceAutoClearCache: false, voiceDspEnabled: false, voiceCacheRamLimit: 100,
      voiceCacheDiskLimitMb: 250, voiceCalibrationStatus: 'absent', voiceStreamingEnabled: true,
      voiceMaxSentenceLen: 120, voiceSentenceSplitHonour: true, voiceRuITN: true, voiceRuRawCodeMode: true,
      ttsSpeed: 0.95, ttsPitch: -5, ttsSampleRate: 48000, ttsPutAccent: true, ttsPutYo: true,
      showFpsOverlay: false, fpsGraphInterval: 1, logFpsToConsole: false,
      targetFps: 'auto', disableVsync: false, renderScale: 1.0,
      tasksFullscreen: true, vkAudioUrl: 'https://vk.ru/audios553297430',
      showMusicWidget: true, autoHideMusicWidget: false, showTechnicalHUD: true,
      showTimelineWidget: true, showSmartRouterWidget: true, widgetsLocked: false,
      widgetsDim: true, widgetDimOpacity: 50,
      widgetSizes: { 'tech-hud': 'L', 'timeline': 'L', 'smart-router': 'L', 'profiler': 'L', 'music': 'L', 'fps': 'L' },
      widgetCompact: compactAll, widgetModes: modeCompactAll, widgetPreset: 'custom',
      firstRunCompleted: keepFirstRun, onboardingVersion: keepOnboardingVer,
    };

    for (const [k, val] of Object.entries(defaults)) {
      if (refsMap[k]) refsMap[k].value = val;
    }
    actions.applyGraphicsPreset('Balanced');
    void actions.setDialogTrashRetentionDays(null);

    actions.triggerSyncToast(
      previous.language === 'EN' ? 'All settings reset to factory defaults' : 'Все настройки сброшены до заводских',
      () => {
        for (const [k, r] of Object.entries(refsMap)) {
          if (k === 'firstRunCompleted' || k === 'onboardingVersion') continue;
          if (previous[k] !== undefined) r.value = cloneVal(previous[k]);
        }
        void actions.setDialogTrashRetentionDays(previous.dialogTrashRetentionDays ?? null);
      },
      true
    );
  };
}
