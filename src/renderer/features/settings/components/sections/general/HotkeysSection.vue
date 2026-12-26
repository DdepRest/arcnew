<template>
  <section id="section-hotkeys" class="scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Основные"
      :icon="Keyboard"
      title="Горячие клавиши"
      description="Сочетания для быстрого вызова A.R.C., переключения разделов и работы с голосом."
      :statusLabel="headerStatus.label"
      :statusTone="headerStatus.tone"
      :blockCountText="`${hotkeys.length} команд`"
      :compactOnMobile="true"
    />

    <SettingsNotice
      v-if="conflictReport && conflictReport.conflicts.length > 0"
      tone="warn"
      :title="`Обнаружены совпадения клавиш (${conflictReport.conflicts.length})`"
    >
      <div class="flex flex-col gap-2 mt-1">
        <div
          v-for="conflict in conflictReport.conflicts"
          :key="conflict.normalizedCombo"
          class="flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-[var(--arc-divider)] last:border-b-0 text-xs"
        >
          <kbd class="font-mono font-semibold text-[var(--status-warn)] bg-[var(--arc-plane)] px-2 py-0.5 rounded border border-[var(--status-warn)]/30">
            {{ conflict.displayCombo }}
          </kbd>
          <span class="font-sans text-[var(--arc-text-secondary)]">
            {{ conflict.commands.map(c => `${c.label} (${c.id})`).join('  ↔  ') }}
          </span>
        </div>
      </div>
    </SettingsNotice>

    <div class="flex flex-col gap-5 sm:gap-6">
      <SettingsGroup
        v-for="(category, idx) in categories"
        :key="category.id"
        :indexLabel="`0${idx + 1}`"
        :title="category.name"
        :description="category.desc"
        :badgeText="`${getHotkeysByCategory(category.id).length} команд`"
      >
        <SettingsBlock>
          <div class="flex flex-col divide-y divide-[var(--arc-divider)]">
            <SettingsRow
              v-for="hk in getHotkeysByCategory(category.id)"
              :key="hk.id"
              :id="'shortcuts.' + hk.id"
              :label="hk.label"
              :tech="hk.id"
              layout="adaptive"
            >
              <template v-if="hasCommandConflict(hk.id)" #badge>
                <span class="text-xs font-sans font-semibold text-[var(--status-warn)]">
                  СОВПАДЕНИЕ
                </span>
              </template>
              <div class="flex flex-wrap items-center gap-1.5">
                <template v-if="hk.keys && hk.keys.length > 0">
                  <kbd
                    v-for="combo in hk.keys"
                    :key="combo"
                    class="text-xs font-mono bg-[var(--arc-well)] px-2.5 py-1 rounded-[var(--radius-control,8px)] border shrink-0 tracking-wide tabular-nums"
                    :class="isComboConflicting(hk.id, combo)
                      ? 'border-[var(--status-warn)]/60 text-[var(--status-warn)]'
                      : 'border-[var(--arc-hairline)] text-[var(--arc-text-primary)]'"
                  >
                    {{ formatSingleCombo(combo) }}
                  </kbd>
                </template>
                <span
                  v-else
                  class="text-xs font-sans text-[var(--arc-text-muted)] shrink-0"
                >
                  Не задано
                </span>
              </div>
            </SettingsRow>
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { Keyboard } from 'lucide-vue-next';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsNotice from '../../primitives/SettingsNotice.vue';
import {
  hotkeysService,
  detectHotkeyConflicts,
  normalizeHotkeyCombo,
  type Hotkey,
  type HotkeyConflictReport
} from '../../../../../services/hotkeys.service';

const hotkeys = ref<Hotkey[]>([]);
const hasChecked = ref(false);

onMounted(() => {
  hotkeys.value = hotkeysService.getAll();
  hasChecked.value = true;
});

const conflictReport = computed<HotkeyConflictReport | null>(() => {
  if (!hasChecked.value) return null;
  return detectHotkeyConflicts(hotkeys.value);
});

const hasCommandConflict = (id: string) => {
  return Boolean(conflictReport.value?.conflictsByCommandId[id]?.length);
};

const isComboConflicting = (id: string, rawCombo: string) => {
  const conflictsForCmd = conflictReport.value?.conflictsByCommandId[id];
  if (!conflictsForCmd?.length) return false;
  const norm = normalizeHotkeyCombo(rawCombo);
  return norm ? conflictsForCmd.includes(norm) : false;
};

const categories = [
  { id: 'global', name: 'Глобальные сочетания', desc: 'Работают поверх других окон для быстрого вызова приложения и голоса.' },
  { id: 'navigation', name: 'Навигация', desc: 'Переключение между вкладками и панелями внутри A.R.C.' },
  { id: 'chat', name: 'Диалог', desc: 'Отправка сообщений, очистка контекста и голосовой ввод.' }
];

const getHotkeysByCategory = (cat: string) => {
  return hotkeys.value.filter(h => h.category === cat);
};

const formatSingleCombo = (combo: string) => {
  return combo.split('+').join(' + ');
};

const headerStatus = computed<{ label: string; tone: 'ok' | 'warn' | 'off' }>(() => {
  if (!conflictReport.value || conflictReport.value.checkedCount === 0) {
    return { label: 'Не проверено', tone: 'warn' };
  }
  const count = conflictReport.value.conflicts.length;
  if (count > 0) {
    return { label: `Совпадений: ${count}`, tone: 'warn' };
  }
  return { label: 'Конфликтов нет', tone: 'ok' };
});
</script>
