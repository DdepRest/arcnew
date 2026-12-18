<template>
  <div class="px-4 pt-4 pb-2 flex flex-col gap-2">
    <div
      role="tablist"
      aria-label="Сценарии диагностики"
      class="grid grid-cols-1 md:grid-cols-3 gap-2.5"
    >
      <button
        v-for="(scenario, idx) in scenarios"
        :key="scenario.id"
        :id="scenario.tabId"
        :ref="(el) => setTabRef(scenario.id, el as HTMLButtonElement | null)"
        type="button"
        role="tab"
        :aria-selected="activeScenario === scenario.id"
        :aria-controls="scenario.panelId"
        :tabindex="activeScenario === scenario.id ? 0 : -1"
        :disabled="disabled"
        :data-testid="`diag-scenario-tab-${scenario.id}`"
        @click="selectScenario(scenario.id)"
        @keydown="handleKeydown($event, idx)"
        class="text-left rounded-[12px] border px-3.5 py-3 flex flex-col gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:border-[var(--accent)]"
        :class="
          activeScenario === scenario.id
            ? 'bg-[var(--arc-selected)] border-[rgba(var(--accent-rgb),0.55)] text-[var(--arc-text-primary)]'
            : 'bg-[var(--arc-plane)] border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] hover:bg-[var(--arc-hover)] hover:text-[var(--arc-text-primary)]'
        "
      >
        <div class="flex items-center justify-between gap-2">
          <span
            class="text-[13px] font-semibold leading-snug"
            :class="activeScenario === scenario.id ? 'text-[var(--arc-text-primary)]' : 'text-[var(--arc-text-primary)]'"
          >
            {{ scenario.title }}
          </span>
          <span
            v-if="activeScenario === scenario.id"
            class="w-2 h-2 rounded-full bg-[var(--accent)] shrink-0"
            aria-hidden="true"
          />
        </div>
        <span class="text-xs text-[var(--arc-text-hint)] leading-relaxed">
          {{ scenario.whenToUse }}
        </span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { DiagnosticScenarioConfig, DiagnosticScenarioId } from './diagnostic-center.config';

const props = defineProps<{
  scenarios: readonly DiagnosticScenarioConfig[];
  activeScenario: DiagnosticScenarioId;
  disabled: boolean;
}>();

const emit = defineEmits<{
  (e: 'select', scenarioId: DiagnosticScenarioId): void;
}>();

const tabRefs = ref<Partial<Record<DiagnosticScenarioId, HTMLButtonElement | null>>>({});

function setTabRef(id: DiagnosticScenarioId, el: HTMLButtonElement | null): void {
  tabRefs.value[id] = el;
}

function selectScenario(id: DiagnosticScenarioId): void {
  if (props.disabled || id === props.activeScenario) return;
  emit('select', id);
}

function handleKeydown(event: KeyboardEvent, currentIndex: number): void {
  if (props.disabled || props.scenarios.length === 0) return;
  let nextIndex: number | null = null;
  if (event.key === 'ArrowRight') {
    nextIndex = (currentIndex + 1) % props.scenarios.length;
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (currentIndex - 1 + props.scenarios.length) % props.scenarios.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = props.scenarios.length - 1;
  }
  if (nextIndex === null) return;
  event.preventDefault();
  const next = props.scenarios[nextIndex];
  if (!next) return;
  emit('select', next.id);
  tabRefs.value[next.id]?.focus();
}
</script>
