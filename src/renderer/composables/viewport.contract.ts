export const VIEWPORT_BREAKPOINTS = {
  COMPACT_VIEWPORT_MAX: 767,   // < 768px
  MOBILE_WORKSPACE_MAX: 1023,  // < 1024px
  SHORT_VIEWPORT_MAX_H: 500,   // <= 500px
} as const;

export const VIEWPORT_QUERIES = {
  compactViewport: `(max-width: ${VIEWPORT_BREAKPOINTS.COMPACT_VIEWPORT_MAX}px)`,
  mobileWorkspace: `(max-width: ${VIEWPORT_BREAKPOINTS.MOBILE_WORKSPACE_MAX}px)`,
  desktopWorkspace: `(min-width: ${VIEWPORT_BREAKPOINTS.MOBILE_WORKSPACE_MAX + 1}px)`,
  shortViewport: `(max-height: ${VIEWPORT_BREAKPOINTS.SHORT_VIEWPORT_MAX_H}px)`,
} as const;

export const KEYBOARD_THRESHOLDS = {
  ENTER_PX: 120,
  HOLD_PX: 80,
  WIDTH_RESET_PX: 24,
  RESTORE_TOLERANCE_PX: 24,
  VV_MATCH_TOLERANCE_PX: 20,
} as const;

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
]);

export interface ViewportBaselineState {
  width: number;
  height: number;
  reliable: boolean;
}

export interface ViewportMetricsInput {
  innerWidth: number;
  innerHeight: number;
  hasVisualViewport: boolean;
  visualHeight?: number;
  visualOffsetTop?: number;
  isTextInputFocused: boolean;
}

export interface ViewportSnapshot {
  width: number;
  height: number;
  stableShellHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  keyboardShrinkFromBaselinePx: number;
  visualBottomInsetPx: number;
  compactViewport: boolean;
  mobileWorkspace: boolean;
  desktopWorkspace: boolean;
  shortViewport: boolean;
  keyboardOpen: boolean;
  hideMobileNavForKeyboard: boolean;
  baseline: ViewportBaselineState;
}

export interface TextInputCandidate {
  tagName?: string;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  isContentEditable?: boolean;
}

export interface BaselineUpdateOptions {
  prevKeyboardOpen?: boolean;
  keyboardDismissing?: boolean;
  isOrientationChange?: boolean;
}

export interface ComputeSnapshotPrevState {
  keyboardOpen: boolean;
  keyboardDismissing?: boolean;
  baseline: ViewportBaselineState | null;
}

export interface ShellCssVarsMap {
  '--arc-shell-h': string | null;
  '--arc-effective-safe-bottom': string;
  '--arc-vv-offset-top': string;
  '--arc-ws-top': string;
  '--arc-ws-bottom-inset': string;
  '--arc-ws-bottom': string;
  '--arc-shell-bottom': string;
}

function normalizePositiveInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.round(value);
}

function normalizeNonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.round(value);
}

/**
 * Returns true only for editable text inputs that can open an on-screen keyboard.
 */
export function isTextInputElement(el: TextInputCandidate | null | undefined): boolean {
  if (!el || el.disabled || el.readOnly) {
    return false;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if (tag === 'textarea') {
    return true;
  }
  if (tag === 'input') {
    const rawType = typeof el.type === 'string' ? el.type.trim().toLowerCase() : '';
    return rawType === '' || TEXT_INPUT_TYPES.has(rawType);
  }
  return false;
}

/**
 * Updates the persistent stable shell height baseline.
 *
 * Rules:
 * - Capture a reliable initial baseline before any keyboard interaction.
 * - Freeze the baseline while an editable element is focused or a keyboard
 *   dismissal transition is still in progress.
 * - Retain the baseline after keyboard dismissal until a genuine non-keyboard
 *   resize or orientation change occurs.
 * - Never let a mobile shrink without focus overwrite the reliable baseline.
 */
export function updateViewportBaseline(
  prev: ViewportBaselineState | null,
  input: ViewportMetricsInput,
  options?: BaselineUpdateOptions
): ViewportBaselineState {
  const width = normalizeNonNegativeInt(input.innerWidth);
  const innerHeight = normalizeNonNegativeInt(input.innerHeight);
  const hasReliableDimensions = width > 0 && innerHeight > 0;
  const rawVisualHeight = input.hasVisualViewport
    ? normalizePositiveInt(input.visualHeight)
    : 0;
  const visualHeight = rawVisualHeight > 0 ? rawVisualHeight : innerHeight;
  const candidateHeight = Math.max(innerHeight, visualHeight);

  if (!hasReliableDimensions) {
    if (prev) {
      return prev;
    }
    return {
      width,
      height: candidateHeight,
      reliable: false,
    };
  }

  // First observation
  if (!prev || prev.height <= 0 || prev.width <= 0) {
    return {
      width,
      height: candidateHeight,
      reliable: !input.isTextInputFocused,
    };
  }

  // Freeze strictly while an editable input is focused
  if (input.isTextInputFocused) {
    return prev;
  }

  // If previous baseline was unreliable (e.g. app booted with input focused),
  // promote immediately once focus is released and dimensions are valid.
  if (!prev.reliable) {
    return {
      width,
      height: candidateHeight,
      reliable: true,
    };
  }

  const widthChanged = Math.abs(width - prev.width) >= KEYBOARD_THRESHOLDS.WIDTH_RESET_PX;
  const orientationChanged = options?.isOrientationChange === true;

  // Genuine orientation change or significant width change while unfocused
  if (orientationChanged || widthChanged) {
    return {
      width,
      height: candidateHeight,
      reliable: true,
    };
  }

  // Retain existing baseline during keyboard dismissal frames
  if (options?.prevKeyboardOpen || options?.keyboardDismissing) {
    return prev;
  }

  // Allow baseline growth (e.g. browser chrome retracted or window expanded)
  if (candidateHeight > prev.height) {
    return {
      width,
      height: candidateHeight,
      reliable: true,
    };
  }

  // Allow genuine vertical-only resize on desktop windows when visualViewport
  // matches innerHeight (not a virtual keyboard shrink).
  const isDesktopWidth = width > VIEWPORT_BREAKPOINTS.MOBILE_WORKSPACE_MAX;
  const visualMatchesInner =
    !input.hasVisualViewport ||
    rawVisualHeight <= 0 ||
    Math.abs(innerHeight - rawVisualHeight) <= KEYBOARD_THRESHOLDS.VV_MATCH_TOLERANCE_PX;

  if (isDesktopWidth && visualMatchesInner && candidateHeight !== prev.height) {
    return {
      width,
      height: candidateHeight,
      reliable: true,
    };
  }

  // Retain persistent baseline for narrow/mobile non-orientation shrinks
  return prev;
}

export function computeViewportSnapshot(
  input: ViewportMetricsInput,
  prev?: ComputeSnapshotPrevState
): ViewportSnapshot {
  const width = normalizeNonNegativeInt(input.innerWidth);
  const height = normalizeNonNegativeInt(input.innerHeight);
  const rawVisualHeight = input.hasVisualViewport
    ? normalizePositiveInt(input.visualHeight)
    : 0;
  const visualHeight = rawVisualHeight > 0 ? rawVisualHeight : height;
  const visualOffsetTop = input.hasVisualViewport
    ? normalizeNonNegativeInt(input.visualOffsetTop)
    : 0;

  const prevKeyboardOpen = prev?.keyboardOpen === true;
  const prevDismissing = prev?.keyboardDismissing === true;

  const baseline = updateViewportBaseline(prev?.baseline ?? null, input, {
    prevKeyboardOpen,
    keyboardDismissing: prevDismissing,
  });

  const stableShellHeight = baseline.height;
  const keyboardShrinkFromBaselinePx =
    input.hasVisualViewport && baseline.reliable && input.isTextInputFocused
      ? Math.max(0, stableShellHeight - visualHeight)
      : 0;

  let keyboardOpen = false;
  if (input.hasVisualViewport && baseline.reliable && input.isTextInputFocused) {
    const threshold = prevKeyboardOpen
      ? KEYBOARD_THRESHOLDS.HOLD_PX
      : KEYBOARD_THRESHOLDS.ENTER_PX;
    keyboardOpen = keyboardShrinkFromBaselinePx >= threshold;
  }

  // Compute bottom inset strictly from the stable baseline (independent of innerHeight)
  const visualBottomInsetPx =
    input.hasVisualViewport && baseline.reliable && stableShellHeight > 0
      ? Math.max(0, stableShellHeight - (visualOffsetTop + visualHeight))
      : 0;

  const compactViewport = width <= VIEWPORT_BREAKPOINTS.COMPACT_VIEWPORT_MAX;
  const mobileWorkspace = width <= VIEWPORT_BREAKPOINTS.MOBILE_WORKSPACE_MAX;
  const desktopWorkspace = !mobileWorkspace;
  const shortViewport = height > 0 && height <= VIEWPORT_BREAKPOINTS.SHORT_VIEWPORT_MAX_H;
  const hideMobileNavForKeyboard = mobileWorkspace && keyboardOpen;

  return {
    width,
    height,
    stableShellHeight,
    visualHeight,
    visualOffsetTop,
    keyboardShrinkFromBaselinePx,
    visualBottomInsetPx,
    compactViewport,
    mobileWorkspace,
    desktopWorkspace,
    shortViewport,
    keyboardOpen,
    hideMobileNavForKeyboard,
    baseline,
  };
}

/**
 * Computes batched CSS variable assignments for document.documentElement.style.
 *
 * Critical guarantees:
 * - `--arc-shell-h` stays an explicit pixel value continuously once a reliable
 *   baseline has been captured, even when `keyboardOpen` is false.
 * - `null` is returned only before a reliable baseline exists or when the runtime
 *   cannot provide valid window dimensions (initial CSS 100lvh/100vh fallback).
 * - Dynamic visualViewport insets affect only the mobile workspace layer.
 * - No `--arc-keyboard-inset` variable is emitted (prevents double compensation).
 */
export function computeShellCssVars(
  snapshot: ViewportSnapshot,
  isCanvasActive: boolean
): ShellCssVarsMap {
  const hasReliableShellHeight = snapshot.baseline.reliable && snapshot.stableShellHeight > 0;
  const isDynamicMobileWorkspace = isCanvasActive && snapshot.mobileWorkspace;
  const activeKeyboard = isDynamicMobileWorkspace && snapshot.keyboardOpen;

  const shellHeightVar = hasReliableShellHeight ? `${snapshot.stableShellHeight}px` : null;
  const effectiveSafeBottom = activeKeyboard ? '0px' : 'var(--arc-safe-bottom)';
  const vvOffsetTop = `${activeKeyboard ? snapshot.visualOffsetTop : 0}px`;
  const wsBottomInset = activeKeyboard ? `${snapshot.visualBottomInsetPx}px` : '0px';

  const wsTop = activeKeyboard
    ? 'max(calc(var(--arc-titlebar-h) + var(--arc-safe-top)), calc(var(--arc-vv-offset-top) + var(--arc-safe-top)))'
    : 'var(--arc-shell-top)';

  let wsBottom = 'var(--arc-safe-bottom)';
  if (isDynamicMobileWorkspace) {
    wsBottom = snapshot.hideMobileNavForKeyboard
      ? 'var(--arc-ws-bottom-inset)'
      : 'calc(var(--arc-ws-bottom-inset) + var(--arc-mobile-nav-h) + var(--arc-effective-safe-bottom))';
  }

  return {
    '--arc-shell-h': shellHeightVar,
    '--arc-effective-safe-bottom': effectiveSafeBottom,
    '--arc-vv-offset-top': vvOffsetTop,
    '--arc-ws-top': wsTop,
    '--arc-ws-bottom-inset': wsBottomInset,
    '--arc-ws-bottom': wsBottom,
    '--arc-shell-bottom': 'var(--arc-safe-bottom)',
  };
}

export function resolveInitialDesktopFlag(
  query: string,
  matchMediaFn?: (q: string) => { matches: boolean }
): boolean {
  const matcher =
    matchMediaFn ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia.bind(window)
      : undefined);
  if (!matcher) {
    return true;
  }
  try {
    return Boolean(matcher(query).matches);
  } catch {
    return true;
  }
}
