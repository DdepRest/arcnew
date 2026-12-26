import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  VIEWPORT_BREAKPOINTS,
  VIEWPORT_QUERIES,
  KEYBOARD_THRESHOLDS,
  isTextInputElement,
  updateViewportBaseline,
  computeViewportSnapshot,
  computeShellCssVars,
  resolveInitialDesktopFlag,
  type ViewportBaselineState,
} from './viewport.contract';
import { useViewportContract, resetViewportContractForTests } from './useViewportContract';

describe('viewport.contract pure logic', () => {
  it('defines canonical breakpoint constants and media queries', () => {
    expect(VIEWPORT_BREAKPOINTS.COMPACT_VIEWPORT_MAX).toBe(767);
    expect(VIEWPORT_BREAKPOINTS.MOBILE_WORKSPACE_MAX).toBe(1023);
    expect(VIEWPORT_BREAKPOINTS.SHORT_VIEWPORT_MAX_H).toBe(500);
    expect(VIEWPORT_QUERIES.compactViewport).toBe('(max-width: 767px)');
    expect(VIEWPORT_QUERIES.mobileWorkspace).toBe('(max-width: 1023px)');
    expect(VIEWPORT_QUERIES.desktopWorkspace).toBe('(min-width: 1024px)');
    expect(VIEWPORT_QUERIES.shortViewport).toBe('(max-height: 500px)');
    expect(KEYBOARD_THRESHOLDS.ENTER_PX).toBe(120);
    expect(KEYBOARD_THRESHOLDS.HOLD_PX).toBe(80);
  });

  it('classifies breakpoints accurately across 767/768, 1023/1024, and 500/501 boundaries', () => {
    const at767 = computeViewportSnapshot({
      innerWidth: 767,
      innerHeight: 900,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at767.compactViewport).toBe(true);
    expect(at767.mobileWorkspace).toBe(true);
    expect(at767.desktopWorkspace).toBe(false);

    const at768 = computeViewportSnapshot({
      innerWidth: 768,
      innerHeight: 1024,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at768.compactViewport).toBe(false);
    expect(at768.mobileWorkspace).toBe(true);
    expect(at768.desktopWorkspace).toBe(false);

    const at1023 = computeViewportSnapshot({
      innerWidth: 1023,
      innerHeight: 768,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at1023.mobileWorkspace).toBe(true);
    expect(at1023.desktopWorkspace).toBe(false);

    const at1024 = computeViewportSnapshot({
      innerWidth: 1024,
      innerHeight: 768,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at1024.mobileWorkspace).toBe(false);
    expect(at1024.desktopWorkspace).toBe(true);

    const at500 = computeViewportSnapshot({
      innerWidth: 844,
      innerHeight: 500,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at500.shortViewport).toBe(true);

    const at501 = computeViewportSnapshot({
      innerWidth: 844,
      innerHeight: 501,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(at501.shortViewport).toBe(false);
  });

  it('detects only editable text inputs in isTextInputElement', () => {
    expect(isTextInputElement({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isTextInputElement({ tagName: 'INPUT', type: '' })).toBe(true);
    expect(isTextInputElement({ tagName: 'DIV', isContentEditable: true })).toBe(true);

    expect(isTextInputElement({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'range' })).toBe(false);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'button' })).toBe(false);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'text', disabled: true })).toBe(false);
    expect(isTextInputElement({ tagName: 'INPUT', type: 'text', readOnly: true })).toBe(false);
    expect(isTextInputElement({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextInputElement(null)).toBe(false);
    expect(isTextInputElement(undefined)).toBe(false);
  });

  it('never reports keyboardOpen without editable input focus', () => {
    const initial = computeViewportSnapshot({
      innerWidth: 390,
      innerHeight: 844,
      hasVisualViewport: true,
      visualHeight: 844,
      visualOffsetTop: 0,
      isTextInputFocused: false,
    });
    const shrunkWithoutFocus = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 544,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 0,
        isTextInputFocused: false,
      },
      { keyboardOpen: false, baseline: initial.baseline }
    );
    expect(shrunkWithoutFocus.keyboardOpen).toBe(false);
    expect(shrunkWithoutFocus.hideMobileNavForKeyboard).toBe(false);
    expect(shrunkWithoutFocus.baseline.height).toBe(844);
  });

  it('keeps persistent baseline frozen during focus, keyboard open, and dismissal, and never clears --arc-shell-h', () => {
    // 1. Initial capture before focus
    const s0 = computeViewportSnapshot({
      innerWidth: 390,
      innerHeight: 844,
      hasVisualViewport: true,
      visualHeight: 844,
      visualOffsetTop: 0,
      isTextInputFocused: false,
    });
    expect(s0.baseline).toEqual({ width: 390, height: 844, reliable: true });
    expect(computeShellCssVars(s0, true)['--arc-shell-h']).toBe('844px');

    // 2. Focus + resizes-content shrink (innerHeight & visualHeight both shrink)
    const s1 = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 544,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: s0.keyboardOpen, baseline: s0.baseline }
    );
    expect(s1.keyboardOpen).toBe(true);
    expect(s1.stableShellHeight).toBe(844);
    expect(s1.visualBottomInsetPx).toBe(300);
    const varsOpen = computeShellCssVars(s1, true);
    expect(varsOpen['--arc-shell-h']).toBe('844px');
    expect(varsOpen['--arc-ws-bottom-inset']).toBe('300px');
    expect(varsOpen['--arc-shell-bottom']).toBe('var(--arc-safe-bottom)');
    expect('--arc-keyboard-inset' in varsOpen).toBe(false);

    // 3. Blur mid-animation (keyboardDismissing) — baseline remains 844px
    const s2 = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 700,
        hasVisualViewport: true,
        visualHeight: 700,
        visualOffsetTop: 0,
        isTextInputFocused: false,
      },
      { keyboardOpen: s1.keyboardOpen, keyboardDismissing: true, baseline: s1.baseline }
    );
    expect(s2.keyboardOpen).toBe(false);
    expect(s2.stableShellHeight).toBe(844);
    expect(computeShellCssVars(s2, true)['--arc-shell-h']).toBe('844px');
    expect(computeShellCssVars(s2, true)['--arc-ws-bottom-inset']).toBe('0px');

    // 4. Genuine orientation change while unfocused updates baseline
    const orientedBaseline = updateViewportBaseline(
      s2.baseline,
      {
        innerWidth: 844,
        innerHeight: 390,
        hasVisualViewport: true,
        visualHeight: 390,
        visualOffsetTop: 0,
        isTextInputFocused: false,
      },
      { isOrientationChange: true }
    );
    expect(orientedBaseline).toEqual({ width: 844, height: 390, reliable: true });
  });

  it('computes exact visualBottomInsetPx for resizes-visual, resizes-content, and offsetTop > 0', () => {
    const baseline: ViewportBaselineState = { width: 390, height: 844, reliable: true };

    const resizesVisual = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline }
    );
    expect(resizesVisual.visualBottomInsetPx).toBe(300);

    const resizesContent = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 544,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline }
    );
    expect(resizesContent.visualBottomInsetPx).toBe(300);

    const withOffsetTop = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 40,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline }
    );
    expect(withOffsetTop.visualBottomInsetPx).toBe(260);
    expect(computeShellCssVars(withOffsetTop, true)['--arc-ws-bottom-inset']).toBe('260px');
    expect(computeShellCssVars(withOffsetTop, true)['--arc-vv-offset-top']).toBe('40px');
  });

  it('applies keyboard hysteresis (120px enter / 80px hold)', () => {
    const baseline: ViewportBaselineState = { width: 390, height: 844, reliable: true };

    const belowEnter = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 725, // 119px shrink
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline }
    );
    expect(belowEnter.keyboardOpen).toBe(false);

    const atEnter = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 724, // 120px shrink
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline }
    );
    expect(atEnter.keyboardOpen).toBe(true);

    const held = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 764, // 80px shrink
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: true, baseline }
    );
    expect(held.keyboardOpen).toBe(true);

    const released = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 844,
        hasVisualViewport: true,
        visualHeight: 765, // 79px shrink
        visualOffsetTop: 0,
        isTextInputFocused: true,
      },
      { keyboardOpen: true, baseline }
    );
    expect(released.keyboardOpen).toBe(false);
  });

  it('isolates Core Dock and desktop workspace from keyboard insets and root offset vars', () => {
    const mobileOpen = computeViewportSnapshot(
      {
        innerWidth: 390,
        innerHeight: 544,
        hasVisualViewport: true,
        visualHeight: 544,
        visualOffsetTop: 40,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline: { width: 390, height: 844, reliable: true } }
    );
    expect(mobileOpen.keyboardOpen).toBe(true);
    const coreVars = computeShellCssVars(mobileOpen, false);
    expect(coreVars['--arc-effective-safe-bottom']).toBe('var(--arc-safe-bottom)');
    expect(coreVars['--arc-vv-offset-top']).toBe('0px');
    expect(coreVars['--arc-ws-bottom-inset']).toBe('0px');
    expect(coreVars['--arc-ws-top']).toBe('var(--arc-shell-top)');
    expect(coreVars['--arc-shell-bottom']).toBe('var(--arc-safe-bottom)');
    expect(coreVars['--arc-shell-h']).toBe('844px');

    const desktopOpen = computeViewportSnapshot(
      {
        innerWidth: 1280,
        innerHeight: 500,
        hasVisualViewport: true,
        visualHeight: 500,
        visualOffsetTop: 40,
        isTextInputFocused: true,
      },
      { keyboardOpen: false, baseline: { width: 1280, height: 800, reliable: true } }
    );
    expect(desktopOpen.keyboardOpen).toBe(true);
    expect(desktopOpen.mobileWorkspace).toBe(false);
    const desktopVars = computeShellCssVars(desktopOpen, true);
    expect(desktopVars['--arc-effective-safe-bottom']).toBe('var(--arc-safe-bottom)');
    expect(desktopVars['--arc-vv-offset-top']).toBe('0px');
    expect(desktopVars['--arc-ws-bottom-inset']).toBe('0px');
    expect(desktopVars['--arc-ws-top']).toBe('var(--arc-shell-top)');
    expect(desktopVars['--arc-shell-h']).toBe('800px');
  });

  it('returns null --arc-shell-h for unreliable/zero dimensions and handles missing visualViewport', () => {
    const ssr = computeViewportSnapshot({
      innerWidth: 0,
      innerHeight: 0,
      hasVisualViewport: false,
      isTextInputFocused: false,
    });
    expect(ssr.baseline.reliable).toBe(false);
    expect(computeShellCssVars(ssr, true)['--arc-shell-h']).toBeNull();

    const noVv = computeViewportSnapshot({
      innerWidth: 390,
      innerHeight: 844,
      hasVisualViewport: false,
      isTextInputFocused: true,
    });
    expect(noVv.keyboardOpen).toBe(false);
    expect(noVv.visualBottomInsetPx).toBe(0);
    expect(resolveInitialDesktopFlag('(min-width: 1024px)', () => ({ matches: false }))).toBe(false);
  });

  it('updates baseline on desktop vertical-only resize when visualViewport matches innerHeight', () => {
    const desktopBaseline: ViewportBaselineState = { width: 1440, height: 900, reliable: true };
    const resized = updateViewportBaseline(desktopBaseline, {
      innerWidth: 1440,
      innerHeight: 720,
      hasVisualViewport: true,
      visualHeight: 720,
      visualOffsetTop: 0,
      isTextInputFocused: false,
    });
    expect(resized).toEqual({ width: 1440, height: 720, reliable: true });
  });
});

describe('useViewportContract singleton ref-counting', () => {
  beforeEach(() => {
    resetViewportContractForTests();
  });

  afterEach(() => {
    resetViewportContractForTests();
    vi.restoreAllMocks();
  });

  it('attaches one listener set across 3 consumers and detaches cleanly on final dispose', () => {
    const addWin = vi.fn();
    const removeWin = vi.fn();
    const addDoc = vi.fn();
    const removeDoc = vi.fn();
    const styleProps = new Map<string, string>();

    vi.stubGlobal('window', {
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: null,
      addEventListener: addWin,
      removeEventListener: removeWin,
      matchMedia: vi.fn((query: string) => ({
        matches: query.includes('max-width'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    vi.stubGlobal('document', {
      activeElement: null,
      addEventListener: addDoc,
      removeEventListener: removeDoc,
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          removeProperty: (k: string) => styleProps.delete(k),
        },
      },
    });

    const c1 = useViewportContract();
    const c2 = useViewportContract();
    const c3 = useViewportContract();

    expect(addWin.mock.calls.filter(([ev]) => ev === 'resize').length).toBe(1);
    expect(addWin.mock.calls.filter(([ev]) => ev === 'orientationchange').length).toBe(1);
    expect(addDoc.mock.calls.filter(([ev]) => ev === 'focusin').length).toBe(1);
    expect(addDoc.mock.calls.filter(([ev]) => ev === 'focusout').length).toBe(1);
    expect(styleProps.get('--arc-shell-h')).toBe('844px');

    c1.dispose();
    c2.dispose();
    expect(removeWin).not.toHaveBeenCalled();

    c3.dispose();
    expect(removeWin.mock.calls.filter(([ev]) => ev === 'resize').length).toBe(1);
    expect(removeWin.mock.calls.filter(([ev]) => ev === 'orientationchange').length).toBe(1);
    expect(removeDoc.mock.calls.filter(([ev]) => ev === 'focusin').length).toBe(1);
    expect(removeDoc.mock.calls.filter(([ev]) => ev === 'focusout').length).toBe(1);

    vi.unstubAllGlobals();
  });

  it('captures delayed viewport update after orientationchange on subsequent resize without polling', () => {
    const winListeners = new Map<string, Array<() => void>>();
    const styleProps = new Map<string, string>();
    const fakeWindow = {
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: null,
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        const list = winListeners.get(ev) ?? [];
        list.push(fn);
        winListeners.set(ev, list);
      }),
      removeEventListener: vi.fn(),
      matchMedia: vi.fn((query: string) => ({
        matches: query.includes('max-width'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    };

    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', {
      activeElement: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          removeProperty: (k: string) => styleProps.delete(k),
        },
      },
    });

    const handle = useViewportContract();
    expect(styleProps.get('--arc-shell-h')).toBe('844px');

    // orientationchange fires before the browser updates innerWidth/innerHeight
    for (const fn of winListeners.get('orientationchange') ?? []) fn();
    expect(styleProps.get('--arc-shell-h')).toBe('844px');

    // Browser delivers updated landscape dimensions on the next resize event
    fakeWindow.innerWidth = 844;
    fakeWindow.innerHeight = 390;
    for (const fn of winListeners.get('resize') ?? []) fn();
    expect(styleProps.get('--arc-shell-h')).toBe('390px');
    expect(handle.shortViewport.value).toBe(true);

    handle.dispose();
    vi.unstubAllGlobals();
  });
});
