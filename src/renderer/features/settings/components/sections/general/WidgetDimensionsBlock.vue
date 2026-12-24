<template>
  <SettingsDisclosure
    id="widgets.dimensions"
    title="Размеры отдельных виджетов"
    description="Настройка типоразмера S, M или L для каждого прибора интерфейса."
    :badgeText="summaryText"
    testId="widgets-dimensions-disclosure"
  >
    <div class="divide-y divide-[var(--arc-divider)]">
      <div
        v-for="item in items"
        :key="item.key"
        class="px-3.5 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        :data-search="`${item.label} ${item.key} размер виджета s m l`"
      >
        <div class="flex flex-col gap-0.5 min-w-0">
          <span class="text-xs font-medium text-[var(--arc-text-primary)]">{{ item.label }}</span>
          <span class="text-xs text-[var(--arc-text-hint)]">{{ item.hint }}</span>
        </div>

        <div class="inline-flex flex-wrap gap-0.5 bg-[var(--arc-well)] p-1 rounded-[10px] border border-[var(--arc-hairline)] self-start sm:self-auto">
          <button
            v-for="s in SIZES"
            :key="`${item.key}-${s}`"
            type="button"
            @click="$emit('select', item.key, s)"
            class="px-2.5 py-0.5 text-xs font-mono font-bold rounded-[6px] transition cursor-pointer"
            :class="sizes[item.key] === s
              ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)]'
              : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
          >
            {{ s }}
          </button>
        </div>
      </div>
    </div>
  </SettingsDisclosure>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import SettingsDisclosure from '../../primitives/SettingsDisclosure.vue';

const SIZES = ['S', 'M', 'L'] as const;
type WidgetSize = (typeof SIZES)[number];

const props = defineProps<{
  sizes: Record<string, string>;
}>();

defineEmits<{
  (e: 'select', key: string, size: WidgetSize): void;
}>();

const items = [
  { key: 'music', label: 'Музыкальный хаб', hint: 'Медиа-панель и VK Музыка' },
  { key: 'tech-hud', label: 'Системный монитор', hint: 'Нагрузка CPU, RAM и потоков' },
  { key: 'timeline', label: 'Лента действий', hint: 'История задач и событий' },
  { key: 'smart-router', label: 'Схема маршрутизатора', hint: 'Выбор активных моделей' },
  { key: 'fps', label: 'Счётчик FPS', hint: 'Частота кадров 3D-сцены' }
] as const;

const summaryText = computed(() => {
  return items.map((i) => `${props.sizes[i.key] || 'M'}`).join(' · ');
});
</script>
