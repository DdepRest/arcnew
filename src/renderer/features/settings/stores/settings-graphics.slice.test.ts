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
