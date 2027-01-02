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

    <div v-if="plannedTest" class="qa-well" data-testid="qa-draft-plan">
      <div class="qa-row-between qa-wrap">
        <div class="qa-meta">
          <div class="qa-primary">Черновик плана: <span class="qa-mono">{{ plannedTest.planId }}</span> ({{ plannedTest.cases.length }} кейсов)</div>
          <div class="qa-hint qa-mono">taskId: {{ plannedTest.taskId }} · mode: {{ plannedTest.mode }} · schemaVersion: {{ plannedTest.schemaVersion }}</div>
        </div>
        <button
          type="button"
          class="qa-btn"
          data-testid="qa-draft-toggle-btn"
          :aria-expanded="isDraftExpanded"
          @click="isDraftExpanded = !isDraftExpanded"
        >
          {{ isDraftExpanded ? 'Скрыть детали' : 'Просмотреть план' }}
        </button>
      </div>

      <div class="qa-hint">{{ plannedTest.summary }}</div>

      <div v-if="isDraftExpanded" class="qa-draft-body" data-testid="qa-draft-details">
        <div class="qa-view-switch" role="tablist" aria-label="Формат отображения черновика">
          <button
            type="button"
            class="qa-btn"
            :class="{ 'qa-btn-active': draftViewMode === 'structured' }"
            data-testid="qa-draft-view-structured"
            role="tab"
            :aria-selected="draftViewMode === 'structured'"
            @click="draftViewMode = 'structured'"
          >
            Структура
          </button>
          <button
            type="button"
            class="qa-btn"
            :class="{ 'qa-btn-active': draftViewMode === 'json' }"
            data-testid="qa-draft-view-json"
            role="tab"
            :aria-selected="draftViewMode === 'json'"
            @click="draftViewMode = 'json'"
          >
            JSON
          </button>
        </div>

        <div v-if="draftViewMode === 'json'" class="qa-json-block">
          <div class="qa-json-toolbar">
            <button
              type="button"
              class="qa-btn"
              data-testid="qa-draft-copy-json-btn"
              :disabled="isCopyingJson || !formattedDraftJson"
              @click="copyDraftJson"
            >
              Копировать JSON
            </button>
            <span
              v-if="copyFeedback"
              class="qa-copy-feedback"
              :data-copy-status="copyFeedback.kind"
              data-testid="qa-draft-copy-feedback"
              role="status"
            >
              {{ copyFeedback.text }}
            </span>
          </div>
          <pre
            class="qa-json-pre qa-mono"
            data-testid="qa-draft-json"
          >{{ formattedDraftJson }}</pre>
        </div>

        <ul v-else class="qa-list qa-draft-scroll" data-testid="qa-draft-cases">
          <li v-for="c in plannedTest.cases" :key="c.id" class="qa-case-card">
            <div class="qa-row-between qa-wrap">
              <div class="qa-primary">{{ c.title }}</div>
              <span class="qa-hint qa-mono">{{ c.severity }} · {{ c.timeoutMs }} ms · retry: {{ c.retryPolicy }}</span>
            </div>
            <div class="qa-hint qa-mono">{{ c.id }} · module: {{ c.module }}</div>

            <div class="qa-sublist">
              <div class="qa-label">Предусловия ({{ c.preconditions.length }})</div>
              <div v-if="!c.preconditions.length" class="qa-hint">Нет предусловий</div>
              <div v-for="(pre, idx) in c.preconditions" :key="`${c.id}-pre-${idx}`" class="qa-hint">— {{ pre }}</div>
            </div>

            <div class="qa-sublist">
              <div class="qa-label">Шаги ({{ c.steps.length }})</div>
              <div v-for="s in c.steps" :key="s.id" class="qa-detail-line qa-mono">
                <span class="qa-secondary">{{ s.id }}</span>
                <span class="qa-primary-inline">{{ s.action }}</span>
                <span v-if="s.timeoutMs !== undefined" class="qa-hint">timeoutMs: {{ s.timeoutMs }}</span>
                <span v-if="s.critical !== undefined" class="qa-hint">critical: {{ s.critical }}</span>
                <span v-if="s.testFiles?.length" class="qa-hint">testFiles: {{ s.testFiles.join(', ') }}</span>
                <span v-if="s.selector !== undefined" class="qa-hint">selector: {{ s.selector }}</span>
                <span v-if="s.value !== undefined" class="qa-hint">value: {{ s.value }}</span>
                <span v-if="s.matchMode !== undefined" class="qa-hint">matchMode: {{ s.matchMode }}</span>
                <span v-if="s.artifactName !== undefined" class="qa-hint">artifactName: {{ s.artifactName }}</span>
              </div>
            </div>

            <div class="qa-sublist">
              <div class="qa-label">Проверки / Assertions ({{ c.assertions.length }})</div>
              <div v-for="a in c.assertions" :key="a.id" class="qa-detail-line qa-mono">
                <span class="qa-secondary">{{ a.id }}</span>
                <span class="qa-primary-inline">{{ a.type }}</span>
                <span class="qa-hint">stepId: {{ a.stepId }}</span>
                <span v-if="'selector' in a" class="qa-hint">selector: {{ a.selector }}</span>
                <span v-if="'relativePath' in a" class="qa-hint">relativePath: {{ a.relativePath }}</span>
                <span v-if="'minBytes' in a && a.minBytes !== undefined" class="qa-hint">minBytes: {{ a.minBytes }}</span>
                <span v-if="'trim' in a && a.trim !== undefined" class="qa-hint">trim: {{ a.trim }}</span>
                <span v-if="'caseSensitive' in a && a.caseSensitive !== undefined" class="qa-hint">caseSensitive: {{ a.caseSensitive }}</span>
                <span class="qa-hint">expected: {{ String(a.expected) }}</span>
                <span class="qa-hint">required: {{ a.required }}</span>
              </div>
            </div>
          </li>
        </ul>
      </div>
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
import { computed, onUnmounted, ref } from 'vue';
import type { QaTestPlanV1 } from '../../../../shared/qa/qa-plan.schema';
import type { QaRunRecord } from '../../../../shared/qa/qa.types';

const props = defineProps<{
  run: QaRunRecord | null;
  plannedTest: QaTestPlanV1 | null;
  busy: boolean;
}>();

defineEmits<{
  (e: 'analyzeRun'): void;
}>();

const isDraftExpanded = ref(false);
const draftViewMode = ref<'structured' | 'json'>('structured');
const isCopyingJson = ref(false);
const copyFeedback = ref<{ kind: 'ok' | 'error'; text: string } | null>(null);
let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

const formattedDraftJson = computed(() =>
  props.plannedTest ? JSON.stringify(props.plannedTest, null, 2) : ''
);

function setCopyFeedback(kind: 'ok' | 'error', text: string): void {
  if (copyFeedbackTimer !== null) {
    clearTimeout(copyFeedbackTimer);
  }
  copyFeedback.value = { kind, text };
  copyFeedbackTimer = setTimeout(() => {
    copyFeedback.value = null;
    copyFeedbackTimer = null;
  }, 2500);
}

async function copyDraftJson(): Promise<void> {
  if (isCopyingJson.value || !formattedDraftJson.value) return;
  isCopyingJson.value = true;
  const text = formattedDraftJson.value;
  let copied = false;

  try {
    if (typeof window !== 'undefined' && typeof window.api?.writeClipboard === 'function') {
      const ok = await window.api.writeClipboard(text);
      if (ok === true) {
        copied = true;
      }
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
  }

  try {
    if (copied) {
      setCopyFeedback('ok', 'JSON скопирован');
    } else {
      setCopyFeedback('error', 'Не удалось скопировать JSON');
    }
  } finally {
    isCopyingJson.value = false;
  }
}

onUnmounted(() => {
  if (copyFeedbackTimer !== null) {
    clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = null;
  }
});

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
.qa-wrap { flex-wrap: wrap; }
.qa-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.qa-actions { display: flex; align-items: center; gap: 8px; }
.qa-title { font-size: 14px; font-weight: 600; color: var(--arc-text-primary); }
.qa-primary { font-size: 13px; color: var(--arc-text-primary); }
.qa-primary-inline { color: var(--arc-text-primary); }
.qa-secondary { color: var(--arc-text-secondary); }
.qa-label { font-size: 12px; color: var(--arc-text-secondary); margin-top: 6px; }
.qa-hint { font-size: 12px; color: var(--arc-text-hint); }
.qa-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.qa-well { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.qa-draft-body { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--arc-divider); }
.qa-view-switch { display: flex; align-items: center; gap: 8px; }
.qa-draft-scroll { max-height: 360px; overflow-y: auto; padding-right: 4px; }
.qa-case-card { background: var(--arc-plane); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.qa-detail-line { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--arc-text-secondary); padding: 2px 0; border-top: 1px solid var(--arc-divider); word-break: break-word; }
.qa-json-block { display: flex; flex-direction: column; gap: 6px; }
.qa-json-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.qa-copy-feedback { font-size: 12px; color: var(--arc-text-secondary); }
.qa-copy-feedback[data-copy-status='ok'] { color: var(--status-ok); }
.qa-copy-feedback[data-copy-status='error'] { color: var(--status-err); }
.qa-json-pre { margin: 0; max-height: 360px; overflow: auto; background: var(--arc-plane); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; font-size: 11px; line-height: 1.45; color: var(--arc-text-secondary); white-space: pre; }
.qa-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.qa-list-row { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.qa-assertions { display: flex; flex-direction: column; gap: 4px; padding-top: 4px; border-top: 1px solid var(--arc-divider); }
.qa-assertion-line { display: flex; align-items: center; gap: 8px; font-size: 11px; flex-wrap: wrap; color: var(--arc-text-secondary); }
.qa-sublist { display: flex; flex-direction: column; gap: 2px; }
.qa-btn { background: var(--arc-well); border: 1px solid var(--arc-hairline); border-radius: 8px; color: var(--arc-text-primary); padding: 6px 12px; font-size: 12px; cursor: pointer; }
.qa-btn-active { background: var(--arc-selected); border-color: var(--accent); color: var(--arc-text-primary); }
.qa-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.qa-status { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; color: var(--arc-text-secondary); }
.qa-status[data-status='PASS'] { color: var(--status-ok); }
.qa-status[data-status='FAIL'] { color: var(--status-err); }
.qa-status[data-status='BLOCKED'], .qa-status[data-status='INTERRUPTED'] { color: var(--status-warn); }
</style>
