import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('ArcModal accessibility & scroll lock contract (ARC-143)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './ArcModal.vue'), 'utf-8');

  it('declares dialog semantics, aria-modal, labelledby, and optional describedby', () => {
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain(':aria-labelledby="titleId"');
    expect(source).toContain(':aria-describedby="subtitle ? subtitleId : undefined"');
  });

  it('reuses focus trap and focus restoration helpers and ref-counts body scroll lock', () => {
    expect(source).toContain('resolveDialogTabFocusTarget');
    expect(source).toContain('restorePreviousFocus');
    expect(source).toContain('openModalCount');
    expect(source).toContain('lockBodyScroll()');
    expect(source).toContain('unlockBodyScroll()');
    expect(source).toContain('onUnmounted(() => {');
  });
});
