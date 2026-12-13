import type { BrowserWindow, Rectangle, Screen } from 'electron';
import { validateDisplayFrequencyHz } from '../../shared/config/perf-config';

export interface DisplayFrequencyWindowLike {
  getBounds: () => Rectangle;
  isDestroyed: () => boolean;
  on: (event: string, listener: (...args: any[]) => void) => any;
  removeListener: (event: string, listener: (...args: any[]) => void) => any;
  webContents: {
    send: (channel: string, ...args: any[]) => void;
    isDestroyed?: () => boolean;
  };
}

export interface DisplayFrequencyScreenLike {
  getDisplayMatching: (rect: Rectangle) => { displayFrequency?: number } | null | undefined;
  on: (event: string, listener: (...args: any[]) => void) => any;
  removeListener: (event: string, listener: (...args: any[]) => void) => any;
}

export interface DisplayFrequencyTrackerHandle {
  refresh: (forceNotify?: boolean) => number | null;
  getLastFrequency: () => number | null;
  dispose: () => void;
}

let appliedDisableVsyncAtStartup = false;
let activeRefreshGetter: (() => number | null) | null = null;

export function setAppliedDisableVsyncAtStartup(value: boolean): void {
  appliedDisableVsyncAtStartup = Boolean(value);
}

export function getAppliedDisableVsyncAtStartup(): boolean {
  return appliedDisableVsyncAtStartup;
}

export function readCurrentMainWindowDisplayFrequency(): number | null {
  try {
    return activeRefreshGetter ? activeRefreshGetter() : null;
  } catch {
    return null;
  }
}

export function readWindowDisplayFrequency(
  win: Pick<DisplayFrequencyWindowLike, 'getBounds' | 'isDestroyed'>,
  screenApi: Pick<DisplayFrequencyScreenLike, 'getDisplayMatching'>
): number | null {
  try {
    if (!win || win.isDestroyed()) return null;
    const bounds = win.getBounds();
    const display = screenApi.getDisplayMatching(bounds);
    return validateDisplayFrequencyHz(display?.displayFrequency);
  } catch {
    return null;
  }
}

/**
 * Tracks physical display refresh frequency via Electron Display.displayFrequency.
 *
 * IMPORTANT (Electron 34.3.0):
 * The `display-metrics-changed` changedMetrics array includes bounds/workArea/scaleFactor/rotation
 * but does NOT include `displayFrequency`. Therefore we NEVER filter by `changedMetrics` and
 * always re-read `screen.getDisplayMatching(mainWindow.getBounds())`.
 */
export function attachDisplayFrequencyTracker(
  win: DisplayFrequencyWindowLike | BrowserWindow,
  screenApi: DisplayFrequencyScreenLike | Screen,
  options?: { registerGlobal?: boolean }
): DisplayFrequencyTrackerHandle {
  const registerGlobal = options?.registerGlobal ?? true;
  let lastKnownFreq: number | null = null;
  let disposed = false;

  const canSend = (): boolean => {
    if (disposed || !win || win.isDestroyed()) return false;
    if (typeof win.webContents?.isDestroyed === 'function' && win.webContents.isDestroyed()) {
      return false;
    }
    return typeof win.webContents?.send === 'function';
  };

  const refresh = (forceNotify = false): number | null => {
    if (disposed || !win || win.isDestroyed()) return null;
    const nextFreq = readWindowDisplayFrequency(win, screenApi);
    const changed = nextFreq !== lastKnownFreq;
    lastKnownFreq = nextFreq;
    if ((changed || forceNotify) && canSend()) {
      win.webContents.send('window:display-frequency-changed', nextFreq);
    }
    return nextFreq;
  };

  const handleWindowEvent = () => {
    refresh(false);
  };

  // Unconditionally re-read displayFrequency regardless of changedMetrics contents
  const handleDisplayMetricsChanged = () => {
    refresh(false);
  };

  const handleDisplayTopologyChanged = () => {
    refresh(false);
  };

  const windowEvents = ['moved', 'resized', 'focus', 'restore'] as const;
  for (const evt of windowEvents) {
    win.on(evt as any, handleWindowEvent);
  }
  screenApi.on('display-metrics-changed' as any, handleDisplayMetricsChanged);
  screenApi.on('display-added' as any, handleDisplayTopologyChanged);
  screenApi.on('display-removed' as any, handleDisplayTopologyChanged);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const evt of windowEvents) {
      try {
        win.removeListener(evt as any, handleWindowEvent);
      } catch {}
    }
    try {
      win.removeListener('closed' as any, handleClosed);
    } catch {}
    try {
      screenApi.removeListener('display-metrics-changed' as any, handleDisplayMetricsChanged);
      screenApi.removeListener('display-added' as any, handleDisplayTopologyChanged);
      screenApi.removeListener('display-removed' as any, handleDisplayTopologyChanged);
    } catch {}
    if (registerGlobal && activeRefreshGetter === globalGetter) {
      activeRefreshGetter = null;
    }
  };

  const handleClosed = () => {
    dispose();
  };
  win.on('closed' as any, handleClosed);

  const globalGetter = () => refresh(false);
  if (registerGlobal) {
    activeRefreshGetter = globalGetter;
  }

  // Perform initial read without pushing before renderer is ready
  lastKnownFreq = readWindowDisplayFrequency(win, screenApi);

  return {
    refresh,
    getLastFrequency: () => lastKnownFreq,
    dispose,
  };
}
