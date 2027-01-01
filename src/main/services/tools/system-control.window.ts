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
