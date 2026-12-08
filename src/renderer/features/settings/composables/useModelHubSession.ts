import { ref, computed } from 'vue';
import { MODEL_REGISTRY, type ModelType } from '../components/sections/model-hub.registry';
import { useModelDownloadStore } from '../../modelDownload/stores/modelDownload.store';
import type { ResourceStateSnapshot } from '../../../../shared/utils/voice-model-state-machine';
import {
  CANONICAL_QUANT_IDS, deriveHubQuantSnapshot, evaluateTtsRuntimeStatus, extractSttRuntimeSets,
  fetchSystemMemorySpecs, findQuantTypeById, getQuantCompatibility, isIpcCancelConfirmed,
  isSttVerificationCancellable, normalizeSttQuantId, normalizeValidSttQuantId,
  type QuantCompatibility, type DiskCheckStatus, type TtsVerificationStatus, type QuantIntegrityInfo
} from '../logic/model-hub-state.helper';
import {
  applyConfirmedSttCancelState, captureGlobalSttCancelSnapshot, handleSttDownloadProgressEvent
} from '../logic/model-hub-stt-lifecycle.helper';

export {
  getQuantCompatibility, isSttVerificationCancellable, normalizeSttQuantId, normalizeValidSttQuantId,
  type QuantCompatibility, type DiskCheckStatus, type TtsVerificationStatus, type QuantIntegrityInfo
};

const systemRamGb = ref<number | null>(null), systemVramGb = ref<number | null>(null), useGpuCalc = ref(false);
const diskCheckStatus = ref<DiskCheckStatus>('IDLE'), diskCheckError = ref<string | null>(null), lastDiskCheckAt = ref<number | null>(null);
const downloadState = ref<Record<string, { downloaded: boolean }>>({});
const modelIntegrityMap = ref<Record<string, QuantIntegrityInfo>>({});
const quantStateMap = ref<Record<string, ResourceStateSnapshot>>({});
const sttDownloadState = ref<Record<string, { downloading: boolean; percent: number; error?: string }>>({});
const ttsVerificationStatus = ref<TtsVerificationStatus>('UNCHECKED');
const confirmLowRam = ref<Set<string>>(new Set()), downloadActionError = ref<string | null>(null);
const pendingVerificationIds = ref<Set<string>>(new Set()), loadedModelIds = ref<Set<string>>(new Set());
const activeModelIds = ref<Set<string>>(new Set()), verifyingIds = ref<Set<string>>(new Set());
const cancelledIds = ref<Set<string>>(new Set()), quantErrorMap = ref<Record<string, string>>({});
const sttOpTokenMap = ref<Record<string, number>>({});
let sttOpCounter = 0, isGlobalSttCancelInFlight = false, listenersRegistered = false, hardwareInitialized = false;

export function resetModelHubSessionForTests() {
  systemRamGb.value = null; systemVramGb.value = null; useGpuCalc.value = false;
  diskCheckStatus.value = 'IDLE'; diskCheckError.value = null; lastDiskCheckAt.value = null;
  downloadState.value = {}; modelIntegrityMap.value = {}; quantStateMap.value = {};
  sttDownloadState.value = {}; ttsVerificationStatus.value = 'UNCHECKED';
  confirmLowRam.value = new Set(); downloadActionError.value = null;
  pendingVerificationIds.value = new Set(); loadedModelIds.value = new Set();
  activeModelIds.value = new Set(); verifyingIds.value = new Set();
  cancelledIds.value = new Set(); quantErrorMap.value = {};
  sttOpTokenMap.value = {}; sttOpCounter = 0; isGlobalSttCancelInFlight = false;
  listenersRegistered = false; hardwareInitialized = false;
}

export function useModelHubSession() {
  const downloadStore = useModelDownloadStore();

  const isQuantDownloading = (id: string) => {
    const normalized = normalizeSttQuantId(id);
    if (verifyingIds.value.has(normalized) || verifyingIds.value.has(id)) return false;
    if (sttDownloadState.value[normalized]?.downloading || sttDownloadState.value[id]?.downloading) return true;
    return (
      (downloadStore.isLlmDownloading && downloadStore.llmDownloadFilename === id) ||
      (downloadStore.isDownloading && downloadStore.taskType === 'download' && downloadStore.currentFilename === id)
    );
  };

  const syncQuantSnapshot = (id: string, type?: ModelType, opts?: { onDisk?: boolean; consentRequired?: boolean; checking?: boolean }) => {
    quantStateMap.value[id] = deriveHubQuantSnapshot({
      id, type: type || findQuantTypeById(id),
      downloaded: opts?.onDisk ?? Boolean(downloadState.value[id]?.downloaded),
      downloading: isQuantDownloading(id), verifying: verifyingIds.value.has(id),
      verificationPending: Boolean(opts?.checking) || pendingVerificationIds.value.has(id),
      cancelled: cancelledIds.value.has(id), error: quantErrorMap.value[id] || null,
      integrityInfo: modelIntegrityMap.value[id], loaded: loadedModelIds.value.has(id),
      active: activeModelIds.value.has(id), consentRequired: opts?.consentRequired
    });
  };

  const getSttLifecycleContext = () => ({
    sttDownloadState: sttDownloadState.value,
    verifyingIds: verifyingIds.value,
    cancelledIds: cancelledIds.value,
    quantErrorMap: quantErrorMap.value,
    downloadState: downloadState.value,
    sttOpTokenMap: sttOpTokenMap.value,
    allocateSttOpToken: () => ++sttOpCounter,
    setDownloadActionError: (msg: string) => { downloadActionError.value = msg; },
    syncQuantSnapshot: (id: string) => syncQuantSnapshot(id),
    onCompleted: () => { checkAllStatuses(); }
  });

  const applySttModelsList = (stts: any[], isPendingList = false) => {
    for (const stt of stts) {
      if (!stt?.id) continue;
      const canonicalId = normalizeSttQuantId(stt.id);
      if (!CANONICAL_QUANT_IDS.has(canonicalId)) continue;
      if (isPendingList || Boolean(stt.verificationPending)) {
        pendingVerificationIds.value.add(canonicalId); downloadState.value[canonicalId] = { downloaded: false };
      } else {
        pendingVerificationIds.value.delete(canonicalId);
        const isDl = Boolean(stt.downloaded);
        downloadState.value[canonicalId] = { downloaded: isDl };
        modelIntegrityMap.value[canonicalId] = { integrity: stt.integrity, provenance: stt.provenance };
        if (isDl) cancelledIds.value.delete(canonicalId);
      }
      syncQuantSnapshot(canonicalId);
    }
  };

  const targetMemoryGb = computed<number | null>(() =>
    useGpuCalc.value && systemVramGb.value !== null && systemVramGb.value > 0 ? systemVramGb.value : systemRamGb.value
  );

  const installedQuantsCount = computed(() => {
    let count = 0;
    for (const id of CANONICAL_QUANT_IDS) if (downloadState.value[id]?.downloaded === true) count++;
    return count;
  });

  const compatibleCount = computed<number | null>(() =>
    targetMemoryGb.value === null
      ? null
      : MODEL_REGISTRY.filter((m) => m.quants.some((q) => getQuantCompatibility(q.minRamGb, targetMemoryGb.value) === 'COMPATIBLE')).length
  );

  const ensureGlobalListeners = () => {
    if (listenersRegistered || typeof window === 'undefined' || !window.api) return;
    listenersRegistered = true;

    if (typeof (window.api as any).onModelDownloadProgress === 'function') {
      (window.api as any).onModelDownloadProgress((data: any) => {
        if (!data) return;
        const fallbackFn = downloadStore.llmDownloadFilename || (downloadStore.taskType === 'download' ? downloadStore.currentFilename : '');
        const filename = data.filename || fallbackFn || '';
        if (data.error) {
          downloadActionError.value = data.error;
          if (filename) { quantErrorMap.value[filename] = data.error; syncQuantSnapshot(filename, 'llm-gguf'); }
          return;
        }
        const done = Number(data.bytes_done) || 0, total = Number(data.total_bytes) || 0;
        if (filename) { cancelledIds.value.delete(filename); delete quantErrorMap.value[filename]; syncQuantSnapshot(filename, 'llm-gguf'); }
        if (total > 0 && done >= total && filename && CANONICAL_QUANT_IDS.has(filename)) {
          downloadState.value[filename] = { downloaded: true }; checkAllStatuses();
        }
      });
    }

    if (typeof (window.api as any).onSttDownloadProgress === 'function') {
      (window.api as any).onSttDownloadProgress((data: any) => {
        handleSttDownloadProgressEvent(getSttLifecycleContext(), data);
      });
    }

    if (typeof (window.api as any).onSttModelsUpdated === 'function') {
      (window.api as any).onSttModelsUpdated((res: any) => {
        applySttModelsList(Array.isArray(res) ? res : res?.models || [], Boolean(res?.isPending));
      });
    }
  };

  const initHardwareSpecs = async () => {
    if (hardwareInitialized) return;
    hardwareInitialized = true;
    const specs = await fetchSystemMemorySpecs();
    systemRamGb.value = specs.ramGb; systemVramGb.value = specs.vramGb; useGpuCalc.value = specs.useGpu;
  };

  const checkAllStatuses = async () => {
    if (typeof window === 'undefined' || !window.api) {
      diskCheckStatus.value = 'UNAVAILABLE';
      diskCheckError.value = 'Интерфейс Electron API недоступен в текущем окружении';
      ttsVerificationStatus.value = 'BUNDLED_UNVERIFIED';
      return;
    }
    diskCheckStatus.value = 'CHECKING'; diskCheckError.value = null;

    try {
      const api = window.api as any;
      await downloadStore.checkActiveDownload();

      let nextLoaded = new Set<string>(), nextActive = new Set<string>();
      if (typeof api.getSttStatus === 'function') {
        try {
          const sttSets = extractSttRuntimeSets(await api.getSttStatus());
          nextLoaded = sttSets.loaded; nextActive = sttSets.active;
        } catch {}
      }
      loadedModelIds.value = nextLoaded; activeModelIds.value = nextActive;

      for (const model of MODEL_REGISTRY) {
        if (model.type === 'llm-gguf' && typeof api.checkBuiltinModel === 'function') {
          for (const q of model.quants) {
            downloadState.value[q.id] = { downloaded: Boolean(await api.checkBuiltinModel(q.id)) };
            syncQuantSnapshot(q.id, 'llm-gguf');
          }
        }
      }

      if (typeof api.listSttModels === 'function') {
        const res = await api.listSttModels();
        applySttModelsList(Array.isArray(res) ? res : res?.models || [], Boolean(res?.isPending));
      }

      const [serverStatus, engineInfo] = await Promise.all([
        typeof api.getTtsServerStatus === 'function' ? api.getTtsServerStatus().catch(() => null) : null,
        typeof api.getTtsActiveEngine === 'function' ? api.getTtsActiveEngine().catch(() => null) : null
      ]);
      const ttsEval = evaluateTtsRuntimeStatus(serverStatus, engineInfo);
      ttsVerificationStatus.value = ttsEval.verificationStatus;
      const ttsModel = MODEL_REGISTRY.find((m) => m.type === 'tts');
      if (ttsModel) {
        for (const q of ttsModel.quants) {
          if (ttsEval.confirmedReady) loadedModelIds.value.add(q.id);
          if (ttsEval.active) activeModelIds.value.add(q.id);
          downloadState.value[q.id] = { downloaded: ttsEval.confirmedReady };
          modelIntegrityMap.value[q.id] = ttsEval.integrityInfo;
          syncQuantSnapshot(q.id, 'tts', {
            onDisk: ttsEval.modelOnDisk || ttsEval.confirmedReady, checking: ttsEval.checking, consentRequired: ttsEval.consentRequired
          });
        }
      }

      diskCheckStatus.value = 'SYNCED'; lastDiskCheckAt.value = Date.now();
    } catch (e: any) {
      console.error('Failed to check model statuses:', e);
      diskCheckStatus.value = 'ERROR'; diskCheckError.value = e?.message || 'Ошибка синхронизации с файловой системой';
    }
  };

  const getQuantProgress = (id: string) => {
    const normalized = normalizeSttQuantId(id);
    if (verifyingIds.value.has(normalized) || verifyingIds.value.has(id)) return 0;
    if (sttDownloadState.value[normalized]?.downloading) return sttDownloadState.value[normalized].percent;
    if (sttDownloadState.value[id]?.downloading) return sttDownloadState.value[id].percent;
    if (downloadStore.isLlmDownloading && downloadStore.llmDownloadFilename === id) return Math.floor(parseFloat(downloadStore.llmProgressPercent) || 0);
    if (downloadStore.isDownloading && downloadStore.taskType === 'download' && downloadStore.currentFilename === id) return Math.floor(parseFloat(downloadStore.progressPercent) || 0);
    return 0;
  };

  const cancelActiveDownload = async (modelId?: string) => {
    downloadActionError.value = null;
    const api = typeof window !== 'undefined' ? (window.api as any) : undefined;

    if (modelId !== undefined) {
      const targetId = normalizeValidSttQuantId(modelId);
      if (!targetId) return;
      const rawArg = modelId.trim(), capturedToken = sttOpTokenMap.value[targetId] ?? 0;
      const wasPiniaSttTarget =
        downloadStore.isDownloading && downloadStore.taskType === 'stt-download' && normalizeValidSttQuantId(downloadStore.currentFilename) === targetId;

      let confirmed = false;
      try {
        if (typeof api?.cancelSttDownload === 'function') confirmed = isIpcCancelConfirmed(await api.cancelSttDownload(rawArg));
      } catch (e) { console.warn('Targeted STT cancellation failed:', e); }
      if (confirmed) {
        const isCurrentPiniaSttOwner =
          downloadStore.isDownloading && downloadStore.taskType === 'stt-download' && normalizeValidSttQuantId(downloadStore.currentFilename) === targetId;
        if (isCurrentPiniaSttOwner && (sttOpTokenMap.value[targetId] ?? 0) === capturedToken) {
          downloadStore.finishSttDownload(targetId, false);
        }
        applyConfirmedSttCancelState(getSttLifecycleContext(), targetId, wasPiniaSttTarget || isCurrentPiniaSttOwner, capturedToken);
      }
      return;
    }

    if (isGlobalSttCancelInFlight) return;
    const hasCapturedLlm = Boolean(downloadStore.hasActiveLlmDownload);
    const capturedLlmFilename = downloadStore.activeLlmDownloadFilename, capturedLlmToken = downloadStore.llmOperationToken;
    const { capturedPiniaSttId, capturedSttCandidates, capturedSttTokens } = captureGlobalSttCancelSnapshot(
      getSttLifecycleContext(),
      downloadStore
    );

    isGlobalSttCancelInFlight = true;
    try {
      const tasks: Promise<void>[] = [];
      if (hasCapturedLlm) {
        tasks.push((async () => {
          try {
            const llmConfirmed = await downloadStore.cancelLlmDownload(capturedLlmFilename || undefined, capturedLlmToken);
            if (llmConfirmed && capturedLlmFilename && !downloadState.value[capturedLlmFilename]?.downloaded && !quantErrorMap.value[capturedLlmFilename]) {
              cancelledIds.value.add(capturedLlmFilename); syncQuantSnapshot(capturedLlmFilename, 'llm-gguf');
            }
          } catch (e) { console.warn('Global LLM cancellation failed:', e); }
        })());
      }
      if (typeof api?.cancelSttDownload === 'function') {
        for (const id of capturedSttCandidates) {
          tasks.push((async () => {
            try {
              if (!isIpcCancelConfirmed(await api.cancelSttDownload(id))) return;
              const isCurrentPiniaSttOwner =
                downloadStore.isDownloading && downloadStore.taskType === 'stt-download' && normalizeValidSttQuantId(downloadStore.currentFilename) === id;
              if (isCurrentPiniaSttOwner && (sttOpTokenMap.value[id] ?? 0) === capturedSttTokens[id]) {
                downloadStore.finishSttDownload(id, false);
              }
              applyConfirmedSttCancelState(getSttLifecycleContext(), id, id === capturedPiniaSttId || isCurrentPiniaSttOwner, capturedSttTokens[id]);
            } catch (e) { console.warn('Targeted global STT cancellation failed:', e); }
          })());
        }
      }
      await Promise.all(tasks);
    } finally { isGlobalSttCancelInFlight = false; }
  };

  const downloadQuant = async (type: ModelType, id: string) => {
    if (typeof window === 'undefined' || !window.api) {
      downloadActionError.value = 'Загрузка моделей доступна только в десктопном приложении A.R.C.';
      return;
    }
    downloadActionError.value = null;
    const quant = MODEL_REGISTRY.flatMap((m) => m.quants).find((q) => q.id === id);
    if (quant && getQuantCompatibility(quant.minRamGb, targetMemoryGb.value) === 'INCOMPATIBLE' && !confirmLowRam.value.has(id)) {
      const next = new Set(confirmLowRam.value); next.add(id); confirmLowRam.value = next; return;
    }
    ensureGlobalListeners();
    const api = window.api as any;

    if (type === 'llm-gguf') {
      if (!downloadStore.startLlmDownload(id, quant?.sizeBytes || 0)) return;
      const opToken = downloadStore.llmOperationToken;
      cancelledIds.value.delete(id); delete quantErrorMap.value[id]; syncQuantSnapshot(id, 'llm-gguf');
      try {
        const res = await api.downloadBuiltinModel(id);
        if (downloadStore.llmOperationToken !== opToken) return;
        if (res && res.success === false) {
          if (res.cancelled) { cancelledIds.value.add(id); downloadStore.finishLlmDownload(id, false, undefined, opToken); }
          else {
            const errMsg = res.error || 'Ошибка скачивания GGUF модели';
            quantErrorMap.value[id] = errMsg; downloadStore.updateProgress(0, 0, id, errMsg, opToken); downloadActionError.value = errMsg;
          }
          syncQuantSnapshot(id, 'llm-gguf');
        } else if (res?.success) {
          downloadState.value[id] = { downloaded: true }; downloadStore.finishLlmDownload(id, true, undefined, opToken);
        }
        await checkAllStatuses();
      } catch (e: any) {
        console.error('Download failed:', e);
        if (downloadStore.llmOperationToken !== opToken) return;
        const errMsg = e?.message || 'Ошибка скачивания модели';
        downloadActionError.value = errMsg; quantErrorMap.value[id] = errMsg;
        downloadStore.updateProgress(0, 0, id, errMsg, opToken); syncQuantSnapshot(id, 'llm-gguf');
      }
    } else if (type === 'stt-streaming' || type === 'stt-file') {
      if (isGlobalSttCancelInFlight) return;
      const targetId = normalizeSttQuantId(id), sttToken = ++sttOpCounter;
      sttOpTokenMap.value[targetId] = sttToken; cancelledIds.value.delete(targetId); delete quantErrorMap.value[targetId];
      sttDownloadState.value[targetId] = { downloading: true, percent: 0 }; syncQuantSnapshot(targetId, type);
      try {
        const res = await api.downloadSttModel({ modelId: id, provider: type === 'stt-streaming' ? 'sherpa' : 'whisper' });
        if (sttOpTokenMap.value[targetId] !== sttToken) return;
        if (res?.cancelled) {
          sttOpTokenMap.value[targetId] = 0; verifyingIds.value.delete(targetId); cancelledIds.value.add(targetId);
          sttDownloadState.value[targetId] = { downloading: false, percent: 0 };
          downloadStore.finishSttDownload(targetId, false); syncQuantSnapshot(targetId, type);
        }
      } catch (e: any) {
        console.error('Download failed:', e);
        if (sttOpTokenMap.value[targetId] !== sttToken) return;
        sttOpTokenMap.value[targetId] = 0;
        const errMsg = e?.message || 'Ошибка скачивания модели';
        downloadActionError.value = errMsg; quantErrorMap.value[targetId] = errMsg;
        if (sttDownloadState.value[targetId]) sttDownloadState.value[targetId] = { downloading: false, percent: sttDownloadState.value[targetId].percent, error: errMsg };
        syncQuantSnapshot(targetId, type);
      }
    }
  };

  const initializeSession = async () => {
    ensureGlobalListeners(); await initHardwareSpecs(); await checkAllStatuses();
  };

  return {
    downloadStore, systemRamGb, systemVramGb, useGpuCalc, targetMemoryGb,
    diskCheckStatus, diskCheckError, lastDiskCheckAt, downloadState,
    modelIntegrityMap, quantStateMap, sttDownloadState, ttsVerificationStatus,
    confirmLowRam, downloadActionError, installedQuantsCount, compatibleCount,
    verifyingIds, ensureGlobalListeners, isQuantDownloading, getQuantProgress,
    cancelActiveDownload, checkAllStatuses, downloadQuant, initializeSession
  };
}
