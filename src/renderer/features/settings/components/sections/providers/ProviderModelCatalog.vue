<script setup lang="ts">
import { ref, computed } from 'vue';
import { Search, RefreshCw } from 'lucide-vue-next';
import ArcCheckbox from '../../../../../components/ui/ArcCheckbox.vue';

const props = defineProps<{
  provider: any;
  fetchedModels: string[];
  isLoadingModels: boolean;
}>();

const emit = defineEmits<{
  (e: 'fetch-models'): void;
  (e: 'dirty'): void;
}>();

const searchQuery = ref('');
const activeCategoryFilter = ref('all');
const showAllSelected = ref(false);

const OPENROUTER_VIRTUAL_MODELS = [
  { id: 'openrouter/free', name: 'Free Models Router', context_length: 200000, subtitle: 'Free Models Router • 200K context' },
  { id: 'openrouter/auto', name: 'Auto Router', context_length: 2000000, subtitle: 'Auto Router • 2M context' },
  { id: 'openrouter/fusion', name: 'Fusion', context_length: 1000000, subtitle: 'Fusion • 1M context' }
];

const isOpenRouterProvider = computed(() => {
  const p = props.provider;
  if (!p) return false;
  return p.id === 'openrouter' || Boolean(p.endpoint?.toLowerCase().includes('openrouter')) || Boolean(p.name?.toLowerCase().includes('openrouter'));
});

const getVirtualRouterSubtitle = (modelName: string): string | null => {
  const match = OPENROUTER_VIRTUAL_MODELS.find(v => v.id === modelName);
  return match ? match.subtitle : null;
};

const getCatalogModels = () => {
  const base = props.fetchedModels && props.fetchedModels.length > 0 ? [...props.fetchedModels] : [];
  if (isOpenRouterProvider.value) {
    const virtualIds = OPENROUTER_VIRTUAL_MODELS.map(v => v.id).filter(id => !base.includes(id));
    return [...virtualIds, ...base];
  }
  return base;
};

const selectedList = computed<string[]>(() => {
  if (props.provider.selectedModels && props.provider.selectedModels.length > 0) {
    return props.provider.selectedModels;
  }
  return props.provider.model ? [props.provider.model] : [];
});

const visibleSelectedChips = computed(() => {
  if (showAllSelected.value || selectedList.value.length <= 3) {
    return selectedList.value;
  }
  return selectedList.value.slice(0, 3);
});

const hiddenSelectedModels = computed(() => {
  if (selectedList.value.length <= 3) return [];
  return selectedList.value.slice(3);
});

const filterModels = () => {
  const models = getCatalogModels();
  const query = searchQuery.value.toLowerCase().trim();
  const categoryFilter = activeCategoryFilter.value;

  return models.filter(m => {
    const name = m.toLowerCase();
    
    if (categoryFilter === 'llama' && !name.includes('llama')) return false;
    if (categoryFilter === 'gemini' && !name.includes('gemini')) return false;
    if (categoryFilter === 'deepseek' && !name.includes('deepseek') && !name.includes('r1')) return false;
    if (categoryFilter === 'qwen' && !name.includes('qwen')) return false;
    if (categoryFilter === 'claude' && !name.includes('claude')) return false;
    if (categoryFilter === 'gpt' && !name.includes('gpt')) return false;
    if (categoryFilter === 'free' && !name.includes('free') && name !== 'auto') return false;
    if (categoryFilter === 'reasoning' && !name.includes('r1') && !name.includes('reasoner') && !name.includes('o1') && !name.includes('o3')) return false;

    if (!query) return true;
    return name.includes(query);
  });
};

const addCustomModel = (modelName: string) => {
  const clean = modelName.trim();
  if (!clean) return;
  if (!props.provider.selectedModels) {
    props.provider.selectedModels = props.provider.model ? [props.provider.model] : [];
  }
  if (!props.provider.selectedModels.includes(clean)) {
    props.provider.selectedModels.push(clean);
  }
  props.provider.model = clean;
  emit('dirty');
};

const isModelSelected = (modelName: string) => {
  return selectedList.value.includes(modelName);
};

const toggleModelSelection = (modelName: string) => {
  if (!props.provider.selectedModels) {
    props.provider.selectedModels = props.provider.model ? [props.provider.model] : [];
  }
  const idx = props.provider.selectedModels.indexOf(modelName);
  if (idx > -1) {
    props.provider.selectedModels.splice(idx, 1);
    if (props.provider.selectedModels.length > 0) {
      props.provider.model = props.provider.selectedModels[0];
    }
  } else {
    props.provider.selectedModels.push(modelName);
    props.provider.model = modelName;
  }
  if (!props.provider.routingStrategy) {
    props.provider.routingStrategy = 'smart_route';
  }
  emit('dirty');
};

const removeSelectedModel = (modelName: string) => {
  if (!props.provider.selectedModels) {
    if (props.provider.model === modelName) {
      props.provider.model = '';
      emit('dirty');
    }
    return;
  }
  const idx = props.provider.selectedModels.indexOf(modelName);
  if (idx > -1) {
    props.provider.selectedModels.splice(idx, 1);
    if (props.provider.selectedModels.length > 0) {
      props.provider.model = props.provider.selectedModels[0];
    }
    emit('dirty');
  }
};

const selectAllFilteredModels = () => {
  const filtered = filterModels();
  if (!props.provider.selectedModels) props.provider.selectedModels = [];
  filtered.forEach(m => {
    if (!props.provider.selectedModels.includes(m)) {
      props.provider.selectedModels.push(m);
    }
  });
  if (props.provider.selectedModels.length > 0) {
    props.provider.model = props.provider.selectedModels[0];
  }
  emit('dirty');
};

const clearSelectedModels = () => {
  if (props.provider.selectedModels) {
    const first = props.provider.selectedModels[0] || props.provider.model;
    props.provider.selectedModels = first ? [first] : [];
  }
  emit('dirty');
};

const filteredModelsList = computed(() => filterModels());
const displayedModels = computed(() => {
  const models = filteredModelsList.value;
  if (!searchQuery.value.trim() && models.length > 50) {
    return models.slice(0, 50);
  }
  return models;
});
const remainingCount = computed(() => Math.max(0, filteredModelsList.value.length - 50));
const hasMoreModels = computed(() => !searchQuery.value.trim() && filteredModelsList.value.length > 50);
</script>

<template>
  <div class="flex flex-col gap-3 font-sans min-w-0">
    <!-- Single-row Header: Title + Counter on left, Refresh on right -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-[13.5px] font-semibold text-[var(--arc-text-primary)] tracking-tight">
          Каталог и ротация моделей
        </span>
        <span class="text-xs font-mono text-[var(--arc-text-muted)] tabular-nums">
          · {{ getCatalogModels().length }} доступно
        </span>
      </div>

      <button 
        type="button"
        @click="emit('fetch-models')" 
        class="min-h-[44px] sm:min-h-[34px] px-3 py-1.5 bg-[var(--arc-well)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] rounded-[8px] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
        :disabled="isLoadingModels"
      >
        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin text-[var(--accent)]': isLoadingModels }" />
        <span>Обновить список</span>
      </button>
    </div>

    <!-- Selected Models Compact Chips Strip -->
    <div class="flex flex-wrap gap-1.5 items-center min-h-[38px] p-2 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-[10px]">
      <span 
        v-if="selectedList.length === 0" 
        class="text-xs font-sans text-[var(--arc-text-hint)] px-1.5"
      >
        Модели не выбраны — выберите хотя бы одну модель ниже
      </span>
      <div 
        v-for="m in visibleSelectedChips" 
        :key="m"
        class="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 bg-[var(--arc-block)] border border-[var(--arc-edge-strong)] rounded-[7px] text-xs font-mono text-[var(--arc-text-primary)] max-w-full"
      >
        <span class="truncate max-w-[200px]">{{ m }}</span>
        <button 
          type="button"
          @click.stop="removeSelectedModel(m)" 
          :aria-label="`Удалить модель ${m}`"
          class="min-h-[44px] min-w-[44px] sm:min-h-[26px] sm:min-w-[26px] flex items-center justify-center rounded-[5px] text-[var(--arc-text-muted)] hover:text-[var(--status-err)] transition-colors cursor-pointer leading-none"
          title="Удалить из выбранных"
        >
          ×
        </button>
      </div>
      <button
        v-if="hiddenSelectedModels.length > 0"
        type="button"
        @click="showAllSelected = !showAllSelected"
        :title="hiddenSelectedModels.join(', ')"
        class="min-h-[44px] sm:min-h-[30px] px-2.5 py-1 rounded-[7px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--accent)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer tabular-nums"
      >
        {{ showAllSelected ? 'Свернуть' : `+ ${hiddenSelectedModels.length} ещё` }}
      </button>
    </div>

    <!-- Search Input -->
    <div class="relative flex items-center">
      <Search class="w-3.5 h-3.5 absolute left-3.5 text-[var(--arc-text-muted)] pointer-events-none" />
      <input 
        v-model="searchQuery" 
        type="text"
        placeholder="Поиск модели (llama, gemini, qwen, deepseek, 70b)..."
        class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] rounded-[10px] pl-9 pr-12 text-xs font-mono text-[var(--arc-text-primary)] placeholder-[var(--arc-text-hint)] focus:outline-none transition"
      />
      <button 
        v-if="searchQuery" 
        type="button"
        aria-label="Очистить поиск"
        @click="searchQuery = ''" 
        class="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] flex items-center justify-center absolute right-1 text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] text-xs cursor-pointer"
      >
        ×
      </button>
    </div>

    <!-- Quick Add custom model -->
    <div v-if="searchQuery.trim() && !filterModels().includes(searchQuery.trim())" class="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-[var(--arc-plane)] border border-dashed border-[var(--arc-hairline)] rounded-[8px]">
      <span class="text-xs font-sans text-[var(--arc-text-primary)] truncate">Добавить модель вручную: <span class="font-mono">«{{ searchQuery.trim() }}»</span></span>
      <button 
        type="button"
        @click="addCustomModel(searchQuery.trim())" 
        class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-[var(--status-ok)] border border-[var(--status-ok)]/35 rounded-[6px] text-xs font-sans font-semibold transition-colors cursor-pointer shrink-0"
      >
        + Добавить
      </button>
    </div>

    <!-- Category Filter Chips -->
    <div class="flex flex-wrap items-center gap-1.5 pb-0.5">
      <button 
        v-for="cat in [
          { id: 'all', label: 'Все' },
          { id: 'llama', label: 'Llama' },
          { id: 'gemini', label: 'Gemini' },
          { id: 'deepseek', label: 'DeepSeek' },
          { id: 'qwen', label: 'Qwen' },
          { id: 'claude', label: 'Claude' },
          { id: 'gpt', label: 'GPT' },
          { id: 'reasoning', label: 'Рассуждения' }
        ]"
        :key="cat.id"
        type="button"
        :aria-pressed="activeCategoryFilter === cat.id"
        @click="activeCategoryFilter = cat.id"
        class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[7px] text-xs font-sans font-medium transition shrink-0 cursor-pointer border"
        :class="activeCategoryFilter === cat.id 
          ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] border-[var(--accent)] font-semibold' 
          : 'bg-[var(--arc-well)] text-[var(--arc-text-muted)] border-[var(--arc-hairline)] hover:text-[var(--arc-text-primary)]'"
      >
        {{ cat.label }}
      </button>

      <div class="flex flex-wrap items-center gap-1.5 shrink-0 sm:ml-auto">
        <button 
          type="button"
          @click="selectAllFilteredModels" 
          class="min-h-[44px] sm:min-h-[32px] text-xs font-sans font-medium text-[var(--status-ok)] hover:text-[var(--arc-text-primary)] bg-[var(--arc-well)] border border-[var(--status-ok)]/30 px-2.5 py-1 rounded-[7px] cursor-pointer"
          title="Выбрать все отфильтрованные"
        >
          Выбрать все
        </button>
        <button 
          type="button"
          @click="clearSelectedModels" 
          class="min-h-[44px] sm:min-h-[32px] text-xs font-sans font-medium text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] bg-[var(--arc-well)] border border-[var(--arc-hairline)] px-2.5 py-1 rounded-[7px] cursor-pointer"
        >
          Сброс
        </button>
      </div>
    </div>

    <!-- Compact Checkbox List -->
    <div class="max-h-60 overflow-y-auto flex flex-col gap-0.5 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-[10px] p-1.5">
      <div v-if="filteredModelsList.length === 0" class="py-4 px-3 text-center text-xs font-sans text-[var(--arc-text-hint)]">
        {{ getCatalogModels().length === 0 ? 'Модели не загружены. Нажмите «Обновить список»' : 'По вашему запросу ничего не найдено' }}
      </div>

      <div 
        v-for="modelName in displayedModels" 
        :key="modelName"
        role="checkbox"
        :aria-checked="isModelSelected(modelName)"
        tabindex="0"
        @click="toggleModelSelection(modelName)"
        @keydown.space.prevent="toggleModelSelection(modelName)"
        @keydown.enter.prevent="toggleModelSelection(modelName)"
        class="min-h-[44px] sm:min-h-[36px] flex items-center justify-between gap-2 px-2.5 py-2 rounded-[7px] hover:bg-[var(--arc-hover)] cursor-pointer text-xs font-mono transition-colors select-none outline-none"
        :class="isModelSelected(modelName) ? 'bg-[var(--arc-block)] text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)]'"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <ArcCheckbox
            size="sm"
            :model-value="isModelSelected(modelName)"
            @click.stop
            @update:model-value="toggleModelSelection(modelName)"
          />
          <span class="truncate">{{ modelName }}</span>
          <span v-if="getVirtualRouterSubtitle(modelName)" class="text-xs font-sans text-[var(--arc-text-hint)] truncate">
            · {{ getVirtualRouterSubtitle(modelName) }}
          </span>
        </div>

        <span 
          v-if="provider.model === modelName" 
          class="text-xs font-sans text-[var(--status-ok)] font-semibold shrink-0"
        >
          ● Основная
        </span>
      </div>

      <div v-if="hasMoreModels" class="py-2 px-2.5 text-center text-xs font-sans text-[var(--arc-text-muted)] border-t border-[var(--arc-divider)] mt-1 flex flex-wrap items-center justify-center gap-1.5">
        <span>Показано <span class="font-mono tabular-nums">50</span> из <span class="font-mono tabular-nums">{{ filteredModelsList.length }}</span></span>
        <span class="text-[var(--accent)] font-semibold tabular-nums">· +{{ remainingCount }} ещё (уточните поиск)</span>
      </div>
    </div>
  </div>
</template>
