<template>
  <section id="section-quick" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      title="Быстрые настройки"
      description="Главные переключатели озвучки, автозапуска, экономии ресурсов и работы в фоне."
      :statusLabel="activeCount > 0 ? `АКТИВНО: ${activeCount}/4` : 'БАЗОВЫЙ РЕЖИМ'"
      :statusTone="activeCount > 0 ? 'accent' : 'off'"
      blockCountText="2 группы"
      :compactOnMobile="true"
      :icon="Zap"
    />

    <SettingsGroup
      indexLabel="01"
      title="Основные переключатели"
      description="Параметры, к которым чаще всего обращаются в повседневной работе."
      :badgeText="`${activeCount} из 4 включено`"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="quick.autospeak"
            data-setting-id="quick.autospeak"
            label="Авто-озвучка ответов"
            description="Произносить ответы ассистента вслух сразу после получения сообщения."
            data-search="авто-озвучка ответов auto speak голос voice tts озвучивание диалог"
          >
            <ArcToggle v-model="settingsStore.autoSpeak" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="quick.autostart"
            data-setting-id="quick.autostart"
            label="Автозапуск A.R.C."
            description="Открывать приложение автоматически при входе в Windows."
            tech="HKCU\Run"
            data-search="автозапуск autostart windows система boot"
          >
            <ArcToggle v-model="settingsStore.autoStart" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="quick.ecomode"
            data-setting-id="quick.ecomode"
            label="Эко-режим"
            description="Ограничить частоту кадров 3D-сцены до 30 FPS для снижения нагрузки на видеокарту."
            data-search="эко eco mode энергосбережение батарея fps"
          >
            <ArcToggle
              :model-value="isEcoActive"
              @update:model-value="(val: boolean) => { settingsStore.ecoMode = val ? 'auto' : 'off'; }"
              class="shrink-0"
            />
          </SettingsRow>

          <SettingsRow
            id="quick.background"
            data-setting-id="quick.background"
            label="Работа в фоне"
            description="Оставлять голос и горячие клавиши активными после сворачивания в трей."
            data-search="фон background трей работа в фоне tray"
          >
            <ArcToggle v-model="settingsStore.runInBackground" class="shrink-0" />
          </SettingsRow>
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup
      indexLabel="02"
      title="Переход к разделам"
      description="Быстрые ссылки на часто используемые настройки."
      badgeText="6 разделов"
    >
      <SettingsBlock>
        <div class="divide-y divide-[var(--arc-divider)]">
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Palette class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="core" sectionId="section-appearance" label="Цветовая тема и анимация ядра" class="flex-1 justify-between text-xs" />
          </div>
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Layout class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="core" sectionId="section-widgets" label="Расположение панелей и виджетов" class="flex-1 justify-between text-xs" />
          </div>
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Brain class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="intelligence" sectionId="section-routing" label="Выбор и приоритеты моделей ИИ" class="flex-1 justify-between text-xs" />
          </div>
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Gauge class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="system" sectionId="section-performance" label="Производительность и лимит FPS" class="flex-1 justify-between text-xs" />
          </div>
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Volume2 class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="voice" sectionId="section-voice-audio" label="Микрофон, чувствительность и активация" class="flex-1 justify-between text-xs" />
          </div>
          <div class="flex items-center gap-3 px-3.5 sm:px-5 py-2.5 hover:bg-[var(--arc-hover)] transition-colors">
            <Zap class="w-4 h-4 text-[var(--arc-text-muted)] shrink-0" />
            <CrossLink tab="intelligence" sectionId="section-providers" label="Провайдеры ИИ и ключи доступа" class="flex-1 justify-between text-xs" />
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
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import { Gauge, Palette, Layout, Zap, Brain, Volume2 } from 'lucide-vue-next';

const settingsStore = useSettingsStore();

const isEcoActive = computed(() => settingsStore.ecoMode === 'always' || settingsStore.ecoMode === 'auto');

const activeCount = computed(() => {
  return [
    settingsStore.autoSpeak,
    settingsStore.autoStart,
    isEcoActive.value,
    settingsStore.runInBackground
  ].filter(Boolean).length;
});
</script>
