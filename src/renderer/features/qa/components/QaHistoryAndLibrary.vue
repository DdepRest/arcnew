<template>
  <div class="qa-split">
    <section class="qa-section" data-testid="qa-run-history">
      <div class="qa-title">История запусков</div>
      <div v-if="runs.length === 0" class="qa-hint">История пока пуста.</div>
      <ul v-else class="qa-list">
        <li
          v-for="r in runs"
          :key="r.runId"
          class="qa-list-row qa-clickable"
          @click="$emit('selectRun', r.runId)"
        >
          <div class="qa-row-between">
            <span class="qa-primary qa-mono">{{ r.taskId }}</span>
            <span class="qa-status" :data-status="r.status">{{ r.status }}</span>
          </div>
          <div class="qa-hint qa-mono">
            {{ r.mode }} · PASS {{ r.passed }} / FAIL {{ r.failed }} / BLK {{ r.blocked }} / INT {{ r.interrupted }}
          </div>
        </li>
      </ul>
    </section>

    <section class="qa-section" data-testid="qa-scenario-library">
      <div class="qa-title">Библиотека регрессии</div>
      <div v-if="scenarios.length === 0" class="qa-hint">Сохранённых сценариев пока нет.</div>
      <ul v-else class="qa-list">
        <li v-for="s in scenarios" :key="s.scenarioId" class="qa-list-row">
          <div class="qa-row-between">
            <div>
              <div class="qa-primary">{{ s.title }}</div>
              <div class="qa-hint qa-mono">{{ s.module }} · v{{ s.version }} · {{ s.status === 'approved' ? 'утверждён' : 'черновик' }}</div>
            </div>
            <button
              v-if="s.status === 'draft'"
              type="button"
              class="qa-btn"
              :data-testid="`qa-promote-${s.scenarioId}`"
              @click="$emit('promoteScenario', s.scenarioId)"
            >
              Утвердить
            </button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { QaRunSummary, QaScenarioRecord } from '../../../../shared/qa/qa.types';

defineProps<{
  runs: QaRunSummary[];
  scenarios: QaScenarioRecord[];
}>();

defineEmits<{
  (e: 'selectRun', runId: string): void;
  (e: 'promoteScenario', scenarioId: string): void;
}>();
</script>

<style scoped>
.qa-split { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.qa-section { background: var(--arc-block); border: 1px solid var(--arc-hairline); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.qa-title { font-size: 14px; font-weight: 600; color: var(--arc-text-primary); }
.qa-row-between { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.qa-primary { font-size: 13px; color: var(--arc-text-primary); }
.qa-hint { font-size: 12px; color: var(--arc-text-hint); }
.qa-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.qa-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.qa-list-row { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; }
.qa-clickable { cursor: pointer; }
.qa-clickable:hover { border-color: var(--arc-edge-strong); }
.qa-btn { background: var(--arc-input); border: 1px solid var(--arc-hairline); border-radius: 8px; color: var(--arc-text-primary); padding: 5px 10px; font-size: 12px; cursor: pointer; }
.qa-status { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; color: var(--arc-text-secondary); }
.qa-status[data-status='PASS'] { color: var(--status-ok); }
.qa-status[data-status='FAIL'] { color: var(--status-err); }
.qa-status[data-status='BLOCKED'], .qa-status[data-status='INTERRUPTED'] { color: var(--status-warn); }
@media (max-width: 900px) { .qa-split { grid-template-columns: 1fr; } }
</style>
