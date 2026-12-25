<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../stores/settings.store';
import { useAiConfigStore } from '../../../../stores/aiConfig';
import { getLocalEngineSessionState } from '../../composables/useLocalAIEngine';
import { getFallbackContourStatus, getLocalContourStatus } from '../../logic/ai-status';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsBlock from '../primitives/SettingsBlock.vue';
import SettingsRow from '../primitives/SettingsRow.vue';
import SettingsNotice from '../primitives/SettingsNotice.vue';
import StatusBadge from '../primitives/StatusBadge.vue';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import CrossLink from '../primitives/CrossLink.vue';
import RoutingTelemetryStrip from './RoutingTelemetryStrip.vue';
import RoutingThresholdWell from './RoutingThresholdWell.vue';
import ArcToggle from '../../../../components/ui/ArcToggle.vue';
import { GitBranch } from 'lucide-vue-next';

const settingsStore = useSettingsStore();
const aiConfigStore = useAiConfigStore();
const localSession = getLocalEngineSessionState();

const localContourStatus = computed(() => getLocalContourStatus({
  useLocalLLM: settingsStore.useLocalLLM,
  localLLMModel: settingsStore.localLLMModel,
  builtinLLMModel: settingsStore.builtinLLMModel,
  isBuiltinDownloaded: localSession.isBuiltinDownloaded.value,
  builtinCheckError: localSession.builtinCheckError.value,
  checkingBuiltin: localSession.checkingBuiltin.value,
  hasProbedBuiltin: localSession.hasProbedBuiltin.value,
  isOllamaOnline: localSession.isOllamaOnline.value,
  checkingOllama: localSession.checkingOllama.value,
  hasProbedOllama: localSession.hasProbedOllama.value,
  verifiedInference: localSession.verifiedInference.value
}));

const fallbackStatus = computed(() => getFallbackContourStatus({
  forcedOfflineMode: settingsStore.forcedOfflineMode,
  useLocalLLM: settingsStore.useLocalLLM,
  useSmartRouting: settingsStore.useSmartRouting,
  localLLMPriority: settingsStore.localLLMPriority,
  localLLMModel: settingsStore.localLLMModel,
  builtinLLMModel: settingsStore.builtinLLMModel,
  providers: aiConfigStore.providers,
  getProviderTestState: (p) => aiConfigStore.getProviderTestState(p),
  isBuiltinDownloaded: localSession.isBuiltinDownloaded.value,
  builtinCheckError: localSession.builtinCheckError.value,
  hasProbedBuiltin: localSession.hasProbedBuiltin.value,
  isOllamaOnline: localSession.isOllamaOnline.value,
  hasProbedOllama: localSession.hasProbedOllama.value,
  verifiedInference: localSession.verifiedInference.value
}));

const activeRouteSummary = computed(() => {
  if (settingsStore.forcedOfflineMode) {
    return { mode: 'Строгий офлайн (только локально)', shortStatus: 'ТОЛЬКО ЛОКАЛЬНО', tone: 'warn' as const, detail: 'Все внешние сетевые запросы заблокированы' };
  }
  if (settingsStore.useSmartRouting) {
    return {
      mode: `Автовыбор модели (≤ ${settingsStore.smartRoutingThreshold} симв. → локально)`,
      shortStatus: 'АВТОВЫБОР',
      tone: 'ok' as const,
      detail: 'Короткие запросы идут локально, сложные — в облако'
    };
  }
  if (settingsStore.useLocalLLM) {
    return {
      mode: settingsStore.localLLMPriority === 'primary' ? 'Приоритет: Локальный ИИ → Облако' : 'Приоритет: Облако → Локальный резерв',
      shortStatus: settingsStore.localLLMPriority === 'primary' ? 'ЛОКАЛЬНЫЙ ПРИОРИТЕТ' : 'ОБЛАЧНЫЙ ПРИОРИТЕТ',
      tone: localContourStatus.value.tone === 'ok' ? ('ok' as const) : ('warn' as const),
      detail: settingsStore.localLLMPriority === 'primary' ? 'Основной движок — ваш ПК' : 'Локальный движок используется как резерв'
    };
  }
  return { mode: 'Только облачный маршрут', shortStatus: 'ТОЛЬКО ОБЛАКО', tone: 'off' as const, detail: 'Локальный ИИ выключен, запросы идут через провайдеров' };
});

const localRuntimeLabel = computed(() => {
  if (!settingsStore.useLocalLLM) return 'Отключён';
  return settingsStore.localLLMModel === 'builtin'
    ? `Встроенный GGUF (${settingsStore.builtinLLMModel || 'LFM3'})`
    : `Ollama (${settingsStore.localLLMModel || 'llama3.2'})`;
});
</script>

<template>
  <section id="section-routing" class="scroll-mt-14 flex flex-col gap-5 md:gap-8 text-[var(--arc-text-primary)] font-sans">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Интеллект"
      title="Маршрутизация моделей"
      description="Как A.R.C. выбирает между локальной моделью на вашем ПК и облачными провайдерами."
      :statusLabel="activeRouteSummary.shortStatus"
      :statusTone="activeRouteSummary.tone"
      blockCountText="2 группы"
      :compactOnMobile="true"
      :icon="GitBranch"
    >
      <template #summary>
        <RoutingTelemetryStrip
          :activeRouteSummary="activeRouteSummary"
          :localContourStatus="localContourStatus"
          :localRuntimeLabel="localRuntimeLabel"
          :fallbackStatus="fallbackStatus"
          :llmStreamingEnabled="settingsStore.llmStreamingEnabled"
        />
      </template>
    </SettingsSectionHeader>

    <SettingsGroup
      indexLabel="01"
      title="Выбор модели для ответа"
      description="Правила автоматического переключения между локальной моделью и облачными API."
      :badgeText="settingsStore.useSmartRouting ? `Порог: ${settingsStore.smartRoutingThreshold} симв.` : 'Ручной приоритет'"
    >
      <SettingsBlock variant="plain">
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="router.smartRouting"
            label="Умный выбор маршрута"
            description="Автоматически отправлять простые запросы локальной модели, а сложные — в облако."
            data-search="семантический роутер умный маршрут smart routing автовыбор"
          >
            <div class="flex items-center gap-3 shrink-0">
              <StatusBadge :status="settingsStore.useSmartRouting ? 'ok' : 'off'" :label="settingsStore.useSmartRouting ? 'Включён' : 'Выключен'" />
              <ArcToggle v-model="settingsStore.useSmartRouting" data-setting-id="router.smartRouting" />
            </div>
          </SettingsRow>

          <RoutingThresholdWell v-show="settingsStore.useSmartRouting" v-model="settingsStore.smartRoutingThreshold" />

          <SettingsRow
            id="localai.priority"
            label="Основной приоритет"
            description="Какой вариант использовать первым, если умный выбор выключен."
            :tech="settingsStore.forcedOfflineMode ? 'Активен принудительный офлайн-режим (облако заблокировано)' : undefined"
            data-search="приоритет локального ии local priority сначала облако сначала локальная"
          >
            <div class="grid grid-cols-2 sm:inline-flex w-full sm:w-auto max-w-full gap-1.5 p-1 bg-[var(--arc-well)] rounded-[10px] border border-[var(--arc-hairline)] sm:shrink-0" data-setting-id="localai.priority">
              <button
                type="button"
                :aria-pressed="settingsStore.localLLMPriority === 'fallback'"
                class="min-h-[44px] sm:min-h-[36px] py-1.5 px-2.5 sm:px-3.5 rounded-[7px] text-xs font-sans font-medium transition cursor-pointer whitespace-normal sm:whitespace-nowrap flex items-center justify-center text-center gap-1.5 sm:gap-2 min-w-0"
                :class="settingsStore.localLLMPriority === 'fallback' ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--arc-edge-strong)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
                @click="settingsStore.localLLMPriority = 'fallback'"
              >
                <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="settingsStore.localLLMPriority === 'fallback' ? 'bg-[var(--accent)]' : 'bg-[var(--arc-text-disabled)]'"></span>
                <span>Сначала облако</span>
              </button>
              <button
                type="button"
                :aria-pressed="settingsStore.localLLMPriority === 'primary'"
                class="min-h-[44px] sm:min-h-[36px] py-1.5 px-2.5 sm:px-3.5 rounded-[7px] text-xs font-sans font-medium transition cursor-pointer whitespace-normal sm:whitespace-nowrap flex items-center justify-center text-center gap-1.5 sm:gap-2 min-w-0"
                :class="settingsStore.localLLMPriority === 'primary' ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--arc-edge-strong)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
                @click="settingsStore.localLLMPriority = 'primary'"
              >
                <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="settingsStore.localLLMPriority === 'primary' ? 'bg-[var(--status-ok)]' : 'bg-[var(--arc-text-disabled)]'"></span>
                <span>Сначала локальная</span>
              </button>
            </div>
          </SettingsRow>
        </div>
      </SettingsBlock>
    </SettingsGroup>

    <SettingsGroup indexLabel="02" title="Ответы и автономность" description="Постепенный вывод текста, работа без интернета и экономия видеокарты в фоне.">
      <SettingsBlock variant="plain">
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow id="providers.streaming" label="Потоковый вывод ответов" description="Показывать текст ответа по мере генерации, не дожидаясь окончания." termTitle="LLM Streaming" data-search="потоковая генерация streaming llm tokens">
            <div class="flex items-center gap-3 shrink-0">
              <StatusBadge :status="settingsStore.llmStreamingEnabled ? 'ok' : 'off'" :label="settingsStore.llmStreamingEnabled ? 'Вкл' : 'Выкл'" />
              <ArcToggle v-model="settingsStore.llmStreamingEnabled" data-setting-id="providers.streaming" />
            </div>
          </SettingsRow>

          <SettingsRow id="localai.forcedOfflineMode" label="Принудительный офлайн-режим" description="Запретить все запросы к облачным сервисам ИИ и работать только локально." data-search="принудительный офлайн forced offline mode без интернета" data-setting-id="localai.forcedOfflineMode">
            <ArcToggle v-model="settingsStore.forcedOfflineMode" />
          </SettingsRow>

          <SettingsRow
            id="localai.cloudLlmInGameMode"
            label="Облачные модели в фоне"
            description="Когда окно свёрнуто, переходить на облако, чтобы освободить видеокарту."
            :tech="settingsStore.forcedOfflineMode ? 'Недоступно при включённом офлайн-режиме' : undefined"
            :disabled="settingsStore.forcedOfflineMode"
            data-search="эко режим облако фоновый режим stealth eco cloud"
            data-setting-id="localai.cloudLlmInGameMode"
          >
            <ArcToggle v-model="settingsStore.cloudLlmInGameMode" :disabled="settingsStore.forcedOfflineMode" />
          </SettingsRow>
        </div>

        <SettingsNotice v-if="settingsStore.forcedOfflineMode && !settingsStore.useLocalLLM" tone="warn" title="Локальный ИИ отключён">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span>Офлайн-режим включён, но локальная модель выключена. Включите её, чтобы продолжить диалоги.</span>
            <CrossLink label="Открыть «Локальный ИИ»" tab="intelligence" sectionId="section-local-ai" />
          </div>
        </SettingsNotice>

        <div class="px-1 sm:px-0 pt-3.5 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3">
          <span class="text-xs font-sans text-[var(--arc-text-hint)]">Связанные разделы:</span>
          <div class="flex flex-wrap items-center gap-4">
            <CrossLink label="Облачные провайдеры" tab="intelligence" sectionId="section-providers" />
            <CrossLink label="Локальный ИИ" tab="intelligence" sectionId="section-local-ai" />
            <CrossLink label="Хранилище и кэш" tab="system" sectionId="section-storage" />
          </div>
        </div>
      </SettingsBlock>
    </SettingsGroup>
  </section>
</template>
