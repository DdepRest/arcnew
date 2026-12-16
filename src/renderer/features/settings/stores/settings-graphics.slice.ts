import { ref, computed, watch, readonly } from 'vue';
import type { TabName } from '../../../../shared/types/ui';
import {
  normalizePerfConfig,
  serializePerfConfig,
  type PerfTargetFps,
} from '../../../../shared/config/perf-config';
import { useUIStore } from '../../../stores/ui.store';
import { isTransientGraphicsLockOwner } from '../logic/diagnostic-execution-lock';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_STORAGE_KEYS,
  cloneGraphicsConfig,
  isPresetModified,
  loadAndMigrateGraphicsStorage,
  presetToLegacyQuality,
  legacyQualityToPreset,
  resolveValidGraphicsPreset,
  type GraphicsPreset,
  type GraphicsConfig
} from '../logic/graphics-presets';

export type LegacyGraphicsQuality = 'Low' | 'Medium' | 'High';
export type GraphicsRenderScale = 0.75 | 0.85 | 0.95 | 1.0 | 1.15 | 1.25;

export interface AdaptiveRuntimeState {
  degradationStep: number;
  effectiveRenderScale: number;
  effectiveMsaaSamples: number;
  effectiveFxaaEnabled: boolean;
  capabilitiesReady: boolean;
  maxMsaaSamples: number | null;
  supportedMsaaTiers: number[] | null;
  maxAnisotropy: number | null;
  maxTextureSize: number | null;
  supportsHalfFloatColorBuffer: boolean | null;
  gpuFrameTimeMs: number | null;
  gpuTimerSupported: boolean;
  gpuName: string;
  isSoftwareGl: boolean;
  activeReason: string | null;
  bottleneckClass?: 'gpu-bound' | 'cpu-bound' | 'mixed' | 'unknown';
  headroomConfirmed?: boolean;
  displayRefreshStatus?: 'known' | 'unknown';
  displayRefreshHz?: number | null;
  displayRefreshSource?: 'electron_display' | 'native_platform' | 'unknown';
  observedRafHz?: number | null;
  effectiveTargetFps?: number | null;
  intentionalThrottleReason?:
    | 'none' | 'hidden' | 'diagnostic' | 'policy_override'
    | 'high_compute_load' | 'game_mode' | 'eco_idle' | 'background_policy' | 'user_target_fps_sub60';
  gpuTimeMs?: number | null;
  gpuSampleValid?: boolean;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  frameIntervalP95Ms?: number | null;
  frameIntervalP99Ms?: number | null;
  estimatedResourceMemoryBytes?: number | null;
}

export interface DiagnosticStoreRestorationPayload {
  graphicsPreset: GraphicsPreset;
  graphicsConfig: GraphicsConfig;
  hasUserSelectedGraphicsPreset: boolean;
  graphicsQuality: LegacyGraphicsQuality;
  renderScale: GraphicsRenderScale;
  adaptiveRuntimeState: AdaptiveRuntimeState;
  showcaseActive: boolean;
  showcaseRemainingSec: number;
  showcasePreviousTab: TabName | null;
}

export function cloneAdaptiveRuntimeState(state: AdaptiveRuntimeState): AdaptiveRuntimeState {
  return {
    ...state,
    supportedMsaaTiers: Array.isArray(state.supportedMsaaTiers) ? [...state.supportedMsaaTiers] : null,
  };
}

export type TriggerSyncToastFn = (
  label: string,
  undoFn: () => void,
  isCritical?: boolean,
  options?: {
    variant?: 'synced' | 'error' | 'warn';
    actionLabel?: string;
    hideAction?: boolean;
    badgeLabel?: string;
  }
) => void;

export function createSettingsGraphicsSlice(triggerSyncToast: TriggerSyncToastFn) {
  const graphicsQuality = ref<LegacyGraphicsQuality>('Medium');
  const autoAdjustGraphics = ref(true);
  const showFpsOverlay = ref(false);
  const fpsGraphInterval = ref<1 | 2 | 5>(1);
  const logFpsToConsole = ref(false);
  const targetFps = ref<PerfTargetFps>('auto');
  const disableVsync = ref(false);
  const appliedDisableVsyncInternal = ref(false);
  const appliedDisableVsync = readonly(appliedDisableVsyncInternal);
  const vsyncRestartRequired = computed(() => disableVsync.value !== appliedDisableVsyncInternal.value);
  const renderScale = ref<GraphicsRenderScale>(1.0);

  const initialGfx = loadAndMigrateGraphicsStorage();
  const graphicsPreset = ref<GraphicsPreset>(initialGfx.preset);
  const graphicsConfig = ref<GraphicsConfig>(initialGfx.config);
  const hasUserSelectedGraphicsPreset = ref<boolean>(initialGfx.userSelected);
  const isGraphicsModified = computed<boolean>(() =>
    isPresetModified(graphicsPreset.value, graphicsConfig.value)
  );

  graphicsQuality.value = presetToLegacyQuality(initialGfx.preset, initialGfx.config);
  renderScale.value = initialGfx.config.renderScale;

  const showcaseActive = ref(false);
  const showcaseRemainingSec = ref(0);
  const showcasePreviousTab = ref<TabName | null>(null);
  const isShowcasePaused = ref(false);
  let showcaseTimerId: ReturnType<typeof setInterval> | null = null;
  const activeShowcasePauseTokens = new Set<symbol>();
  let showcaseEmergencyStopGeneration = 0;

  const adaptiveRuntimeState = ref<AdaptiveRuntimeState>({
    degradationStep: 0,
    effectiveRenderScale: initialGfx.config.renderScale,
    effectiveMsaaSamples: initialGfx.config.msaaSamples,
    effectiveFxaaEnabled: initialGfx.config.fxaaEnabled,
    capabilitiesReady: false,
    maxMsaaSamples: null,
    supportedMsaaTiers: null,
    maxAnisotropy: null,
    maxTextureSize: null,
    supportsHalfFloatColorBuffer: null,
    gpuFrameTimeMs: null,
    gpuTimerSupported: false,
    gpuName: 'Определение GPU...',
    isSoftwareGl: false,
    activeReason: null,
    bottleneckClass: 'unknown',
    headroomConfirmed: false,
    displayRefreshStatus: 'unknown',
    displayRefreshHz: null,
    displayRefreshSource: 'unknown',
    observedRafHz: null,
    effectiveTargetFps: null,
    intentionalThrottleReason: 'none',
    gpuTimeMs: null,
    gpuSampleValid: false,
    cpuUpdateMs: null,
    cpuSubmitMs: null,
    frameIntervalP95Ms: null,
    frameIntervalP99Ms: null,
    estimatedResourceMemoryBytes: null,
  });

  let isSyncingGraphics = false;

  const persistGraphicsConfig = () => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GRAPHICS_STORAGE_KEYS.presetV10, graphicsPreset.value);
        localStorage.setItem(GRAPHICS_STORAGE_KEYS.configV10, JSON.stringify(graphicsConfig.value));
        localStorage.setItem(GRAPHICS_STORAGE_KEYS.userSelectedV10, String(hasUserSelectedGraphicsPreset.value));
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  function applyGraphicsPreset(preset: GraphicsPreset, options?: { markUserSelected?: boolean }) {
    if (isTransientGraphicsLockOwner()) return;
    const safePreset = resolveValidGraphicsPreset(preset);
    isSyncingGraphics = true;
    graphicsPreset.value = safePreset;
    graphicsConfig.value = cloneGraphicsConfig(GRAPHICS_PRESETS[safePreset]);
    if (options?.markUserSelected !== false) {
      hasUserSelectedGraphicsPreset.value = true;
    }
    graphicsQuality.value = presetToLegacyQuality(safePreset, graphicsConfig.value);
    renderScale.value = graphicsConfig.value.renderScale;
    persistGraphicsConfig();
    isSyncingGraphics = false;
  }

  function resetGraphicsPresetToDefault() {
    if (isTransientGraphicsLockOwner()) return;
    applyGraphicsPreset(graphicsPreset.value);
  }

  function updateGraphicsParam<K extends keyof GraphicsConfig>(key: K, value: GraphicsConfig[K]) {
    if (isTransientGraphicsLockOwner()) return;
    isSyncingGraphics = true;
    const baseCfg = graphicsConfig.value && typeof graphicsConfig.value === 'object'
      ? graphicsConfig.value
      : cloneGraphicsConfig(GRAPHICS_PRESETS[resolveValidGraphicsPreset(graphicsPreset.value)]);
    graphicsConfig.value = { ...baseCfg, [key]: value };
    hasUserSelectedGraphicsPreset.value = true;
    graphicsQuality.value = presetToLegacyQuality(graphicsPreset.value, graphicsConfig.value);
    if (key === 'renderScale') {
      renderScale.value = value as GraphicsRenderScale;
    }
    persistGraphicsConfig();
    isSyncingGraphics = false;
  }

  function updateAdaptiveRuntimeState(patch: Partial<AdaptiveRuntimeState>) {
    adaptiveRuntimeState.value = { ...adaptiveRuntimeState.value, ...patch };
  }

  function clearShowcaseTimer() {
    if (showcaseTimerId !== null) {
      clearInterval(showcaseTimerId);
      showcaseTimerId = null;
    }
  }

  function acquireShowcasePauseToken(): () => void {
    const token = Symbol('showcase-pause');
    activeShowcasePauseTokens.add(token);
    isShowcasePaused.value = activeShowcasePauseTokens.size > 0;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeShowcasePauseTokens.delete(token);
      isShowcasePaused.value = activeShowcasePauseTokens.size > 0;
    };
  }

  function getShowcaseEmergencyStopGeneration(): number {
    return showcaseEmergencyStopGeneration;
  }

  function startShowcaseInterval() {
    showcaseTimerId = setInterval(() => {
      if (!showcaseActive.value) { clearShowcaseTimer(); return; }
      if (activeShowcasePauseTokens.size > 0) return;
      if (showcaseRemainingSec.value > 1) {
        showcaseRemainingSec.value -= 1;
      } else {
        requestShowcaseStop({ restorePreviousTab: true });
      }
    }, 1000);
  }

  function requestShowcaseStart(fromTab?: TabName) {
    if (isTransientGraphicsLockOwner() || showcaseActive.value) return;
    showcasePreviousTab.value = fromTab ?? null;
    showcaseRemainingSec.value = 120;
    showcaseActive.value = true;
    clearShowcaseTimer();
    startShowcaseInterval();
  }

  function requestShowcaseStop(options?: { forceSystemStop?: boolean; restorePreviousTab?: boolean }): boolean {
    if (isTransientGraphicsLockOwner() && !options?.forceSystemStop) return false;
    clearShowcaseTimer();
    if (options?.forceSystemStop) {
      showcaseEmergencyStopGeneration += 1;
      showcaseActive.value = false;
      showcaseRemainingSec.value = 0;
      showcasePreviousTab.value = null;
      return true;
    }
    const prevTab = showcasePreviousTab.value;
    showcaseActive.value = false;
    showcaseRemainingSec.value = 0;
    showcasePreviousTab.value = null;
    if (options?.restorePreviousTab && prevTab) {
      try {
        useUIStore().activeTab = prevTab;
      } catch {
        // Ignore if UI store is unavailable
      }
    }
    return true;
  }

  function restoreDiagnosticStateSnapshot(payload: DiagnosticStoreRestorationPayload): void {
    isSyncingGraphics = true;
    try {
      graphicsPreset.value = payload.graphicsPreset;
      graphicsConfig.value = cloneGraphicsConfig(payload.graphicsConfig);
      hasUserSelectedGraphicsPreset.value = Boolean(payload.hasUserSelectedGraphicsPreset);
      graphicsQuality.value = payload.graphicsQuality;
      renderScale.value = payload.renderScale;
      adaptiveRuntimeState.value = cloneAdaptiveRuntimeState(payload.adaptiveRuntimeState);
      showcaseActive.value = Boolean(payload.showcaseActive);
      showcaseRemainingSec.value = payload.showcaseActive ? Math.max(0, Number(payload.showcaseRemainingSec || 0)) : 0;
      showcasePreviousTab.value = payload.showcaseActive ? payload.showcasePreviousTab : null;
      if (!showcaseActive.value) {
        clearShowcaseTimer();
      } else if (showcaseTimerId === null) {
        startShowcaseInterval();
      }
    } finally {
      isSyncingGraphics = false;
    }
  }

  function rollbackIfTransientLocked<T>(target: { value: T }, previous: T): boolean {
    if (!isTransientGraphicsLockOwner()) return false;
    isSyncingGraphics = true;
    try { target.value = previous; } finally { isSyncingGraphics = false; }
    return true;
  }

  watch(graphicsQuality, (newVal, oldVal) => {
    if (isSyncingGraphics || newVal === oldVal || rollbackIfTransientLocked(graphicsQuality, oldVal)) return;
    if (newVal !== presetToLegacyQuality(graphicsPreset.value, graphicsConfig.value)) {
      applyGraphicsPreset(legacyQualityToPreset(newVal));
    }
    triggerSyncToast(`Качество графики: ${graphicsPreset.value}`, () => { graphicsQuality.value = oldVal; });
  }, { flush: 'sync' });

  watch(renderScale, (newScale, oldScale) => {
    if (isSyncingGraphics || (newScale !== oldScale && rollbackIfTransientLocked(renderScale, oldScale))) return;
    if (isTransientGraphicsLockOwner()) return;
    if (graphicsConfig.value.renderScale !== newScale) updateGraphicsParam('renderScale', newScale);
  }, { flush: 'sync' });

  let isHydratingPerfConfig = false;
  let hasUserModifiedPerfConfig = false;

  watch(
    [targetFps, disableVsync],
    () => {
      if (isHydratingPerfConfig) return;
      hasUserModifiedPerfConfig = true;
      const api = typeof window !== 'undefined' ? (window as any).api : null;
      if (api && typeof api.savePerfConfig === 'function') {
        api.savePerfConfig(serializePerfConfig({ targetFps: targetFps.value, disableVsync: disableVsync.value }))
          .catch((e: any) => console.error('[Store] Failed to save performance config:', e));
      }
    },
    { flush: 'sync' }
  );

  if (typeof window !== 'undefined' && (window as any).api && typeof (window as any).api.loadPerfConfig === 'function') {
    (window as any).api.loadPerfConfig().then((config: any) => {
      if (!config) return;
      const normalized = normalizePerfConfig(config);
      appliedDisableVsyncInternal.value =
        typeof config.appliedDisableVsync === 'boolean'
          ? config.appliedDisableVsync
          : normalized.config.disableVsync;
      if (!hasUserModifiedPerfConfig) {
        isHydratingPerfConfig = true;
        try {
          targetFps.value = normalized.config.targetFps;
          disableVsync.value = normalized.config.disableVsync;
        } finally {
          isHydratingPerfConfig = false;
        }
      }
    }).catch((e: any) => console.error('[Store] Failed to load initial performance config:', e));
  }

  return {
    graphicsQuality,
    autoAdjustGraphics,
    showFpsOverlay,
    fpsGraphInterval,
    logFpsToConsole,
    targetFps,
    disableVsync,
    appliedDisableVsync,
    vsyncRestartRequired,
    renderScale,
    graphicsPreset,
    graphicsConfig,
    hasUserSelectedGraphicsPreset,
    isGraphicsModified,
    applyGraphicsPreset,
    resetGraphicsPresetToDefault,
    updateGraphicsParam,
    showcaseActive,
    showcaseRemainingSec,
    showcasePreviousTab,
    isShowcasePaused,
    acquireShowcasePauseToken,
    getShowcaseEmergencyStopGeneration,
    adaptiveRuntimeState,
    updateAdaptiveRuntimeState,
    requestShowcaseStart,
    requestShowcaseStop,
    restoreDiagnosticStateSnapshot,
  };
}
