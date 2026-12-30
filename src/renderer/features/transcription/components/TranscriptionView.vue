<template>
  <div class="w-full h-full bg-[var(--arc-frame)] text-[var(--arc-text-primary)] flex flex-col overflow-hidden select-none font-sans">
    <!-- Header -->
    <WorkspaceHeader
      title="Анализ медиа и транскрибация"
      subtitle="Распознавание речи, временная шкала и экспорт"
      :icon="FileAudio"
      exit-test-id="transcription-exit-to-core"
    >
      <template #actions>
        <div
          class="flex items-center gap-1.5 px-2.5 sm:px-3 min-h-[28px] rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-secondary)] max-w-full min-w-0"
          title="Аппаратный ускоритель инференса"
        >
          <Cpu class="w-3.5 h-3.5 shrink-0" :class="selectedDevice !== 'cpu' ? 'text-[var(--status-ok)]' : 'text-[var(--arc-text-secondary)]'" />
          <span class="truncate">УСКОРИТЕЛЬ: <strong :class="selectedDevice !== 'cpu' ? 'text-[var(--status-ok)]' : 'text-[var(--arc-text-primary)]'">{{ gpuName }}</strong></span>
        </div>

        <WorkspaceStatusPill
          :label="coreStatus.label"
          :tone="coreStatus.tone"
          :pulse="coreStatus.pulse"
          test-id="transcription-core-status"
        />
      </template>
    </WorkspaceHeader>

    <!-- Main Workspace -->
    <div class="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
      <TranscriptionSourcePanel
        :selected-file="selectedFile"
        :drag-over="dragOver"
        :audio-url="audioUrl"
        :audio-duration-formatted="audioDurationFormatted"
        :player-current-time="playerCurrentTime"
        :player-duration="playerDuration"
        :models="models"
        :selected-model-id="selectedModelId"
        :model-downloaded-map="modelDownloadedMap"
        :is-downloading="isDownloading"
        :download-percentage="downloadPercentage"
        :active-download-file="activeDownloadFile"
        :is-cloud-selected="isCloudSelected"
        :selected-device="selectedDevice"
        :device-info="deviceInfo"
        :gpu-warning-active="gpuWarningActive"
        :gpu-warning-message="gpuWarningMessage"
        :time-estimate="timeEstimate"
        :is-processing="isProcessing"
        :process-step-text="processStepText"
        :show-debug="showDebug"
        :debug-logs="debugLogs"
        :format-bytes="formatBytes"
        :format-time="formatTime"
        @update:drag-over="dragOver = $event"
        @drop-file="handleDrop"
        @select-file="handleFileSelected"
        @clear-file="clearFile"
        @select-model="selectModel"
        @download-model="downloadLocalModel"
        @set-device="setDevice"
        @start="startTranscription"
        @toggle-debug="showDebug = !showDebug"
        @player-time-update="onPlayerTimeUpdate"
        @player-loaded-metadata="onPlayerLoadedMetadata"
        @bind-audio-element="audioElement = $event"
        @bind-file-input="fileInput = $event"
      />

      <TranscriptionTimelinePanel
        :segments-count="transcriptSegments.length"
        :filtered-segments="filteredSegments"
        :transcript-search="transcriptSearch"
        :transcript-text="transcriptText"
        :word-count="wordCount"
        :is-processing="isProcessing"
        :process-step="processStep"
        :process-step-text="processStepText"
        :elapsed-timer-formatted="elapsedTimerFormatted"
        :remaining-timer="remainingTimer"
        :remaining-timer-formatted="remainingTimerFormatted"
        :error-message="errorMessage"
        :is-playing-segment="isPlayingSegment"
        @update:transcript-search="transcriptSearch = $event"
        @download-txt="downloadAsTxt"
        @cancel="cancelActiveTranscription"
        @seek="seekPlayerTo"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { FileAudio, Cpu } from 'lucide-vue-next';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader.vue';
import WorkspaceStatusPill from '../../../components/workspace/WorkspaceStatusPill.vue';
import { useTranscription } from '../composables/useTranscription';
import { resolveTranscriptionReadinessStatus } from '../logic/transcription-pure.helper';
import TranscriptionSourcePanel from './TranscriptionSourcePanel.vue';
import TranscriptionTimelinePanel from './TranscriptionTimelinePanel.vue';

const {
  selectedFile,
  fileInput,
  dragOver,
  audioUrl,
  selectedModelId,
  errorMessage,
  selectedDevice,
  setDevice,
  deviceInfo,
  gpuName,
  gpuWarningActive,
  gpuWarningMessage,
  isProcessing,
  processStep,
  remainingTimer,
  showDebug,
  debugLogs,
  modelDownloadedMap,
  localModelStatusMap,
  multimodalConfigStatus,
  isDownloading,
  activeDownloadFile,
  downloadPercentage,
  audioElement,
  playerCurrentTime,
  playerDuration,
  transcriptText,
  transcriptSegments,
  transcriptSearch,
  models,
  isCloudSelected,
  timeEstimate,
  audioDurationFormatted,
  wordCount,
  processStepText,
  filteredSegments,
  elapsedTimerFormatted,
  remainingTimerFormatted,
  handleDrop,
  handleFileSelected,
  clearFile,
  selectModel,
  downloadLocalModel,
  startTranscription,
  cancelActiveTranscription,
  downloadAsTxt,
  isPlayingSegment,
  seekPlayerTo,
  onPlayerTimeUpdate,
  onPlayerLoadedMetadata,
  formatBytes,
  formatTime
} = useTranscription();

const coreStatus = computed(() => resolveTranscriptionReadinessStatus({
  isProcessing: isProcessing.value,
  isDownloading: isDownloading.value,
  isCloudSelected: isCloudSelected.value,
  localModelStatus: localModelStatusMap.value[selectedModelId.value] ?? 'unknown',
  multimodalConfigStatus: multimodalConfigStatus.value
}));
</script>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: rgba(0, 0, 0, 0.2);
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
  border-radius: 4px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: rgba(var(--accent-rgb), 0.4);
}

@keyframes wave {
  0%, 100% { transform: scaleY(0.3); opacity: 0.4; }
  50% { transform: scaleY(1); opacity: 1; }
}
.animate-wave {
  animation: wave 1.2s ease-in-out infinite;
}

/* Custom Audio Player Dark Theme */
audio::-webkit-media-controls-panel {
  background-color: #111;
}
audio::-webkit-media-controls-current-time-display,
audio::-webkit-media-controls-time-remaining-display {
  color: #fff;
  font-family: monospace;
}
</style>
