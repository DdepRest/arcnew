<template>
  <section 
    id="section-models" 
    class="scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)] font-sans"
  >
    <!-- Уровень 1: Workspace Header + Аппаратный профиль памяти -->
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Интеллект"
      title="Модели и загрузки"
      description="Каталог языковых и голосовых моделей, проверка совместимости по памяти и управление файлами на диске."
      :statusLabel="modelsHeaderStatus.label"
      :statusTone="modelsHeaderStatus.tone"
      :blockCountText="compatibleCount !== null ? `${compatibleCount} из ${totalModelsCount} совместимо` : `— из ${totalModelsCount} · память не определена`"
      :compactOnMobile="true"
      :icon="HardDrive"
    >
      <template #summary>
        <div
          id="models.hub"
          data-setting-id="models.hub"
          data-search="model hub модели загрузки веса vram озу квантование"
          class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3.5 rounded-[12px] bg-[var(--arc-well)] border border-[var(--arc-hairline)] text-xs"
        >
          <!-- Колонка 1: ОЗУ системы -->
          <div class="flex flex-col gap-1 px-2.5 min-w-0">
            <span class="font-sans text-[var(--arc-text-hint)]">Оперативная память (ОЗУ)</span>
            <span v-if="systemRamGb !== null" class="text-sm font-mono font-semibold tabular-nums text-[var(--status-ok)]">
              {{ systemRamGb }} ГБ <span class="text-xs font-sans font-normal text-[var(--arc-text-hint)]">Установлено ОЗУ</span>
            </span>
            <span v-else class="text-sm font-mono font-semibold text-[var(--arc-text-muted)]">
              — <span class="text-xs font-sans font-normal text-[var(--arc-text-hint)]">Установлено ОЗУ</span>
            </span>
          </div>

          <!-- Колонка 2: Видеопамять (VRAM) -->
          <div class="flex flex-col gap-1 px-2.5 sm:border-l border-[var(--arc-divider)] min-w-0">
            <span class="font-sans text-[var(--arc-text-hint)]">Видеопамять (VRAM)</span>
            <span class="text-sm font-mono font-semibold tabular-nums" :class="systemVramGb && systemVramGb > 0 ? 'text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-muted)]'">
              {{ systemVramGb && systemVramGb > 0 ? `${systemVramGb} ГБ GPU` : (systemRamGb !== null ? 'Общий пул ОЗУ' : 'Не определено') }}
            </span>
          </div>

          <!-- Колонка 3: Установленные веса -->
          <div class="flex flex-col gap-1 px-2.5 lg:border-l border-[var(--arc-divider)] min-w-0">
            <span class="font-sans text-[var(--arc-text-hint)]">Установлено на диске</span>
            <span class="text-sm font-mono font-semibold tabular-nums" :class="diskCheckStatus === 'ERROR' ? 'text-[var(--status-err)]' : diskCheckStatus === 'UNAVAILABLE' ? 'text-[var(--status-warn)]' : 'text-[var(--arc-text-primary)]'">
              <template v-if="diskCheckStatus === 'UNAVAILABLE'">IPC недоступен</template>
              <template v-else-if="diskCheckStatus === 'ERROR'">Ошибка чтения</template>
              <template v-else-if="diskCheckStatus === 'CHECKING'">Проверка...</template>
              <template v-else>{{ installedQuantsCount }} <span class="text-xs font-sans font-normal text-[var(--arc-text-hint)]">проверено на диске</span></template>
            </span>
          </div>

          <!-- Колонка 4: Профиль расчёта совместимости -->
          <div class="flex flex-col gap-1 px-2.5 sm:border-l border-[var(--arc-divider)] min-w-0">
            <span class="font-sans text-[var(--arc-text-hint)]">Целевой контур расчёта</span>
            <div v-if="systemVramGb && systemVramGb > 0" class="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                :aria-pressed="useGpuCalc"
                @click="useGpuCalc = true"
                :class="useGpuCalc ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border-[var(--accent)]' : 'bg-[var(--arc-block)] text-[var(--arc-text-muted)] border-[var(--arc-hairline)] hover:text-[var(--arc-text-primary)]'"
                class="min-h-[44px] sm:min-h-[30px] px-2.5 py-0.5 rounded-[6px] text-xs font-mono font-semibold border transition-colors cursor-pointer"
              >
                ГП ({{ systemVramGb }} ГБ)
              </button>
              <button
                type="button"
                :aria-pressed="!useGpuCalc"
                @click="useGpuCalc = false"
                :class="!useGpuCalc ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border-[var(--accent)]' : 'bg-[var(--arc-block)] text-[var(--arc-text-muted)] border-[var(--arc-hairline)] hover:text-[var(--arc-text-primary)]'"
                class="min-h-[44px] sm:min-h-[30px] px-2.5 py-0.5 rounded-[6px] text-xs font-mono font-semibold border transition-colors cursor-pointer"
              >
                ЦП ({{ systemRamGb !== null ? `${systemRamGb} ГБ` : '—' }})
              </button>
            </div>
            <span v-else-if="targetMemoryGb !== null" class="text-sm font-mono font-semibold tabular-nums text-[var(--arc-text-secondary)]">
              ЦП / ОЗУ ({{ targetMemoryGb }} ГБ)
            </span>
            <span v-else class="text-sm font-sans font-semibold text-[var(--arc-text-muted)]">
              Профиль не определён
            </span>
          </div>
        </div>
      </template>
    </SettingsSectionHeader>

    <!-- Уровень 2: Функциональная группа 1 — Активные загрузки и состояние хранилища -->
    <SettingsGroup
      indexLabel="01"
      title="Очередь загрузок и состояние весов"
      description="Контроль текущих потоков скачивания моделей и проверка установленных архивов на диске."
    >
      <!-- Активная панель скачивания или проверки SHA-256 (LLM или STT) -->
      <div
        v-if="hasAnyActiveDownload || activeSttVerification"
        class="p-4 rounded-[14px] bg-[var(--arc-plane)] border flex flex-col gap-2.5"
        :class="!hasAnyActiveDownload || (isActiveDownloadTelemetryOwned && downloadStore.isPausedForVoice) ? 'border-[var(--status-warn)]/40' : 'border-[var(--status-ok)]/35'"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span :class="!hasAnyActiveDownload || (isActiveDownloadTelemetryOwned && downloadStore.isPausedForVoice) ? 'text-[var(--status-warn)]' : 'text-[var(--status-ok)]'" class="flex items-center gap-2 min-w-0 font-sans">
            <Loader2 class="w-4 h-4 shrink-0" :class="hasAnyActiveDownload && isActiveDownloadTelemetryOwned && downloadStore.isPausedForVoice ? 'text-[var(--status-warn)]' : 'animate-spin'" />
            <span v-if="!hasAnyActiveDownload && activeSttVerification" class="font-semibold text-[var(--arc-text-primary)] truncate">Проверка SHA-256: <span class="font-mono">{{ activeDownloadLabel }}</span></span>
            <span v-else-if="isActiveDownloadTelemetryOwned && downloadStore.isPausedForVoice" class="font-bold text-[var(--status-warn)] truncate">Загрузка приостановлена: активен голосовой ввод</span>
            <span v-else class="font-semibold text-[var(--arc-text-primary)] truncate">Загрузка файла: <span class="font-mono">{{ activeDownloadLabel }}</span></span>
          </span>
          <div class="flex items-center gap-2.5 shrink-0">
            <template v-if="hasAnyActiveDownload">
              <span class="font-mono tabular-nums text-[var(--arc-text-primary)] font-bold">{{ activeDownloadPercent }}%</span>
              <button
                type="button"
                @click="cancelActiveDownload()"
                class="min-h-[44px] sm:min-h-[32px] px-3 py-1 rounded-[7px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] hover:text-[var(--status-err)] text-xs font-sans font-medium transition cursor-pointer"
              >
                Отменить
              </button>
            </template>
            <button
              v-else-if="activeSttVerification?.isCancellable"
              type="button"
              @click="cancelActiveDownload(activeSttVerification.id)"
              class="min-h-[44px] sm:min-h-[32px] px-3 py-1 rounded-[7px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] hover:text-[var(--status-err)] text-xs font-sans font-medium transition cursor-pointer"
            >
              Отменить
            </button>
          </div>
        </div>

        <div v-if="hasAnyActiveDownload" class="w-full h-2 bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-full overflow-hidden">
          <div
            class="h-full transition duration-300 rounded-full"
            :class="isActiveDownloadTelemetryOwned && downloadStore.isPausedForVoice ? 'bg-[var(--status-warn)]' : 'bg-[var(--status-ok)]'"
            :style="{ width: activeDownloadPercent + '%' }"
          ></div>
        </div>

        <div v-if="hasAnyActiveDownload && isActiveDownloadTelemetryOwned" class="flex flex-wrap justify-between items-center gap-2 text-xs font-mono text-[var(--arc-text-muted)] tabular-nums">
          <span>Скорость: {{ downloadStore.isPausedForVoice ? '0 КБ/с (Пауза)' : downloadStore.downloadSpeedFormatted }}</span>
          <span>{{ downloadStore.isPausedForVoice ? 'Приоритет канала: Голос' : `Осталось: ${downloadStore.estimatedTimeFormatted}` }}</span>
        </div>
      </div>

      <!-- Панель статуса хранилища весов (когда нет активных загрузок) -->
      <div
        v-else
        class="rounded-[14px] bg-[var(--arc-block)] border border-[var(--arc-edge-strong)] px-3.5 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div class="flex items-center gap-3 min-w-0">
          <div class="p-2 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] shrink-0" :class="diskBannerStyle.iconCls">
            <AlertTriangle v-if="diskCheckStatus === 'ERROR' || diskCheckStatus === 'UNAVAILABLE'" class="w-4 h-4" />
            <RefreshCw v-else-if="diskCheckStatus === 'CHECKING'" class="w-4 h-4 animate-spin" />
            <Cpu v-else class="w-4 h-4" />
          </div>
          <div class="flex flex-col gap-0.5 min-w-0">
            <span class="text-[13.5px] font-sans font-semibold text-[var(--arc-text-primary)]">
              {{ diskBannerStyle.title }}
            </span>
            <span class="text-xs font-sans text-[var(--arc-text-hint)]">
              {{ diskBannerStyle.subtitle }}
            </span>
          </div>
        </div>

        <div class="flex items-center gap-2.5 shrink-0 self-start sm:self-center flex-wrap">
          <button
            type="button"
            @click="checkAllStatuses"
            :disabled="diskCheckStatus === 'CHECKING'"
            class="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-[10px] bg-[var(--arc-well)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': diskCheckStatus === 'CHECKING' }" />
            <span>{{ diskCheckStatus === 'CHECKING' ? 'Проверка...' : 'Проверить диск' }}</span>
          </button>
          <button
            v-if="canOpenDataFolder"
            type="button"
            @click="openDataFolder"
            class="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-[10px] bg-[var(--arc-well)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] flex items-center gap-1.5 transition cursor-pointer"
            title="Открыть каталог данных приложения"
          >
            <FolderOpen class="w-3.5 h-3.5" />
            <span>Папка данных</span>
          </button>
          <CrossLink
            label="Рантаймы (Локальный ИИ)"
            tab="intelligence"
            sectionId="section-local-ai"
          />
        </div>
      </div>

      <SettingsNotice v-if="downloadActionError" tone="err">
        {{ downloadActionError }}
      </SettingsNotice>
    </SettingsGroup>

    <!-- Уровень 2: Функциональная группа 2 — Каталог моделей и фильтрация -->
    <SettingsGroup
      indexLabel="02"
      title="Каталог моделей и совместимость"
      description="Выберите категорию модели, отфильтруйте по объёму памяти и скачайте подходящую квантизацию."
      :badgeText="`Показано: ${filteredModels.length} из ${totalModelsCount}`"
    >
      <!-- Панель фильтрации и поиска -->
      <div class="rounded-[14px] bg-[var(--arc-block)] border border-[var(--arc-edge-strong)] px-3.5 sm:px-5 py-3.5 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
        <!-- Табы типов моделей + Поиск -->
        <div class="flex flex-wrap items-center gap-2.5 min-w-0">
          <div class="flex flex-wrap gap-1 bg-[var(--arc-well)] p-1 rounded-[10px] border border-[var(--arc-hairline)] max-w-full">
            <button
              v-for="f in filters"
              :key="f.id"
              type="button"
              :aria-pressed="activeFilter === f.id"
              @click="activeFilter = f.id"
              class="min-h-[44px] sm:min-h-[32px] px-3 py-1 rounded-[7px] text-xs font-sans font-semibold transition shrink-0 cursor-pointer"
              :class="activeFilter === f.id
                ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border border-[var(--accent)]/40'
                : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] border border-transparent'"
            >
              {{ f.name }}
            </button>
          </div>

          <input
            v-model="searchQuery"
            type="text"
            placeholder="Поиск модели или вендора..."
            class="min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[10px] px-3 py-1.5 text-xs text-[var(--arc-text-primary)] font-mono focus:outline-none focus:border-[var(--accent)] w-full sm:w-64"
          />
        </div>

        <!-- Сортировка, фильтр размера и чекбокс совместимости -->
        <div class="flex flex-wrap items-center gap-2.5">
          <div class="w-full sm:w-48 shrink-0">
            <ArcSelect
              size="sm"
              :model-value="sortBy"
              :options="[
                { label: 'Сортировка: По качеству', value: 'quality' },
                { label: 'Сортировка: По скорости', value: 'speed' },
                { label: 'Сортировка: По размеру', value: 'size' }
              ]"
              @update:model-value="setSortBy"
            />
          </div>

          <div class="w-full sm:w-36 shrink-0">
            <ArcSelect
              size="sm"
              :model-value="sizeFilter"
              :options="[
                { label: 'Любой размер', value: 'all' },
                { label: 'До 1 ГБ', value: '<1' },
                { label: '1–4 ГБ', value: '1-4' },
                { label: '4–8 ГБ', value: '4-8' },
                { label: '8+ ГБ', value: '>8' }
              ]"
              @update:model-value="setSizeFilter"
            />
          </div>

          <label
            class="min-h-[44px] sm:min-h-[36px] flex items-center gap-2 bg-[var(--arc-input)] px-3 py-1.5 rounded-[10px] border border-[var(--arc-hairline)] transition select-none"
            :class="targetMemoryGb === null ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-[var(--arc-edge-strong)]'"
            :title="targetMemoryGb === null ? 'Недостаточно данных о памяти устройства для фильтрации' : 'Показать только совместимые по памяти модели'"
          >
            <input type="checkbox" v-model="onlyCompatible" :disabled="targetMemoryGb === null" class="hidden" />
            <div
              class="w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center transition shrink-0"
              :class="onlyCompatible && targetMemoryGb !== null ? 'bg-[var(--arc-selected)] border-[var(--status-ok)] text-[var(--status-ok)]' : 'border-[var(--arc-hairline)] text-transparent'"
            >
              <CheckCircle class="w-2.5 h-2.5" />
            </div>
            <span class="text-xs font-sans font-medium text-[var(--arc-text-secondary)]">
              Совместимые <span class="font-mono tabular-nums">{{ compatibleCount !== null ? `(${compatibleCount}/${totalModelsCount})` : `(—/${totalModelsCount})` }}</span>
            </span>
          </label>
        </div>
      </div>

      <!-- Пустое состояние фильтрации -->
      <div
        v-if="filteredModels.length === 0"
        class="py-9 px-4 rounded-[14px] border border-dashed border-[var(--arc-hairline)] bg-[var(--arc-plane)] text-center flex flex-col items-center gap-2.5"
      >
        <span class="text-sm font-sans font-semibold text-[var(--arc-text-primary)]">
          Модели по заданным фильтрам не найдены
        </span>
        <span class="text-xs font-sans text-[var(--arc-text-hint)]">
          Попробуйте изменить поисковый запрос, категорию или отключить фильтр строгой совместимости по памяти.
        </span>
        <button
          type="button"
          @click="resetFilters"
          class="min-h-[44px] sm:min-h-[36px] mt-1 px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-semibold text-[var(--arc-text-primary)] cursor-pointer transition"
        >
          Сбросить фильтры
        </button>
      </div>

      <!-- Сетка карточек моделей -->
      <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ModelCard
          v-for="model in filteredModels"
          :key="model.id"
          :model="model"
          :target-memory-gb="targetMemoryGb"
          :tts-verification-status="ttsVerificationStatus"
          :download-state="downloadState"
          :integrity-map="modelIntegrityMap"
          :quant-state-map="quantStateMap"
          :confirm-low-ram="confirmLowRam"
          :is-quant-downloading="isQuantDownloading"
          :get-quant-progress="getQuantProgress"
          :download-quant="downloadQuant"
        />
      </div>
    </SettingsGroup>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useModelHubSession } from '../../composables/useModelHubSession';
import { useModelManagerConfig } from '../../composables/useModelManagerConfig';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsNotice from '../primitives/SettingsNotice.vue';
import CrossLink from '../primitives/CrossLink.vue';
import ArcSelect from '../../../../components/ui/ArcSelect.vue';
import ModelCard from './models/ModelCard.vue';
import { Cpu, CheckCircle, Loader2, HardDrive, RefreshCw, AlertTriangle, FolderOpen } from 'lucide-vue-next';

const {
  downloadStore, systemRamGb, systemVramGb, useGpuCalc, targetMemoryGb,
  diskCheckStatus, diskCheckError, downloadState, modelIntegrityMap,
  quantStateMap, sttDownloadState, ttsVerificationStatus, confirmLowRam,
  downloadActionError, installedQuantsCount, compatibleCount, verifyingIds,
  isQuantDownloading, getQuantProgress, cancelActiveDownload,
  checkAllStatuses, downloadQuant, initializeSession
} = useModelHubSession();

const {
  activeFilter, searchQuery, sortBy, sizeFilter, onlyCompatible, filters,
  setSortBy, setSizeFilter, resetFilters, totalModelsCount, filteredModels,
  activeSttVerification, hasAnyActiveDownload, isActiveDownloadTelemetryOwned,
  activeDownloadLabel, activeDownloadPercent, modelsHeaderStatus, diskBannerStyle
} = useModelManagerConfig({
  downloadStore, systemVramGb, useGpuCalc, targetMemoryGb, diskCheckStatus,
  diskCheckError, sttDownloadState, verifyingIds, installedQuantsCount
});

const canOpenDataFolder = computed(() => typeof window !== 'undefined' && typeof (window.api as any)?.openDataFolder === 'function');
const openDataFolder = () => {
  if (canOpenDataFolder.value) (window.api as any).openDataFolder().catch(() => {});
};

onMounted(() => {
  initializeSession();
});
</script>
