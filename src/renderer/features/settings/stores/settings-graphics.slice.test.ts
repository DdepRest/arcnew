import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSettingsGraphicsSlice } from './settings-graphics.slice';

describe('settings-graphics.slice (ARC-097 perf-config hydration & VSync restart flag)', () => {
  const originalWindow = (globalThis as any).window;

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  it('tracks appliedDisableVsync vs disableVsync and prevents async hydration from overwriting early user edits', async () => {
    let resolveLoad!: (payload: any) => void;
    const loadPerfConfig = vi.fn(
      () => new Promise((resolve) => { resolveLoad = resolve; })
    );
    const savePerfConfig = vi.fn(() => Promise.resolve({ success: true }));

    (globalThis as any).window = {
      api: {
        loadPerfConfig,
        savePerfConfig,
      },
    };

    const slice = createSettingsGraphicsSlice(() => {});
    expect(slice.vsyncRestartRequired.value).toBe(false);

    // User modifies targetFps and disableVsync BEFORE async loadPerfConfig resolves
    slice.targetFps.value = 'unlimited';
    slice.disableVsync.value = true;

    expect(savePerfConfig).toHaveBeenCalledWith({
      schemaVersion: 2,
      targetFps: 'unlimited',
      disableVsync: true,
    });
    expect(slice.vsyncRestartRequired.value).toBe(true);

    // Now delayed hydration resolves with old startup values
    resolveLoad({
      schemaVersion: 2,
      targetFps: '60',
      disableVsync: false,
      appliedDisableVsync: false,
    });
    await Promise.resolve();
    await Promise.resolve();

    // User's edits must NOT be clobbered by stale hydration
    expect(slice.targetFps.value).toBe('unlimited');
    expect(slice.disableVsync.value).toBe(true);
    expect(slice.appliedDisableVsync.value).toBe(false);
    expect(slice.vsyncRestartRequired.value).toBe(true);
  });

  it('hydrates v2 config cleanly without triggering redundant savePerfConfig calls', async () => {
    const loadPerfConfig = vi.fn(() =>
      Promise.resolve({
        schemaVersion: 2,
        targetFps: 'unlimited',
        disableVsync: true,
        appliedDisableVsync: true,
      })
    );
    const savePerfConfig = vi.fn(() => Promise.resolve({ success: true }));

    (globalThis as any).window = {
      api: {
        loadPerfConfig,
        savePerfConfig,
      },
    };

    const slice = createSettingsGraphicsSlice(() => {});
    await Promise.resolve();
    await Promise.resolve();

    expect(slice.targetFps.value).toBe('unlimited');
    expect(slice.disableVsync.value).toBe(true);
    expect(slice.appliedDisableVsync.value).toBe(true);
    expect(slice.vsyncRestartRequired.value).toBe(false);
    expect(savePerfConfig).not.toHaveBeenCalled();

    // Toggling disableVsync back to false sets vsyncRestartRequired = true
    slice.disableVsync.value = false;
    expect(slice.vsyncRestartRequired.value).toBe(true);
    expect(savePerfConfig).toHaveBeenCalledTimes(1);
    expect(savePerfConfig).toHaveBeenCalledWith({
      schemaVersion: 2,
      targetFps: 'unlimited',
      disableVsync: false,
    });
  });
});

import { setActivePinia, createPinia } from 'pinia';
import {
  tryAcquireDiagnosticExecutionLock,
  releaseDiagnosticExecutionLock,
  isTransientGraphicsLockOwner,
} from '../logic/diagnostic-execution-lock';
import { GRAPHICS_PRESETS, cloneGraphicsConfig } from '../logic/graphics-presets';
import { useSettingsStore } from './settings.store';

describe('settings-graphics.slice & Pinia store (ARC-100 transient lock & sync watcher protection)', () => {
  afterEach(() => {
    releaseDiagnosticExecutionLock('unified-gpu-diag');
    releaseDiagnosticExecutionLock('mali-isolation-diag');
    releaseDiagnosticExecutionLock('preset-benchmark');
    releaseDiagnosticExecutionLock('bottleneck-sweep');
    releaseDiagnosticExecutionLock('arc065');
    vi.unstubAllGlobals();
  });

  it.each(['unified-gpu-diag', 'mali-isolation-diag'] as const)(
    'blocks mutation methods & sync watchers (Pinia + raw slice) under %s with 0 localStorage writes & 0 toasts while allowing restore & forceSystemStop',
    (lockOwner) => {
      setActivePinia(createPinia());
      const storeMap = new Map<string, string>();
      const setItemSpy = vi.fn((k: string, v: string) => { storeMap.set(k, String(v)); });
      const removeItemSpy = vi.fn((k: string) => { storeMap.delete(k); });
      vi.stubGlobal('localStorage', {
        get length() { return storeMap.size; },
        clear: () => storeMap.clear(),
        getItem: (k: string) => (storeMap.has(k) ? storeMap.get(k)! : null),
        key: (i: number) => Array.from(storeMap.keys())[i] ?? null,
        setItem: setItemSpy,
        removeItem: removeItemSpy,
      });

      const store = useSettingsStore();
      store.applyGraphicsPreset('HighFidelity');
      store.requestShowcaseStart('settings');
      const initialPreset = store.graphicsPreset;
      const initialQuality = store.graphicsQuality;
      const initialScale = store.renderScale;
      const initialConfig = cloneGraphicsConfig(store.graphicsConfig);
      const toastSpy = vi.spyOn(store, 'triggerSyncToast');
      setItemSpy.mockClear();
      removeItemSpy.mockClear();

      const sliceToastSpy = vi.fn();
      const rawSlice = createSettingsGraphicsSlice(sliceToastSpy);
      rawSlice.applyGraphicsPreset('Balanced');
      const rawInitialQuality = rawSlice.graphicsQuality.value;
      const rawInitialScale = rawSlice.renderScale.value;
      setItemSpy.mockClear();
      removeItemSpy.mockClear();

      expect(tryAcquireDiagnosticExecutionLock(lockOwner)).toBe(true);
      expect(isTransientGraphicsLockOwner()).toBe(true);

      // 1. All 4 graphics mutation methods + regular requestShowcaseStop are blocked
      store.applyGraphicsPreset('Eco');
      store.resetGraphicsPresetToDefault();
      store.updateGraphicsParam('aoMode', 'off');
      expect(store.requestShowcaseStop()).toBe(false);
      expect(store.showcaseActive).toBe(true);
      expect(store.graphicsPreset).toBe(initialPreset);
      expect(store.graphicsConfig).toEqual(initialConfig);

      // 2. Sync watchers on unwrapped Pinia store refs roll back immediately with 0 writes/toasts
      store.graphicsQuality = 'Low';
      store.renderScale = 0.75;
      expect(store.graphicsQuality).toBe(initialQuality);
      expect(store.renderScale).toBe(initialScale);
      expect(store.graphicsPreset).toBe(initialPreset);
      expect(store.graphicsConfig.renderScale).toBe(initialConfig.renderScale);

      // 3. Raw slice sync watchers also roll back immediately with 0 writes/toasts
      rawSlice.graphicsQuality.value = 'Low';
      rawSlice.renderScale.value = 0.75;
      expect(rawSlice.graphicsQuality.value).toBe(rawInitialQuality);
      expect(rawSlice.renderScale.value).toBe(rawInitialScale);
      expect(sliceToastSpy).not.toHaveBeenCalled();

      expect(toastSpy).not.toHaveBeenCalled();
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(removeItemSpy).not.toHaveBeenCalled();

      // 4. forceSystemStop and restoreDiagnosticStateSnapshot still work under lock
      expect(store.requestShowcaseStop({ forceSystemStop: true })).toBe(true);
      expect(store.showcaseActive).toBe(false);
      store.restoreDiagnosticStateSnapshot({
        graphicsPreset: 'Ultra',
        graphicsConfig: cloneGraphicsConfig(GRAPHICS_PRESETS.Ultra),
        hasUserSelectedGraphicsPreset: true,
        graphicsQuality: 'High',
        renderScale: 1.15,
        adaptiveRuntimeState: store.adaptiveRuntimeState,
        showcaseActive: false,
        showcaseRemainingSec: 0,
        showcasePreviousTab: null,
      });
      expect(store.graphicsPreset).toBe('Ultra');
      expect(store.renderScale).toBe(1.15);

      releaseDiagnosticExecutionLock(lockOwner);
    }
  );

  it.each(['preset-benchmark', 'bottleneck-sweep', 'arc065'] as const)(
    'allows programmatic graphics mutations under non-transient lock owner %s',
    (lockOwner) => {
      setActivePinia(createPinia());
      const store = useSettingsStore();
      expect(tryAcquireDiagnosticExecutionLock(lockOwner)).toBe(true);
      expect(isTransientGraphicsLockOwner()).toBe(false);

      store.applyGraphicsPreset('Eco');
      expect(store.graphicsPreset).toBe('Eco');
      store.updateGraphicsParam('bloomEnabled', false);
      expect(store.graphicsConfig.bloomEnabled).toBe(false);

      releaseDiagnosticExecutionLock(lockOwner);
    }
  );
});

