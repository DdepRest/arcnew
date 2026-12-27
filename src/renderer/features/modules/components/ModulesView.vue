<template>
  <div class="h-full flex flex-col relative z-10 w-full select-none overflow-hidden bg-[var(--arc-plane)] text-[var(--arc-text-primary)]">
    <!-- Header -->
    <WorkspaceHeader
      title="Архитектура модулей"
      :subtitle="`Единый реестр подсистем · проверка: ${formattedSnapshotTime}`"
      :icon="Cpu"
      exit-test-id="modules-exit-to-core"
    >
      <template #actions>
        <div class="relative flex-1 min-w-0 sm:flex-none sm:w-56">
          <Search class="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--arc-text-muted)]" />
          <input
            v-model="searchFilter"
            type="text"
            placeholder="Поиск модуля..."
            data-testid="modules-search-input"
            class="w-full min-h-[44px] sm:min-h-0 bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] rounded-[10px] pl-9 pr-3 py-1.5 text-xs text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-muted)] font-mono outline-none transition-colors"
            :style="{ boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, 0.70)' }"
          />
        </div>

        <button
          type="button"
          @click="handleRefresh"
          :disabled="systemStore.modulesRefreshing"
          data-testid="modules-refresh-btn"
          class="flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] sm:min-h-0 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer text-xs font-mono font-semibold uppercase tracking-wider shrink-0"
          title="Перепроверить состояние подсистем"
        >
          <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)]" :class="{ 'animate-spin': systemStore.modulesRefreshing }" />
          <span>{{ systemStore.modulesRefreshing ? 'Проверка…' : 'Обновить' }}</span>
        </button>
      </template>

      <template #tabs>
        <WorkspaceTabStrip
          :model-value="activeFilter"
          :tabs="filterTabs"
          aria-label="Фильтр модулей"
          id-prefix="modules-filter-tab"
          @update:model-value="setFilter"
        />
      </template>
    </WorkspaceHeader>

    <!-- Content Area: Modules Grid -->
    <div class="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-6 lg:p-8 space-y-5 sm:space-y-8">
      <!-- IPC Error Banner (non-blocking, calm hairline) -->
      <div
        v-if="systemStore.modulesError"
        data-testid="modules-ipc-error"
        class="px-4 py-3 rounded-[12px] border border-[var(--status-warn)] bg-[var(--arc-block)] text-xs font-mono text-[var(--status-warn)] flex flex-wrap items-center justify-between gap-3"
      >
        <span class="min-w-0 break-words">Не удалось обновить статус подсистем: {{ systemStore.modulesError }}</span>
        <button
          type="button"
          @click="handleRefresh"
          class="px-3 py-1.5 min-h-[44px] sm:min-h-0 rounded-[8px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] cursor-pointer shrink-0"
        >
          Повторить
        </button>
      </div>

      <!-- Section 0: Read-only user pinned tabs -->
      <ModulesPinnedSection v-if="activeFilter === 'all' && !searchFilter.trim()" />

      <!-- Section 1: Implemented Modules with Honest Runtime Health -->
      <section v-if="filtered.implemented.length > 0">
        <div class="flex items-center justify-between mb-3.5">
          <div class="flex items-center gap-2">
            <span class="w-1.5 h-1.5 rounded-full" :class="sectionDotClass"></span>
            <h2 class="text-xs font-mono uppercase tracking-wider text-[var(--arc-text-primary)] font-semibold tabular-nums">
              {{ sectionHeading }} ({{ filtered.implemented.length }})
            </h2>
          </div>
          <span class="text-xs font-mono text-[var(--arc-text-muted)] hidden sm:inline tabular-nums">
            {{ sectionSummaryText }}
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <div
            v-for="cap in filtered.implemented"
            :key="cap.id"
            :data-testid="`module-card-${cap.id}`"
            :data-health="cap.health"
            :data-lifecycle="cap.lifecycleState"
            class="flex flex-col justify-between border border-[var(--arc-hairline)] rounded-[16px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] transition-colors p-3.5 sm:p-4 group relative overflow-hidden select-none"
            :style="{ boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 12px 32px rgba(0, 0, 0, 0.72)' }"
          >
            <div class="flex flex-col gap-2.5 relative z-10">
              <div class="flex items-center justify-between gap-2">
                <div
                  class="w-8 h-8 rounded-[10px] flex items-center justify-center bg-[var(--arc-plane)] border border-[var(--arc-hairline)] shrink-0"
                  :style="{ boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)' }"
                >
                  <component :is="getCapabilityIcon(cap.id)" class="w-4 h-4" :class="badgeFor(cap).iconClass" />
                </div>
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="badgeFor(cap).dotClass"></span>
                  <span class="text-xs font-mono uppercase tracking-wider truncate" :class="badgeFor(cap).textClass">
                    {{ badgeFor(cap).label }}
                  </span>
                </div>
              </div>

              <div>
                <h3 class="text-sm font-sans font-medium text-[var(--arc-text-primary)] truncate">
                  {{ cap.name }}
                </h3>
                <p class="text-xs font-sans text-[var(--arc-text-hint)] mt-1 leading-relaxed line-clamp-2">
                  {{ cap.description }}
                </p>
                <p
                  v-if="cap.reason"
                  class="text-xs font-mono text-[var(--arc-text-muted)] mt-2 line-clamp-2"
                  :data-testid="`module-reason-${cap.id}`"
                >
                  {{ cap.reason }}
                </p>
              </div>
            </div>

            <div class="mt-3.5 sm:mt-4 pt-3 border-t border-[var(--arc-hairline)] flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 relative z-10">
              <div class="min-w-0 flex-1">
                <span class="text-xs font-mono text-[var(--arc-text-muted)] truncate block">
                  {{ cap.subsystem }}
                </span>
                <span class="text-xs font-mono text-[var(--arc-text-muted)] truncate block tabular-nums">
                  {{ cap.dependencies.join(' · ') }} · {{ formatCheckedAt(cap.lastCheckedAt) }}
                </span>
              </div>
              <button
                v-if="cap.entrypoint"
                type="button"
                @click="openModuleEntrypoint(cap.entrypoint.tab)"
                class="flex items-center gap-1.5 text-xs font-sans font-medium text-[var(--arc-text-primary)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] px-3 py-1.5 sm:py-1 min-h-[44px] sm:min-h-0 rounded-[8px] transition cursor-pointer shrink-0"
                :style="{ boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)' }"
              >
                <span>{{ cap.entrypoint.label || 'Открыть модуль' }}</span>
                <ArrowRight class="w-3 h-3 text-[var(--accent)]" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 2: Planned v1.1 Modules (Strictly Non-Active Roadmap Items) -->
      <section v-if="filtered.planned.length > 0">
        <div class="flex items-center justify-between mb-3.5">
          <div class="flex items-center gap-2">
            <span class="w-1.5 h-1.5 rounded-full bg-[var(--arc-text-muted)]"></span>
            <h2 class="text-xs font-mono uppercase tracking-wider text-[var(--arc-text-secondary)] font-semibold tabular-nums">
              Запланировано в v1.1 ({{ filtered.planned.length }})
            </h2>
          </div>
          <span class="text-xs font-mono text-[var(--arc-text-muted)] hidden sm:inline">
            Пользовательская реализация отсутствует в v1.0
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <div
            v-for="cap in filtered.planned"
            :key="cap.id"
            :data-testid="`module-card-${cap.id}`"
            :data-health="cap.health"
            :data-lifecycle="cap.lifecycleState"
            class="flex flex-col justify-between border border-[var(--arc-hairline)] rounded-[16px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] transition-colors p-3.5 sm:p-4 group relative overflow-hidden select-none"
            :style="{ boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 12px 32px rgba(0, 0, 0, 0.72)' }"
          >
            <div class="flex flex-col gap-2.5 relative z-10">
              <div class="flex items-center justify-between gap-2">
                <div
                  class="w-8 h-8 rounded-[10px] flex items-center justify-center bg-[var(--arc-plane)] border border-[var(--arc-hairline)] shrink-0"
                  :style="{ boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.05)' }"
                >
                  <component :is="getCapabilityIcon(cap.id)" class="w-4 h-4 text-[var(--arc-text-muted)]" />
                </div>
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="badgeFor(cap).dotClass"></span>
                  <span class="text-xs font-mono uppercase tracking-wider truncate" :class="badgeFor(cap).textClass">
                    {{ badgeFor(cap).label }}
                  </span>
                </div>
              </div>

              <div>
                <h3 class="text-sm font-sans font-medium text-[var(--arc-text-primary)] truncate">
                  {{ cap.name }}
                </h3>
                <p class="text-xs font-sans text-[var(--arc-text-hint)] mt-1 leading-relaxed line-clamp-2">
                  {{ cap.description }}
                </p>
                <p
                  v-if="cap.reason"
                  class="text-xs font-mono text-[var(--arc-text-muted)] mt-2 line-clamp-2"
                  :data-testid="`module-reason-${cap.id}`"
                >
                  {{ cap.reason }}
                </p>
              </div>
            </div>

            <div class="mt-4 pt-3 border-t border-[var(--arc-hairline)] flex flex-wrap items-center justify-between gap-2 relative z-10">
              <span class="text-xs font-mono text-[var(--arc-text-muted)] truncate min-w-0 flex-1">
                {{ cap.subsystem }}
              </span>
              <span
                class="flex items-center gap-1.5 text-xs font-mono text-[var(--arc-text-muted)] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] px-3 py-1.5 sm:py-1 min-h-[44px] sm:min-h-0 rounded-[8px] cursor-not-allowed select-none shrink-0"
                aria-disabled="true"
              >
                Запланировано в v1.1
              </span>
            </div>
          </div>
        </div>
      </section>

      <!-- Empty state if search or filter returns nothing -->
      <div v-if="filtered.implemented.length === 0 && filtered.planned.length === 0" class="py-16 text-center">
        <Cpu class="w-10 h-10 text-[var(--arc-text-muted)] mx-auto mb-3 opacity-40" />
        <p class="text-xs font-mono text-[var(--arc-text-muted)]">
          {{ searchFilter.trim() ? `Модули по запросу "${searchFilter}" не найдены` : 'Нет модулей в выбранной категории' }}
        </p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { Cpu, ArrowRight, Search, RefreshCw } from 'lucide-vue-next';
import { useUIStore } from '../../../stores/ui.store';
import { useSystemStore } from '../../../stores/system.store';
import type { TabName } from '../../../../shared/types/ui';
import type { ModuleCapability } from '../../../../shared/config/modules-capability.registry';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader.vue';
import WorkspaceTabStrip from '../../../components/workspace/WorkspaceTabStrip.vue';
import type { WorkspaceTabItem } from '../../../components/workspace/workspace-helpers';
import {
  getCapabilityIcon,
  getCapabilityBadge,
  isAttentionRequired,
  formatCheckedAt,
  filterCapabilities,
  type ModulesViewFilter
} from '../logic/module-presentation';
import ModulesPinnedSection from './ModulesPinnedSection.vue';

const uiStore = useUIStore();
const systemStore = useSystemStore();

const activeFilter = ref<ModulesViewFilter>('all');
const searchFilter = ref('');

const snapshot = computed(() => systemStore.capabilitiesSnapshot);

const attentionCount = computed(() =>
  snapshot.value.capabilities.filter((cap) => isAttentionRequired(cap)).length
);

const filterTabs = computed<WorkspaceTabItem[]>(() => [
  { id: 'all', label: 'Все', count: snapshot.value.summary.total, testId: 'modules-filter-all' },
  { id: 'implemented', label: 'Реализованные', count: snapshot.value.summary.implemented, dotClass: 'bg-[var(--status-ok)]', testId: 'modules-filter-implemented' },
  { id: 'attention', label: 'Внимание', count: attentionCount.value, dotClass: 'bg-[var(--status-warn)]', testId: 'modules-filter-attention' },
  { id: 'planned', label: 'Запланировано в v1.1', count: snapshot.value.summary.planned, dotClass: 'bg-[var(--arc-text-muted)]', testId: 'modules-filter-planned' }
]);

const setFilter = (value: string) => {
  activeFilter.value = value as ModulesViewFilter;
};

const filtered = computed(() =>
  filterCapabilities(snapshot.value, activeFilter.value, searchFilter.value)
);

const isFilteredView = computed(() => activeFilter.value === 'attention' || searchFilter.value.trim().length > 0);

const sectionHeading = computed(() =>
  activeFilter.value === 'attention' ? 'Требуют внимания' : 'Реализованные подсистемы'
);

const sectionDotClass = computed(() =>
  activeFilter.value === 'attention' ? 'bg-[var(--status-warn)]' : 'bg-[var(--status-ok)]'
);

const sectionSummaryText = computed(() => {
  if (!isFilteredView.value) {
    return `Готовы: ${snapshot.value.summary.ready} · Деградация: ${snapshot.value.summary.degraded} · Недоступны: ${snapshot.value.summary.unavailable + snapshot.value.summary.error}`;
  }
  const list = filtered.value.implemented;
  const degraded = list.filter((c) => c.health === 'degraded').length;
  const unavailable = list.filter((c) => c.health === 'unavailable' || c.health === 'error').length;
  const unknown = list.filter((c) => c.health === 'unknown').length;
  if (activeFilter.value === 'attention') {
    const parts = [`Деградация: ${degraded}`, `Недоступны: ${unavailable}`];
    if (unknown > 0) parts.push(`Неизвестно: ${unknown}`);
    return parts.join(' · ');
  }
  const ready = list.filter((c) => c.health === 'ready').length;
  return `Найдено: ${list.length} · Готовы: ${ready} · Деградация: ${degraded} · Недоступны: ${unavailable}`;
});

const formattedSnapshotTime = computed(() => formatCheckedAt(snapshot.value.checkedAt));

const badgeFor = (cap: ModuleCapability) => getCapabilityBadge(cap.lifecycleState, cap.health);

const handleRefresh = () => {
  void systemStore.refreshModulesStatus({ refresh: true });
};

const openModuleEntrypoint = (tab: TabName) => {
  uiStore.setActiveTab(tab);
};

onMounted(() => {
  if (!systemStore.capabilitiesSnapshot.checkedAt) {
    void systemStore.refreshModulesStatus();
  }
});
</script>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
  border-radius: 4px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.2);
}
</style>
