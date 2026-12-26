<template>
  <SettingsDisclosure
    id="voice.calibration_disclosure"
    title="Калибровка шума и порог срабатывания (VAD)"
    description="Редкие параметры отсечения фонового шума и чувствительности микрофона."
    :badgeText="badgeText"
    testId="voice-calibration-disclosure"
  >
    <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
      <SettingsRow
        id="voice.calibration"
        data-setting-id="voice.calibration"
        label="Автокалибровка фонового шума"
        description="Измеряет тишину в комнате и подбирает оптимальный порог срабатывания."
        data-search="калибровка шума микрофона voice calibration порог тишины"
        layout="adaptive"
      >
        <div class="flex flex-wrap items-center gap-3 shrink-0">
          <StatusBadge
            :status="calibrationStatus === 'ready' ? 'ok' : 'warn'"
            :label="calibrationStatus === 'ready' ? 'Готово' : 'Не выполнено'"
          />
          <button
            type="button"
            @click="$emit('calibrate')"
            class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-transparent hover:bg-[var(--arc-hover)] text-[var(--arc-text-primary)] text-xs font-sans font-medium rounded-[var(--radius-control,8px)] border border-[var(--arc-hairline)] transition-colors cursor-pointer whitespace-nowrap outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          >
            {{ calibrationStatus === 'ready' ? 'Повторить' : 'Калибровать' }}
          </button>
        </div>
      </SettingsRow>

      <div
        id="settings.stt.vad_sensitivity"
        class="px-3.5 sm:px-5 py-4 flex flex-col gap-2"
        data-setting-id="settings.stt.vad_sensitivity"
        data-search="порог срабатывания vad threshold чувствительность микрофона"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
          <span class="text-xs font-sans font-medium text-[var(--arc-text-primary)]">Порог чувствительности (VAD)</span>
          <span class="text-xs font-mono text-[var(--arc-text-muted)]">Voice Activity Detection</span>
        </div>
        <ArcSlider
          :model-value="volumeThreshold"
          @update:model-value="$emit('update:volumeThreshold', $event)"
          :min="0.001"
          :max="0.1"
          :step="0.001"
          :show-value="true"
        />
        <div class="flex flex-wrap justify-between gap-2 text-xs font-sans text-[var(--arc-text-hint)] mt-1">
          <span>Выше (тихий голос)</span>
          <span>Ниже (громкий голос)</span>
        </div>
      </div>

      <SettingsRow
        id="voice.noise_reduction"
        data-setting-id="voice.noise_reduction"
        label="Шумоподавление (RNNoise)"
        description="Очистка звука от фонового шума и пауз перед распознаванием речи."
        data-search="шумоподавление noise reduction rnnoise фильтрация шума"
      >
        <ArcToggle
          :model-value="noiseReduction"
          @update:model-value="$emit('update:noiseReduction', $event)"
        />
      </SettingsRow>
    </div>
  </SettingsDisclosure>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ArcSlider from '../../../../../components/ui/ArcSlider.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import SettingsDisclosure from '../../primitives/SettingsDisclosure.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import StatusBadge from '../../primitives/StatusBadge.vue';

const props = defineProps<{
  calibrationStatus: string;
  volumeThreshold: number;
  noiseReduction: boolean;
}>();

defineEmits<{
  (e: 'calibrate'): void;
  (e: 'update:volumeThreshold', value: number): void;
  (e: 'update:noiseReduction', value: boolean): void;
}>();

const badgeText = computed(() => {
  const status = props.calibrationStatus === 'ready' ? 'Откалибровано' : 'Ручной';
  return `${status} · ${props.volumeThreshold.toFixed(3)}`;
});
</script>
