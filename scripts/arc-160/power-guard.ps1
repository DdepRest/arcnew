<#
.SYNOPSIS
  ARC-160 temporary Windows sleep prevention helper (Power Guard).
.DESCRIPTION
  Calls SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) without requiring
  display-on state and without modifying permanent Windows power settings.
  Releases execution state back to ES_CONTINUOUS on normal or abnormal exit.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$StopFilePath,
  [string]$StateFilePath = "",
  [int]$MaxHours = 14
)

$ErrorActionPreference = "Stop"

if ($IsLinux -or $IsMacOS) {
  throw "power-guard.ps1 requires Windows."
}

$sig = @"
using System;
using System.Runtime.InteropServices;

public static class Arc160PowerGuard {
  public const uint ES_CONTINUOUS = 0x80000000;
  public const uint ES_SYSTEM_REQUIRED = 0x00000001;

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
"@

if (-not ("Arc160PowerGuard" -as [type])) {
  Add-Type -TypeDefinition $sig -Language CSharp
}

$deadline = (Get-Date).AddHours([math]::Max(1, [math]::Min($MaxHours, 24)))
$stateFlags = [Arc160PowerGuard]::ES_CONTINUOUS -bor [Arc160PowerGuard]::ES_SYSTEM_REQUIRED

try {
  $prev = [Arc160PowerGuard]::SetThreadExecutionState($stateFlags)
  if (-not [string]::IsNullOrWhiteSpace($StateFilePath)) {
    $parent = Split-Path -Parent $StateFilePath
    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    $record = [ordered]@{
      pid = $PID
      active = $true
      previousState = $prev
      startedAt = (Get-Date).ToString("o")
      stopFilePath = $StopFilePath
    }
    $record | ConvertTo-Json | Set-Content -Path $StateFilePath -Encoding UTF8
  }

  while ((Get-Date) -lt $deadline) {
    if (Test-Path -Path $StopFilePath) {
      break
    }
    [void][Arc160PowerGuard]::SetThreadExecutionState($stateFlags)
    Start-Sleep -Seconds 30
  }
} finally {
  [void][Arc160PowerGuard]::SetThreadExecutionState([Arc160PowerGuard]::ES_CONTINUOUS)
  if (-not [string]::IsNullOrWhiteSpace($StateFilePath)) {
    try {
      $done = [ordered]@{
        pid = $PID
        active = $false
        releasedAt = (Get-Date).ToString("o")
      }
      $done | ConvertTo-Json | Set-Content -Path $StateFilePath -Encoding UTF8
    } catch {}
  }
}
