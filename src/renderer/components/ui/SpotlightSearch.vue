<template>
  <transition name="fade">
    <div
      v-if="isOpen"
      role="dialog"
      aria-modal="true"
      aria-label="Навигационный прожектор A.R.C."
      tabindex="-1"
      @click="close"
      @keydown="handleDialogKeydown"
      class="fixed inset-0 z-[50000] arc-glass-veil flex items-start justify-center pt-24 px-4 select-none"
    >
      <!-- Search Container (Tactile Obsidian Popover) -->
      <div
        ref="dialogPanel"
        tabindex="-1"
        @click.stop
        class="w-full max-w-xl bg-[var(--arc-popover)] border border-[var(--arc-hairline)] rounded-[20px] overflow-hidden flex flex-col max-h-[450px]"
        :style="{
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 24px 64px rgba(0, 0, 0, 0.85)'
        }"
      >
        <!-- Search Input -->
        <div
          class="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--arc-divider)] bg-[var(--arc-plane)]"
          :style="{ backgroundImage: 'var(--arc-sheen)' }"
        >
          <Search class="w-5 h-5 text-[var(--accent)] shrink-0" />
          <input
            ref="searchInput"
            v-model="query"
            type="text"
            aria-label="Поиск разделов и модулей"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="isOpen ? 'true' : 'false'"
            :aria-controls="resultsListId"
            :aria-activedescendant="activeOptionId"
            placeholder="Поиск разделов и модулей... (↑↓ стрелки, Enter выбор)"
            class="flex-1 bg-transparent border-none text-[var(--arc-text-primary)] text-sm outline-none placeholder-[var(--arc-text-muted)] font-mono tracking-wide"
            @keydown.down.prevent="moveSelection(1)"
            @keydown.up.prevent="moveSelection(-1)"
            @keydown.enter.prevent="selectActive"
          />
          <div class="flex items-center gap-1 shrink-0 font-mono text-xs text-[var(--arc-text-muted)] border border-[var(--arc-hairline)] bg-[var(--arc-input)] px-2 py-0.5 rounded-[6px] uppercase">
            ESC
          </div>
        </div>

        <!-- Results List -->
        <div class="flex-1 overflow-y-auto p-2 no-scrollbar">
          <div
            v-if="filteredTabs.length === 0"
            role="status"
            aria-live="polite"
            class="py-8 text-center text-xs font-mono text-[var(--arc-text-muted)] uppercase tracking-widest"
          >
            Ничего не найдено
          </div>

          <div
            :id="resultsListId"
            role="listbox"
            aria-label="Результаты поиска"
          >
            <div
              v-for="(item, idx) in filteredTabs"
              :key="item.name"
              :id="getOptionId(item.name)"
              role="option"
              :aria-selected="selectedIndex === idx ? 'true' : 'false'"
              @click="selectTab(item.name)"
              @mouseenter="selectedIndex = idx"
              class="w-full flex items-center justify-between px-3.5 py-2.5 rounded-[10px] transition duration-150 text-left cursor-pointer"
              :class="[
                selectedIndex === idx
                  ? 'bg-[var(--arc-selected)] border border-[var(--arc-hairline)] text-[var(--arc-text-primary)]'
                  : 'border border-transparent text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)]'
              ]"
            >
              <div class="flex items-center gap-3 min-w-0">
                <component
                  :is="item.icon"
                  class="w-4.5 h-4.5 shrink-0"
                  :class="[selectedIndex === idx ? 'text-[var(--accent)]' : 'text-[var(--arc-text-muted)]']"
                />
                <span class="font-mono text-xs uppercase tracking-wider truncate">{{ item.label }}</span>
              </div>

              <div class="flex items-center gap-1.5 shrink-0 font-mono text-xs text-[var(--arc-text-muted)] uppercase">
                <span v-if="selectedIndex === idx" class="text-[var(--accent)] font-bold">ВЫБРАТЬ ↵</span>
                <span v-else>РАЗДЕЛ</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Footer Info -->
        <div class="px-4 py-2.5 border-t border-[var(--arc-divider)] bg-[var(--arc-plane)] flex items-center justify-between text-xs font-mono text-[var(--arc-text-muted)] uppercase tracking-widest">
          <span>Навигационный прожектор A.R.C.</span>
          <div class="flex items-center gap-3">
            <span>↑↓ Перемещение</span>
            <span>↵ Выбор</span>
          </div>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { Search } from 'lucide-vue-next';
import { useUIStore } from '../../stores/ui.store';
import { useSettingsNav } from '../../features/settings/composables/useSettingsNav';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../composables/useEscapeLayer';
import {
  getSpotlightNavigationItems,
  type NavPresentationDef
} from '../../config/navigation.registry';
import { getNavigationIcon } from '../../config/navigation.icons';
import { restoreModalFocusSafely, trapModalTabFocus } from './arc-modal.helpers';

const resultsListId = 'spotlight-results-list';
const getOptionId = (name: string) => `spotlight-option-${name}`;

const uiStore = useUIStore();
const { navigateToSection } = useSettingsNav();
const isOpen = ref(false);
const query = ref('');
const selectedIndex = ref(0);
const searchInput = ref<HTMLInputElement | null>(null);
const dialogPanel = ref<HTMLElement | null>(null);
let previouslyFocusedElement: HTMLElement | null = null;

const tabsList = computed(() =>
  getSpotlightNavigationItems().map((item: NavPresentationDef) => ({
    name: item.id,
    label: item.labelRu,
    legacyLabel: item.tabBarLabel,
    icon: getNavigationIcon(item.iconKey),
    redirectTarget: item.redirectTarget
  }))
);

const filteredTabs = computed(() => {
  if (!query.value) return tabsList.value;
  const q = query.value.toLowerCase();
  return tabsList.value.filter(
    (tab) =>
      tab.label.toLowerCase().includes(q) ||
      tab.legacyLabel.toLowerCase().includes(q) ||
      tab.name.toLowerCase().includes(q)
  );
});

const activeOptionId = computed(() => {
  const item = filteredTabs.value[selectedIndex.value];
  return item ? getOptionId(item.name) : undefined;
});

watch(query, () => {
  selectedIndex.value = 0;
});

function getFocusableElements(): HTMLElement[] {
  if (!dialogPanel.value) return [];
  return Array.from(
    dialogPanel.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function handleDialogKeydown(e: KeyboardEvent) {
  if (e.key !== 'Tab' || !dialogPanel.value) return;
  const focusables = getFocusableElements();
  const result = trapModalTabFocus(
    focusables,
    document.activeElement as HTMLElement | null,
    dialogPanel.value,
    e.shiftKey
  );
  if (result.handled) {
    e.preventDefault();
  }
}

const open = () => {
  if (!isOpen.value) {
    if (typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !dialogPanel.value?.contains(active)) {
        previouslyFocusedElement = active;
      }
    }
    isOpen.value = true;
  }
  query.value = '';
  selectedIndex.value = 0;
  nextTick(() => {
    if (searchInput.value) {
      searchInput.value.focus();
    }
  });
};

const close = () => {
  if (!isOpen.value) return;
  isOpen.value = false;
  const target = previouslyFocusedElement;
  previouslyFocusedElement = null;
  nextTick(() => {
    restoreModalFocusSafely(target);
  });
};

const moveSelection = (direction: number) => {
  const len = filteredTabs.value.length;
  if (len === 0) return;
  selectedIndex.value = (selectedIndex.value + direction + len) % len;
};

const selectActive = () => {
  const item = filteredTabs.value[selectedIndex.value];
  if (item) {
    selectTab(item.name);
  }
};

const selectTab = (tab: NavPresentationDef['id']) => {
  const entry = tabsList.value.find((item) => item.name === tab);
  if (entry?.redirectTarget?.kind === 'settings') {
    void navigateToSection(entry.redirectTarget.tab, entry.redirectTarget.sectionId);
    uiStore.setActiveTab('settings');
    close();
    return;
  }
  uiStore.setActiveTab(tab);
  close();
};

useEscapeLayer({
  priority: ESCAPE_PRIORITY.OVERLAY,
  isActive: () => isOpen.value,
  onEscape: () => {
    close();
  },
  label: 'SpotlightSearch'
});

const handleKeyDown = (e: KeyboardEvent) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    if (isOpen.value) {
      close();
    } else {
      open();
    }
  }
};

const handleOpenEvent = () => {
  open();
};

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('open-spotlight', handleOpenEvent);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('open-spotlight', handleOpenEvent);
  if (previouslyFocusedElement) {
    restoreModalFocusSafely(previouslyFocusedElement);
    previouslyFocusedElement = null;
  }
});
</script>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.no-scrollbar::-webkit-scrollbar {
  display: none;
}
.no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
</style>
