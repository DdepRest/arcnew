import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPinia, defineStore, setActivePinia } from 'pinia';
import { createApp, readonly, ref } from 'vue';
import { useTerminalStore } from '../stores/terminal.store';
import { setupErrorHandlers } from './error-handler';
import { persistencePlugin } from './plugins';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    }
  };
}

async function flushMicrotasks(turns = 3) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('bootstrap logging & persistence guards', () => {
  let origLog: typeof console.log;
  let origWarn: typeof console.warn;
  let origError: typeof console.error;
  let origInfo: typeof console.info;

  beforeEach(() => {
    origLog = console.log;
    origWarn = console.warn;
    origError = console.error;
    origInfo = console.info;
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    console.info = origInfo;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defers terminalStore.addLog out of synchronous console interceptors and blocks re-entrancy', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const terminalStore = useTerminalStore(pinia);

    const devToolsSpy = vi.fn();
    console.warn = devToolsSpy;

    const addLogSpy = vi.spyOn(terminalStore, 'addLog').mockImplementation(() => {
      // Simulate a Vue/Pinia warning emitted while mutating terminal state
      console.warn('re-entrant warning');
    });

    setupErrorHandlers(pinia);
    console.warn('primary warning');

    // Original console runs synchronously; reactive store mutation does NOT
    expect(devToolsSpy).toHaveBeenCalledWith('primary warning');
    expect(addLogSpy).not.toHaveBeenCalled();

    await flushMicrotasks();

    // Only the primary warning is recorded; re-entrant warning is forwarded to DevTools but not re-queued
    expect(addLogSpy).toHaveBeenCalledTimes(1);
    expect(addLogSpy).toHaveBeenCalledWith('WARN', 'primary warning');
    expect(devToolsSpy).toHaveBeenCalledWith('re-entrant warning');
  });

  it('bounds burst pending terminal logs to 100 entries', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const terminalStore = useTerminalStore(pinia);
    console.info = vi.fn();

    const addLogSpy = vi.spyOn(terminalStore, 'addLog').mockImplementation(() => {});

    setupErrorHandlers(pinia);
    for (let i = 0; i < 150; i++) {
      console.info(`burst-${i}`);
    }

    expect(addLogSpy).not.toHaveBeenCalled();
    await flushMicrotasks();

    expect(addLogSpy).toHaveBeenCalledTimes(100);
    expect(addLogSpy.mock.calls[0]).toEqual(['INFO', 'burst-50']);
    expect(addLogSpy.mock.calls[99]).toEqual(['INFO', 'burst-149']);
  });

  it('defers useSysLogs reactive mutations and deduplicates consecutive warnings', async () => {
    vi.resetModules();
    const devToolsWarn = vi.fn();
    console.warn = devToolsWarn;

    const { initSysLogs, useSysLogs } = await import('../composables/useSysLogs');
    initSysLogs();

    const { systemLogs } = useSysLogs();
    const initialLen = systemLogs.value.length;

    console.warn('dup warning');
    console.warn('dup warning');
    console.warn('other warning');

    // Must not mutate reactive ref synchronously inside console.warn
    expect(systemLogs.value.length).toBe(initialLen);
    expect(devToolsWarn).toHaveBeenCalledTimes(2);

    await flushMicrotasks();

    expect(systemLogs.value.length).toBe(initialLen + 2);
    expect(systemLogs.value[systemLogs.value.length - 2]).toContain('dup warning (x2)');
    expect(systemLogs.value[systemLogs.value.length - 1]).toContain('other warning');
  });

  it('strips readonly appliedDisableVsync when rehydrating and persisting settings store', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.fn();
    console.warn = warnSpy;

    localStorage.setItem(
      'arc_state_settings',
      JSON.stringify({
        disableVsync: true,
        appliedDisableVsync: true
      })
    );

    const app = createApp({});
    const pinia = createPinia();
    pinia.use(persistencePlugin);
    app.use(pinia);
    setActivePinia(pinia);

    const useMockSettingsStore = defineStore('settings', () => {
      const disableVsync = ref(false);
      const appliedDisableVsyncInternal = ref(false);
      const appliedDisableVsync = readonly(appliedDisableVsyncInternal);
      return { disableVsync, appliedDisableVsync };
    });

    const errorSpy = vi.fn();
    console.error = errorSpy;
    const store = useMockSettingsStore(pinia);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(store.disableVsync).toBe(true);
    expect(store.appliedDisableVsync).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();

    store.disableVsync = false;
    await flushMicrotasks();
    vi.advanceTimersByTime(600);

    const persisted = JSON.parse(localStorage.getItem('arc_state_settings') || '{}');
    expect(persisted.disableVsync).toBe(false);
    expect('appliedDisableVsync' in persisted).toBe(false);
  });
});
