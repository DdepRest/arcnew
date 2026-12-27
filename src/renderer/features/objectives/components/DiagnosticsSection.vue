<template>
  <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
    <div class="lg:col-span-12 xl:col-span-4 flex flex-col gap-6">
      <div 
        class="flex flex-col gap-5 border border-[var(--arc-hairline)] bg-[var(--arc-block)] rounded-[16px] p-5"
        :style="{
          background: 'var(--arc-block-gradient)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.65)'
        }"
      >
        <div class="flex justify-between items-center text-xs font-mono font-semibold select-none uppercase tracking-wider">
          <span class="text-[var(--arc-text-primary)]">Профиль стабильности ядра</span>
          <span class="text-[var(--arc-text-hint)]">Энтропия</span>
        </div>
        
        <div class="flex flex-col gap-3">
          <div class="flex justify-between items-end font-mono">
            <span class="text-xs text-[var(--arc-text-hint)] uppercase tracking-wider">Фактор системной энтропии:</span>
            <span
              class="text-xl md:text-2xl font-semibold tabular-nums"
              :class="entropyValue !== null ? entropyColorClass : 'text-[var(--arc-text-muted)]'"
            >
              {{ formatPercent(entropyValue, 1) }}
            </span>
          </div>
          
          <ProgressBar
            v-if="entropyValue !== null"
            :progress="entropyValue * 100"
            size="md"
            :theme="entropyValue > 0.4 ? 'yellow' : 'emerald'"
          />
          <div v-else class="w-full" data-testid="entropy-unavailable">
            <div class="flex justify-between items-center mb-1.5 font-mono text-xs uppercase tracking-wider">
              <span class="text-[var(--arc-text-muted)]">
                {{ entropyStatus === 'loading' ? 'Загрузка метрики...' : (entropyStatus === 'error' ? 'Ошибка чтения энтропии' : 'Данные недоступны') }}
              </span>
              <span class="text-[var(--arc-text-hint)] tabular-nums">—</span>
            </div>
            <div class="w-full h-2.5 bg-[var(--arc-input)] rounded-full border border-dashed border-[var(--arc-hairline)]" aria-hidden="true"></div>
          </div>
        </div>

        <p v-if="entropyStatus === 'error' && entropyError" class="text-xs font-mono text-[var(--status-err)]">
          {{ entropyError }}
        </p>

        <div class="grid grid-cols-2 gap-4 border-t border-[var(--arc-divider)] pt-4 font-mono select-none">
          <div class="flex flex-col gap-1.5">
            <span class="text-xs text-[var(--arc-text-hint)] uppercase tracking-wider">СОСТОЯНИЕ ЯДРА</span>
            <span class="text-xs font-semibold border border-[var(--arc-hairline)] bg-[var(--arc-plane)] rounded-[8px] px-2.5 py-1.5 text-center uppercase" :class="entropyState?.state ? stabilityBadgeClass : 'text-[var(--arc-text-muted)]'">
              {{ entropyState?.state || (entropyStatus === 'loading' ? 'Загрузка...' : 'Нет данных') }}
            </span>
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-xs text-[var(--arc-text-hint)] uppercase tracking-wider">РЕЖИМ ЯДРА</span>
            <span
              class="text-xs font-semibold border border-[var(--arc-hairline)] bg-[var(--arc-plane)] rounded-[8px] px-2.5 py-1.5 text-center leading-none truncate uppercase"
              :class="entropyState?.systemMode ? 'text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-muted)]'"
              :title="entropyState?.systemMode || 'Нет данных'"
            >
              {{ entropyState?.systemMode ? String(entropyState.systemMode).split('_')[0] : (entropyStatus === 'loading' ? 'Загрузка...' : 'Нет данных') }}
            </span>
          </div>
        </div>
        
        <button 
          type="button"
          :disabled="entropyState?.autoApprove === null || entropyState?.autoApprove === undefined"
          @click="$emit('toggleAutoApprove')"
          class="w-full h-10 rounded-[10px] border border-[var(--arc-hairline)] font-mono text-xs font-semibold tracking-wider uppercase transition flex items-center justify-center gap-2 mt-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-primary)]"
          :style="{ backgroundImage: 'var(--arc-sheen)' }"
        >
          <span class="w-2 h-2 rounded-full" :class="entropyState?.autoApprove === true ? 'bg-[var(--status-ok)]' : 'bg-[var(--status-off)]'"></span>
          <span>Автоутверждение: {{ entropyState?.autoApprove === null || entropyState?.autoApprove === undefined ? '—' : (entropyState.autoApprove ? 'ВКЛ' : 'ВЫКЛ') }}</span>
        </button>
      </div>

      <div 
        class="flex flex-col gap-4 border border-[var(--arc-hairline)] bg-[var(--arc-block)] rounded-[16px] p-5"
        :style="{
          background: 'var(--arc-block-gradient)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.65)'
        }"
      >
        <span class="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--arc-text-hint)]">Метрики согласованности решений</span>
        <div class="flex flex-col gap-1 font-mono select-none text-xs">
          <div class="flex justify-between border-b border-[var(--arc-divider)] py-2">
            <span class="text-[var(--arc-text-hint)] uppercase">Индекс когерентности:</span>
            <span class="font-semibold text-[var(--arc-text-primary)] tabular-nums">{{ formatPercent(coherenceIndexValue, 0) }}</span>
          </div>
          <div class="flex justify-between border-b border-[var(--arc-divider)] py-2">
            <span class="text-[var(--arc-text-hint)] uppercase">Пространство исследований:</span>
            <span class="font-semibold" :class="hasExplorationFreedom ? 'text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-muted)]'">
              {{ hasExplorationFreedom ? (entropyState.coherenceData.explorationFreedom ? 'UNRESTRICTED' : 'BOUNDED') : 'Нет данных' }}
            </span>
          </div>
          <div class="flex justify-between border-b border-[var(--arc-divider)] py-2">
            <span class="text-[var(--arc-text-hint)] uppercase">Чувствительность:</span>
            <span class="font-semibold" :class="entropyState?.coherenceData?.suppressionSensitivity ? 'text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-muted)]'">
              {{ entropyState?.coherenceData?.suppressionSensitivity || 'Нет данных' }}
            </span>
          </div>
          <div class="flex justify-between py-2">
            <span class="text-[var(--arc-text-hint)] uppercase">Дрейф стабильности:</span>
            <span class="font-semibold text-[var(--arc-text-primary)] tabular-nums">{{ formatPercent(stabilityDriftValue, 1) }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="lg:col-span-12 xl:col-span-8 flex flex-col gap-6">
      <div 
        class="flex flex-col gap-5 border border-[var(--arc-hairline)] bg-[var(--arc-block)] rounded-[16px] p-5"
        :style="{
          background: 'var(--arc-block-gradient)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.65)'
        }"
      >
        <div class="flex justify-between items-center gap-2">
          <span class="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--arc-text-hint)]">Профиль дрейфа согласованности</span>
          <button
            v-if="coherenceStatus === 'error' || predictionsStatus === 'error' || entropyStatus === 'error'"
            type="button"
            @click="$emit('retry')"
            class="px-2.5 py-1 rounded-[6px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-xs font-mono text-[var(--arc-text-primary)] cursor-pointer transition-colors"
          >
            Повторить
          </button>
          <span v-else class="text-xs font-mono text-[var(--arc-text-hint)] tracking-widest font-semibold">REALTIME FEED</span>
        </div>

        <div 
          class="relative h-[220px] md:h-[280px] border border-[var(--arc-hairline)] rounded-[12px] bg-[var(--arc-input)] p-6 overflow-hidden flex items-end justify-between select-none"
          :style="{ boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.7)' }"
        >
          <div v-if="coherenceStatus === 'loading' || coherenceStatus === 'idle'" class="absolute inset-0 flex items-center justify-center text-xs font-mono text-[var(--arc-text-hint)]">
            Загрузка данных когерентности...
          </div>
          <div v-else-if="coherenceStatus === 'error'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-xs font-mono text-[var(--status-err)]">
            <span>{{ coherenceError || 'Не удалось загрузить историю когерентности.' }}</span>
            <button
              type="button"
              @click="$emit('retry')"
              class="px-3 py-1 rounded-[6px] border border-[var(--status-err)]/40 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-primary)] cursor-pointer"
            >
              Повторить запрос
            </button>
          </div>
          <div v-else-if="coherenceStatus === 'empty' || coherenceHistory.length === 0" class="absolute inset-0 flex items-center justify-center text-xs font-mono text-[var(--arc-text-muted)]">
            История когерентности пока пуста.
          </div>
          <div 
            v-else
            v-for="(record, idx) in coherenceHistory" 
            :key="record.id || record.timestamp || 'hist-'+idx"
            class="flex-1 mx-[2px] bg-[rgba(var(--accent-rgb),0.3)] hover:bg-[var(--accent)] rounded-t transition-colors group relative cursor-pointer"
            :style="{ height: `${finiteOrNull(record.coherence_index) !== null ? Math.max(2, (finiteOrNull(record.coherence_index) as number) * 100) : 0}%` }"
          >
            <div class="absolute bottom-full left-1/2 -translate-x-1/2 bg-[var(--arc-popover)] text-xs font-mono border border-[var(--arc-hairline)] px-2.5 py-1 rounded-[8px] transition hidden group-hover:block whitespace-nowrap z-10 shadow-xl text-[var(--arc-text-primary)]">
              Coherence: {{ formatPercent(finiteOrNull(record.coherence_index), 1) }}
            </div>
          </div>
        </div>
      </div>

      <div 
        class="flex flex-col gap-5 border border-[var(--arc-hairline)] bg-[var(--arc-block)] rounded-[16px] p-5"
        :style="{
          background: 'var(--arc-block-gradient)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.65)'
        }"
      >
        <span class="text-xs font-mono font-semibold uppercase tracking-wider text-[var(--arc-text-hint)]">Прогнозы регулятора соответствия</span>
        <div v-if="predictionsStatus === 'loading' || predictionsStatus === 'idle'" class="text-xs font-mono text-[var(--arc-text-hint)] p-4 text-center">
          Загрузка прогнозов регулятора...
        </div>
        <div v-else-if="predictionsStatus === 'error'" class="text-xs font-mono text-[var(--status-err)] p-4 text-center">
          {{ predictionsError || 'Не удалось загрузить прогнозы регулятора.' }}
        </div>
        <div v-else-if="predictionsStatus === 'ready' && predictionNodes.length > 0" class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div 
            v-for="(pred, idx) in predictionNodes" 
            :key="pred.id || 'pred-'+idx"
            class="p-4 border border-[var(--arc-hairline)] bg-[var(--arc-plane)] rounded-[12px] flex flex-col gap-2"
            :style="{ backgroundImage: 'var(--arc-sheen)' }"
          >
            <div class="flex justify-between items-center text-xs font-mono">
              <span class="text-[var(--arc-text-hint)]">NODE: {{ safeSlice(pred.id || String(idx), 0, 8) }}</span>
              <div class="flex items-center gap-1.5">
                <span class="w-1.5 h-1.5 rounded-full" :class="finiteOrNull(pred.confidence) === null ? 'bg-[var(--arc-text-muted)]' : ((finiteOrNull(pred.confidence) as number) > 0.7 ? 'bg-[var(--status-ok)]' : 'bg-[var(--status-warn)]')"></span>
                <span class="text-[var(--arc-text-primary)] font-semibold tabular-nums">{{ formatPercent(finiteOrNull(pred.confidence), 0) }}</span>
              </div>
            </div>
            <p class="text-xs font-sans font-medium text-[var(--arc-text-primary)]">{{ pred.description || pred.title || 'Нет описания' }}</p>
          </div>
        </div>
        <div v-else class="text-xs font-mono text-[var(--arc-text-muted)] p-4 text-center">
          Нет активных предиктивных узлов регулятора.
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ProgressBar from '../../../components/ui/ProgressBar.vue';
import { finiteOrNull, type DiagnosticsFeedStatus } from '../logic/objectives-diagnostics';

const props = withDefaults(defineProps<{
  entropyState: any;
  entropyColorClass: string;
  stabilityBadgeClass: string;
  coherenceHistory: any[];
  predictionNodes: any[];
  safeSlice: (val: any, start: number, end?: number) => string;
  entropyStatus?: DiagnosticsFeedStatus;
  entropyError?: string | null;
  coherenceStatus?: DiagnosticsFeedStatus;
  coherenceError?: string | null;
  predictionsStatus?: DiagnosticsFeedStatus;
  predictionsError?: string | null;
}>(), {
  entropyStatus: 'idle',
  entropyError: null,
  coherenceStatus: 'idle',
  coherenceError: null,
  predictionsStatus: 'idle',
  predictionsError: null
});

defineEmits<{
  (e: 'toggleAutoApprove'): void;
  (e: 'retry'): void;
}>();

function formatPercent(val: number | null, digits: number): string {
  if (val === null) return '—';
  return `${(val * 100).toFixed(digits)}%`;
}

const entropyValue = computed(() => finiteOrNull(props.entropyState?.entropy));
const coherenceIndexValue = computed(() => finiteOrNull(props.entropyState?.coherenceIndex));
const stabilityDriftValue = computed(() => finiteOrNull(props.entropyState?.coherenceData?.stabilityDrift));
const hasExplorationFreedom = computed(() => typeof props.entropyState?.coherenceData?.explorationFreedom === 'boolean');
</script>
