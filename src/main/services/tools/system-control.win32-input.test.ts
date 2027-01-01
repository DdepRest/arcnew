import { describe, expect, it } from 'vitest';
import { parseKeyChord } from './system-control.input';
import {
  buildWindowsKeyPressScript,
  buildWindowsUnicodeTypeScript,
  calculateWindowsUnicodeTimeoutMs,
  chunkUnicodeScalars,
  countUnicodeScalars,
  DEFAULT_UNICODE_CHUNK_SIZE,
  DEFAULT_UNICODE_PACING_MS,
  translateKeyChordToWindowsVk,
  UNICODE_MAX_TIMEOUT_MS
} from './system-control.win32-input';

describe('system-control.win32-input', () => {
  it('counts Unicode scalars and never splits surrogate pairs across chunk boundaries', () => {
    const sample = 'AПривет1😀🚀Z';
    expect(countUnicodeScalars(sample)).toBe(11);
    for (const size of [1, 4, 8]) {
      const chunks = chunkUnicodeScalars(sample, size);
      expect(chunks.flat().join('')).toBe(sample);
      for (const chunk of chunks) {
        for (const scalar of chunk) {
          expect(scalar.length === 1 || scalar.length === 2).toBe(true);
          if (scalar.length === 2) {
            const hi = scalar.charCodeAt(0);
            const lo = scalar.charCodeAt(1);
            expect(hi >= 0xd800 && hi <= 0xdbff).toBe(true);
            expect(lo >= 0xdc00 && lo <= 0xdfff).toBe(true);
          }
        }
      }
    }
    expect(countUnicodeScalars('a'.repeat(2000))).toBe(2000);
    expect(countUnicodeScalars('😀'.repeat(1000))).toBe(1000);
  });

  it('calculates dynamic execution timeouts with explicit headroom and stays below 90s cap', () => {
    expect(DEFAULT_UNICODE_CHUNK_SIZE).toBe(1);
    expect(DEFAULT_UNICODE_PACING_MS).toBe(25);

    const expected: Array<[number, number, number, number]> = [
      [1, 1, 25, 7755],
      [12, 1, 25, 8154],
      [100, 1, 25, 11344],
      [1000, 1, 25, 43969],
      [2000, 1, 25, 80219],
      [1, 4, 15, 7755],
      [12, 4, 15, 7803],
      [100, 4, 15, 8325],
      [1000, 4, 15, 13669],
      [2000, 4, 15, 19607]
    ];
    for (const [scalars, chunkSize, pacingMs, timeoutMs] of expected) {
      const plan = calculateWindowsUnicodeTimeoutMs(scalars, { chunkSize, pacingMs });
      expect(plan.timeoutMs).toBe(timeoutMs);
      expect(plan.internalDeadlineMs).toBe(timeoutMs - 1500);
      expect(plan.headroomMs).toBeGreaterThan(1500);
      expect(plan.fitsWithinCap).toBe(true);
      expect(plan.timeoutMs).toBeLessThan(UNICODE_MAX_TIMEOUT_MS);
    }
  });

  it('maps Windows VK codes, extended navigation flags, and rejects unsupported modifiers', () => {
    const cases: Array<[string | undefined, string, boolean]> = [
      [undefined, 'VK_RETURN', false],
      ['Ctrl+A', 'VK_CONTROL+VK_A', false],
      ['Ctrl+C', 'VK_CONTROL+VK_C', false],
      ['Ctrl+V', 'VK_CONTROL+VK_V', false],
      ['Ctrl+Shift+T', 'VK_CONTROL+VK_SHIFT+VK_T', false],
      ['Alt+F4', 'VK_MENU+VK_F4', false],
      ['F5', 'VK_F5', false],
      ['Delete', 'VK_DELETE', true],
      ['Insert', 'VK_INSERT', true],
      ['Home', 'VK_HOME', true],
      ['End', 'VK_END', true],
      ['PageUp', 'VK_PRIOR', true],
      ['PageDown', 'VK_NEXT', true],
      ['Left', 'VK_LEFT', true],
      ['Up', 'VK_UP', true],
      ['Right', 'VK_RIGHT', true],
      ['Down', 'VK_DOWN', true]
    ];
    for (const [input, sequence, extended] of cases) {
      const parsed = parseKeyChord(input);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const vk = translateKeyChordToWindowsVk(parsed.value);
      expect(vk.ok).toBe(true);
      if (!vk.ok) continue;
      expect(vk.value.sequence).toBe(sequence);
      expect(vk.value.baseKey.extended).toBe(extended);
    }
    for (const bad of ['Win+R', 'Super+L', 'Meta+C', 'Cmd+C']) {
      const parsed = parseKeyChord(bad);
      expect(parsed.ok && translateKeyChordToWindowsVk(parsed.value)).toEqual({ ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' });
    }
  });

  it('generates paced Unicode SendInput script with desktop/IL guards, high-res timer, C# 5.0 syntax, and EmitDiag', () => {
    const script = buildWindowsUnicodeTypeScript('12345', 777, 15000);
    expect(script).toContain('CreateWaitableTimerExW');
    expect(script).toContain('CREATE_WAITABLE_TIMER_HIGH_RESOLUTION');
    expect(script).toContain('CancelWaitableTimer');
    expect(script).toContain('CloseHandle(_handle)');
    expect(script).toContain('DESKTOP_HOOKCONTROL | DESKTOP_READOBJECTS');
    expect(script).toContain('ReadDesktopIsIo(hThreadDesktop)');
    expect(script).toContain('CloseDesktop(hInputDesktop)');
    expect(script).not.toContain('CloseDesktop(hThreadDesktop)');
    expect(script).toContain('TOKEN_INTEGRITY_LEVEL');
    expect(script).toContain('if (targetIl > selfIl) {');
    expect(script).toContain('return 40;');
    expect(script).toContain('return 41;');
    expect(script).toContain('0x8000');
    expect(script).toContain('internalDeadlineMs');
    expect(script).toContain('rc = 39; return rc;');
    expect(script).toContain('RecoverUnicodeKeyUp');
    expect(script).toContain('KEYEVENTF_UNICODE');
    expect(script).toContain('Array.Clear(decodedBytes');
    expect(script).toContain('Array.Clear(decodedChars');
    expect(script).toContain('Array.Clear(chunkArr');
    expect(script).toContain('sb.Append("\\"version\\":1");');
    expect(script).not.toContain('WScript.Shell');
    expect(script).not.toContain('AttachThreadInput');
    expect(script).not.toContain('[FieldOffset(8)]');
    expect(script).toContain('[Console]::In.ReadToEnd()');
    expect(script).toContain('if ($null -eq $b64) { $b64 = \'\' }');

    // chunkArr must be prepared BEFORE final HWND/PID, foreground, and key-state checks immediately preceding SendInput.
    const loopStart = script.indexOf('for (int cIdx = 0; cIdx < chunkCount; cIdx++)');
    expect(loopStart).toBeGreaterThan(-1);
    const loopBody = script.slice(loopStart);
    const chunkArrIdx = loopBody.indexOf('chunkArr = chunkList.ToArray();');
    const winCheckIdx = loopBody.indexOf('VerifyWindowIdentity(target, expectedPid);');
    const fgCheckIdx = loopBody.indexOf('CheckDesktopAndKeyState(target, expectedPid, ModVks, out ilCheck);');
    const finalFgIdx = loopBody.indexOf('if (ArcWin32Native.GetForegroundWindow() != target)');
    const sendIdx = loopBody.indexOf('ArcWin32Native.SendInput((uint)chunkArr.Length, chunkArr, inputSize);');
    expect(chunkArrIdx).toBeGreaterThan(-1);
    expect(winCheckIdx).toBeGreaterThan(chunkArrIdx);
    expect(fgCheckIdx).toBeGreaterThan(winCheckIdx);
    expect(finalFgIdx).toBeGreaterThan(fgCheckIdx);
    expect(sendIdx).toBeGreaterThan(finalFgIdx);
    expect(loopBody.slice(finalFgIdx, sendIdx)).not.toContain('chunkList');
    expect(loopBody.slice(finalFgIdx, sendIdx)).not.toContain('ToArray');

    // TryReadIntegrityLevel failure on target must re-check HWND/PID before returning 41.
    const ilFailBlock = script.match(/if \(!TryReadIntegrityLevel\(hTargetProc, out targetIl\)\) \{([\s\S]*?)\}/);
    expect(ilFailBlock).not.toBeNull();
    expect(ilFailBlock![1]).toContain('VerifyWindowIdentity(target, expectedPid)');
    expect(ilFailBlock![1]).toContain('if (recheck != 0) return recheck;');
    expect(ilFailBlock![1]).toContain('return 41;');
  });

  it('generates native VK key_press script with ordered down/up, 2-attempt KEYUP recovery, and no SendKeys', () => {
    const parsed = parseKeyChord('Ctrl+Shift+T');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const vk = translateKeyChordToWindowsVk(parsed.value);
    expect(vk.ok).toBe(true);
    if (!vk.ok) return;

    const script = buildWindowsKeyPressScript('12345', 777, vk.value);
    expect(script).not.toContain('WScript.Shell');
    expect(script).not.toContain('SendKeys');
    expect(script).not.toContain('AttachThreadInput');
    expect(script).toContain('WaitForStableForeground');
    expect(script).toContain('CheckDesktopAndKeyState');
    expect(script).toContain('RecoverChordKeyUps');
    expect(script).toContain('? 34 : 35;');
    expect(script).toContain('Array.Clear(inputs, 0, inputs.Length);');
    expect(script).toContain('EmitDiag(diag);');
    // Verify canonical order: Ctrl down (0x11), Shift down (0x10), T down (0x54), T up, Shift up, Ctrl up.
    const idx = [0, 1, 2, 3, 4, 5].map((i) => script.indexOf(`inputs[${i}] =`));
    expect(idx.every((n) => n > -1)).toBe(true);
    expect(script.slice(idx[0], idx[1])).toContain('wVk = 0x11, wScan = 0, dwFlags = 0');
    expect(script.slice(idx[1], idx[2])).toContain('wVk = 0x10, wScan = 0, dwFlags = 0');
    expect(script.slice(idx[2], idx[3])).toContain('wVk = 0x54, wScan = 0, dwFlags = 0');
    expect(script.slice(idx[3], idx[4])).toContain('wVk = 0x54, wScan = 0, dwFlags = ArcWin32Native.KEYEVENTF_KEYUP');
    expect(script.slice(idx[4], idx[5])).toContain('wVk = 0x10, wScan = 0, dwFlags = ArcWin32Native.KEYEVENTF_KEYUP');
    expect(script.slice(idx[5])).toContain('wVk = 0x11, wScan = 0, dwFlags = ArcWin32Native.KEYEVENTF_KEYUP');
  });
});
