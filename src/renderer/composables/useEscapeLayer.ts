import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose } from 'vue';

export const ESCAPE_PRIORITY = {
  MODAL_CRITICAL: 100,
  OVERLAY: 80,
  POPOVER: 60,
  SEARCH_CLEAR: 40,
  WORKSPACE_EXIT: 10
} as const;

export interface EscapeLayerOptions {
  priority: number;
  isActive: () => boolean;
  /** Return `false` to explicitly fall through without consuming the event. */
  onEscape: (event: KeyboardEvent) => boolean | void;
  label?: string;
}

interface EscapeLayerEntry extends EscapeLayerOptions {
  id: number;
}

const activeLayers: EscapeLayerEntry[] = [];
let nextSeq = 1;
let listenerAttached = false;
let persistentInstallCount = 0;

export function isEditableEscapeTarget(
  target: EventTarget | null,
  activeElement?: Element | null
): boolean {
  const candidates: (EventTarget | Element | null | undefined)[] = [target, activeElement];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const el = candidate as Partial<HTMLElement> & {
      tagName?: string;
      isContentEditable?: boolean;
      closest?: (selector: string) => Element | null;
    };
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (el.isContentEditable === true) {
      return true;
    }
    if (typeof el.closest === 'function') {
      if (el.closest('[contenteditable="true"], [contenteditable=""]') !== null) {
        return true;
      }
    }
  }
  return false;
}

export function dispatchEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape') return false;
  if (event.repeat || event.defaultPrevented || event.isComposing) return false;
  if (activeLayers.length === 0) return false;

  const candidates = activeLayers
    .filter((entry) => {
      try {
        return Boolean(entry.isActive());
      } catch {
        return false;
      }
    })
    .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : b.id - a.id));

  for (const candidate of candidates) {
    const result = candidate.onEscape(event);
    if (result === false) {
      continue;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    return true;
  }

  return false;
}

function attachWindowListener(): void {
  if (listenerAttached || typeof window === 'undefined') return;
  // Single bubble-phase dispatcher so local DOM handlers (e.g. Tasks @keydown.esc.prevent) run first.
  window.addEventListener('keydown', dispatchEscape, false);
  listenerAttached = true;
}

function detachWindowListenerIfIdle(): void {
  if (!listenerAttached || typeof window === 'undefined') return;
  if (activeLayers.length === 0 && persistentInstallCount === 0) {
    window.removeEventListener('keydown', dispatchEscape, false);
    listenerAttached = false;
  }
}

/**
 * Installs the single window bubble-phase Escape dispatcher synchronously.
 * Call during CommandCenter initialization so it precedes async child window listeners
 * (such as ChatInputZone).
 */
export function installEscapeDispatcher(): () => void {
  persistentInstallCount++;
  attachWindowListener();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (persistentInstallCount > 0) {
      persistentInstallCount--;
    }
    detachWindowListenerIfIdle();
  };
}

export function registerEscapeLayer(options: EscapeLayerOptions): () => void {
  const entry: EscapeLayerEntry = {
    ...options,
    id: nextSeq++
  };
  activeLayers.push(entry);
  attachWindowListener();

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const idx = activeLayers.indexOf(entry);
    if (idx !== -1) {
      activeLayers.splice(idx, 1);
    }
    detachWindowListenerIfIdle();
  };
}

export function useEscapeLayer(options: EscapeLayerOptions): () => void {
  const unregister = registerEscapeLayer(options);

  if (getCurrentInstance()) {
    onBeforeUnmount(unregister);
  } else if (getCurrentScope()) {
    onScopeDispose(unregister);
  }

  if (import.meta.hot) {
    import.meta.hot.dispose(unregister);
  }

  return unregister;
}

export function getEscapeLayerCountForTests(): number {
  return activeLayers.length;
}

export function resetEscapeLayersForTests(): void {
  activeLayers.length = 0;
  persistentInstallCount = 0;
  nextSeq = 1;
  detachWindowListenerIfIdle();
}
