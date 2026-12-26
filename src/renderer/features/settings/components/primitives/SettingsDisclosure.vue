<template>
  <div
    :id="baseId"
    :data-testid="testId"
    class="overflow-hidden"
    :class="variant === 'plain'
      ? 'rounded-none border-0 bg-transparent'
      : 'rounded-[var(--arc-radius-block,14px)] border border-[var(--arc-hairline)] bg-[var(--arc-well)]'"
    :style="{ fontFamily: 'var(--font-ui)' }"
  >
    <button
      :id="triggerId"
      type="button"
      :aria-expanded="isEffectiveOpen ? 'true' : 'false'"
      :aria-controls="regionId"
      :title="isForcedOpen ? 'Раскрыто автоматически по совпадению поиска' : undefined"
      class="w-full py-3 flex items-center justify-between gap-3 text-left font-sans hover:bg-[var(--arc-hover)] transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)] min-h-[44px]"
      :class="variant === 'plain' ? 'px-2.5 sm:px-3.5 rounded-[var(--radius-control,8px)]' : 'px-3.5 sm:px-5'"
      @click="handleToggle"
    >
      <div class="flex flex-col gap-0.5 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <slot name="icon" />
          <span class="text-[13.5px] font-sans font-medium text-[var(--arc-text-primary)] leading-snug">
            {{ title }}
          </span>
          <span
            v-if="badgeText"
            class="text-xs font-mono text-[var(--arc-text-machine)] tabular-nums"
          >
            · {{ badgeText }}
          </span>
          <span
            v-if="modified"
            class="text-xs font-sans font-medium text-[var(--accent)]"
          >
            · Изменено
          </span>
          <span
            v-if="isForcedOpen"
            class="text-xs font-sans text-[var(--arc-text-secondary)]"
          >
            · Открыто поиском
          </span>
        </div>
        <span
          v-if="description"
          class="text-xs font-sans text-[var(--arc-text-hint)] leading-relaxed max-w-[68ch]"
        >
          {{ description }}
        </span>
      </div>

      <span class="shrink-0 inline-flex items-center gap-1.5 text-xs font-sans font-medium text-[var(--arc-text-secondary)]">
        <span :class="variant === 'plain' ? 'hidden sm:inline' : 'inline'">{{ toggleLabel }}</span>
        <ChevronDown
          class="w-4 h-4 text-[var(--arc-text-muted)] transition-transform duration-150"
          :class="isEffectiveOpen ? 'rotate-180 text-[var(--accent)]' : ''"
        />
      </span>
    </button>

    <div
      :id="regionId"
      ref="regionRef"
      role="region"
      :aria-labelledby="triggerId"
      :data-disclosure-open="isEffectiveOpen ? 'true' : 'false'"
      v-show="isEffectiveOpen"
      class="border-t border-[var(--arc-divider)]"
      :class="variant === 'plain' ? 'bg-transparent' : 'bg-[var(--arc-plane)]'"
    >
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, useId } from 'vue';
import { ChevronDown } from 'lucide-vue-next';
import { useSettingsNav } from '../../composables/useSettingsNav';
import { useSettingsStore } from '../../stores/settings.store';

const props = withDefaults(defineProps<{
  id?: string;
  title: string;
  description?: string;
  badgeText?: string;
  modified?: boolean;
  defaultOpen?: boolean;
  testId?: string;
  variant?: 'default' | 'plain';
}>(), {
  modified: false,
  defaultOpen: false,
  variant: 'default'
});

const autoId = useId();
const baseId = computed(() => props.id || `settings-disclosure-${autoId}`);
const triggerId = computed(() => `${baseId.value}-trigger`);
const regionId = computed(() => `${baseId.value}-region`);

const isOpen = ref<boolean>(props.defaultOpen);
const isMatchedBySearch = ref<boolean>(false);
const regionRef = ref<HTMLElement | null>(null);

const { searchQuery } = useSettingsNav();
const settingsStore = useSettingsStore();

const isForcedOpen = computed(() => isMatchedBySearch.value);
const isEffectiveOpen = computed(() => isOpen.value || isMatchedBySearch.value);
const toggleLabel = computed(() => (isForcedOpen.value ? 'Поиск' : isEffectiveOpen.value ? 'Свернуть' : 'Показать'));

function hasMatchingDescendant(): boolean {
  const root = regionRef.value;
  if (!root || typeof root.querySelectorAll !== 'function') return false;
  const pendingId = (settingsStore.pendingHighlightId || '').trim().toLowerCase();
  const rawQuery = (settingsStore.pendingHighlightQuery || searchQuery.value || '').trim().toLowerCase();
  if (!pendingId && !rawQuery) return false;
  const queryWords = rawQuery.split(/\s+/).filter(Boolean);
  const candidates = root.querySelectorAll('[data-setting-id], [id], [data-search]');
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i] as HTMLElement;
    const sid = (el.getAttribute?.('data-setting-id') || el.getAttribute?.('id') || '').toLowerCase();
    const sdata = (el.getAttribute?.('data-search') || '').toLowerCase();
    if (pendingId && sid && (sid === pendingId || sid.includes(pendingId) || pendingId.includes(sid))) {
      return true;
    }
    if (queryWords.length > 0 && sdata && queryWords.every((w) => sdata.includes(w))) {
      return true;
    }
  }
  return false;
}

async function syncSearchMatch() {
  const matched = hasMatchingDescendant();
  const wasOpen = isEffectiveOpen.value;
  isMatchedBySearch.value = matched;
  if (matched && !wasOpen) {
    await nextTick();
  }
}

function handleToggle() {
  if (isForcedOpen.value) return;
  isOpen.value = !isOpen.value;
}

onMounted(() => {
  void syncSearchMatch();
});

watch(
  [() => searchQuery.value, () => settingsStore.pendingHighlightId, () => settingsStore.pendingHighlightQuery],
  () => {
    void syncSearchMatch();
  }
);
</script>
