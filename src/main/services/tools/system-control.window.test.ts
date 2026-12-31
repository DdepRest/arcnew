import { describe, expect, it, vi } from 'vitest';
import {
  buildWindowsKeyPressScript,
  buildWindowsMouseScript,
  buildWindowsUnicodeTypeScript,
  createTargetWindowAdapter
} from './system-control.window';

describe('system-control.window', () => {
  it('captures and re-verifies Linux X11 active window and rejects self, closed, changed, and unfocused states', async () => {
    const runBinary = vi.fn();
    const adapter = createTargetWindowAdapter({
      runBinary,
      getPlatform: () => 'linux',
      getEnv: () => ({ DISPLAY: ':0' }),
      getCurrentPid: () => 500,
      readProcComm: async () => 'gedit\n'
    });

    runBinary.mockResolvedValueOnce('12345\n').mockResolvedValueOnce('500\n');
    expect(await adapter.captureActiveWindow()).toEqual({ ok: false, error: 'TARGET_WINDOW_IS_SELF' });

    runBinary.mockResolvedValueOnce('12345\n').mockResolvedValueOnce('777\n');
    const captured = await adapter.captureActiveWindow();
    expect(captured).toEqual({ ok: true, value: { platform: 'linux', windowId: '12345', pid: 777, appLabel: 'gedit' } });

    if (!captured.ok) return;
    runBinary.mockRejectedValueOnce(new Error('no window'));
    expect(await adapter.verifyAndFocusWindow(captured.value)).toEqual({ ok: false, error: 'TARGET_WINDOW_CLOSED' });

    runBinary.mockResolvedValueOnce('888\n');
    expect(await adapter.verifyAndFocusWindow(captured.value)).toEqual({ ok: false, error: 'TARGET_WINDOW_CHANGED' });

    runBinary.mockResolvedValueOnce('777\n').mockResolvedValueOnce('').mockResolvedValueOnce('99999\n');
    expect(await adapter.verifyAndFocusWindow(captured.value)).toEqual({ ok: false, error: 'TARGET_WINDOW_FOCUS_FAILED' });

    runBinary.mockResolvedValueOnce('777\n').mockResolvedValueOnce('').mockResolvedValueOnce('12345\n').mockResolvedValueOnce('777\n');
    expect(await adapter.verifyAndFocusWindow(captured.value)).toEqual({ ok: true, value: true });
  });

  it('fails closed on Wayland, missing DISPLAY, and macOS', async () => {
    const runBinary = vi.fn();
    const wayland = createTargetWindowAdapter({ runBinary, getPlatform: () => 'linux', getEnv: () => ({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }) });
    const noDisplay = createTargetWindowAdapter({ runBinary, getPlatform: () => 'linux', getEnv: () => ({}) });
    const mac = createTargetWindowAdapter({ runBinary, getPlatform: () => 'darwin', getEnv: () => ({}) });

    expect(await wayland.captureActiveWindow()).toEqual({ ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' });
    expect(await noDisplay.captureActiveWindow()).toEqual({ ok: false, error: 'X11_DISPLAY_UNAVAILABLE' });
    expect(await mac.captureActiveWindow()).toEqual({ ok: false, error: 'MACOS_TARGET_WINDOW_VERIFICATION_UNSUPPORTED' });
    expect(runBinary).not.toHaveBeenCalled();
  });

  it('generates Windows DPI script using SetThreadDpiAwarenessContext with single return after finally', () => {
    const script = buildWindowsMouseScript(-750, 450, true, 'double');
    expect(script).toContain('SetThreadDpiAwarenessContext(new IntPtr(-4))');
    expect(script).not.toContain('SetProcessDpiAwarenessContext');
    expect(script).not.toContain('SetProcessDPIAware');
    const tryMatch = script.match(/int result = 0;\s*try\s*\{([\s\S]*?)\}\s*catch/);
    expect(tryMatch).not.toBeNull();
    expect(tryMatch![1]).not.toMatch(/\breturn\b/);
    expect(script).toContain('result = 11;');
    expect(script).toContain('result = 12;');
    expect(script).toContain('return result;');
    expect(script).toContain('mouse_event(downFlag, 0, 0, 0, 0);');
  });

  it('generates static Windows Unicode SendInput script reading stdin with Array.Clear in finally', () => {
    const script = buildWindowsUnicodeTypeScript('12345', 777);
    expect(script).toContain('SendInput');
    expect(script).toContain('KEYEVENTF_UNICODE');
    expect(script).toContain('public struct InputUnion');
    expect(script).not.toContain('[FieldOffset(8)]');
    expect(script).not.toContain('WScript.Shell');
    expect(script).toContain('[Console]::In.ReadToEnd()');
    expect(script).toContain('if (sent != (uint)arr.Length) return 31;');
    expect(script).toContain('if (arr != null) Array.Clear(arr, 0, arr.Length);');
    expect(script).toContain('if (inputs != null) { inputs.Clear(); inputs = null; }');
    expect(script).toContain('Array.Clear(decodedBytes, 0, decodedBytes.Length);');
    expect(script).toContain('Array.Clear(decodedChars, 0, decodedChars.Length);');
    expect(script).toContain('IntPtr fg = GetForegroundWindow();');
  });

  it('generates Windows key_press script creating WScript.Shell before final focus check and sending inside one C# method', () => {
    const script = buildWindowsKeyPressScript('12345', 777, '%{F4}');
    expect(script).toContain('FocusAndSendKeys([long]12345, [uint32]777, \'%{F4}\')');
    const createIdx = script.indexOf('Activator.CreateInstance(shellType)');
    const focusIdx = script.indexOf('IntPtr fg = GetForegroundWindow();');
    const sendIdx = script.indexOf('InvokeMember("SendKeys"');
    expect(createIdx).toBeGreaterThan(-1);
    expect(focusIdx).toBeGreaterThan(createIdx);
    expect(sendIdx).toBeGreaterThan(focusIdx);
    expect(script).toContain('Marshal.FinalReleaseComObject(shell)');
    expect(script).not.toContain('New-Object -ComObject WScript.Shell');
  });
});
