<template>
  <section id="section-quick" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      title="Быстрые настройки"
      description="Главные переключатели озвучки, автозапуска, экономии ресурсов и работы в фоне."
      :statusLabel="activeCount > 0 ? `Активно: ${activeCount} из 4` : 'Базовый режим'"
      :statusTone="activeCount > 0 ? 'accent' : 'off'"
      blockCountText="4 параметра"
      :compactOnMobile="true"
      :icon="Zap"
    />

    <SettingsGroup
      indexLabel="01"
      title="Повседневные переключатели"
      description="Параметры, к которым чаще всего обращаются при работе."
      :badgeText="`${activeCount} / 4`"
    >
      <SettingsBlock variant="plain">
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="quick.autospeak"
            data-setting-id="quick.autospeak"
            label="Авто-озвучка ответов"
            description="Произносить ответы ассистента вслух сразу после получения."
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
            description="Ограничить частоту кадров 3D-сцены до 30 FPS для экономии ресурсов."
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

    <div class="pt-4 border-t border-[var(--arc-divider)] flex flex-col gap-2.5">
      <span class="text-xs font-sans text-[var(--arc-text-hint)]">
        Быстрые переходы:
      </span>
      <nav aria-label="Быстрые переходы к разделам настроек" class="flex flex-wrap items-center gap-x-5 gap-y-2">
        <CrossLink tab="core" sectionId="section-appearance" label="Внешний вид" />
        <CrossLink tab="core" sectionId="section-widgets" label="Панели и виджеты" />
        <CrossLink tab="intelligence" sectionId="section-routing" label="Маршрутизация ИИ" />
        <CrossLink tab="intelligence" sectionId="section-providers" label="Провайдеры ИИ" />
        <CrossLink tab="system" sectionId="section-performance" label="Производительность" />
        <CrossLink tab="voice" sectionId="section-voice-audio" label="Микрофон и активация" />
      </nav>
    </div>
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
import { Zap } from 'lucide-vue-next';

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
