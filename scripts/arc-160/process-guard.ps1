<#
.SYNOPSIS
  ARC-160 Win32 handle-bound Process Guard.
.DESCRIPTION
  Inspects and terminates strictly campaign-owned Windows processes by validated OS handle.
  Uses OpenProcess -> QueryFullProcessImageNameW -> GetProcessTimes -> WaitForSingleObject
  -> TerminateProcess (same handle) -> WaitForSingleObject -> GetExitCodeProcess -> CloseHandle.
  Never uses taskkill /IM, taskkill /T, or broad Stop-Process.
#>
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("inspect", "terminate")]
  [string]$Action,
  [Parameter(Mandatory = $true)]
  [int]$TargetPid,
  [string]$ExpectedCreatedAtTicks = "",
  [string]$ExpectedImagePath = "",
  [string]$ExpectedCmdSubstring = "",
  [int]$ExitCode = 1,
  [int]$WaitMs = 8000
)

$ErrorActionPreference = "Stop"

if ($IsLinux -or $IsMacOS) {
  $out = [ordered]@{
    ok = $false
    pid = $TargetPid
    alive = $false
    outcome = "ERROR"
    exitCode = $null
    imagePath = $null
    createdAtTicks = $null
    commandLine = $null
    parentPid = $null
    error = "WIN32_REQUIRED"
  }
  $out | ConvertTo-Json -Compress
  exit 0
}

$nativeCode = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class Arc160Win32Guard {
  public const uint PROCESS_TERMINATE = 0x0001;
  public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  public const uint SYNCHRONIZE = 0x00100000;
  public const uint WAIT_OBJECT_0 = 0x00000000;
  public const uint WAIT_TIMEOUT = 0x00000102;

  [StructLayout(LayoutKind.Sequential)]
  public struct FILETIME {
    public uint dwLowDateTime;
    public uint dwHighDateTime;
    public ulong ToUInt64() {
      return (((ulong)dwHighDateTime) << 32) | (ulong)dwLowDateTime;
    }
  }

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint flags, StringBuilder exeName, ref uint size);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetProcessTimes(IntPtr hProcess, out FILETIME creationTime, out FILETIME exitTime, out FILETIME kernelTime, out FILETIME userTime);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  public static string GetImagePath(IntPtr hProcess) {
    uint capacity = 32768;
    StringBuilder sb = new StringBuilder((int)capacity);
    if (!QueryFullProcessImageNameW(hProcess, 0, sb, ref capacity)) return null;
    return sb.ToString();
  }

  public static string GetCreationTicks(IntPtr hProcess) {
    FILETIME c, e, k, u;
    if (!GetProcessTimes(hProcess, out c, out e, out k, out u)) return null;
    return c.ToUInt64().ToString();
  }

  public static long GetCpuTimeMs(IntPtr hProcess) {
    FILETIME c, e, k, u;
    if (!GetProcessTimes(hProcess, out c, out e, out k, out u)) return -1;
    ulong total100ns = k.ToUInt64() + u.ToUInt64();
    return (long)(total100ns / 10000UL);
  }
}
"@

if (-not ("Arc160Win32Guard" -as [type])) {
  Add-Type -TypeDefinition $nativeCode -Language CSharp
}

function Get-CorroboratingCim {
  param([int]$ProcessIdValue)
  try {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessIdValue" -ErrorAction SilentlyContinue
    if ($null -eq $cim) { return $null }
    return [ordered]@{
      commandLine = [string]$cim.CommandLine
      parentPid = [int]$cim.ParentProcessId
    }
  } catch {
    return $null
  }
}

function Get-ResourceCounters {
  param([int]$ProcessIdValue)
  try {
    $gp = Get-Process -Id $ProcessIdValue -ErrorAction SilentlyContinue
    if ($null -eq $gp) { return $null }
    return [ordered]@{
      privateMemoryMb = [math]::Round(($gp.PrivateMemorySize64 / 1MB), 2)
      handleCount = [int]$gp.HandleCount
      threadCount = [int]$gp.Threads.Count
    }
  } catch {
    return $null
  }
}

$desiredAccess = [Arc160Win32Guard]::PROCESS_QUERY_LIMITED_INFORMATION -bor [Arc160Win32Guard]::SYNCHRONIZE
if ($Action -eq "terminate") {
  $desiredAccess = $desiredAccess -bor [Arc160Win32Guard]::PROCESS_TERMINATE
}

$handle = [Arc160Win32Guard]::OpenProcess($desiredAccess, $false, [uint32]$TargetPid)
if ($handle -eq [IntPtr]::Zero) {
  $lastErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($Action -eq "inspect") {
    # Only ERROR_INVALID_PARAMETER (87) proves the PID does not exist.
    # ERROR_ACCESS_DENIED (5) and all other failures MUST return ok=$false (indeterminate).
    $confirmedNotFound = ($lastErr -eq 87)
    $res = [ordered]@{
      ok = $confirmedNotFound
      pid = $TargetPid
      alive = $false
      indeterminate = (-not $confirmedNotFound)
      imagePath = $null
      createdAtTicks = $null
      commandLine = $null
      parentPid = $null
      error = if ($confirmedNotFound) { $null } else { "WIN32_ERROR_$lastErr" }
    }
  } else {
    $outcome = if ($lastErr -eq 5) { "ACCESS_DENIED" } elseif ($lastErr -eq 87) { "ALREADY_EXITED" } else { "ERROR" }
    $res = [ordered]@{
      ok = ($outcome -eq "ALREADY_EXITED")
      pid = $TargetPid
      outcome = $outcome
      exitCode = $null
      error = if ($lastErr -eq 87) { $null } else { "WIN32_ERROR_$lastErr" }
    }
  }
  $res | ConvertTo-Json -Compress
  exit 0
}

try {
  $imagePath = [Arc160Win32Guard]::GetImagePath($handle)
  $createdTicks = [Arc160Win32Guard]::GetCreationTicks($handle)
  $waitNow = [Arc160Win32Guard]::WaitForSingleObject($handle, 0)
  $waitFailedVal = [uint32]0xFFFFFFFF
  if ($waitNow -eq $waitFailedVal) {
    $waitErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $res = [ordered]@{
      ok = $false
      pid = $TargetPid
      alive = $false
      indeterminate = $true
      imagePath = $imagePath
      createdAtTicks = $createdTicks
      commandLine = $null
      parentPid = $null
      error = "WAIT_FAILED_$waitErr"
    }
    $res | ConvertTo-Json -Compress
    exit 0
  }
  $alive = ($waitNow -eq [Arc160Win32Guard]::WAIT_TIMEOUT)
  $corrob = Get-CorroboratingCim -ProcessIdValue $TargetPid

  if ($Action -eq "inspect") {
    if ($alive -and [string]::IsNullOrWhiteSpace($createdTicks)) {
      $res = [ordered]@{
        ok = $false
        pid = $TargetPid
        alive = $true
        indeterminate = $true
        imagePath = $imagePath
        createdAtTicks = $null
        commandLine = if ($null -ne $corrob) { $corrob.commandLine } else { $null }
        parentPid = if ($null -ne $corrob) { $corrob.parentPid } else { $null }
        error = "GET_PROCESS_TIMES_FAILED"
      }
      $res | ConvertTo-Json -Compress
      exit 0
    }
    $counters = if ($alive) { Get-ResourceCounters -ProcessIdValue $TargetPid } else { $null }
    $cpuMs = if ($alive) { [Arc160Win32Guard]::GetCpuTimeMs($handle) } else { -1 }
    $res = [ordered]@{
      ok = $true
      pid = $TargetPid
      alive = $alive
      indeterminate = $false
      imagePath = $imagePath
      createdAtTicks = $createdTicks
      commandLine = if ($null -ne $corrob) { $corrob.commandLine } else { $null }
      parentPid = if ($null -ne $corrob) { $corrob.parentPid } else { $null }
      privateMemoryMb = if ($null -ne $counters) { $counters.privateMemoryMb } else { 0 }
      handleCount = if ($null -ne $counters) { $counters.handleCount } else { 0 }
      threadCount = if ($null -ne $counters) { $counters.threadCount } else { 0 }
      cpuTimeMs = if ($cpuMs -ge 0) { $cpuMs } else { $null }
      cpuCount = [Environment]::ProcessorCount
    }
    $res | ConvertTo-Json -Compress
    exit 0
  }

  # Action: terminate (strictly on the SAME validated handle)
  if (-not $alive) {
    [uint32]$exitedCode = 0
    [void][Arc160Win32Guard]::GetExitCodeProcess($handle, [ref]$exitedCode)
    $res = [ordered]@{ ok = $true; pid = $TargetPid; outcome = "ALREADY_EXITED"; exitCode = [int]$exitedCode }
    $res | ConvertTo-Json -Compress
    exit 0
  }

  if ([string]::IsNullOrWhiteSpace($ExpectedCreatedAtTicks) -or $createdTicks -ne $ExpectedCreatedAtTicks) {
    $res = [ordered]@{ ok = $false; pid = $TargetPid; outcome = "IDENTITY_MISMATCH"; exitCode = $null; error = "CREATION_TIME_MISMATCH" }
    $res | ConvertTo-Json -Compress
    exit 0
  }

  if (-not [string]::IsNullOrWhiteSpace($ExpectedImagePath)) {
    $normExpected = [System.IO.Path]::GetFullPath($ExpectedImagePath).ToLowerInvariant()
    $normActual = if ($null -ne $imagePath) { [System.IO.Path]::GetFullPath($imagePath).ToLowerInvariant() } else { "" }
    if ($normExpected -ne $normActual) {
      $res = [ordered]@{ ok = $false; pid = $TargetPid; outcome = "IDENTITY_MISMATCH"; exitCode = $null; error = "IMAGE_PATH_MISMATCH" }
      $res | ConvertTo-Json -Compress
      exit 0
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($ExpectedCmdSubstring)) {
    $cmdLine = if ($null -ne $corrob) { $corrob.commandLine } else { "" }
    if ([string]::IsNullOrEmpty($cmdLine) -or $cmdLine.ToLowerInvariant().IndexOf($ExpectedCmdSubstring.ToLowerInvariant()) -lt 0) {
      $res = [ordered]@{ ok = $false; pid = $TargetPid; outcome = "IDENTITY_MISMATCH"; exitCode = $null; error = "CMDLINE_CORROBORATION_MISMATCH" }
      $res | ConvertTo-Json -Compress
      exit 0
    }
  }

  $terminated = [Arc160Win32Guard]::TerminateProcess($handle, [uint32]$ExitCode)
  if (-not $terminated) {
    $errCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $res = [ordered]@{ ok = $false; pid = $TargetPid; outcome = "ERROR"; exitCode = $null; error = "TERMINATE_WIN32_ERROR_$errCode" }
    $res | ConvertTo-Json -Compress
    exit 0
  }

  $waitAfter = [Arc160Win32Guard]::WaitForSingleObject($handle, [uint32]$WaitMs)
  [uint32]$finalCode = 0
  [void][Arc160Win32Guard]::GetExitCodeProcess($handle, [ref]$finalCode)
  $okExit = ($waitAfter -eq [Arc160Win32Guard]::WAIT_OBJECT_0)
  $res = [ordered]@{
    ok = $okExit
    pid = $TargetPid
    outcome = if ($okExit) { "TERMINATED" } else { "ERROR" }
    exitCode = [int]$finalCode
    error = if ($okExit) { $null } else { "WAIT_AFTER_TERMINATE_TIMEOUT" }
  }
  $res | ConvertTo-Json -Compress
} finally {
  [void][Arc160Win32Guard]::CloseHandle($handle)
}
