<template>
  <div class="w-[380px] border-r border-[var(--arc-hairline)] bg-[var(--arc-rail)] p-6 flex flex-col gap-6 shrink-0 z-10 overflow-y-auto custom-scrollbar">
    <!-- 1. File Uploader -->
    <div class="flex flex-col gap-3">
      <div class="flex items-center justify-between">
        <span class="text-xs font-mono tracking-widest text-[var(--arc-text-secondary)]">1. ИСТОЧНИК ДАННЫХ</span>
        <span v-if="selectedFile" class="text-[10px] font-mono text-[var(--status-ok)]">ФАЙЛ ЗАГРУЖЕН</span>
      </div>

      <div
        class="relative border-2 border-dashed rounded-xl p-6 flex flex-col items-center justify-center gap-3 transition-all duration-300 cursor-pointer overflow-hidden group"
        :class="[
          dragOver ? 'border-[var(--accent)] bg-[var(--arc-selected)] scale-[1.02]' :
          selectedFile ? 'border-[var(--status-ok)]/40 bg-[var(--arc-plane)]' : 'border-[var(--arc-hairline)] hover:border-[var(--accent)]/50 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)]'
        ]"
        @dragover.prevent="emit('update:drag-over', true)"
        @dragleave.prevent="emit('update:drag-over', false)"
        @drop.prevent="emit('drop-file', $event)"
        @click="triggerFilePicker"
      >
        <input ref="fileInputRef" type="file" accept="audio/*,video/*" class="hidden" @change="emit('select-file', $event)" />
        <div class="w-12 h-12 rounded-full border border-[var(--arc-hairline)] flex items-center justify-center bg-[var(--arc-block)] group-hover:scale-110 transition-transform">
          <Upload v-if="!selectedFile" class="w-5 h-5 text-[var(--arc-text-secondary)] group-hover:text-[var(--accent)] transition-colors" />
          <FileAudio v-else class="w-5 h-5 text-[var(--status-ok)]" />
        </div>
        <div class="text-center">
          <div v-if="!selectedFile" class="text-xs font-medium text-[var(--arc-text-primary)] transition-colors">
            Перетащите аудио или видео
          </div>
          <div v-else class="text-xs font-medium text-[var(--status-ok)] max-w-[260px] truncate" :title="selectedFile.name">
            {{ selectedFile.name }}
          </div>
          <div class="text-[10px] font-mono text-[var(--arc-text-muted)] mt-1">
            {{ selectedFile ? `${formatBytes(selectedFile.size)} | ${audioDurationFormatted}` : 'MP3, WAV, MP4, MKV, OGG (до 2 ГБ)' }}
          </div>
        </div>
        <button
          v-if="selectedFile"
          type="button"
          @click.stop="emit('clear-file')"
          class="absolute top-2 right-2 p-1.5 rounded-lg bg-[var(--arc-block)] text-[var(--arc-text-secondary)] hover:text-[var(--status-err)] border border-[var(--arc-hairline)] transition-all"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>

      <div v-if="audioUrl" class="bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-lg p-3 flex flex-col gap-2">
        <div class="text-[10px] font-mono text-[var(--arc-text-muted)] flex justify-between">
          <span>ПРЕДПРОСМОТР</span>
          <span>{{ formatTime(playerCurrentTime) }} / {{ formatTime(playerDuration) }}</span>
        </div>
        <audio
          ref="audioElementRef"
          :src="audioUrl"
          controls
          class="w-full h-8 outline-none custom-audio"
          @timeupdate="emit('player-time-update')"
          @loadedmetadata="emit('player-loaded-metadata')"
        ></audio>
      </div>
    </div>

    <!-- 2. Engine Selection -->
    <div class="flex flex-col gap-3">
      <span class="text-xs font-mono tracking-widest text-[var(--arc-text-secondary)]">2. ВЫБОР НЕЙРОСЕТИ</span>
      <div class="flex flex-col gap-2">
        <div
          v-for="model in models"
          :key="model.id"
          class="border rounded-xl p-3.5 cursor-pointer transition-all duration-200 relative overflow-hidden flex flex-col gap-1.5"
          :class="selectedModelId === model.id ? 'bg-[var(--arc-selected)] border-[var(--accent)]' : 'bg-[var(--arc-plane)] border-[var(--arc-hairline)] hover:bg-[var(--arc-hover)]'"
          @click="emit('select-model', model)"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Cloud v-if="model.isCloud" class="w-4 h-4 text-[var(--status-ok)]" />
              <Cpu v-else class="w-4 h-4 text-[var(--accent)]" />
              <span class="text-xs font-bold tracking-wider text-[var(--arc-text-primary)]">{{ model.name }}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <template v-if="!model.isCloud">
                <span
                  v-if="modelDownloadedMap[model.id]"
                  class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--arc-block)] text-[var(--status-ok)] border border-[var(--arc-hairline)] flex items-center gap-1"
                  title="Файлы модели сохранены на диске и готовы к оффлайн работе"
                >
                  <Check class="w-2.5 h-2.5" /> СКАЧАНО
                </span>
                <button
                  v-else
                  type="button"
                  @click.stop="emit('download-model', model.id)"
                  :disabled="isDownloading"
                  class="text-[10px] font-mono px-2 py-0.5 rounded bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-[var(--status-warn)] border border-[var(--arc-hairline)] transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  title="Нажмите чтобы загрузить веса нейросети на диск сейчас"
                >
                  <Download class="w-2.5 h-2.5" /> СКАЧАТЬ ({{ model.size }})
                </button>
              </template>
              <span class="text-[10px] font-mono px-1.5 py-0.5 rounded" :class="model.badgeClass">{{ model.badge }}</span>
            </div>
          </div>
          <p class="text-[11px] text-[var(--arc-text-secondary)] leading-relaxed">{{ model.description }}</p>
        </div>
      </div>

      <!-- Hardware Acceleration Selector -->
      <div v-if="!isCloudSelected" class="mt-2 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-xl p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="text-[10px] font-mono text-[var(--arc-text-secondary)]">АППАРАТНОЕ УСКОРЕНИЕ (ДВИЖОК)</span>
          <Cpu class="w-3.5 h-3.5 text-[var(--arc-text-muted)]" />
        </div>
        <div class="grid grid-cols-3 gap-1.5 bg-[var(--arc-frame)] p-1 rounded-lg border border-[var(--arc-hairline)]">
          <button
            type="button"
            @click="emit('set-device', 'cpu')"
            class="py-1.5 text-[10px] font-mono rounded transition-all flex flex-col items-center justify-center gap-0.5 relative"
            :class="selectedDevice === 'cpu' ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] font-bold border border-[var(--arc-hairline)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
            title="Стандартный процессор. Максимальная надежность, работает везде."
          >
            <span>CPU</span>
            <span class="text-[10px] text-[var(--status-ok)] font-normal">СТАБИЛЬНО</span>
          </button>
          <button
            type="button"
            @click="emit('set-device', 'dml')"
            class="py-1.5 text-[10px] font-mono rounded transition-all flex flex-col items-center justify-center gap-0.5 relative"
            :class="selectedDevice === 'dml' ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[var(--accent)] font-bold' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
            title="DirectML (Видеокарта Windows). Быстро, но может сбоить на больших моделях."
          >
            <span>GPU (DML)</span>
            <span class="text-[10px] text-[var(--status-warn)] font-normal">БЫСТРО</span>
          </button>
          <button
            type="button"
            @click="emit('set-device', 'cuda')"
            class="py-1.5 text-[10px] font-mono rounded transition-all flex flex-col items-center justify-center gap-0.5 relative"
            :class="selectedDevice === 'cuda' ? 'bg-[var(--arc-selected)] text-[var(--status-ok)] border border-[var(--status-ok)] font-bold' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
            title="NVIDIA CUDA. Требует установленных библиотек CUDA/cuDNN на ПК."
          >
            <span>CUDA</span>
            <span class="text-[10px] text-[var(--arc-text-muted)] font-normal">NVIDIA</span>
          </button>
        </div>

        <div class="mt-1 p-2.5 rounded-lg border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[10px] font-mono leading-relaxed transition-all">
          <div class="flex items-center justify-between gap-1.5 font-bold mb-1">
            <span :class="deviceInfo.iconColor">{{ deviceInfo.title }}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px]" :class="deviceInfo.badgeClass">{{ deviceInfo.badgeText }}</span>
          </div>
          <p class="text-[var(--arc-text-secondary)] text-[10px] font-sans">{{ deviceInfo.description }}</p>
          <div class="mt-1.5 pt-1.5 border-t border-[var(--arc-hairline)] text-[var(--arc-text-muted)] flex items-center justify-between text-[10px]">
            <span>{{ deviceInfo.speedMultiplier }}</span>
            <span>{{ deviceInfo.memoryUsage }}</span>
          </div>
        </div>

        <div v-if="gpuWarningActive" class="mt-1 p-2.5 rounded-lg bg-[var(--arc-block)] border border-[var(--status-err)] text-[var(--arc-text-primary)] text-[10px] font-sans flex flex-col gap-1">
          <div class="flex items-center gap-1.5 font-mono font-bold text-[var(--status-err)]">
            <AlertCircle class="w-3.5 h-3.5 shrink-0" />
            <span>СБОЙ ВИДЕОКАРТЫ (АВТО-ПЕРЕКЛЮЧЕНИЕ НА CPU)</span>
          </div>
          <p>Ваша видеокарта или драйвер не выдержали нагрузку этой модели (ошибка: <span class="font-mono text-[var(--status-err)]">{{ gpuWarningMessage }}</span>). Система автоматически перевела задачу на процессор (CPU), чтобы не прерывать работу.</p>
        </div>
      </div>

      <div v-if="isDownloading" class="bg-[var(--arc-block)] border border-[var(--accent)] rounded-xl p-3 flex flex-col gap-2 animate-pulse mt-1">
        <div class="flex items-center justify-between text-[10px] font-mono text-[var(--accent)]">
          <span class="flex items-center gap-1.5"><Download class="w-3 h-3 animate-bounce" /> ЗАГРУЗКА НЕЙРОСЕТИ...</span>
          <span>{{ downloadPercentage }}%</span>
        </div>
        <div class="w-full h-1.5 bg-[var(--arc-frame)] rounded-full overflow-hidden">
          <div class="h-full bg-[var(--accent)] transition-all duration-300" :style="{ width: `${downloadPercentage}%` }"></div>
        </div>
        <div class="text-[10px] font-mono text-[var(--arc-text-muted)] truncate">Файл: {{ activeDownloadFile || 'Инициализация...' }}</div>
      </div>
    </div>

    <!-- 3. Time Calculation & Start -->
    <div class="mt-auto flex flex-col gap-3 pt-4 border-t border-[var(--arc-hairline)]">
      <div v-if="selectedFile" class="bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-lg p-3 flex items-center justify-between">
        <div class="flex items-center gap-2 text-[var(--arc-text-secondary)]">
          <Clock class="w-4 h-4 text-[var(--accent)]" />
          <span class="text-xs font-mono">ПРОГНОЗ ВРЕМЕНИ:</span>
        </div>
        <span class="text-xs font-mono font-bold text-[var(--arc-text-primary)]">{{ timeEstimate }}</span>
      </div>

      <button
        type="button"
        @click="emit('start')"
        :disabled="!selectedFile || isProcessing || isDownloading"
        class="w-full py-3.5 rounded-xl font-mono text-xs font-bold tracking-widest uppercase transition-all flex items-center justify-center gap-2 shadow-lg"
        :class="[
          !selectedFile || isProcessing || isDownloading
            ? 'bg-[var(--arc-plane)] text-[var(--arc-text-muted)] border border-[var(--arc-hairline)] cursor-not-allowed'
            : 'bg-[var(--accent)] hover:opacity-90 text-[var(--arc-text-primary)] border border-[var(--accent)] cursor-pointer'
        ]"
      >
        <Loader2 v-if="isProcessing" class="w-4 h-4 animate-spin" />
        <Play v-else class="w-4 h-4 fill-current" />
        <span>{{ isProcessing ? processStepText : 'ЗАПУСТИТЬ ТРАНСКРИБАЦИЮ' }}</span>
      </button>

      <!-- Debug Toggle & Console -->
      <div class="flex flex-col gap-2 mt-1">
        <button
          type="button"
          @click="emit('toggle-debug')"
          class="text-[10px] font-mono text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] flex items-center justify-between py-1 px-2 rounded hover:bg-[var(--arc-hover)] transition-colors"
        >
          <span class="flex items-center gap-1.5"><Terminal class="w-3 h-3" /> СИСТЕМНЫЙ ЛОГ (ОТЛАДКА)</span>
          <span>{{ showDebug ? 'СКРЫТЬ ▲' : 'ПОКАЗАТЬ ▼' }}</span>
        </button>
        <div v-if="showDebug" class="bg-[var(--arc-frame)] border border-[var(--arc-hairline)] rounded-lg p-2.5 h-48 overflow-y-auto custom-scrollbar font-mono text-[10px] flex flex-col gap-1 select-text">
          <div v-if="debugLogs.length === 0" class="text-[var(--arc-text-muted)] italic">Лог пуст. Запустите процесс...</div>
          <div
            v-for="(log, idx) in debugLogs"
            :key="idx"
            class="leading-tight break-all border-b border-[var(--arc-hairline)] pb-0.5"
            :class="log.includes('[ERR]') ? 'text-[var(--status-err)] font-bold' : log.includes('[WARN]') ? 'text-[var(--status-warn)]' : 'text-[var(--arc-text-secondary)]'"
          >
            {{ log }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import {
  Upload, FileAudio, X, Cloud, Cpu, Clock, Play, Loader2,
  Check, Download, AlertCircle, Terminal
} from 'lucide-vue-next';
import type { ModelItem, DeviceInfoCard } from '../logic/transcription-pure.helper';

defineProps<{
  selectedFile: File | null;
  dragOver: boolean;
  audioUrl: string;
  audioDurationFormatted: string;
  playerCurrentTime: number;
  playerDuration: number;
  models: ModelItem[];
  selectedModelId: string;
  modelDownloadedMap: Record<string, boolean>;
  isDownloading: boolean;
  downloadPercentage: number;
  activeDownloadFile: string;
  isCloudSelected: boolean;
  selectedDevice: string;
  deviceInfo: DeviceInfoCard;
  gpuWarningActive: boolean;
  gpuWarningMessage: string;
  timeEstimate: string;
  isProcessing: boolean;
  processStepText: string;
  showDebug: boolean;
  debugLogs: string[];
  formatBytes: (bytes: number) => string;
  formatTime: (seconds: number) => string;
}>();

const emit = defineEmits<{
  (e: 'update:drag-over', value: boolean): void;
  (e: 'drop-file', event: DragEvent): void;
  (e: 'select-file', event: Event): void;
  (e: 'clear-file'): void;
  (e: 'select-model', model: ModelItem): void;
  (e: 'download-model', modelId: string): void;
  (e: 'set-device', device: string): void;
  (e: 'start'): void;
  (e: 'toggle-debug'): void;
  (e: 'player-time-update'): void;
  (e: 'player-loaded-metadata'): void;
  (e: 'bind-audio-element', el: HTMLAudioElement | null): void;
  (e: 'bind-file-input', el: HTMLInputElement | null): void;
}>();

const fileInputRef = ref<HTMLInputElement | null>(null);
const audioElementRef = ref<HTMLAudioElement | null>(null);

const triggerFilePicker = () => fileInputRef.value?.click();

onMounted(() => {
  emit('bind-file-input', fileInputRef.value);
  emit('bind-audio-element', audioElementRef.value);
});

onUnmounted(() => {
  emit('bind-file-input', null);
  emit('bind-audio-element', null);
});
</script>
