<template>
  <div class="p-6 md:p-8 bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-xl">
    <div class="flex items-center justify-between mb-4 select-none">
      <span class="text-sm font-sans font-medium text-[var(--arc-text-primary)]">Карта связей целей (DAG)</span>
      <div class="w-2.5 h-2.5 rounded-full bg-[var(--accent)] shadow-[0_0_8px_rgba(var(--accent-rgb),0.5)]"></div>
    </div>
    <div class="relative min-h-[240px] md:min-h-[320px] border border-[var(--arc-hairline)] rounded-xl bg-[var(--arc-block)] overflow-hidden flex flex-col items-center justify-center p-8">
      <svg
        class="absolute inset-0 w-full h-full pointer-events-none"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        xmlns="http://www.w3.org/2000/svg"
      >
        <g v-if="graphLinksScaled && graphLinksScaled.length > 0">
          <line 
            v-for="(link, idx) in graphLinksScaled" 
            :key="link.id || `link-${idx}`"
            :x1="toCoord(link.x1)" :y1="toCoord(link.y1)"
            :x2="toCoord(link.x2)" :y2="toCoord(link.y2)"
            stroke="rgba(255, 255, 255, 0.2)"
            stroke-width="1.5"
            stroke-dasharray="4,4"
            vector-effect="non-scaling-stroke"
          />
        </g>
      </svg>

      <div v-if="!graphNodesScaled || graphNodesScaled.length === 0" class="text-xs font-mono text-[var(--arc-text-hint)] select-none z-10">
        Нет активных целей для отображения графа
      </div>

      <button 
        v-for="(node, idx) in graphNodesScaled" 
        :key="node.id || `node-${idx}`"
        type="button"
        :aria-pressed="selectedObjId === node.id"
        :aria-label="`${node.title} (${node.status})`"
        :style="{ left: `${toCoord(node.x)}%`, top: `${toCoord(node.y)}%` }"
        @click="$emit('selectObjective', node.id)"
        class="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer z-10 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-full flex flex-col items-center group"
      >
        <span 
          class="w-9 h-9 rounded-full border flex items-center justify-center transition"
          :class="[
            selectedObjId === node.id 
              ? 'border-[var(--accent)] bg-[rgba(var(--accent-rgb),0.15)] shadow-[0_0_12px_rgba(var(--accent-rgb),0.35)]'
              : (node.status === 'COMPLETED' ? 'border-[var(--status-ok)] bg-[var(--arc-plane)]' : 'border-[var(--arc-hairline)] bg-[var(--arc-plane)] hover:border-white/40')
          ]"
        >
          <span class="text-xs font-mono text-[var(--arc-text-primary)] font-semibold">{{ idx + 1 }}</span>
        </span>
        <span class="absolute top-10 bg-[var(--arc-popover)] px-3 py-1.5 rounded-lg border border-[var(--arc-hairline)] text-xs font-sans text-[var(--arc-text-primary)] select-none hidden group-hover:block group-focus-within:block whitespace-nowrap z-20 shadow-xl pointer-events-none">
          {{ node.title }} ({{ node.status }})
        </span>
      </button>

      <div class="absolute bottom-4 right-4 text-xs font-sans text-[var(--arc-text-hint)] select-none">
        Связи между активными целями системы
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  graphNodesScaled: any[];
  graphLinksScaled: any[];
  selectedObjId: string | null;
}>();

defineEmits<{
  (e: 'selectObjective', id: string): void;
}>();

const toCoord = (value: unknown): number => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};
</script>
