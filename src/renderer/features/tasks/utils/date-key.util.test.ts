import { describe, it, expect } from 'vitest';
import { toLocalDateKey, getRelativeLocalDateKey } from './date-key.util';

describe('date-key.util', () => {
  it('formats local calendar date without UTC shift', () => {
    const d = new Date(2026, 0, 5, 0, 15, 0); // Jan 5, 2026 00:15 local time
    expect(toLocalDateKey(d)).toBe('2026-01-05');
  });

  it('returns empty string for invalid date input', () => {
    expect(toLocalDateKey('not-a-date')).toBe('');
    expect(toLocalDateKey(Number.NaN)).toBe('');
  });

  it('computes relative local dates across month boundaries', () => {
    const base = new Date(2026, 2, 1, 23, 55, 0); // Mar 1, 2026
    expect(getRelativeLocalDateKey(-1, base)).toBe('2026-02-28');
    expect(getRelativeLocalDateKey(0, base)).toBe('2026-03-01');
    expect(getRelativeLocalDateKey(1, base)).toBe('2026-03-02');
  });
});
