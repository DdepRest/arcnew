import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useSettingsStore } from '../stores/settings.store';
import { useUIStore } from '../../../stores/ui.store';
import { useModelDownloadStore } from '../../modelDownload/stores/modelDownload.store';
import { resolveSttLoadingState } from '../logic/voice-status';
import type { VoiceModelSetupState } from '../../../../shared/utils/voice-model-state-machine';

const sttEngineReady = ref(false);
const activeEngineName = ref('');
const activeModelId = ref<string | null>(null);
const loadedModelIds = ref<string[]>([]);
const sttStatusChecked = ref(false);
const sttStatusChecking = ref(false);
const sttLastError = ref<string | null>(null);
const sttModelsInstalled = ref<boolean | null>(null);
const sttMissingReason = ref<string | null>(null);
const sttSetupState = ref<VoiceModelSetupState | null>(null);

let activeConsumers = 0;
let unsubscribeEngineReady: (() => void) | null = null;
let initializedOnce = false;

export function resetSttStatusStateForTests() {
  sttEngineReady.value = false;
  activeEngineName.value = '';
  activeModelId.value = null;
  loadedModelIds.value = [];
  sttStatusChecked.value = false;
  sttStatusChecking.value = false;
  sttLastError.value = null;
  sttModelsInstalled.value = null;
  sttMissingReason.value = null;
  sttSetupState.value = null;
  activeConsumers = 0;
  initializedOnce = false;
  unsubscribeEngineReady?.();
  unsubscribeEngineReady = null;
}

export function useSttStatus() {
  const settingsStore = useSettingsStore();
  const uiStore = useUIStore();
  const modelDownloadStore = useModelDownloadStore();

  const sttLoadingState = computed(() =>
    resolveSttLoadingState({
      isDownloading: Boolean(modelDownloadStore.isDownloading),
      taskType: modelDownloadStore.taskType,
      currentFilename: modelDownloadStore.currentFilename,
      progressPercent: modelDownloadStore.progressPercent,
      uiLoadingProgress: uiStore.sttLoadingProgress,
      uiLoadingModel: uiStore.sttLoadingModel,
      selectedModelFallback: settingsStore.sttModel || null
    })
  );

  const applyEnginePayload = (
    payload: {
      ready?: boolean;
      activeEngine?: string;
      engine?: string;
      activeModelId?: string | null;
      loadedModelIds?: string[];
      error?: string | null;
      lastError?: string | null;
      modelsInstalled?: boolean;
      missingReason?: string | null;
      setupState?: VoiceModelSetupState;
    } | null | undefined
  ) => {
    if (!payload) return;
    if (typeof payload.ready === 'boolean') {
      sttEngineReady.value = payload.ready;
    }
    if (typeof payload.modelsInstalled === 'boolean') {
      sttModelsInstalled.value = payload.modelsInstalled;
    }
    if (payload.missingReason !== undefined) {
      sttMissingReason.value = payload.missingReason;
    }
    if (payload.setupState) {
      sttSetupState.value = payload.setupState;
    }
    if (payload.activeModelId !== undefined) {
      activeModelId.value =
        payload.activeModelId && String(payload.activeModelId).trim()
          ? String(payload.activeModelId).trim()
          : null;
    }
    if (Array.isArray(payload.loadedModelIds)) {
      loadedModelIds.value = payload.loadedModelIds.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0
      );
    }
    const engine = payload.activeEngine || payload.engine;
    if (engine && engine !== 'none') {
      activeEngineName.value = engine;
    } else if (engine === 'none') {
      activeEngineName.value = '';
    }
    const errText = payload.error || payload.lastError || null;
    const isMissingResourceState =
      payload.setupState === 'missing' ||
      payload.setupState === 'consent_required' ||
      payload.modelsInstalled === false;
    if (errText && !isMissingResourceState) {
      sttLastError.value = errText;
    } else if (payload.ready || isMissingResourceState) {
      sttLastError.value = null;
    }
  };

  const refreshSttStatus = async () => {
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (!api?.getSttStatus) {
      sttStatusChecked.value = false;
      return;
    }
    sttStatusChecking.value = true;
    try {
      const s = await api.getSttStatus();
      sttStatusChecked.value = true;
      if (s) {
        applyEnginePayload(s);
        if (!s.ready && !s.lastError && !s.error) {
          sttLastError.value = null;
        }
      }
    } catch (err: any) {
      sttStatusChecked.value = true;
      sttEngineReady.value = false;
      sttLastError.value = err?.message || 'Ошибка опроса статуса STT';
    } finally {
      sttStatusChecking.value = false;
    }
  };

  onMounted(() => {
    activeConsumers++;
    const api = typeof window !== 'undefined' ? (window as any).api : null;
    if (api) {
      void refreshSttStatus();
    }
    if (!initializedOnce && api) {
      initializedOnce = true;
      if (typeof api.onSttEngineReady === 'function') {
        unsubscribeEngineReady = api.onSttEngineReady(() => {
          void refreshSttStatus();
        });
      }
    }
  });

  onUnmounted(() => {
    activeConsumers = Math.max(0, activeConsumers - 1);
    if (activeConsumers === 0) {
      unsubscribeEngineReady?.();
      unsubscribeEngineReady = null;
      initializedOnce = false;
    }
  });

  return {
    sttEngineReady,
    activeEngineName,
    activeModelId,
    loadedModelIds,
    sttLoadingState,
    sttStatusChecked,
    sttStatusChecking,
    sttLastError,
    sttModelsInstalled,
    sttMissingReason,
    sttSetupState,
    refreshSttStatus,
    applyEnginePayload
  };
}
