<script setup lang="ts">
import { ref } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { X } from 'lucide-vue-next';

const settingsStore = useSettingsStore();
const newWordInput = ref('');

const handleAddWord = () => {
  const word = newWordInput.value.trim();
  if (word) {
    settingsStore.addWakeWord(word);
    newWordInput.value = '';
  }
};

const handleRemoveWord = (index: number) => {
  settingsStore.removeWakeWord(index);
};
</script>

<template>
  <div
    v-show="settingsStore.sttKeywordsEnabled"
    class="px-3.5 sm:px-5 py-3.5 flex flex-col gap-3"
    data-search="ключевое слово wake word менеджер фразы активации"
  >
    <div class="flex flex-col sm:flex-row sm:items-center gap-2.5">
      <input
        v-model="newWordInput"
        type="text"
        placeholder="Добавить кодовое слово..."
        class="w-full sm:flex-1 min-h-[44px] sm:min-h-[40px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[var(--radius-control,8px)] px-3 py-2 text-xs font-sans text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-hint)] focus:outline-none focus:border-[var(--accent)] transition-colors"
        @keyup.enter="handleAddWord"
      />
      <button
        type="button"
        @click="handleAddWord"
        class="min-h-[44px] sm:min-h-[40px] px-4 py-2 bg-transparent hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-primary)] rounded-[var(--radius-control,8px)] transition-colors cursor-pointer shrink-0 outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
      >
        Добавить
      </button>
    </div>

    <div class="flex flex-wrap gap-2">
      <div
        v-for="(word, idx) in settingsStore.wakeWords"
        :key="idx"
        class="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[32px] bg-[var(--arc-well)] border border-[var(--arc-hairline)] pl-3 pr-0.5 sm:pr-1 rounded-[var(--radius-control,8px)] text-xs font-sans text-[var(--arc-text-primary)]"
      >
        <span>{{ word }}</span>
        <button
          type="button"
          @click="handleRemoveWord(idx)"
          class="min-h-[44px] min-w-[44px] sm:min-h-[28px] sm:min-w-[28px] flex items-center justify-center rounded-[6px] hover:text-[var(--status-err)] text-[var(--arc-text-muted)] transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
          title="Удалить фразу"
          aria-label="Удалить фразу"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  </div>
</template>
