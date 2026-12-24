<script setup lang="ts">
import { ref, computed } from 'vue';
import { useSettingsStore } from '../../stores/settings.store';
import { useVoice } from '../../../../composables/useVoice';
import { Plus, Trash2, ShieldAlert, Check, Sparkles } from 'lucide-vue-next';

const settingsStore = useSettingsStore();
const { postProcessTranscription } = useVoice();

const wrongWord = ref('');
const correctWord = ref('');
const errorMsg = ref('');
const showConfirmClear = ref(false);

const testInput = ref('');
const testResult = computed(() => {
  if (!testInput.value) return '';
  return postProcessTranscription(testInput.value);
});

const handleAddNew = () => {
  errorMsg.value = '';
  const ww = wrongWord.value.trim().toLowerCase();
  const cw = correctWord.value.trim();

  if (!ww) {
    errorMsg.value = 'Слово ошибки не может быть пустым';
    return;
  }
  if (!cw) {
    errorMsg.value = 'Исправленное слово не может быть пустым';
    return;
  }

  if (settingsStore.sttCorrections && settingsStore.sttCorrections[ww]) {
    errorMsg.value = `Пара для ошибки "${ww}" уже существует!`;
    return;
  }

  settingsStore.addSttCorrection(ww, cw);
  wrongWord.value = '';
  correctWord.value = '';
};

const handleRemove = (key: string) => {
  settingsStore.removeSttCorrection(key);
};

const confirmClearAll = () => {
  settingsStore.clearSttCorrections();
  showConfirmClear.value = false;
};
</script>

<template>
  <div class="flex flex-col gap-4 text-[var(--arc-text-primary)]">
    <!-- Quick Form -->
    <div class="flex flex-col gap-2.5 pb-4 border-b border-[var(--arc-divider)]">
      <div class="flex flex-wrap items-baseline gap-2">
        <span class="text-xs font-sans font-semibold text-[var(--arc-text-primary)]">Добавить замену</span>
        <span class="text-xs font-sans text-[var(--arc-text-hint)]">Постобработка и автозамена оговорок</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          v-model="wrongWord"
          type="text"
          placeholder="Слово с ошибкой (например: ютубе)"
          class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] px-3 py-1.5 text-xs font-sans text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-hint)] focus:outline-none focus:border-[var(--accent)] transition-colors"
          @keyup.enter="handleAddNew"
        />
        <div class="flex items-center gap-2">
          <input
            v-model="correctWord"
            type="text"
            placeholder="Исправление (например: ютуб)"
            class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] px-3 py-1.5 text-xs font-sans text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-hint)] focus:outline-none focus:border-[var(--accent)] transition-colors"
            @keyup.enter="handleAddNew"
          />
          <button
            type="button"
            @click="handleAddNew"
            class="min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center bg-[var(--arc-selected)] hover:bg-[var(--arc-hover)] text-[var(--accent)] rounded-[var(--radius-control,8px)] border border-[rgba(var(--accent-rgb),0.4)] transition-colors shrink-0 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            title="Добавить в словарь"
            aria-label="Добавить в словарь"
          >
            <Plus class="w-4 h-4" />
          </button>
        </div>
      </div>
      <span v-if="errorMsg" class="text-xs font-sans text-[var(--status-err)] mt-0.5 select-none">{{ errorMsg }}</span>
    </div>

    <!-- Items List Table -->
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap justify-between items-center gap-2 text-xs font-sans text-[var(--arc-text-muted)]">
        <span>Текущие пары (<span class="font-mono tabular-nums">{{ Object.keys(settingsStore.sttCorrections || {}).length }}</span>)</span>
        <button
          v-if="Object.keys(settingsStore.sttCorrections || {}).length > 0"
          type="button"
          @click="showConfirmClear = true"
          class="min-h-[44px] sm:min-h-[32px] px-2 text-xs font-sans font-medium text-[var(--status-err)] hover:underline transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          Очистить все
        </button>
      </div>

      <!-- Dictionary Items Grid -->
      <div class="max-h-[180px] overflow-y-auto custom-scrollbar border border-[var(--arc-hairline)] rounded-[10px] bg-[var(--arc-well)] divide-y divide-[var(--arc-divider)]">
        <div
          v-if="!settingsStore.sttCorrections || Object.keys(settingsStore.sttCorrections).length === 0"
          class="p-4 text-center text-[var(--arc-text-muted)] text-xs font-sans select-none italic"
        >
          Нет замен. Добавьте свои варианты для улучшения распознавания.
        </div>
        <div
          v-else
          v-for="[wrong, correct] in Object.entries(settingsStore.sttCorrections)"
          :key="wrong"
          class="flex items-center justify-between gap-2 pl-3 pr-1 py-1 sm:py-1.5 hover:bg-[var(--arc-hover)] transition-colors"
        >
          <div class="flex items-center gap-2 text-xs font-mono truncate min-w-0">
            <span class="text-[var(--status-err)] truncate">{{ wrong }}</span>
            <span class="text-[var(--arc-text-hint)] select-none shrink-0">→</span>
            <span class="text-[var(--status-ok)] truncate">{{ correct }}</span>
          </div>
          <button
            type="button"
            @click="handleRemove(wrong)"
            class="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] flex items-center justify-center text-[var(--arc-text-muted)] hover:text-[var(--status-err)] hover:bg-[var(--arc-plane)] rounded-[var(--radius-control,8px)] transition-colors shrink-0 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            title="Удалить"
            aria-label="Удалить"
          >
            <Trash2 class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>

    <!-- Confirm Dialog Overlay (Inline) -->
    <div v-if="showConfirmClear" class="p-3.5 border border-[var(--status-err)]/30 bg-[var(--arc-well)] rounded-[10px] flex flex-col gap-2.5 animate-fadeIn">
      <div class="flex items-center gap-2">
        <ShieldAlert class="w-4 h-4 text-[var(--status-err)] shrink-0" />
        <span class="text-xs font-sans font-semibold text-[var(--status-err)]">Подтверждение очистки словаря</span>
      </div>
      <p class="text-xs font-sans text-[var(--arc-text-secondary)] leading-normal">Вы действительно хотите безвозвратно удалить все записи в словаре исправлений?</p>
      <div class="flex flex-wrap gap-2 justify-end">
        <button
          type="button"
          @click="showConfirmClear = false"
          class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-sans font-medium text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          Отмена
        </button>
        <button
          type="button"
          @click="confirmClearAll"
          class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 text-xs font-sans font-medium text-[var(--status-err)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] border border-[var(--status-err)]/35 rounded-[var(--radius-control,8px)] transition-colors flex items-center gap-1.5 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
        >
          <Check class="w-3.5 h-3.5" />
          <span>Полная очистка</span>
        </button>
      </div>
    </div>

    <!-- Interactive Correction Validator -->
    <div class="p-3.5 bg-[var(--arc-well)] border border-[var(--arc-hairline)] rounded-[10px] flex flex-col gap-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-sans font-semibold text-[var(--accent)] flex items-center gap-1.5">
          <Sparkles class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>Проверить сопоставление словаря</span>
        </span>
        <span class="text-xs font-sans text-[var(--arc-text-hint)]">Живой тест оговорок</span>
      </div>
      <input
        v-model="testInput"
        type="text"
        placeholder="Введите фразу с оговоркой (например: открый ютубе)"
        class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] px-3 py-1.5 text-xs font-sans text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-hint)] focus:outline-none focus:border-[var(--accent)] transition-colors"
      />
      <div v-show="testInput" class="flex flex-col gap-1.5 p-2.5 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-[8px] text-xs animate-fadeIn">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-sans text-[var(--arc-text-muted)] shrink-0">Исходный текст:</span>
          <span class="font-mono text-[var(--arc-text-secondary)] truncate max-w-[70%]">{{ testInput }}</span>
        </div>
        <div class="h-px bg-[var(--arc-divider)] my-0.5"></div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-sans text-[var(--accent)] shrink-0">После замены:</span>
          <span class="font-mono text-[var(--status-ok)] font-semibold truncate max-w-[70%] select-all">{{ testResult }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
