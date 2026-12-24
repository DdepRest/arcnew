<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../stores/settings.store';
import { useUIStore } from '../../../../stores/ui.store';
import { useSttStatus } from '../../composables/useSttStatus';
import { computeSttSubsystemStatus } from '../../logic/voice-status';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsBlock from '../primitives/SettingsBlock.vue';
import SettingsDisclosure from '../primitives/SettingsDisclosure.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../primitives/SettingsSummaryStrip.vue';
import CrossLink from '../primitives/CrossLink.vue';
import SttEngineSelector from './stt/SttEngineSelector.vue';
import SttProcessing from './stt/SttProcessing.vue';
import SttCorrectionsManager from './SttCorrectionsManager.vue';
import { Mic } from 'lucide-vue-next';

const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const isElectronMode = typeof window !== 'undefined' && Boolean((window as any).api);

const {
  sttEngineReady,
  activeEngineName,
  sttStatusChecked,
  sttStatusChecking,
  sttLastError,
  sttModelsInstalled,
  sttMissingReason,
  sttSetupState
} = useSttStatus();

const sttStatus = computed(() =>
  computeSttSubsystemStatus({
    sttProvider: settingsStore.sttProvider,
    sttEngine: settingsStore.sttEngine,
    sttModel: settingsStore.sttModel,
    isElectronAvailable: isElectronMode,
    sttStatusChecked: sttStatusChecked.value,
    sttStatusChecking: sttStatusChecking.value,
    sttEngineReady: sttEngineReady.value,
    activeEngineName: activeEngineName.value,
    loadingProgress: uiStore.sttLoadingProgress,
    lastError: sttLastError.value,
    modelsInstalled: sttModelsInstalled.value,
    missingReason: sttMissingReason.value,
    setupState: sttSetupState.value
  })
);

const summaryItems = computed<SummaryStripItem[]>(() => [
  {
    label: 'Движок',
    value: sttStatus.value.providerDisplay,
    valueKind: 'prose',
    detail: sttStatus.value.providerDetail,
    tone: settingsStore.sttProvider ? 'accent' : 'off'
  },
  {
    label: 'Готовность',
    value: sttStatus.value.readinessLabel,
    valueKind: 'prose',
    detail: `${settingsStore.sttModel || 'gigaam-ctc'} · ${sttStatus.value.readinessDetail}`,
    tone: sttStatus.value.readinessTone
  },
  {
    label: 'Постобработка ИИ',
    value: settingsStore.aiPreprocessEnabled ? 'Включена' : 'Выключена',
    valueKind: 'prose',
    detail: 'Пунктуация и исправления',
    tone: settingsStore.aiPreprocessEnabled ? 'accent' : 'off'
  },
  {
    label: 'Словарь замен',
    value: `${Object.keys(settingsStore.sttCorrections || {}).length} правил`,
    valueKind: 'metric',
    detail: 'Личные исправления',
    tone: 'default'
  }
]);
</script>

<template>
  <section id="section-stt" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Голос"
      title="Распознавание речи (STT)"
      description="Преобразование вашего голоса в текст, автоматическая пунктуация и словарь исправлений."
      :statusLabel="sttStatus.headerLabel"
      :statusTone="sttStatus.headerTone"
      blockCountText="3 группы"
      :compactOnMobile="true"
      :icon="Mic"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div id="section-stt-content" class="flex flex-col gap-8">
      <SettingsGroup
        indexLabel="01"
        title="Движок распознавания"
        description="Выбор сервиса и модели, которая переводит речь в текст."
        :badgeText="settingsStore.sttModel || 'gigaam-ctc'"
      >
        <SettingsBlock>
          <SttEngineSelector />
          <div
            v-if="sttStatus.setupState === 'missing' || sttStatus.setupState === 'consent_required'"
            class="px-3.5 sm:px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]"
          >
            <span class="text-xs font-mono text-[var(--status-warn)]">
              {{ sttStatus.readinessDetail }}
            </span>
            <CrossLink tab="intelligence" sectionId="section-models" label="Установить модели STT в разделе «Модели»" />
          </div>
        </SettingsBlock>
      </SettingsGroup>

      <SettingsGroup
        indexLabel="02"
        title="Обработка текста"
        description="Автоматическая расстановка знаков препинания и правка оговорок."
        :badgeText="settingsStore.aiPreprocessEnabled ? 'ИИ ВКЛ' : 'Без правки'"
      >
        <SettingsBlock>
          <SttProcessing />

          <div class="px-3.5 sm:px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]">
            <span class="text-xs text-[var(--arc-text-hint)]">
              Выбор микрофона, калибровка шума и слова активации:
            </span>
            <CrossLink tab="voice" sectionId="section-voice-audio" label="Открыть «Микрофон и активация»" />
          </div>
        </SettingsBlock>
      </SettingsGroup>

      <SettingsGroup
        indexLabel="03"
        title="Словарь исправлений"
        description="Замена частых ошибок распознавания и ваших терминов."
        :badgeText="`${Object.keys(settingsStore.sttCorrections || {}).length} правил`"
      >
        <SettingsDisclosure
          id="stt-corrections-disclosure"
          title="Открыть словарь автозамен"
          description="Редкие правила замены слов и специальных названий после распознавания."
          :badgeText="`${Object.keys(settingsStore.sttCorrections || {}).length} пар`"
          testId="stt-corrections-disclosure"
        >
          <div id="stt.corrections" data-setting-id="stt.corrections" data-search="словарь исправлений corrections dictionary автозамена" class="p-3 sm:p-4 flex flex-col gap-2">
            <SttCorrectionsManager data-search="словарь исправлений corrections dictionary автозамена" />
          </div>
        </SettingsDisclosure>
      </SettingsGroup>
    </div>
  </section>
</template>
