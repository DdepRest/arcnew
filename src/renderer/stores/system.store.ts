import { defineStore } from 'pinia';
import { watch } from 'vue';
import { useEcoStore, type EcoState } from './eco.store';
import { usePerformanceStore } from './performance.store';
import type { PerformancePolicy } from '../features/modules/types/performance.types';
import {
  createPendingCapabilitySnapshot,
  normalizeModulesCapabilityResponse,
  type ModulesCapabilitySnapshot,
  type ModulesStatusRequestOptions
} from '../../shared/config/modules-capability.registry';

export interface LocalModelLatencyMetrics {
  ttftMs: number | null;
  tokensPerSec: number | null;
  avgDurationMs: number | null;
  lastRequestDurationMs: number | null;
  totalRequests: number;
}

export interface SystemMetrics {
  cpuLoad: number | null;
  memoryUsage: number | null;
  temperature: number | null;
  networkRx?: number | null;
  networkTx?: number | null;
  uptime: number | null;
  memoryUsedMb?: number | null;
  memoryTotalMb?: number | null;
  vramUsedMb?: number | null;
  vramTotalMb?: number | null;
  cpuTemperature?: number | null;
  gpuTemperature?: number | null;
  gpuLoad?: number | null;
  modelLatency?: LocalModelLatencyMetrics;
}

export interface TelemetrySchedule {
  paused: boolean;
  intervalMs: number;
  cadenceLabel: string;
}

export function resolveTelemetrySchedule(
  ecoState: EcoState,
  isThrottled: boolean,
  policy: Pick<PerformancePolicy, 'telemetryMode' | 'pollingMode'>
): TelemetrySchedule {
  if (isThrottled || ecoState === 'hidden') {
    return { paused: true, intervalMs: 0, cadenceLabel: 'PAUSED' };
  }
  if (policy.telemetryMode === 'EVENT_DRIVEN' || policy.pollingMode === 'MINIMAL') {
    return { paused: false, intervalMs: 60000, cadenceLabel: 'EVENT_DRIVEN (60s fallback)' };
  }
  if (policy.telemetryMode === 'THROTTLED_02HZ' || ecoState === 'idle') {
    return { paused: false, intervalMs: 25000, cadenceLabel: 'THROTTLED_02HZ (25s)' };
  }
  return { paused: false, intervalMs: 10000, cadenceLabel: 'STREAMING_1HZ (10s)' };
}

function normalizeFiniteMetric(
  value: unknown,
  options?: { positiveOnly?: boolean }
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (options?.positiveOnly && value <= 0) return null;
  return value;
}

export function normalizeFetchedSystemMetrics(
  fetched: unknown,
  currentModelLatency?: LocalModelLatencyMetrics
): SystemMetrics {
  const raw = fetched && typeof fetched === 'object' ? (fetched as Record<string, unknown>) : {};
  const cpuTemp = normalizeFiniteMetric(raw.cpuTemperature);
  const temp = normalizeFiniteMetric(raw.temperature) ?? cpuTemp;
  return {
    cpuLoad: normalizeFiniteMetric(raw.cpuLoad),
    memoryUsage: normalizeFiniteMetric(raw.memoryUsage),
    temperature: temp,
    networkRx: normalizeFiniteMetric(raw.networkRx),
    networkTx: normalizeFiniteMetric(raw.networkTx),
    uptime: normalizeFiniteMetric(raw.uptime),
    memoryUsedMb: normalizeFiniteMetric(raw.memoryUsedMb),
    memoryTotalMb: normalizeFiniteMetric(raw.memoryTotalMb, { positiveOnly: true }),
    vramUsedMb: normalizeFiniteMetric(raw.vramUsedMb),
    vramTotalMb: normalizeFiniteMetric(raw.vramTotalMb, { positiveOnly: true }),
    cpuTemperature: cpuTemp ?? temp,
    gpuTemperature: normalizeFiniteMetric(raw.gpuTemperature),
    gpuLoad: normalizeFiniteMetric(raw.gpuLoad),
    modelLatency: currentModelLatency,
  };
}

export interface SystemInfo {
  os: string;
  distro: string;
  arch: string;
  cpu: string;
  cores: number;
  memory: number;
  usedMemory: number;
  osRelease?: string;
  nodeVersion?: string;
  chromeVersion?: string;
  electronVersion?: string;
}

interface TelemetryRuntime {
  pollTimeout: ReturnType<typeof setTimeout> | null;
  pollingActive: boolean;
  lifecycleEpoch: number;
  timerToken: number;
  lastMetricsPollAt: number;
  inFlightPollPromise: Promise<void> | null;
  inFlightInitPromise: Promise<void> | null;
  inFlightInitEpoch: number | null;
  activeModulesPromise: Promise<ModulesCapabilitySnapshot> | null;
  activeModulesIsManual: boolean;
  queuedManualModulesPromise: Promise<ModulesCapabilitySnapshot> | null;
  activeModulesCount: number;
  stopWatchers: Array<() => void>;
}

const telemetryRuntimes = new WeakMap<object, TelemetryRuntime>();

function getTelemetryRuntime(store: object): TelemetryRuntime {
  let runtime = telemetryRuntimes.get(store);
  if (!runtime) {
    runtime = {
      pollTimeout: null,
      pollingActive: false,
      lifecycleEpoch: 0,
      timerToken: 0,
      lastMetricsPollAt: 0,
      inFlightPollPromise: null,
      inFlightInitPromise: null,
      inFlightInitEpoch: null,
      activeModulesPromise: null,
      activeModulesIsManual: false,
      queuedManualModulesPromise: null,
      activeModulesCount: 0,
      stopWatchers: []
    };
    telemetryRuntimes.set(store, runtime);
  }
  return runtime;
}

function hasWindowApi(): boolean {
  return typeof window !== 'undefined' && Boolean(window.api);
}

function clearPollTimer(runtime: TelemetryRuntime) {
  if (runtime.pollTimeout !== null) {
    clearTimeout(runtime.pollTimeout);
    runtime.pollTimeout = null;
  }
  runtime.timerToken += 1;
}

type SystemStoreInstance = ReturnType<typeof useSystemStore>;

function scheduleNextPoll(store: SystemStoreInstance, runtime: TelemetryRuntime) {
  clearPollTimer(runtime);

  if (!hasWindowApi()) {
    return;
  }

  const ecoStore = useEcoStore();
  const perfStore = usePerformanceStore();
  const schedule = resolveTelemetrySchedule(
    ecoStore.currentEcoState,
    ecoStore.isThrottled,
    perfStore.policy
  );
  store.effectiveTelemetryCadence = schedule.cadenceLabel;

  if (!runtime.pollingActive || schedule.paused || runtime.inFlightPollPromise) {
    return;
  }

  const now = Date.now();
  const delayMs =
    runtime.lastMetricsPollAt === 0
      ? 0
      : Math.max(0, schedule.intervalMs - Math.max(0, now - runtime.lastMetricsPollAt));

  const firedEpoch = runtime.lifecycleEpoch;
  const firedToken = runtime.timerToken;

  runtime.pollTimeout = setTimeout(() => {
    if (
      !runtime.pollingActive ||
      firedEpoch !== runtime.lifecycleEpoch ||
      firedToken !== runtime.timerToken
    ) {
      return;
    }
    runtime.pollTimeout = null;
    void executeMetricsPoll(store, runtime, { swallowErrors: true });
  }, delayMs);
}

function executeMetricsPoll(
  store: SystemStoreInstance,
  runtime: TelemetryRuntime,
  options: { swallowErrors: boolean }
): Promise<void> {
  if (!hasWindowApi()) {
    return Promise.resolve();
  }
  if (runtime.inFlightPollPromise) {
    return runtime.inFlightPollPromise;
  }

  runtime.lastMetricsPollAt = Date.now();

  const currentPromise = (async () => {
    try {
      const fetched = await window.api.getSystemMetrics();
      store.metrics = normalizeFetchedSystemMetrics(fetched, store.metrics.modelLatency);
      await store.refreshModulesStatus();
    } catch (err) {
      if (options.swallowErrors) {
        console.warn('[SystemStore] Scheduled telemetry poll failed:', err);
      } else {
        throw err;
      }
    }
  })().finally(() => {
    if (runtime.inFlightPollPromise === currentPromise) {
      runtime.inFlightPollPromise = null;
    }
    if (runtime.pollingActive && runtime.inFlightPollPromise === null) {
      scheduleNextPoll(store, runtime);
    }
  });

  runtime.inFlightPollPromise = currentPromise;
  return currentPromise;
}

async function runSingleModulesIpc(
  store: SystemStoreInstance,
  isManual: boolean
): Promise<ModulesCapabilitySnapshot> {
  try {
    if (!hasWindowApi() || !window.api.getModulesStatus) {
      const browserSnap = createPendingCapabilitySnapshot(
        'IPC Electron недоступен в текущем окружении',
        'unknown',
        null
      );
      store.applyModulesSnapshot(browserSnap);
      return browserSnap;
    }
    const raw = await window.api.getModulesStatus(isManual ? { refresh: true } : undefined);
    const normalized = normalizeModulesCapabilityResponse(raw);
    if (normalized) {
      store.applyModulesSnapshot(normalized);
      return normalized;
    }
    const invalidSnap = createPendingCapabilitySnapshot(
      'Получен некорректный формат снимка модулей',
      'unknown',
      null
    );
    store.applyModulesSnapshot(invalidSnap);
    store.modulesError = 'Некорректный формат ответа system:modules';
    return invalidSnap;
  } catch (err: any) {
    const errMsg = err?.message || 'Не удалось получить статус модулей';
    const fallback = createPendingCapabilitySnapshot(errMsg, 'unknown', null);
    store.capabilitiesSnapshot = fallback;
    store.modulesStatus = { ...fallback.legacyStatusMap };
    store.modulesError = errMsg;
    return fallback;
  }
}

export const useSystemStore = defineStore('system', {
  state: () => ({
    metrics: {
      cpuLoad: null,
      memoryUsage: null,
      temperature: null,
      cpuTemperature: null,
      gpuTemperature: null,
      gpuLoad: null,
      uptime: null,
      memoryUsedMb: null,
      memoryTotalMb: null,
      vramUsedMb: null,
      vramTotalMb: null,
      networkRx: null,
      networkTx: null,
      modelLatency: {
        ttftMs: null,
        tokensPerSec: null,
        avgDurationMs: null,
        lastRequestDurationMs: null,
        totalRequests: 0
      }
    } as SystemMetrics,
    latencyHistory: [] as Array<{ ttftMs: number; tokensPerSec: number; durationMs: number }>,
    info: null as SystemInfo | null,
    capabilitiesSnapshot: createPendingCapabilitySnapshot('Ожидание проверки подсистем', 'checking', null) as ModulesCapabilitySnapshot,
    modulesStatus: {} as Record<string, string>,
    modulesLoading: false,
    modulesRefreshing: false,
    modulesError: null as string | null,
    isReady: false,
    effectiveTelemetryCadence: '10s'
  }),
  actions: {
    recordModelInference(ttftMs: number, totalTokens: number, durationMs: number) {
      const validTtft = Math.max(10, Math.round(ttftMs));
      const validDuration = Math.max(10, Math.round(durationMs));
      const durationSec = validDuration / 1000;
      const tokSec = durationSec > 0 ? Math.round((totalTokens / durationSec) * 10) / 10 : 0;

      this.latencyHistory = [
        ...this.latencyHistory.slice(-19),
        { ttftMs: validTtft, tokensPerSec: tokSec, durationMs: validDuration }
      ];

      const len = this.latencyHistory.length;
      const avgTTFT = Math.round(this.latencyHistory.reduce((a, b) => a + b.ttftMs, 0) / len);
      const avgDuration = Math.round(this.latencyHistory.reduce((a, b) => a + b.durationMs, 0) / len);
      const avgTokSec = Math.round((this.latencyHistory.reduce((a, b) => a + b.tokensPerSec, 0) / len) * 10) / 10;

      this.metrics.modelLatency = {
        ttftMs: avgTTFT,
        tokensPerSec: avgTokSec,
        avgDurationMs: avgDuration,
        lastRequestDurationMs: validDuration,
        totalRequests: (this.metrics.modelLatency?.totalRequests || 0) + 1
      };
    },
    applyModulesSnapshot(snapshot: ModulesCapabilitySnapshot) {
      this.capabilitiesSnapshot = snapshot;
      this.modulesStatus = { ...snapshot.legacyStatusMap };
      this.modulesError = null;
    },
    applyValidatedSystemInfo(rawInfo: any) {
      if (
        rawInfo &&
        typeof rawInfo === 'object' &&
        typeof rawInfo.os === 'string' &&
        typeof rawInfo.arch === 'string' &&
        typeof rawInfo.cores === 'number' &&
        typeof rawInfo.memory === 'number'
      ) {
        this.info = {
          ...rawInfo,
          distro: typeof rawInfo.distro === 'string' ? rawInfo.distro : '',
          cpu: typeof rawInfo.cpu === 'string' ? rawInfo.cpu : '',
          usedMemory:
            typeof rawInfo.usedMemory === 'number' && Number.isFinite(rawInfo.usedMemory)
              ? rawInfo.usedMemory
              : 0
        };
      } else {
        this.info = null;
      }
    },
    refreshModulesStatus(options?: ModulesStatusRequestOptions): Promise<ModulesCapabilitySnapshot> {
      const runtime = getTelemetryRuntime(this);
      const isManual = Boolean(options?.refresh);

      if (runtime.queuedManualModulesPromise) {
        return runtime.queuedManualModulesPromise;
      }

      if (runtime.activeModulesPromise) {
        if (!isManual || runtime.activeModulesIsManual) {
          return runtime.activeModulesPromise;
        }

        // Manual refresh arrived while a background probe is active: wait for it to finish
        // and then execute exactly one forced refresh without overlapping IPC calls.
        const waitFor = runtime.activeModulesPromise;
        runtime.activeModulesCount += 1;
        this.modulesLoading = true;
        this.modulesRefreshing = true;

        const queued = (async () => {
          await waitFor.catch(() => {});
          const nextPromise = runSingleModulesIpc(this, true);
          runtime.activeModulesPromise = nextPromise;
          runtime.activeModulesIsManual = true;
          runtime.queuedManualModulesPromise = null;
          try {
            return await nextPromise;
          } finally {
            if (runtime.activeModulesPromise === nextPromise) {
              runtime.activeModulesPromise = null;
              runtime.activeModulesIsManual = false;
            }
          }
        })().finally(() => {
          if (runtime.queuedManualModulesPromise === queued) {
            runtime.queuedManualModulesPromise = null;
          }
          runtime.activeModulesCount = Math.max(0, runtime.activeModulesCount - 1);
          this.modulesLoading = runtime.activeModulesCount > 0;
          this.modulesRefreshing = false;
        });

        runtime.queuedManualModulesPromise = queued;
        return queued;
      }

      runtime.activeModulesCount += 1;
      this.modulesLoading = true;
      if (isManual) this.modulesRefreshing = true;

      const wrapped = runSingleModulesIpc(this, isManual).finally(() => {
        if (runtime.activeModulesPromise === wrapped) {
          runtime.activeModulesPromise = null;
          runtime.activeModulesIsManual = false;
        }
        runtime.activeModulesCount = Math.max(0, runtime.activeModulesCount - 1);
        this.modulesLoading = runtime.activeModulesCount > 0;
        if (isManual && !runtime.queuedManualModulesPromise) {
          this.modulesRefreshing = false;
        }
      });

      runtime.activeModulesPromise = wrapped;
      runtime.activeModulesIsManual = isManual;
      return wrapped;
    },
    async initialize(): Promise<void> {
      if (!hasWindowApi()) return;

      const runtime = getTelemetryRuntime(this);

      if (this.isReady) {
        if (!runtime.pollingActive) {
          this.startPolling();
        }
        return;
      }

      const myEpoch = runtime.lifecycleEpoch;

      if (runtime.inFlightInitPromise && runtime.inFlightInitEpoch === myEpoch) {
        return runtime.inFlightInitPromise;
      }

      const previousInit = runtime.inFlightInitPromise;
      runtime.inFlightInitEpoch = myEpoch;

      const initPromise = (async () => {
        if (previousInit) {
          await previousInit.catch(() => {});
        }
        if (runtime.lifecycleEpoch !== myEpoch) return;
        if (this.isReady) {
          if (!runtime.pollingActive) this.startPolling();
          return;
        }

        const rawInfo = await window.api.getSystemInfo();
        if (runtime.lifecycleEpoch !== myEpoch) return;
        this.applyValidatedSystemInfo(rawInfo);

        await this.fetchMetricsNow();
        if (runtime.lifecycleEpoch !== myEpoch) return;

        runtime.lastMetricsPollAt = Date.now();
        this.startPolling();
        this.isReady = true;
      })().finally(() => {
        if (runtime.inFlightInitPromise === initPromise) {
          runtime.inFlightInitPromise = null;
          runtime.inFlightInitEpoch = null;
        }
      });

      runtime.inFlightInitPromise = initPromise;
      return initPromise;
    },
    fetchMetricsNow(): Promise<void> {
      return executeMetricsPoll(this, getTelemetryRuntime(this), { swallowErrors: false });
    },
    startPolling() {
      if (!hasWindowApi()) return;

      const runtime = getTelemetryRuntime(this);
      if (runtime.pollingActive) {
        scheduleNextPoll(this, runtime);
        return;
      }

      runtime.pollingActive = true;

      const ecoStore = useEcoStore();
      const perfStore = usePerformanceStore();
      const stopWatch = watch(
        [
          () => ecoStore.isThrottled,
          () => ecoStore.currentEcoState,
          () => perfStore.policy.telemetryMode,
          () => perfStore.policy.pollingMode
        ],
        () => {
          if (!runtime.pollingActive) return;
          scheduleNextPoll(this, runtime);
        }
      );
      runtime.stopWatchers.push(stopWatch);

      scheduleNextPoll(this, runtime);
    },
    stopPolling() {
      const runtime = getTelemetryRuntime(this);
      runtime.lifecycleEpoch += 1;
      runtime.pollingActive = false;
      clearPollTimer(runtime);
      for (const stop of runtime.stopWatchers) {
        stop();
      }
      runtime.stopWatchers = [];
    }
  }
});
