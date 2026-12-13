import { describe, it, expect, vi } from 'vitest';
import {
  attachDisplayFrequencyTracker,
  readWindowDisplayFrequency,
  readCurrentMainWindowDisplayFrequency,
  setAppliedDisableVsyncAtStartup,
  getAppliedDisableVsyncAtStartup,
  type DisplayFrequencyScreenLike,
  type DisplayFrequencyWindowLike,
} from './display-frequency.service';

function createMockEmitter() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  return {
    on(event: string, listener: (...args: any[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
    },
    removeListener(event: string, listener: (...args: any[]) => void) {
      listeners.get(event)?.delete(listener);
    },
    emit(event: string, ...args: any[]) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        fn(...args);
      }
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

describe('display-frequency.service (ARC-097 Electron 34.3.0 native refresh)', () => {
  it('reads valid displayFrequency and rejects invalid or destroyed window states', () => {
    let freq: number | undefined = 144;
    let destroyed = false;
    const win = {
      getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
      isDestroyed: () => destroyed,
    };
    const screen = {
      getDisplayMatching: () => ({ displayFrequency: freq }),
    };

    expect(readWindowDisplayFrequency(win, screen)).toBe(144);
    freq = 0;
    expect(readWindowDisplayFrequency(win, screen)).toBeNull();
    freq = 144;
    destroyed = true;
    expect(readWindowDisplayFrequency(win, screen)).toBeNull();
  });

  it('re-reads unconditionally on display-metrics-changed regardless of changedMetrics (Electron 34.3.0 quirk)', () => {
    const winEmitter = createMockEmitter();
    const screenEmitter = createMockEmitter();
    const send = vi.fn();
    let currentHz = 60;

    const win: DisplayFrequencyWindowLike = {
      getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      isDestroyed: () => false,
      on: winEmitter.on,
      removeListener: winEmitter.removeListener,
      webContents: { send, isDestroyed: () => false },
    };
    const screen: DisplayFrequencyScreenLike = {
      getDisplayMatching: () => ({ displayFrequency: currentHz }),
      on: screenEmitter.on,
      removeListener: screenEmitter.removeListener,
    };

    const tracker = attachDisplayFrequencyTracker(win, screen, { registerGlobal: true });
    expect(tracker.getLastFrequency()).toBe(60);
    expect(readCurrentMainWindowDisplayFrequency()).toBe(60);
    expect(send).not.toHaveBeenCalled();

    // Electron 34.3.0 does NOT include 'displayFrequency' in changedMetrics
    currentHz = 144;
    screenEmitter.emit('display-metrics-changed', {}, { displayFrequency: 144 }, []);
    expect(tracker.getLastFrequency()).toBe(144);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith('window:display-frequency-changed', 144);

    // Dedupe: emitting again with unchanged frequency sends nothing
    screenEmitter.emit('display-metrics-changed', {}, { displayFrequency: 144 }, ['bounds']);
    expect(send).toHaveBeenCalledTimes(1);

    // Changing frequency with ['scaleFactor'] still updates unconditionally
    currentHz = 120;
    screenEmitter.emit('display-metrics-changed', {}, { displayFrequency: 120 }, ['scaleFactor']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith('window:display-frequency-changed', 120);

    // Window move to another monitor & display-added/removed
    currentHz = 240;
    winEmitter.emit('moved');
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith('window:display-frequency-changed', 240);

    currentHz = 60;
    screenEmitter.emit('display-removed');
    expect(send).toHaveBeenCalledTimes(4);
    expect(send).toHaveBeenLastCalledWith('window:display-frequency-changed', 60);

    tracker.dispose();
  });

  it('guards destroyed windows and cleans up all listeners on closed event', () => {
    const winEmitter = createMockEmitter();
    const screenEmitter = createMockEmitter();
    const send = vi.fn();
    let destroyed = false;
    let currentHz = 144;

    const win: DisplayFrequencyWindowLike = {
      getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
      isDestroyed: () => destroyed,
      on: winEmitter.on,
      removeListener: winEmitter.removeListener,
      webContents: { send, isDestroyed: () => destroyed },
    };
    const screen: DisplayFrequencyScreenLike = {
      getDisplayMatching: () => ({ displayFrequency: currentHz }),
      on: screenEmitter.on,
      removeListener: screenEmitter.removeListener,
    };

    attachDisplayFrequencyTracker(win, screen, { registerGlobal: true });
    expect(winEmitter.listenerCount('moved')).toBe(1);
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(1);

    destroyed = true;
    currentHz = 60;
    winEmitter.emit('resized');
    expect(send).not.toHaveBeenCalled();

    winEmitter.emit('closed');
    expect(winEmitter.listenerCount('moved')).toBe(0);
    expect(winEmitter.listenerCount('resized')).toBe(0);
    expect(winEmitter.listenerCount('focus')).toBe(0);
    expect(winEmitter.listenerCount('restore')).toBe(0);
    expect(winEmitter.listenerCount('closed')).toBe(0);
    expect(screenEmitter.listenerCount('display-metrics-changed')).toBe(0);
    expect(screenEmitter.listenerCount('display-added')).toBe(0);
    expect(screenEmitter.listenerCount('display-removed')).toBe(0);
    expect(readCurrentMainWindowDisplayFrequency()).toBeNull();
  });

  it('tracks startup appliedDisableVsync state independently', () => {
    setAppliedDisableVsyncAtStartup(true);
    expect(getAppliedDisableVsyncAtStartup()).toBe(true);
    setAppliedDisableVsyncAtStartup(false);
    expect(getAppliedDisableVsyncAtStartup()).toBe(false);
  });
});
