<script setup lang="ts">
import { useUIStore } from '../../../../stores/ui.store';
import { useTtsSection } from '../../composables/useTtsSection';
import ArcToggle from '../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../components/ui/ArcSlider.vue';
import ArcSelect from '../../../../components/ui/ArcSelect.vue';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsBlock from '../primitives/SettingsBlock.vue';
import SettingsRow from '../primitives/SettingsRow.vue';
import SettingsDisclosure from '../primitives/SettingsDisclosure.vue';
import SettingsSummaryStrip from '../primitives/SettingsSummaryStrip.vue';
import CrossLink from '../primitives/CrossLink.vue';
import { Volume2, Square } from 'lucide-vue-next';

const uiStore = useUIStore();
const {
  settingsStore,
  presets,
  currentTier,
  sileroServerStatus,
  reloadingDictionaries,
  voiceVolumePercent,
  ttsStatus,
  providerOptions,
  serverDotClass,
  dictDotClass,
  depsDotClass,
  summaryItems,
  reloadDictionaries,
  onProviderValueChange,
  onSampleRateChange,
  restartServer
} = useTtsSection();

const stopVoice = () => {
  window.dispatchEvent(new CustomEvent('arc:stop-audio'));
};
</script>

<template>
  <section id="section-tts" class="scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Голос"
      title="Синтез речи (TTS)"
      description="Выбор голоса, громкость и скорость озвучки ответов, а также правила произношения."
      :statusLabel="ttsStatus.headerLabel"
      :statusTone="ttsStatus.headerTone"
      blockCountText="3 группы"
      :compactOnMobile="true"
      :icon="Volume2"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div id="section-tts-content" class="flex flex-col gap-5 sm:gap-6">
      <SettingsGroup
        indexLabel="01"
        title="Голос и звучание"
        description="Выбор диктора, громкость и темп речи."
        :badgeText="`${settingsStore.ttsSampleRate} Гц`"
      >
        <SettingsBlock>
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <SettingsRow
              id="tts.preset"
              label="Голос диктора (Silero TTS)"
              description="Выберите тембр голоса и прослушайте тестовую фразу."
              data-search="голосовой профиль voice preset спикер speaker диктор"
              layout="adaptive"
            >
              <div class="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
                <div class="w-full sm:w-52 shrink-0">
                  <ArcSelect
                    :model-value="settingsStore.voicePresetId"
                    :options="presets.length === 0
                      ? [{ label: `Стандартный профиль (${settingsStore.voicePresetId || 'aidar'})`, value: settingsStore.voicePresetId }]
                      : presets.map(v => ({ label: v.name, value: v.id }))"
                    @update:model-value="val => { settingsStore.voicePresetId = String(val); }"
                  />
                </div>
                <button
                  type="button"
                  @click="uiStore.speak('Синтез речи успешно настроен. A.R.C. готов к работе.', undefined, { force: true })"
                  title="Проверить голос"
                  class="min-h-[44px] sm:min-h-[40px] px-3.5 py-2 flex items-center justify-center bg-transparent hover:bg-[var(--arc-hover)] text-[var(--accent)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] transition-colors shrink-0 cursor-pointer text-xs font-sans font-semibold outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  ▶ Тест
                </button>
              </div>
            </SettingsRow>

            <div class="px-3.5 sm:px-5 py-4 flex flex-col gap-4">
              <div id="tts.volume" data-setting-id="tts.volume" data-search="громкость голоса tts volume синтез речи">
                <ArcSlider v-model="voiceVolumePercent" :min="0" :max="100" :step="1" unit="%" label="Громкость синтеза речи" :show-value="true" />
              </div>
              <div id="tts.speed" data-setting-id="tts.speed" class="pt-3 border-t border-[var(--arc-divider)]" data-search="скорость речи tts speed темп">
                <ArcSlider v-model="settingsStore.ttsSpeed" :min="0.5" :max="2.0" :step="0.05" unit="x" label="Скорость речи" :show-value="true" />
              </div>
            </div>

            <SettingsRow
              id="tts.allow_cloud_fallback"
              data-setting-id="tts.allow_cloud_fallback"
              label="Разрешить облачный резерв (Edge TTS)"
              description="При недоступности локального Silero разрешить отправку текста озвучки во внешний сервис Microsoft Edge TTS. По умолчанию отключено (используется только локальный SAPI)."
              :tech="settingsStore.forcedOfflineMode
                ? 'Заблокировано: включён принудительный офлайн-режим (используется только локальный контур)'
                : settingsStore.allowCloudTtsFallback || settingsStore.ttsProvider === 'edge'
                ? 'Внимание: текст озвучки передаётся стороннему облачному провайдеру Microsoft Edge TTS'
                : undefined"
              data-search="облачный резерв cloud tts fallback edge согласие приватность офлайн"
            >
              <ArcToggle
                v-model="settingsStore.allowCloudTtsFallback"
                :disabled="settingsStore.forcedOfflineMode"
              />
            </SettingsRow>

            <div class="p-2.5 sm:p-3 bg-[var(--arc-well)]">
              <SettingsDisclosure
                id="tts-advanced"
                testId="tts-advanced-disclosure"
                title="Расширенные параметры синтеза"
                :badgeText="`${ttsStatus.activeEngineLabel} · ${settingsStore.ttsSampleRate} Гц`"
              >
                <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
                  <SettingsRow
                    id="tts.provider"
                    data-setting-id="tts.provider"
                    label="TTS-движок"
                    description="Выбор базового движка синтеза речи (Auto / Silero / Edge / Native SAPI)."
                    data-search="провайдер синтеза речи tts provider auto silero edge native sapi движок"
                    layout="adaptive"
                  >
                    <div class="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
                      <span class="px-2.5 py-1.5 rounded-[var(--radius-control,8px)] border border-[var(--arc-hairline)] bg-[var(--arc-well)] text-xs font-sans text-[var(--arc-text-muted)]">
                        Подтверждён: <strong class="font-mono font-medium text-[var(--arc-text-primary)]">{{ ttsStatus.activeEngineLabel }}</strong>
                      </span>
                      <div class="w-full sm:w-60 shrink-0">
                        <ArcSelect
                          :model-value="settingsStore.ttsProvider"
                          :options="providerOptions"
                          @update:model-value="onProviderValueChange"
                        />
                      </div>
                    </div>
                  </SettingsRow>

                  <div class="px-3.5 sm:px-5 py-4">
                    <div id="tts.pitch" data-setting-id="tts.pitch" data-search="тон голоса tts pitch высота">
                      <ArcSlider v-model="settingsStore.ttsPitch" :min="-20" :max="20" :step="1" unit="%" label="Тон голоса (Pitch)" :show-value="true" />
                    </div>
                  </div>

                  <SettingsRow
                    id="tts.sample_rate"
                    data-setting-id="tts.sample_rate"
                    label="Частота дискретизации"
                    description="Более высокая частота делает звучание чище."
                    data-search="качество звука частота дискретизации sample rate 48000"
                    layout="adaptive"
                  >
                    <div class="w-full sm:w-36 shrink-0">
                      <ArcSelect
                        :model-value="settingsStore.ttsSampleRate"
                        :options="[
                          { label: '8000 Гц', value: 8000 },
                          { label: '24000 Гц', value: 24000 },
                          { label: '48000 Гц', value: 48000 }
                        ]"
                        @update:model-value="onSampleRateChange"
                      />
                    </div>
                  </SettingsRow>

                  <SettingsRow
                    id="tts.dsp"
                    data-setting-id="tts.dsp"
                    label="Аналоговый тембр (WebAudio DSP)"
                    description="Дополнительная фильтрация звука в браузере."
                    data-search="эффект робота webaudio dsp фильтрация"
                  >
                    <ArcToggle v-model="settingsStore.voiceDspEnabled" />
                  </SettingsRow>
                </div>
              </SettingsDisclosure>
            </div>

            <div class="px-3.5 sm:px-5 py-3.5 flex flex-col gap-3 bg-[var(--arc-well)]">
              <div v-if="uiStore.reactorState === 'speaking'" class="flex flex-wrap items-center justify-between gap-3 p-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
                <span class="text-xs font-sans font-semibold text-[var(--accent)]">Воспроизведение речи...</span>
                <button
                  type="button"
                  @click="stopVoice"
                  class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-[var(--arc-hover)] text-[var(--status-err)] border border-[var(--status-err)]/30 rounded-[var(--radius-control,8px)] text-xs font-sans font-semibold flex items-center gap-1.5 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  <Square class="w-3.5 h-3.5" />
                  <span>Остановить</span>
                </button>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div class="flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full shrink-0" :class="serverDotClass"></span>
                    <span class="text-xs font-sans text-[var(--arc-text-muted)]">
                      {{ ttsStatus.serverStatusLabel }} · Уровень: <strong class="font-mono font-medium text-[var(--arc-text-primary)]">{{ currentTier }}</strong>
                    </span>
                  </div>
                  <div class="flex items-center gap-2" :title="ttsStatus.dictionariesDetail">
                    <span class="w-2 h-2 rounded-full shrink-0" :class="dictDotClass"></span>
                    <span class="text-xs font-sans text-[var(--arc-text-muted)]">{{ ttsStatus.dictionariesLabel }}</span>
                  </div>
                  <div class="flex items-center gap-2" :title="ttsStatus.dependenciesDetail">
                    <span class="w-2 h-2 rounded-full shrink-0" :class="depsDotClass"></span>
                    <span class="text-xs font-sans text-[var(--arc-text-muted)]">{{ ttsStatus.dependenciesLabel }}</span>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    :disabled="reloadingDictionaries || sileroServerStatus !== 'online'"
                    @click="reloadDictionaries"
                    class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] disabled:opacity-40 text-[var(--arc-text-primary)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] text-xs font-sans font-medium cursor-pointer disabled:cursor-not-allowed transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    :title="ttsStatus.dictionariesDetail"
                  >
                    {{ reloadingDictionaries ? 'Обновление...' : 'Обновить словари' }}
                  </button>
                  <button
                    type="button"
                    @click="restartServer"
                    class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--status-warn)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] text-xs font-sans font-medium cursor-pointer transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                    title="Перезапустить фоновый сервер Silero TTS"
                  >
                    Перезапустить сервер TTS
                  </button>
                </div>
              </div>
            </div>
          </div>
        </SettingsBlock>
      </SettingsGroup>

      <!-- Группа 02: Правила русского языка и текста -->
      <SettingsGroup
        indexLabel="02"
        title="Правила русского языка и текста"
        description="Ударения, буква Ё, числительные и режим посимвольной диктовки кода."
        :badgeText="settingsStore.ttsPutAccent ? 'Ударения вкл.' : 'Базовый'"
      >
        <SettingsBlock>
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <SettingsRow id="tts.put_accent" label="Автоматическая расстановка ударений" description="Модель Silero автоматически проставляет ударения в русских словах." data-search="обработка ударений putaccent ударения">
              <ArcToggle v-model="settingsStore.ttsPutAccent" />
            </SettingsRow>
            <SettingsRow id="tts.put_yo" label="Автоматическая буква «Ё»" description="Восстанавливать букву «Ё» в словах перед генерацией звука." data-search="заменять е на ё putyo">
              <ArcToggle v-model="settingsStore.ttsPutYo" />
            </SettingsRow>
            <SettingsRow id="tts.ru_itn" label="Читать числа и даты словами (ITN)" description="Преобразование числительных, дат и сокращений в словесную форму." data-search="читать числа и даты словами itn числительные">
              <ArcToggle v-model="settingsStore.voiceRuITN" />
            </SettingsRow>
            <SettingsRow id="tts.raw_code" label="Посимвольная диктовка кода" description="Озвучивать фрагменты программного кода и спецсимволы дословно." data-search="озвучивание кода посимвольно raw code">
              <ArcToggle v-model="settingsStore.voiceRuRawCodeMode" />
            </SettingsRow>
          </div>
        </SettingsBlock>
      </SettingsGroup>

      <!-- Группа 03: Профиль вычислительной нагрузки -->
      <SettingsGroup
        indexLabel="03"
        title="Профиль вычислительной нагрузки"
        description="Приоритет ресурсов синтеза речи и переход к управлению аудио-кэшем."
        :badgeText="settingsStore.voiceManualTier.toUpperCase()"
      >
        <SettingsBlock>
          <SettingsRow
            id="tts.manual_tier"
            label="Профиль вычислительной нагрузки"
            description="Баланс между качеством синтеза и экономией ресурсов процессора."
            data-search="профиль нагрузки адаптивный движок turbo auto eco"
            layout="adaptive"
          >
            <div class="inline-flex flex-wrap max-w-full gap-1 p-1 bg-[var(--arc-well)] rounded-[10px] border border-[var(--arc-hairline)] shrink-0">
              <button
                v-for="tier in ([{ id: 'turbo', label: 'Максимум' }, { id: 'auto', label: 'Авто' }, { id: 'eco', label: 'Экономия' }] as const)"
                :key="tier.id"
                type="button"
                @click="settingsStore.voiceManualTier = tier.id"
                class="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-[7px] text-xs font-sans transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                :class="settingsStore.voiceManualTier === tier.id
                  ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
                  : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent font-medium'"
                :aria-pressed="settingsStore.voiceManualTier === tier.id ? 'true' : 'false'"
              >
                {{ tier.label }}
              </button>
            </div>
          </SettingsRow>

          <template #footer>
            <CrossLink tab="system" sectionId="section-storage" label="Кэш синтеза и автоочистка (Хранилище)" />
            <CrossLink tab="voice" sectionId="section-voice-audio" label="Калибровка микрофона и авто-озвучка" />
          </template>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>
