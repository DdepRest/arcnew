import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useSettingsStore } from '../../settings/stores/settings.store';
import { useObjectiveRouteGraph } from './useObjectiveRouteGraph';
import {
  applyRefreshFeedResult,
  createEmptyEntropyState,
  createInFlightGuard,
  fetchArrayFeed,
  fetchEntropyFeed,
  markRefreshFailure,
  type DiagnosticsFeedStatus,
  type ObjectiveEntropyState
} from '../logic/objectives-diagnostics';

export function useObjectives() {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();

  const safeSlice = (val: any, start: number, end?: number): string => {
    if (val === null || val === undefined) return '';
    const str = typeof val === 'string' ? val : String(val);
    return str.slice(start, end);
  };

  const activeSection = ref<'goals' | 'topology' | 'diagnostics'>('goals');
  const objectives = ref<any[]>([]);
  const decisions = ref<any[]>([]);
  const graph = ref<{ nodes: any[]; links: any[] }>({ nodes: [], links: [] });
  const predictionNodes = ref<any[]>([]);
  const coherenceHistory = ref<any[]>([]);
  const selectedObjId = ref<string | null>(null);
  const isRollingBack = ref(false);

  // Rollback Action Sheet state
  const showRollbackDialog = ref(false);
  const rollbackResult = ref<{ success: boolean; message: string } | null>(null);

  // Decomposition Draft state (Task 3.1)
  const pendingDraftsByObjectiveId = ref<Record<string, any>>({});
  const isDecomposing = ref(false);
  const isApprovingDraft = ref(false);

  const hasDraftObjective = computed(() => {
    return objectives.value.some(o => o.status === 'DRAFT');
  });

  const {
    currentRouteMap, excludedNodes, containerRef, draggingNodeId,
    graphNodesScaled, graphLinksScaled, startDrag, onDragMove, stopDrag,
    getNodeCoords, cleanupDrag, loadRouteMap, toggleNodeExclusion,
    approveRoute, modifyRoute, declineRoute
  } = useObjectiveRouteGraph({
    uiStore,
    graph,
    selectedObjId,
    reloadData: () => loadData()
  });

  const entropyState = ref<ObjectiveEntropyState>(createEmptyEntropyState());
  const entropyStatus = ref<DiagnosticsFeedStatus>('idle');
  const entropyError = ref<string | null>(null);
  const coherenceStatus = ref<DiagnosticsFeedStatus>('idle');
  const coherenceError = ref<string | null>(null);
  const predictionsStatus = ref<DiagnosticsFeedStatus>('idle');
  const predictionsError = ref<string | null>(null);
  const loadGuard = createInFlightGuard();

  const entropyColorClass = computed(() => {
    const ent = entropyState.value.entropy;
    if (ent === null) return 'text-[var(--arc-text-muted)]';
    if (ent >= 0.7) return 'text-[var(--status-err)]';
    if (ent >= 0.4) return 'text-[var(--status-warn)]';
    if (ent < 0.2) return 'text-[var(--status-ok)]';
    return 'text-[var(--accent)]';
  });

  const stabilityBadgeClass = computed(() => {
    const state = entropyState.value.state;
    if (state === 'CRITICAL') return 'border-[var(--status-err)]/30 text-[var(--status-err)] bg-[var(--status-err)]/10 animate-pulse';
    if (state === 'DEGRADED') return 'border-[var(--status-warn)]/30 text-[var(--status-warn)] bg-[var(--status-warn)]/10';
    if (state === 'QUIESCENT') return 'border-[var(--status-ok)]/30 text-[var(--status-ok)] bg-[var(--status-ok)]/10';
    return 'border-[rgba(var(--accent-rgb),0.3)] text-[var(--accent)] bg-[rgba(var(--accent-rgb),0.1)]';
  });

  const toggleAutoApprove = async () => {
    if (window.api && entropyState.value.autoApprove !== null) {
      const newVal = !entropyState.value.autoApprove;
      await window.api.objectiveSetAutoApprove({ autoApprove: newVal });
      entropyState.value.autoApprove = newVal;
      await loadData();
    }
  };

  const showCreateForm = ref(false);
  const onObjectiveCreated = () => {
    showCreateForm.value = false;
    loadData();
  };

  const selectedObj = computed(() => {
    if (!selectedObjId.value) return null;
    return objectives.value.find(o => o.id === selectedObjId.value) || null;
  });

  const completedCount = computed(() => {
    return objectives.value.filter(o => o.status === 'COMPLETED').length;
  });

  const avgProgress = computed(() => {
    if (objectives.value.length === 0) return 0;
    let total = 0;
    for (const obj of objectives.value) {
      if (obj.outcomes && obj.outcomes.length > 0) {
        total += obj.outcomes.reduce((acc: number, o: any) => acc + o.progress, 0) / obj.outcomes.length;
      } else {
        total += obj.status === 'COMPLETED' ? 1.0 : 0.0;
      }
    }
    return Math.round((total / objectives.value.length) * 100);
  });

  const systemHealthIndex = computed(() => {
    if (objectives.value.length === 0) return 100;
    const totalConf = objectives.value.reduce((acc, o) => acc + o.confidence, 0);
    return Math.round((totalConf / objectives.value.length) * 100);
  });

  const filterDecisionsForSelected = computed(() => {
    if (!selectedObjId.value) return [];
    return decisions.value.filter(d => d.objective_id === selectedObjId.value);
  });

  let unsubRollback: (() => void) | null = null;

  onMounted(() => {
    loadData();
    const interval = setInterval(() => {
      if (uiStore.activeTab === 'objectives') {
        loadData();
      }
    }, 4000);

    if (window.api && (window.api as any).onRollbackProgress) {
      unsubRollback = (window.api as any).onRollbackProgress((data: any) => {
        uiStore.setRollbackProgress({
          current: data.current,
          total: data.total,
          text: data.message
        });
      });
    }

    onUnmounted(() => {
      clearInterval(interval);
      if (unsubRollback) {
        unsubRollback();
      }
      cleanupDrag();
      uiStore.setRollbackProgress(null);
    });
  });

  const loadData = (): Promise<void> => loadGuard.run(async () => {
    if (!window.api) {
      entropyStatus.value = 'error';
      entropyError.value = 'API диагностики недоступно.';
      coherenceStatus.value = 'error';
      coherenceError.value = 'API истории когерентности недоступно.';
      predictionsStatus.value = 'error';
      predictionsError.value = 'API прогнозов недоступно.';
      return;
    }

    if (entropyStatus.value === 'idle') entropyStatus.value = 'loading';
    if (coherenceStatus.value === 'idle') coherenceStatus.value = 'loading';
    if (predictionsStatus.value === 'idle') predictionsStatus.value = 'loading';

    try {
      const list = await window.api.objectiveGetAll();
      objectives.value = list || [];

      const decs = await window.api.decisionGetAll();
      decisions.value = decs || [];

      const g = await window.api.objectiveGetGraph();
      graph.value = g || { nodes: [], links: [] };

      const [predsRes, histRes, entRes] = await Promise.all([
        fetchArrayFeed(
          window.api.decisionGetPredictionNodes,
          'Метод decisionGetPredictionNodes недоступен.',
          'Некорректный ответ сервиса прогнозов.',
          'Ошибка загрузки прогнозов регулятора.'
        ),
        fetchArrayFeed(
          window.api.decisionGetCoherenceHistory ? () => window.api.decisionGetCoherenceHistory(25) : undefined,
          'Метод decisionGetCoherenceHistory недоступен.',
          'Некорректный ответ истории когерентности.',
          'Ошибка загрузки истории когерентности.'
        ),
        fetchEntropyFeed(window.api.objectiveGetEntropyState)
      ]);
      const nextPreds = applyRefreshFeedResult(predictionsStatus.value, predictionNodes.value, predsRes);
      predictionsStatus.value = nextPreds.status;
      predictionsError.value = nextPreds.error;
      predictionNodes.value = nextPreds.data;
      const nextHist = applyRefreshFeedResult(coherenceStatus.value, coherenceHistory.value, histRes);
      coherenceStatus.value = nextHist.status;
      coherenceError.value = nextHist.error;
      coherenceHistory.value = nextHist.data;
      const nextEnt = applyRefreshFeedResult(entropyStatus.value, entropyState.value, entRes);
      entropyState.value = nextEnt.data;
      entropyStatus.value = nextEnt.status;
      entropyError.value = nextEnt.error;

      if (list && list.length > 0 && !selectedObjId.value) {
        selectedObjId.value = list[0].id;
        loadRouteMap(list[0].id);
      } else if (selectedObjId.value) {
        const currentObj = list?.find((o: any) => o.id === selectedObjId.value);
        if (currentObj && currentObj.status === 'DRAFT' && !currentRouteMap.value) {
          loadRouteMap(selectedObjId.value);
        }
      }
    } catch (e: any) {
      console.error("Failed to load Objective OS data:", e);
      const failure = markRefreshFailure(e);
      entropyStatus.value = failure.status;
      entropyError.value = failure.error;
      coherenceStatus.value = failure.status;
      coherenceError.value = failure.error;
      predictionsStatus.value = failure.status;
      predictionsError.value = failure.error;
    }
  });

  const openRollbackDialog = () => {
    if (!selectedObjId.value || !selectedObj.value) return;
    rollbackResult.value = null;
    showRollbackDialog.value = true;
  };

  const closeRollbackDialog = () => {
    if (!isRollingBack.value) {
      showRollbackDialog.value = false;
      rollbackResult.value = null;
    }
  };

  const confirmRollback = async () => {
    if (!selectedObjId.value || !window.api || isRollingBack.value) return;

    isRollingBack.value = true;
    uiStore.setRollbackProgress({ current: 0, total: 100, text: 'Инициализация протокола отката...' });
    try {
      const res = await window.api.objectiveRollback({ objectiveId: selectedObjId.value });
      if (res && res.success) {
        rollbackResult.value = {
          success: true,
          message: `Успешный откат: отменено действий: ${res.rolledBackActions}, пропущено: ${res.skippedActions}.`
        };
      } else {
        rollbackResult.value = {
          success: false,
          message: `Откат завершен с замечаниями: ${res?.errors?.join(', ') || 'неизвестная ошибка'}`
        };
      }
      await loadData();
      if (currentRouteMap.value) {
        await loadRouteMap(selectedObjId.value);
      }
    } catch (err: any) {
      console.error("Failed to rollback objective:", err);
      rollbackResult.value = {
        success: false,
        message: `Критический сбой протокола отката: ${err?.message || String(err)}`
      };
    } finally {
      isRollingBack.value = false;
      uiStore.setRollbackProgress(null);
    }
  };

  const selectObjective = async (id: string) => {
    selectedObjId.value = id;
    loadRouteMap(id);
    if (window.api?.objectiveGetPendingDraft) {
      try {
        const res = await window.api.objectiveGetPendingDraft({ objectiveId: id });
        if (res?.draft) {
          pendingDraftsByObjectiveId.value[id] = res.draft;
        } else {
          delete pendingDraftsByObjectiveId.value[id];
        }
      } catch (err) {
        console.warn('[useObjectives] Failed to query pending draft:', err);
      }
    }
  };

  const decomposeObjective = async () => {
    if (!selectedObjId.value || !selectedObj.value || !window.api?.objectiveDecompose) return;
    const objId = selectedObjId.value;
    const objTitle = selectedObj.value.title;
    isDecomposing.value = true;
    try {
      const res = await window.api.objectiveDecompose({
        objectiveId: objId,
        taskDescriptionText: selectedObj.value.description || objTitle
      });
      if (res?.draft) {
        pendingDraftsByObjectiveId.value[objId] = res.draft;
        settingsStore.triggerSyncToast('Черновик декомпозиции готов. Откройте цель и подтвердите маршрут', () => {}, false, { hideAction: true });
      } else {
        settingsStore.triggerSyncToast('Декомпозиция не вернула черновик', () => {}, false, { hideAction: true });
      }
    } catch (err: any) {
      console.error('[useObjectives] Decompose failed:', err);
      settingsStore.triggerSyncToast(`Ошибка декомпозиции: ${err?.message || err}`, () => {}, false, { hideAction: true });
    } finally {
      isDecomposing.value = false;
    }
  };

  const approveDraft = async (objectiveId?: string) => {
    const targetId = objectiveId || selectedObjId.value;
    if (!targetId || !window.api?.objectiveApproveDraft) return;
    const draft = pendingDraftsByObjectiveId.value[targetId];
    isApprovingDraft.value = true;
    try {
      const res = await window.api.objectiveApproveDraft({ objectiveId: targetId, draft });
      delete pendingDraftsByObjectiveId.value[targetId];
      const committed = res?.committed || {};
      settingsStore.triggerSyncToast(
        `Декомпозиция применена (${committed.outcomes ?? 0} outcomes, ${committed.tasks ?? 0} tasks)`,
        () => {},
        false,
        { hideAction: true }
      );
      await loadData();
      await loadRouteMap(targetId);
    } catch (err: any) {
      console.error('[useObjectives] Approve draft failed:', err);
      settingsStore.triggerSyncToast(`Ошибка утверждения: ${err?.message || err}`, () => {}, false, { hideAction: true });
    } finally {
      isApprovingDraft.value = false;
    }
  };

  const updateOutcomeValue = async (outcomeId: string, value: any) => {
    if (!window.api) return;
    const numValue = parseFloat(value);
    if (isNaN(numValue)) return;

    try {
      await window.api.objectiveUpdateOutcomeValue({
        outcomeId,
        currentValue: numValue
      });
      await loadData();
    } catch (e) {
      console.error("Outcome update failed:", e);
    }
  };

  const toggleRiskActive = (risk: any) => {
    risk.is_active = !risk.is_active;
    if (selectedObjId.value && selectedObj.value) {
      const totalCount = selectedObj.value.outcomes?.length || 1;
      const progressTotal = selectedObj.value.outcomes?.reduce((acc: number, o: any) => acc + o.progress, 0) || 0;
      const progressRatio = progressTotal / totalCount;

      const activeThreat = selectedObj.value.risks
        ?.filter((r: any) => r.is_active)
        ?.reduce((acc: number, r: any) => acc + (r.likelihood * r.impact), 0) || 0;

      selectedObj.value.confidence = Math.max(0, parseFloat(((1.0 - activeThreat) * progressRatio).toFixed(3)));
    }
  };

  return {
    uiStore, settingsStore, safeSlice, activeSection, objectives, decisions,
    graph, predictionNodes, coherenceHistory, currentRouteMap, excludedNodes,
    selectedObjId, isRollingBack, showRollbackDialog, rollbackResult,
    containerRef, draggingNodeId, hasDraftObjective, startDrag, onDragMove,
    stopDrag, getNodeCoords, entropyState, entropyColorClass, stabilityBadgeClass,
    entropyStatus, entropyError, coherenceStatus, coherenceError, predictionsStatus, predictionsError,
    toggleAutoApprove, showCreateForm, onObjectiveCreated, selectedObj,
    completedCount, avgProgress, systemHealthIndex, filterDecisionsForSelected,
    graphNodesScaled, graphLinksScaled, loadData, toggleNodeExclusion,
    approveRoute, modifyRoute, declineRoute, openRollbackDialog,
    closeRollbackDialog, confirmRollback, selectObjective, decomposeObjective,
    approveDraft, pendingDraftsByObjectiveId, isDecomposing, isApprovingDraft,
    updateOutcomeValue, toggleRiskActive
  };
}
