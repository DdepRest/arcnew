<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue';
import { Sparkles, Activity, Search, Plus, Globe } from 'lucide-vue-next';
import { PRESETS, ProviderPreset } from './presetsData';
import ArcModal from '../../../../../components/ui/ArcModal.vue';
import {
  getPresetHealthBadge,
  probePresetHealth,
  type PresetHealthStatus
} from './preset-health.helper';

const emit = defineEmits<{
  (e: 'select-preset', preset: ProviderPreset): void;
}>();

const showAddMenu = ref(false);
const presetSearchQuery = ref('');
const selectedCategory = ref<'all' | 'free' | 'local' | 'cloud'>('all');
const presetHealthStatus = ref<Record<string, PresetHealthStatus>>({});
let isMounted = true;
let healthRunId = 0;
let activeControllers: AbortController[] = [];

const filteredPresets = computed(() => {
  let list = PRESETS;
  
  if (selectedCategory.value === 'free') {
    list = list.filter(p => p.freeTier === 'free' || p.freeTier === 'freemium');
  } else if (selectedCategory.value === 'local') {
    list = list.filter(p => p.type === 'local');
  } else if (selectedCategory.value === 'cloud') {
    list = list.filter(p => p.type === 'cloud');
  }

  const query = presetSearchQuery.value.toLowerCase().trim();
  if (!query) return list;

  return list.filter(p => 
    p.name.toLowerCase().includes(query) || 
    p.endpoint.toLowerCase().includes(query) ||
    p.model.toLowerCase().includes(query) ||
    (p.freeTierInfo && p.freeTierInfo.toLowerCase().includes(query))
  );
});

const abortPendingHealthChecks = () => {
  activeControllers.forEach(controller => controller.abort());
  activeControllers = [];
};

const checkAllPresetsHealth = () => {
  const runId = ++healthRunId;
  abortPendingHealthChecks();

  PRESETS.forEach((preset) => {
    if (preset.type !== 'local') {
      presetHealthStatus.value[preset.name] = 'unverified';
      return;
    }

    const controller = new AbortController();
    activeControllers.push(controller);
    presetHealthStatus.value[preset.name] = 'checking';

    probePresetHealth(preset, { signal: controller.signal })
      .then((result) => {
        if (isMounted && runId === healthRunId && result !== null) {
          presetHealthStatus.value[preset.name] = result;
        }
      })
      .catch(() => {
        if (isMounted && runId === healthRunId) {
          presetHealthStatus.value[preset.name] = 'offline';
        }
      })
      .finally(() => {
        const idx = activeControllers.indexOf(controller);
        if (idx !== -1) {
          activeControllers.splice(idx, 1);
        }
      });
  });
};

onUnmounted(() => {
  isMounted = false;
  healthRunId++;
  abortPendingHealthChecks();
});

const toggleAddMenu = () => {
  showAddMenu.value = !showAddMenu.value;
};

const handleSelectPreset = (preset: ProviderPreset) => {
  emit('select-preset', preset);
  showAddMenu.value = false;
};
</script>

<template>
  <div class="relative">
    <button 
      type="button"
      @click="toggleAddMenu"
      class="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[rgba(var(--accent-rgb),0.4)] rounded-[10px] text-xs font-sans font-semibold text-[var(--accent)] transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
      title="Добавить провайдера"
    >
      <Plus class="w-3.5 h-3.5" />
      <span>Добавить шаблон</span>
    </button>

    <!-- A.R.C. Core Cyber-HUD AI Service Catalog Modal -->
    <ArcModal
      :show="showAddMenu"
      @close="showAddMenu = false"
      title="Каталог сервисов"
      maxWidth="max-w-4xl"
    >
      <template #title-prefix>
        <Sparkles class="w-4 h-4 text-[var(--arc-text-muted)]" />
      </template>

      <div class="flex flex-col gap-5 p-1 sm:p-2 font-sans">
        <!-- Search and Ping Bar -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full">
          <div class="relative flex-1 w-full">
            <Search class="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-[var(--arc-text-muted)] pointer-events-none" />
            <input 
              v-model="presetSearchQuery" 
              type="text" 
              placeholder="Поиск сервиса..."
              class="w-full min-h-[44px] sm:min-h-[40px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] focus:border-[var(--accent)] rounded-[12px] pl-11 pr-12 py-2 text-sm text-[var(--arc-text-primary)] placeholder-[var(--arc-text-hint)] focus:outline-none transition"
            />
            <button 
              v-if="presetSearchQuery" 
              type="button"
              aria-label="Очистить поиск"
              @click="presetSearchQuery = ''" 
              class="min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer"
            >
              ✕
            </button>
          </div>
          
          <button 
            type="button"
            @click="checkAllPresetsHealth" 
            class="min-h-[44px] sm:min-h-[40px] shrink-0 text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] px-5 py-2 rounded-[12px] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] transition flex items-center justify-center gap-2 cursor-pointer outline-none"
            title="Проверка доступности локальных портов"
          >
            <Activity class="w-4 h-4 opacity-70" />
            Сетевой пинг
          </button>
        </div>

        <!-- Category Filter Tabs -->
        <div class="flex items-center gap-4 sm:gap-6 border-b border-[var(--arc-divider)] pb-0 overflow-x-auto px-2">
          <button 
            type="button"
            :aria-pressed="selectedCategory === 'all'"
            @click="selectedCategory = 'all'"
            class="min-h-[44px] sm:min-h-[36px] text-xs font-sans font-semibold transition whitespace-nowrap cursor-pointer pb-2 -mb-[1px] outline-none"
            :class="selectedCategory === 'all' ? 'text-[var(--arc-text-primary)] border-b-2 border-[var(--accent)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-secondary)] border-b-2 border-transparent'"
          >
            Все
          </button>
          <button 
            type="button"
            :aria-pressed="selectedCategory === 'free'"
            @click="selectedCategory = 'free'"
            class="min-h-[44px] sm:min-h-[36px] text-xs font-sans font-semibold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer pb-2 -mb-[1px] outline-none"
            :class="selectedCategory === 'free' ? 'text-[var(--arc-text-primary)] border-b-2 border-[var(--accent)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-secondary)] border-b-2 border-transparent'"
          >
            Бесплатный тариф
          </button>
          <button 
            type="button"
            :aria-pressed="selectedCategory === 'local'"
            @click="selectedCategory = 'local'"
            class="min-h-[44px] sm:min-h-[36px] text-xs font-sans font-semibold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer pb-2 -mb-[1px] outline-none"
            :class="selectedCategory === 'local' ? 'text-[var(--arc-text-primary)] border-b-2 border-[var(--accent)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-secondary)] border-b-2 border-transparent'"
          >
            Локально
          </button>
        </div>

        <!-- Presets List -->
        <div class="h-[45vh] min-h-[320px] overflow-y-auto pr-1">
          <div v-if="filteredPresets.length === 0" class="h-full w-full flex flex-col items-center justify-center gap-3 text-xs font-sans text-[var(--arc-text-muted)] font-medium">
            <Search class="w-8 h-8 opacity-20" />
            <span>Сервисы не найдены</span>
          </div>
          
          <div v-else class="flex flex-col gap-1.5 pb-2">
            <!-- Featured: Manual IP / FreeAPILLM Direct Connect Entry -->
            <button 
              v-if="!presetSearchQuery || 'freeapillm'.includes(presetSearchQuery.toLowerCase()) || presetSearchQuery.includes('3067') || presetSearchQuery.includes('ip')"
              type="button"
              @click="handleSelectPreset({
                name: 'FreeAPILLM',
                type: 'local',
                freeTier: 'free',
                freeTierInfo: 'OpenAI-совместимый Free Router (127.0.0.1:3067)',
                endpoint: 'http://127.0.0.1:3067/v1/chat/completions',
                model: 'auto',
                url: 'http://127.0.0.1:3067/'
              })"
              class="w-full min-h-[44px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--status-ok)]/30 hover:border-[var(--status-ok)]/50 p-3.5 rounded-[14px] text-left transition duration-150 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 group relative cursor-pointer outline-none mb-1.5"
            >
              <div class="p-2 rounded-[10px] bg-[var(--arc-plane)] text-[var(--status-ok)] border border-[var(--status-ok)]/30 shrink-0">
                <Globe class="w-4 h-4" />
              </div>
              <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-sm font-sans font-bold text-[var(--arc-text-primary)] group-hover:text-[var(--status-ok)] transition-colors">FreeAPILLM (Ручной ввод IP)</span>
                  <span class="text-xs font-mono px-2 py-0.5 rounded-[6px] bg-[var(--arc-plane)] text-[var(--status-ok)] border border-[var(--status-ok)]/35 font-semibold">127.0.0.1:3067</span>
                </div>
                <span class="text-xs font-sans text-[var(--arc-text-muted)]">Подключение локального роутера FreeAPILLM или любого кастомного IP адреса</span>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <span class="text-xs font-sans text-[var(--status-ok)] font-semibold">Подключить</span>
                <Plus class="w-4 h-4 text-[var(--status-ok)]" />
              </div>
            </button>

            <button 
              v-for="preset in filteredPresets" 
              :key="preset.name"
              type="button"
              @click="handleSelectPreset(preset)"
              class="w-full min-h-[44px] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] p-3.5 rounded-[12px] text-left transition duration-150 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4 group relative cursor-pointer outline-none"
            >
              <!-- Info -->
              <div class="flex flex-col gap-1 min-w-0 flex-1">
                <div class="flex items-center gap-3 flex-wrap">
                  <span class="text-sm font-sans font-medium text-[var(--arc-text-primary)] truncate transition-colors">{{ preset.name }}</span>
                  
                  <!-- Health Indicator -->
                  <span 
                    v-if="presetHealthStatus[preset.name]"
                    data-testid="preset-health-badge"
                    :title="getPresetHealthBadge(presetHealthStatus[preset.name]).title"
                    class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-mono uppercase tracking-wider shrink-0"
                    :class="getPresetHealthBadge(presetHealthStatus[preset.name]).textClass"
                  >
                    <span
                      class="w-1.5 h-1.5 rounded-full"
                      :class="getPresetHealthBadge(presetHealthStatus[preset.name]).dotClass"
                    ></span>
                    {{ getPresetHealthBadge(presetHealthStatus[preset.name]).text }}
                  </span>
                </div>
                <span class="text-xs font-sans text-[var(--arc-text-muted)] truncate w-full transition-colors" :title="preset.freeTierInfo || preset.endpoint">{{ preset.freeTierInfo || preset.endpoint }}</span>
              </div>
              
              <!-- Badges -->
              <div class="flex items-center gap-2 shrink-0">
                <span 
                  v-if="preset.freeTier === 'free'" 
                  class="px-2 py-0.5 rounded-[6px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--status-ok)]"
                >
                  Бесплатно
                </span>
                <span 
                  v-else-if="preset.freeTier === 'freemium'" 
                  class="px-2 py-0.5 rounded-[6px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)]"
                >
                  Лимиты
                </span>
                <span 
                  v-else-if="preset.type === 'local'" 
                  class="px-2 py-0.5 rounded-[6px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)]"
                >
                  Локально
                </span>
                
                <div class="w-8 h-8 rounded-[8px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] flex items-center justify-center opacity-0 -ml-4 group-hover:opacity-100 group-hover:ml-0 group-focus-within:opacity-100 group-focus-within:ml-0 transition duration-150">
                  <Plus class="w-4 h-4 text-[var(--arc-text-primary)]" />
                </div>
              </div>
            </button>
          </div>
        </div>
      </div>
    </ArcModal>
  </div>
</template>