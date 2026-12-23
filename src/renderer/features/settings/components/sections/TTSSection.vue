<script setup lang="ts">
import { ref, watch } from 'vue';
import { useUIStore } from '../../../../stores/ui.store';
import { useTtsSection } from '../../composables/useTtsSection';
import ArcToggle from '../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../components/ui/ArcSlider.vue';
import ArcSelect from '../../../../components/ui/ArcSelect.vue';
import SettingsSectionHeader from '../SettingsSectionHeader.vue';
import SettingsGroup from '../primitives/SettingsGroup.vue';
import SettingsBlock from '../primitives/SettingsBlock.vue';
import SettingsRow from '../primitives/SettingsRow.vue';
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

const TTS_ADVANCED_TARGETS = [
  'tts.provider',
  'tts.allow_cloud_fallback',
  'tts.pitch',
  'tts.sample_rate',
  'tts.dsp',
  'edge tts',
  'cloud fallback',
  'облачный резерв',
  'провайдер синтеза',
  'частота дискретизации',
  'sample rate',
  'тон голоса',
  'pitch',
  'webaudio dsp'
];

const isTtsAdvancedOpen = ref(false);

watch(
  [() => settingsStore.pendingHighlightId, () => settingsStore.pendingHighlightQuery],
  ([targetId, query]) => {
    const haystack = `${targetId || ''} ${query || ''}`.toLowerCase();
    if (!haystack.trim()) return;
    if (TTS_ADVANCED_TARGETS.some(token => haystack.includes(token))) {
      isTtsAdvancedOpen.value = true;
    }
  },
  { flush: 'sync', immediate: true }
);

const stopVoice = () => {
  window.dispatchEvent(new CustomEvent('arc:stop-audio'));
};
</script>

<template>
  <section id="section-tts" class="scroll-mt-14 flex flex-col gap-8 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Голос · Подсистема 02"
      title="Синтез речи (TTS)"
      description="Локальный движок генерации голоса Silero TTS v5.6, тембр звучания, правила произношения и профиль нагрузки."
      :statusLabel="ttsStatus.headerLabel"
      :statusTone="ttsStatus.headerTone"
      blockCountText="3 функциональные группы"
      :icon="Volume2"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div id="section-tts-content" class="flex flex-col gap-8">
      <!-- Группа 01: Голосовой профиль и звучание -->
      <SettingsGroup
        indexLabel="01"
        title="Голосовой профиль и звучание"
        description="Выбор диктора, громкость, темп и частота дискретизации синтезатора."
        :badgeText="`${settingsStore.ttsSampleRate} Гц`"
      >
        <SettingsBlock>
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <SettingsRow
              id="tts.preset"
              label="Голос диктора (Silero TTS)"
              description="Выберите тембр голоса и прослушайте контрольную фразу."
              data-search="голосовой профиль voice preset спикер speaker диктор"
            >
              <div class="flex items-center gap-2 shrink-0">
                <div class="w-52 shrink-0">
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
                  class="px-3 py-2 flex items-center justify-center bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--accent)] border border-[var(--arc-hairline)] rounded-[8px] transition shrink-0 cursor-pointer text-xs font-mono font-semibold"
                >
                  ▶ Тест
                </button>
              </div>
            </SettingsRow>

            <div class="p-4 sm:p-5 flex flex-col gap-4 bg-[var(--arc-well)]">
              <div id="tts.volume" data-setting-id="tts.volume" data-search="громкость голоса tts volume синтез речи">
                <ArcSlider v-model="voiceVolumePercent" :min="0" :max="100" :step="1" unit="%" label="Громкость синтеза речи" :show-value="true" />
              </div>
              <div id="tts.speed" data-setting-id="tts.speed" class="pt-3 border-t border-[var(--arc-divider)]" data-search="скорость речи tts speed темп">
                <ArcSlider v-model="settingsStore.ttsSpeed" :min="0.5" :max="2.0" :step="0.05" unit="x" label="Скорость речи" :show-value="true" />
              </div>
            </div>

            <details
              :open="isTtsAdvancedOpen"
              data-testid="tts-advanced-disclosure"
              class="group bg-[var(--arc-well)]"
              @toggle="isTtsAdvancedOpen = ($event.target as HTMLDetailsElement).open"
            >
              <summary class="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 text-xs font-mono text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] cursor-pointer select-none min-h-[40px]">
                <span class="flex items-center gap-2 flex-wrap min-w-0">
                  <span>Расширенные параметры синтеза</span>
                  <span class="text-[var(--arc-text-machine)]">· {{ ttsStatus.activeEngineLabel }} · {{ settingsStore.ttsSampleRate }} Гц</span>
                </span>
                <span class="transition-transform duration-200 group-open:rotate-180 shrink-0">▼</span>
              </summary>

              <div class="flex flex-col divide-y divide-[var(--arc-divider)] border-t border-[var(--arc-divider)] bg-[var(--arc-plane)]">
                <SettingsRow
                  id="tts.provider"
                  data-setting-id="tts.provider"
                  label="TTS-движок"
                  description="Выбор базового движка синтеза речи (Auto / Silero / Edge / Native SAPI)."
                  data-search="провайдер синтеза речи tts provider auto silero edge native sapi движок"
                >
                  <div class="flex flex-wrap items-center gap-2 shrink-0">
                    <span class="px-2.5 py-1.5 rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] text-xs font-mono text-[var(--arc-text-muted)]">
                      Подтверждён: <strong class="text-[var(--arc-text-primary)]">{{ ttsStatus.activeEngineLabel }}</strong>
                    </span>
                    <div class="w-60 shrink-0">
                      <ArcSelect
                        :model-value="settingsStore.ttsProvider"
                        :options="providerOptions"
                        @update:model-value="onProviderValueChange"
                      />
                    </div>
                  </div>
                </SettingsRow>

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

                <div class="p-4 sm:p-5 bg-[var(--arc-well)]">
                  <div id="tts.pitch" data-setting-id="tts.pitch" data-search="тон голоса tts pitch высота">
                    <ArcSlider v-model="settingsStore.ttsPitch" :min="-20" :max="20" :step="1" unit="%" label="Тон голоса (Pitch)" :show-value="true" />
                  </div>
                </div>

                <SettingsRow
                  id="tts.sample_rate"
                  label="Частота дискретизации (Качество звука)"
                  description="Более высокая частота обеспечивает чистый студийный тембр."
                  data-search="качество звука частота дискретизации sample rate 48000"
                >
                  <div class="w-36 shrink-0">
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
                  label="Аналоговый тембр (WebAudio DSP)"
                  description="Дополнительная частотная фильтрация аудиопотока в браузере."
                  data-search="эффект робота webaudio dsp фильтрация"
                >
                  <ArcToggle v-model="settingsStore.voiceDspEnabled" />
                </SettingsRow>
              </div>
            </details>

            <div class="px-5 py-3.5 flex flex-col gap-3 bg-[var(--arc-well)]">
              <div v-if="uiStore.reactorState === 'speaking'" class="flex items-center justify-between gap-3 p-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)]">
                <span class="text-xs font-mono font-semibold text-[var(--accent)] uppercase tracking-wider">Воспроизведение речи...</span>
                <button
                  type="button"
                  @click="stopVoice"
                  class="px-3 py-1.5 bg-[var(--arc-hover)] text-[var(--status-err)] border border-[var(--status-err)]/30 rounded-[8px] text-xs font-mono font-semibold uppercase flex items-center gap-1.5 cursor-pointer"
                >
                  <Square class="w-3.5 h-3.5" />
                  <span>Остановить</span>
                </button>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-3">
                  <div class="flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full" :class="serverDotClass"></span>
                    <span class="text-xs font-mono text-[var(--arc-text-muted)]">
                      {{ ttsStatus.serverStatusLabel }} · Уровень: <strong class="text-[var(--arc-text-primary)]">{{ currentTier }}</strong>
                    </span>
                  </div>
                  <div class="flex items-center gap-2" :title="ttsStatus.dictionariesDetail">
                    <span class="w-2 h-2 rounded-full" :class="dictDotClass"></span>
                    <span class="text-xs font-mono text-[var(--arc-text-muted)]">{{ ttsStatus.dictionariesLabel }}</span>
                  </div>
                  <div class="flex items-center gap-2" :title="ttsStatus.dependenciesDetail">
                    <span class="w-2 h-2 rounded-full" :class="depsDotClass"></span>
                    <span class="text-xs font-mono text-[var(--arc-text-muted)]">{{ ttsStatus.dependenciesLabel }}</span>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    :disabled="reloadingDictionaries || sileroServerStatus !== 'online'"
                    @click="reloadDictionaries"
                    class="px-3 py-1.5 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] disabled:opacity-40 text-[var(--arc-text-primary)] border border-[var(--arc-hairline)] rounded-[8px] text-xs font-mono font-semibold cursor-pointer disabled:cursor-not-allowed transition"
                    :title="ttsStatus.dictionariesDetail"
                  >
                    {{ reloadingDictionaries ? 'Обновление...' : 'Обновить словари' }}
                  </button>
                  <button
                    type="button"
                    @click="restartServer"
                    class="px-3 py-1.5 bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--status-warn)] border border-[var(--arc-hairline)] rounded-[8px] text-xs font-mono uppercase font-semibold cursor-pointer transition"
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
        :badgeText="settingsStore.ttsPutAccent ? 'Ударения ВКЛ' : 'Базовый'"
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
          >
            <div class="flex gap-1 p-1 bg-[var(--arc-well)] rounded-[10px] border border-[var(--arc-hairline)] shrink-0">
              <button
                v-for="tier in ([{ id: 'turbo', label: 'Максимум' }, { id: 'auto', label: 'Авто' }, { id: 'eco', label: 'Экономия' }] as const)"
                :key="tier.id"
                type="button"
                @click="settingsStore.voiceManualTier = tier.id"
                class="px-3 py-1.5 rounded-[7px] text-xs font-mono font-semibold transition cursor-pointer"
                :class="settingsStore.voiceManualTier === tier.id
                  ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)]'
                  : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
              >
                {{ tier.label }}
              </button>
            </div>
          </SettingsRow>

          <div class="px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]">
            <CrossLink tab="system" sectionId="section-storage" label="Кэш синтеза и автоочистка (Хранилище)" />
            <CrossLink tab="voice" sectionId="section-voice-audio" label="Калибровка микрофона и авто-озвучка" />
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>
