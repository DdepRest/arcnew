<template>
  <div class="w-full h-full bg-[var(--arc-frame)] text-[var(--arc-text-primary)] flex flex-col overflow-hidden select-none font-sans">
    <!-- Top HUD Bar -->
    <div class="h-14 border-b border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-6 flex items-center justify-between shrink-0 z-20">
      <div class="flex items-center gap-4">
        <div class="w-2.5 h-2.5 rounded-full bg-[var(--accent)] animate-pulse"></div>
        <h1 class="font-mono text-sm tracking-[0.2em] text-[var(--arc-text-primary)] font-bold uppercase flex items-center gap-2">
          <FileAudio class="w-4 h-4 text-[var(--accent)]" />
          A.R.C. // АНАЛИЗ МЕДИА И ТРАНСКРИБАЦИЯ
        </h1>
      </div>
      <div class="flex items-center gap-4 text-[11px] font-mono text-[var(--arc-text-secondary)]">
        <div class="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--arc-block)] border border-[var(--arc-hairline)]" title="Аппаратный ускоритель инференса">
          <Cpu class="w-3.5 h-3.5" :class="selectedDevice !== 'cpu' ? 'text-[var(--status-ok)]' : 'text-[var(--arc-text-secondary)]'" />
          <span>УСКОРИТЕЛЬ: <strong :class="selectedDevice !== 'cpu' ? 'text-[var(--status-ok)]' : 'text-[var(--arc-text-primary)]'">{{ gpuName }}</strong></span>
        </div>
        <div class="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--arc-block)] border border-[var(--arc-hairline)]">
          <span>СТАТУС ЯДРА:</span>
          <span :class="isProcessing ? 'text-[var(--status-warn)] animate-pulse' : 'text-[var(--status-ok)]'">
            {{ isProcessing ? 'ОБРАБОТКА ПОТОКА' : 'ГОТОВ К РАБОТЕ' }}
          </span>
        </div>
      </div>
    </div>

    <!-- Main Workspace -->
    <div class="flex-1 flex overflow-hidden">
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
import { FileAudio, Cpu } from 'lucide-vue-next';
import { useTranscription } from '../composables/useTranscription';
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
