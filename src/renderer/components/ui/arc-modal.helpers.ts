import {
  resolveDialogTabFocusTarget,
  restorePreviousFocus,
  type FocusableLike
} from '../security/approval-dialog.helpers';

export interface BodyStyleLike {
  overflow: string;
}

export interface DocumentBodyHostLike {
  body?: { style: BodyStyleLike } | null;
}

export function createModalScrollLock(
  getDoc: () => DocumentBodyHostLike | undefined = () => (typeof document !== 'undefined' ? document : undefined)
) {
  let openModalCount = 0;
  let savedBodyOverflow = '';

  function lock() {
    const doc = getDoc();
    if (!doc?.body) return;
    if (openModalCount === 0) {
      savedBodyOverflow = doc.body.style.overflow;
      doc.body.style.overflow = 'hidden';
    }
    openModalCount++;
  }

  function unlock() {
    const doc = getDoc();
    if (!doc?.body) return;
    if (openModalCount <= 0) return;
    openModalCount--;
    if (openModalCount === 0) {
      doc.body.style.overflow = savedBodyOverflow;
    }
  }

  function getCount() {
    return openModalCount;
  }

  function reset() {
    openModalCount = 0;
    savedBodyOverflow = '';
  }

  return { lock, unlock, getCount, reset };
}

export function resolveInitialModalFocus<T extends FocusableLike>(
  focusables: T[],
  closeButton: T | null,
  modalBox: T | null
): T | null {
  return focusables.find((el) => el !== closeButton) || closeButton || modalBox || null;
}

export function trapModalTabFocus<T extends FocusableLike>(
  focusables: T[],
  activeElement: FocusableLike | null,
  modalBox: T | null,
  shiftKey: boolean
): { handled: boolean; target: FocusableLike | null } {
  if (focusables.length === 0) {
    if (modalBox) {
      modalBox.focus();
      return { handled: true, target: modalBox };
    }
    return { handled: false, target: null };
  }
  const nextFocus = resolveDialogTabFocusTarget(focusables, activeElement, shiftKey);
  if (nextFocus) {
    nextFocus.focus();
    return { handled: true, target: nextFocus };
  }
  return { handled: false, target: null };
}

export function restoreModalFocusSafely(target: FocusableLike | null | undefined): boolean {
  return restorePreviousFocus(target ?? null);
}
