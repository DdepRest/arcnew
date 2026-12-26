<template>
  <section id="section-performance" class="scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система"
      title="Производительность"
      description="Ограничение частоты кадров, выбор профиля графики и синхронизация с экраном."
      :statusLabel="store.targetFps === 'auto' ? 'FPS: авто' : `Лимит: ${store.targetFps} FPS`"
      statusTone="accent"
      blockCountText="1 группа"
      :compactOnMobile="true"
      :icon="Gauge"
    />

    <SettingsGroup
      indexLabel="01"
      title="Частота кадров и плавность"
      description="Снизьте FPS, чтобы уменьшить нагрев и шум вентиляторов, или выберите готовый профиль."
      :badgeText="store.targetFps === 'auto' ? 'Авто FPS' : `${store.targetFps} FPS`"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="system.perf.target_fps"
            layout="adaptive"
            label="Целевая частота кадров (FPS)"
            description="Лимит кадров 3D-сцены для снижения нагрузки на видеокарту."
            data-search="целевая частота кадров target fps частота кадров 30 60 auto ограничение gpu"
          >
            <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-well)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
              <button
                v-for="fps in ['30', '60', 'auto'] as const"
                :key="fps"
                type="button"
                @click="store.targetFps = fps"
                class="min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-[7px] text-xs transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                :class="[
                  fps === 'auto' ? 'font-sans' : 'font-mono tabular-nums',
                  store.targetFps === fps
                    ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
                    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'
                ]"
                :aria-pressed="store.targetFps === fps ? 'true' : 'false'"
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
            <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-well)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
              <button
                v-for="q in presetOrder"
                :key="q"
                type="button"
                @click="store.applyGraphicsPreset(q)"
                class="min-h-[44px] sm:min-h-[36px] px-2.5 py-1 rounded-[7px] text-xs font-sans transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                :class="store.graphicsPreset === q
                  ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
                  : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
                :aria-pressed="store.graphicsPreset === q ? 'true' : 'false'"
              >
                {{ presetMeta[q].titleRu }}
              </button>
            </div>
          </SettingsRow>

          <SettingsRow
            id="system.perf.fps_overlay"
            layout="adaptive"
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
                class="text-xs font-sans font-medium text-[var(--status-warn)]"
              >
                Требуется перезапуск
              </span>
              <ArcToggle v-model="store.disableVsync" />
            </div>
          </SettingsRow>
        </div>

        <template #footer>
          <CrossLink tab="system" sectionId="section-graphics" label="Тонкая настройка 3D-ядра" description="MSAA, PBR-текстуры, тени и Bloom" />
        </template>
      </SettingsBlock>
    </SettingsGroup>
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
    ? 'Изменение применится после перезапуска приложения.'
    : 'Может убрать подёргивания на мониторах с переменной частотой обновления.'
);
</script>
