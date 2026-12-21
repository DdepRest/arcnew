import { ref, type Ref } from 'vue';
import { logger } from '../utils/logger';
import { useUIStore } from '../stores/ui.store';
import { useEcoStore } from '../stores/eco.store';
import { useSystemStore } from '../stores/system.store';
import { useSettingsStore } from '../features/settings/stores/settings.store';
import { useModelDownloadStore } from '../features/modelDownload/stores/modelDownload.store';
import { audioManager } from './useAudioManager';

export function useAppIpcBootstrap(params: {
  isAppReady: Ref<boolean>;
  loadingMessages: Ref<string[]>;
  showOllamaDialog: Ref<boolean>;
  ollamaModelName: Ref<string>;
}) {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  let hasShownStartupIntegrityToast = false;
  let unsubLoading: any = null;
  let unsubLoaded: any = null;
  let unsubNavigate: any = null;
  let unsubStopAudio: any = null;
  let unsubTimerAction: any = null;
  let unsubModelDownloadProgress: (() => void) | null = null;
  let unsubModelTelemetry = () => {};
  let unsubModelUnloaded = () => {};
  let unsubOomWarning = () => {};
  let unsubModelLoading = () => {};
  let unsubSttProgress = () => {};

  const checkStartupIntegrityStatus = async () => {
    if (hasShownStartupIntegrityToast) return;
    if (!window.api || typeof window.api.getDbStatus !== 'function') return;
    hasShownStartupIntegrityToast = true;
    try {
      const status = await window.api.getDbStatus();
      if (!status) return;
      if (status.mode === 'DB_SAFE_MODE' || status.isSafeMode) {
        uiStore.showToast(status.userNotice || 'БД повреждена или недоступна, запись отключена (DB_SAFE_MODE).', 'error', 8000);
      } else if (
        status.mode === 'DEGRADED' ||
        status.storageStatus === 'PERSISTENT_JSON_DEGRADED' ||
        status.engine === 'json-degraded'
      ) {
        uiStore.showToast(
          status.userNotice || 'Активен ограниченный режим хранения JSONDatabase (без ACID-транзакций, отката и FTS5).',
          'warning',
          8000
        );
      } else if (status.lastRecovery?.quarantined) {
        uiStore.showToast('Обнаружено повреждение БД: повреждённые файлы перенесены в карантин, база пересоздана.', 'info', 8000);
      }

      if (status.security?.secretsStorageMode === 'session_memory_only') {
        uiStore.showToast('DPAPI недоступен: секреты работают только в оперативной памяти текущей сессии.', 'warning', 7000);
      } else if ((status.security?.unreadableKeysCount || 0) > 0) {
        uiStore.showToast(
          `Не удалось расшифровать сохранённые ключи (${status.security?.unreadableKeysCount}): введите API-ключи заново в настройках.`,
          'warning',
          7000
        );
      }
    } catch (err) {
      logger.warn('Failed to poll startup DB/security status:', err);
    }
  };

  const checkOllamaModel = async () => {
    if (settingsStore.useLocalLLM && settingsStore.localLLMModel !== 'builtin') {
      try {
        if (window.api && (window.api as any).checkOllamaOnline) {
          const status = await (window.api as any).checkOllamaOnline();
          if (!status || !status.online) {
            logger.info('App: Ollama is offline. Skipping detailed model check.');
            return;
          }
        }
        const model = settingsStore.localLLMModel || 'llama3.2';
        const response = await fetch('http://127.0.0.1:11434/api/tags');
        if (response.ok) {
          const data = await response.json();
          const models = data.models || [];
          const hasModel = models.some((m: any) => m.name === model || m.name === `${model}:latest`);
          if (!hasModel) {
            params.ollamaModelName.value = model;
            params.showOllamaDialog.value = true;
          }
        }
      } catch (e) {
        console.warn('Failed to connect to Ollama', e);
      }
    }
  };

  const downloadOllamaModel = async () => {
    params.showOllamaDialog.value = false;
    const store = useModelDownloadStore();
    const targetName = `Ollama: ${params.ollamaModelName.value}`;
    store.startLlmDownload(targetName, 100);
    try {
      const response = await fetch('http://127.0.0.1:11434/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: params.ollamaModelName.value })
      });
      if (!response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = decoder.decode(value, { stream: true }).split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            if (data.total && data.completed) store.updateProgress(data.completed, data.total, targetName);
            else if (data.status === 'success') store.finishLlmDownload(targetName);
          } catch (e) { logger.warn('Ignored error in catch', e); }
        }
      }
      store.finishLlmDownload(targetName);
    } catch (e) {
      console.error('Failed to pull Ollama model', e);
      store.finishLlmDownload(targetName);
    }
  };

  const mountBootstrap = () => {
    useEcoStore().initActivityListeners();
    void useSystemStore().initialize();
    audioManager.initialize();
    window.addEventListener('click', () => {
      if (!audioManager.isUnlocked.value && (settingsStore as any).audioActivationMode === 'click') audioManager.resume();
    }, { once: false });
    (window as any).audioManager = audioManager;

    const api = window.api as any;
    if (api?.onAppLoadingProgress) {
      unsubLoading = api.onAppLoadingProgress((msg: string) => {
        params.loadingMessages.value.push(msg);
        if (params.loadingMessages.value.length > 3) params.loadingMessages.value.shift();
      });
      if (api.onLlmFallbackRequired) {
        api.onLlmFallbackRequired((data: any) => {
          const store = useModelDownloadStore();
          if (!store.isConsentOpen) store.showConsentDialog(data);
        });
      }
      useModelDownloadStore().checkActiveDownload();
      if (api?.onShowToast) {
        api.onShowToast((data: any) => {
          if (data?.message) uiStore.showToast(data.message, data.type || 'info', data.duration);
        });
      }
      unsubLoaded = api.onAppModulesLoaded(() => {
        params.loadingMessages.value.push('Все модули загружены. Запуск A.R.C...');
        setTimeout(() => {
          params.isAppReady.value = true;
          void checkStartupIntegrityStatus();
        }, 500);
      });
    } else {
      setTimeout(() => {
        params.isAppReady.value = true;
        void checkStartupIntegrityStatus();
      }, 1500);
    }

    if (typeof api?.onModelDownloadProgress === 'function') {
      unsubModelDownloadProgress = api.onModelDownloadProgress((data: any) => {
        useModelDownloadStore().updateProgress(data.bytes_done, data.total_bytes, data.filename, data.error);
      });
    }

    setTimeout(() => {
      if (!params.isAppReady.value) {
        console.debug('App fallback timeout (normal for web dev).');
        params.isAppReady.value = true;
        void checkStartupIntegrityStatus();
      }
    }, 2000);

    void checkOllamaModel();

    if (api?.onAiModelTelemetry) {
      unsubModelTelemetry = api.onAiModelTelemetry((data: any) => { uiStore.modelTelemetry = data; });
    }
    if (api?.onAiModelUnloaded) {
      unsubModelUnloaded = api.onAiModelUnloaded(() => {
        uiStore.modelTelemetry = null;
        uiStore.modelLoadingStatus = null;
      });
    }
    if (api?.onAiOomWarning) {
      unsubOomWarning = api.onAiOomWarning((data: any) => {
        alert(`ВНИМАНИЕ! КРИТИЧЕСКАЯ НЕХВАТКА ПАМЯТИ!\nЗагрузка модели ${data.modelName} прервана.\nТребуется: ~${data.requiredMb} MB\nДоступно: ${data.availableMb} MB\n\nПожалуйста, закройте другие программы или выберите меньшую модель.`);
      });
    }
    if (api?.onAiModelLoading) {
      unsubModelLoading = api.onAiModelLoading((data: any) => {
        uiStore.modelLoadingStatus = data;
        useModelDownloadStore().updateLoadingStatus(data);
        if (data.status === 'ready' || data.status === 'error') {
          setTimeout(() => {
            if (uiStore.modelLoadingStatus?.status !== 'loading') uiStore.modelLoadingStatus = null;
          }, 3000);
        }
      });
    }
    if (api?.onSttDownloadProgress) {
      unsubSttProgress = api.onSttDownloadProgress((data: any) => {
        useModelDownloadStore().updateSttProgress(data);
      });
    }
    if (window.api?.onPlayAudio) {
      window.api.onPlayAudio((dataUri: string) => {
        uiStore.setSoftPaused(true);
        (window as any).audioManager.playTTS(dataUri, { priority: 'normal', interrupt: true });
      });
      if (api.onPlayAudioStop) api.onPlayAudioStop(() => (window as any).audioManager.stopAll());
      if (api.onUiNavigate) {
        unsubNavigate = api.onUiNavigate((tab: string) => {
          logger.info('[App] Navigation event received from main process:', tab);
          uiStore.setActiveTab(tab as any);
        });
      }
      if (api.onUiStopAudio) {
        unsubStopAudio = api.onUiStopAudio(() => {
          logger.info('[App] Stop audio event received from main process');
          (window as any).audioManager.stopAll();
        });
      }
      if (api.onUiTimerAction) {
        unsubTimerAction = api.onUiTimerAction((action: string, minutes?: number) => {
          logger.info('[App] Timer action event received from main process:', action);
          window.dispatchEvent(new CustomEvent('arc:timer-action', { detail: { action, minutes } }));
        });
      }
    }
  };

  const unmountBootstrap = () => {
    useEcoStore().destroyListeners();
    useSystemStore().stopPolling();
    if (unsubLoading) unsubLoading();
    if (unsubLoaded) unsubLoaded();
    if (unsubNavigate) unsubNavigate();
    if (unsubStopAudio) unsubStopAudio();
    if (unsubTimerAction) unsubTimerAction();
    unsubModelTelemetry();
    unsubModelUnloaded();
    unsubOomWarning();
    unsubModelLoading();
    if (unsubSttProgress) unsubSttProgress();
    if (typeof unsubModelDownloadProgress === 'function') {
      unsubModelDownloadProgress();
      unsubModelDownloadProgress = null;
    }
  };

  return { downloadOllamaModel, mountBootstrap, unmountBootstrap };
}
