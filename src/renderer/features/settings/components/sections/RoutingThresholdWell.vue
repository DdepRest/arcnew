<script setup lang="ts">
import { computed } from 'vue';
import { Settings2 } from 'lucide-vue-next';
import ArcSlider from '../../../../components/ui/ArcSlider.vue';

const threshold = defineModel<number>({ required: true });

const thresholdPercent = computed(() =>
  Math.max(0, Math.min(100, ((threshold.value - 10) / (250 - 10)) * 100))
);
</script>

<template>
  <div
    class="px-3.5 sm:px-5 py-3.5 sm:py-4 flex flex-col gap-3.5 sm:gap-4 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-[12px]"
    data-search="порог роутера router threshold уверенность лимит символов"
  >
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-center gap-2.5 flex-wrap min-w-0">
        <Settings2 class="w-4 h-4 text-[var(--accent)] shrink-0" />
        <span class="text-[13.5px] font-sans font-semibold text-[var(--arc-text-primary)] tracking-tight">
          Калибровка порога маршрутизации
        </span>
        <span class="text-xs font-mono text-[var(--arc-text-muted)] tabular-nums">
          · {{ threshold }} симв.
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="presetVal in [40, 100, 180]"
          :key="presetVal"
          type="button"
          :aria-pressed="threshold === presetVal"
          @click="threshold = presetVal"
          class="min-h-[44px] sm:min-h-[34px] px-3 py-1.5 rounded-[7px] text-xs font-mono border transition-colors cursor-pointer tabular-nums"
          :class="threshold === presetVal
            ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border-[var(--accent)] font-semibold'
            : 'bg-[var(--arc-block)] text-[var(--arc-text-muted)] border-[var(--arc-hairline)] hover:text-[var(--arc-text-primary)]'"
        >
          {{ presetVal }} симв.
        </button>
      </div>
    </div>

    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="text-[var(--status-ok)] font-sans font-medium">
          <span class="font-mono tabular-nums">≤ {{ threshold }}</span> симв. → Локальный контур
        </span>
        <span class="text-[var(--arc-text-secondary)] font-sans">
          <span class="font-mono tabular-nums">&gt; {{ threshold }}</span> симв. → Облачный шлюз
        </span>
      </div>

      <div class="relative h-2 rounded-full bg-[var(--arc-well)] border border-[var(--arc-hairline)] overflow-hidden">
        <div class="absolute inset-y-0 left-0 bg-[var(--status-ok)]/50 transition-all duration-150" :style="{ width: thresholdPercent + '%' }"></div>
        <div class="absolute inset-y-0 right-0 bg-[var(--arc-selected)]" :style="{ width: (100 - thresholdPercent) + '%' }"></div>
        <div class="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-[var(--arc-text-primary)] border-2 border-[var(--arc-plane)]" :style="{ left: 'calc(' + thresholdPercent + '% - 6px)' }"></div>
      </div>

      <div class="pt-1">
        <ArcSlider
          v-model="threshold"
          :min="10"
          :max="250"
          :step="5"
          label="Лимит символов для локальной обработки"
          unit=" симв."
          :show-value="true"
        />
        <div class="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-[var(--arc-text-hint)] font-sans mt-1.5">
          <span><span class="font-mono tabular-nums">10</span> симв. (чаще облако)</span>
          <span class="sm:text-right"><span class="font-mono tabular-nums">250</span> симв. (чаще локально)</span>
        </div>
      </div>
    </div>
  </div>
</template>
