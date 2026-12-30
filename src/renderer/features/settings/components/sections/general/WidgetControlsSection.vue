<template>
  <section id="section-widgets" class="scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      :icon="Layout"
      title="Панели и виджеты"
      description="Готовые раскладки экрана, закрепление, приглушение и выбор отображаемых панелей."
      :statusLabel="`Включено: ${enabledWidgetsCount} из 5`"
      :statusTone="enabledWidgetsCount > 0 ? 'accent' : 'off'"
      blockCountText="3 группы"
      :compactOnMobile="true"
    />

    <SettingsGroup
      indexLabel="01"
      title="Раскладка экрана"
      description="Выбор набора панелей и защита от случайного сдвига."
      :badgeText="WIDGET_PRESETS[store.widgetPreset]?.label || 'Свой'"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="widgets.presets"
            label="Готовые профили"
            description="Переключение между минимальным, стандартным и полным набором панелей."
            data-search="пресеты раскладка виджетов minimal standard full custom"
            layout="stacked"
          >
            <div class="inline-flex flex-wrap items-center gap-1.5 w-full">
              <button
                v-for="(p, key) in WIDGET_PRESETS"
                :key="key"
                type="button"
                @click="applyPreset(key)"
                class="min-h-[44px] sm:min-h-[40px] px-3.5 py-1.5 rounded-[var(--radius-control,8px)] border text-left transition-colors cursor-pointer select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                :class="store.widgetPreset === key
                  ? 'bg-[var(--arc-selected)] border-[var(--accent)] text-[var(--arc-text-primary)]'
                  : 'bg-[var(--arc-well)] border-[var(--arc-hairline)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)]'"
                :aria-pressed="store.widgetPreset === key ? 'true' : 'false'"
              >
                <span class="text-xs font-sans font-semibold" :class="store.widgetPreset === key ? 'text-[var(--accent)]' : 'text-[var(--arc-text-primary)]'">
                  {{ p.label }}
                </span>
              </button>
            </div>
          </SettingsRow>

          <SettingsRow
            id="widgets.lock"
            label="Закрепить панели"
            description="Запретить перетаскивание виджетов, чтобы случайно не сдвинуть их."
            data-search="закрепить панели блокировка lock widgets"
          >
            <ArcToggle v-model="store.widgetsLocked" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.reset_positions"
            label="Вернуть позиции по умолчанию"
            description="Сбросить координаты всех панелей к исходным значениям."
            data-search="сбросить положение виджетов reset positions"
            layout="adaptive"
          >
            <button
              type="button"
              @click="resetPositions"
              class="flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-3.5 py-1.5 rounded-[var(--radius-control,8px)] bg-transparent hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] transition-colors font-sans text-xs font-medium text-[var(--arc-text-primary)] shrink-0 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            >
              <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)]" :class="{ 'animate-spin': isResetting }" />
              <span>Сбросить</span>
            </button>
          </SettingsRow>
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup
      indexLabel="02"
      title="Фоновое приглушение"
      description="Снижать яркость неактивных панелей, чтобы не отвлекать от центра экрана."
      :badgeText="store.widgetsDim ? `${store.widgetDimOpacity}%` : 'Выкл.'"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="widgets.dim"
            label="Приглушать неактивные виджеты"
            description="Полная яркость возвращается при наведении курсора."
            data-search="приглушать виджеты прозрачность затемнение widgets dim"
          >
            <ArcToggle v-model="store.widgetsDim" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            v-if="store.widgetsDim"
            id="widgets.dim_opacity"
            label="Яркость в фоне"
            description="Прозрачность панелей, когда вы с ними не работаете."
            data-search="яркость в фоне opacity widgets"
            layout="adaptive"
          >
            <div class="w-full sm:w-60 shrink-0">
              <ArcSlider
                v-model="store.widgetDimOpacity"
                :min="10"
                :max="100"
                :step="5"
                unit="%"
                :show-value="true"
              />
            </div>
          </SettingsRow>
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup
      indexLabel="03"
      title="Какие панели показывать"
      description="Включение отдельных виджетов и адрес VK Музыки."
      :badgeText="`${enabledWidgetsCount} / 5`"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="widgets.module.music"
            label="Музыкальный хаб"
            description="Плеер, визуализатор трека и VK Музыка."
            data-search="музыкальный хаб music player vk"
          >
            <ArcToggle v-model="store.showMusicWidget" @update:model-value="onCustomChange" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.module.music_url"
            data-setting-id="widgets.module.music_url"
            label="Ссылка на VK Музыку"
            description="Адрес плейлиста или аудиозаписей для музыкального виджета."
            data-search="vk music вк музыка интеграция плейлист виджет ссылка url"
            layout="adaptive"
          >
            <div class="w-full sm:w-72 max-w-full">
              <input
                v-model="store.vkAudioUrl"
                type="text"
                placeholder="https://vk.ru/audios..."
                class="w-full min-h-[44px] sm:min-h-[40px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] px-3 py-1.5 text-xs font-mono text-[var(--arc-text-primary)] focus:outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--arc-text-muted)]"
              />
            </div>
          </SettingsRow>

          <SettingsRow
            id="widgets.module.music_autohide"
            data-setting-id="widgets.module.music_autohide"
            label="Скрывать на паузе"
            description="Автоматически убирать музыкальную панель, когда трек остановлен."
            data-search="скрывать на паузе autohide музыкальный виджет vk"
          >
            <ArcToggle v-model="store.autoHideMusicWidget" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.module.hud"
            label="Системный монитор"
            description="Нагрузка CPU, память и активные потоки."
            data-search="технический hud телеметрия cpu ram"
          >
            <ArcToggle v-model="store.showTechnicalHUD" @update:model-value="onCustomChange" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.module.timeline"
            label="Лента действий ИИ"
            description="Список последних задач, команд и событий."
            data-search="таймлайн ии действий timeline events"
          >
            <ArcToggle v-model="store.showTimelineWidget" @update:model-value="onCustomChange" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.module.router"
            label="Схема маршрутизатора"
            description="Наглядная схема выбора моделей для запросов."
            data-search="схема умного роутера smart router widget"
          >
            <ArcToggle v-model="store.showSmartRouterWidget" @update:model-value="onCustomChange" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="widgets.module.fps"
            label="Счётчик FPS"
            description="Компактное показание частоты кадров 3D-сцены."
            data-search="fps оверлей frames per second webgl"
          >
            <ArcToggle v-model="store.showFpsOverlay" @update:model-value="onCustomChange" class="shrink-0" />
          </SettingsRow>
        </div>
      </SettingsBlock>

      <WidgetDimensionsBlock :sizes="store.widgetSizes" @select="setWidgetSize" />
    </SettingsGroup>
  </section>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../../components/ui/ArcSlider.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import WidgetDimensionsBlock from './WidgetDimensionsBlock.vue';
import { Layout, RefreshCw } from 'lucide-vue-next';
import { WIDGET_PRESETS, type WidgetPresetKey } from '../../../../../components/widgets/presets';

const store = useSettingsStore();
const isResetting = ref(false);

const enabledWidgetsCount = computed(() => {
  return [
    store.showMusicWidget,
    store.showTechnicalHUD,
    store.showTimelineWidget,
    store.showSmartRouterWidget,
    store.showFpsOverlay
  ].filter(Boolean).length;
});

const applyPreset = (key: WidgetPresetKey) => {
  const p = WIDGET_PRESETS[key];
  if (!p) return;
  store.widgetPreset = key;

  if (key !== 'custom') {
    store.showTechnicalHUD = p.widgets.showTechnicalHUD;
    store.showTimelineWidget = p.widgets.showTimelineWidget;
    store.showSmartRouterWidget = p.widgets.showSmartRouterWidget;
    store.showMusicWidget = p.widgets.showMusicWidget;
    store.showFpsOverlay = p.widgets.showFpsOverlay;

    store.widgetSizes = { ...p.sizes };
    store.widgetCompact = { ...p.compact };
    if (p.modes) {
      store.widgetModes = { ...p.modes };
    }
  }
};

const onCustomChange = () => {
  store.widgetPreset = 'custom';
};

const setWidgetSize = (widgetKey: string, size: 'S' | 'M' | 'L') => {
  store.widgetSizes[widgetKey] = size;
  onCustomChange();
};

const resetPositions = () => {
  isResetting.value = true;
  store.resetWidgetPositions();
  store.triggerSyncToast('Позиции виджетов сброшены', () => {}, false, { hideAction: true });

  setTimeout(() => {
    isResetting.value = false;
  }, 600);
};
</script>
