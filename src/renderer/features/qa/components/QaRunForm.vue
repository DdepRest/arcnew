<template>
  <section class="qa-section" data-testid="qa-run-form">
    <div class="qa-row-between">
      <div class="qa-label">Рабочий репозиторий</div>
      <button
        type="button"
        class="qa-btn"
        data-testid="qa-bind-workspace-btn"
        :disabled="busy"
        @click="$emit('bindWorkspace')"
      >
        {{ workspace ? 'Сменить папку' : 'Привязать репозиторий' }}
      </button>
    </div>

    <div v-if="workspace" class="qa-well qa-mono" data-testid="qa-bound-workspace">
      <div class="qa-primary">{{ workspace.name }}</div>
      <div class="qa-hint">{{ workspace.displayPath }} · {{ workspace.isGitRepo ? 'Git' : 'без Git' }}</div>
    </div>
    <div v-else class="qa-hint">
      Репозиторий не привязан. Выберите локальный каталог проекта A.R.C.
    </div>
    <div v-if="workspace" class="qa-hint qa-notice" data-testid="qa-exec-rights-warning">
      Тесты и конфигурации репозитория выполняются с правами текущего пользователя. Передаётся минимальное окружение без API-ключей Main A.R.C., но это не полная песочница ОС.
    </div>

    <div class="qa-fields">
      <label class="qa-field">
        <span class="qa-label">ID задачи</span>
        <input
          :value="taskId"
          type="text"
          class="qa-input qa-mono"
          data-testid="qa-task-id-input"
          placeholder="ARC-159"
          @input="$emit('update:taskId', ($event.target as HTMLInputElement).value)"
        />
      </label>

      <label class="qa-field">
        <span class="qa-label">Режим проверки</span>
        <select
          :value="mode"
          class="qa-input"
          data-testid="qa-mode-select"
          @change="$emit('update:mode', ($event.target as HTMLSelectElement).value as QaMode)"
        >
          <option value="AUTO_QA">Auto QA</option>
          <option value="FULL_REGRESSION">Full Regression</option>
          <option value="EXPLORE">Explore</option>
        </select>
      </label>
    </div>

    <label class="qa-field">
      <span class="qa-label">Краткое описание функции</span>
      <textarea
        :value="description"
        rows="3"
        class="qa-input"
        data-testid="qa-description-input"
        placeholder="Опишите изменения и ключевые сценарии для проверки..."
        @input="$emit('update:description', ($event.target as HTMLTextAreaElement).value)"
      />
    </label>

    <div class="qa-actions">
      <button
        type="button"
        class="qa-btn"
        data-testid="qa-generate-plan-btn"
        :disabled="busy || !workspace"
        @click="$emit('generatePlan')"
      >
        Сформировать план
      </button>
      <button
        type="button"
        class="qa-btn qa-btn-primary"
        data-testid="qa-start-run-btn"
        :disabled="busy || !workspace || isRunActive"
        @click="$emit('startRun')"
      >
        Запустить проверку
      </button>
      <button
        v-if="isRunActive"
        type="button"
        class="qa-btn qa-btn-danger"
        data-testid="qa-cancel-run-btn"
        @click="$emit('cancelRun')"
      >
        Отменить запуск
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { QaBoundWorkspace, QaMode } from '../../../../shared/qa/qa.types';

defineProps<{
  workspace: QaBoundWorkspace | null;
  taskId: string;
  description: string;
  mode: QaMode;
  busy: boolean;
  isRunActive: boolean;
}>();

defineEmits<{
  (e: 'bindWorkspace'): void;
  (e: 'update:taskId', value: string): void;
  (e: 'update:description', value: string): void;
  (e: 'update:mode', value: QaMode): void;
  (e: 'generatePlan'): void;
  (e: 'startRun'): void;
  (e: 'cancelRun'): void;
}>();
</script>

<style scoped>
.qa-section {
  background: var(--arc-block);
  border: 1px solid var(--arc-hairline);
  border-radius: 12px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.qa-row-between { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.qa-fields { display: grid; grid-template-columns: 1fr 220px; gap: 12px; }
.qa-field { display: flex; flex-direction: column; gap: 6px; }
.qa-label { font-size: 12px; color: var(--arc-text-secondary); }
.qa-hint { font-size: 12px; color: var(--arc-text-hint); }
.qa-notice { color: var(--arc-text-secondary); background: var(--arc-well); border: 1px solid var(--arc-divider); border-left: 2px solid var(--status-warn); border-radius: 6px; padding: 8px 10px; }
.qa-primary { font-size: 13px; color: var(--arc-text-primary); }
.qa-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
.qa-well { background: var(--arc-well); border: 1px solid var(--arc-divider); border-radius: 8px; padding: 10px 12px; }
.qa-input {
  background: var(--arc-input);
  border: 1px solid var(--arc-hairline);
  border-radius: 8px;
  color: var(--arc-text-primary);
  padding: 8px 10px;
  font-size: 13px;
  outline: none;
}
.qa-input:focus { border-color: var(--arc-edge-strong); }
.qa-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.qa-btn {
  background: var(--arc-well);
  border: 1px solid var(--arc-hairline);
  border-radius: 8px;
  color: var(--arc-text-primary);
  padding: 7px 14px;
  font-size: 12px;
  cursor: pointer;
}
.qa-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.qa-btn-primary { border-color: var(--accent); color: var(--arc-text-primary); }
.qa-btn-danger { border-color: var(--status-err); color: var(--status-err); }
@media (max-width: 720px) { .qa-fields { grid-template-columns: 1fr; } }
</style>
