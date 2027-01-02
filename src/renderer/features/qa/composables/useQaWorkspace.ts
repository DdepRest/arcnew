import { computed, onMounted, onUnmounted, ref, toRaw } from 'vue';
import type { QaTestPlanV1 } from '../../../../shared/qa/qa-plan.schema';
import type {
  QaBoundWorkspace,
  QaEventPayload,
  QaHostStatusSnapshot,
  QaMode,
  QaModelSettingsSnapshot,
  QaRunRecord,
  QaRunSummary,
  QaScenarioRecord
} from '../../../../shared/qa/qa.types';

import { useAiConfigStore } from '../../../stores/aiConfig';

export function extractExclusiveProviderId(
  providers: ReadonlyArray<{ id?: string; enabled?: boolean; isExclusive?: boolean }>
): string | undefined {
  const match = providers.find((p) => p && p.enabled && p.isExclusive && typeof p.id === 'string' && p.id.trim().length > 0);
  return match ? match.id!.trim().slice(0, 120) : undefined;
}

export function readModelSettingsSnapshot(
  providers: ReadonlyArray<{ id?: string; enabled?: boolean; isExclusive?: boolean }> = []
): QaModelSettingsSnapshot {
  const exclusiveProviderId = extractExclusiveProviderId(providers);
  try {
    const raw = localStorage.getItem('arc_settings') || localStorage.getItem('arc-settings');
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      activeModelKey: typeof parsed?.activeModelKey === 'string' ? parsed.activeModelKey : undefined,
      activeModelName: typeof parsed?.activeModelName === 'string' ? parsed.activeModelName : undefined,
      useLocalLLM: Boolean(parsed?.useLocalLLM),
      localLLMModel: typeof parsed?.localLLMModel === 'string' ? parsed.localLLMModel : undefined,
      localLLMPriority: parsed?.localLLMPriority === 'primary' || parsed?.localLLMPriority === 'fallback'
        ? parsed.localLLMPriority
        : undefined,
      forcedOfflineMode: Boolean(parsed?.forcedOfflineMode),
      ...(exclusiveProviderId ? { exclusiveProviderId } : {})
    };
  } catch {
    return exclusiveProviderId ? { exclusiveProviderId } : {};
  }
}

export function useQaWorkspace() {
  const workspace = ref<QaBoundWorkspace | null>(null);
  const hostStatus = ref<QaHostStatusSnapshot | null>(null);
  const taskId = ref('');
  const description = ref('');
  const mode = ref<QaMode>('AUTO_QA');
  const plannedTest = ref<QaTestPlanV1 | null>(null);
  const activeRun = ref<QaRunRecord | null>(null);
  const runs = ref<QaRunSummary[]>([]);
  const scenarios = ref<QaScenarioRecord[]>([]);
  const logs = ref<string[]>([]);
  const errorMessage = ref<string | null>(null);
  const busy = ref(false);
  const aiConfigStore = useAiConfigStore();

  const getModelSettingsSnapshot = async (): Promise<QaModelSettingsSnapshot> => {
    if (aiConfigStore.providers.length === 0) {
      try {
        await aiConfigStore.loadProviders();
      } catch {
        // Leave exclusiveProviderId unset so Main/qa-ai-client stays fail-closed on disk.
      }
    }
    return readModelSettingsSnapshot(aiConfigStore.providers);
  };

  let unsubscribe: (() => void) | null = null;

  const isHostConnected = computed(() => hostStatus.value?.state === 'CONNECTED');
  const isRunActive = computed(() => activeRun.value?.status === 'RUNNING' || activeRun.value?.status === 'PENDING');

  const pushLog = (msg: string) => {
    const stamp = new Date().toLocaleTimeString('ru-RU');
    logs.value = [`[${stamp}] ${msg}`, ...logs.value].slice(0, 80);
  };

  const refreshLists = async () => {
    const [runsRes, scnRes] = await Promise.all([
      window.api.qaListRuns(),
      window.api.qaListScenarios()
    ]);
    if (runsRes.ok && runsRes.value) runs.value = runsRes.value;
    if (scnRes.ok && scnRes.value) scenarios.value = scnRes.value;
  };

  const refreshHostStatus = async () => {
    const res = await window.api.qaGetHostStatus();
    if (res.ok && res.value) {
      hostStatus.value = res.value;
      if (res.value.activeRunId && (!activeRun.value || activeRun.value.runId !== res.value.activeRunId)) {
        const runRes = await window.api.qaGetRun(res.value.activeRunId);
        if (runRes.ok && runRes.value) activeRun.value = runRes.value;
      }
    } else if (res.message || res.error) {
      errorMessage.value = res.message ?? String(res.error);
    }
  };

  const bindWorkspace = async () => {
    errorMessage.value = null;
    busy.value = true;
    try {
      const res = await window.api.qaBindWorkspace();
      if (res.ok && res.value) {
        workspace.value = res.value;
        pushLog(`Репозиторий привязан: ${res.value.name}`);
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } finally {
      busy.value = false;
    }
  };

  const startHost = async () => {
    errorMessage.value = null;
    busy.value = true;
    try {
      const res = await window.api.qaStartHost();
      if (res.ok && res.value) {
        hostStatus.value = res.value;
        pushLog('Независимый QA Host запущен');
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } finally {
      busy.value = false;
    }
  };

  const stopHost = async () => {
    errorMessage.value = null;
    busy.value = true;
    try {
      const res = await window.api.qaStopHost();
      if (res.ok) {
        pushLog('Запрошена остановка QA Host');
        await refreshHostStatus();
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } finally {
      busy.value = false;
    }
  };

  const generatePlan = async () => {
    if (!taskId.value.trim() || !description.value.trim()) {
      errorMessage.value = 'Укажите ID задачи и краткое описание проверки.';
      return;
    }
    errorMessage.value = null;
    busy.value = true;
    try {
      const modelSettings = await getModelSettingsSnapshot();
      const res = await window.api.qaGeneratePlan({
        taskId: taskId.value.trim(),
        description: description.value.trim(),
        mode: mode.value,
        modelSettings
      });
      if (res.ok && res.value) {
        plannedTest.value = res.value;
        pushLog(`План ${res.value.planId} проверен (${res.value.cases.length} кейсов)`);
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } finally {
      busy.value = false;
    }
  };

  const startRun = async () => {
    if (!taskId.value.trim() || !description.value.trim()) {
      errorMessage.value = 'Укажите ID задачи и описание проверки.';
      return;
    }
    errorMessage.value = null;
    busy.value = true;
    try {
      const modelSettings = await getModelSettingsSnapshot();
      const plainPlan = plannedTest.value
        ? (JSON.parse(JSON.stringify(toRaw(plannedTest.value))) as QaTestPlanV1)
        : undefined;
      const res = await window.api.qaStartRun({
        taskId: taskId.value.trim(),
        description: description.value.trim(),
        mode: mode.value,
        plan: plainPlan,
        modelSettings
      });
      if (res.ok && res.value) {
        activeRun.value = res.value;
        pushLog(`Запуск ${res.value.runId} передан в QA Host`);
        try {
          await refreshLists();
        } catch (refreshErr) {
          const detail = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
          errorMessage.value = detail
            ? `Проверка ${res.value.runId} запущена, но не удалось обновить списки: ${detail}`
            : `Проверка ${res.value.runId} запущена, но не удалось обновить списки.`;
        }
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      errorMessage.value = detail
        ? `Не удалось запустить проверку: ${detail}`
        : 'Не удалось запустить проверку из-за ошибки передачи данных.';
    } finally {
      busy.value = false;
    }
  };

  const cancelRun = async () => {
    if (!activeRun.value) return;
    const res = await window.api.qaCancelRun(activeRun.value.runId);
    if (res.ok) pushLog(`Отправлен запрос отмены ${activeRun.value.runId}`);
    else errorMessage.value = res.message ?? String(res.error);
  };

  const selectRun = async (runId: string) => {
    const res = await window.api.qaGetRun(runId);
    if (res.ok && res.value) activeRun.value = res.value;
    else errorMessage.value = res.message ?? String(res.error);
  };

  const analyzeActiveRun = async () => {
    if (!activeRun.value) return;
    errorMessage.value = null;
    busy.value = true;
    try {
      const modelSettings = await getModelSettingsSnapshot();
      const res = await window.api.qaAnalyzeRun(activeRun.value.runId, modelSettings);
      if (res.ok && res.value) {
        activeRun.value = { ...activeRun.value, analysis: res.value };
        pushLog('Анализ результатов добавлен (статусы не изменены)');
      } else {
        errorMessage.value = res.message ?? String(res.error);
      }
    } finally {
      busy.value = false;
    }
  };

  const promoteScenario = async (scenarioId: string) => {
    const res = await window.api.qaPromoteScenario(scenarioId);
    if (res.ok) {
      pushLog(`Сценарий ${scenarioId} утверждён для регрессии`);
      await refreshLists();
    } else {
      errorMessage.value = res.message ?? String(res.error);
    }
  };

  const handleEvent = (payload: QaEventPayload) => {
    if (payload.kind === 'host-status' && payload.hostStatus) {
      hostStatus.value = payload.hostStatus;
    } else if ((payload.kind === 'run-updated' || payload.kind === 'run-completed') && payload.run) {
      if (!activeRun.value || activeRun.value.runId === payload.run.runId) {
        activeRun.value = payload.run;
      }
      if (payload.kind === 'run-completed') {
        pushLog(`Запуск ${payload.run.runId} завершён: ${payload.run.status}`);
        void refreshLists();
      }
    } else if (payload.kind === 'log' && payload.message) {
      pushLog(payload.message);
    }
  };

  onMounted(() => {
    unsubscribe = window.api.qaSubscribeToEvents(handleEvent);
    if (aiConfigStore.providers.length === 0) void aiConfigStore.loadProviders();
    void refreshHostStatus();
    void refreshLists();
  });

  onUnmounted(() => {
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  });

  return {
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
    refreshHostStatus,
    refreshLists,
    bindWorkspace,
    startHost,
    stopHost,
    generatePlan,
    startRun,
    cancelRun,
    selectRun,
    analyzeActiveRun,
    promoteScenario
  };
}
