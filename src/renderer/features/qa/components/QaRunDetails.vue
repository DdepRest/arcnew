<template>
  <section class="qa-section" data-testid="qa-run-details">
    <div class="qa-row-between">
      <div>
        <div class="qa-title">Активный запуск / отчёт</div>
        <div v-if="run" class="qa-hint qa-mono">{{ run.runId }} · {{ run.taskId }} · {{ run.mode }}</div>
      </div>
      <div class="qa-actions">
        <span v-if="run" class="qa-status" :data-status="run.status">{{ statusLabel(run.status) }}</span>
        <button
          v-if="run && run.status !== 'RUNNING' && run.status !== 'PENDING'"
          type="button"
          class="qa-btn"
          data-testid="qa-analyze-run-btn"
          :disabled="busy"
          @click="$emit('analyzeRun')"
        >
          Анализ AI
        </button>
      </div>
    </div>

    <div v-if="plannedTest && !run" class="qa-well">
      <div class="qa-primary">Черновик плана: {{ plannedTest.planId }} ({{ plannedTest.cases.length }} кейсов)</div>
      <div class="qa-hint">{{ plannedTest.summary }}</div>
    </div>

    <div v-if="!run" class="qa-hint">Нет выбранного запуска. Сформируйте план или выберите запись из истории.</div>

    <ul v-else class="qa-list">
      <li v-for="c in run.cases" :key="c.caseId" class="qa-list-row">
        <div class="qa-row-between">
          <div>
            <div class="qa-primary">{{ c.title }}</div>
            <div class="qa-hint qa-mono">{{ c.caseId }} · {{ c.module }} · {{ c.severity }}</div>
          </div>
          <span class="qa-status" :data-status="c.status">{{ statusLabel(c.status) }}</span>
        </div>
        <div v-if="c.assertions.length" class="qa-assertions">
          <div v-for="a in c.assertions" :key="a.assertionId" class="qa-assertion-line qa-mono">
            <span class="qa-status" :data-status="a.status">{{ a.status }}</span>
            <span>{{ a.type }}</span>
            <span class="qa-hint">{{ a.reason || `ожидание: ${String(a.expected)}` }}</span>
          </div>
        </div>
      </li>
    </ul>

    <div v-if="run?.analysis" class="qa-well" data-testid="qa-ai-analysis">
      <div class="qa-primary">Комментарий AI-аналитика (статусы не изменены)</div>
      <div class="qa-hint">{{ run.analysis.summary }}</div>
      <div v-if="run.analysis.confirmedFacts.length" class="qa-sublist">
        <div class="qa-label">Подтверждённые факты:</div>
        <div v-for="(fact, i) in run.analysis.confirmedFacts" :key="'f'+i" class="qa-hint">— {{ fact }}</div>
      </div>
      <div v-if="run.analysis.hypotheses.length" class="qa-sublist">
        <div class="qa-label">Гипотезы:</div>
        <div v-for="(hyp, i) in run.analysis.hypotheses" :key="'h'+i" class="qa-hint">— {{ hyp }}</div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { QaTestPlanV1 } from '../../../../shared/qa/qa-plan.schema';
import type { QaRunRecord } from '../../../../shared/qa/qa.types';

defineProps<{
  run: QaRunRecord | null;
  plannedTest: QaTestPlanV1 | null;
  busy: boolean;
}>();

defineEmits<{
  (e: 'analyzeRun'): void;
}>();

function statusLabel(status: string): string {
  switch (status) {
    case 'PASS': return 'PASS';
    case 'FAIL': return 'FAIL';
    case 'BLOCKED': return 'BLOCKED';
    case 'NOT_RUN': return 'NOT_RUN';
    case 'INTERRUPTED': return 'INTERRUPTED';
    case 'RUNNING': return 'ВЫПОЛНЯЕТСЯ';
    case 'PENDING': return 'ОЖИДАНИЕ';
    default: return status;
  }
}
</script>

<style scoped>
.qa-section { background: var(--arc-block); border: 1px solid var(--arc-hairline); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.qa-row-between { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.qa-actions { display: flex; align-items: center; gap: 8px; }
.qa-title { font-size: 14px; font-weight: 600; color: var(--arc-text-primary); }
.qa-primary { font-size: 13px; color: var(--arc-text-primary); }
.qa-label { font-size: 12px; color: var(--arc-text-secondary); margin-top: 6px; }
.qa-hint { font-size: 12px; color: var(--arc-text-hint); }
.qa-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.qa-well { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.qa-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.qa-list-row { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.qa-assertions { display: flex; flex-direction: column; gap: 4px; padding-top: 4px; border-top: 1px solid var(--arc-divider); }
.qa-assertion-line { display: flex; align-items: center; gap: 8px; font-size: 11px; flex-wrap: wrap; color: var(--arc-text-secondary); }
.qa-sublist { display: flex; flex-direction: column; gap: 2px; }
.qa-btn { background: var(--arc-well); border: 1px solid var(--arc-hairline); border-radius: 8px; color: var(--arc-text-primary); padding: 6px 12px; font-size: 12px; cursor: pointer; }
.qa-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.qa-status { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; color: var(--arc-text-secondary); }
.qa-status[data-status='PASS'] { color: var(--status-ok); }
.qa-status[data-status='FAIL'] { color: var(--status-err); }
.qa-status[data-status='BLOCKED'], .qa-status[data-status='INTERRUPTED'] { color: var(--status-warn); }
</style>
