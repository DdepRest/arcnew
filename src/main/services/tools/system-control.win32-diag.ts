export const WIN32_DIAG_PREFIX = 'ARC_WIN32_DIAG:';
export const WIN32_DIAG_MAX_LENGTH = 512;
export const WIN32_DIAG_VERSION = 1;

export type Win32DiagInputKind = 'unicode' | 'key_chord';
export type Win32DiagTimerMode = 'high_res_waitable' | 'sleep_fallback' | 'mixed' | 'none';
export type Win32DiagIlCheck = 'ok' | 'elevated_uipi' | 'unverifiable';

export const WIN32_ERROR_CODE_MAP: Readonly<Record<number, string>> = {
  10: 'DPI_CONTEXT_SWITCH_FAILED',
  11: 'MOUSE_POSITION_FAILED',
  12: 'DPI_CONTEXT_RESTORE_FAILED',
  20: 'TARGET_WINDOW_CLOSED',
  21: 'TARGET_WINDOW_CHANGED',
  22: 'TARGET_WINDOW_FOCUS_FAILED',
  30: 'INVALID_PARAMS',
  31: 'UNICODE_INPUT_PARTIAL_OR_FAILED',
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
};

export const WIN32_ALLOWED_DIAG_RCS: ReadonlySet<number> = new Set([
  0,
  ...Object.keys(WIN32_ERROR_CODE_MAP).map((k) => Number.parseInt(k, 10))
]);

const ALLOWED_INPUT_KINDS: ReadonlySet<string> = new Set(['unicode', 'key_chord']);
const ALLOWED_TIMER_MODES: ReadonlySet<string> = new Set(['high_res_waitable', 'sleep_fallback', 'mixed', 'none']);
const ALLOWED_IL_CHECKS: ReadonlySet<string> = new Set(['ok', 'elevated_uipi', 'unverifiable']);

const REQUIRED_DIAG_KEYS: readonly string[] = [
  'version',
  'rc',
  'inputKind',
  'scalarCount',
  'chunkCount',
  'chunksAttempted',
  'chunksAccepted',
  'expectedEvents',
  'acceptedEvents',
  'elapsedMs',
  'timerMode',
  'timerFallbackUsed',
  'waitCount',
  'maxWaitMs',
  'totalWaitMs',
  'waitOverrunCount',
  'ilCheck'
];

const REQUIRED_DIAG_KEY_SET: ReadonlySet<string> = new Set(REQUIRED_DIAG_KEYS);

const NUMERIC_BOUNDS: Readonly<Record<string, readonly [number, number]>> = {
  scalarCount: [0, 2000],
  chunkCount: [0, 2000],
  chunksAttempted: [0, 2000],
  chunksAccepted: [0, 2000],
  expectedEvents: [0, 8000],
  acceptedEvents: [0, 8000],
  elapsedMs: [0, 600_000],
  waitCount: [0, 10_000],
  maxWaitMs: [0, 600_000],
  totalWaitMs: [0, 600_000],
  waitOverrunCount: [0, 10_000]
};

export interface Win32InputDiagnostics {
  version: 1;
  rc: number;
  inputKind: Win32DiagInputKind;
  scalarCount: number;
  chunkCount: number;
  chunksAttempted: number;
  chunksAccepted: number;
  expectedEvents: number;
  acceptedEvents: number;
  elapsedMs: number;
  timerMode: Win32DiagTimerMode;
  timerFallbackUsed: boolean;
  waitCount: number;
  maxWaitMs: number;
  totalWaitMs: number;
  waitOverrunCount: number;
  ilCheck: Win32DiagIlCheck;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isBoundedInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function resolveWin32PublicErrorCode(rc: number): string | null {
  if (!Number.isInteger(rc) || !Object.prototype.hasOwnProperty.call(WIN32_ERROR_CODE_MAP, rc)) {
    return null;
  }
  return WIN32_ERROR_CODE_MAP[rc];
}

export function hasDuplicateJsonObjectKeys(jsonText: string): boolean {
  const stack: Array<{ kind: 'object'; expectKey: boolean; keys: Set<string> } | { kind: 'array' }> = [];
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (ch === '{') {
      stack.push({ kind: 'object', expectKey: true, keys: new Set() });
    } else if (ch === '}') {
      stack.pop();
    } else if (ch === '[') {
      stack.push({ kind: 'array' });
    } else if (ch === ']') {
      stack.pop();
    } else if (ch === ':') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') top.expectKey = false;
    } else if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') top.expectKey = true;
    } else if (ch === '"') {
      const start = i;
      i++;
      while (i < jsonText.length) {
        if (jsonText[i] === '\\') { i += 2; continue; }
        if (jsonText[i] === '"') break;
        i++;
      }
      if (i >= jsonText.length) return true;
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object' && top.expectKey) {
        let key: string;
        try {
          key = JSON.parse(jsonText.slice(start, i + 1)) as string;
        } catch {
          return true;
        }
        if (top.keys.has(key)) return true;
        top.keys.add(key);
      }
    }
  }
  return false;
}

export function parseWin32Diagnostics(stdout: string | null | undefined): Win32InputDiagnostics | null {
  if (typeof stdout !== 'string' || stdout.length === 0) return null;

  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length !== 1) return null;

  const record = lines[0].trim();
  if (!record.startsWith(WIN32_DIAG_PREFIX) || record.length > WIN32_DIAG_MAX_LENGTH) {
    return null;
  }

  const jsonText = record.slice(WIN32_DIAG_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  if (!isPlainRecord(parsed) || hasDuplicateJsonObjectKeys(jsonText)) return null;

  const keys = Object.keys(parsed);
  if (keys.length !== REQUIRED_DIAG_KEYS.length) return null;
  for (const key of keys) {
    if (!REQUIRED_DIAG_KEY_SET.has(key)) return null;
  }

  if (parsed.version !== WIN32_DIAG_VERSION) return null;
  if (typeof parsed.rc !== 'number' || !Number.isInteger(parsed.rc) || !WIN32_ALLOWED_DIAG_RCS.has(parsed.rc)) {
    return null;
  }
  if (typeof parsed.inputKind !== 'string' || !ALLOWED_INPUT_KINDS.has(parsed.inputKind)) return null;
  if (typeof parsed.timerMode !== 'string' || !ALLOWED_TIMER_MODES.has(parsed.timerMode)) return null;
  if (typeof parsed.timerFallbackUsed !== 'boolean') return null;
  if (typeof parsed.ilCheck !== 'string' || !ALLOWED_IL_CHECKS.has(parsed.ilCheck)) return null;

  const expectsFallback = parsed.timerMode === 'sleep_fallback' || parsed.timerMode === 'mixed';
  if (parsed.timerFallbackUsed !== expectsFallback) return null;

  for (const [field, [min, max]] of Object.entries(NUMERIC_BOUNDS)) {
    if (!isBoundedInt(parsed[field], min, max)) return null;
  }

  return {
    version: 1,
    rc: parsed.rc,
    inputKind: parsed.inputKind as Win32DiagInputKind,
    scalarCount: parsed.scalarCount as number,
    chunkCount: parsed.chunkCount as number,
    chunksAttempted: parsed.chunksAttempted as number,
    chunksAccepted: parsed.chunksAccepted as number,
    expectedEvents: parsed.expectedEvents as number,
    acceptedEvents: parsed.acceptedEvents as number,
    elapsedMs: parsed.elapsedMs as number,
    timerMode: parsed.timerMode as Win32DiagTimerMode,
    timerFallbackUsed: parsed.timerFallbackUsed,
    waitCount: parsed.waitCount as number,
    maxWaitMs: parsed.maxWaitMs as number,
    totalWaitMs: parsed.totalWaitMs as number,
    waitOverrunCount: parsed.waitOverrunCount as number,
    ilCheck: parsed.ilCheck as Win32DiagIlCheck
  };
}
