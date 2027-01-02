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
  [string]$SupervisorImagePath = "",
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

function Get-SnapState {
  param(
    $Snap,
    [string]$ExpectedCreatedAtTicks
  )
  if ($null -eq $Snap) { return "INDETERMINATE" }
  if (-not [bool]$Snap.ok) { return "INDETERMINATE" }
  if ($null -ne $Snap.indeterminate -and [bool]$Snap.indeterminate) { return "INDETERMINATE" }
  if (-not [bool]$Snap.alive) { return "EXITED" }
  if ([string]::IsNullOrWhiteSpace($Snap.createdAtTicks) -or [string]::IsNullOrWhiteSpace($ExpectedCreatedAtTicks)) {
    return "INDETERMINATE"
  }
  if ($Snap.createdAtTicks -ne $ExpectedCreatedAtTicks) { return "PID_REUSED" }
  return "ALIVE_MATCH"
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
    [array]$CleanupFailed = @(),
    $SupervisorTermination = $null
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
    supervisorTermination = $SupervisorTermination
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
  param(
    [string]$Reason,
    [bool]$TerminateSupervisor = $false
  )
  $survivors = @()
  $cleanupFailed = @()
  $ledger = $null
  $ledgerModified = $false
  $supervisorRec = $null
  $supervisorTermination = [ordered]@{
    attempted = $false
    verifiedExited = $false
    outcome = "NOT_ATTEMPTED"
    terminatedBy = "none"
    error = $null
  }

  if (Test-Path -Path $ledgerPath) {
    try {
      $ledger = Get-Content -Path $ledgerPath -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($rec in @($ledger.records)) {
        if ($rec.role -eq "launcher" -or $rec.role -eq "watchdog" -or $rec.role -eq "power-guard") { continue }
        if ($rec.role -eq "supervisor") {
          if ([int]$rec.pid -eq $SupervisorPid -and $rec.createdAtTicks -eq $SupervisorCreatedAtTicks) {
            $supervisorRec = $rec
          }
          continue
        }
        if (-not $rec.stillAliveAtEnd) { continue }
        $snap = Invoke-GuardInspect -TargetPid ([int]$rec.pid)
        $state = Get-SnapState -Snap $snap -ExpectedCreatedAtTicks ([string]$rec.createdAtTicks)
        if ($state -eq "EXITED" -or $state -eq "PID_REUSED") {
          $rec.stillAliveAtEnd = $false
          $rec.exitedAt = (Get-Date).ToString("o")
          $rec.terminatedBy = "none"
          $rec.terminationMechanism = "already-exited"
          $ledgerModified = $true
        } elseif ($state -eq "INDETERMINATE") {
          $cleanupFailed += [ordered]@{
            role = $rec.role
            pid = $rec.pid
            createdAtTicks = $rec.createdAtTicks
            imagePath = $rec.imagePath
            outcome = "INDETERMINATE"
            verifiedGone = $false
            error = if ($null -ne $snap -and $null -ne $snap.error) { [string]$snap.error } else { "INSPECT_INDETERMINATE" }
          }
        } elseif ($state -eq "ALIVE_MATCH") {
          $entry = [ordered]@{ role = $rec.role; pid = $rec.pid; createdAtTicks = $rec.createdAtTicks; imagePath = $rec.imagePath }
          $survivors += $entry
          $termRes = Invoke-GuardTerminate -TargetPid ([int]$rec.pid) -ExpectedCreatedAtTicks $rec.createdAtTicks -ExpectedImagePath $rec.imagePath
          $termOk = ($null -ne $termRes) -and [bool]$termRes.ok -and ($termRes.outcome -eq "TERMINATED" -or $termRes.outcome -eq "ALREADY_EXITED")
          $postSnap = Invoke-GuardInspect -TargetPid ([int]$rec.pid)
          $postState = Get-SnapState -Snap $postSnap -ExpectedCreatedAtTicks ([string]$rec.createdAtTicks)
          $verifiedGone = ($postState -eq "EXITED" -or $postState -eq "PID_REUSED")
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
              postState = $postState
              verifiedGone = $verifiedGone
            }
          }
        }
      }
    } catch {
      $cleanupFailed += [ordered]@{
        role = "ledger"
        pid = 0
        createdAtTicks = $null
        imagePath = $ledgerPath
        outcome = "LEDGER_READ_ERROR"
        verifiedGone = $false
        error = $_.Exception.Message
      }
    }
  }

  # Handle hung Supervisor AFTER owned child processes
  $supCheck = Invoke-GuardInspect -TargetPid $SupervisorPid
  $supCheckState = Get-SnapState -Snap $supCheck -ExpectedCreatedAtTicks $SupervisorCreatedAtTicks
  $expectedSupImage = if ($null -ne $supervisorRec -and -not [string]::IsNullOrWhiteSpace($supervisorRec.imagePath)) {
    [string]$supervisorRec.imagePath
  } elseif (-not [string]::IsNullOrWhiteSpace($SupervisorImagePath)) {
    $SupervisorImagePath
  } else {
    ""
  }

  if ($supCheckState -eq "EXITED" -or $supCheckState -eq "PID_REUSED") {
    $supervisorTermination = [ordered]@{
      attempted = $false
      verifiedExited = $true
      outcome = "ALREADY_EXITED"
      terminatedBy = "none"
      error = $null
    }
    if ($null -ne $supervisorRec -and $supervisorRec.stillAliveAtEnd) {
      $supervisorRec.stillAliveAtEnd = $false
      $supervisorRec.exitedAt = (Get-Date).ToString("o")
      $supervisorRec.terminatedBy = "none"
      $supervisorRec.terminationMechanism = "already-exited"
      $ledgerModified = $true
    }
  } elseif ($supCheckState -eq "INDETERMINATE") {
    $supErr = if ($null -ne $supCheck -and $null -ne $supCheck.error) { [string]$supCheck.error } else { "INSPECT_INDETERMINATE" }
    $supervisorTermination = [ordered]@{
      attempted = $false
      verifiedExited = $false
      outcome = "INDETERMINATE"
      terminatedBy = "none"
      error = $supErr
    }
    $cleanupFailed += [ordered]@{
      role = "supervisor"
      pid = $SupervisorPid
      createdAtTicks = $SupervisorCreatedAtTicks
      imagePath = $expectedSupImage
      outcome = "INDETERMINATE"
      verifiedGone = $false
      error = $supErr
    }
  } elseif ($supCheckState -eq "ALIVE_MATCH" -and $TerminateSupervisor) {
    $survivors += [ordered]@{
      role = "supervisor"
      pid = $SupervisorPid
      createdAtTicks = $SupervisorCreatedAtTicks
      imagePath = $expectedSupImage
    }
    if ([string]::IsNullOrWhiteSpace($expectedSupImage)) {
      $supervisorTermination = [ordered]@{
        attempted = $false
        verifiedExited = $false
        outcome = "MISSING_EXPECTED_IMAGE_PATH"
        terminatedBy = "none"
        error = "SUPERVISOR_IMAGE_PATH_UNAVAILABLE"
      }
      $cleanupFailed += [ordered]@{
        role = "supervisor"
        pid = $SupervisorPid
        createdAtTicks = $SupervisorCreatedAtTicks
        imagePath = ""
        outcome = "MISSING_EXPECTED_IMAGE_PATH"
        verifiedGone = $false
      }
    } else {
      $supTermRes = Invoke-GuardTerminate -TargetPid $SupervisorPid -ExpectedCreatedAtTicks $SupervisorCreatedAtTicks -ExpectedImagePath $expectedSupImage
      $supTermOk = ($null -ne $supTermRes) -and [bool]$supTermRes.ok -and ($supTermRes.outcome -eq "TERMINATED" -or $supTermRes.outcome -eq "ALREADY_EXITED")
      $postSupSnap = Invoke-GuardInspect -TargetPid $SupervisorPid
      $postSupState = Get-SnapState -Snap $postSupSnap -ExpectedCreatedAtTicks $SupervisorCreatedAtTicks
      $supVerifiedGone = ($postSupState -eq "EXITED" -or $postSupState -eq "PID_REUSED")
      $supOutcome = if ($null -ne $supTermRes) { [string]$supTermRes.outcome } else { "ERROR" }
      $supervisorTermination = [ordered]@{
        attempted = $true
        verifiedExited = ($supTermOk -and $supVerifiedGone)
        outcome = $supOutcome
        terminatedBy = "watchdog"
        postState = $postSupState
        error = if ($supTermOk -and $supVerifiedGone) { $null } else { if ($null -ne $supTermRes -and $null -ne $supTermRes.error) { [string]$supTermRes.error } else { "SUPERVISOR_TERMINATION_UNVERIFIED" } }
      }
      if ($supTermOk -and $supVerifiedGone) {
        if ($null -ne $supervisorRec) {
          $supervisorRec.stillAliveAtEnd = $false
          $supervisorRec.exitedAt = (Get-Date).ToString("o")
          $supervisorRec.exitCode = if ($null -ne $supTermRes.exitCode) { [int]$supTermRes.exitCode } else { 1 }
          $supervisorRec.terminatedBy = "watchdog"
          $supervisorRec.terminationMechanism = if ($supTermRes.outcome -eq "ALREADY_EXITED") { "already-exited" } else { "watchdog-win32-handle" }
          $ledgerModified = $true
        }
      } else {
        $cleanupFailed += [ordered]@{
          role = "supervisor"
          pid = $SupervisorPid
          createdAtTicks = $SupervisorCreatedAtTicks
          imagePath = $expectedSupImage
          outcome = $supOutcome
          postState = $postSupState
          verifiedGone = $supVerifiedGone
        }
      }
    }
  }

  if ($ledgerModified -and $null -ne $ledger) {
    try {
      $ledger.updatedAt = (Get-Date).ToString("o")
      $tmpLedger = "$ledgerPath.$PID.tmp"
      [System.IO.File]::WriteAllText($tmpLedger, ($ledger | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
      Move-Item -Path $tmpLedger -Destination $ledgerPath -Force
    } catch {}
  }

  if (-not (Test-Path -Path $reportJsonPath)) {
    Write-EmergencyArtifacts -Reason $Reason -Survivors $survivors -CleanupFailed $cleanupFailed -SupervisorTermination $supervisorTermination
  }
}

$consecutiveStale = 0
$consecutiveIndeterminate = 0
try {
  while ($true) {
    Start-Sleep -Seconds $PollSeconds

    $supSnap = Invoke-GuardInspect -TargetPid $SupervisorPid
    $supState = Get-SnapState -Snap $supSnap -ExpectedCreatedAtTicks $SupervisorCreatedAtTicks

    if ($supState -eq "INDETERMINATE") {
      $consecutiveIndeterminate++
      if ($consecutiveIndeterminate -ge 3) {
        Invoke-WatchdogCleanup -Reason "SUPERVISOR_INSPECTION_INDETERMINATE" -TerminateSupervisor $false
        break
      }
      continue
    }
    $consecutiveIndeterminate = 0

    if ($supState -eq "EXITED" -or $supState -eq "PID_REUSED") {
      if (Test-Path -Path $heartbeatPath) {
        try {
          $hb = Get-Content -Path $heartbeatPath -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($hb.phase -eq "completed" -and (Test-Path -Path $reportJsonPath)) {
            break
          }
        } catch {}
      }
      Invoke-WatchdogCleanup -Reason "SUPERVISOR_EXITED_UNEXPECTEDLY" -TerminateSupervisor $false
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
            Invoke-WatchdogCleanup -Reason "SUPERVISOR_HEARTBEAT_STALE" -TerminateSupervisor $true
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
