<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { useUIStore } from '../../../../../stores/ui.store';
import { useVoice } from '../../../../../composables/useVoice';
import { useMicTest } from '../../../composables/useMicTest';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../../components/ui/ArcSlider.vue';
import ArcSelect from '../../../../../components/ui/ArcSelect.vue';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import SttWakeWords from '../stt/SttWakeWords.vue';
import VoiceActivationBlock from './VoiceActivationBlock.vue';
import { Radio, Mic, MicOff } from 'lucide-vue-next';

const store = useSettingsStore();
const uiStore = useUIStore();
const { isListening, rmsLevel, startListening, stopListening, calibrateNoiseLevel } = useVoice();
const micTest = useMicTest();
const microphones = ref<InputDeviceInfo[]>([]);
const selectedMic = computed({
  get: () => store.sttSelectedMic,
  set: (val: string) => { store.sttSelectedMic = val; }
});
const passiveRms = ref(0);

let passiveAudioStream: MediaStream | null = null;
let passiveAudioCtx: AudioContext | null = null;
let passiveAnalyser: AnalyserNode | null = null;
let passiveAnimationId: number | null = null;
let passiveInitSeq = 0;

const initPassiveAudio = async () => {
  const seq = ++passiveInitSeq;
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (seq !== passiveInitSeq) return;
    microphones.value = devices.filter(d => d.kind === 'audioinput') as InputDeviceInfo[];
    if (microphones.value.length > 0 && (!selectedMic.value || !microphones.value.some(d => d.deviceId === selectedMic.value))) {
      selectedMic.value = microphones.value[0].deviceId;
    } else if (microphones.value.length === 0 && selectedMic.value) {
      selectedMic.value = '';
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(
        selectedMic.value ? { audio: { deviceId: { exact: selectedMic.value } } } : { audio: true }
      );
    } catch (err: any) {
      if (selectedMic.value && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } else { throw err; }
    }
    if (seq !== passiveInitSeq) { stream.getTracks().forEach(t => { try { t.stop(); } catch {} }); return; }
    passiveAudioStream = stream;
    stream.getAudioTracks().forEach((track) => {
      track.onended = () => { if (passiveAudioStream === stream) { stopPassiveAudio(); passiveRms.value = 0; } };
    });
    passiveAudioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const source = passiveAudioCtx.createMediaStreamSource(passiveAudioStream);
    passiveAnalyser = passiveAudioCtx.createAnalyser();
    passiveAnalyser.fftSize = 64;
    source.connect(passiveAnalyser);
    const dataArray = new Uint8Array(passiveAnalyser.frequencyBinCount);
    const checkVolume = () => {
      if (!passiveAnalyser) return;
      passiveAnalyser.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) { const val = (dataArray[i] - 128) / 128; sum += val * val; }
      passiveRms.value = passiveRms.value * 0.4 + Math.sqrt(sum / dataArray.length) * 0.6;
      passiveAnimationId = requestAnimationFrame(checkVolume);
    };
    checkVolume();
  } catch {
    passiveRms.value = 0;
    console.warn('VoiceAudioSection: Passive mic stream access unavailable.');
  }
};

const stopPassiveAudio = () => {
  passiveInitSeq++;
  if (passiveAnimationId) cancelAnimationFrame(passiveAnimationId);
  passiveAnimationId = null;
  if (passiveAudioStream) {
    passiveAudioStream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    passiveAudioStream = null;
  }
  if (passiveAudioCtx && passiveAudioCtx.state !== 'closed') {
    try { passiveAudioCtx.close()?.catch(() => {}); } catch {}
    passiveAudioCtx = null;
  }
  passiveAnalyser = null;
};

const currentRms = computed(() => isListening.value ? Math.max(rmsLevel.value || 0, passiveRms.value) : passiveRms.value);

const visualRmsBars = computed(() => {
  const barsCount = 14;
  const activeBars = Math.min(barsCount, Math.round(currentRms.value * 35));
  return Array.from({ length: barsCount }, (_, i) => i < activeBars);
});

const summaryItems = computed<SummaryStripItem[]>(() => [
  {
    label: 'Канал микрофона',
    value: isListening.value ? 'Слушает эфир' : 'Ожидание',
    valueKind: 'prose',
    detail: microphones.value.length > 0 ? `Устройств: ${microphones.value.length}` : 'Системный вход',
    tone: isListening.value ? 'ok' : 'off'
  },
  {
    label: 'Порог VAD и шум',
    value: `${store.sttVolumeThreshold.toFixed(3)}`,
    valueKind: 'metric',
    detail: store.sttNoiseReduction ? 'RNNoise фильтрация ВКЛ' : 'RNNoise ВЫКЛ',
    tone: store.voiceCalibrationStatus === 'ready' ? 'ok' : 'warn'
  },
  {
    label: 'Кодовые фразы',
    value: store.sttKeywordsEnabled ? `${(store.wakeWords || []).length} активны` : 'Отключены',
    valueKind: store.sttKeywordsEnabled ? 'metric' : 'prose',
    detail: 'Wake Words активация',
    tone: store.sttKeywordsEnabled ? 'accent' : 'off'
  },
  {
    label: 'Диалоговый микшер',
    value: store.autoDuckMusic ? `Ducking -${store.audioDuckingPercentage}%` : 'Без приглушения',
    valueKind: store.autoDuckMusic ? 'metric' : 'prose',
    detail: store.autoSpeak ? 'Авто-озвучка ВКЛ' : 'Авто-озвучка ВЫКЛ',
    tone: store.autoDuckMusic ? 'accent' : 'default'
  }
]);

const toggleMicListening = async () => {
  if (isListening.value) {
    uiStore.setListening(false);
    stopListening();
  } else {
    uiStore.setListening(true);
    try { await startListening(); } catch (err) {
      console.error('Failed to start voice STT:', err);
      uiStore.setListening(false);
    }
  }
};

const handleAudioDeviceChange = () => { stopPassiveAudio(); void initPassiveAudio(); };
watch(selectedMic, () => { stopPassiveAudio(); void initPassiveAudio(); });
onMounted(() => {
  void initPassiveAudio();
  navigator.mediaDevices?.addEventListener?.('devicechange', handleAudioDeviceChange);
});
onUnmounted(() => {
  navigator.mediaDevices?.removeEventListener?.('devicechange', handleAudioDeviceChange);
  stopPassiveAudio();
});

const runMicTest = () => { micTest.startMicTest(store.sttSelectedMic); };

const startCalibration = async () => {
  try {
    store.voiceCalibrationStatus = 'in_progress';
    if (typeof (window as any).api?.startCalibration === 'function') {
      await (window as any).api.startCalibration();
    }
    const finalThreshold = await calibrateNoiseLevel();
    uiStore.speak(`Калибровка завершена. Автоматический порог шума установлен на значение ${finalThreshold}.`);
  } catch (err) {
    console.error('Calibration failed:', err);
    uiStore.speak('Калибровка не удалась. Пожалуйста, убедитесь, что микрофон подключен.');
    store.voiceCalibrationStatus = 'absent';
  }
};
</script>

<template>
  <section id="section-voice-audio" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Голос"
      title="Микрофон и активация"
      description="Выбор микрофона, проверка записи, слова активации и приглушение музыки во время диалога."
      :statusLabel="isListening ? 'МИКРОФОН АКТИВЕН' : 'В ОЖИДАНИИ'"
      :statusTone="isListening ? 'ok' : 'off'"
      blockCountText="3 группы"
      :compactOnMobile="true"
      :icon="Radio"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div class="flex flex-col gap-6">
      <SettingsGroup
        indexLabel="01"
        title="Микрофон и проверка"
        description="Выбор устройства ввода, уровень сигнала и короткая пробная запись."
        :badgeText="isListening ? 'Слушает' : 'Ожидание'"
      >
        <SettingsBlock variant="plain">
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <div class="px-3.5 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 bg-[var(--arc-well)]">
              <div class="flex items-center gap-3.5 min-w-0">
                <button
                  type="button"
                  @click="toggleMicListening"
                  class="min-w-[44px] min-h-[44px] w-11 h-11 rounded-[10px] flex items-center justify-center transition-colors cursor-pointer shrink-0 border bg-[var(--arc-plane)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                  :class="isListening ? 'border-[var(--status-ok)]/40 text-[var(--status-ok)]' : 'border-[var(--arc-hairline)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
                  :title="isListening ? 'Выключить микрофон' : 'Включить микрофон'"
                  :aria-pressed="isListening ? 'true' : 'false'"
                >
                  <Mic v-if="isListening" class="w-5 h-5" />
                  <MicOff v-else class="w-5 h-5" />
                </button>
                <div class="flex flex-col gap-0.5 min-w-0">
                  <span class="text-xs font-sans font-semibold text-[var(--arc-text-primary)]">Активный канал захвата</span>
                  <span class="text-xs font-sans" :class="isListening ? 'text-[var(--status-ok)] font-medium' : 'text-[var(--arc-text-muted)]'">
                    {{ isListening ? 'Активен · слушает' : 'Ожидание · микрофон отключён' }}
                  </span>
                </div>
              </div>

              <div class="flex items-end gap-1 h-8 px-3 bg-[var(--arc-plane)] rounded-[8px] border border-[var(--arc-hairline)] select-none" title="Индикатор уровня входного аудиосигнала (RMS)">
                <span
                  v-for="(active, index) in visualRmsBars"
                  :key="index"
                  class="w-1 rounded-full transition-colors duration-150"
                  :class="[active ? 'bg-[var(--accent)]' : 'bg-[var(--arc-hover)]', index % 3 === 0 ? 'h-4' : index % 2 === 0 ? 'h-5' : 'h-3']"
                  :style="active && isListening ? { transform: `scaleY(${1.15 + (index % 3) * 0.12})` } : {}"
                ></span>
              </div>
            </div>

            <SettingsRow
              v-if="microphones.length > 0"
              id="voice.mic_device"
              label="Устройство захвата звука"
              description="Выберите системный микрофон для голосового управления."
              data-search="микрофон устройство ввода audio input microphone"
            >
              <div class="w-full sm:w-72 shrink-0">
                <ArcSelect
                  :model-value="selectedMic"
                  :options="microphones.map(mic => ({ label: mic.label || `Микрофон (${mic.deviceId.slice(0, 6)}...)`, value: mic.deviceId }))"
                  @update:model-value="val => { selectedMic = String(val); }"
                />
              </div>
            </SettingsRow>

            <SettingsRow
              id="voice.mictest"
              label="Тест микрофона (3 сек)"
              description="Записывает 3 секунды звука и воспроизводит для проверки чистоты тракта."
              data-search="тест микрофона mic test проверка запись воспроизведение"
            >
              <div class="flex items-center gap-2 shrink-0">
                <button
                  v-if="!micTest.isTesting.value"
                  type="button"
                  @click="runMicTest"
                  class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-sans font-medium rounded-[var(--radius-control,8px)] bg-transparent border border-[var(--arc-hairline)] text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-colors flex items-center gap-1.5 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  <Mic class="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Запустить тест</span>
                </button>
                <button
                  v-else
                  type="button"
                  @click="micTest.stopMicTest"
                  class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-sans font-medium rounded-[var(--radius-control,8px)] bg-transparent text-[var(--status-err)] border border-[var(--status-err)]/30 hover:bg-[var(--arc-hover)] transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  Остановить
                </button>
              </div>
            </SettingsRow>

            <div v-if="micTest.isTesting.value" class="p-3.5 mx-3.5 sm:mx-5 my-2.5 bg-[var(--arc-well)] border border-[var(--arc-hairline)] rounded-[10px] flex flex-wrap items-center justify-between gap-3">
              <div class="flex items-center gap-2.5">
                <div class="w-2.5 h-2.5 rounded-full shrink-0" :class="micTest.phase.value === 'recording' ? 'bg-[var(--status-err)]' : 'bg-[var(--status-ok)]'"></div>
                <span class="text-xs font-sans text-[var(--arc-text-primary)] tabular-nums">
                  {{ micTest.phase.value === 'recording' ? `Говорите в микрофон... ${micTest.secondsRemaining.value} с` : 'Прослушивание записи...' }}
                </span>
              </div>
              <div class="flex items-center gap-2">
                <span class="text-xs font-sans text-[var(--arc-text-muted)]">Уровень:</span>
                <div class="w-24 h-1.5 bg-[var(--arc-block)] rounded-full overflow-hidden border border-[var(--arc-hairline)]">
                  <div class="h-full bg-[var(--accent)] transition duration-75" :style="{ width: `${Math.min(100, Math.round(micTest.rmsLevel.value * 250))}%` }"></div>
                </div>
              </div>
            </div>
          </div>
        </SettingsBlock>
      </SettingsGroup>

      <SettingsGroup
        indexLabel="02"
        title="Калибровка и шум"
        description="Точная подстройка чувствительности микрофона и подавления фонового шума."
        :badgeText="store.voiceCalibrationStatus === 'ready' ? 'Откалибровано' : 'Ручной порог'"
      >
        <VoiceActivationBlock
          :calibration-status="store.voiceCalibrationStatus"
          v-model:volume-threshold="store.sttVolumeThreshold"
          v-model:noise-reduction="store.sttNoiseReduction"
          @calibrate="startCalibration"
        />
      </SettingsGroup>

      <!-- Группа 03: Голосовая активация и диалог -->
      <SettingsGroup
        indexLabel="03"
        title="Голосовая активация и диалог"
        description="Ключевые фразы вызова A.R.C., автоприглушение музыки и автоматическая озвучка."
        :badgeText="store.sttKeywordsEnabled ? 'Wake Words вкл.' : 'По кнопке'"
      >
        <SettingsBlock variant="plain">
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <SettingsRow id="voice.wakewords_toggle" label="Активация по ключевым фразам (Wake Words)" description="Режим постоянного ожидания вызова A.R.C. по кодовым словам." data-search="кодовые слова wake words активация голосом алекс джарвис">
              <ArcToggle v-model="store.sttKeywordsEnabled" />
            </SettingsRow>

            <SttWakeWords />

            <SettingsRow id="voice.auto_duck_music" data-setting-id="voice.auto_duck_music" label="Автоприглушение музыки при диалоге (Audio Ducking)" description="Автоматически снижать громкость музыки при обращении к АРК и во время диалога." data-search="приглушение музыки автоприглушение audio ducking громкость фон">
              <ArcToggle v-model="store.autoDuckMusic" />
            </SettingsRow>

            <div v-if="store.autoDuckMusic" class="px-3.5 sm:px-5 py-4 flex flex-col gap-2" data-setting-id="voice.audio_ducking_level" data-search="степень приглушения коэффициент ducking audio ducking громкость музыки">
              <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                <span class="text-xs font-sans font-medium text-[var(--arc-text-primary)]">Степень снижения громкости фона (Ducking)</span>
                <span class="text-xs font-sans text-[var(--arc-text-muted)]">Уменьшение на <span class="font-mono tabular-nums">{{ store.audioDuckingPercentage }}%</span></span>
              </div>
              <ArcSlider v-model="store.audioDuckingPercentage" :min="30" :max="90" :step="5" unit="%" :show-value="true" />
              <div class="flex flex-wrap justify-between gap-2 text-xs font-sans tabular-nums text-[var(--arc-text-hint)] mt-0.5">
                <span>Мягкое (-30%)</span>
                <span>Стандарт (-70%)</span>
                <span>Глубокое (-90%)</span>
              </div>
            </div>

            <SettingsRow id="voice.autospeak" label="Авто-озвучка ответов ассистента" description="Автоматически озвучивать входящие текстовые ответы ИИ в диалоге." data-search="автоматическая озвучка auto speak tts voice">
              <ArcToggle v-model="store.autoSpeak" />
            </SettingsRow>
          </div>

          <div class="px-3.5 sm:px-5 pt-3 pb-1 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-2">
            <CrossLink tab="voice" sectionId="section-stt" label="Распознавание речи (STT)" />
            <CrossLink tab="voice" sectionId="section-tts" label="Голос и громкость (TTS)" />
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>
