<template>
  <section id="section-performance" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система · Подсистема 02"
      title="Производительность"
      description="Параметры графического рендеринга, ограничение частоты кадров (FPS) и оптимизация под оборудование."
      :statusLabel="store.targetFps === 'auto' ? 'FPS: АВТО' : `ЛИМИТ: ${store.targetFps} FPS`"
      statusTone="accent"
      blockCountText="1 функциональная группа"
      :icon="Gauge"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div class="flex flex-col gap-7">
      <SettingsGroup
        indexLabel="01"
        title="Частота кадров и кадровая синхронизация"
        description="Управление лимитом FPS, быстрыми профилями рендера и вертикальной синхронизацией GPU"
        :badgeText="store.targetFps === 'auto' ? 'Авто FPS' : `${store.targetFps} FPS`"
      >
        <SettingsBlock title="Графика и Частота кадров" subtitle="Ограничение частоты обновления">
          <SettingsRow
            id="system.perf.target_fps"
            label="Целевая частота кадров (Target FPS)"
            description="Ограничение максимального FPS для снижения нагрева GPU и энергопотребления."
            data-search="целевая частота кадров target fps частота кадров 30 60 auto ограничение gpu"
          >
            <div
              class="inline-flex gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]"
              :style="{ boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.65)' }"
            >
              <button
                v-for="fps in ['30', '60', 'auto'] as const"
                :key="fps"
                type="button"
                @click="store.targetFps = fps"
                class="px-3 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer"
                :class="store.targetFps === fps
                  ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
                  : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
              >
                {{ fps === 'auto' ? 'Авто' : fps + ' FPS' }}
              </button>
            </div>
          </SettingsRow>

          <SettingsRow
            id="system.perf.gfx_quality"
            layout="stacked"
            label="Быстрый шаблон графики реактора"
            description="Глобальный профиль рендеринга (Экономичный, Сбалансированный, Высокая чёткость, Кинематографичный, Ультра-эталон)."
            data-search="качество графики реактора graphics quality eco balanced highfidelity cinematic ultra экономичный сбалансированный высокая четкость кинематографичный ультра low medium high"
          >
            <div class="flex flex-wrap items-center justify-between gap-2 w-full">
              <div
                class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]"
                :style="{ boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.65)' }"
              >
                <button
                  v-for="q in presetOrder"
                  :key="q"
                  type="button"
                  @click="store.applyGraphicsPreset(q)"
                  class="px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer"
                  :class="store.graphicsPreset === q
                    ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
                    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
                >
                  {{ presetMeta[q].titleRu }}
                </button>
              </div>
              <CrossLink tab="system" sectionId="section-graphics" label="Тонкая настройка 3D-Ядра" />
            </div>
          </SettingsRow>

          <SettingsRow
            id="system.perf.fps_overlay"
            label="Показывать оверлей FPS на экране"
            description="Плавающий счётчик частоты кадров настраивается в панели виджетов."
            data-search="показывать оверлей fps на экране виджет fps overlay счетчик"
          >
            <CrossLink tab="core" sectionId="section-widgets" label="Виджет FPS" />
          </SettingsRow>

          <SettingsRow
            id="system.perf.vsync"
            label="Отключить вертикальную синхронизацию (VSync)"
            :description="vsyncDescription"
            data-search="отключить вертикальную синхронизацию vsync вертикальная синхронизация микрофризы перезапуск"
          >
            <div class="flex items-center gap-3">
              <span
                v-if="store.vsyncRestartRequired"
                class="text-[11px] font-mono text-[var(--status-warn)]"
              >
                Требуется перезапуск
              </span>
              <ArcToggle v-model="store.disableVsync" />
            </div>
          </SettingsRow>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { GRAPHICS_PRESET_ORDER, GRAPHICS_PRESET_META } from '../../../logic/graphics-presets';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { Gauge } from 'lucide-vue-next';

const store = useSettingsStore();
const presetOrder = GRAPHICS_PRESET_ORDER;
const presetMeta = GRAPHICS_PRESET_META;

const activePresetLabel = computed(() => presetMeta[store.graphicsPreset]?.titleRu || presetMeta.Balanced.titleRu);
const vsyncDescription = computed(() =>
  store.vsyncRestartRequired
    ? 'Изменение VSync применяется только при запуске приложения — требуется перезапуск.'
    : 'Может устранить микрофризы на некоторых мониторах с переменной частотой.'
);

const summaryItems = computed<SummaryStripItem[]>(() => [
  { label: 'Целевой FPS', value: store.targetFps === 'auto' ? 'Авто' : store.targetFps === 'unlimited' ? 'Без лимита' : `${store.targetFps} FPS`, tone: 'accent', detail: 'Лимит планировщика RAF' },
  { label: 'Шаблон графики', value: activePresetLabel.value, tone: 'default', detail: 'Активный профиль 3D' },
  {
    label: 'Синхронизация VSync',
    value: store.disableVsync ? 'Отключена' : 'Включена',
    tone: store.vsyncRestartRequired || store.disableVsync ? 'warn' : 'default',
    detail: store.vsyncRestartRequired ? 'Требуется перезапуск' : 'Кадровый буфер GPU'
  },
  { label: 'Оверлей телеметрии', value: store.showTechnicalHUD ? 'Видим' : 'Скрыт', tone: store.showTechnicalHUD ? 'default' : 'off', detail: 'Прибор ЯДРО в доке' },
]);
</script>
