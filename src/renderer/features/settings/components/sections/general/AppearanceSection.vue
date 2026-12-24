<template>
  <section id="section-appearance" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      title="Внешний вид"
      description="Цветовая тема интерфейса, яркость свечения 3D-ядра и скорость его анимации."
      :statusLabel="activeTheme.displayName"
      statusTone="accent"
      blockCountText="2 группы"
      :compactOnMobile="true"
      :icon="Palette"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <SettingsGroup
      indexLabel="01"
      title="Цвет и свечение"
      description="Выбор акцента интерфейса и яркости подсветки 3D-ядра."
      :badgeText="activeTheme.displayName"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="appearance.theme"
            data-setting-id="appearance.theme"
            label="Цветовая тема"
            description="Основной цвет акцента кнопок, выделения и подсветки ядра."
            data-search="цветовая тема color theme акцент accent реактор"
            layout="stacked"
          >
            <div class="flex flex-wrap items-center gap-2 w-full">
              <button
                v-for="theme in themes"
                :key="theme.id"
                type="button"
                @click="store.reactorColorTheme = theme.id"
                class="group inline-flex items-center gap-2 px-3 py-1.5 rounded-[8px] border transition cursor-pointer select-none text-left"
                :class="store.reactorColorTheme === theme.id
                  ? 'bg-[var(--arc-selected)] border-[var(--accent)] text-[var(--arc-text-primary)] shadow-sm'
                  : 'bg-[var(--arc-block)] border-[var(--arc-hairline)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
                :title="`${theme.displayName} (${theme.name})`"
              >
                <span
                  class="w-2.5 h-2.5 rounded-full shrink-0"
                  :style="{ backgroundColor: theme.color, boxShadow: `0 0 8px ${theme.color}` }"
                />
                <span class="text-xs font-mono" :class="store.reactorColorTheme === theme.id ? 'font-semibold text-[var(--arc-text-primary)]' : 'font-normal'">
                  {{ theme.displayName }}
                </span>
              </button>
            </div>
          </SettingsRow>

          <SettingsRow
            id="appearance.glow"
            data-setting-id="appearance.glow"
            label="Яркость свечения"
            description="Интенсивность света и плотности частиц в центре ядра."
            data-search="интенсивность свечения power intensity реактор reactor"
          >
            <div class="w-full sm:w-60 shrink-0">
              <ArcSlider
                v-model="reactorPowerPercent"
                :min="0"
                :max="150"
                :step="1"
                unit="%"
                :show-value="true"
              />
            </div>
          </SettingsRow>
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup
      indexLabel="02"
      title="Анимация и реакция на звук"
      description="Темп движения колец ядра и отклик свечения на голос."
      :badgeText="`${store.reactorSpeed}x · ${store.isAudioReactive ? 'Отклик ВКЛ' : 'Статично'}`"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="appearance.speed"
            data-setting-id="appearance.speed"
            label="Скорость анимации"
            description="Скорость вращения и пульсации колец 3D-ядра."
            data-search="скорость анимации speed rotation вращение реактор reactor"
          >
            <div class="w-full sm:w-60 shrink-0">
              <ArcSlider
                v-model="store.reactorSpeed"
                :min="0.5"
                :max="2.0"
                :step="0.1"
                unit="x"
                :show-value="true"
              />
            </div>
          </SettingsRow>

          <SettingsRow
            id="appearance.audio_reactive"
            data-setting-id="appearance.audio_reactive"
            label="Реакция на звук"
            description="Свечение колец пульсирует в такт голосу и системным звукам."
            data-search="аудио-реактивность audio reactive визуализация voice feedback"
          >
            <ArcToggle v-model="store.isAudioReactive" class="shrink-0" />
          </SettingsRow>
        </div>

        <div class="px-3.5 sm:px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]">
          <span class="text-xs font-mono text-[var(--arc-text-machine)] tracking-wide">Связанные разделы:</span>
          <div class="flex flex-wrap items-center gap-4">
            <CrossLink tab="system" sectionId="section-graphics" label="Качество и эффекты 3D-ядра" />
            <CrossLink tab="core" sectionId="section-widgets" label="Панели и виджеты" />
          </div>
        </div>
      </SettingsBlock>
    </SettingsGroup>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../../components/ui/ArcSlider.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import { Palette } from 'lucide-vue-next';

const store = useSettingsStore();

const reactorPowerPercent = computed({
  get: () => Math.round((store.reactorPower || 1) * 100),
  set: (val: number) => {
    store.reactorPower = val / 100;
  }
});

const themes = [
  { id: 'gold', displayName: 'Янтарный', name: 'PHOTON_AMBER', color: '#f59e0b' },
  { id: 'blue', displayName: 'Бирюзовый', name: 'PLASMA_CYAN', color: '#00d4ff' },
  { id: 'red', displayName: 'Красный', name: 'CRITICAL_RED', color: 'var(--status-err)' },
  { id: 'purple', displayName: 'Фиолетовый', name: 'SINGULARITY_PURPLE', color: '#a855f7' },
  { id: 'green', displayName: 'Изумрудный', name: 'HYPER_EMERALD', color: '#34d399' },
] as const;

const activeTheme = computed(() => {
  return themes.find(t => t.id === store.reactorColorTheme) || themes[2];
});

const summaryItems = computed<SummaryStripItem[]>(() => [
  {
    label: 'Тема',
    value: activeTheme.value.displayName,
    valueKind: 'prose',
    detail: 'Акцент интерфейса',
    tone: 'accent'
  },
  {
    label: 'Свечение',
    value: `${reactorPowerPercent.value}%`,
    valueKind: 'metric',
    detail: 'Яркость 3D-ядра',
    tone: reactorPowerPercent.value > 0 ? 'default' : 'off'
  },
  {
    label: 'Скорость',
    value: `${store.reactorSpeed}x`,
    valueKind: 'metric',
    detail: 'Вращение колец',
    tone: 'default'
  },
  {
    label: 'Звуковой отклик',
    value: store.isAudioReactive ? 'Включён' : 'Отключён',
    valueKind: 'prose',
    detail: store.isAudioReactive ? 'Пульсация в такт' : 'Статичное свечение',
    tone: store.isAudioReactive ? 'accent' : 'off'
  }
]);
</script>
