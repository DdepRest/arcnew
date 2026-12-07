import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import {
  isIpcCancelConfirmed,
  normalizeValidSttQuantId
} from '../../../../shared/utils/stt-model-id';

export const useModelDownloadStore = defineStore('modelDownload', () => {
  // Shared telemetry slot state (single owner at a time)
  const isDownloading = ref(false);
  const bytesDone = ref(0);
  const totalBytes = ref(0);
  const currentFilename = ref('');
  const statusText = ref('');
  const errorText = ref('');

  const userDismissed = ref(false);
  const isPausedForVoice = ref(false);
  const isCollapsed = ref(false);
  const taskType = ref<'download' | 'loading' | 'stt-download' | null>(null);
  const loadingModelName = ref('');
  const loadingStageText = ref('');
  const completedMessage = ref('');
  let completedClearTimer: any = null;

  // Independent LLM operation state
  const isLlmDownloading = ref(false);
  const llmDownloadFilename = ref('');
  const llmBytesDone = ref(0);
  const llmTotalBytes = ref(0);
  const llmErrorText = ref('');
  const llmOperationToken = ref(0);
  let llmOperationCounter = 0;
  let llmCompletionTimer: any = null;

  // Independent Loading operation state
  const loadingState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const loadingErrorText = ref('');

  // Fallback Consent modal state
  const isConsentOpen = ref(false);
  const consentModelName = ref('');
  const consentSizeBytes = ref(0);
  const consentReason = ref('');
  const consentTimeoutSeconds = ref(30);
  let consentTimer: any = null;

  const showConsentDialog = (payload: { modelName: string; sizeBytes: number; reason: string; timeoutMs?: number }) => {
    if (isConsentOpen.value) {
      console.log('[ModelDownloadStore] Consent dialog already open, ignoring duplicate request.');
      return;
    }
    consentModelName.value = payload.modelName;
    consentSizeBytes.value = payload.sizeBytes || 0;
    consentReason.value = payload.reason || 'Облачные нейросети недоступны.';
    consentTimeoutSeconds.value = Math.round((payload.timeoutMs || 30000) / 1000);
    isConsentOpen.value = true;

    if (consentTimer) clearInterval(consentTimer);
    consentTimer = setInterval(() => {
      consentTimeoutSeconds.value--;
      if (consentTimeoutSeconds.value <= 0) {
        rejectConsent();
      }
    }, 1000);
  };

  const approveConsent = async () => {
    if (consentTimer) {
      clearInterval(consentTimer);
      consentTimer = null;
    }
    isConsentOpen.value = false;
    try {
      if (window.api && (window.api as any).approveLlmFallback) {
        await (window.api as any).approveLlmFallback();
      }
    } catch (e) {
      console.warn('Failed to approve LLM fallback:', e);
    }
  };

  const rejectConsent = async () => {
    if (consentTimer) {
      clearInterval(consentTimer);
      consentTimer = null;
    }
    isConsentOpen.value = false;
    try {
      if (window.api && (window.api as any).rejectLlmFallback) {
        await (window.api as any).rejectLlmFallback();
      }
    } catch (e) {
      console.warn('Failed to reject LLM fallback:', e);
    }
  };

  // Speed and ETA calculation for the shared telemetry slot
  const lastTime = ref(0);
  const lastBytes = ref(0);
  const downloadSpeedBps = ref(0);
  const speedSampleCount = ref(0);
  const lastExplicitPercent = ref(0);

  const progressPercent = computed(() => {
    if (totalBytes.value <= 0) {
      return Math.min(Math.max(lastExplicitPercent.value, 0), 100).toFixed(1);
    }
    const p = (bytesDone.value / totalBytes.value) * 100;
    return Math.min(Math.max(p, 0), 100).toFixed(1);
  });

  const llmProgressPercent = computed(() => {
    if (llmTotalBytes.value <= 0) {
      if (isDownloading.value && taskType.value === 'download') {
        return progressPercent.value;
      }
      return '0.0';
    }
    const p = (llmBytesDone.value / llmTotalBytes.value) * 100;
    return Math.min(Math.max(p, 0), 100).toFixed(1);
  });

  const downloadSpeedFormatted = computed(() => {
    if (downloadSpeedBps.value <= 0) return '0 B/s';
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    const i = Math.floor(Math.log(downloadSpeedBps.value) / Math.log(k));
    return parseFloat((downloadSpeedBps.value / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  });

  const estimatedTimeFormatted = computed(() => {
    if (speedSampleCount.value < 2 || downloadSpeedBps.value <= 0 || totalBytes.value <= 0) return '--:--';
    const remainingBytes = totalBytes.value - bytesDone.value;
    if (remainingBytes <= 0) return '00:00';

    const secondsRemaining = Math.round(remainingBytes / downloadSpeedBps.value);
    if (!isFinite(secondsRemaining) || secondsRemaining < 0) return '--:--';

    const h = Math.floor(secondsRemaining / 3600);
    const m = Math.floor((secondsRemaining % 3600) / 60);
    const s = secondsRemaining % 60;

    if (h > 0) return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  });

  const resetSlotTelemetry = () => {
    isDownloading.value = false;
    bytesDone.value = 0;
    totalBytes.value = 0;
    lastExplicitPercent.value = 0;
    currentFilename.value = '';
    downloadSpeedBps.value = 0;
    speedSampleCount.value = 0;
    lastTime.value = 0;
    lastBytes.value = 0;
    useUIStore().setHighComputeLoad(false);
  };

  const isSlotFree = (): boolean => {
    return !isDownloading.value && taskType.value === null;
  };

  const isSlotOwnedByLlm = (filename?: string): boolean => {
    if (!isDownloading.value || taskType.value !== 'download') return false;
    if (!currentFilename.value || !currentFilename.value.trim()) return false;
    if (filename !== undefined) return currentFilename.value === filename;
    return true;
  };

  const isSlotOwnedByStt = (normalizedSttId?: string): boolean => {
    if (!isDownloading.value || taskType.value !== 'stt-download') return false;
    const ownerId = normalizeValidSttQuantId(currentFilename.value);
    if (ownerId === null) return false;
    if (normalizedSttId !== undefined) return ownerId === normalizedSttId;
    return true;
  };

  const isSlotOwnedByLoading = (): boolean => {
    return !isDownloading.value && taskType.value === 'loading';
  };

  const promotePendingSlotOwner = (opts?: { preserveMessage?: boolean; preserveErrorText?: boolean }) => {
    if (!isSlotFree()) return;

    if (isLlmDownloading.value && llmDownloadFilename.value) {
      isDownloading.value = true;
      taskType.value = 'download';
      currentFilename.value = llmDownloadFilename.value;
      bytesDone.value = llmBytesDone.value;
      totalBytes.value = llmTotalBytes.value;
      lastExplicitPercent.value =
        llmTotalBytes.value > 0 ? (llmBytesDone.value / llmTotalBytes.value) * 100 : 0;
      lastTime.value = Date.now();
      lastBytes.value = llmBytesDone.value;
      downloadSpeedBps.value = 0;
      speedSampleCount.value = 0;
      statusText.value = isPausedForVoice.value
        ? 'Загрузка приостановлена: Голосовой ввод'
        : `Downloading ${llmDownloadFilename.value}...`;
      if (!opts?.preserveErrorText) errorText.value = '';
      if (!opts?.preserveMessage) completedMessage.value = '';
      useUIStore().setHighComputeLoad(true);
      return;
    }

    if (loadingState.value === 'loading') {
      isDownloading.value = false;
      taskType.value = 'loading';
      currentFilename.value = '';
      bytesDone.value = 0;
      totalBytes.value = 0;
      lastExplicitPercent.value = 0;
      downloadSpeedBps.value = 0;
      speedSampleCount.value = 0;
      if (!opts?.preserveErrorText) errorText.value = '';
      if (!opts?.preserveMessage) completedMessage.value = '';
      useUIStore().setHighComputeLoad(false);
    }
  };

  const recordSpeed = (done: number, total: number) => {
    const now = Date.now();
    bytesDone.value = done;
    totalBytes.value = total;

    if (!isDownloading.value || lastTime.value === 0) {
      lastTime.value = now;
      lastBytes.value = done;
      downloadSpeedBps.value = 0;
      speedSampleCount.value = 0;
      return;
    }

    const timeDiff = now - lastTime.value;
    if (timeDiff >= 400) {
      const bytesDiff = done - lastBytes.value;
      if (bytesDiff > 0) {
        const instantSpeed = (bytesDiff / timeDiff) * 1000;
        downloadSpeedBps.value = downloadSpeedBps.value === 0
          ? instantSpeed
          : Math.round(downloadSpeedBps.value * 0.35 + instantSpeed * 0.65);
        speedSampleCount.value += 1;
        lastTime.value = now;
        lastBytes.value = done;
      } else if (bytesDiff === 0 && timeDiff >= 2500) {
        downloadSpeedBps.value = 0;
      }
    }
  };

  const setPausedForVoice = (paused: boolean) => {
    isPausedForVoice.value = paused;
    if (paused && isDownloading.value) {
      statusText.value = 'Загрузка приостановлена: Голосовой ввод';
      downloadSpeedBps.value = 0;
    } else if (!paused && isDownloading.value && currentFilename.value) {
      statusText.value =
        taskType.value === 'stt-download'
          ? `Загрузка STT: ${currentFilename.value}`
          : `Downloading ${currentFilename.value}...`;
    }
  };

  const startLlmDownload = (filename: string, initialTotalBytes = 0): boolean => {
    const trimmed = typeof filename === 'string' ? filename.trim() : '';
    if (!trimmed) return false;
    if (isLlmDownloading.value || isSlotOwnedByLlm()) return false;

    if (llmCompletionTimer) {
      clearTimeout(llmCompletionTimer);
      llmCompletionTimer = null;
    }

    llmOperationCounter += 1;
    llmOperationToken.value = llmOperationCounter;
    isLlmDownloading.value = true;
    llmDownloadFilename.value = trimmed;
    llmBytesDone.value = 0;
    llmTotalBytes.value = initialTotalBytes > 0 ? initialTotalBytes : 0;
    llmErrorText.value = '';

    updateProgress(0, llmTotalBytes.value, trimmed, undefined, llmOperationToken.value);
    return true;
  };

  const finishLlmDownload = (
    filename?: string,
    preserveMessage = false,
    customCompletedMessage?: string,
    expectedToken?: number
  ): boolean => {
    if (expectedToken !== undefined && llmOperationToken.value !== expectedToken) return false;
    const target = typeof filename === 'string' && filename.trim() ? filename.trim() : undefined;
    const matchesIndependent =
      isLlmDownloading.value && (target === undefined || llmDownloadFilename.value === target);
    const matchesSlot = isSlotOwnedByLlm(target);
    if (!matchesIndependent && !matchesSlot) return false;

    if (llmCompletionTimer) {
      clearTimeout(llmCompletionTimer);
      llmCompletionTimer = null;
    }

    llmOperationToken.value = 0;
    if (matchesIndependent) {
      isLlmDownloading.value = false;
      llmDownloadFilename.value = '';
      llmBytesDone.value = 0;
      llmTotalBytes.value = 0;
      if (!preserveMessage) llmErrorText.value = '';
    }

    if (matchesSlot) {
      if (customCompletedMessage) completedMessage.value = customCompletedMessage;
      resetSlotTelemetry();
      taskType.value = null;
      if (!preserveMessage) {
        userDismissed.value = false;
        errorText.value = '';
      }
      promotePendingSlotOwner({ preserveMessage });
    }

    return true;
  };

  const finishSttDownload = (modelId: string, preserveMessage = false): boolean => {
    const targetId = normalizeValidSttQuantId(modelId);
    if (targetId === null || !isSlotOwnedByStt(targetId)) return false;
    resetSlotTelemetry();
    taskType.value = null;
    if (!preserveMessage) {
      userDismissed.value = false;
      errorText.value = '';
    }
    promotePendingSlotOwner({ preserveMessage });
    return true;
  };

  const updateProgress = (
    done: number,
    total: number,
    filename: string,
    error?: string,
    expectedToken?: number
  ) => {
    const cleanFilename = typeof filename === 'string' ? filename.trim() : '';
    if (!cleanFilename) return;
    if (expectedToken !== undefined && llmOperationToken.value !== expectedToken) return;
    if (isLlmDownloading.value && llmDownloadFilename.value && llmDownloadFilename.value !== cleanFilename) return;
    if (!isLlmDownloading.value && isSlotOwnedByLlm() && currentFilename.value !== cleanFilename) return;

    if (error) {
      if (llmCompletionTimer) {
        clearTimeout(llmCompletionTimer);
        llmCompletionTimer = null;
      }
      llmOperationToken.value = 0;
      isLlmDownloading.value = false;
      llmDownloadFilename.value = '';
      llmBytesDone.value = 0;
      llmTotalBytes.value = 0;
      llmErrorText.value = error;

      if (isSlotOwnedByLlm(cleanFilename)) {
        errorText.value = error;
        statusText.value = `Error: ${error}`;
        resetSlotTelemetry();
        taskType.value = null;
        promotePendingSlotOwner({ preserveErrorText: true });
      } else if (isSlotFree()) {
        errorText.value = error;
        statusText.value = `Error: ${error}`;
      }
      return;
    }

    const safeDone = Number.isFinite(done) && done >= 0 ? done : 0;
    const safeTotal =
      Number.isFinite(total) && total > 0 ? total : llmTotalBytes.value > 0 ? llmTotalBytes.value : 0;

    if (!isLlmDownloading.value) {
      llmOperationCounter += 1;
      llmOperationToken.value = llmOperationCounter;
      isLlmDownloading.value = true;
      llmDownloadFilename.value = cleanFilename;
      llmErrorText.value = '';
    }
    llmBytesDone.value = safeDone;
    llmTotalBytes.value = safeTotal;

    if (isSlotFree()) {
      isDownloading.value = true;
      taskType.value = 'download';
      userDismissed.value = false;
      errorText.value = '';
      completedMessage.value = '';
      useUIStore().setHighComputeLoad(true);
      lastTime.value = Date.now();
      lastBytes.value = safeDone;
      bytesDone.value = safeDone;
      totalBytes.value = safeTotal;
      lastExplicitPercent.value = safeTotal > 0 ? (safeDone / safeTotal) * 100 : 0;
      downloadSpeedBps.value = 0;
      speedSampleCount.value = 0;
      currentFilename.value = cleanFilename;
      statusText.value = `Downloading ${cleanFilename}...`;
    } else if (isSlotOwnedByLlm(cleanFilename)) {
      recordSpeed(safeDone, safeTotal);
      lastExplicitPercent.value = safeTotal > 0 ? (safeDone / safeTotal) * 100 : 0;
      currentFilename.value = cleanFilename;
      statusText.value = `Downloading ${cleanFilename}...`;
    }

    if (safeDone >= safeTotal && safeTotal > 0) {
      const tokenAtSchedule = llmOperationToken.value;
      if (llmCompletionTimer) clearTimeout(llmCompletionTimer);
      llmCompletionTimer = setTimeout(() => {
        llmCompletionTimer = null;
        if (
          !isLlmDownloading.value ||
          llmDownloadFilename.value !== cleanFilename ||
          llmOperationToken.value !== tokenAtSchedule
        ) {
          return;
        }
        finishLlmDownload(
          cleanFilename,
          true,
          `Модель ${cleanFilename || 'нейросети'} успешно скачана`,
          tokenAtSchedule
        );
      }, 1000);
    }
  };

  const checkActiveDownload = async () => {
    try {
      if (window.api && (window.api as any).getActiveModelDownload) {
        const active = await (window.api as any).getActiveModelDownload();
        if (active && active.isDownloading && active.modelName) {
          updateProgress(active.bytesDone, active.totalBytes, active.modelName);
        }
      }
    } catch (e) {
      console.warn('Failed to check active download state:', e);
    }
  };

  const updateLoadingStatus = (data: { modelName: string; status: 'loading' | 'ready' | 'error' }) => {
    if (!data || (data.status !== 'loading' && data.status !== 'ready' && data.status !== 'error')) return;
    const incomingModel = typeof data.modelName === 'string' && data.modelName.trim() ? data.modelName.trim() : '';

    if (data.status === 'loading') {
      loadingState.value = 'loading';
      loadingModelName.value = incomingModel || 'Qwen2.5';
      loadingStageText.value = 'Инициализация весов в RAM/VRAM...';
      loadingErrorText.value = '';
      if (isSlotFree() || isSlotOwnedByLoading()) {
        if (completedClearTimer) clearTimeout(completedClearTimer);
        taskType.value = 'loading';
        userDismissed.value = false;
        errorText.value = '';
        completedMessage.value = '';
      }
      return;
    }

    if (loadingState.value === 'loading' && incomingModel && loadingModelName.value && loadingModelName.value !== incomingModel) {
      return;
    }

    if (data.status === 'ready') {
      const resolvedName = incomingModel || loadingModelName.value || 'нейросети';
      loadingState.value = 'ready';
      loadingStageText.value = 'Готово';
      loadingErrorText.value = '';
      if (isSlotOwnedByLoading()) {
        if (completedClearTimer) clearTimeout(completedClearTimer);
        taskType.value = null;
        completedMessage.value = `Модель ${resolvedName} готова к работе`;
        completedClearTimer = setTimeout(() => {
          completedMessage.value = '';
          if (loadingState.value !== 'loading') {
            loadingModelName.value = '';
            loadingStageText.value = '';
          }
        }, 3500);
        promotePendingSlotOwner({ preserveMessage: true });
      } else {
        loadingModelName.value = '';
        loadingStageText.value = '';
      }
      return;
    }

    if (data.status === 'error') {
      const errMsg = `Ошибка загрузки модели ${incomingModel || loadingModelName.value || ''}`;
      loadingState.value = 'error';
      loadingStageText.value = 'Сбой';
      loadingErrorText.value = errMsg;
      if (isSlotOwnedByLoading()) {
        if (completedClearTimer) clearTimeout(completedClearTimer);
        taskType.value = null;
        errorText.value = errMsg;
        promotePendingSlotOwner({ preserveErrorText: true });
      }
    }
  };

  const updateSttProgress = (data: {
    modelId: string;
    percent: number;
    status: string;
    error?: string;
    bytes_done?: number;
    total_bytes?: number;
  }) => {
    const incomingId = normalizeValidSttQuantId(data?.modelId);
    if (incomingId === null) return;
    const status = data?.status;
    if (status !== 'downloading' && status !== 'verifying' && status !== 'completed' && status !== 'cancelled' && status !== 'error') {
      return;
    }

    // Fail-closed when slot belongs to LLM, loading, or an unrecognized occupied state
    if (taskType.value === 'loading') return;
    if (isDownloading.value && taskType.value !== 'stt-download') return;

    if (isDownloading.value && taskType.value === 'stt-download') {
      const currentOwnerId = normalizeValidSttQuantId(currentFilename.value);
      if (currentOwnerId === null || currentOwnerId !== incomingId) return;

      if (completedClearTimer) clearTimeout(completedClearTimer);

      if (status === 'cancelled' || status === 'verifying') {
        finishSttDownload(incomingId, false);
        return;
      }

      if (status === 'error') {
        errorText.value = data.error || 'Ошибка скачивания голосовой модели';
        resetSlotTelemetry();
        taskType.value = null;
        promotePendingSlotOwner({ preserveErrorText: true });
        return;
      }

      if (status === 'completed') {
        completedMessage.value = `Голосовая модель ${incomingId} готова`;
        finishSttDownload(incomingId, true);
        completedClearTimer = setTimeout(() => {
          completedMessage.value = '';
        }, 3500);
        return;
      }

      lastExplicitPercent.value = typeof data.percent === 'number' ? data.percent : 0;
      const knownTotal = data.total_bytes && data.total_bytes > 0 ? data.total_bytes : totalBytes.value > 0 ? totalBytes.value : 0;
      const done =
        data.bytes_done !== undefined && data.bytes_done >= 0
          ? data.bytes_done
          : knownTotal > 0
            ? Math.round((lastExplicitPercent.value / 100) * knownTotal)
            : bytesDone.value;

      recordSpeed(done, knownTotal);
      currentFilename.value = incomingId;
      statusText.value = `Загрузка STT: ${incomingId}`;
      return;
    }

    if (!isSlotFree() || status !== 'downloading') return;

    if (completedClearTimer) clearTimeout(completedClearTimer);
    lastExplicitPercent.value = typeof data.percent === 'number' ? data.percent : 0;
    const knownTotal = data.total_bytes && data.total_bytes > 0 ? data.total_bytes : 0;
    const done =
      data.bytes_done !== undefined && data.bytes_done >= 0
        ? data.bytes_done
        : knownTotal > 0
          ? Math.round((lastExplicitPercent.value / 100) * knownTotal)
          : 0;

    isDownloading.value = true;
    taskType.value = 'stt-download';
    userDismissed.value = false;
    errorText.value = '';
    completedMessage.value = '';
    useUIStore().setHighComputeLoad(true);
    lastTime.value = Date.now();
    lastBytes.value = done;
    bytesDone.value = done;
    totalBytes.value = knownTotal;
    downloadSpeedBps.value = 0;
    speedSampleCount.value = 0;
    currentFilename.value = incomingId;
    statusText.value = `Загрузка STT: ${incomingId}`;
  };

  const closeOverlay = () => { userDismissed.value = true; };
  const toggleCollapse = () => { isCollapsed.value = !isCollapsed.value; };
  const expand = () => { isCollapsed.value = false; userDismissed.value = false; };
  const collapse = () => { isCollapsed.value = true; };

  const cancelLlmDownload = async (
    expectedFilename?: string,
    expectedToken?: number
  ): Promise<boolean> => {
    const hasIndependentLlm = isLlmDownloading.value && Boolean(llmDownloadFilename.value);
    const hasSlotLlm = isSlotOwnedByLlm();
    if (!hasIndependentLlm && !hasSlotLlm) return false;

    const activeFilename = hasIndependentLlm ? llmDownloadFilename.value : currentFilename.value;
    if (expectedFilename !== undefined && expectedFilename.trim() !== activeFilename) return false;
    if (expectedToken !== undefined && llmOperationToken.value !== expectedToken) return false;

    const api = (typeof window !== 'undefined' ? window.api : undefined) as any;
    if (typeof api?.cancelBuiltinModelDownload !== 'function') return false;

    const tokenBefore = llmOperationToken.value;
    try {
      const res = await api.cancelBuiltinModelDownload();
      if (!isIpcCancelConfirmed(res)) return false;
    } catch (e) {
      console.warn('Failed to cancel LLM download via IPC:', e);
      return false;
    }

    if (expectedToken !== undefined && llmOperationToken.value !== expectedToken) return false;
    const stillMatchesIndependent =
      isLlmDownloading.value &&
      llmDownloadFilename.value === activeFilename &&
      llmOperationToken.value === tokenBefore;
    const stillMatchesSlot = isSlotOwnedByLlm(activeFilename) && llmOperationToken.value === tokenBefore;
    if (!stillMatchesIndependent && !stillMatchesSlot) return false;

    return finishLlmDownload(activeFilename, false, undefined, tokenBefore);
  };

  const cancelDownload = async (modelId?: string): Promise<boolean> => {
    const api = (typeof window !== 'undefined' ? window.api : undefined) as any;

    if (modelId !== undefined) {
      const targetId = normalizeValidSttQuantId(modelId);
      if (targetId === null || !isSlotOwnedByStt(targetId) || typeof api?.cancelSttDownload !== 'function') {
        return false;
      }
      try {
        const res = await api.cancelSttDownload(modelId.trim());
        if (!isIpcCancelConfirmed(res)) return false;
      } catch (e) {
        console.warn('Failed to cancel targeted STT download via IPC:', e);
        return false;
      }
      if (isSlotOwnedByStt(targetId)) {
        finishSttDownload(targetId, false);
      }
      return true;
    }

    if (!isDownloading.value) return false;

    if (taskType.value === 'download') {
      if (!currentFilename.value || !currentFilename.value.trim()) return false;
      return cancelLlmDownload(currentFilename.value, llmOperationToken.value);
    }

    if (taskType.value === 'stt-download') {
      const ownerId = normalizeValidSttQuantId(currentFilename.value);
      const rawFilename = currentFilename.value.trim();
      if (ownerId === null || typeof api?.cancelSttDownload !== 'function') return false;
      try {
        const res = await api.cancelSttDownload(rawFilename);
        if (!isIpcCancelConfirmed(res)) return false;
      } catch (e) {
        console.warn('Failed to cancel STT slot download via IPC:', e);
        return false;
      }
      if (isSlotOwnedByStt(ownerId)) {
        finishSttDownload(ownerId, false);
      }
      return true;
    }

    return false;
  };

  const clearDisplayedError = () => {
    errorText.value = '';
    if (!isDownloading.value && taskType.value === null && statusText.value.startsWith('Error:')) {
      statusText.value = '';
    }
  };

  const finishDownload = (preserveMessage = false) => {
    if (llmCompletionTimer) {
      clearTimeout(llmCompletionTimer);
      llmCompletionTimer = null;
    }
    llmOperationToken.value = 0;
    isLlmDownloading.value = false;
    llmDownloadFilename.value = '';
    llmBytesDone.value = 0;
    llmTotalBytes.value = 0;
    resetSlotTelemetry();
    if (!preserveMessage) {
      userDismissed.value = false;
      errorText.value = '';
      llmErrorText.value = '';
      taskType.value = null;
      loadingState.value = 'idle';
      loadingModelName.value = '';
      loadingStageText.value = '';
      loadingErrorText.value = '';
    } else {
      taskType.value = null;
    }
  };

  const hasActiveLlmDownload = computed(() => isLlmDownloading.value || (isDownloading.value && taskType.value === 'download'));
  const activeLlmDownloadFilename = computed(() => {
    if (isLlmDownloading.value) return llmDownloadFilename.value;
    if (isDownloading.value && taskType.value === 'download') return currentFilename.value;
    return '';
  });

  const hasActiveNotification = computed(() => {
    if (userDismissed.value) return false;
    return isDownloading.value || taskType.value === 'loading' || !!completedMessage.value || !!errorText.value || isHfCooldown.value;
  });

  const hfCooldownSeconds = ref(0);
  const isHfCooldown = computed(() => hfCooldownSeconds.value > 0);

  if (typeof window !== 'undefined' && (window as any).api?.onHfCooldownTick) {
    (window as any).api.onHfCooldownTick((data: { remainingSeconds: number }) => {
      hfCooldownSeconds.value = data.remainingSeconds;
    });
  }

  const resetHfCooldown = async () => {
    hfCooldownSeconds.value = 0;
    try {
      if (window.api && (window.api as any).resetHfCooldown) await (window.api as any).resetHfCooldown();
    } catch (e) {
      console.warn('Failed to reset HF cooldown:', e);
    }
  };

  const displayTitle = computed(() => {
    if (completedMessage.value) return completedMessage.value;
    if (isHfCooldown.value) return `HuggingFace 429: ожидание ${hfCooldownSeconds.value}с`;
    if (taskType.value === 'loading') return `Инициализация ${loadingModelName.value || 'нейросети'}`;
    if (taskType.value === 'stt-download') return `Загрузка модели речи ${currentFilename.value}`;
    if (currentFilename.value) return `Загрузка ${currentFilename.value}`;
    return 'Загрузка модели';
  });

  return {
    isDownloading, userDismissed, isCollapsed, taskType, loadingModelName, loadingStageText,
    loadingState, loadingErrorText, completedMessage, hasActiveNotification, displayTitle,
    hfCooldownSeconds, isHfCooldown, resetHfCooldown, bytesDone, totalBytes, currentFilename,
    statusText, errorText, progressPercent, downloadSpeedFormatted, estimatedTimeFormatted,
    isPausedForVoice, isLlmDownloading, llmDownloadFilename, llmBytesDone, llmTotalBytes,
    llmErrorText, llmOperationToken, llmProgressPercent, hasActiveLlmDownload, activeLlmDownloadFilename,
    isConsentOpen, consentModelName, consentSizeBytes, consentReason, consentTimeoutSeconds,
    showConsentDialog, approveConsent, rejectConsent, checkActiveDownload, setPausedForVoice,
    startLlmDownload, finishLlmDownload, finishSttDownload, cancelLlmDownload, updateProgress,
    updateLoadingStatus, updateSttProgress, toggleCollapse, expand, collapse, closeOverlay,
    clearDisplayedError, cancelDownload, finishDownload
  };
});
