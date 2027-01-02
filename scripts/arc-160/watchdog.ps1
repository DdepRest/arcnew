<#
.SYNOPSIS
  ARC-160 independent Watchdog process.
.DESCRIPTION
  Monitors Supervisor OS handle identity and atomic heartbeat file.
  Distinguishes slow operations from a genuine hang (configurable grace window).
  On Supervisor crash or prolonged hang: writes emergency report, records surviving
  owned processes, performs verified handle-bound cleanup attributed to watchdog,
  and signals Power Guard to release execution state.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$CampaignRoot,
  [Parameter(Mandatory = $true)]
  [string]$CampaignId,
  [Parameter(Mandatory = $true)]
  [int]$SupervisorPid,
  [Parameter(Mandatory = $true)]
  [string]$SupervisorCreatedAtTicks,
  [Parameter(Mandatory = $true)]
  [string]$ProcessGuardPath,
  [Parameter(Mandatory = $true)]
  [string]$PowerGuardStopFile,
  [int]$HeartbeatStaleSeconds = 300,
  [int]$PollSeconds = 15
)

$ErrorActionPreference = "Stop"

if ($IsLinux -or $IsMacOS) {
  throw "watchdog.ps1 requires Windows."
}

$heartbeatPath = Join-Path $CampaignRoot "control\watchdog-heartbeat.json"
$ledgerPath = Join-Path $CampaignRoot "control\process-ledger.json"
$reportsDir = Join-Path $CampaignRoot "reports"
$reportJsonPath = Join-Path $reportsDir "arc-160-report.json"
$reportMdPath = Join-Path $reportsDir "arc-160-report.md"

function Invoke-GuardInspect {
  param([int]$TargetPid)
  $raw = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ProcessGuardPath -Action inspect -TargetPid $TargetPid
  if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
  return ($raw | ConvertFrom-Json)
}

function Invoke-GuardTerminate {
  param(
    [int]$TargetPid,
    [string]$ExpectedCreatedAtTicks,
    [string]$ExpectedImagePath
  )
  $raw = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ProcessGuardPath `
    -Action terminate `
    -TargetPid $TargetPid `
    -ExpectedCreatedAtTicks $ExpectedCreatedAtTicks `
    -ExpectedImagePath $ExpectedImagePath `
    -ExitCode 1 `
    -WaitMs 8000
  if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
  return ($raw | ConvertFrom-Json)
}

function Write-EmergencyArtifacts {
  param(
    [string]$Reason,
    [array]$Survivors,
    [array]$CleanupFailed = @()
  )
  New-Item -ItemType Directory -Path $reportsDir -Force | Out-Null
  $emergency = [ordered]@{
    schemaVersion = 1
    taskId = "ARC-160"
    campaignId = $CampaignId
    status = "FAIL"
    stopCondition = "WATCHDOG_EMERGENCY:$Reason"
    finishedAt = (Get-Date).ToString("o")
    emergencyGeneratedBy = "watchdog"
    survivingOwnedBeforeCleanup = $Survivors
    survivingOwnedAfterCleanup = $CleanupFailed
    cleanupFailed = $CleanupFailed
    tests = @(
      [ordered]@{
        id = "WATCHDOG-SUPERVISOR"
        phase = "watchdog"
        name = "Supervisor liveness and heartbeat"
        optional = $false
        status = "INTERRUPTED"
        errorCode = $Reason
        cleanup = [ordered]@{
          targetCleanupByApplication = $false
          targetCleanupBySupervisor = $false
          targetTerminationMechanism = "watchdog-win32-handle"
          terminatedBy = "watchdog"
        }
      }
    )
    unstartedStatus = "NOT_RUN"
  }
  $tmp = "$reportJsonPath.$PID.tmp"
  [System.IO.File]::WriteAllText($tmp, ($emergency | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -Path $tmp -Destination $reportJsonPath -Force

  $md = @(
    "# ARC-160 Watchdog Emergency Report",
    "",
    "- **Campaign ID:** ``$CampaignId``",
    "- **Status:** **FAIL**",
    "- **Stop Condition:** ``WATCHDOG_EMERGENCY:$Reason``",
    "- **Generated At:** $((Get-Date).ToString('o'))",
    "- **Surviving Processes Before Cleanup:** $($Survivors.Count)",
    "- **Surviving Processes After Cleanup (cleanupFailed):** $($CleanupFailed.Count)"
  ) -join "`n"
  [System.IO.File]::WriteAllText($reportMdPath, "$md`n", (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-WatchdogCleanup {
  param([string]$Reason)
  $survivors = @()
  $cleanupFailed = @()
  $ledgerModified = $false
  if (Test-Path -Path $ledgerPath) {
    try {
      $ledger = Get-Content -Path $ledgerPath -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($rec in @($ledger.records)) {
        if ($rec.role -eq "launcher" -or $rec.role -eq "watchdog" -or $rec.role -eq "power-guard") { continue }
        if (-not $rec.stillAliveAtEnd) { continue }
        $snap = Invoke-GuardInspect -TargetPid ([int]$rec.pid)
        if ($null -ne $snap -and $snap.alive -and $snap.createdAtTicks -eq $rec.createdAtTicks) {
          $entry = [ordered]@{ role = $rec.role; pid = $rec.pid; createdAtTicks = $rec.createdAtTicks; imagePath = $rec.imagePath }
          $survivors += $entry
          $termRes = Invoke-GuardTerminate -TargetPid ([int]$rec.pid) -ExpectedCreatedAtTicks $rec.createdAtTicks -ExpectedImagePath $rec.imagePath
          $termOk = ($null -ne $termRes) -and $termRes.ok -and ($termRes.outcome -eq "TERMINATED" -or $termRes.outcome -eq "ALREADY_EXITED")
          $postSnap = Invoke-GuardInspect -TargetPid ([int]$rec.pid)
          $verifiedGone = ($null -eq $postSnap) -or (-not $postSnap.alive) -or ($postSnap.createdAtTicks -ne $rec.createdAtTicks)
          if ($termOk -and $verifiedGone) {
            $rec.stillAliveAtEnd = $false
            $rec.exitedAt = (Get-Date).ToString("o")
            $rec.exitCode = if ($null -ne $termRes.exitCode) { [int]$termRes.exitCode } else { 1 }
            $rec.terminatedBy = "watchdog"
            $rec.terminationMechanism = if ($termRes.outcome -eq "ALREADY_EXITED") { "already-exited" } else { "watchdog-win32-handle" }
            $ledgerModified = $true
          } else {
            $cleanupFailed += [ordered]@{
              role = $rec.role
              pid = $rec.pid
              createdAtTicks = $rec.createdAtTicks
              imagePath = $rec.imagePath
              outcome = if ($null -ne $termRes) { [string]$termRes.outcome } else { "ERROR" }
              verifiedGone = $verifiedGone
            }
          }
        }
      }
      if ($ledgerModified) {
        $ledger.updatedAt = (Get-Date).ToString("o")
        $tmpLedger = "$ledgerPath.$PID.tmp"
        [System.IO.File]::WriteAllText($tmpLedger, ($ledger | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -Path $tmpLedger -Destination $ledgerPath -Force
      }
    } catch {}
  }
  if (-not (Test-Path -Path $reportJsonPath)) {
    Write-EmergencyArtifacts -Reason $Reason -Survivors $survivors -CleanupFailed $cleanupFailed
  }
}

$consecutiveStale = 0
try {
  while ($true) {
    Start-Sleep -Seconds $PollSeconds

    $supSnap = Invoke-GuardInspect -TargetPid $SupervisorPid
    $supExited = ($null -eq $supSnap) -or (-not $supSnap.alive) -or ($supSnap.createdAtTicks -ne $SupervisorCreatedAtTicks)

    if ($supExited) {
      if (Test-Path -Path $heartbeatPath) {
        try {
          $hb = Get-Content -Path $heartbeatPath -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($hb.phase -eq "completed" -and (Test-Path -Path $reportJsonPath)) {
            break
          }
        } catch {}
      }
      Invoke-WatchdogCleanup -Reason "SUPERVISOR_EXITED_UNEXPECTEDLY"
      break
    }

    if (Test-Path -Path $heartbeatPath) {
      try {
        $hb = Get-Content -Path $heartbeatPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($hb.phase -eq "completed") { break }
        $ageSec = ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [int64]$hb.epochMs) / 1000.0
        if ($ageSec -gt $HeartbeatStaleSeconds) {
          $consecutiveStale++
          # Require 2 consecutive stale checks so a single slow operation never triggers premature cleanup.
          if ($consecutiveStale -ge 2) {
            Invoke-WatchdogCleanup -Reason "SUPERVISOR_HEARTBEAT_STALE"
            break
          }
        } else {
          $consecutiveStale = 0
        }
      } catch {
        # Ignore transient atomic rename race
      }
    }
  }
} finally {
  try {
    Set-Content -Path $PowerGuardStopFile -Value (Get-Date).ToString("o") -Encoding UTF8
  } catch {}
}
