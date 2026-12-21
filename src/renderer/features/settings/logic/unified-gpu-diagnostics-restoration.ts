import { GRAPHICS_STORAGE_KEYS, cloneGraphicsConfig } from './graphics-presets';
import { getDiagnosticLockOwner, releaseDiagnosticExecutionLock } from './diagnostic-execution-lock';
import { getActiveBottleneckStage, getRegisteredBottleneckRawSampleListenerCount } from '../composables/useRenderBottleneckDiag';
import { getPendingReactorFrameWaiterCount } from '../../../components/reactor/modules/reactor-stage1-diagnostics-registry';
import { compareLightingSnapshotsForRestoration } from '../../../components/reactor/modules/reactor-lighting-diag-override';
import { acquireQualityWatcherSuppression, isQualityWatcherSuppressed } from '../../../components/reactor/useReactor3D';
import { cloneAdaptiveRuntimeState } from '../stores/settings.store';
import type {
  RawGraphicsStorageSnapshot, RestorationSettingsStorePort, RestorationUiStorePort,
  TransactionalRestorationContext, TransactionalRestorationOutcome,
  UnifiedDiagnosticItemStatus, UnifiedRestorationStepResult,
} from './unified-gpu-diagnostics.types';

export type {
  RestorationSettingsStorePort, RestorationUiStorePort,
  TransactionalRestorationContext, TransactionalRestorationOutcome,
};

export function captureRawGraphicsStorage(): RawGraphicsStorageSnapshot {
  try {
    if (typeof localStorage !== 'undefined') {
      return {
        presetV10: localStorage.getItem(GRAPHICS_STORAGE_KEYS.presetV10),
        configV10: localStorage.getItem(GRAPHICS_STORAGE_KEYS.configV10),
        userSelectedV10: localStorage.getItem(GRAPHICS_STORAGE_KEYS.userSelectedV10),
      };
    }
  } catch {}
  return { presetV10: null, configV10: null, userSelectedV10: null };
}

function restoreRawGraphicsStorage(raw: RawGraphicsStorageSnapshot): void {
  if (typeof localStorage === 'undefined') return;
  const applyKey = (key: string, val: string | null) => {
    const current = localStorage.getItem(key);
    if (val === null) {
      if (current !== null) localStorage.removeItem(key);
    } else if (current !== val) {
      localStorage.setItem(key, val);
    }
  };
  applyKey(GRAPHICS_STORAGE_KEYS.presetV10, raw.presetV10);
  applyKey(GRAPHICS_STORAGE_KEYS.configV10, raw.configV10);
  applyKey(GRAPHICS_STORAGE_KEYS.userSelectedV10, raw.userSelectedV10);
}

function verifyRawGraphicsStorageMatches(raw: RawGraphicsStorageSnapshot): boolean {
  if (typeof localStorage === 'undefined') return true;
  const current = captureRawGraphicsStorage();
  return (
    current.presetV10 === raw.presetV10 &&
    current.configV10 === raw.configV10 &&
    current.userSelectedV10 === raw.userSelectedV10
  );
}

const isSameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function executeTransactionalRestorationR1ToR8(
  ctx: TransactionalRestorationContext
): TransactionalRestorationOutcome {
  const { snapshot, capturePort, gpuBridge, settingsStore, uiStore, warnings } = ctx;
  const restorationSteps: UnifiedRestorationStepResult[] = [];
  const restorationErrors: string[] = [];
  let safetyOverrideReason: string | null = null;
  let confirmedEmergencyStop = false;

  const pushStep = (
    stepId: UnifiedRestorationStepResult['stepId'],
    titleRu: string,
    status: UnifiedDiagnosticItemStatus,
    detail: string,
    errs: string[] = []
  ) => {
    if (status === 'FAIL') {
      restorationErrors.push(...(errs.length > 0 ? errs : [`${stepId}: ${detail}`]));
    }
    restorationSteps.push({ stepId, titleRu, status, detail, errors: errs });
  };

  const lockOwner = ctx.lockOwner ?? 'unified-gpu-diag';
  const baselineListenerCount = snapshot?.baselineRawListenerCount ?? 0;
  const baselineSampleSubCount = snapshot?.baselineSampleSubscriberCount ?? 0;
  const baselineWaiterCount = snapshot?.baselinePendingFrameWaiterCount ?? 0;
  const modeToRestore =
    ctx.gpuTimingModeToRestore !== undefined
      ? ctx.gpuTimingModeToRestore
      : (snapshot?.initialGpuTimingMode ?? null);

  // R1 — Raw telemetry listener cleanup, sample subscriber check, and profiler timing mode restore
  try {
    const r1Errs: string[] = [];
    const rawCleanup = ctx.getActiveRawListenerCleanup();
    ctx.clearActiveRawListenerCleanup();
    rawCleanup?.();
    const currentListeners = getRegisteredBottleneckRawSampleListenerCount();
    if (currentListeners !== baselineListenerCount) r1Errs.push(`R1: Ожидалось ${baselineListenerCount} raw-слушателей, активно ${currentListeners}`);
    const hasSubCounter = typeof capturePort?.getDiagnosticFrameSampleSubscriberCount === 'function';
    const currentSampleSubs = hasSubCounter ? capturePort!.getDiagnosticFrameSampleSubscriberCount!() : baselineSampleSubCount;
    if (hasSubCounter && currentSampleSubs !== baselineSampleSubCount) r1Errs.push(`R1: Ожидалось ${baselineSampleSubCount} подписчиков сэмплов, активно ${currentSampleSubs}`);
    if (modeToRestore === 'frame' || modeToRestore === 'pass_diagnostic') gpuBridge?.setGpuTimingMode?.(modeToRestore);
    pushStep('R1', 'Отписка слушателей телеметрии и восстановление режима тайминга', r1Errs.length === 0 ? 'PASS' : 'FAIL',
      `Raw-слушатели: ${currentListeners}/${baselineListenerCount}; Подписчики сэмплов: ${currentSampleSubs}/${baselineSampleSubCount}`, r1Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R1', 'Отписка слушателей телеметрии и восстановление режима тайминга', 'FAIL', msg, [msg]);
  }

  // R2 — Stage 1 validation session cleanup
  try {
    const r2Errs: string[] = [];
    const activeToken = ctx.getActiveValidationSnapshot();
    ctx.clearActiveValidationSnapshot();
    if (capturePort && activeToken) {
      const res = capturePort.exitValidationSession(activeToken);
      if (!res.ok) r2Errs.push(...res.errors);
    }
    if (capturePort && capturePort.isValidationIsolationActive()) r2Errs.push('R2: Сессия изоляции Stage 1 осталась активной');
    const expectUnallocated = snapshot ? !snapshot.hadPreRunStage1ManualOverrides : true;
    if (capturePort && expectUnallocated && capturePort.isLazyIsolationHelperAllocated()) {
      r2Errs.push('R2: Ленивый Stage1IsolationHelper остался аллоцированным без пред-запусковых оверрайдов');
    }
    const r2Ok = r2Errs.length === 0;
    pushStep('R2', 'Восстановление Stage-1 освещения и камеры', r2Ok ? 'PASS' : 'FAIL',
      r2Ok ? 'Сессия изоляции закрыта и оверрайды восстановлены' : r2Errs.join('; '), r2Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R2', 'Восстановление Stage-1 освещения и камеры', 'FAIL', msg, [msg]);
  }

  // R3 — Clear transient diagnostic configuration, lighting override, and frozen energy state
  try {
    const r3Errs: string[] = [];
    if (capturePort) {
      capturePort.setTransientDiagnosticConfig(null);
      capturePort.setTransientLightingOverride?.(null);
      capturePort.setDiagnosticFrozenEnergyState?.(null);
      if (capturePort.getTransientDiagnosticConfig() !== null) r3Errs.push('R3: transientDiagnosticConfig !== null');
      if (typeof capturePort.getTransientLightingOverride === 'function' && capturePort.getTransientLightingOverride() !== null) {
        r3Errs.push('R3: transientLightingOverride !== null');
      }
      if (typeof capturePort.getDiagnosticFrozenEnergyState === 'function' && capturePort.getDiagnosticFrozenEnergyState() !== null) {
        r3Errs.push('R3: diagnosticFrozenEnergyState !== null');
      }
    }
    const cleared = r3Errs.length === 0;
    pushStep('R3', 'Очистка транзиентной конфигурации диагностики', cleared ? 'PASS' : 'FAIL',
      cleared ? 'transientDiagnosticConfig, lightingOverride, frozenEnergyState === null' : r3Errs.join('; '), r3Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R3', 'Очистка транзиентной конфигурации диагностики', 'FAIL', msg, [msg]);
  }

  // R4 — Restore Pinia and persisted graphics state (under watcher suppression)
  let releaseR4Suppression: (() => void) | null = null;
  try { releaseR4Suppression = capturePort ? capturePort.acquireQualityWatcherSuppression() : acquireQualityWatcherSuppression(); } catch {}
  try {
    const r4Errs: string[] = [];
    if (snapshot) {
      const genNow = settingsStore.getShowcaseEmergencyStopGeneration();
      const webglLostConfirmed = gpuBridge !== null && gpuBridge.getWebglState() !== 'available';
      confirmedEmergencyStop = genNow !== snapshot.showcaseEmergencyStopGenAtStart || webglLostConfirmed;
      if (snapshot.showcaseActive && confirmedEmergencyStop) {
        safetyOverrideReason = 'Режим Showcase был аварийно остановлен системой (потеря WebGL контекста или системный стоп) и не перезапускался.';
        warnings.push(safetyOverrideReason);
      }
      const restoreShowcaseActive = confirmedEmergencyStop ? false : snapshot.showcaseActive;
      settingsStore.restoreDiagnosticStateSnapshot({
        graphicsPreset: snapshot.graphicsPreset,
        graphicsConfig: cloneGraphicsConfig(snapshot.graphicsConfig),
        hasUserSelectedGraphicsPreset: snapshot.hasUserSelectedGraphicsPreset,
        graphicsQuality: snapshot.graphicsQuality,
        renderScale: snapshot.renderScale,
        adaptiveRuntimeState: cloneAdaptiveRuntimeState(snapshot.adaptiveRuntimeState),
        showcaseActive: restoreShowcaseActive,
        showcaseRemainingSec: restoreShowcaseActive ? snapshot.showcaseRemainingSec : 0,
        showcasePreviousTab: restoreShowcaseActive ? snapshot.showcasePreviousTab : null,
      });
      restoreRawGraphicsStorage(snapshot.rawGraphicsStorage);
      if (!verifyRawGraphicsStorageMatches(snapshot.rawGraphicsStorage)) r4Errs.push('R4: Значения localStorage для настроек графики не совпали с исходными');
      if (settingsStore.graphicsPreset !== snapshot.graphicsPreset || !isSameJson(settingsStore.graphicsConfig, snapshot.graphicsConfig) ||
        settingsStore.hasUserSelectedGraphicsPreset !== snapshot.hasUserSelectedGraphicsPreset ||
        settingsStore.graphicsQuality !== snapshot.graphicsQuality || settingsStore.renderScale !== snapshot.renderScale) {
        r4Errs.push('R4: Поля Pinia settingsStore не совпали со снапшотом');
      }
    }
    const r4Ok = r4Errs.length === 0;
    pushStep('R4', 'Восстановление состояния Pinia и исходных ключей localStorage', r4Ok ? 'PASS' : 'FAIL',
      r4Ok ? `Профиль: ${settingsStore.graphicsPreset}${confirmedEmergencyStop ? ' (аварийный стоп Showcase зафиксирован)' : ''}` : r4Errs.join('; '), r4Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R4', 'Восстановление состояния Pinia и исходных ключей localStorage', 'FAIL', msg, [msg]);
  } finally {
    try { releaseR4Suppression?.(); } catch {}
  }

  // R5 — Restore QualityManager (with independent watcher suppression)
  let releaseR5Suppression: (() => void) | null = null;
  const r5Errs: string[] = [];
  try { releaseR5Suppression = capturePort ? capturePort.acquireQualityWatcherSuppression() : acquireQualityWatcherSuppression(); } catch (supErr: any) {
    r5Errs.push(`R5: Ошибка захвата подавления вотчеров: ${String(supErr?.message || supErr)}`);
  }
  try {
    if (capturePort && snapshot) {
      const targetQmSnap = {
        ...snapshot.qualityManagerSnapshot,
        baseConfig: cloneGraphicsConfig(snapshot.qualityManagerSnapshot.baseConfig),
        adaptiveOverrides: { ...snapshot.qualityManagerSnapshot.adaptiveOverrides },
        transientDiagnosticConfig: null,
        showcaseOverrideActive: confirmedEmergencyStop ? false : snapshot.qualityManagerSnapshot.showcaseOverrideActive,
      };
      capturePort.restoreQualityManagerSnapshot(targetQmSnap);
      if (ctx.preRunLightingSnapshot && typeof capturePort.restoreLightingGroupSnapshot === 'function') {
        capturePort.restoreLightingGroupSnapshot(ctx.preRunLightingSnapshot);
      }
      settingsStore.updateAdaptiveRuntimeState(cloneAdaptiveRuntimeState(snapshot.adaptiveRuntimeState));
      const liveQm = capturePort.getQualityManagerSnapshot();
      const qmMatches =
        isSameJson(liveQm.baseConfig, targetQmSnap.baseConfig) &&
        liveQm.showcaseOverrideActive === targetQmSnap.showcaseOverrideActive &&
        liveQm.transientDiagnosticConfig === null &&
        liveQm.currentStep === targetQmSnap.currentStep &&
        isSameJson(liveQm.adaptiveOverrides, targetQmSnap.adaptiveOverrides) &&
        liveQm.lowFpsStreak === targetQmSnap.lowFpsStreak &&
        liveQm.highFpsStreak === targetQmSnap.highFpsStreak &&
        liveQm.activeReason === targetQmSnap.activeReason &&
        (targetQmSnap.remainingWarmupMs === 0 ? liveQm.remainingWarmupMs === 0 : liveQm.remainingWarmupMs > 0 && liveQm.remainingWarmupMs <= targetQmSnap.remainingWarmupMs + 50) &&
        (targetQmSnap.remainingCooldownMs === 0 ? liveQm.remainingCooldownMs === 0 : liveQm.remainingCooldownMs > 0 && liveQm.remainingCooldownMs <= targetQmSnap.remainingCooldownMs + 50);
      if (!qmMatches) r5Errs.push('R5: Живой QualityManagerStateSnapshot не совпал с восстановленным состоянием');
    }
    const r5Ok = r5Errs.length === 0;
    pushStep('R5', 'Атомарное восстановление QualityManagerStateSnapshot', r5Ok ? 'PASS' : 'FAIL',
      r5Ok ? 'QualityManager и таймеры адаптации восстановлены без сброса лестницы' : r5Errs.join('; '), r5Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    r5Errs.push(msg);
    pushStep('R5', 'Атомарное восстановление QualityManagerStateSnapshot', 'FAIL', msg, r5Errs);
  } finally {
    try { releaseR5Suppression?.(); } catch {}
  }

  // R6 — Restore UI activeTab and verify Bottleneck stage
  try {
    const r6Errs: string[] = [];
    if (snapshot && uiStore.activeTab !== snapshot.uiActiveTab) uiStore.activeTab = snapshot.uiActiveTab;
    const currentTab = uiStore.activeTab;
    const currentBottleneckStage = getActiveBottleneckStage();
    if (snapshot) {
      if (currentTab !== snapshot.uiActiveTab) r6Errs.push(`R6: Не удалось восстановить uiStore.activeTab (${snapshot.uiActiveTab} -> ${currentTab})`);
      if (currentBottleneckStage !== snapshot.activeBottleneckStage) r6Errs.push(`R6: Несанкционированное изменение стадии Bottleneck (${String(snapshot.activeBottleneckStage)} -> ${String(currentBottleneckStage)})`);
    }
    const r6Ok = r6Errs.length === 0;
    pushStep('R6', 'Восстановление вкладки UI и проверка стадии Bottleneck', r6Ok ? 'PASS' : 'FAIL',
      r6Ok ? `Вкладка: ${currentTab}, стадия: ${String(currentBottleneckStage)}` : r6Errs.join('; '), r6Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R6', 'Восстановление вкладки UI и проверка стадии Bottleneck', 'FAIL', msg, [msg]);
  }

  // R7 — Independent resource releases
  const r7Errs: string[] = [];
  try { const fn = ctx.getReleaseShowcasePauseToken(); ctx.clearReleaseShowcasePauseToken(); fn?.(); } catch (e: any) { r7Errs.push(`R7 (Showcase pause token): ${String(e?.message || e)}`); }
  try { const fn = ctx.getReleaseValidationGate(); ctx.clearReleaseValidationGate(); fn?.(); } catch (e: any) { r7Errs.push(`R7 (Validation render gate): ${String(e?.message || e)}`); }
  try { const fn = ctx.getReleaseEcoOverride(); ctx.clearReleaseEcoOverride(); fn?.(); } catch (e: any) { r7Errs.push(`R7 (Eco diagnostic override): ${String(e?.message || e)}`); }
  try { const fn = ctx.getActiveRawListenerCleanup(); ctx.clearActiveRawListenerCleanup(); fn?.(); } catch (e: any) { r7Errs.push(`R7 (Raw listener cleanup): ${String(e?.message || e)}`); }
  const lockOwnerBeforeRelease = getDiagnosticLockOwner();
  if (lockOwnerBeforeRelease !== lockOwner) r7Errs.push(`R7: Ожидался владелец блокировки ${lockOwner}, фактически ${String(lockOwnerBeforeRelease)}`);
  try { releaseDiagnosticExecutionLock(lockOwner); } catch (e: any) { r7Errs.push(`R7 (Execution lock): ${String(e?.message || e)}`); }
  if (capturePort && capturePort.isValidationRenderGateActive()) r7Errs.push('R7: Рендер-шлюз валидации остался активным');
  if (getDiagnosticLockOwner() !== null) r7Errs.push(`R7: Блокировка выполнения не освобождена (владелец: ${String(getDiagnosticLockOwner())})`);
  if (snapshot && settingsStore.isShowcasePaused !== snapshot.isShowcasePaused) r7Errs.push('R7: Состояние паузы Showcase не вернулось к исходному');
  if (snapshot && ctx.ecoStore.isDiagnosticEcoOverrideActive !== snapshot.ecoOverrideActiveAtStart) r7Errs.push('R7: Диагностический override Eco-режима не освобождён');
  pushStep('R7', 'Независимое освобождение токенов паузы, Eco-override, рендер-шлюза, слушателей и блокировки',
    r7Errs.length === 0 ? 'PASS' : 'FAIL', r7Errs.length === 0 ? 'Все 5 диагностических ресурсов освобождены идемпотентно' : r7Errs.join('; '), r7Errs);

  // R8 — Full post-restoration integrity audit
  try {
    const r8Errs: string[] = [];
    if (getDiagnosticLockOwner() !== null) r8Errs.push('R8: Diagnostic lock не свободен');
    if (capturePort && capturePort.isValidationRenderGateActive()) r8Errs.push('R8: Render gate активен');
    if (capturePort && capturePort.isValidationIsolationActive()) r8Errs.push('R8: Stage 1 isolation активна');
    if (capturePort && snapshot && !snapshot.hadPreRunStage1ManualOverrides && capturePort.isLazyIsolationHelperAllocated()) r8Errs.push('R8: Lazy isolation helper остался аллоцирован');
    if (capturePort && capturePort.getTransientDiagnosticConfig() !== null) r8Errs.push('R8: transientDiagnosticConfig !== null');
    if (capturePort && typeof capturePort.getTransientLightingOverride === 'function' && capturePort.getTransientLightingOverride() !== null) r8Errs.push('R8: transientLightingOverride !== null');
    if (capturePort && typeof capturePort.getDiagnosticFrozenEnergyState === 'function' && capturePort.getDiagnosticFrozenEnergyState() !== null) r8Errs.push('R8: diagnosticFrozenEnergyState !== null');
    if (capturePort && ctx.preRunLightingSnapshot && typeof capturePort.getLightingGroupSnapshot === 'function') {
      const liveLightingSnapshot = capturePort.getLightingGroupSnapshot();
      if (!liveLightingSnapshot) {
        r8Errs.push('R8: Не удалось получить текущий снимок групп освещения для финального аудита');
      } else {
        const cmp = compareLightingSnapshotsForRestoration(ctx.preRunLightingSnapshot, liveLightingSnapshot);
        if (!cmp.ok) r8Errs.push(...cmp.errors.map((e) => `R8: ${e}`));
      }
    }
    if (capturePort ? capturePort.isQualityWatcherSuppressed() : isQualityWatcherSuppressed()) r8Errs.push('R8: Подавление вотчеров качества осталось активным');
    if (getRegisteredBottleneckRawSampleListenerCount() !== baselineListenerCount) r8Errs.push('R8: Счётчик raw-слушателей не равен базовому');
    if (typeof capturePort?.getDiagnosticFrameSampleSubscriberCount === 'function' && capturePort.getDiagnosticFrameSampleSubscriberCount() !== baselineSampleSubCount) r8Errs.push('R8: Счётчик подписчиков сэмплов не равен базовому');
    if (getPendingReactorFrameWaiterCount() !== baselineWaiterCount) r8Errs.push('R8: Счётчик ожиданий кадров не равен базовому');
    if (modeToRestore === 'frame' || modeToRestore === 'pass_diagnostic') {
      const liveProfilerSnap = gpuBridge?.getRuntimeProfilerSnapshot?.() ?? null;
      if (liveProfilerSnap && liveProfilerSnap.gpuTimingMode !== modeToRestore) r8Errs.push(`R8: gpuTimingMode не восстановлен (ожидался ${modeToRestore}, получен ${liveProfilerSnap.gpuTimingMode})`);
    }
    if (snapshot) {
      if (settingsStore.graphicsPreset !== snapshot.graphicsPreset || !isSameJson(settingsStore.graphicsConfig, snapshot.graphicsConfig) ||
        settingsStore.hasUserSelectedGraphicsPreset !== snapshot.hasUserSelectedGraphicsPreset ||
        settingsStore.graphicsQuality !== snapshot.graphicsQuality || settingsStore.renderScale !== snapshot.renderScale) {
        r8Errs.push('R8: Настройки графики в settingsStore не совпадают со снапшотом');
      }
      if (!isSameJson(settingsStore.adaptiveRuntimeState, snapshot.adaptiveRuntimeState)) r8Errs.push('R8: adaptiveRuntimeState не совпадает со снапшотом');
      if (!verifyRawGraphicsStorageMatches(snapshot.rawGraphicsStorage)) r8Errs.push('R8: Сырые значения localStorage не совпадают со снапшотом');
      const expectedShowcaseActive = confirmedEmergencyStop ? false : snapshot.showcaseActive;
      const expectedShowcaseRem = expectedShowcaseActive ? snapshot.showcaseRemainingSec : 0;
      if (settingsStore.showcaseActive !== expectedShowcaseActive || settingsStore.showcaseRemainingSec !== expectedShowcaseRem || settingsStore.isShowcasePaused !== snapshot.isShowcasePaused) {
        r8Errs.push('R8: Состояние Showcase не прошло финальный аудит');
      }
      if (uiStore.activeTab !== snapshot.uiActiveTab || getActiveBottleneckStage() !== snapshot.activeBottleneckStage) r8Errs.push('R8: Обнаружена мутация activeTab или Bottleneck stage');
      if (ctx.ecoStore.isDiagnosticEcoOverrideActive !== snapshot.ecoOverrideActiveAtStart) r8Errs.push('R8: Диагностический override Eco-режима остался активным');
      if (capturePort) {
        const liveQm = capturePort.getQualityManagerSnapshot();
        const expectedShowcaseOverride = confirmedEmergencyStop ? false : snapshot.qualityManagerSnapshot.showcaseOverrideActive;
        if (!isSameJson(liveQm.baseConfig, snapshot.qualityManagerSnapshot.baseConfig) || liveQm.showcaseOverrideActive !== expectedShowcaseOverride ||
          liveQm.transientDiagnosticConfig !== null || liveQm.currentStep !== snapshot.qualityManagerSnapshot.currentStep ||
          !isSameJson(liveQm.adaptiveOverrides, snapshot.qualityManagerSnapshot.adaptiveOverrides)) {
          r8Errs.push('R8: QualityManager snapshot не прошёл финальный аудит');
        }
      }
    }
    const r8Ok = r8Errs.length === 0;
    pushStep('R8', 'Финальный аудит целостности состояния и отсутствия утечек', r8Ok ? 'PASS' : 'FAIL',
      r8Ok ? 'Все инварианты восстановления подтверждены' : r8Errs.join('; '), r8Errs);
  } catch (e: any) {
    const msg = String(e?.message || e);
    pushStep('R8', 'Финальный аудит целостности состояния и отсутствия утечек', 'FAIL', msg, [msg]);
  }

  const restorationStatus: 'PASS' | 'FAIL' = restorationSteps.every((s) => s.status === 'PASS') ? 'PASS' : 'FAIL';
  return { restorationSteps, restorationErrors, restorationStatus, safetyOverrideReason };
}
