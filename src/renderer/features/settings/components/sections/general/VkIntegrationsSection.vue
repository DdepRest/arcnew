<template>
  <section id="section-integrations" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      :icon="Globe"
      title="Интеграции и веб-поиск"
      description="Доступ ассистента к поиску в интернете и связь с внешними сервисами."
      :statusLabel="store.forcedOfflineMode ? 'ОФЛАЙН-РЕЖИМ' : store.enableWebSearch ? 'ПОИСК ВКЛЮЧЁН' : 'ПОИСК ВЫКЛЮЧЕН'"
      :statusTone="store.forcedOfflineMode ? 'warn' : store.enableWebSearch ? 'accent' : 'off'"
      blockCountText="1 группа"
      :compactOnMobile="true"
    />

    <SettingsGroup
      indexLabel="01"
      title="Веб-поиск и внешние сервисы"
      description="Выбор поисковой системы для проверки фактов и ссылка на настройки VK Музыки."
      :badgeText="providerLabel"
    >
      <SettingsBlock>
        <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
          <SettingsRow
            id="integrations.web_search.enabled"
            data-setting-id="integrations.web_search.enabled"
            label="Веб-поиск для ассистента"
            description="Разрешить ассистенту искать свежие сведения в интернете при ответах."
            data-search="веб-поиск web search интернет поиск актуальные данные"
          >
            <ArcToggle v-model="store.enableWebSearch" class="shrink-0" />
          </SettingsRow>

          <SettingsRow
            id="integrations.web_search.provider"
            data-setting-id="integrations.web_search.provider"
            label="Поисковая система"
            description="Сервис для выполнения запросов (DuckDuckGo работает без ключа API)."
            data-search="провайдер веб-поиска search provider duckduckgo tavily serper"
          >
            <div class="w-full sm:w-56 shrink-0">
              <ArcSelect
                size="sm"
                :model-value="store.searchProvider"
                :options="[
                  { label: 'DuckDuckGo (Без ключа)', value: 'duckduckgo' },
                  { label: 'Tavily AI Search', value: 'tavily' },
                  { label: 'Serper (Google Search)', value: 'serper' }
                ]"
                @update:model-value="setSearchProvider"
              />
            </div>
          </SettingsRow>
        </div>

        <div class="px-3.5 sm:px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]">
          <span class="text-xs text-[var(--arc-text-hint)]">
            Ссылка на плейлист VK Музыки и виджет:
          </span>
          <CrossLink tab="core" sectionId="section-widgets" label="Открыть «Панели и виджеты»" />
        </div>
      </SettingsBlock>
    </SettingsGroup>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import ArcSelect from '../../../../../components/ui/ArcSelect.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import { Globe } from 'lucide-vue-next';

const store = useSettingsStore();
const setSearchProvider = (val: string | number | boolean) => {
  store.searchProvider = String(val) as 'duckduckgo' | 'tavily' | 'serper';
};

const providerLabel = computed(() => {
  if (store.searchProvider === 'tavily') return 'Tavily AI';
  if (store.searchProvider === 'serper') return 'Serper Google';
  return 'DuckDuckGo';
});
</script>
