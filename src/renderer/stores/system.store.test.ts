import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { useSystemStore } from './system.store';
import { useEcoStore } from './eco.store';
import { usePerformanceStore } from './performance.store';
import {
  buildModulesCapabilitySnapshot,
  createBaselineCapabilities
} from '../../shared/config/modules-capability.registry';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSystemInfo() {
  return {
    os: 'win32',
    distro: 'Windows 11',
    arch: 'x64',
    cpu: 'Test CPU',
    cores: 8,
    memory: 32,
    usedMemory: 12
  };
}

function makeMetrics(cpuLoad = 25) {
  return {
    cpuLoad,
    memoryUsage: 50,
    temperature: 55,
    cpuTemperature: 55,
    gpuTemperature: 60,
    gpuLoad: 30,
    uptime: 1000,
    memoryUsedMb: 16384,
    memoryTotalMb: 32768,
    vramUsedMb: 2048,
    vramTotalMb: 8192,
    networkRx: 10,
    networkTx: 5
  };
}

function makeModulesSnapshot(checkedAt = '2026-12-21T09:00:00.000Z') {
  const caps = createBaselineCapabilities('unknown', 'ok', checkedAt).map((c) =>
    c.lifecycleState === 'implemented'
      ? { ...c, availability: 'available' as const, health: 'ready' as const, reason: 'OK' }
      : c
  );
  return buildModulesCapabilitySnapshot(caps, checkedAt);
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

describe('useSystemStore — ARC-121 single-shot telemetry scheduler', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;

  let windowListeners: Map<string, Set<EventListener>>;
  let docListeners: Map<string, Set<EventListener>>;
  let focusChangedHandler: ((focused: boolean) => void) | null;
  let docHasFocus: boolean;
  let docVisibilityState: DocumentVisibilityState;
  let getSystemInfoMock: ReturnType<typeof vi.fn>;
  let getSystemMetricsMock: ReturnType<typeof vi.fn>;
  let getModulesStatusMock: ReturnType<typeof vi.fn>;
  let setIntervalSpy: ReturnType<typeof vi.spyOn>;

  function dispatchWindowEvent(type: string) {
    const listeners = windowListeners.get(type);
    if (!listeners) return;
    for (const fn of listeners) {
      fn({ type } as Event);
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T09:00:00.000Z'));
    setActivePinia(createPinia());

    windowListeners = new Map();
    docListeners = new Map();
    focusChangedHandler = null;
    docHasFocus = true;
    docVisibilityState = 'visible';

    getSystemInfoMock = vi.fn().mockResolvedValue(makeSystemInfo());
    getSystemMetricsMock = vi.fn().mockResolvedValue(makeMetrics());
    getModulesStatusMock = vi.fn().mockResolvedValue(makeModulesSnapshot());

    (globalThis as any).window = {
      addEventListener: (type: string, fn: EventListener) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        windowListeners.get(type)?.delete(fn);
      },
      api: {
        getSystemInfo: getSystemInfoMock,
        getSystemMetrics: getSystemMetricsMock,
        getModulesStatus: getModulesStatusMock,
        onFocusChanged: (cb: (focused: boolean) => void) => {
          focusChangedHandler = cb;
          return () => {
            if (focusChangedHandler === cb) focusChangedHandler = null;
          };
        }
      }
    };

    (globalThis as any).document = {
      get visibilityState() {
        return docVisibilityState;
      },
      hasFocus: () => docHasFocus,
      addEventListener: (type: string, fn: EventListener) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      }
    };

    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      return setTimeout(() => cb(Date.now()), 0) as unknown as number;
    };

    setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  });

  afterEach(() => {
    try {
      useSystemStore().stopPolling();
    } catch {}
    try {
      useEcoStore().destroyListeners();
    } catch {}
    setIntervalSpy.mockRestore();
    vi.useRealTimers();

    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as any).document;
    } else {
      (globalThis as any).document = originalDocument;
    }
    if (originalRaf === undefined) {
      delete (globalThis as any).requestAnimationFrame;
    } else {
      (globalThis as any).requestAnimationFrame = originalRaf;
    }
  });

  it('1 & 2. initializes with 1x info/metrics/modules call, uses zero setInterval, and has no 1s background wakeup', async () => {
    const store = useSystemStore();
    await store.initialize();

    expect(store.isReady).toBe(true);
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    expect(store.effectiveTelemetryCadence).toBe('STREAMING_1HZ (10s)');

    await vi.advanceTimersByTimeAsync(1000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(8999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('3. preserves Active (10s) and Idle (25s) effective intervals and cadence labels', async () => {
    const store = useSystemStore();
    const ecoStore = useEcoStore();
    await store.initialize();

    ecoStore.setEcoState('idle', 'test-idle');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('THROTTLED_02HZ (25s)');
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(24999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    ecoStore.setEcoState('active', 'test-active');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('STREAMING_1HZ (10s)');

    await vi.advanceTimersByTimeAsync(9999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('4. preserves 60s fallback interval for both GAME_MODE and BATTERY_SAVER', async () => {
    const store = useSystemStore();
    const perfStore = usePerformanceStore();
    await store.initialize();

    perfStore.setOverride('GAME_MODE');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('EVENT_DRIVEN (60s fallback)');
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(59999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    perfStore.setOverride('BATTERY_SAVER');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('EVENT_DRIVEN (60s fallback)');
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(59999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('5a. completely stops telemetry timer when ecoState is hidden (0 timers, 0 IPC for 120s)', async () => {
    const store = useSystemStore();
    const ecoStore = useEcoStore();
    await store.initialize();
    expect(vi.getTimerCount()).toBe(1);

    ecoStore.setEcoState('hidden', 'test-hidden');
    await nextTick();

    expect(store.effectiveTelemetryCadence).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);
  });

  it('5b. pauses and resumes on real blur/focus and IPC onFocusChanged using Eco Store baselineTimerCount', async () => {
    const ecoStore = useEcoStore();
    ecoStore.initActivityListeners();
    const baselineTimerCount = vi.getTimerCount();
    expect(baselineTimerCount).toBeGreaterThanOrEqual(1); // eco.store idleTimer

    const store = useSystemStore();
    await store.initialize();
    expect(vi.getTimerCount()).toBe(baselineTimerCount + 1);

    // Real window blur with document.hasFocus() === false
    docHasFocus = false;
    dispatchWindowEvent('blur');
    await nextTick();

    expect(ecoStore.isWindowFocused).toBe(false);
    expect(ecoStore.isThrottled).toBe(true);
    expect(store.effectiveTelemetryCadence).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(baselineTimerCount);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);

    // Real window focus resumes polling immediately because >10s elapsed
    docHasFocus = true;
    dispatchWindowEvent('focus');
    await flushMicrotasks();

    expect(ecoStore.isWindowFocused).toBe(true);
    expect(ecoStore.isThrottled).toBe(false);
    expect(store.effectiveTelemetryCadence).toBe('STREAMING_1HZ (10s)');
    await vi.advanceTimersByTimeAsync(0);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(baselineTimerCount + 1);

    // Real IPC onFocusChanged(false) -> pauses back to baselineTimerCount
    docHasFocus = false;
    focusChangedHandler?.(false);
    await nextTick();

    expect(ecoStore.isWindowFocused).toBe(false);
    expect(store.effectiveTelemetryCadence).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(baselineTimerCount);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    // IPC onFocusChanged(true) resumes polling
    docHasFocus = true;
    focusChangedHandler?.(true);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(0);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(baselineTimerCount + 1);
  });

  it('6. waits only remaining delay after short pause and polls immediately after long pause', async () => {
    const store = useSystemStore();
    const ecoStore = useEcoStore();
    await store.initialize();

    await vi.advanceTimersByTimeAsync(3000);
    ecoStore.setEcoState('hidden', 'short-pause');
    await nextTick();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(2000); // total elapsed = 5000ms (< 10000ms)
    ecoStore.setEcoState('active', 'resume-short');
    await nextTick();

    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    // Long pause >= intervalMs
    ecoStore.setEcoState('hidden', 'long-pause');
    await nextTick();
    await vi.advanceTimersByTimeAsync(15000);
    ecoStore.setEcoState('active', 'resume-long');
    await nextTick();

    await vi.advanceTimersByTimeAsync(0);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(9999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(4);
  });

  it('7. anchors first poll to completion of initialize() and periodic polls to request start (no drift)', async () => {
    const initMetrics = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(initMetrics.promise);

    const store = useSystemStore();
    const initPromise = store.initialize();
    await flushMicrotasks();

    // Initial load takes 2500ms
    await vi.advanceTimersByTimeAsync(2500);
    initMetrics.resolve(makeMetrics(10));
    await initPromise;

    // First periodic poll waits a full 10000ms AFTER init completion
    await vi.advanceTimersByTimeAsync(9999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);

    const periodicMetrics = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(periodicMetrics.promise);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    // Periodic IPC takes 800ms -> next poll starts 9200ms later (no drift)
    await vi.advanceTimersByTimeAsync(800);
    periodicMetrics.resolve(makeMetrics(20));
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(9199);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('8. Active -> GAME_MODE during in-flight IPC does not stall telemetry and reschedules to 60s', async () => {
    const store = useSystemStore();
    const perfStore = usePerformanceStore();
    await store.initialize();

    const pending = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(pending.promise);

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    // Switch policy mid-flight after 2000ms
    await vi.advanceTimersByTimeAsync(2000);
    perfStore.setOverride('GAME_MODE');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('EVENT_DRIVEN (60s fallback)');

    pending.resolve(makeMetrics(40));
    await flushMicrotasks();

    // Must schedule remaining 58000ms instead of stopping
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(57999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('9. GAME_MODE -> Active during in-flight IPC does not stall telemetry and reschedules to 10s', async () => {
    const store = useSystemStore();
    const perfStore = usePerformanceStore();
    perfStore.setOverride('GAME_MODE');
    await store.initialize();

    const pending = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(pending.promise);

    await vi.advanceTimersByTimeAsync(60000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    // Switch back to Active mid-flight after 2000ms
    await vi.advanceTimersByTimeAsync(2000);
    perfStore.resetToAuto();
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('STREAMING_1HZ (10s)');

    pending.resolve(makeMetrics(45));
    await flushMicrotasks();

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(7999);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('10a. hidden during in-flight IPC leaves telemetry PAUSED with 0 timers after resolve', async () => {
    const store = useSystemStore();
    const ecoStore = useEcoStore();
    await store.initialize();

    const pending = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(pending.promise);

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    ecoStore.setEcoState('hidden', 'mid-flight-hidden');
    await nextTick();
    expect(store.effectiveTelemetryCadence).toBe('PAUSED');

    pending.resolve(makeMetrics(33));
    await flushMicrotasks();

    expect(store.effectiveTelemetryCadence).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
  });

  it('10b. real blur during in-flight IPC leaves timer count at Eco Store baselineTimerCount with 0 IPC for 120s', async () => {
    const ecoStore = useEcoStore();
    ecoStore.initActivityListeners();
    const baselineTimerCount = vi.getTimerCount();

    const store = useSystemStore();
    await store.initialize();
    expect(vi.getTimerCount()).toBe(baselineTimerCount + 1);

    const pending = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(pending.promise);

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    docHasFocus = false;
    dispatchWindowEvent('blur');
    await nextTick();

    pending.resolve(makeMetrics(35));
    await flushMicrotasks();

    expect(ecoStore.isWindowFocused).toBe(false);
    expect(store.effectiveTelemetryCadence).toBe('PAUSED');
    expect(vi.getTimerCount()).toBe(baselineTimerCount);

    await vi.advanceTimersByTimeAsync(120000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
  });

  it('11. remount after stopPolling() when isReady === true restarts scheduler without refetching systemInfo', async () => {
    const store = useSystemStore();
    await store.initialize();
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Repeated initialize() while active is a no-op
    await store.initialize();
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Unmount stops scheduler while keeping isReady = true
    store.stopPolling();
    expect(vi.getTimerCount()).toBe(0);

    // Remount calls initialize() -> restores scheduler only
    await store.initialize();
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);
  });

  it('12. stopPolling() during incomplete initialize() prevents scheduler startup and leaves isReady false', async () => {
    const infoDef = createDeferred<ReturnType<typeof makeSystemInfo>>();
    getSystemInfoMock.mockReturnValueOnce(infoDef.promise);

    const store = useSystemStore();
    const initPromise = store.initialize();
    await flushMicrotasks();

    store.stopPolling();

    infoDef.resolve(makeSystemInfo());
    await initPromise;
    await flushMicrotasks();

    expect(store.isReady).toBe(false);
    expect(getSystemMetricsMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    // Subsequent reactive updates must not resurrect polling
    usePerformanceStore().setOverride('GAME_MODE');
    await nextTick();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('13. stopPolling() -> re-initialize() before stale IPC resolves runs exactly one new init and one scheduler', async () => {
    const staleInfo = createDeferred<ReturnType<typeof makeSystemInfo>>();
    const freshInfo = createDeferred<ReturnType<typeof makeSystemInfo>>();
    getSystemInfoMock
      .mockReturnValueOnce(staleInfo.promise)
      .mockReturnValueOnce(freshInfo.promise);

    const store = useSystemStore();
    const init1 = store.initialize();
    await flushMicrotasks();
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);

    store.stopPolling();
    const init2 = store.initialize();
    const init2Dup = store.initialize(); // same new epoch -> deduplicated
    await flushMicrotasks();

    // Must not overlap with stale IPC
    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);

    // Resolve stale IPC; stale session must exit, new session starts cleanly
    staleInfo.resolve(makeSystemInfo());
    await init1;
    await flushMicrotasks();

    expect(getSystemInfoMock).toHaveBeenCalledTimes(2);
    expect(store.isReady).toBe(false);

    freshInfo.resolve(makeSystemInfo());
    await Promise.all([init2, init2Dup]);
    await flushMicrotasks();

    expect(store.isReady).toBe(true);
    expect(getSystemInfoMock).toHaveBeenCalledTimes(2);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('14 & 15. deduplicates concurrent initialize(), idempotent startPolling(), and prevents overlapping getSystemMetrics()', async () => {
    const store = useSystemStore();
    const metricsDef = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(metricsDef.promise);

    const a = store.initialize();
    const b = store.initialize();
    await flushMicrotasks();

    expect(getSystemInfoMock).toHaveBeenCalledTimes(1);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);

    // Calling fetchMetricsNow() while metrics IPC is pending reuses the active call
    const manual = store.fetchMetricsNow();
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(1);

    metricsDef.resolve(makeMetrics(52));
    await Promise.all([a, b, manual]);

    store.startPolling();
    store.startPolling();
    expect(vi.getTimerCount()).toBe(1);
  });

  it('16. coordinates concurrent refreshModulesStatus() calls with maxConcurrent === 1 and queued manual refresh', async () => {
    const store = useSystemStore();

    let activeCount = 0;
    let maxConcurrent = 0;
    const callArgs: Array<unknown> = [];
    const deferreds: Array<Deferred<ReturnType<typeof makeModulesSnapshot>>> = [];

    getModulesStatusMock.mockImplementation((arg: unknown) => {
      callArgs.push(arg);
      activeCount += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCount);
      const d = createDeferred<ReturnType<typeof makeModulesSnapshot>>();
      deferreds.push(d);
      return d.promise.finally(() => {
        activeCount -= 1;
      });
    });

    // Background + background deduplicate (Pinia wraps returned Promises, so assert IPC count & shared result)
    const bg1 = store.refreshModulesStatus();
    const bg2 = store.refreshModulesStatus();
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);

    // Manual while background is in flight queues strictly AFTER background completes
    const m1 = store.refreshModulesStatus({ refresh: true });
    const m2 = store.refreshModulesStatus({ refresh: true });
    expect(store.modulesRefreshing).toBe(true);
    expect(getModulesStatusMock).toHaveBeenCalledTimes(1);

    // Finish background -> triggers exactly one { refresh: true }
    deferreds[0].resolve(makeModulesSnapshot('2026-12-21T09:00:01.000Z'));
    const [bg1Res, bg2Res] = await Promise.all([bg1, bg2]);
    expect(bg2Res).toEqual(bg1Res);
    expect(bg1Res.checkedAt).toBe('2026-12-21T09:00:01.000Z');
    await flushMicrotasks();

    expect(getModulesStatusMock).toHaveBeenCalledTimes(2);
    expect(callArgs).toEqual([undefined, { refresh: true }]);
    expect(maxConcurrent).toBe(1);

    // Background arriving while manual is running deduplicates with manual
    const bgDuringManual = store.refreshModulesStatus();
    expect(getModulesStatusMock).toHaveBeenCalledTimes(2);

    deferreds[1].resolve(makeModulesSnapshot('2026-12-21T09:00:02.000Z'));
    const [m1Res, m2Res, bgRes] = await Promise.all([m1, m2, bgDuringManual]);

    expect(m2Res).toEqual(m1Res);
    expect(bgRes).toEqual(m1Res);
    expect(bgRes.checkedAt).toBe('2026-12-21T09:00:02.000Z');
    expect(store.modulesRefreshing).toBe(false);
    expect(store.modulesLoading).toBe(false);
    expect(maxConcurrent).toBe(1);
  });

  it('17. stopPolling() -> startPolling() during in-flight IPC cleanly resumes schedule after old IPC resolves', async () => {
    const store = useSystemStore();
    await store.initialize();

    const pending = createDeferred<ReturnType<typeof makeMetrics>>();
    getSystemMetricsMock.mockReturnValueOnce(pending.promise);

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(2);

    store.stopPolling();
    store.startPolling();
    expect(vi.getTimerCount()).toBe(0); // waits for active in-flight IPC

    pending.resolve(makeMetrics(60));
    await flushMicrotasks();

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
  });

  it('18. handles missing window.api, IPC error resilience, and backward clock jump safely', async () => {
    const store = useSystemStore();
    delete (globalThis as any).window.api;
    await store.initialize();
    store.startPolling();
    expect(vi.getTimerCount()).toBe(0);
    expect(store.isReady).toBe(false);

    // Restore API and test IPC error resilience + backward clock jump
    (globalThis as any).window.api = {
      getSystemInfo: getSystemInfoMock,
      getSystemMetrics: getSystemMetricsMock,
      getModulesStatus: getModulesStatusMock
    };

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.initialize();

    getSystemMetricsMock.mockRejectedValueOnce(new Error('transient ipc failure'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1); // scheduler stays alive

    // Backward clock jump must not stall longer than 10000ms
    vi.setSystemTime(new Date('2026-12-21T08:00:00.000Z'));
    usePerformanceStore().setOverride('BATTERY_SAVER');
    await nextTick();
    usePerformanceStore().resetToAuto();
    await nextTick();

    await vi.advanceTimersByTimeAsync(10000);
    expect(getSystemMetricsMock).toHaveBeenCalledTimes(3);
    warnSpy.mockRestore();
  });
});
