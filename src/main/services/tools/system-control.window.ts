import fs from 'fs/promises';
import {
  ClickType,
  isLinuxWaylandSession,
  sanitizeAppLabel,
  ValidationResult
} from './system-control.input';

export interface TypeTextTargetWindow {
  platform: 'win32' | 'linux';
  windowId: string;
  pid: number;
  appLabel: string;
}

export interface SystemControlTargetWindowAdapter {
  captureActiveWindow: () => Promise<ValidationResult<TypeTextTargetWindow>>;
  verifyAndFocusWindow: (target: TypeTextTargetWindow) => Promise<ValidationResult<true>>;
}

export type RunBinaryFn = (file: string, args: string[]) => Promise<string>;

export function encodePowerShellScript(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function buildWindowsMouseScript(
  physX: number,
  physY: number,
  doClick: boolean,
  clickType: ClickType
): string {
  const downFlag = clickType === 'right' ? '0x0008' : clickType === 'middle' ? '0x0020' : '0x0002';
  const upFlag = clickType === 'right' ? '0x0010' : clickType === 'middle' ? '0x0040' : '0x0004';
  const isDouble = clickType === 'double' ? 'true' : 'false';
  const doClickLiteral = doClick ? 'true' : 'false';

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ArcMouse {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);

  public static int MoveAndMaybeClick(int x, int y, bool doClick, uint downFlag, uint upFlag, bool isDouble) {
    IntPtr prev;
    try {
      prev = SetThreadDpiAwarenessContext(new IntPtr(-4));
    } catch (EntryPointNotFoundException) {
      return 10;
    } catch (DllNotFoundException) {
      return 10;
    }
    if (prev == IntPtr.Zero) return 10;

    int result = 0;
    try {
      if (!SetCursorPos(x, y)) {
        result = 11;
      } else if (doClick) {
        mouse_event(downFlag, 0, 0, 0, 0);
        mouse_event(upFlag, 0, 0, 0, 0);
        if (isDouble) {
          mouse_event(downFlag, 0, 0, 0, 0);
          mouse_event(upFlag, 0, 0, 0, 0);
        }
      }
    } catch {
      result = 11;
    } finally {
      try {
        if (SetThreadDpiAwarenessContext(prev) == IntPtr.Zero) {
          result = 12;
        }
      } catch {
        result = 12;
      }
    }
    return result;
  }
}
"@
$rc = [ArcMouse]::MoveAndMaybeClick(${Math.trunc(physX)}, ${Math.trunc(physY)}, $${doClickLiteral}, ${downFlag}, ${upFlag}, $${isDouble})
exit $rc
`;
}

export function buildWindowsCaptureActiveWindowScript(): string {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ArcWinQuery {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
}
"@
$hwnd = [ArcWinQuery]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { exit 20 }
[uint32]$procId = 0
[void][ArcWinQuery]::GetWindowThreadProcessId($hwnd, [ref]$procId)
if ($procId -eq 0) { exit 20 }
$procName = ''
try { $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { $procName = 'app' }
Write-Output "$($hwnd.ToInt64())|$procId|$procName"
`;
}

export function buildWindowsUnicodeTypeScript(targetHwnd: string, targetPid: number): string {
  const safeHwnd = /^\d+$/.test(targetHwnd) ? targetHwnd : '0';
  const safePid = Number.isInteger(targetPid) && targetPid > 0 ? targetPid : 0;

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class ArcUnicodeInput {
  private const uint INPUT_KEYBOARD = 1;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const uint KEYEVENTF_UNICODE = 0x0004;

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct HARDWAREINPUT {
    public uint uMsg; public ushort wParamL; public ushort wParamH;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
  }

  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", SetLastError = true)]
  private static extern uint SendInput(uint nInputs, [MarshalAs(UnmanagedType.LPArray), In] INPUT[] pInputs, int cbSize);

  public static int FocusAndSendUnicodeBase64(long hwndVal, uint expectedPid, string base64Text) {
    if (hwndVal <= 0 || expectedPid == 0) return 20;
    if (string.IsNullOrEmpty(base64Text) || base64Text.Length > 8000) return 30;

    byte[] decodedBytes = null;
    char[] decodedChars = null;
    List<INPUT> inputs = null;
    INPUT[] arr = null;
    try {
      decodedBytes = Convert.FromBase64String(base64Text);
      if (decodedBytes.Length == 0 || (decodedBytes.Length % 2) != 0) return 30;
      decodedChars = Encoding.Unicode.GetChars(decodedBytes);
      if (decodedChars.Length == 0 || decodedChars.Length > 2000) return 30;

      for (int i = 0; i < decodedChars.Length; i++) {
        char c = decodedChars[i];
        if (c <= 0x1F || c == 0x7F) return 30;
        if (char.IsHighSurrogate(c)) {
          if (i + 1 >= decodedChars.Length || !char.IsLowSurrogate(decodedChars[i + 1])) return 30;
          i++;
        } else if (char.IsLowSurrogate(c)) {
          return 30;
        }
      }

      IntPtr target = new IntPtr(hwndVal);
      if (!IsWindow(target)) return 20;
      uint actualPid = 0;
      GetWindowThreadProcessId(target, out actualPid);
      if (actualPid != expectedPid) return 21;

      SetForegroundWindow(target);
      IntPtr fg = GetForegroundWindow();
      if (fg != target) return 22;
      uint fgPid = 0;
      GetWindowThreadProcessId(fg, out fgPid);
      if (fgPid != expectedPid) return 21;

      inputs = new List<INPUT>(decodedChars.Length * 2);
      for (int i = 0; i < decodedChars.Length; i++) {
        ushort unit = decodedChars[i];
        inputs.Add(new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = KEYEVENTF_UNICODE, time = 0, dwExtraInfo = IntPtr.Zero } } });
        inputs.Add(new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time = 0, dwExtraInfo = IntPtr.Zero } } });
      }
      arr = inputs.ToArray();
      uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
      if (sent != (uint)arr.Length) return 31;
      return 0;
    } catch (FormatException) {
      return 30;
    } finally {
      if (arr != null) Array.Clear(arr, 0, arr.Length);
      if (inputs != null) { inputs.Clear(); inputs = null; }
      if (decodedBytes != null) Array.Clear(decodedBytes, 0, decodedBytes.Length);
      if (decodedChars != null) Array.Clear(decodedChars, 0, decodedChars.Length);
    }
  }
}
"@
$b64 = [Console]::In.ReadToEnd()
if ($null -eq $b64) { exit 30 }
$b64 = $b64.Trim()
$rc = [ArcUnicodeInput]::FocusAndSendUnicodeBase64([long]${safeHwnd}, [uint32]${safePid}, $b64)
exit $rc
`;
}

export function buildWindowsKeyPressScript(targetHwnd: string, targetPid: number, sendKeysSeq: string): string {
  const safeHwnd = /^\d+$/.test(targetHwnd) ? targetHwnd : '0';
  const safePid = Number.isInteger(targetPid) && targetPid > 0 ? targetPid : 0;
  const escapedSeq = sendKeysSeq.replace(/'/g, "''");

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Reflection;
using System.Runtime.InteropServices;
public static class ArcWinFocus {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  public static int FocusAndSendKeys(long hwndVal, uint expectedPid, string sendKeysSeq) {
    if (hwndVal <= 0 || expectedPid == 0) return 20;
    IntPtr target = new IntPtr(hwndVal);
    if (!IsWindow(target)) return 20;
    uint actualPid = 0;
    GetWindowThreadProcessId(target, out actualPid);
    if (actualPid != expectedPid) return 21;
    Type shellType = Type.GetTypeFromProgID("WScript.Shell");
    if (shellType == null) return 23;
    object shell = null;
    try {
      shell = Activator.CreateInstance(shellType);
      if (shell == null) return 23;
      SetForegroundWindow(target);
      IntPtr fg = GetForegroundWindow();
      if (fg != target) return 22;
      uint fgPid = 0;
      GetWindowThreadProcessId(fg, out fgPid);
      if (fgPid != expectedPid) return 21;
      shellType.InvokeMember("SendKeys", BindingFlags.InvokeMethod, null, shell, new object[] { sendKeysSeq });
      return 0;
    } finally {
      if (shell != null && Marshal.IsComObject(shell)) Marshal.FinalReleaseComObject(shell);
    }
  }
}
"@
$rc = [ArcWinFocus]::FocusAndSendKeys([long]${safeHwnd}, [uint32]${safePid}, '${escapedSeq}')
exit $rc
`;
}

export function createTargetWindowAdapter(deps: {
  runBinary: RunBinaryFn;
  getPlatform: () => NodeJS.Platform;
  getEnv: () => NodeJS.ProcessEnv;
  getCurrentPid?: () => number;
  readProcComm?: (pid: number) => Promise<string>;
}): SystemControlTargetWindowAdapter {
  const getCurrentPid = deps.getCurrentPid ?? (() => process.pid);
  const readProcComm = deps.readProcComm ?? ((pid: number) => fs.readFile(`/proc/${pid}/comm`, 'utf8'));

  return {
    async captureActiveWindow(): Promise<ValidationResult<TypeTextTargetWindow>> {
      const platform = deps.getPlatform();
      const env = deps.getEnv();

      if (platform === 'darwin') {
        return { ok: false, error: 'MACOS_TARGET_WINDOW_VERIFICATION_UNSUPPORTED' };
      }

      if (platform === 'win32') {
        try {
          const out = (await deps.runBinary('powershell.exe', [
            '-NoProfile',
            '-EncodedCommand',
            encodePowerShellScript(buildWindowsCaptureActiveWindowScript())
          ])).trim();
          const [windowId, pidRaw, ...labelParts] = out.split('|');
          const pid = Number.parseInt(pidRaw || '', 10);
          if (!/^\d+$/.test(windowId || '') || !Number.isInteger(pid) || pid <= 0) {
            return { ok: false, error: 'TARGET_WINDOW_UNAVAILABLE' };
          }
          if (pid === getCurrentPid()) return { ok: false, error: 'TARGET_WINDOW_IS_SELF' };
          return {
            ok: true,
            value: { platform: 'win32', windowId, pid, appLabel: sanitizeAppLabel(labelParts.join('|')) }
          };
        } catch {
          return { ok: false, error: 'TARGET_WINDOW_UNAVAILABLE' };
        }
      }

      if (isLinuxWaylandSession(env)) return { ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' };
      if (!env.DISPLAY || !env.DISPLAY.trim()) return { ok: false, error: 'X11_DISPLAY_UNAVAILABLE' };

      try {
        const windowId = (await deps.runBinary('xdotool', ['getactivewindow'])).trim();
        if (!/^\d+$/.test(windowId)) return { ok: false, error: 'TARGET_WINDOW_UNAVAILABLE' };
        const pidRaw = (await deps.runBinary('xdotool', ['getwindowpid', windowId])).trim();
        const pid = Number.parseInt(pidRaw, 10);
        if (!Number.isInteger(pid) || pid <= 0) return { ok: false, error: 'TARGET_WINDOW_UNAVAILABLE' };
        if (pid === getCurrentPid()) return { ok: false, error: 'TARGET_WINDOW_IS_SELF' };
        let rawLabel = 'app';
        try { rawLabel = await readProcComm(pid); } catch { rawLabel = 'app'; }
        return {
          ok: true,
          value: { platform: 'linux', windowId, pid, appLabel: sanitizeAppLabel(rawLabel) }
        };
      } catch {
        return { ok: false, error: 'TARGET_WINDOW_UNAVAILABLE' };
      }
    },

    async verifyAndFocusWindow(target: TypeTextTargetWindow): Promise<ValidationResult<true>> {
      const platform = deps.getPlatform();
      if (platform === 'darwin') {
        return { ok: false, error: 'MACOS_TARGET_WINDOW_VERIFICATION_UNSUPPORTED' };
      }
      if (platform === 'win32') {
        // Windows performs IsWindow + PID + SetForegroundWindow + GetForegroundWindow inside the same native script.
        return { ok: true, value: true };
      }
      const env = deps.getEnv();
      if (isLinuxWaylandSession(env)) return { ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' };
      if (!env.DISPLAY || !env.DISPLAY.trim()) return { ok: false, error: 'X11_DISPLAY_UNAVAILABLE' };

      let currentPidRaw = '';
      try {
        currentPidRaw = (await deps.runBinary('xdotool', ['getwindowpid', target.windowId])).trim();
      } catch {
        return { ok: false, error: 'TARGET_WINDOW_CLOSED' };
      }
      const currentPid = Number.parseInt(currentPidRaw, 10);
      if (!Number.isInteger(currentPid) || currentPid <= 0) return { ok: false, error: 'TARGET_WINDOW_CLOSED' };
      if (currentPid !== target.pid) return { ok: false, error: 'TARGET_WINDOW_CHANGED' };

      try {
        await deps.runBinary('xdotool', ['windowactivate', '--sync', target.windowId]);
        const activeId = (await deps.runBinary('xdotool', ['getactivewindow'])).trim();
        if (activeId !== target.windowId) return { ok: false, error: 'TARGET_WINDOW_FOCUS_FAILED' };
        const activePidRaw = (await deps.runBinary('xdotool', ['getwindowpid', activeId])).trim();
        const activePid = Number.parseInt(activePidRaw, 10);
        if (activePid !== target.pid) return { ok: false, error: 'TARGET_WINDOW_CHANGED' };
      } catch {
        return { ok: false, error: 'TARGET_WINDOW_FOCUS_FAILED' };
      }
      return { ok: true, value: true };
    }
  };
}
