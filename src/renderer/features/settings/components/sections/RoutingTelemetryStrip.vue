<script setup lang="ts">
import { Activity } from 'lucide-vue-next';

export interface ContourStatusView {
  tone: 'ok' | 'warn' | 'err' | 'off';
  label: string;
  detail: string;
}

defineProps<{
  activeRouteSummary: { mode: string; detail: string };
  localContourStatus: ContourStatusView;
  localRuntimeLabel: string;
  fallbackStatus: ContourStatusView;
  llmStreamingEnabled: boolean;
}>();

function dotClass(tone: ContourStatusView['tone']) {
  if (tone === 'ok') return 'bg-[var(--status-ok)]';
  if (tone === 'warn') return 'bg-[var(--status-warn)]';
  if (tone === 'err') return 'bg-[var(--status-err)]';
  return 'bg-[var(--arc-text-muted)]';
}

function textClass(tone: ContourStatusView['tone']) {
  if (tone === 'ok') return 'text-[var(--status-ok)]';
  if (tone === 'warn') return 'text-[var(--status-warn)]';
  if (tone === 'err') return 'text-[var(--status-err)]';
  return 'text-[var(--arc-text-muted)]';
}
</script>

<template>
  <div class="grid grid-cols-2 lg:grid-cols-3 gap-0 rounded-[12px] bg-[var(--arc-well)] border border-[var(--arc-hairline)] overflow-hidden">
    <div class="col-span-2 md:col-span-1 lg:col-span-1 flex flex-col gap-1 px-3 py-2.5 lg:px-4 lg:py-3 min-w-0 border-b lg:border-b-0 border-[var(--arc-divider)]">
      <div class="flex items-center gap-1.5 text-xs font-sans text-[var(--arc-text-hint)]">
        <Activity class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        <span>Текущая стратегия</span>
      </div>
      <span class="text-[13.5px] lg:text-[14px] font-sans font-semibold text-[var(--arc-text-primary)] leading-snug break-words min-w-0">{{ activeRouteSummary.mode }}</span>
      <span class="text-xs font-sans text-[var(--arc-text-hint)] leading-snug break-words min-w-0">{{ activeRouteSummary.detail }}</span>
    </div>

    <div class="col-span-1 flex flex-col gap-1 px-3 py-2.5 lg:px-4 lg:py-3 min-w-0 md:border-l md:border-b lg:border-b-0 border-[var(--arc-divider)]">
      <span class="text-xs font-sans text-[var(--arc-text-hint)]">Контур локального ИИ</span>
      <div class="flex items-start gap-2 min-w-0">
        <span class="w-2 h-2 rounded-full shrink-0 mt-1.5" :class="dotClass(localContourStatus.tone)"></span>
        <span class="text-[13.5px] lg:text-[14px] font-mono font-semibold tabular-nums leading-snug break-words min-w-0" :class="textClass(localContourStatus.tone)">{{ localContourStatus.label }}</span>
      </div>
      <span class="text-xs font-mono text-[var(--arc-text-hint)] leading-snug break-words min-w-0 tabular-nums">{{ localRuntimeLabel }} · {{ localContourStatus.detail }}</span>
    </div>

    <div class="col-span-1 md:col-span-2 lg:col-span-1 flex flex-col gap-1 px-3 py-2.5 lg:px-4 lg:py-3 min-w-0 border-l md:border-l-0 lg:border-l border-[var(--arc-divider)]">
      <div class="flex items-center gap-1.5 flex-wrap text-xs">
        <span class="font-sans text-[var(--arc-text-hint)]">Резервный контур</span>
        <span class="font-mono text-[var(--arc-text-machine)] tabular-nums">· SSE {{ llmStreamingEnabled ? 'ВКЛ' : 'ВЫКЛ' }}</span>
      </div>
      <div class="flex items-start gap-2 text-[13.5px] lg:text-[14px] font-mono min-w-0">
        <span class="w-2 h-2 rounded-full shrink-0 mt-1.5" :class="dotClass(fallbackStatus.tone)"></span>
        <span class="font-semibold leading-snug break-words min-w-0" :class="textClass(fallbackStatus.tone)">{{ fallbackStatus.label }}</span>
      </div>
      <span class="text-xs font-sans text-[var(--arc-text-hint)] leading-snug break-words min-w-0">{{ fallbackStatus.detail }}</span>
    </div>
  </div>
</template>
