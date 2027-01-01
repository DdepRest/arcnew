import { describe, expect, it } from 'vitest';
import {
  hasDuplicateJsonObjectKeys,
  parseWin32Diagnostics,
  resolveWin32PublicErrorCode,
  WIN32_DIAG_MAX_LENGTH,
  WIN32_DIAG_PREFIX,
  WIN32_ERROR_CODE_MAP
} from './system-control.win32-diag';

function makeValidDiag(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    rc: 0,
    inputKind: 'unicode',
    scalarCount: 12,
    chunkCount: 12,
    chunksAttempted: 12,
    chunksAccepted: 12,
    expectedEvents: 24,
    acceptedEvents: 24,
    elapsedMs: 320,
    timerMode: 'high_res_waitable',
    timerFallbackUsed: false,
    waitCount: 11,
    maxWaitMs: 26,
    totalWaitMs: 278,
    waitOverrunCount: 0,
    ilCheck: 'ok',
    ...overrides
  };
}

describe('system-control.win32-diag', () => {
  it('parses valid ARC_WIN32_DIAG records for success, error, fallback, and mixed timer modes', () => {
    const okLine = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag())}`;
    expect(parseWin32Diagnostics(okLine)).toEqual(makeValidDiag());

    const mixedLine = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({
      rc: 39,
      timerMode: 'mixed',
      timerFallbackUsed: true,
      waitOverrunCount: 3,
      ilCheck: 'ok'
    }))}`;
    expect(parseWin32Diagnostics(`${mixedLine}\r\n`)).toMatchObject({
      rc: 39,
      timerMode: 'mixed',
      timerFallbackUsed: true,
      waitOverrunCount: 3
    });

    const sleepLine = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({
      inputKind: 'key_chord',
      rc: 41,
      scalarCount: 0,
      chunkCount: 1,
      chunksAttempted: 0,
      chunksAccepted: 0,
      expectedEvents: 4,
      acceptedEvents: 0,
      timerMode: 'sleep_fallback',
      timerFallbackUsed: true,
      waitCount: 2,
      ilCheck: 'unverifiable'
    }))}`;
    expect(parseWin32Diagnostics(sleepLine)).toMatchObject({
      rc: 41,
      inputKind: 'key_chord',
      timerMode: 'sleep_fallback',
      timerFallbackUsed: true,
      ilCheck: 'unverifiable'
    });

    const noneLine = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({
      rc: 40,
      timerMode: 'none',
      timerFallbackUsed: false,
      waitCount: 0,
      maxWaitMs: 0,
      totalWaitMs: 0,
      waitOverrunCount: 0,
      ilCheck: 'elevated_uipi'
    }))}`;
    expect(parseWin32Diagnostics(noneLine)).toMatchObject({ rc: 40, timerMode: 'none', ilCheck: 'elevated_uipi' });
  });

  it('rejects missing, duplicate, extra-stdout, oversized, malformed, unknown-field, or inconsistent records', () => {
    const validLine = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag())}`;
    expect(parseWin32Diagnostics(null)).toBeNull();
    expect(parseWin32Diagnostics('')).toBeNull();
    expect(parseWin32Diagnostics('ok')).toBeNull();
    expect(parseWin32Diagnostics(`${validLine}\n${validLine}`)).toBeNull();
    expect(parseWin32Diagnostics(`noise\n${validLine}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}{broken`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}[]`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${' '.repeat(WIN32_DIAG_MAX_LENGTH)}`)).toBeNull();

    // Unknown field (e.g., raw text/title leakage attempt)
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify({ ...makeValidDiag(), text: 'SECRET' })}`)).toBeNull();
    // Missing field
    const missing = makeValidDiag() as Record<string, unknown>;
    delete missing.ilCheck;
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(missing)}`)).toBeNull();
    // Wrong version / unknown rc / bad enums / non-integer / negative / inconsistent fallback boolean
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ version: 2 }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ rc: 99 }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ inputKind: 'mouse' }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ timerMode: 'spin' }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ ilCheck: 'admin' }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ timerMode: 'mixed', timerFallbackUsed: false }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ timerMode: 'high_res_waitable', timerFallbackUsed: true }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ elapsedMs: 12.5 }))}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({ scalarCount: -1 }))}`)).toBeNull();
  });

  it('rejects duplicate JSON object keys (including escaped keys) and key-like sequences inside string values', () => {
    const baseJson = JSON.stringify(makeValidDiag());
    const dupVersion = baseJson.replace('"version":1', '"version":1,"version":1');
    const dupRc = baseJson.replace('"rc":0', '"rc":0,"rc":41');
    const dupEscapedRc = baseJson.replace('"rc":0', '"rc":0,"\\u0072c":0');
    expect(hasDuplicateJsonObjectKeys(dupVersion)).toBe(true);
    expect(hasDuplicateJsonObjectKeys(dupRc)).toBe(true);
    expect(hasDuplicateJsonObjectKeys(dupEscapedRc)).toBe(true);
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${dupVersion}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${dupRc}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${dupEscapedRc}`)).toBeNull();

    // Key-like sequences inside string values are parsed as strings (not falsely treated as object keys)
    // and still rejected by strict enum validation in parseWin32Diagnostics.
    const trickyInputKind = JSON.stringify(makeValidDiag({ inputKind: 'unicode","version":1,"version":1' }));
    const trickyIlCheck = JSON.stringify(makeValidDiag({ ilCheck: '{"rc":0,"rc":1}' }));
    expect(hasDuplicateJsonObjectKeys(trickyInputKind)).toBe(false);
    expect(hasDuplicateJsonObjectKeys(trickyIlCheck)).toBe(false);
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${trickyInputKind}`)).toBeNull();
    expect(parseWin32Diagnostics(`${WIN32_DIAG_PREFIX}${trickyIlCheck}`)).toBeNull();
  });

  it('keeps serialized worst-case diagnostic records comfortably within the 512-char limit', () => {
    const worstCase = `${WIN32_DIAG_PREFIX}${JSON.stringify(makeValidDiag({
      rc: 41,
      scalarCount: 2000,
      chunkCount: 2000,
      chunksAttempted: 2000,
      chunksAccepted: 2000,
      expectedEvents: 8000,
      acceptedEvents: 8000,
      elapsedMs: 600_000,
      timerMode: 'high_res_waitable',
      timerFallbackUsed: false,
      waitCount: 10_000,
      maxWaitMs: 600_000,
      totalWaitMs: 600_000,
      waitOverrunCount: 10_000,
      ilCheck: 'elevated_uipi'
    }))}`;
    expect(worstCase.length).toBeLessThanOrEqual(WIN32_DIAG_MAX_LENGTH);
    expect(parseWin32Diagnostics(worstCase)).not.toBeNull();
  });

  it('maps all Win32 error codes 10-12, 20-22, and 30-41 and rejects code 0 or unknown codes', () => {
    expect(resolveWin32PublicErrorCode(0)).toBeNull();
    expect(resolveWin32PublicErrorCode(23)).toBeNull();
    expect(resolveWin32PublicErrorCode(99)).toBeNull();
    expect(WIN32_ERROR_CODE_MAP).toMatchObject({
      32: 'UNICODE_INPUT_ABORTED_FOCUS_LOST',
      33: 'KEY_STATE_CONFLICT',
      34: 'KEY_CHORD_PARTIAL_OR_FAILED',
      35: 'KEY_CHORD_RECOVERY_FAILED',
      36: 'UNICODE_INPUT_RECOVERY_FAILED',
      37: 'KEY_STATE_UNVERIFIABLE',
      38: 'UNICODE_INPUT_ABORTED_KEY_STATE_CONFLICT',
      39: 'UNICODE_INPUT_DEADLINE_EXCEEDED',
      40: 'TARGET_PROCESS_ELEVATED_UIPI',
      41: 'TARGET_PROCESS_INTEGRITY_UNVERIFIABLE'
    });
    for (let code = 30; code <= 41; code++) {
      expect(resolveWin32PublicErrorCode(code)).toBe(WIN32_ERROR_CODE_MAP[code]);
    }
  });
});
