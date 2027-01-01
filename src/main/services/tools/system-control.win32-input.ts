import type { ParsedKeyChord } from './system-control.input';
import { buildWin32NativeHelpersSource, WIN32_GUARD_MODIFIER_VKS } from './system-control.win32-native';

export const UNICODE_BASE_OVERHEAD_MS = 5000;
export const UNICODE_PER_CHUNK_BUDGET_MS = 4;
export const UNICODE_SAFETY_FACTOR = 1.25;
export const UNICODE_FINALIZATION_MARGIN_MS = 1500;
export const UNICODE_MAX_TIMEOUT_MS = 90_000;
export const DEFAULT_UNICODE_CHUNK_SIZE = 1;
export const DEFAULT_UNICODE_PACING_MS = 25;
export const UNICODE_BENCHMARK_CHUNK_SIZES = [1, 4, 8] as const;
export const UNICODE_BENCHMARK_PACING_MS = [0, 5, 10, 15, 25] as const;
export const WINDOWS_STABLE_FOREGROUND_MS = 100;
export const WINDOWS_FOCUS_DEADLINE_MS = 500;
export const WINDOWS_RECOVERY_DELAY_MS = 10;

export interface WindowsUnicodeInputConfig { chunkSize: number; pacingMs: number; }
export interface WindowsUnicodeTimeoutPlan {
  scalarCount: number; chunkCount: number; chunkSize: number; pacingMs: number;
  nominalMs: number; timeoutMs: number; internalDeadlineMs: number; headroomMs: number; fitsWithinCap: boolean;
}
export interface WindowsVkKey { vk: number; extended: boolean; label: string; }
export interface WindowsVkChord {
  canonicalDisplay: string; sequence: string; modifiers: WindowsVkKey[]; baseKey: WindowsVkKey;
}

const WINDOWS_MODIFIER_VK: Readonly<Record<string, WindowsVkKey>> = {
  ctrl: { vk: 0x11, extended: false, label: 'VK_CONTROL' },
  alt: { vk: 0x12, extended: false, label: 'VK_MENU' },
  shift: { vk: 0x10, extended: false, label: 'VK_SHIFT' }
};

export const WINDOWS_NAMED_VK_MAP: Readonly<Record<string, WindowsVkKey>> = {
  Enter: { vk: 0x0d, extended: false, label: 'VK_RETURN' }, Return: { vk: 0x0d, extended: false, label: 'VK_RETURN' },
  Space: { vk: 0x20, extended: false, label: 'VK_SPACE' }, Tab: { vk: 0x09, extended: false, label: 'VK_TAB' },
  Escape: { vk: 0x1b, extended: false, label: 'VK_ESCAPE' }, Esc: { vk: 0x1b, extended: false, label: 'VK_ESCAPE' },
  Backspace: { vk: 0x08, extended: false, label: 'VK_BACK' },
  Insert: { vk: 0x2d, extended: true, label: 'VK_INSERT' }, Delete: { vk: 0x2e, extended: true, label: 'VK_DELETE' },
  Home: { vk: 0x24, extended: true, label: 'VK_HOME' }, End: { vk: 0x23, extended: true, label: 'VK_END' },
  PageUp: { vk: 0x21, extended: true, label: 'VK_PRIOR' }, PageDown: { vk: 0x22, extended: true, label: 'VK_NEXT' },
  Left: { vk: 0x25, extended: true, label: 'VK_LEFT' }, Up: { vk: 0x26, extended: true, label: 'VK_UP' },
  Right: { vk: 0x27, extended: true, label: 'VK_RIGHT' }, Down: { vk: 0x28, extended: true, label: 'VK_DOWN' },
  F1: { vk: 0x70, extended: false, label: 'VK_F1' }, F2: { vk: 0x71, extended: false, label: 'VK_F2' },
  F3: { vk: 0x72, extended: false, label: 'VK_F3' }, F4: { vk: 0x73, extended: false, label: 'VK_F4' },
  F5: { vk: 0x74, extended: false, label: 'VK_F5' }, F6: { vk: 0x75, extended: false, label: 'VK_F6' },
  F7: { vk: 0x76, extended: false, label: 'VK_F7' }, F8: { vk: 0x77, extended: false, label: 'VK_F8' },
  F9: { vk: 0x78, extended: false, label: 'VK_F9' }, F10: { vk: 0x79, extended: false, label: 'VK_F10' },
  F11: { vk: 0x7a, extended: false, label: 'VK_F11' }, F12: { vk: 0x7b, extended: false, label: 'VK_F12' }
};

export function translateKeyChordToWindowsVk(
  chord: ParsedKeyChord
): { ok: true; value: WindowsVkChord; error?: never } | { ok: false; value?: never; error: string } {
  const modifiers: WindowsVkKey[] = [];
  const seen = new Set<string>();
  for (const mod of chord.modifiers) {
    const mapped = Object.prototype.hasOwnProperty.call(WINDOWS_MODIFIER_VK, mod) ? WINDOWS_MODIFIER_VK[mod] : undefined;
    if (!mapped || seen.has(mod)) return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
    seen.add(mod);
    modifiers.push(mapped);
  }
  let baseKey: WindowsVkKey | undefined = Object.prototype.hasOwnProperty.call(WINDOWS_NAMED_VK_MAP, chord.baseKey)
    ? WINDOWS_NAMED_VK_MAP[chord.baseKey]
    : undefined;
  if (!baseKey && /^[A-Za-z]$/.test(chord.baseKey)) {
    const upper = chord.baseKey.toUpperCase();
    baseKey = { vk: upper.charCodeAt(0), extended: false, label: `VK_${upper}` };
  } else if (!baseKey && /^[0-9]$/.test(chord.baseKey)) {
    baseKey = { vk: chord.baseKey.charCodeAt(0), extended: false, label: `VK_${chord.baseKey}` };
  }
  if (!baseKey) return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
  return { ok: true, value: { canonicalDisplay: chord.canonicalDisplay, sequence: [...modifiers.map((m) => m.label), baseKey.label].join('+'), modifiers, baseKey } };
}

export function splitUnicodeScalars(text: string): string[] {
  const scalars: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { scalars.push(text.slice(i, i + 2)); i++; continue; }
    }
    scalars.push(text.charAt(i));
  }
  return scalars;
}

export function countUnicodeScalars(text: string): number { return splitUnicodeScalars(text).length; }

export function chunkUnicodeScalars(text: string, chunkSize = DEFAULT_UNICODE_CHUNK_SIZE): string[][] {
  const safeSize = Math.max(1, Math.trunc(chunkSize));
  const scalars = splitUnicodeScalars(text);
  const chunks: string[][] = [];
  for (let i = 0; i < scalars.length; i += safeSize) chunks.push(scalars.slice(i, i + safeSize));
  return chunks;
}

export function calculateWindowsUnicodeTimeoutMs(
  scalarCount: number,
  config: Partial<WindowsUnicodeInputConfig> = {}
): WindowsUnicodeTimeoutPlan {
  const safeScalars = Math.max(0, Math.trunc(scalarCount));
  const chunkSize = Math.max(1, Math.trunc(config.chunkSize ?? DEFAULT_UNICODE_CHUNK_SIZE));
  const pacingMs = Math.max(0, Math.trunc(config.pacingMs ?? DEFAULT_UNICODE_PACING_MS));
  const chunkCount = safeScalars === 0 ? 0 : Math.ceil(safeScalars / chunkSize);
  const pauseCount = Math.max(0, chunkCount - 1);
  const nominalMs = UNICODE_BASE_OVERHEAD_MS + pauseCount * pacingMs + chunkCount * UNICODE_PER_CHUNK_BUDGET_MS;
  const rawTimeoutMs = Math.ceil(nominalMs * UNICODE_SAFETY_FACTOR) + UNICODE_FINALIZATION_MARGIN_MS;
  const timeoutMs = Math.min(UNICODE_MAX_TIMEOUT_MS, rawTimeoutMs);
  const internalDeadlineMs = Math.max(1000, timeoutMs - UNICODE_FINALIZATION_MARGIN_MS);
  return {
    scalarCount: safeScalars, chunkCount, chunkSize, pacingMs, nominalMs, timeoutMs,
    internalDeadlineMs, headroomMs: timeoutMs - nominalMs, fitsWithinCap: rawTimeoutMs <= UNICODE_MAX_TIMEOUT_MS
  };
}

export function buildWindowsUnicodeTypeScript(
  targetHwnd: string, targetPid: number, internalDeadlineMs: number, config: Partial<WindowsUnicodeInputConfig> = {}
): string {
  const safeHwnd = /^\d+$/.test(targetHwnd) ? targetHwnd : '0';
  const safePid = Number.isInteger(targetPid) && targetPid > 0 ? targetPid : 0;
  const safeChunkSize = Math.max(1, Math.min(64, Math.trunc(config.chunkSize ?? DEFAULT_UNICODE_CHUNK_SIZE)));
  const safePacingMs = Math.max(0, Math.min(1000, Math.trunc(config.pacingMs ?? DEFAULT_UNICODE_PACING_MS)));
  const safeDeadlineMs = Math.max(1000, Math.min(UNICODE_MAX_TIMEOUT_MS, Math.trunc(internalDeadlineMs)));
  const modVkLiteral = WIN32_GUARD_MODIFIER_VKS.map((vk) => `0x${vk.toString(16)}`).join(', ');

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${buildWin32NativeHelpersSource()}
public static class ArcUnicodeInput {
  private static readonly ushort[] ModVks = new ushort[] { ${modVkLiteral} };
  private static int RecoverUnicodeKeyUp(ushort scanUnit, ArcWin32Native.WaitTimer timer) {
    ArcWin32Native.INPUT[] up = new ArcWin32Native.INPUT[1];
    try {
      up[0] = new ArcWin32Native.INPUT { type = ArcWin32Native.INPUT_KEYBOARD, U = new ArcWin32Native.InputUnion { ki = new ArcWin32Native.KEYBDINPUT { wVk = 0, wScan = scanUnit, dwFlags = ArcWin32Native.KEYEVENTF_UNICODE | ArcWin32Native.KEYEVENTF_KEYUP, time = 0, dwExtraInfo = IntPtr.Zero } } };
      int sz = Marshal.SizeOf(typeof(ArcWin32Native.INPUT));
      if (ArcWin32Native.SendInput(1, up, sz) == 1) return 31;
      timer.WaitMs(${WINDOWS_RECOVERY_DELAY_MS});
      return ArcWin32Native.SendInput(1, up, sz) == 1 ? 31 : 36;
    } finally { Array.Clear(up, 0, up.Length); }
  }
  public static int FocusAndSendUnicodeBase64(long hwndVal, uint expectedPid, string base64Text, int chunkSize, int pacingMs, int internalDeadlineMs) {
    Stopwatch sw = Stopwatch.StartNew();
    ArcWin32Native.DiagState diag = new ArcWin32Native.DiagState();
    diag.InputKind = "unicode";
    ArcWin32Native.WaitTimer timer = new ArcWin32Native.WaitTimer();
    byte[] decodedBytes = null;
    char[] decodedChars = null;
    List<ArcWin32Native.INPUT> chunkList = new List<ArcWin32Native.INPUT>(chunkSize * 4);
    ArcWin32Native.INPUT[] chunkArr = null;
    int rc = 30;
    try {
      if (hwndVal <= 0 || expectedPid == 0) { rc = 20; return rc; }
      if (string.IsNullOrEmpty(base64Text) || base64Text.Length > 8000) { rc = 30; return rc; }
      decodedBytes = Convert.FromBase64String(base64Text);
      if (decodedBytes.Length == 0 || (decodedBytes.Length % 2) != 0) { rc = 30; return rc; }
      decodedChars = Encoding.Unicode.GetChars(decodedBytes);
      if (decodedChars.Length == 0 || decodedChars.Length > 2000) { rc = 30; return rc; }
      List<int> scalarStarts = new List<int>(decodedChars.Length);
      List<int> scalarLengths = new List<int>(decodedChars.Length);
      for (int i = 0; i < decodedChars.Length; i++) {
        char c = decodedChars[i];
        if (c <= 0x1F || c == 0x7F) { rc = 30; return rc; }
        if (char.IsHighSurrogate(c)) {
          if (i + 1 >= decodedChars.Length || !char.IsLowSurrogate(decodedChars[i + 1])) { rc = 30; return rc; }
          scalarStarts.Add(i); scalarLengths.Add(2); i++;
        } else if (char.IsLowSurrogate(c)) { rc = 30; return rc; }
        else { scalarStarts.Add(i); scalarLengths.Add(1); }
      }
      int scalarCount = scalarStarts.Count;
      int chunkCount = (scalarCount + chunkSize - 1) / chunkSize;
      diag.ScalarCount = scalarCount;
      diag.ChunkCount = chunkCount;
      diag.ExpectedEvents = decodedChars.Length * 2;
      IntPtr target = new IntPtr(hwndVal);
      string ilCheck = "unverifiable";
      int preRc = ArcWin32Native.CheckDesktopAndKeyState(target, expectedPid, ModVks, out ilCheck);
      diag.IlCheck = ilCheck;
      if (preRc != 0) { rc = preRc; return rc; }
      int fgRc = ArcWin32Native.WaitForStableForeground(target, expectedPid, ${WINDOWS_STABLE_FOREGROUND_MS}, ${WINDOWS_FOCUS_DEADLINE_MS}, timer);
      if (fgRc != 0) { rc = fgRc; return rc; }
      int inputSize = Marshal.SizeOf(typeof(ArcWin32Native.INPUT));
      for (int cIdx = 0; cIdx < chunkCount; cIdx++) {
        if (sw.ElapsedMilliseconds >= internalDeadlineMs) { rc = 39; return rc; }
        chunkList.Clear();
        int startScalar = cIdx * chunkSize;
        int endScalar = Math.Min(scalarCount, startScalar + chunkSize);
        for (int sIdx = startScalar; sIdx < endScalar; sIdx++) {
          int off = scalarStarts[sIdx];
          int len = scalarLengths[sIdx];
          for (int k = 0; k < len; k++) {
            ushort unit = decodedChars[off + k];
            chunkList.Add(new ArcWin32Native.INPUT { type = ArcWin32Native.INPUT_KEYBOARD, U = new ArcWin32Native.InputUnion { ki = new ArcWin32Native.KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = ArcWin32Native.KEYEVENTF_UNICODE, time = 0, dwExtraInfo = IntPtr.Zero } } });
            chunkList.Add(new ArcWin32Native.INPUT { type = ArcWin32Native.INPUT_KEYBOARD, U = new ArcWin32Native.InputUnion { ki = new ArcWin32Native.KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = ArcWin32Native.KEYEVENTF_UNICODE | ArcWin32Native.KEYEVENTF_KEYUP, time = 0, dwExtraInfo = IntPtr.Zero } } });
          }
        }
        chunkArr = chunkList.ToArray();
        int winRc = ArcWin32Native.VerifyWindowIdentity(target, expectedPid);
        if (winRc != 0) { rc = winRc; return rc; }
        IntPtr fg = ArcWin32Native.GetForegroundWindow();
        if (fg != target) { rc = diag.ChunksAttempted == 0 ? 22 : 32; return rc; }
        uint fgPid = 0;
        ArcWin32Native.GetWindowThreadProcessId(fg, out fgPid);
        if (fgPid != expectedPid) { rc = 21; return rc; }
        int ksRc = ArcWin32Native.CheckDesktopAndKeyState(target, expectedPid, ModVks, out ilCheck);
        diag.IlCheck = ilCheck;
        if (ksRc != 0) { rc = (ksRc == 33 && diag.ChunksAttempted > 0) ? 38 : ksRc; return rc; }
        if (ArcWin32Native.GetForegroundWindow() != target) { rc = diag.ChunksAttempted == 0 ? 22 : 32; return rc; }
        diag.ChunksAttempted++;
        uint sent = ArcWin32Native.SendInput((uint)chunkArr.Length, chunkArr, inputSize);
        diag.AcceptedEvents += (int)sent;
        if (sent != (uint)chunkArr.Length) {
          rc = (sent % 2 == 1) ? RecoverUnicodeKeyUp(chunkArr[sent - 1].U.ki.wScan, timer) : 31;
          return rc;
        }
        diag.ChunksAccepted++;
        Array.Clear(chunkArr, 0, chunkArr.Length);
        chunkArr = null;
        if (cIdx + 1 < chunkCount && pacingMs > 0) {
          if (sw.ElapsedMilliseconds + pacingMs >= internalDeadlineMs) { rc = 39; return rc; }
          timer.WaitMs(pacingMs);
        }
      }
      rc = 0;
      return rc;
    } catch (FormatException) { rc = 30; return rc; }
    catch { rc = 31; return rc; }
    finally {
      if (chunkArr != null) Array.Clear(chunkArr, 0, chunkArr.Length);
      chunkList.Clear();
      if (decodedBytes != null) Array.Clear(decodedBytes, 0, decodedBytes.Length);
      if (decodedChars != null) Array.Clear(decodedChars, 0, decodedChars.Length);
      sw.Stop();
      diag.Rc = rc; diag.ElapsedMs = sw.ElapsedMilliseconds;
      diag.TimerMode = timer.TimerMode; diag.TimerFallbackUsed = timer.FallbackUsed;
      diag.WaitCount = timer.WaitCount; diag.MaxWaitMs = timer.MaxWaitMs;
      diag.TotalWaitMs = timer.TotalWaitMs; diag.WaitOverrunCount = timer.WaitOverrunCount;
      timer.Dispose();
      ArcWin32Native.EmitDiag(diag);
    }
  }
}
"@
$b64 = [Console]::In.ReadToEnd()
if ($null -eq $b64) { $b64 = '' }
$b64 = $b64.Trim()
$rc = [ArcUnicodeInput]::FocusAndSendUnicodeBase64([long]${safeHwnd}, [uint32]${safePid}, $b64, ${safeChunkSize}, ${safePacingMs}, ${safeDeadlineMs})
exit $rc
`;
}

export function buildWindowsKeyPressScript(targetHwnd: string, targetPid: number, chord: WindowsVkChord): string {
  const safeHwnd = /^\d+$/.test(targetHwnd) ? targetHwnd : '0';
  const safePid = Number.isInteger(targetPid) && targetPid > 0 ? targetPid : 0;
  const downSequence: WindowsVkKey[] = [...chord.modifiers, chord.baseKey];
  const events: Array<{ vk: number; flags: string }> = [
    ...downSequence.map((k) => ({ vk: k.vk, flags: k.extended ? 'ArcWin32Native.KEYEVENTF_EXTENDEDKEY' : '0' })),
    ...[...downSequence].reverse().map((k) => ({
      vk: k.vk,
      flags: k.extended ? 'ArcWin32Native.KEYEVENTF_EXTENDEDKEY | ArcWin32Native.KEYEVENTF_KEYUP' : 'ArcWin32Native.KEYEVENTF_KEYUP'
    }))
  ];
  const initLines = events
    .map((e, i) => `      inputs[${i}] = new ArcWin32Native.INPUT { type = ArcWin32Native.INPUT_KEYBOARD, U = new ArcWin32Native.InputUnion { ki = new ArcWin32Native.KEYBDINPUT { wVk = 0x${e.vk.toString(16)}, wScan = 0, dwFlags = ${e.flags}, time = 0, dwExtraInfo = IntPtr.Zero } } };`)
    .join('\n');
  const guardVkLiteral = Array.from(new Set([...WIN32_GUARD_MODIFIER_VKS, chord.baseKey.vk])).map((vk) => `0x${vk.toString(16)}`).join(', ');

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${buildWin32NativeHelpersSource()}
public static class ArcWinKeyChord {
  private static readonly ushort[] GuardVks = new ushort[] { ${guardVkLiteral} };
  private static int RecoverChordKeyUps(ArcWin32Native.INPUT[] sentArr, int sentCount, ArcWin32Native.WaitTimer timer) {
    List<ArcWin32Native.KEYBDINPUT> openDowns = new List<ArcWin32Native.KEYBDINPUT>();
    for (int i = 0; i < sentCount; i++) {
      ArcWin32Native.KEYBDINPUT ki = sentArr[i].U.ki;
      if ((ki.dwFlags & ArcWin32Native.KEYEVENTF_KEYUP) == 0) { openDowns.Add(ki); }
      else { for (int j = openDowns.Count - 1; j >= 0; j--) { if (openDowns[j].wVk == ki.wVk) { openDowns.RemoveAt(j); break; } } }
    }
    if (openDowns.Count == 0) return 34;
    ArcWin32Native.INPUT[] recovery = new ArcWin32Native.INPUT[openDowns.Count];
    ArcWin32Native.INPUT[] retryArr = null;
    try {
      for (int i = 0; i < openDowns.Count; i++) {
        ArcWin32Native.KEYBDINPUT src = openDowns[openDowns.Count - 1 - i];
        uint upFlags = ArcWin32Native.KEYEVENTF_KEYUP | (src.dwFlags & ArcWin32Native.KEYEVENTF_EXTENDEDKEY);
        recovery[i] = new ArcWin32Native.INPUT { type = ArcWin32Native.INPUT_KEYBOARD, U = new ArcWin32Native.InputUnion { ki = new ArcWin32Native.KEYBDINPUT { wVk = src.wVk, wScan = 0, dwFlags = upFlags, time = 0, dwExtraInfo = IntPtr.Zero } } };
      }
      int sz = Marshal.SizeOf(typeof(ArcWin32Native.INPUT));
      uint r1 = ArcWin32Native.SendInput((uint)recovery.Length, recovery, sz);
      if (r1 == (uint)recovery.Length) return 34;
      int rem = recovery.Length - (int)r1;
      retryArr = new ArcWin32Native.INPUT[rem];
      Array.Copy(recovery, (int)r1, retryArr, 0, rem);
      timer.WaitMs(${WINDOWS_RECOVERY_DELAY_MS});
      return ArcWin32Native.SendInput((uint)retryArr.Length, retryArr, sz) == (uint)retryArr.Length ? 34 : 35;
    } finally {
      Array.Clear(recovery, 0, recovery.Length);
      if (retryArr != null) Array.Clear(retryArr, 0, retryArr.Length);
      openDowns.Clear();
    }
  }
  public static int FocusAndSendChord(long hwndVal, uint expectedPid) {
    Stopwatch sw = Stopwatch.StartNew();
    ArcWin32Native.DiagState diag = new ArcWin32Native.DiagState();
    diag.InputKind = "key_chord";
    diag.ChunkCount = 1;
    diag.ExpectedEvents = ${events.length};
    ArcWin32Native.WaitTimer timer = new ArcWin32Native.WaitTimer();
    ArcWin32Native.INPUT[] inputs = new ArcWin32Native.INPUT[${events.length}];
    int rc = 34;
    try {
      if (hwndVal <= 0 || expectedPid == 0) { rc = 20; return rc; }
${initLines}
      IntPtr target = new IntPtr(hwndVal);
      string ilCheck = "unverifiable";
      int preRc = ArcWin32Native.CheckDesktopAndKeyState(target, expectedPid, GuardVks, out ilCheck);
      diag.IlCheck = ilCheck;
      if (preRc != 0) { rc = preRc; return rc; }
      int fgRc = ArcWin32Native.WaitForStableForeground(target, expectedPid, ${WINDOWS_STABLE_FOREGROUND_MS}, ${WINDOWS_FOCUS_DEADLINE_MS}, timer);
      if (fgRc != 0) { rc = fgRc; return rc; }
      int reRc = ArcWin32Native.CheckDesktopAndKeyState(target, expectedPid, GuardVks, out ilCheck);
      diag.IlCheck = ilCheck;
      if (reRc != 0) { rc = reRc; return rc; }
      IntPtr fg = ArcWin32Native.GetForegroundWindow();
      if (fg != target) { rc = 22; return rc; }
      uint fgPid = 0;
      ArcWin32Native.GetWindowThreadProcessId(fg, out fgPid);
      if (fgPid != expectedPid) { rc = 21; return rc; }
      diag.ChunksAttempted = 1;
      uint sent = ArcWin32Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(ArcWin32Native.INPUT)));
      diag.AcceptedEvents = (int)sent;
      if (sent != (uint)inputs.Length) { rc = RecoverChordKeyUps(inputs, (int)sent, timer); return rc; }
      diag.ChunksAccepted = 1;
      rc = 0;
      return rc;
    } catch { rc = 34; return rc; }
    finally {
      Array.Clear(inputs, 0, inputs.Length);
      sw.Stop();
      diag.Rc = rc; diag.ElapsedMs = sw.ElapsedMilliseconds;
      diag.TimerMode = timer.TimerMode; diag.TimerFallbackUsed = timer.FallbackUsed;
      diag.WaitCount = timer.WaitCount; diag.MaxWaitMs = timer.MaxWaitMs;
      diag.TotalWaitMs = timer.TotalWaitMs; diag.WaitOverrunCount = timer.WaitOverrunCount;
      timer.Dispose();
      ArcWin32Native.EmitDiag(diag);
    }
  }
}
"@
$rc = [ArcWinKeyChord]::FocusAndSendChord([long]${safeHwnd}, [uint32]${safePid})
exit $rc
`;
}
