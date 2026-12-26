import { ref, computed, onScopeDispose, getCurrentScope, type ComputedRef, type Ref } from 'vue';
import {
  KEYBOARD_THRESHOLDS,
  VIEWPORT_QUERIES,
  computeShellCssVars,
  computeViewportSnapshot,
  isTextInputElement,
  updateViewportBaseline,
  type ViewportBaselineState,
  type ViewportMetricsInput,
  type ViewportSnapshot,
} from './viewport.contract';

export interface ViewportContractHandle {
  snapshot: Readonly<Ref<ViewportSnapshot>>;
  compactViewport: ComputedRef<boolean>;
  mobileWorkspace: ComputedRef<boolean>;
  desktopWorkspace: ComputedRef<boolean>;
  shortViewport: ComputedRef<boolean>;
  keyboardOpen: ComputedRef<boolean>;
  hideMobileNavForKeyboard: ComputedRef<boolean>;
  syncCanvasState: (isCanvasActive: boolean) => void;
  dispose: () => void;
}

interface MediaQueryBinding {
  mql: MediaQueryList;
  handler: () => void;
}

interface RuntimeState {
  refCount: number;
  attached: boolean;
  isCanvasActive: boolean;
  baseline: ViewportBaselineState | null;
  keyboardOpen: boolean;
  keyboardDismissing: boolean;
  snapshot: Ref<ViewportSnapshot>;
  mediaBindings: MediaQueryBinding[];
  lastAppliedVars: Map<string, string | null>;
  onResize: (() => void) | null;
  onOrientationChange: (() => void) | null;
  onFocusIn: ((event: FocusEvent) => void) | null;
  onFocusOut: (() => void) | null;
  onVisualViewportChange: (() => void) | null;
}

let runtime: RuntimeState | null = null;

function readMetricsInput(forceTextFocus?: boolean): ViewportMetricsInput {
  if (typeof window === 'undefined') {
    return {
      innerWidth: 0,
      innerHeight: 0,
      hasVisualViewport: false,
      isTextInputFocused: false,
    };
  }

  const vv = window.visualViewport ?? null;
  const activeEl =
    typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  const isTextInputFocused =
    typeof forceTextFocus === 'boolean' ? forceTextFocus : isTextInputElement(activeEl);

  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    hasVisualViewport: Boolean(vv),
    visualHeight: vv ? vv.height : undefined,
    visualOffsetTop: vv ? vv.offsetTop : undefined,
    isTextInputFocused,
  };
}

function applyCssVars(state: RuntimeState, snapshot: ViewportSnapshot): void {
  if (typeof document === 'undefined' || !document.documentElement) {
    return;
  }
  const style = document.documentElement.style;
  const vars = computeShellCssVars(snapshot, state.isCanvasActive);

  for (const [key, value] of Object.entries(vars) as Array<[string, string | null]>) {
    if (state.lastAppliedVars.get(key) === value) {
      continue;
    }
    state.lastAppliedVars.set(key, value);
    if (value === null) {
      style.removeProperty(key);
    } else {
      style.setProperty(key, value);
    }
  }
}

function syncFromEnvironment(
  state: RuntimeState,
  options?: { isOrientationChange?: boolean; forceTextFocus?: boolean }
): void {
  const input = readMetricsInput(options?.forceTextFocus);
  const wasKeyboardOpen = state.keyboardOpen;

  if (options?.isOrientationChange && !input.isTextInputFocused) {
    state.keyboardDismissing = false;
    state.baseline = updateViewportBaseline(state.baseline, input, {
      isOrientationChange: true,
      prevKeyboardOpen: false,
      keyboardDismissing: false,
    });
  } else if (
    state.keyboardDismissing &&
    !input.isTextInputFocused &&
    state.baseline &&
    state.baseline.reliable
  ) {
    const rawVisual = input.hasVisualViewport ? Math.round(input.visualHeight ?? 0) : 0;
    const effectiveHeight = Math.max(Math.round(input.innerHeight), rawVisual);
    const widthChanged =
      Math.abs(Math.round(input.innerWidth) - state.baseline.width) >=
      KEYBOARD_THRESHOLDS.WIDTH_RESET_PX;
    if (widthChanged || effectiveHeight >= state.baseline.height - KEYBOARD_THRESHOLDS.RESTORE_TOLERANCE_PX) {
      state.keyboardDismissing = false;
    }
  }

  const next = computeViewportSnapshot(input, {
    keyboardOpen: state.keyboardOpen,
    keyboardDismissing: state.keyboardDismissing,
    baseline: state.baseline,
  });

  if (wasKeyboardOpen && !next.keyboardOpen && !input.isTextInputFocused && next.baseline.reliable) {
    const rawVisual = input.hasVisualViewport ? Math.round(input.visualHeight ?? 0) : 0;
    const effectiveHeight = Math.max(Math.round(input.innerHeight), rawVisual);
    if (effectiveHeight < next.baseline.height - KEYBOARD_THRESHOLDS.RESTORE_TOLERANCE_PX) {
      state.keyboardDismissing = true;
    }
  }

  state.baseline = next.baseline;
  state.keyboardOpen = next.keyboardOpen;
  state.snapshot.value = next;
  applyCssVars(state, next);
}

function createInitialRuntime(): RuntimeState {
  const initialInput = readMetricsInput();
  const initialSnapshot = computeViewportSnapshot(initialInput);
  return {
    refCount: 0,
    attached: false,
    isCanvasActive: false,
    baseline: initialSnapshot.baseline,
    keyboardOpen: initialSnapshot.keyboardOpen,
    keyboardDismissing: false,
    snapshot: ref(initialSnapshot),
    mediaBindings: [],
    lastAppliedVars: new Map(),
    onResize: null,
    onOrientationChange: null,
    onFocusIn: null,
    onFocusOut: null,
    onVisualViewportChange: null,
  };
}

function attachListeners(state: RuntimeState): void {
  if (state.attached || typeof window === 'undefined') {
    return;
  }
  state.attached = true;

  const onResize = () => syncFromEnvironment(state);
  const onOrientationChange = () => syncFromEnvironment(state, { isOrientationChange: true });
  const onFocusIn = (event: FocusEvent) => {
    const focused = isTextInputElement(event.target as HTMLElement | null);
    syncFromEnvironment(state, { forceTextFocus: focused });
  };
  const onFocusOut = () => {
    // Evaluate after activeElement transitions to the next target (or body)
    queueMicrotask(() => {
      if (state.attached) {
        syncFromEnvironment(state);
      }
    });
  };
  const onVisualViewportChange = () => syncFromEnvironment(state);

  state.onResize = onResize;
  state.onOrientationChange = onOrientationChange;
  state.onFocusIn = onFocusIn;
  state.onFocusOut = onFocusOut;
  state.onVisualViewportChange = onVisualViewportChange;

  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('orientationchange', onOrientationChange, { passive: true });
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onVisualViewportChange);
    window.visualViewport.addEventListener('scroll', onVisualViewportChange);
  }

  if (typeof window.matchMedia === 'function') {
    const queries = Object.values(VIEWPORT_QUERIES);
    for (const query of queries) {
      const mql = window.matchMedia(query);
      const handler = () => syncFromEnvironment(state);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handler);
      } else if (typeof (mql as MediaQueryList & { addListener?: (fn: () => void) => void }).addListener === 'function') {
        (mql as MediaQueryList & { addListener: (fn: () => void) => void }).addListener(handler);
      }
      state.mediaBindings.push({ mql, handler });
    }
  }

  syncFromEnvironment(state);
}

function detachListeners(state: RuntimeState): void {
  if (!state.attached || typeof window === 'undefined') {
    return;
  }
  state.attached = false;

  if (state.onResize) {
    window.removeEventListener('resize', state.onResize);
    state.onResize = null;
  }
  if (state.onOrientationChange) {
    window.removeEventListener('orientationchange', state.onOrientationChange);
    state.onOrientationChange = null;
  }
  if (state.onFocusIn) {
    document.removeEventListener('focusin', state.onFocusIn, true);
    state.onFocusIn = null;
  }
  if (state.onFocusOut) {
    document.removeEventListener('focusout', state.onFocusOut, true);
    state.onFocusOut = null;
  }
  if (state.onVisualViewportChange && window.visualViewport) {
    window.visualViewport.removeEventListener('resize', state.onVisualViewportChange);
    window.visualViewport.removeEventListener('scroll', state.onVisualViewportChange);
  }
  state.onVisualViewportChange = null;

  for (const { mql, handler } of state.mediaBindings) {
    if (typeof mql.removeEventListener === 'function') {
      mql.removeEventListener('change', handler);
    } else if (typeof (mql as MediaQueryList & { removeListener?: (fn: () => void) => void }).removeListener === 'function') {
      (mql as MediaQueryList & { removeListener: (fn: () => void) => void }).removeListener(handler);
    }
  }
  state.mediaBindings = [];
}

function ensureRuntime(): RuntimeState {
  if (!runtime) {
    runtime = createInitialRuntime();
  }
  return runtime;
}

export function useViewportContract(): ViewportContractHandle {
  const state = ensureRuntime();
  state.refCount += 1;
  attachListeners(state);

  let disposed = false;
  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    state.refCount = Math.max(0, state.refCount - 1);
    if (state.refCount === 0) {
      detachListeners(state);
    }
  };

  if (getCurrentScope()) {
    onScopeDispose(dispose);
  }

  return {
    snapshot: state.snapshot,
    compactViewport: computed(() => state.snapshot.value.compactViewport),
    mobileWorkspace: computed(() => state.snapshot.value.mobileWorkspace),
    desktopWorkspace: computed(() => state.snapshot.value.desktopWorkspace),
    shortViewport: computed(() => state.snapshot.value.shortViewport),
    keyboardOpen: computed(() => state.snapshot.value.keyboardOpen),
    hideMobileNavForKeyboard: computed(() => state.snapshot.value.hideMobileNavForKeyboard),
    syncCanvasState: (isCanvasActive: boolean) => {
      if (state.isCanvasActive === isCanvasActive) {
        return;
      }
      state.isCanvasActive = isCanvasActive;
      applyCssVars(state, state.snapshot.value);
    },
    dispose,
  };
}

export function resetViewportContractForTests(): void {
  if (runtime) {
    detachListeners(runtime);
    runtime.lastAppliedVars.clear();
    runtime = null;
  }
}
