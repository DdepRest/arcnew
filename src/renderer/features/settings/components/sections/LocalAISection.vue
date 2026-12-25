<script setup lang="ts">
import { computed } from 'vue';
import { useLocalAIEngine } from '../../composables/useLocalAIEngine';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsBlock from '../primitives/SettingsBlock.vue';
import SettingsRow from '../primitives/SettingsRow.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../primitives/SettingsSummaryStrip.vue';
import SettingsNotice from '../primitives/SettingsNotice.vue';
import StatusBadge from '../primitives/StatusBadge.vue';
import CrossLink from '../primitives/CrossLink.vue';
import ArcToggle from '../../../../components/ui/ArcToggle.vue';
import BuiltinModelCard from './localAI/BuiltinModelCard.vue';
import OllamaEngineCard from './localAI/OllamaEngineCard.vue';
import { Cpu } from 'lucide-vue-next';

import { formatCheckedAtTime } from '../../logic/provider-validation';

const {
  settingsStore,
  downloadStore,
  isOllamaOnline,
  checkingOllama,
  isBuiltinDownloaded,
  checkingBuiltin,
  builtinCheckError,
  downloadingBuiltin,
  lastOllamaModel,
  verifiedInference,
  isCurrentTargetVerified,
  isTargetVerified,
  isRunningTestInference,
  testInferenceOutput,
  testInferenceError,
  translations,
  computedModelSizeEstimate,
  formatBytes,
  checkOllama,
  downloadBuiltin,
  runTestInference
} = useLocalAIEngine();

const isBuiltinSelected = computed(() => settingsStore.localLLMModel === 'builtin');

const localHeaderStatus = computed(() => {
  if (!settingsStore.useLocalLLM) {
    return { label: 'ОТКЛЮЧЕН', tone: 'off' as const };
  }
  if (isBuiltinSelected.value) {
    if (downloadingBuiltin.value || downloadStore.isDownloading) {
      return { label: `ЗАГРУЗКА (${downloadStore.progressPercent}%)`, tone: 'warn' as const };
    }
    if (checkingBuiltin.value) return { label: 'ПРОВЕРКА GGUF...', tone: 'warn' as const };
    if (builtinCheckError.value) return { label: 'ОШИБКА GGUF', tone: 'err' as const };
    if (isCurrentTargetVerified.value) return { label: 'GGUF ПРОВЕРЕН', tone: 'ok' as const };
    return isBuiltinDownloaded.value
      ? { label: 'GGUF УСТАНОВЛЕН', tone: 'warn' as const }
      : { label: 'ТРЕБУЕТСЯ ЗАГРУЗКА', tone: 'warn' as const };
  }
  if (checkingOllama.value) return { label: 'ОПРОС OLLAMA...', tone: 'warn' as const };
  if (isOllamaOnline.value && isCurrentTargetVerified.value) return { label: 'OLLAMA ПРОВЕРЕН', tone: 'ok' as const };
  return isOllamaOnline.value
    ? { label: 'СЕРВЕР OLLAMA ОНЛАЙН', tone: 'warn' as const }
    : { label: 'OLLAMA ОФЛАЙН', tone: 'err' as const };
});

const selectedModelDisplay = computed(() => {
  if (isBuiltinSelected.value) {
    return (settingsStore.builtinLLMModel || 'LFM3-1.7B-Q4_K_M.gguf').replace('.gguf', '');
  }
  return lastOllamaModel.value || settingsStore.localLLMModel || 'llama3.2';
});

const engineReadinessDisplay = computed(() => {
  if (isBuiltinSelected.value) {
    if (downloadingBuiltin.value || downloadStore.isDownloading) {
      return { text: `Скачивание ${downloadStore.progressPercent}%`, tone: 'warn' as const };
    }
    if (checkingBuiltin.value) {
      return { text: 'Проверка файлов...', tone: 'warn' as const };
    }
    if (builtinCheckError.value) {
      return { text: 'Ошибка проверки', tone: 'err' as const };
    }
    if (isCurrentTargetVerified.value && verifiedInference.value) {
      const t = formatCheckedAtTime(verifiedInference.value.checkedAt);
      return { text: t ? `Инференс проверен (${t})` : 'Инференс проверен', tone: 'ok' as const };
    }
    return isBuiltinDownloaded.value
      ? { text: 'Веса на диске · тест не выполнен', tone: 'warn' as const }
      : { text: 'Веса не скачаны', tone: 'warn' as const };
  }
  if (checkingOllama.value) {
    return { text: 'Проверка порта 11434...', tone: 'warn' as const };
  }
  if (!isOllamaOnline.value) {
    return { text: 'Сервер недоступен', tone: 'err' as const };
  }
  if (isCurrentTargetVerified.value && verifiedInference.value) {
    const t = formatCheckedAtTime(verifiedInference.value.checkedAt);
    return { text: t ? `Сервер + инференс OK (${t})` : 'Сервер + инференс OK', tone: 'ok' as const };
  }
  return { text: 'Сервер онлайн · модель не проверена', tone: 'warn' as const };
});

const summaryItems = computed<SummaryStripItem[]>(() => [
  {
    label: 'Локальный контур',
    value: settingsStore.useLocalLLM ? 'АКТИВЕН' : 'ОТКЛЮЧЕН',
    valueKind: 'code',
    tone: settingsStore.useLocalLLM ? 'ok' : 'off'
  },
  {
    label: 'Выбранный движок',
    value: isBuiltinSelected.value ? 'Встроенный GGUF' : 'Внешний Ollama',
    valueKind: 'prose',
    tone: 'default'
  },
  {
    label: 'Активная модель',
    value: selectedModelDisplay.value,
    valueKind: 'code',
    tone: 'default'
  },
  {
    label: 'Готовность рантайма',
    value: engineReadinessDisplay.value.text,
    valueKind: 'prose',
    tone: engineReadinessDisplay.value.tone
  }
]);
</script>

<template>
  <section id="section-local-ai" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)] font-sans">
    <!-- Уровень 1: Workspace Header + Сводка локального контура -->
    <SettingsSectionHeader 
      variant="workspace"
      categoryLabel="Интеллект"
      title="Локальный ИИ" 
      description="Запуск языковых моделей прямо на вашем компьютере: встроенный движок GGUF и сервер Ollama."
      :statusLabel="localHeaderStatus.label"
      :statusTone="localHeaderStatus.tone"
      blockCountText="2 движка"
      :compactOnMobile="true"
      :icon="Cpu" 
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <SettingsGroup
      indexLabel="01"
      title="Управление локальным ИИ"
      description="Включение обработки запросов на вашем ПК и разрешение фоновой загрузки моделей."
    >
      <SettingsBlock variant="plain">
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="localai.master"
            label="Включить локальный ИИ"
            description="Обрабатывать запросы на процессоре или видеокарте без отправки в интернет."
            data-search="локальный движок use local llm offline офлайн"
          >
            <template #badge>
              <StatusBadge :status="settingsStore.useLocalLLM ? 'ok' : 'off'" :label="settingsStore.useLocalLLM ? 'АКТИВЕН' : 'ВЫКЛЮЧЕН'" />
            </template>
            <ArcToggle 
              v-model="settingsStore.useLocalLLM" 
              data-setting-id="localai.master"
            />
          </SettingsRow>

          <SettingsRow
            id="localai.autoDownloadLargeModels"
            label="Автозагрузка больших моделей (> 500 МБ)"
            description="Автоматически скачивать локальные модели в фоне, если облако недоступно."
            data-search="автоскачивание больших моделей auto download large models 500mb"
            data-setting-id="localai.autoDownloadLargeModels"
          >
            <ArcToggle 
              v-model="settingsStore.autoDownloadLargeModels" 
            />
          </SettingsRow>
        </div>

        <div class="px-1 sm:px-0 pt-3.5 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3">
          <span class="text-xs font-sans text-[var(--arc-text-hint)]">
            Приоритет «Облако ↔ Локальная» и офлайн-режим задаются в маршрутизации.
          </span>
          <CrossLink 
            label="Приоритеты и офлайн-режим" 
            tab="intelligence" 
            sectionId="section-routing" 
          />
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup
      indexLabel="02"
      title="Движки и проверка работы"
      description="Выберите встроенный движок GGUF или внешний сервер Ollama."
      :badgeText="isBuiltinSelected ? 'Выбран: GGUF' : 'Выбран: Ollama'"
    >
      <SettingsNotice v-if="!settingsStore.useLocalLLM" tone="info">
        <div class="flex flex-wrap items-center justify-between gap-2.5">
          <span>Локальный ИИ сейчас выключен. Выбор движка ниже включит его автоматически.</span>
          <button
            type="button"
            @click="settingsStore.useLocalLLM = true"
            class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 rounded-[8px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-primary)] cursor-pointer shrink-0 transition"
          >
            Включить
          </button>
        </div>
      </SettingsNotice>

      <!-- Две колонки рядом на широких экранах (xl:grid-cols-2) -->
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch" :class="{ 'opacity-85': !settingsStore.useLocalLLM }">
        <!-- Модуль 1: Встроенный GGUF -->
        <BuiltinModelCard 
          id="settings.localai.builtin_engine"
          data-setting-id="settings.localai.builtin_engine"
          data-search="выбор локальной модели local llm model webgpu builtin встроенный движок gguf" 
          :settingsStore="settingsStore"
          :downloadStore="downloadStore"
          :translations="translations"
          :isBuiltinDownloaded="isBuiltinDownloaded"
          :checkingBuiltin="checkingBuiltin"
          :builtinCheckError="builtinCheckError"
          :isBuiltinVerified="isTargetVerified('builtin', settingsStore.builtinLLMModel)"
          :verifiedAt="isTargetVerified('builtin', settingsStore.builtinLLMModel) ? verifiedInference?.checkedAt : undefined"
          :downloadingBuiltin="downloadingBuiltin"
          :computedModelSizeEstimate="computedModelSizeEstimate"
          :formatBytes="formatBytes"
          :downloadBuiltin="downloadBuiltin"
          :runTestInference="() => runTestInference('builtin')"
          :isRunningTestInference="isRunningTestInference"
          :testInferenceOutput="testInferenceOutput"
          :testInferenceError="testInferenceError"
        />

        <!-- Модуль 2: Внешний Ollama -->
        <OllamaEngineCard 
          id="settings.localai.ollama_endpoint"
          data-setting-id="settings.localai.ollama_endpoint"
          data-search="ollama локальный движок сторонние local engine connection сервер ollama" 
          :settingsStore="settingsStore"
          :translations="translations"
          :isOllamaOnline="isOllamaOnline"
          :checkingOllama="checkingOllama"
          :isOllamaVerified="isTargetVerified('ollama', lastOllamaModel)"
          :verifiedAt="isTargetVerified('ollama', lastOllamaModel) ? verifiedInference?.checkedAt : undefined"
          :isRunningTestInference="isRunningTestInference"
          :runTestInference="() => runTestInference('ollama')"
          v-model:lastOllamaModel="lastOllamaModel"
          :checkOllama="checkOllama"
        />
      </div>

      <!-- Связанные разделы -->
      <div class="px-1 sm:px-0 pt-3.5 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3">
        <CrossLink 
          label="Подключить локальный сервер по IP (FreeAPILLM 127.0.0.1:3067)" 
          tab="intelligence" 
          sectionId="section-providers" 
        />
        <CrossLink 
          label="Менеджер весов и памяти (Model Hub)" 
          tab="intelligence" 
          sectionId="section-models" 
        />
      </div>
    </SettingsGroup>
  </section>
</template>
