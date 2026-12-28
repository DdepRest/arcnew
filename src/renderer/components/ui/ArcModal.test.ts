import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  createModalScrollLock,
  resolveInitialModalFocus,
  restoreModalFocusSafely,
  trapModalTabFocus
} from './arc-modal.helpers';
import {
  ESCAPE_PRIORITY,
  dispatchEscape,
  registerEscapeLayer,
  resetEscapeLayersForTests
} from '../../composables/useEscapeLayer';

function makeEscapeEvent(): KeyboardEvent {
  return {
    key: 'Escape',
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn()
  } as unknown as KeyboardEvent;
}

describe('ArcModal backdrop, accessibility & behavioral guarantees (ARC-143)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './ArcModal.vue'), 'utf-8');
  const tokensCss = fs.readFileSync(path.resolve(__dirname, '../../assets/styles/tokens.css'), 'utf-8');
  const globalCss = fs.readFileSync(path.resolve(__dirname, '../../assets/styles/global.css'), 'utf-8');

  beforeEach(() => {
    resetEscapeLayersForTests();
  });

  it('uses dedicated opaque modal backdrop token while preserving shared --arc-glass-veil', () => {
    expect(source).toContain('arc-modal-backdrop');
    expect(source).not.toContain('arc-glass-veil');
    expect(tokensCss).toContain('--arc-glass-veil: rgba(0, 0, 0, 0.32);');
    expect(tokensCss).toContain('--arc-modal-backdrop: rgba(0, 0, 0, 0.72);');
    expect(globalCss).toContain('.arc-modal-backdrop');
  });

  it('declares dialog semantics, aria-modal, labelledby, and optional describedby', () => {
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain(':aria-labelledby="titleId"');
    expect(source).toContain(':aria-describedby="subtitle ? subtitleId : undefined"');
  });

  it('selects initial focus preferring content controls, then close button, then modal box', () => {
    const closeBtn = { focus: vi.fn(), isConnected: true };
    const input = { focus: vi.fn(), isConnected: true };
    const box = { focus: vi.fn(), isConnected: true };

    expect(resolveInitialModalFocus([closeBtn, input], closeBtn, box)).toBe(input);
    expect(resolveInitialModalFocus([closeBtn], closeBtn, box)).toBe(closeBtn);
    expect(resolveInitialModalFocus([], null, box)).toBe(box);
  });

  it('traps Tab and Shift+Tab within modal focusables and falls back to modal box when empty', () => {
    const closeBtn = { focus: vi.fn(), isConnected: true };
    const input = { focus: vi.fn(), isConnected: true };
    const saveBtn = { focus: vi.fn(), isConnected: true };
    const outside = { focus: vi.fn(), isConnected: true };
    const box = { focus: vi.fn(), isConnected: true };
    const focusables = [closeBtn, input, saveBtn];

    expect(trapModalTabFocus(focusables, saveBtn, box, false)).toEqual({ handled: true, target: closeBtn });
    expect(closeBtn.focus).toHaveBeenCalledTimes(1);

    expect(trapModalTabFocus(focusables, closeBtn, box, true)).toEqual({ handled: true, target: saveBtn });
    expect(saveBtn.focus).toHaveBeenCalledTimes(1);

    expect(trapModalTabFocus(focusables, input, box, false)).toEqual({ handled: false, target: null });

    expect(trapModalTabFocus(focusables, outside, box, false)).toEqual({ handled: true, target: closeBtn });
    expect(trapModalTabFocus(focusables, outside, box, true)).toEqual({ handled: true, target: saveBtn });

    expect(trapModalTabFocus([], outside, box, false)).toEqual({ handled: true, target: box });
    expect(box.focus).toHaveBeenCalledTimes(1);
  });

  it('restores previous focus safely and skips detached elements', () => {
    const trigger = { focus: vi.fn(), isConnected: true };
    const detached = { focus: vi.fn(), isConnected: false };

    expect(restoreModalFocusSafely(trigger)).toBe(true);
    expect(trigger.focus).toHaveBeenCalledTimes(1);
    expect(restoreModalFocusSafely(detached)).toBe(false);
    expect(detached.focus).not.toHaveBeenCalled();
    expect(restoreModalFocusSafely(null)).toBe(false);
  });

  it('reference-counts nested modal body scroll locks and restores previous overflow', () => {
    const fakeDoc = { body: { style: { overflow: 'auto' } } };
    const scrollLock = createModalScrollLock(() => fakeDoc);

    scrollLock.lock();
    expect(scrollLock.getCount()).toBe(1);
    expect(fakeDoc.body.style.overflow).toBe('hidden');

    scrollLock.lock();
    expect(scrollLock.getCount()).toBe(2);
    expect(fakeDoc.body.style.overflow).toBe('hidden');

    scrollLock.unlock();
    expect(scrollLock.getCount()).toBe(1);
    expect(fakeDoc.body.style.overflow).toBe('hidden');

    scrollLock.unlock();
    expect(scrollLock.getCount()).toBe(0);
    expect(fakeDoc.body.style.overflow).toBe('auto');

    scrollLock.unlock();
    expect(scrollLock.getCount()).toBe(0);
    expect(fakeDoc.body.style.overflow).toBe('auto');
  });

  it('closes only the topmost eligible modal when Escape is pressed, respecting open order', () => {
    expect(source).toContain('registerEscapeLayer(');
    expect(source).toContain('releaseEscapeLayer()');

    let modalAOpen = false;
    let modalBOpen = false;
    const onCloseA = vi.fn(() => { modalAOpen = false; });
    const onCloseB = vi.fn(() => { modalBOpen = false; });

    modalBOpen = true;
    const unregisterB = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => modalBOpen,
      onEscape: onCloseB,
      label: 'ModalB'
    });

    modalAOpen = true;
    const unregisterA = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => modalAOpen,
      onEscape: onCloseA,
      label: 'ModalA'
    });

    const ev1 = makeEscapeEvent();
    expect(dispatchEscape(ev1)).toBe(true);
    expect(onCloseA).toHaveBeenCalledTimes(1);
    expect(onCloseB).toHaveBeenCalledTimes(0);
    unregisterA();

    const ev2 = makeEscapeEvent();
    expect(dispatchEscape(ev2)).toBe(true);
    expect(onCloseB).toHaveBeenCalledTimes(1);
    unregisterB();

    const ev3 = makeEscapeEvent();
    expect(dispatchEscape(ev3)).toBe(false);
  });

  it('declares optional zIndexClass and escapePriority props with backward-compatible defaults and binds them cleanly (ARC-148-T1.1)', () => {
    expect(source).toContain('zIndexClass?: string;');
    expect(source).toContain('escapePriority?: number;');
    expect(source).toContain("zIndexClass: 'z-[50000]'");
    expect(source).toContain('escapePriority: ESCAPE_PRIORITY.OVERLAY');

    const backdropMatch = source.match(/<div\s+v-if="show"[\s\S]*?role="dialog"/);
    expect(backdropMatch).not.toBeNull();
    const backdropTag = backdropMatch![0];
    const staticClassMatch = backdropTag.match(/(?<!:)\bclass="([^"]*)"/);
    expect(staticClassMatch).not.toBeNull();
    expect(staticClassMatch![1]).not.toContain('z-[50000]');
    expect(backdropTag).toContain(':class="zIndexClass"');
    expect(backdropTag).not.toContain("|| 'z-[50000]'");

    const escapeRegistrationMatch = source.match(/registerEscapeLayer\(\{[\s\S]*?\}\);/);
    expect(escapeRegistrationMatch).not.toBeNull();
    expect(escapeRegistrationMatch![0]).toContain('priority: props.escapePriority');
    expect(escapeRegistrationMatch![0]).not.toContain('priority: ESCAPE_PRIORITY.OVERLAY');
    expect(escapeRegistrationMatch![0]).toContain("label: 'ArcModal'");
  });

  it('dispatcher prioritizes MODAL_CRITICAL above OVERLAY regardless of registration order', () => {
    const orderA: string[] = [];
    const unregisterOverlayFirst = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => true,
      onEscape: () => { orderA.push('overlay'); },
      label: 'OverlayLayer'
    });
    const unregisterCriticalSecond = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.MODAL_CRITICAL,
      isActive: () => true,
      onEscape: () => { orderA.push('critical'); },
      label: 'CriticalLayer'
    });

    expect(dispatchEscape(makeEscapeEvent())).toBe(true);
    expect(orderA).toEqual(['critical']);
    unregisterCriticalSecond();
    unregisterOverlayFirst();

    resetEscapeLayersForTests();

    const orderB: string[] = [];
    const unregisterCriticalFirst = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.MODAL_CRITICAL,
      isActive: () => true,
      onEscape: () => { orderB.push('critical'); },
      label: 'CriticalLayer'
    });
    const unregisterOverlaySecond = registerEscapeLayer({
      priority: ESCAPE_PRIORITY.OVERLAY,
      isActive: () => true,
      onEscape: () => { orderB.push('overlay'); },
      label: 'OverlayLayer'
    });

    expect(dispatchEscape(makeEscapeEvent())).toBe(true);
    expect(orderB).toEqual(['critical']);
    unregisterOverlaySecond();
    unregisterCriticalFirst();
  });
});
