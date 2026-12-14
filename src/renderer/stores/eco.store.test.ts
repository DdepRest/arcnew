import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useEcoStore } from './eco.store';
import { useSettingsStore } from '../features/settings/stores/settings.store';

describe('useEcoStore — diagnostic Eco override with ecoMode === auto', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  it('preserves underlying idle ecoState when user input events fire during active diagnostic override, and restores idle on release', () => {
    const windowListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    const rafQueue: FrameRequestCallback[] = [];

    (globalThis as any).window = {
      addEventListener: (type: string, fn: EventListener) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        windowListeners.get(type)?.delete(fn);
      },
    };
    (globalThis as any).document = {
      visibilityState: 'visible',
      hasFocus: () => true,
      addEventListener: (type: string, fn: EventListener) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
    };
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };

    const flushRaf = () => {
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift()!;
        cb(performance.now());
      }
    };

    const dispatchWindowInput = (type: string) => {
      const listeners = windowListeners.get(type);
      if (!listeners) return;
      for (const fn of listeners) {
        fn({ type } as Event);
      }
      flushRaf();
    };

    const settingsStore = useSettingsStore();
    const ecoStore = useEcoStore();
    settingsStore.ecoMode = 'auto';
    ecoStore.setEcoState('idle', 'test-initial-idle');
    ecoStore.initActivityListeners();

    try {
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);

      const releaseA = ecoStore.acquireDiagnosticEcoOverride('diag-a');
      const releaseB = ecoStore.acquireDiagnosticEcoOverride('diag-b');

      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(true);
      expect(ecoStore.currentEcoState).toBe('active');
      expect(ecoStore.isEcoActive).toBe(false);
      expect(ecoStore.ecoState).toBe('idle');

      // Global input events and direct reportActivity calls must not mutate underlying idle state
      dispatchWindowInput('pointerdown');
      dispatchWindowInput('mousedown');
      dispatchWindowInput('click');
      dispatchWindowInput('touchstart');
      dispatchWindowInput('keydown');
      dispatchWindowInput('scroll');
      ecoStore.reportActivity(true, 'manual-during-diag');

      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('active');
      expect(ecoStore.isEcoActive).toBe(false);

      // Releasing only one nested override keeps protection active (idempotent release)
      releaseA();
      releaseA();
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(true);
      dispatchWindowInput('click');
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('active');

      // Releasing the last override restores idle state cleanly
      releaseB();
      expect(ecoStore.isDiagnosticEcoOverrideActive).toBe(false);
      expect(ecoStore.ecoState).toBe('idle');
      expect(ecoStore.currentEcoState).toBe('idle');
      expect(ecoStore.isEcoActive).toBe(true);
      expect(settingsStore.ecoMode).toBe('auto');

      // Once override is released, real input wakes ecoState from idle -> active normally
      dispatchWindowInput('pointerdown');
      expect(ecoStore.ecoState).toBe('active');
      expect(ecoStore.currentEcoState).toBe('active');
      expect(ecoStore.isEcoActive).toBe(false);
    } finally {
      ecoStore.destroyListeners();
    }
  });
});
