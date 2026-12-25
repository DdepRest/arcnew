import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ESCAPE_PRIORITY,
  installEscapeDispatcher,
  isEditableEscapeTarget,
  registerEscapeLayer,
  dispatchEscape,
  getEscapeLayerCountForTests,
  resetEscapeLayersForTests
} from './useEscapeLayer';

function createFakeEscapeEvent(overrides: Partial<{
  key: string;
  repeat: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  target: EventTarget | null;
}> = {}) {
  const state = {
    defaultPrevented: Boolean(overrides.defaultPrevented),
    propagationStopped: false,
    immediatePropagationStopped: false
  };
  const event = {
    key: overrides.key ?? 'Escape',
    repeat: Boolean(overrides.repeat),
    isComposing: Boolean(overrides.isComposing),
    target: overrides.target ?? null,
    get defaultPrevented() {
      return state.defaultPrevented;
    },
    preventDefault() {
      state.defaultPrevented = true;
    },
    stopPropagation() {
      state.propagationStopped = true;
    },
    stopImmediatePropagation() {
      state.immediatePropagationStopped = true;
    }
  };
  return { event: event as unknown as KeyboardEvent, state };
}

describe('useEscapeLayer (bubble-phase coordinator)', () => {
  beforeEach(() => {
    resetEscapeLayersForTests();
  });

  afterEach(() => {
    resetEscapeLayersForTests();
    vi.restoreAllMocks();
  });

  it('closes strictly one highest-priority layer per Escape press', () => {
    const calls: string[] = [];
    let ollamaOpen = true;
    let spotlightOpen = true;
    let settingsOpen = true;

    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
      isActive: () => settingsOpen,
      onEscape: () => {
        calls.push('settings');
        settingsOpen = false;
      }
    });
    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => spotlightOpen,
      onEscape: () => {
        calls.push('spotlight');
        spotlightOpen = false;
      }
    });
    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.MODAL_CRITICAL,
      isActive: () => ollamaOpen,
      onEscape: () => {
        calls.push('ollama');
        ollamaOpen = false;
      }
    });

    const e1 = createFakeEscapeEvent();
    expect(dispatchEscape(e1.event)).toBe(true);
    expect(calls).toEqual(['ollama']);
    expect(e1.state).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true
    });

    const e2 = createFakeEscapeEvent();
    expect(dispatchEscape(e2.event)).toBe(true);
    expect(calls).toEqual(['ollama', 'spotlight']);

    const e3 = createFakeEscapeEvent();
    expect(dispatchEscape(e3.event)).toBe(true);
    expect(calls).toEqual(['ollama', 'spotlight', 'settings']);

    const e4 = createFakeEscapeEvent();
    expect(dispatchEscape(e4.event)).toBe(false);
    expect(calls).toEqual(['ollama', 'spotlight', 'settings']);
  });

  it('resolves equal-priority layers in LIFO order', () => {
    const calls: string[] = [];
    let modulesOpen = true;
    let contextOpen = true;

    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.POPOVER,
      isActive: () => modulesOpen,
      onEscape: () => {
        calls.push('modules');
        modulesOpen = false;
      }
    });
    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.POPOVER,
      isActive: () => contextOpen,
      onEscape: () => {
        calls.push('context');
        contextOpen = false;
      }
    });

    dispatchEscape(createFakeEscapeEvent().event);
    expect(calls).toEqual(['context']);
    dispatchEscape(createFakeEscapeEvent().event);
    expect(calls).toEqual(['context', 'modules']);
  });

  it('skips defaultPrevented, repeat, isComposing, and non-Escape events', () => {
    const onEscape = vi.fn();
    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
      isActive: () => true,
      onEscape
    });

    expect(dispatchEscape(createFakeEscapeEvent({ defaultPrevented: true }).event)).toBe(false);
    expect(dispatchEscape(createFakeEscapeEvent({ repeat: true }).event)).toBe(false);
    expect(dispatchEscape(createFakeEscapeEvent({ isComposing: true }).event)).toBe(false);
    expect(dispatchEscape(createFakeEscapeEvent({ key: 'Enter' }).event)).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
  });

  it('supports explicit fallthrough returning false without stopping legacy listeners', () => {
    let popoverOpen = true;
    let workspaceOpen = true;
    const onWorkspace = vi.fn(() => {
      if (popoverOpen) return false;
      workspaceOpen = false;
      return true;
    });

    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
      isActive: () => workspaceOpen,
      onEscape: onWorkspace
    });

    const e1 = createFakeEscapeEvent();
    expect(dispatchEscape(e1.event)).toBe(false);
    expect(workspaceOpen).toBe(true);
    expect(e1.state).toEqual({
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false
    });

    popoverOpen = false;
    const e2 = createFakeEscapeEvent();
    expect(dispatchEscape(e2.event)).toBe(true);
    expect(workspaceOpen).toBe(false);
    expect(e2.state.immediatePropagationStopped).toBe(true);
  });

  it('detects editable targets (input, textarea, select, contenteditable) accurately', () => {
    const makeEl = (tagName: string, isContentEditable = false, insideEditable = false) => ({
      tagName,
      isContentEditable,
      closest: (selector: string) =>
        insideEditable && selector.includes('contenteditable') ? ({} as Element) : null
    });

    expect(isEditableEscapeTarget(makeEl('input') as unknown as EventTarget)).toBe(true);
    expect(isEditableEscapeTarget(makeEl('TEXTAREA') as unknown as EventTarget)).toBe(true);
    expect(isEditableEscapeTarget(makeEl('select') as unknown as EventTarget)).toBe(true);
    expect(isEditableEscapeTarget(makeEl('div', true) as unknown as EventTarget)).toBe(true);
    expect(isEditableEscapeTarget(makeEl('span', false, true) as unknown as EventTarget)).toBe(true);
    expect(isEditableEscapeTarget(makeEl('button') as unknown as EventTarget)).toBe(false);
    expect(isEditableEscapeTarget(null, makeEl('input') as unknown as Element)).toBe(true);
  });

  it('installs window bubble-phase listener synchronously and detaches cleanly on teardown', () => {
    const addSpy = vi.fn();
    const removeSpy = vi.fn();
    vi.stubGlobal('window', {
      addEventListener: addSpy,
      removeEventListener: removeSpy
    });

    const releasePersistent = installEscapeDispatcher();
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(addSpy).toHaveBeenCalledWith('keydown', dispatchEscape, false);

    const unregister = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => true,
      onEscape: () => {}
    });
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(getEscapeLayerCountForTests()).toBe(1);

    unregister();
    expect(getEscapeLayerCountForTests()).toBe(0);
    // Still held by persistent CommandCenter install until released.
    expect(removeSpy).not.toHaveBeenCalled();

    releasePersistent();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith('keydown', dispatchEscape, false);
  });

  it('stops immediate propagation for overlay layers above Chat popover', () => {
    let spotlightOpen = true;
    const composerClose = vi.fn();

    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
      isActive: () => true,
      onEscape: () => false
    });
    registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => spotlightOpen,
      onEscape: () => {
        spotlightOpen = false;
      }
    });

    const e = createFakeEscapeEvent();
    const handled = dispatchEscape(e.event);
    expect(handled).toBe(true);
    expect(e.state.immediatePropagationStopped).toBe(true);
    // Simulating window listener order: immediatePropagationStopped prevents legacy composerClose.
    if (!e.state.immediatePropagationStopped) {
      composerClose();
    }
    expect(composerClose).not.toHaveBeenCalled();
  });
});
