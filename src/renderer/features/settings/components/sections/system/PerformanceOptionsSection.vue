<template>
  <section id="section-performance" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система"
      title="Производительность"
      description="Ограничение частоты кадров, выбор шаблона графики и синхронизация с экраном."
      :statusLabel="store.targetFps === 'auto' ? 'FPS: АВТО' : `ЛИМИТ: ${store.targetFps} FPS`"
      statusTone="accent"
      blockCountText="1 группа"
      :compactOnMobile="true"
      :icon="Gauge"
    />

    <div class="flex flex-col gap-7">
      <SettingsGroup
        indexLabel="01"
        title="Частота кадров и плавность"
        description="Ограничьте FPS, чтобы снизить нагрев и шум вентиляторов, или выберите профиль графики."
        :badgeText="store.targetFps === 'auto' ? 'Авто FPS' : `${store.targetFps} FPS`"
      >
        <SettingsBlock title="Частота кадров и профиль" subtitle="Баланс между плавностью и нагрузкой">
          <SettingsRow
            id="system.perf.target_fps"
            label="Целевая частота кадров (FPS)"
            description="Лимит кадров 3D-сцены для снижения нагрузки на видеокарту."
            data-search="целевая частота кадров target fps частота кадров 30 60 auto ограничение gpu"
          >
            <div
              class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]"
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
            label="Профиль качества графики"
            description="Готовый набор настроек 3D-ядра от экономичного до максимального."
            data-search="качество графики реактора graphics quality eco balanced highfidelity cinematic ultra экономичный сбалансированный высокая четкость кинематографичный ультра low medium high"
          >
            <div class="flex flex-wrap items-center justify-between gap-2 w-full">
              <div
                class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]"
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
              <CrossLink tab="system" sectionId="section-graphics" label="Тонкая настройка 3D-ядра" />
            </div>
          </SettingsRow>

          <SettingsRow
            id="system.perf.fps_overlay"
            label="Счётчик FPS на экране"
            description="Отображение частоты кадров включается в разделе панелей и виджетов."
            data-search="показывать оверлей fps на экране виджет fps overlay счетчик"
          >
            <CrossLink tab="core" sectionId="section-widgets" label="Открыть «Панели и виджеты»" />
          </SettingsRow>

          <SettingsRow
            id="system.perf.vsync"
            label="Отключить VSync"
            :description="vsyncDescription"
            termTitle="Вертикальная синхронизация"
            data-search="отключить вертикальную синхронизацию vsync вертикальная синхронизация микрофризы перезапуск"
          >
            <div class="flex flex-wrap items-center gap-3">
              <span
                v-if="store.vsyncRestartRequired"
                class="text-xs font-mono text-[var(--status-warn)]"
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
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { Gauge } from 'lucide-vue-next';

const store = useSettingsStore();
const presetOrder = GRAPHICS_PRESET_ORDER;
const presetMeta = GRAPHICS_PRESET_META;

const vsyncDescription = computed(() =>
  store.vsyncRestartRequired
    ? 'Изменение VSync применится после перезапуска приложения.'
    : 'Может убрать подёргивания на мониторах с переменной частотой обновления.'
);
</script>
