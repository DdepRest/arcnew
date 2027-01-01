<template>
  <div class="qa-workspace" data-testid="qa-workspace-view">
    <header class="qa-header">
      <div>
        <h1 class="qa-heading">Автономный QA</h1>
        <p class="qa-subtitle">
          Независимый QA Host продолжает работу после закрытия окна A.R.C.
        </p>
      </div>
      <div class="qa-host-controls">
        <span class="qa-host-state qa-mono" data-testid="qa-host-state">
          Host: {{ hostStatus?.state ?? 'STOPPED' }}
        </span>
        <button
          v-if="!isHostConnected"
          type="button"
          class="qa-btn"
          data-testid="qa-start-host-btn"
          :disabled="busy"
          @click="startHost"
        >
          Запустить Host
        </button>
        <button
          v-else
          type="button"
          class="qa-btn"
          data-testid="qa-stop-host-btn"
          :disabled="busy"
          @click="stopHost"
        >
          Остановить Host
        </button>
      </div>
    </header>

    <div v-if="errorMessage" class="qa-error" data-testid="qa-error-banner">
      {{ errorMessage }}
    </div>

    <div v-if="hostStatus?.pipeAclLimitationNote" class="qa-notice">
      {{ hostStatus.pipeAclLimitationNote }}
    </div>

    <QaRunForm
      :workspace="workspace"
      :task-id="taskId"
      :description="description"
      :mode="mode"
      :busy="busy"
      :is-run-active="isRunActive"
      @bind-workspace="bindWorkspace"
      @update:task-id="taskId = $event"
      @update:description="description = $event"
      @update:mode="mode = $event"
      @generate-plan="generatePlan"
      @start-run="startRun"
      @cancel-run="cancelRun"
    />

    <QaRunDetails
      :run="activeRun"
      :planned-test="plannedTest"
      :busy="busy"
      @analyze-run="analyzeActiveRun"
    />

    <QaHistoryAndLibrary
      :runs="runs"
      :scenarios="scenarios"
      @select-run="selectRun"
      @promote-scenario="promoteScenario"
    />

    <section v-if="logs.length" class="qa-log-box qa-mono">
      <div v-for="(line, idx) in logs.slice(0, 12)" :key="idx" class="qa-log-line">{{ line }}</div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { useQaWorkspace } from '../composables/useQaWorkspace';
import QaHistoryAndLibrary from './QaHistoryAndLibrary.vue';
import QaRunDetails from './QaRunDetails.vue';
import QaRunForm from './QaRunForm.vue';

const {
  workspace,
  hostStatus,
  taskId,
  description,
  mode,
  plannedTest,
  activeRun,
  runs,
  scenarios,
  logs,
  errorMessage,
  busy,
  isHostConnected,
  isRunActive,
  bindWorkspace,
  startHost,
  stopHost,
  generatePlan,
  startRun,
  cancelRun,
  selectRun,
  analyzeActiveRun,
  promoteScenario
} = useQaWorkspace();
</script>

<style scoped>
.qa-workspace {
  height: 100%;
  overflow-y: auto;
  padding: 20px 24px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  background: var(--arc-plane);
  color: var(--arc-text-primary);
}
.qa-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.qa-heading { margin: 0; font-size: 20px; font-weight: 600; color: var(--arc-text-primary); }
.qa-subtitle { margin: 4px 0 0; font-size: 13px; color: var(--arc-text-hint); }
.qa-host-controls { display: flex; align-items: center; gap: 10px; }
.qa-host-state { font-size: 12px; color: var(--arc-text-secondary); }
.qa-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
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
.qa-error {
  background: var(--arc-well);
  border: 1px solid var(--status-err);
  color: var(--status-err);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 12px;
}
.qa-notice {
  background: var(--arc-well);
  border: 1px solid var(--arc-divider);
  color: var(--arc-text-hint);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 11px;
}
.qa-log-box {
  background: var(--arc-well);
  border: 1px solid var(--arc-divider);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 11px;
  color: var(--arc-text-machine);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.qa-log-line { word-break: break-word; }
</style>
