<template>
  <div 
    ref="rowRef"
    :id="id || computedId"
    class="group/row flex justify-between px-3.5 sm:px-5 py-3 sm:py-3.5 min-h-[52px] sm:min-h-[56px] hover:bg-[var(--arc-hover)] transition-colors duration-200 relative"
    :class="[
      layout === 'stacked'
        ? 'flex-col items-stretch gap-2.5'
        : layout === 'adaptive'
          ? 'flex-col items-stretch gap-2.5 sm:flex-row sm:items-center sm:gap-6'
          : 'flex-row items-center gap-3 sm:gap-6',
      { 'opacity-50 pointer-events-none': disabled }
    ]"
    :style="{ fontFamily: 'var(--font-ui)' }"
    :data-search="computedSearchData"
    :data-setting-id="rowId"
    :data-frequency="effectiveFrequency"
    :data-compact-visibility="effectiveCompactVisibility"
  >
    <!-- Label, hint, help tooltip and crosslink column -->
    <div :class="layout === 'stacked' ? 'w-full min-w-0' : 'flex-1 min-w-0 max-w-[68ch] sm:pr-2'">
      <div class="flex items-center gap-1.5 sm:gap-2 flex-wrap">
        <span class="text-[13.5px] sm:text-[14px] font-medium text-[var(--arc-text-primary)] group-hover/row:text-[var(--arc-text-primary)] leading-[1.35] transition-colors">
          {{ label }}
        </span>

        <!-- Term Help Tooltip (Desktop floating popover / Mobile inline disclosure) -->
        <div v-if="termTip" class="relative group/tip inline-flex">
          <button
            type="button"
            class="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -m-2.5 md:min-w-0 md:min-h-0 md:m-0 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-full"
            :aria-expanded="isTipOpen"
            :aria-controls="tipId"
            :aria-label="termTitle ? `Справка: ${termTitle}` : `Справка: ${label}`"
            @click="isTipOpen = !isTipOpen"
          >
            <span class="w-5 h-5 md:w-4 md:h-4 rounded-full border border-[var(--arc-hairline)] bg-[var(--arc-well)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:border-[var(--arc-edge-strong)] text-xs font-mono flex items-center justify-center transition-colors">
              ?
            </span>
          </button>
          <div class="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden md:group-hover/tip:block md:group-focus-within/tip:block z-50 w-64 p-3 rounded-[14px] bg-[var(--arc-popover)] border border-[var(--arc-edge-strong)] text-xs text-[var(--arc-text-secondary)] shadow-2xl leading-relaxed pointer-events-none text-left">
            <span v-if="termTitle" class="block font-semibold text-[var(--arc-text-primary)] mb-1">{{ termTitle }}</span>
            <span>{{ termTip }}</span>
          </div>
        </div>

        <slot name="badge" />
      </div>

      <!-- Mobile Inline Help Panel (inside row flow, never clips off viewport edge) -->
      <div
        v-if="termTip && isTipOpen"
        :id="tipId"
        role="note"
        class="md:hidden mt-2 w-full p-3 rounded-[10px] bg-[var(--arc-well)] border border-[var(--arc-hairline)] text-xs text-[var(--arc-text-secondary)] leading-relaxed break-words"
      >
        <span v-if="termTitle" class="block font-semibold text-[var(--arc-text-primary)] mb-1">{{ termTitle }}</span>
        <span>{{ termTip }}</span>
      </div>

      <!-- Hint description (human, concise <= 68 chars per line) -->
      <div v-if="description" class="text-[12.5px] sm:text-[13px] text-[var(--arc-text-hint)] leading-[1.45] mt-1 max-w-[64ch]">
        {{ description }}
      </div>

      <!-- Cross link slot -->
      <div v-if="$slots.link" class="mt-2">
        <slot name="link" />
      </div>

      <!-- Extra technical caption if provided -->
      <div v-if="tech" class="text-xs font-mono tabular-nums text-[var(--arc-text-machine)] mt-1.5">
        {{ tech }}
      </div>
    </div>

    <!-- Control column on the right (or full-width below when stacked/adaptive-mobile) -->
    <div
      :class="layout === 'stacked'
        ? 'w-full min-w-0 flex flex-wrap items-center gap-2'
        : layout === 'adaptive'
          ? 'w-full sm:w-auto sm:shrink-0 flex flex-wrap items-center gap-2 sm:gap-3 sm:self-center min-w-0'
          : 'shrink-0 flex items-center justify-end gap-2 sm:gap-3 self-center'"
    >
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { useSettingsStore } from '../../stores/settings.store';
import { useSettingsVisibility, type CompactVisibility } from '../../composables/useSettingsVisibility';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../../../composables/useEscapeLayer';

const props = withDefaults(defineProps<{
  id?: string;
  label: string;
  description?: string;
  termTitle?: string;
  termTip?: string;
  tech?: string;
  disabled?: boolean;
  searchKeywords?: string;
  frequency?: 'core' | 'standard' | 'advanced' | 'setup-once' | 'debug-only';
  compactVisibility?: CompactVisibility;
  layout?: 'row' | 'adaptive' | 'stacked';
}>(), {
  layout: 'row'
});

const rowRef = ref<HTMLElement | null>(null);
const isTipOpen = ref(false);
const settingsStore = useSettingsStore();
const { frequencyById, compactVisibilityById } = useSettingsVisibility();

const computedId = computed(() => {
  return props.id || props.label.toLowerCase().replace(/[^a-zа-я0-9]/gi, '-');
});

const rowId = computed(() => props.id || computedId.value);
const tipId = computed(() => `tip-${rowId.value}`);

useEscapeLayer({
  priority: ESCAPE_PRIORITY.POPOVER,
  isActive: () => isTipOpen.value,
  onEscape: () => {
    isTipOpen.value = false;
  },
  label: 'SettingsRowTip'
});
const effectiveFrequency = computed(() => props.frequency ?? frequencyById.get(rowId.value));
const effectiveCompactVisibility = computed<CompactVisibility>(
  () => props.compactVisibility ?? compactVisibilityById.get(rowId.value) ?? 'by-frequency'
);

const computedSearchData = computed(() => {
  return `${props.searchKeywords || ''} ${props.label} ${props.description || ''} ${props.tech || ''} ${props.termTitle || ''} ${props.termTip || ''}`.toLowerCase();
});

function checkAndHighlight() {
  const pendingId = settingsStore.pendingHighlightId;
  const pendingQuery = settingsStore.pendingHighlightQuery;
  if (!pendingId && !pendingQuery) return;

  const currentId = (props.id || computedId.value).toLowerCase();
  const searchStr = computedSearchData.value;

  const idMatch = pendingId && (currentId === pendingId.toLowerCase() || currentId.includes(pendingId.toLowerCase()) || pendingId.toLowerCase().includes(currentId));
  const queryWords = (pendingQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const queryMatch = !pendingId && queryWords.length > 0 && queryWords.every(w => searchStr.includes(w));

  if ((idMatch || queryMatch) && rowRef.value) {
    const el = rowRef.value;
    const container = el.closest('.settings-scroll-container') as HTMLElement | null;

    nextTick(() => {
      if (typeof document !== 'undefined') {
        document.querySelectorAll('.search-highlight').forEach(item => item.classList.remove('search-highlight'));
      }
      if (container) {
        const elRect = el.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const top = container.scrollTop + (elRect.top - containerRect.top) - Math.max(24, (containerRect.height - elRect.height) / 3);
        container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      } else {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      let lastScrollTop = container ? container.scrollTop : -1;
      let sameCount = 0;
      let maxFrames = 60;
      let timerId: any = null;

      const finalize = () => {
        el.classList.add('search-highlight');
        settingsStore.setPendingHighlight(null);
        if (timerId) clearTimeout(timerId);
        timerId = setTimeout(() => {
          el.classList.remove('search-highlight');
        }, 2000);
      };

      const checkScroll = () => {
        maxFrames--;
        const currentScrollTop = container ? container.scrollTop : -1;
        if (Math.abs(currentScrollTop - lastScrollTop) < 1) {
          sameCount++;
        } else {
          sameCount = 0;
          lastScrollTop = currentScrollTop;
        }

        if (sameCount >= 3 || maxFrames <= 0) {
          finalize();
        } else {
          requestAnimationFrame(checkScroll);
        }
      };

      setTimeout(() => {
        requestAnimationFrame(checkScroll);
      }, 50);
    });
  }
}

onMounted(() => {
  checkAndHighlight();
});

watch(
  () => settingsStore.pendingHighlightId,
  (newVal) => {
    if (newVal) {
      nextTick(() => checkAndHighlight());
    }
  }
);
</script>
