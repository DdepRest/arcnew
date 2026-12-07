<template>
  <div class="flex-1 bg-[var(--arc-frame)] flex flex-col relative overflow-hidden">
    <!-- Console Header -->
    <div class="h-12 border-b border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-6 flex items-center justify-between shrink-0">
      <div class="flex items-center gap-3">
        <AlignLeft class="w-4 h-4 text-[var(--arc-text-muted)]" />
        <span class="text-xs font-mono tracking-wider text-[var(--arc-text-primary)]">ТАЙМЛАЙН И РАСШИФРОВКА</span>
        <span v-if="segmentsCount > 0" class="text-[10px] font-mono px-2 py-0.5 rounded bg-[var(--arc-block)] text-[var(--arc-text-secondary)]">
          {{ segmentsCount }} фрагментов
        </span>
      </div>
      <div class="flex items-center gap-2">
        <div class="relative" v-if="segmentsCount > 0">
          <Search class="w-3.5 h-3.5 text-[var(--arc-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            :value="transcriptSearch"
            @input="emit('update:transcript-search', ($event.target as HTMLInputElement).value)"
            type="text"
            placeholder="Поиск по тексту..."
            class="bg-[var(--arc-frame)] border border-[var(--arc-hairline)] rounded-lg pl-8 pr-3 py-1 text-xs text-[var(--arc-text-primary)] placeholder-[var(--arc-text-muted)] focus:outline-none focus:border-[var(--accent)] w-48 transition-all"
          />
        </div>
        <button
          v-if="segmentsCount > 0"
          type="button"
          @click="emit('download-txt')"
          class="px-3 py-1.5 rounded-lg bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-mono text-[var(--arc-text-primary)] flex items-center gap-1.5 transition-all cursor-pointer"
          title="Скачать как TXT файл"
        >
          <Download class="w-3.5 h-3.5 text-[var(--status-ok)]" />
          <span>СОХРАНИТЬ .TXT</span>
        </button>
      </div>
    </div>

    <!-- Console Content Area -->
    <div class="flex-1 p-6 overflow-y-auto custom-scrollbar relative flex flex-col">
      <!-- Empty State -->
      <div v-if="!isProcessing && segmentsCount === 0 && !errorMessage" class="m-auto flex flex-col items-center justify-center text-center max-w-sm gap-3 opacity-50">
        <FileText class="w-12 h-12 text-[var(--arc-text-muted)] stroke-[1]" />
        <div class="text-sm font-mono tracking-wider text-[var(--arc-text-primary)]">НЕТ ДАННЫХ ДЛЯ ОТОБРАЖЕНИЯ</div>
        <p class="text-xs text-[var(--arc-text-muted)] leading-relaxed">
          Загрузите медиафайл слева, выберите подходящую нейросеть и запустите процесс транскрибации для получения интерактивного таймлайна.
        </p>
      </div>

      <!-- Processing Loader (Only if no segments yet) -->
      <div v-if="isProcessing && segmentsCount === 0" class="m-auto flex flex-col items-center justify-center gap-5 bg-[var(--arc-plane)] p-8 rounded-2xl border border-[var(--arc-hairline)] shadow-2xl">
        <div class="relative w-20 h-20 flex items-center justify-center">
          <div class="absolute inset-0 border-2 border-[var(--accent)]/30 rounded-full animate-ping"></div>
          <div class="absolute inset-2 border-2 border-t-[var(--accent)] border-r-transparent border-b-transparent border-l-transparent rounded-full animate-spin"></div>
          <Cpu class="w-7 h-7 text-[var(--accent)] animate-pulse" />
        </div>
        <div class="text-center flex flex-col gap-1.5">
          <div class="text-xs font-mono font-bold tracking-widest text-[var(--arc-text-primary)] uppercase">{{ processStepText }}</div>
          <div class="text-[11px] font-mono text-[var(--arc-text-secondary)]">
            Прошло: <span class="text-[var(--arc-text-primary)] font-bold">{{ elapsedTimerFormatted }}</span>
            <span v-if="remainingTimer > 0"> | Осталось: <span class="text-[var(--status-ok)] font-bold">~{{ remainingTimerFormatted }}</span></span>
          </div>
          <button
            type="button"
            @click="emit('cancel')"
            class="mt-3 px-4 py-1.5 rounded-lg bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--status-err)] text-[var(--status-err)] text-[10px] font-mono tracking-wider uppercase transition-all flex items-center justify-center gap-1.5 mx-auto cursor-pointer"
          >
            <Square class="w-3 h-3 fill-current" /> ОТМЕНИТЬ ПРОЦЕСС
          </button>
          <div v-if="processStep === 'transcribing'" class="text-[10px] font-mono text-[var(--status-warn)] max-w-xs mt-2 leading-relaxed">
            Первые секунды нейросеть анализирует аудио. Сейчас текст начнет появляться в реальном времени...
          </div>
        </div>
        <div class="flex items-center gap-1 h-6">
          <div
            v-for="i in 16"
            :key="i"
            class="w-1 bg-[var(--accent)] rounded-full animate-wave"
            :style="{ height: `${Math.max(20, (i * 17) % 100)}%`, animationDelay: `${i * 0.08}s` }"
          ></div>
        </div>
      </div>

      <!-- Error State -->
      <div v-if="errorMessage" class="m-auto bg-[var(--arc-plane)] border border-[var(--status-err)] rounded-xl p-6 max-w-md flex flex-col items-center text-center gap-3">
        <AlertCircle class="w-8 h-8 text-[var(--status-err)]" />
        <div class="text-xs font-mono font-bold text-[var(--status-err)] uppercase tracking-wider">СБОЙ ТРАНСКРИБАЦИИ</div>
        <p class="text-xs text-[var(--arc-text-secondary)] leading-relaxed font-mono select-text">{{ errorMessage }}</p>
      </div>

      <!-- Segments Timeline Result (Shows even during processing if segments > 0) -->
      <div v-if="segmentsCount > 0" class="flex flex-col gap-3 pb-10">
        <!-- Live processing banner at the top of the list -->
        <div v-if="isProcessing" class="sticky top-0 z-20 bg-[var(--arc-plane)] border border-[var(--accent)] rounded-xl p-3 mb-2 flex items-center justify-between shadow-lg">
          <div class="flex items-center gap-3">
            <Loader2 class="w-4 h-4 text-[var(--accent)] animate-spin shrink-0" />
            <div class="flex flex-col">
              <span class="text-[11px] font-mono font-bold text-[var(--arc-text-primary)] uppercase tracking-wider">ИДЕТ РАСШИФРОВКА В РЕАЛЬНОМ ВРЕМЕНИ...</span>
              <span class="text-[10px] font-mono text-[var(--arc-text-secondary)]">Текст автоматически дополняется по мере обработки аудио</span>
            </div>
          </div>
          <div class="flex items-center gap-3">
            <div class="text-right font-mono">
              <div class="text-xs font-bold text-[var(--arc-text-primary)]">{{ elapsedTimerFormatted }}</div>
              <div v-if="remainingTimer > 0" class="text-[10px] text-[var(--status-ok)]">осталось ~{{ remainingTimerFormatted }}</div>
            </div>
            <button
              type="button"
              @click="emit('cancel')"
              class="px-3 py-1.5 rounded-lg bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--status-err)] text-[var(--status-err)] text-[10px] font-mono tracking-wider uppercase transition-all flex items-center gap-1.5 cursor-pointer"
              title="Остановить расшифровку и сохранить текущий текст"
            >
              <Square class="w-3 h-3 fill-current" /> СТОП
            </button>
          </div>
        </div>

        <div
          v-for="(seg, index) in filteredSegments"
          :key="index"
          class="group flex items-start gap-4 p-3.5 rounded-xl border transition-all duration-200 cursor-pointer"
          :class="[
            isPlayingSegment(seg)
              ? 'bg-[var(--arc-selected)] border-[var(--accent)]'
              : 'bg-[var(--arc-plane)] border-[var(--arc-hairline)] hover:bg-[var(--arc-hover)]'
          ]"
          @click="emit('seek', seg.startSec)"
        >
          <div
            class="px-2.5 py-1 rounded bg-[var(--arc-frame)] border border-[var(--arc-hairline)] font-mono text-[11px] shrink-0 flex items-center gap-1.5 group-hover:border-[var(--accent)] transition-colors"
            :class="isPlayingSegment(seg) ? 'text-[var(--accent)] border-[var(--accent)] font-bold' : 'text-[var(--arc-text-secondary)]'"
          >
            <Play class="w-2.5 h-2.5 fill-current opacity-70" />
            <span>{{ formatTime(seg.startSec) }}</span>
          </div>
          <div class="text-sm text-[var(--arc-text-primary)] leading-relaxed pt-0.5 select-text font-sans">
            {{ seg.text }}
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom Stats Bar -->
    <div v-if="transcriptText" class="h-9 border-t border-[var(--arc-hairline)] bg-[var(--arc-plane)] px-6 flex items-center justify-between text-[10px] font-mono text-[var(--arc-text-muted)] shrink-0">
      <div class="flex items-center gap-4">
        <span>СИМВОЛОВ: <strong class="text-[var(--arc-text-primary)]">{{ transcriptText.length }}</strong></span>
        <span>СЛОВ: <strong class="text-[var(--arc-text-primary)]">{{ wordCount }}</strong></span>
      </div>
      <div>НАЖМИТЕ НА ТАЙМКОД ДЛЯ ПРОСЛУШИВАНИЯ ФРАГМЕНТА</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  AlignLeft, Search, Download, FileText, Cpu, Square,
  AlertCircle, Loader2, Play
} from 'lucide-vue-next';
import { formatTime, type TranscriptSegment, type TranscriptionProcessStep } from '../logic/transcription-pure.helper';

defineProps<{
  segmentsCount: number;
  filteredSegments: TranscriptSegment[];
  transcriptSearch: string;
  transcriptText: string;
  wordCount: number;
  isProcessing: boolean;
  processStep: TranscriptionProcessStep;
  processStepText: string;
  elapsedTimerFormatted: string;
  remainingTimer: number;
  remainingTimerFormatted: string;
  errorMessage: string;
  isPlayingSegment: (seg: TranscriptSegment) => boolean;
}>();

const emit = defineEmits<{
  (e: 'update:transcript-search', value: string): void;
  (e: 'download-txt'): void;
  (e: 'cancel'): void;
  (e: 'seek', seconds: number): void;
}>();
</script>
