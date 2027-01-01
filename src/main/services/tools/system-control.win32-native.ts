export const WIN32_GUARD_MODIFIER_VKS: readonly number[] = [
  0x11, 0xa2, 0xa3, // VK_CONTROL, VK_LCONTROL, VK_RCONTROL
  0x12, 0xa4, 0xa5, // VK_MENU, VK_LMENU, VK_RMENU
  0x10, 0xa0, 0xa1, // VK_SHIFT, VK_LSHIFT, VK_RSHIFT
  0x5b, 0x5c        // VK_LWIN, VK_RWIN
];

/**
 * Shared C# 5.0 P/Invoke structs, Win32 declarations, and native helpers
 * for Windows 11 SystemControl scripts (compatible with PowerShell 5.1 Add-Type).
 */
export function buildWin32NativeHelpersSource(): string {
  return `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class ArcWin32Native {
  public const uint INPUT_KEYBOARD = 1;
  public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;

  private const uint DESKTOP_READOBJECTS = 0x0001;
  private const uint DESKTOP_HOOKCONTROL = 0x0008;
  private const int UOI_NAME = 2;
  private const int UOI_IO = 6;
  private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  private const uint TOKEN_QUERY = 0x0008;
  private const int TOKEN_INTEGRITY_LEVEL = 25;
  private const uint CREATE_WAITABLE_TIMER_HIGH_RESOLUTION = 0x00000002;
  private const uint TIMER_ACCESS = 0x00100002; // SYNCHRONIZE | TIMER_MODIFY_STATE
  private const uint WAIT_OBJECT_0 = 0;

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

  public sealed class DiagState {
    public int Rc;
    public string InputKind;
    public int ScalarCount;
    public int ChunkCount;
    public int ChunksAttempted;
    public int ChunksAccepted;
    public int ExpectedEvents;
    public int AcceptedEvents;
    public long ElapsedMs;
    public string TimerMode = "none";
    public bool TimerFallbackUsed;
    public int WaitCount;
    public int MaxWaitMs;
    public int TotalWaitMs;
    public int WaitOverrunCount;
    public string IlCheck = "unverifiable";
  }

  public sealed class WaitTimer : IDisposable {
    private IntPtr _handle = IntPtr.Zero;
    private bool _usedHighRes;
    private bool _usedFallback;
    private int _waitCount;
    private int _maxWaitMs;
    private int _totalWaitMs;
    private int _overrunCount;

    public WaitTimer() {
      try {
        _handle = CreateWaitableTimerExW(IntPtr.Zero, null, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ACCESS);
      } catch {
        _handle = IntPtr.Zero;
      }
    }

    public int WaitCount { get { return _waitCount; } }
    public int MaxWaitMs { get { return _maxWaitMs; } }
    public int TotalWaitMs { get { return _totalWaitMs; } }
    public int WaitOverrunCount { get { return _overrunCount; } }
    public bool FallbackUsed { get { return _usedFallback; } }
    public string TimerMode {
      get {
        if (_waitCount == 0) return "none";
        if (_usedHighRes && _usedFallback) return "mixed";
        return _usedFallback ? "sleep_fallback" : "high_res_waitable";
      }
    }

    public void WaitMs(int ms) {
      if (ms <= 0) return;
      Stopwatch w = Stopwatch.StartNew();
      bool waitedHighRes = false;
      if (_handle != IntPtr.Zero) {
        long dueTime = -((long)ms * 10000L);
        if (SetWaitableTimer(_handle, ref dueTime, 0, IntPtr.Zero, IntPtr.Zero, false)) {
          uint waitRc = WaitForSingleObject(_handle, (uint)(ms + 50));
          if (waitRc == WAIT_OBJECT_0) {
            waitedHighRes = true;
            _usedHighRes = true;
          } else {
            CancelWaitableTimer(_handle);
          }
        } else {
          CancelWaitableTimer(_handle);
        }
      }
      if (!waitedHighRes) {
        _usedFallback = true;
        if (_handle != IntPtr.Zero) {
          CloseHandle(_handle);
          _handle = IntPtr.Zero;
        }
        int remaining = ms - (int)w.ElapsedMilliseconds;
        if (remaining > 0) Thread.Sleep(remaining);
      }
      w.Stop();
      int actual = (int)w.ElapsedMilliseconds;
      _waitCount++;
      _totalWaitMs += actual;
      if (actual > _maxWaitMs) _maxWaitMs = actual;
      if (actual > ms + 2) _overrunCount++;
    }

    public void Dispose() {
      if (_handle != IntPtr.Zero) {
        CancelWaitableTimer(_handle);
        CloseHandle(_handle);
        _handle = IntPtr.Zero;
      }
    }
  }

  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, [MarshalAs(UnmanagedType.LPArray), In] INPUT[] pInputs, int cbSize);

  [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseDesktop(IntPtr hDesktop);
  [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetThreadDesktop(uint dwThreadId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, IntPtr pvInfo, uint nLength, out uint lpnLengthNeeded);

  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr hObject);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateWaitableTimerExW(IntPtr lpTimerAttributes, string lpTimerName, uint dwFlags, uint dwDesiredAccess);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetWaitableTimer(IntPtr hTimer, ref long pDueTime, int lPeriod, IntPtr pfnCompletionRoutine, IntPtr lpArgToCompletionRoutine, bool fResume);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CancelWaitableTimer(IntPtr hTimer);
  [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, uint TokenInformationLength, out uint ReturnLength);
  [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthorityCount(IntPtr pSid);
  [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthority(IntPtr pSid, uint nSubAuthority);

  private static string ReadDesktopName(IntPtr hDesktop) {
    uint needed = 0;
    GetUserObjectInformationW(hDesktop, UOI_NAME, IntPtr.Zero, 0, out needed);
    if (needed == 0 || needed > 4096) return null;
    IntPtr buf = Marshal.AllocHGlobal((int)needed);
    try {
      uint dummy = 0;
      if (!GetUserObjectInformationW(hDesktop, UOI_NAME, buf, needed, out dummy)) return null;
      return Marshal.PtrToStringUni(buf);
    } finally {
      Marshal.FreeHGlobal(buf);
    }
  }

  private static bool ReadDesktopIsIo(IntPtr hDesktop) {
    IntPtr buf = Marshal.AllocHGlobal(4);
    try {
      uint dummy = 0;
      if (!GetUserObjectInformationW(hDesktop, UOI_IO, buf, 4, out dummy)) return false;
      return Marshal.ReadInt32(buf) != 0;
    } finally {
      Marshal.FreeHGlobal(buf);
    }
  }

  private static bool TryReadIntegrityLevel(IntPtr hProcess, out uint rid) {
    rid = 0;
    IntPtr hToken = IntPtr.Zero;
    IntPtr buf = IntPtr.Zero;
    try {
      if (!OpenProcessToken(hProcess, TOKEN_QUERY, out hToken) || hToken == IntPtr.Zero) return false;
      uint needed = 0;
      GetTokenInformation(hToken, TOKEN_INTEGRITY_LEVEL, IntPtr.Zero, 0, out needed);
      if (needed == 0 || needed > 4096) return false;
      buf = Marshal.AllocHGlobal((int)needed);
      uint dummy = 0;
      if (!GetTokenInformation(hToken, TOKEN_INTEGRITY_LEVEL, buf, needed, out dummy)) return false;
      IntPtr pSid = Marshal.ReadIntPtr(buf);
      if (pSid == IntPtr.Zero) return false;
      IntPtr pCount = GetSidSubAuthorityCount(pSid);
      if (pCount == IntPtr.Zero) return false;
      byte count = Marshal.ReadByte(pCount);
      if (count == 0) return false;
      IntPtr pRid = GetSidSubAuthority(pSid, (uint)(count - 1));
      if (pRid == IntPtr.Zero) return false;
      rid = (uint)Marshal.ReadInt32(pRid);
      return true;
    } finally {
      if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf);
      if (hToken != IntPtr.Zero) CloseHandle(hToken);
    }
  }

  public static int VerifyWindowIdentity(IntPtr target, uint expectedPid) {
    if (target == IntPtr.Zero || expectedPid == 0 || !IsWindow(target)) return 20;
    uint actualPid = 0;
    GetWindowThreadProcessId(target, out actualPid);
    if (actualPid == 0) return 20;
    if (actualPid != expectedPid) return 21;
    return 0;
  }

  public static int CheckDesktopAndKeyState(IntPtr target, uint expectedPid, ushort[] vksToCheck, out string ilCheck) {
    ilCheck = "unverifiable";
    int winRc = VerifyWindowIdentity(target, expectedPid);
    if (winRc != 0) return winRc;

    // A & B & C: Verify input desktop access, UOI_IO (primary), and UOI_NAME (supplementary filter).
    IntPtr hInputDesktop = IntPtr.Zero;
    try {
      hInputDesktop = OpenInputDesktop(0, false, DESKTOP_HOOKCONTROL | DESKTOP_READOBJECTS);
      if (hInputDesktop == IntPtr.Zero) return 37;
      // Do NOT close hThreadDesktop returned by GetThreadDesktop.
      IntPtr hThreadDesktop = GetThreadDesktop(GetCurrentThreadId());
      if (hThreadDesktop == IntPtr.Zero) return 37;
      if (!ReadDesktopIsIo(hThreadDesktop)) return 37;
      string inputName = ReadDesktopName(hInputDesktop);
      string threadName = ReadDesktopName(hThreadDesktop);
      if (string.IsNullOrEmpty(inputName) || string.IsNullOrEmpty(threadName)) return 37;
      if (!string.Equals(inputName, threadName, StringComparison.OrdinalIgnoreCase)) return 37;
    } finally {
      if (hInputDesktop != IntPtr.Zero) CloseDesktop(hInputDesktop);
    }

    // D: Compare current and target Integrity Levels. Never classify ERROR_ACCESS_DENIED as elevated UIPI.
    uint selfIl = 0;
    if (!TryReadIntegrityLevel(GetCurrentProcess(), out selfIl)) {
      ilCheck = "unverifiable";
      return 41;
    }
    IntPtr hTargetProc = IntPtr.Zero;
    try {
      hTargetProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, expectedPid);
      if (hTargetProc == IntPtr.Zero) {
        int recheck = VerifyWindowIdentity(target, expectedPid);
        if (recheck != 0) return recheck;
        ilCheck = "unverifiable";
        return 41;
      }
      uint targetIl = 0;
      if (!TryReadIntegrityLevel(hTargetProc, out targetIl)) {
        int recheck = VerifyWindowIdentity(target, expectedPid);
        if (recheck != 0) return recheck;
        ilCheck = "unverifiable";
        return 41;
      }
      if (targetIl > selfIl) {
        ilCheck = "elevated_uipi";
        return 40;
      }
      ilCheck = "ok";
    } finally {
      if (hTargetProc != IntPtr.Zero) CloseHandle(hTargetProc);
    }

    for (int i = 0; i < vksToCheck.Length; i++) {
      if ((GetAsyncKeyState((int)vksToCheck[i]) & 0x8000) != 0) return 33;
    }
    return 0;
  }

  public static int WaitForStableForeground(IntPtr target, uint expectedPid, int stableMs, int deadlineMs, WaitTimer timer) {
    int winRc = VerifyWindowIdentity(target, expectedPid);
    if (winRc != 0) return winRc;
    SetForegroundWindow(target);
    Stopwatch total = Stopwatch.StartNew();
    long matchStart = -1;
    while (total.ElapsedMilliseconds < deadlineMs) {
      winRc = VerifyWindowIdentity(target, expectedPid);
      if (winRc != 0) return winRc;
      IntPtr fg = GetForegroundWindow();
      if (fg == target) {
        uint fgPid = 0;
        GetWindowThreadProcessId(fg, out fgPid);
        if (fgPid != expectedPid) return 21;
        long now = total.ElapsedMilliseconds;
        if (matchStart < 0) matchStart = now;
        if ((now - matchStart) >= stableMs) return 0;
      } else {
        matchStart = -1;
      }
      int remaining = deadlineMs - (int)total.ElapsedMilliseconds;
      if (remaining <= 0) break;
      timer.WaitMs(remaining < 10 ? remaining : 10);
    }
    return 22;
  }

  public static void EmitDiag(DiagState s) {
    StringBuilder sb = new StringBuilder(384);
    sb.Append("ARC_WIN32_DIAG:{");
    sb.Append("\\\"version\\\":1");
    sb.Append(",\\\"rc\\\":").Append(s.Rc.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"inputKind\\\":\\\"").Append(s.InputKind).Append("\\\"");
    sb.Append(",\\\"scalarCount\\\":").Append(s.ScalarCount.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"chunkCount\\\":").Append(s.ChunkCount.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"chunksAttempted\\\":").Append(s.ChunksAttempted.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"chunksAccepted\\\":").Append(s.ChunksAccepted.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"expectedEvents\\\":").Append(s.ExpectedEvents.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"acceptedEvents\\\":").Append(s.AcceptedEvents.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"elapsedMs\\\":").Append(s.ElapsedMs.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"timerMode\\\":\\\"").Append(s.TimerMode).Append("\\\"");
    sb.Append(",\\\"timerFallbackUsed\\\":").Append(s.TimerFallbackUsed ? "true" : "false");
    sb.Append(",\\\"waitCount\\\":").Append(s.WaitCount.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"maxWaitMs\\\":").Append(s.MaxWaitMs.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"totalWaitMs\\\":").Append(s.TotalWaitMs.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"waitOverrunCount\\\":").Append(s.WaitOverrunCount.ToString(CultureInfo.InvariantCulture));
    sb.Append(",\\\"ilCheck\\\":\\\"").Append(s.IlCheck).Append("\\\"}");
    Console.WriteLine(sb.ToString());
  }
}
`;
}
