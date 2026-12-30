import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import {
  type TranscriptSegment, type ModelItem, type TranscriptionProcessStep, type MultimodalConfigStatus, type LocalModelStatus,
  createInitialTranscriptionModels, getTranscriptionDeviceInfo, resolveDefaultDeviceFromGpuName, parseMultimodalConfigResponse,
  computeTranscriptionTimeEstimate, computeInitialRemainingSeconds, getTranscriptionProcessStepText, createInitialLocalModelStatusMap,
  formatBytes, formatTime, countTranscriptWords, filterTranscriptSegments, finalizePendingLocalModels,
  parseTimelineFromText, mapWhisperChunksToSegments, deduplicateStreamingChunks, buildTranscriptTxtContent, applyLocalModelCheckResult, applyLocalModelCheckError
} from '../logic/transcription-pure.helper';
import {
  prepareLocalAudioSamples, fileToBase64, inferAudioMimeType, triggerTextFileDownload,
  executeChunkedWhisperTranscription, appendBoundedDebugLog, isSupportedMediaFile
} from '../logic/transcription-io.helper';

export type LocalAttemptPhase =
  | 'idle' | 'preparing_model' | 'decoding_audio' | 'uploading_chunks'
  | 'local_inference' | 'gemini_upload' | 'gemini_request';

export function useTranscription() {
  const selectedFile = ref<File | null>(null);
  const fileInput = ref<HTMLInputElement | null>(null);
  const dragOver = ref(false);
  const audioUrl = ref<string>('');
  const audioDuration = ref<number>(0);
  const cloudGeminiModelId = ref<string>('gemini-2.5-flash');
  const hasGeminiKey = ref<boolean>(true);
  const multimodalConfigStatus = ref<MultimodalConfigStatus>('checking');
  const selectedModelId = ref<string>(cloudGeminiModelId.value);
  const errorMessage = ref<string>('');
  const selectedDevice = ref<string>('cpu');
  const gpuName = ref<string>('ОБНАРУЖЕНИЕ...');
  const gpuWarningActive = ref<boolean>(false);
  const gpuWarningMessage = ref<string>('');
  const isProcessing = ref(false);
  const isStarting = ref(false);
  const processStep = ref<TranscriptionProcessStep>('idle');
  const elapsedTimer = ref<number>(0);
  const remainingTimer = ref<number>(0);
  let timerInterval: ReturnType<typeof setInterval> | null = null;
  const showDebug = ref<boolean>(false);
  const debugLogs = ref<string[]>([]);
  const logToDebug = (level: string, ...args: any[]) => appendBoundedDebugLog(debugLogs.value, level, args);

  const setDevice = (device: string) => {
    selectedDevice.value = device;
    gpuWarningActive.value = false;
    logToDebug('LOG', `[TranscriptionView] Переключен ускоритель инференса: ${device.toUpperCase()}`);
  };

  const modelDownloadedMap = ref<Record<string, boolean>>({
    'gemini-2.5-flash': true, 'Xenova/whisper-tiny': false, 'Xenova/whisper-base': false, 'Xenova/whisper-small': false
  });
  const isDownloading = ref(false);
  const activeDownloadModelId = ref<string>('');
  const activeDownloadFile = ref<string>('');
  const downloadPercentage = ref<number>(0);
  const audioElement = ref<HTMLAudioElement | null>(null);
  const playerCurrentTime = ref<number>(0);
  const playerDuration = ref<number>(0);
  const transcriptText = ref<string>('');
  const transcriptSegments = ref<TranscriptSegment[]>([]);
  const transcriptSearch = ref<string>('');
  const models: ModelItem[] = createInitialTranscriptionModels(cloudGeminiModelId.value);
  const localModelStatusMap = ref<Record<string, LocalModelStatus>>(createInitialLocalModelStatusMap(models));

  let isMounted = true;
  let activeAttemptId = 0;
  let attemptLockHeld = false;
  let localPhase: LocalAttemptPhase = 'idle';
  let pendingCancelSettlement: Promise<unknown> | null = null;
  const isAttemptActive = (attemptId: number): boolean => isMounted && attemptLockHeld && activeAttemptId === attemptId;

  const isCloudSelected = computed(() =>
    selectedModelId.value === cloudGeminiModelId.value || Boolean(models.find((m) => m.id === selectedModelId.value)?.isCloud)
  );
  const timeEstimate = computed(() => computeTranscriptionTimeEstimate({
    hasFile: Boolean(selectedFile.value), audioDurationSec: audioDuration.value,
    isCloudSelected: isCloudSelected.value, selectedDevice: selectedDevice.value, selectedModelId: selectedModelId.value
  }));
  const deviceInfo = computed(() => getTranscriptionDeviceInfo(selectedDevice.value, gpuName.value));
  const audioDurationFormatted = computed(() => formatTime(audioDuration.value));
  const wordCount = computed(() => countTranscriptWords(transcriptText.value));
  const processStepText = computed(() => getTranscriptionProcessStepText(processStep.value));
  const elapsedTimerFormatted = computed(() => formatTime(elapsedTimer.value));
  const remainingTimerFormatted = computed(() => formatTime(Math.max(0, remainingTimer.value)));
  const filteredSegments = computed(() => filterTranscriptSegments(transcriptSegments.value, transcriptSearch.value));

  const revokeCurrentAudioUrl = () => {
    if (audioUrl.value) { try { URL.revokeObjectURL(audioUrl.value); } catch {} audioUrl.value = ''; }
  };

  watch(selectedFile, (newFile) => {
    revokeCurrentAudioUrl();
    if (newFile) {
      const nextUrl = URL.createObjectURL(newFile);
      audioUrl.value = nextUrl;
      const audioObj = new Audio(nextUrl);
      audioObj.onloadedmetadata = () => {
        if (isMounted && audioUrl.value === nextUrl) audioDuration.value = audioObj.duration;
      };
    } else {
      audioDuration.value = 0;
    }
  });

  let chunkBuffer: any[] = [];
  let flushTimeout: ReturnType<typeof setTimeout> | null = null;
  const clearBufferedChunks = () => {
    chunkBuffer = [];
    if (flushTimeout) { clearTimeout(flushTimeout); flushTimeout = null; }
  };
  const flushChunks = () => {
    if (!isMounted || localPhase !== 'local_inference') { clearBufferedChunks(); return; }
    transcriptSegments.value = deduplicateStreamingChunks(transcriptSegments.value, chunkBuffer);
    clearBufferedChunks();
  };
  const stopElapsedTimer = () => { if (timerInterval) { clearInterval(timerInterval); timerInterval = null; } };

  const downloadLocalModel = async (modelId: string) => {
    if (modelId === cloudGeminiModelId.value || modelDownloadedMap.value[modelId] || isDownloading.value) return;
    try {
      isDownloading.value = true;
      activeDownloadModelId.value = modelId;
      downloadPercentage.value = 0;
      errorMessage.value = '';
      logToDebug('LOG', `[TranscriptionView] Immediate model download requested for ${modelId}`);
      const response = await window.api.transcriptionDownloadModel(modelId);
      if (!isMounted) return;
      if (!response.success) throw new Error(response.error || 'Не удалось скачать файлы локальной нейросети.');
      modelDownloadedMap.value[modelId] = true; localModelStatusMap.value[modelId] = 'downloaded';
    } catch (err: any) {
      if (isMounted) errorMessage.value = `Ошибка загрузки модели: ${err.message || err}`;
    } finally {
      if (isMounted) isDownloading.value = false;
    }
  };

  const selectModel = async (model: ModelItem) => {
    selectedModelId.value = model.id;
    if (!model.isCloud && !modelDownloadedMap.value[model.id]) await downloadLocalModel(model.id);
  };

  const checkAllModelsDownloaded = async () => {
    try {
      if (!window.api?.transcriptionCheckModel) return;
      for (const model of models) {
        if (!isMounted) return;
        if (model.isCloud) { modelDownloadedMap.value[model.id] = true; continue; }
        try {
          const res = applyLocalModelCheckResult(localModelStatusMap.value, modelDownloadedMap.value, model.id, await window.api.transcriptionCheckModel(model.id));
          if (isMounted) { localModelStatusMap.value = res.statusMap; modelDownloadedMap.value = res.downloadedMap; }
        } catch (err) {
          if (isMounted) { const errRes = applyLocalModelCheckError(localModelStatusMap.value, modelDownloadedMap.value, model.id); localModelStatusMap.value = errRes.statusMap; modelDownloadedMap.value = errRes.downloadedMap; logToDebug('WARN', `[TranscriptionView] Failed to check model ${model.id}:`, err); }
        }
      }
    } finally { if (isMounted) { const fin = finalizePendingLocalModels(localModelStatusMap.value, modelDownloadedMap.value, models); localModelStatusMap.value = fin.statusMap; modelDownloadedMap.value = fin.downloadedMap; } }
  };

  const isPlayingSegment = (seg: TranscriptSegment) =>
    playerCurrentTime.value >= seg.startSec && playerCurrentTime.value <= seg.endSec;
  const seekPlayerTo = (seconds: number) => {
    if (audioElement.value) { audioElement.value.currentTime = seconds; audioElement.value.play().catch(() => {}); }
  };
  const onPlayerTimeUpdate = () => { if (audioElement.value) playerCurrentTime.value = audioElement.value.currentTime; };
  const onPlayerLoadedMetadata = () => { if (audioElement.value) playerDuration.value = audioElement.value.duration; };

  const handleDrop = (e: DragEvent) => {
    dragOver.value = false;
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (isSupportedMediaFile(file)) { selectedFile.value = file; errorMessage.value = ''; }
      else errorMessage.value = 'Пожалуйста, загружайте только файлы аудио или видео.';
    }
  };

  const handleFileSelected = (e: Event) => {
    const target = e.target as HTMLInputElement;
    if (target.files && target.files.length > 0) { selectedFile.value = target.files[0]; errorMessage.value = ''; }
  };

  const clearFile = () => {
    selectedFile.value = null; errorMessage.value = ''; transcriptText.value = ''; transcriptSegments.value = [];
    playerCurrentTime.value = 0; playerDuration.value = 0;
    if (fileInput.value) fileInput.value.value = '';
  };

  const downloadAsTxt = () => {
    if (!transcriptSegments.value.length) return;
    const content = buildTranscriptTxtContent({
      fileName: selectedFile.value?.name || 'AUDIO', modelId: selectedModelId.value,
      createdAtFormatted: new Date().toLocaleString(), durationFormatted: audioDurationFormatted.value,
      segments: transcriptSegments.value
    });
    triggerTextFileDownload(content, selectedFile.value?.name);
  };

  const cancelActiveTranscription = async () => {
    const phaseAtCancel = localPhase;
    activeAttemptId++;
    localPhase = 'idle';
    clearBufferedChunks();
    stopElapsedTimer();
    try {
      logToDebug('LOG', '[TranscriptionView] User requested cancellation of active transcription.');
      if (phaseAtCancel === 'local_inference' && window.api?.transcriptionCancel) {
        pendingCancelSettlement = window.api.transcriptionCancel();
        await pendingCancelSettlement;
      }
    } catch (err) {
      logToDebug('WARN', '[TranscriptionView] Cancel call error:', err);
    } finally {
      pendingCancelSettlement = null;
      if (isMounted && !attemptLockHeld) {
        isProcessing.value = false; isStarting.value = false; processStep.value = 'idle';
      }
    }
  };

  const startTranscription = async () => {
    if (!selectedFile.value || attemptLockHeld || isStarting.value || isProcessing.value) return;
    const fileSnapshot = selectedFile.value;
    const modelIdSnapshot = selectedModelId.value;
    const deviceSnapshot = selectedDevice.value;
    const isCloudSnapshot = isCloudSelected.value;

    errorMessage.value = ''; gpuWarningActive.value = false; gpuWarningMessage.value = '';
    transcriptText.value = ''; transcriptSegments.value = [];
    clearBufferedChunks();

    if (isCloudSnapshot && !hasGeminiKey.value) {
      errorMessage.value = 'Ошибка: Ключ Gemini API не настроен. Укажите ключ в настройках A.R.C.';
      return;
    }

    attemptLockHeld = true; isStarting.value = true; isProcessing.value = true;
    const attemptId = ++activeAttemptId;

    try {
      if (!isCloudSnapshot && !modelDownloadedMap.value[modelIdSnapshot]) {
        localPhase = 'preparing_model';
        try {
          isDownloading.value = true; activeDownloadModelId.value = modelIdSnapshot; downloadPercentage.value = 0;
          logToDebug('LOG', `[TranscriptionView] Local model download requested for ${modelIdSnapshot}`);
          const response = await window.api.transcriptionDownloadModel(modelIdSnapshot, deviceSnapshot);
          if (!isAttemptActive(attemptId)) return;
          if (!response.success) throw new Error(response.error || 'Не удалось скачать файлы локальной нейросети.');
          modelDownloadedMap.value[modelIdSnapshot] = true; localModelStatusMap.value[modelIdSnapshot] = 'downloaded';
        } catch (err: any) {
          if (isAttemptActive(attemptId)) errorMessage.value = `Ошибка загрузки модели: ${err.message || err}`;
          return;
        } finally {
          if (isMounted) isDownloading.value = false;
        }
      }

      if (!isAttemptActive(attemptId)) return;
      processStep.value = 'decoding'; elapsedTimer.value = 0;
      await new Promise((r) => setTimeout(r, 50));
      if (!isAttemptActive(attemptId)) return;

      remainingTimer.value = computeInitialRemainingSeconds(modelIdSnapshot, audioDuration.value);
      stopElapsedTimer();
      timerInterval = setInterval(() => {
        if (!isAttemptActive(attemptId)) return;
        elapsedTimer.value++;
        remainingTimer.value = Math.max(0, remainingTimer.value - 1);
      }, 1000);

      if (isCloudSnapshot) {
        localPhase = 'gemini_upload'; processStep.value = 'uploading';
        const base64Data = await fileToBase64(fileSnapshot);
        if (!isAttemptActive(attemptId)) return;
        const mimeType = inferAudioMimeType(fileSnapshot);
        localPhase = 'gemini_request'; processStep.value = 'transcribing';
        const response = await window.api.transcriptionTranscribeGemini(base64Data, mimeType);
        if (!isAttemptActive(attemptId)) return;
        if (!response.success) throw new Error(response.error || 'Ошибка в процессе работы облака Gemini.');
        transcriptText.value = response.text || '';
        transcriptSegments.value = parseTimelineFromText(response.text || '', audioDuration.value);
      } else {
        localPhase = 'decoding_audio'; processStep.value = 'decoding';
        const samples = await prepareLocalAudioSamples(fileSnapshot);
        if (!isAttemptActive(attemptId)) return;
        processStep.value = 'transcribing';
        clearBufferedChunks();

        const response = await executeChunkedWhisperTranscription({
          samples, modelId: modelIdSnapshot, device: deviceSnapshot,
          transport: {
            sendAudioChunk: (sessionId, chunk, offset, totalSize) =>
              window.api.transcriptionSendAudioChunk(sessionId, chunk as any, offset, totalSize),
            transcribeWhisperChunked: (modelName, sessionId, dev) =>
              window.api.transcriptionTranscribeWhisperChunked(modelName, sessionId, dev)
          },
          shouldAbort: () => !isAttemptActive(attemptId),
          onPhaseChange: (phase) => { if (isAttemptActive(attemptId)) localPhase = phase; },
          onGpuFallback: (errMsg) => {
            if (isAttemptActive(attemptId)) { gpuWarningActive.value = true; gpuWarningMessage.value = errMsg; }
          },
          onLog: (level, msg, detail) => {
            if (detail !== undefined) logToDebug(level, msg, detail); else logToDebug(level, msg);
          }
        });

        if (!isAttemptActive(attemptId) || response.cancelled) return;
        if (!response.success) throw new Error(response.error || 'Внутренняя ошибка при инференсе Whisper.');
        const result = response.result || {};
        transcriptText.value = result.text || '';
        if (result.chunks && Array.isArray(result.chunks)) {
          transcriptSegments.value = mapWhisperChunksToSegments(result.chunks);
        }
      }
    } catch (err: any) {
      if (isAttemptActive(attemptId)) {
        logToDebug('ERR', '[TranscriptionView] Transcription failed:', err);
        errorMessage.value = err.message || err;
      }
    } finally {
      if (pendingCancelSettlement) await pendingCancelSettlement.catch(() => {});
      localPhase = 'idle'; attemptLockHeld = false;
      stopElapsedTimer(); clearBufferedChunks();
      if (isMounted) { isStarting.value = false; isProcessing.value = false; processStep.value = 'idle'; }
    }
  };

  let removeDownloadListener: (() => void) | null = null;
  let removeChunkListener: (() => void) | null = null;
  const detectGpu = async () => {
    try {
      if (window.api?.getSystemInfo) {
        const info: unknown = await window.api.getSystemInfo();
        if (!isMounted) return;
        const legacyGpu = typeof info === 'object' && info !== null && 'gpu' in info && typeof info.gpu === 'string' ? info.gpu : undefined;
        const resolved = resolveDefaultDeviceFromGpuName(legacyGpu);
        gpuName.value = resolved.gpuName; selectedDevice.value = resolved.device;
      }
    } catch (err) {
      if (!isMounted) return;
      logToDebug('WARN', 'Failed to detect GPU:', err);
      gpuName.value = 'ЛОКАЛЬНЫЙ ЦП (CPU)'; selectedDevice.value = 'cpu';
    }
  };
  const syncMultimodalModel = async () => {
    try {
      if (!window.api?.getMultimodalModel) { multimodalConfigStatus.value = 'unknown'; return; }
      const info = await window.api.getMultimodalModel();
      if (!isMounted) return;
      const parsed = parseMultimodalConfigResponse(info);
      if (parsed.status === 'unknown') { multimodalConfigStatus.value = 'unknown'; return; }
      const prevCloudId = cloudGeminiModelId.value;
      cloudGeminiModelId.value = parsed.model; hasGeminiKey.value = parsed.hasKey;
      multimodalConfigStatus.value = parsed.status; modelDownloadedMap.value[parsed.model] = true;
      const cloudEntry = models.find((m) => m.isCloud);
      if (cloudEntry) { cloudEntry.id = parsed.model; cloudEntry.name = `${parsed.model} (Cloud)`; }
      if (selectedModelId.value === prevCloudId) selectedModelId.value = parsed.model;
    } catch (err) { if (isMounted) { multimodalConfigStatus.value = 'unknown'; logToDebug('WARN', '[TranscriptionView] Failed to sync multimodal model:', err); } }
  };
  onMounted(async () => {
    isMounted = true;
    if (window.api?.onTranscriptionDownloadProgress) {
      removeDownloadListener = window.api.onTranscriptionDownloadProgress((data: any) => {
        if (!isMounted || !data || data.modelName !== activeDownloadModelId.value) return;
        if (data.total_bytes > 0) downloadPercentage.value = Math.round((data.bytes_done / data.total_bytes) * 100);
        if (data.filename) activeDownloadFile.value = data.filename;
      });
    }
    if (window.api?.onTranscriptionChunk) {
      removeChunkListener = window.api.onTranscriptionChunk((chunk: any) => {
        if (!isMounted || localPhase !== 'local_inference' || !chunk) return;
        chunkBuffer.push(chunk);
        if (!flushTimeout) flushTimeout = setTimeout(flushChunks, 200);
      });
    }
    await syncMultimodalModel();
    if (!isMounted) return;
    await checkAllModelsDownloaded();
    if (!isMounted) return;
    await detectGpu();
  });
  onUnmounted(() => {
    const phaseAtUnmount = localPhase;
    isMounted = false; activeAttemptId++; localPhase = 'idle';
    if (phaseAtUnmount === 'local_inference' && window.api?.transcriptionCancel) void window.api.transcriptionCancel().catch(() => {});
    if (removeDownloadListener) { removeDownloadListener(); removeDownloadListener = null; }
    if (removeChunkListener) { removeChunkListener(); removeChunkListener = null; }
    clearBufferedChunks(); stopElapsedTimer(); revokeCurrentAudioUrl();
  });
  return {
    selectedFile, fileInput, dragOver, audioUrl, audioDuration, selectedModelId, errorMessage,
    selectedDevice, setDevice, deviceInfo, gpuName, gpuWarningActive, gpuWarningMessage,
    isProcessing, processStep, elapsedTimer, remainingTimer, showDebug, debugLogs,
    modelDownloadedMap, localModelStatusMap, multimodalConfigStatus, isDownloading, activeDownloadModelId, activeDownloadFile, downloadPercentage,
    audioElement, playerCurrentTime, playerDuration, transcriptText, transcriptSegments, transcriptSearch,
    models, isCloudSelected, timeEstimate, audioDurationFormatted, wordCount, processStepText,
    filteredSegments, elapsedTimerFormatted, remainingTimerFormatted,
    handleDrop, handleFileSelected, clearFile, selectModel, downloadLocalModel,
    startTranscription, cancelActiveTranscription, downloadAsTxt,
    isPlayingSegment, seekPlayerTo, onPlayerTimeUpdate, onPlayerLoadedMetadata, formatBytes, formatTime
  };
}
