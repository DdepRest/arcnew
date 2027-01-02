<#
.SYNOPSIS
  ARC-160 single user-facing unattended Windows 11 QA launcher.
.DESCRIPTION
  Executes Phases A (preflight + icon check + Power Guard + session record + read-only prod data baseline),
  B (isolated source snapshot, bounded-timeout static gates, production baseline build + independent manifest,
  acceptance artifact build, standalone Supervisor Vite/Rollup bundle outside app.asar and out/**, copied app),
  and C (runtime verification preferring copied A.R.C..exe with ELECTRON_RUN_AS_NODE=1, fallback to verified
  build Node.js, Watchdog launch after Supervisor identity registration, campaign handoff).
  Emits valid BLOCKED JSON/MD reports if preflight, static, build, or bootstrap fails before Supervisor handoff.
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\arc-160\run-arc160-acceptance.ps1
#>
param(
  [string]$Duration = "6h",
  [string]$HardMaxDuration = "12h",
  [string]$CampaignRoot = "",
  [int]$CommandTimeoutSec = 900,
  [string]$ProductionDataDir = "",
  [string]$ProductionExePath = "",
  [switch]$DebugShortSoak,
  [switch]$SkipStaticGates
)

$ErrorActionPreference = "Stop"

if ($IsLinux -or $IsMacOS) {
  throw "ARC-160 unattended launcher requires Windows 11."
}

$prepStart = Get-Date
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$pkgJsonPath = Join-Path $repoRoot "package.json"
if (-not (Test-Path -Path $pkgJsonPath -PathType Leaf)) {
  throw "Repository package.json not found at $pkgJsonPath"
}

# Create isolated campaign directory early so preflight BLOCKED reports have a deterministic destination
$campaignId = "arc160-" + (Get-Date -Format "yyyyMMdd-HHmmss") + "-" + ([Guid]::NewGuid().ToString("N").Substring(0, 8))
if ([string]::IsNullOrWhiteSpace($CampaignRoot)) {
  $baseTemp = Join-Path $env:LOCALAPPDATA "ARC-Acceptance"
  $CampaignRoot = Join-Path $baseTemp $campaignId
}
$CampaignRoot = [System.IO.Path]::GetFullPath($CampaignRoot)
$snapshotDir = Join-Path $CampaignRoot "src-snapshot"
$appDir = Join-Path $CampaignRoot "app"
$supervisorDir = Join-Path $CampaignRoot "supervisor"
$mainDir = Join-Path $CampaignRoot "main"
$mainUserData = Join-Path $mainDir "userData"
$mainSessionData = Join-Path $mainDir "sessionData"
$qaRoot = Join-Path $CampaignRoot "qa"
$controlDir = Join-Path $CampaignRoot "control"
$gateDir = Join-Path $controlDir "gate"
$reportsDir = Join-Path $CampaignRoot "reports"
$logsDir = Join-Path $CampaignRoot "logs"
$controlMetaPath = Join-Path $controlDir "control-endpoint.json"
$bootstrapResultPath = Join-Path $controlDir "bootstrap-result.json"
$sessionRecordPath = Join-Path $controlDir "session.json"
$prodDataBaselinePath = Join-Path $controlDir "prod-data-baseline.json"
$powerStopFile = Join-Path $controlDir "power-guard.stop"
$powerStateFile = Join-Path $controlDir "power-guard-state.json"
$reportJsonPath = Join-Path $reportsDir "arc-160-report.json"
$reportMdPath = Join-Path $reportsDir "arc-160-report.md"

foreach ($d in @($CampaignRoot, $snapshotDir, $appDir, $supervisorDir, $mainUserData, $mainSessionData, $qaRoot, $controlDir, $gateDir, $reportsDir, $logsDir)) {
  New-Item -ItemType Directory -Path $d -Force | Out-Null
}

function Write-AtomicUtf8File {
  param([string]$TargetPath, [string]$Content)
  $tmp = "$TargetPath.$PID.tmp"
  [System.IO.File]::WriteAllText($tmp, $Content, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -Path $tmp -Destination $TargetPath -Force
}

function Write-BlockedPreflightReport {
  param(
    [string]$StopCondition,
    [string]$Reason,
    [string]$StepLabel = "preflight",
    [string]$LogFile = "",
    [int]$RequestedSec = 21600,
    [int]$HardMaxSec = 43200
  )
  $nowIso = (Get-Date).ToString("o")
  $prepSec = [int][math]::Round(((Get-Date) - $prepStart).TotalSeconds)
  $emptyManifest = [ordered]@{
    label = "production-baseline"
    generatedAt = $nowIso
    mainHashes = @{}
    preloadHashes = @{}
    rendererHashes = @{}
    electronExeSha256 = $null
    asarSha256 = $null
    acceptanceSignaturesFound = @()
    instrumented = $false
  }
  $emptyQaManifest = [ordered]@{
    label = "qa-acceptance"
    generatedAt = $nowIso
    mainHashes = @{}
    preloadHashes = @{}
    rendererHashes = @{}
    electronExeSha256 = $null
    asarSha256 = $null
    acceptanceSignaturesFound = @()
    instrumented = $false
  }
  $evidence = @()
  if (-not [string]::IsNullOrWhiteSpace($LogFile)) { $evidence += $LogFile }

  $report = [ordered]@{
    schemaVersion = 1
    taskId = "ARC-160"
    campaignId = $campaignId
    status = "BLOCKED"
    stopCondition = $StopCondition
    startedAt = $prepStart.ToString("o")
    finishedAt = $nowIso
    requestedDurationSec = $RequestedSec
    effectiveDurationSec = $RequestedSec
    hardMaxDurationSec = $HardMaxSec
    preparationDurationSec = $prepSec
    runtimeDurationSec = 0
    soakDurationSec = 0
    soakDurationAchieved = $false
    debugShortSoak = [bool]$DebugShortSoak
    artifact = [ordered]@{
      productionBaseline = $emptyManifest
      qaAcceptance = $emptyQaManifest
      mainMatches = $false
      preloadMatches = $false
      rendererMatches = $false
      electronExeMatches = $false
      electronExeComparison = "UNKNOWN"
      asarMatches = $false
      asarComparison = "UNKNOWN"
      productionIdentical = $false
      instrumented = $false
      supervisorOutsideAsar = $true
      supervisorBundleSha256 = $null
      prodOutputClean = $false
    }
    hostIdentityBeforeMainTermination = $null
    hostIdentityAfterMainRestart = $null
    sameHostInstanceAfterReconnect = $false
    mainProcessExitVerified = $false
    productionDataIntegrity = [ordered]@{
      verified = $false
      status = "BLOCKED"
      changedFiles = @()
      addedFiles = @()
      removedFiles = @()
      modifiedFiles = @()
      unreadablePaths = @()
      overlapDetected = $false
      details = "Campaign did not reach post-runtime production integrity check ($StopCondition)."
    }
    ipcSecurity = [ordered]@{
      trustedControlPassed = $false
      untrustedInvokeRejectedCount = 0
      untrustedInvokeTotalCount = 12
      untrustedInvokeResults = @{}
      pushChannelTest = [ordered]@{
        subscribed = $false
        eventDelivered = $false
        unsubscribed = $false
        postUnsubscribeDelivery = $false
        broadcastBehaviorNote = "Not executed ($StopCondition)"
      }
    }
    mockSkillsObserved = [ordered]@{
      detected = $false
      note = "Not executed ($StopCondition)"
    }
    targetApplicationCleanup = $false
    targetSupervisorCleanup = $false
    cleanupFailed = @()
    unexpectedProcesses = @()
    resourceMetrics = [ordered]@{
      sampleCount = 0
      peakTotalPrivateMb = 0
      peakCpuPercent = $null
      peakHandles = 0
      peakThreads = 0
      lastDbSizeBytes = $null
      lastWalSizeBytes = $null
      metricsFilePath = $null
    }
    optionalLimitations = @()
    evidencePaths = $evidence
    processes = @()
    tests = @(
      [ordered]@{
        id = "PREFLIGHT"
        phase = "A-preflight"
        name = "Launcher preflight / build step ($StepLabel)"
        optional = $false
        status = "BLOCKED"
        startedAt = $prepStart.ToString("o")
        finishedAt = $nowIso
        durationMs = [int]($prepSec * 1000)
        errorCode = $StopCondition
        errorMessage = $Reason
        evidencePaths = $evidence
        cleanup = [ordered]@{
          targetCleanupByApplication = $false
          targetCleanupBySupervisor = $false
          targetTerminationMechanism = "none"
          terminatedBy = "none"
        }
      }
    )
    summary = [ordered]@{
      mandatoryTotal = 1
      mandatoryPassed = 0
      mandatoryFailed = 0
      mandatoryBlocked = 1
      mandatoryNotRun = 0
      mandatoryInterrupted = 0
    }
  }

  $jsonText = $report | ConvertTo-Json -Depth 10
  Write-AtomicUtf8File -TargetPath $reportJsonPath -Content $jsonText

  $md = @(
    "# ARC-160 Unattended QA Report"
    ""
    "- **Campaign ID:** ``$campaignId``"
    "- **Status:** **BLOCKED**"
    "- **Stop Condition:** ``$StopCondition``"
    "- **Step:** ``$StepLabel``"
    "- **Reason:** $Reason"
    "- **Started At:** $($prepStart.ToString("o"))"
    "- **Finished At:** $nowIso"
    "- **Runtime Started:** NO (Supervisor/Watchdog never reached running state)"
    ""
    "## Evidence"
    $(if ($LogFile) { "- Log: ``$LogFile``" } else { "- No build log generated." })
  ) -join "`n"
  Write-AtomicUtf8File -TargetPath $reportMdPath -Content "$md`n"
  Write-Host "[ARC-160] BLOCKED report written: $reportJsonPath"
}

$powerGuardScript = Join-Path $PSScriptRoot "power-guard.ps1"
$processGuardScript = Join-Path $PSScriptRoot "process-guard.ps1"
$watchdogScript = Join-Path $PSScriptRoot "watchdog.ps1"
$powerProc = $null
$watchdogStarted = $false
$supProc = $null
$supCreatedAtTicks = $null
$copiedGuardPath = $null
$currentStep = "preflight-runtime"
$lastLogFile = ""

try {
  # Validate Node.js >= 22.12 and npm availability without installing dependencies
  $nodeCmd = Get-Command node -ErrorAction Stop
  $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($null -eq $npmCmd) {
    $npmCmd = Get-Command npm -ErrorAction Stop
  }
  $nodeExe = $nodeCmd.Source
  $nodeVerRaw = (& $nodeExe -v).Trim().TrimStart("v")
  $nodeParts = $nodeVerRaw.Split(".")
  if ([int]$nodeParts[0] -lt 22 -or ([int]$nodeParts[0] -eq 22 -and [int]$nodeParts[1] -lt 12)) {
    throw "Node.js >= 22.12 is required, found v$nodeVerRaw"
  }
  if (-not (Test-Path -Path (Join-Path $repoRoot "node_modules") -PathType Container)) {
    throw "node_modules not found in $repoRoot. Install dependencies before running ARC-160 (launcher never modifies deps)."
  }

  # Explicit preflight check for required packaging icons (never fabricate icons or suppress check-boundaries)
  $currentStep = "preflight-icons"
  $missingIcons = @()
  foreach ($relIcon in @("build\icon.ico", "build\icon.png")) {
    $iconFull = Join-Path $repoRoot $relIcon
    if (-not (Test-Path -Path $iconFull -PathType Leaf)) {
      $missingIcons += $relIcon
    }
  }
  if ($missingIcons.Count -gt 0) {
    $msg = "Missing required packaging icon asset(s): $($missingIcons -join ', '). Provide real brand assets before running ARC-160."
    Write-BlockedPreflightReport -StopCondition "PREFLIGHT_MISSING_BUILD_ICONS" -Reason $msg -StepLabel $currentStep
    throw $msg
  }

  # Start temporary Power Guard across preparation and runtime
  $currentStep = "power-guard"
  $powerProc = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $powerGuardScript,
    "-StopFilePath", $powerStopFile, "-StateFilePath", $powerStateFile, "-MaxHours", "14"
  )

  # Generate cryptographically random per-campaign token
  $tokenBytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($tokenBytes)
  $campaignToken = ($tokenBytes | ForEach-Object { $_.ToString("x2") }) -join ""

  # Write initial session record (UTF-8 without BOM for Node compatibility)
  $sessionJson = [ordered]@{
    schemaVersion = 1
    taskId = "ARC-160"
    campaignId = $campaignId
    campaignRoot = $CampaignRoot
    repoRoot = $repoRoot
    reportJsonPath = $reportJsonPath
    reportMdPath = $reportMdPath
    prodDataBaselinePath = $prodDataBaselinePath
    startedAt = $prepStart.ToString("o")
    powerGuardPid = $powerProc.Id
    requestedDuration = $Duration
    hardMaxDuration = $HardMaxDuration
    commandTimeoutSec = $CommandTimeoutSec
    debugShortSoak = [bool]$DebugShortSoak
  } | ConvertTo-Json -Depth 4
  Write-AtomicUtf8File -TargetPath $sessionRecordPath -Content $sessionJson

  # Capture read-only SHA-256 baseline manifest including actual portable production data directory
  $currentStep = "prod-data-baseline"
  $portableRoots = New-Object System.Collections.Generic.List[string]
  $discoveryErrors = New-Object System.Collections.Generic.List[string]
  $reparseRoots = New-Object System.Collections.Generic.List[string]

  if (-not [string]::IsNullOrWhiteSpace($ProductionDataDir)) {
    $resolvedExplicit = [System.IO.Path]::GetFullPath($ProductionDataDir)
    if (Test-Path -Path $resolvedExplicit -PathType Container) {
      $portableRoots.Add($resolvedExplicit)
    } else {
      $discoveryErrors.Add("EXPLICIT_PRODUCTION_DATA_DIR_NOT_FOUND:$resolvedExplicit")
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($ProductionExePath)) {
    $resolvedExe = [System.IO.Path]::GetFullPath($ProductionExePath)
    $exeData = Join-Path (Split-Path -Parent $resolvedExe) "data"
    if (Test-Path -Path $exeData -PathType Container) {
      $portableRoots.Add($exeData)
    } else {
      $discoveryErrors.Add("EXPLICIT_PRODUCTION_EXE_DATA_DIR_NOT_FOUND:$exeData")
    }
  }

  # Inspect running non-campaign A.R.C. executables (StorageManagerService uses <dirname(execPath)>/data)
  try {
    $normCampaignLower = $CampaignRoot.ToLowerInvariant().TrimEnd('\') + '\'
    $runningArc = Get-CimInstance Win32_Process -Filter "Name = 'A.R.C..exe'" -ErrorAction SilentlyContinue
    foreach ($proc in @($runningArc)) {
      if ($null -ne $proc.ExecutablePath -and -not [string]::IsNullOrWhiteSpace($proc.ExecutablePath)) {
        $exePathLower = $proc.ExecutablePath.ToLowerInvariant()
        if (-not $exePathLower.StartsWith($normCampaignLower)) {
          $candidateData = Join-Path (Split-Path -Parent $proc.ExecutablePath) "data"
          if (Test-Path -Path $candidateData -PathType Container) {
            $portableRoots.Add([System.IO.Path]::GetFullPath($candidateData))
          }
        }
      }
    }
  } catch {
    $discoveryErrors.Add("RUNNING_PROCESS_DISCOVERY_ERROR:$($_.Exception.Message)")
  }

  # Inspect Windows Uninstall registry entries for installed A.R.C. (read-only)
  foreach ($regPath in @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
  )) {
    try {
      $items = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'A\.R\.C\.' }
      foreach ($item in @($items)) {
        if (-not [string]::IsNullOrWhiteSpace($item.InstallLocation)) {
          $regData = Join-Path $item.InstallLocation "data"
          if (Test-Path -Path $regData -PathType Container) {
            $portableRoots.Add([System.IO.Path]::GetFullPath($regData))
          }
        }
      }
    } catch {
      $discoveryErrors.Add("REGISTRY_DISCOVERY_ERROR:$regPath")
    }
  }

  # Standard dev and electron-builder packaged portable data directories
  $standardPortableCandidates = @(
    (Join-Path $repoRoot "data"),
    (Join-Path $repoRoot "dist\win-unpacked\data")
  )
  if ($env:LOCALAPPDATA) {
    $standardPortableCandidates += (Join-Path $env:LOCALAPPDATA "Programs\a.r.c.\data")
    $standardPortableCandidates += (Join-Path $env:LOCALAPPDATA "Programs\A.R.C.\data")
  }
  if ($env:ProgramFiles) {
    $standardPortableCandidates += (Join-Path $env:ProgramFiles "a.r.c.\data")
    $standardPortableCandidates += (Join-Path $env:ProgramFiles "A.R.C.\data")
  }
  foreach ($cand in $standardPortableCandidates) {
    if (Test-Path -Path $cand -PathType Container) {
      $portableRoots.Add([System.IO.Path]::GetFullPath($cand))
    }
  }

  # Deduplicate case-insensitively and flag any Windows ReparsePoint/Junction root explicitly
  $seenRoots = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
  $uniquePortableRoots = New-Object System.Collections.Generic.List[string]
  foreach ($r in $portableRoots) {
    if ($seenRoots.Add($r)) {
      $uniquePortableRoots.Add($r)
      try {
        $attrs = [System.IO.File]::GetAttributes($r)
        if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
          $reparseRoots.Add("reparse_root:$r")
        }
      } catch {
        $discoveryErrors.Add("ROOT_ATTR_CHECK_FAILED:$r")
      }
    }
  }

  $discoveryMetaPath = Join-Path $controlDir "prod-data-discovery.json"
  $discoveryMetaJson = [ordered]@{
    portableDataDirDetected = ($uniquePortableRoots.Count -gt 0)
    portableDataRoots = @($uniquePortableRoots)
    discoveryErrors = @($discoveryErrors + $reparseRoots)
  } | ConvertTo-Json -Depth 4
  Write-AtomicUtf8File -TargetPath $discoveryMetaPath -Content $discoveryMetaJson

  $baselineScriptPath = Join-Path $controlDir "capture-prod-baseline.cjs"
  $baselineScript = @'
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const outFile = process.argv[2];
const metaFile = process.argv[3];
const MAX_FILES = 20000;
const MAX_BYTES = 256 * 1024 * 1024;
let meta = { portableDataDirDetected: false, portableDataRoots: [], discoveryErrors: [] };
try {
  if (metaFile && fs.existsSync(metaFile)) {
    meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  }
} catch (e) {
  meta.discoveryErrors.push('DISCOVERY_META_PARSE_ERROR:' + (e && e.message ? e.message : 'ERROR'));
}
const roots = new Set();
if (process.env.APPDATA && process.env.APPDATA.trim()) {
  roots.add(path.resolve(process.env.APPDATA.trim(), 'a.r.c.'));
  roots.add(path.resolve(process.env.APPDATA.trim(), 'A.R.C.'));
}
if (process.env.LOCALAPPDATA && process.env.LOCALAPPDATA.trim()) {
  roots.add(path.resolve(process.env.LOCALAPPDATA.trim(), 'ARC', 'qa'));
  roots.add(path.resolve(process.env.LOCALAPPDATA.trim(), 'Programs', 'a.r.c.', 'data'));
  roots.add(path.resolve(process.env.LOCALAPPDATA.trim(), 'Programs', 'A.R.C.', 'data'));
}
if (process.env.ProgramFiles && process.env.ProgramFiles.trim()) {
  roots.add(path.resolve(process.env.ProgramFiles.trim(), 'a.r.c.', 'data'));
  roots.add(path.resolve(process.env.ProgramFiles.trim(), 'A.R.C.', 'data'));
}
for (const pr of Array.isArray(meta.portableDataRoots) ? meta.portableDataRoots : []) {
  if (pr && String(pr).trim()) roots.add(path.resolve(String(pr).trim()));
}
roots.add(path.resolve(os.homedir(), '.local', 'state', 'arc-qa'));
function normCmp(p) {
  const r = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
function checkReparse(entryPath, parentReal, entryName) {
  let lst;
  try { lst = fs.lstatSync(entryPath); }
  catch (e) { return 'lstat_failed:' + entryPath + ':' + (e && e.message ? e.message : 'ERROR'); }
  if (lst.isSymbolicLink()) return 'symlink_or_reparse:' + entryPath;
  try {
    const real = fs.realpathSync(entryPath);
    if (parentReal !== null && entryName !== null) {
      if (normCmp(real) !== normCmp(path.join(parentReal, entryName))) {
        return 'junction_or_reparse:' + entryPath + '->' + real;
      }
    } else if (process.platform === 'win32') {
      if (normCmp(real) !== normCmp(entryPath)) {
        return 'junction_or_reparse:' + entryPath + '->' + real;
      }
    }
  } catch (e) {
    return 'realpath_failed:' + entryPath + ':' + (e && e.message ? e.message : 'ERROR');
  }
  return null;
}
function hashRo(fp) {
  let fd = null;
  try {
    const st = fs.lstatSync(fp);
    if (!st.isFile()) return { error: 'NOT_REGULAR_FILE' };
    if (st.size > MAX_BYTES) return { error: 'FILE_TOO_LARGE_FOR_HASH' };
    const h = crypto.createHash('sha256');
    fd = fs.openSync(fp, 'r');
    const buf = Buffer.allocUnsafe(65536);
    let r = 0;
    while ((r = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(r === buf.length ? buf : buf.subarray(0, r));
    }
    return { sha256: h.digest('hex'), size: st.size };
  } catch (e) {
    return { error: e && e.message ? e.message : 'READ_ERROR' };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
  }
}
function snapRoot(rp) {
  const norm = path.resolve(rp);
  let exists = false;
  try { fs.lstatSync(norm); exists = true; } catch { exists = false; }
  if (!exists) return { rootPath: norm, exists: false, files: {}, unreadable: [], truncated: false };
  const files = {};
  const unreadable = [];
  let truncated = false;
  let count = 0;
  const rootReparse = checkReparse(norm, null, null);
  if (rootReparse) {
    unreadable.push(rootReparse);
    return { rootPath: norm, exists: true, files, unreadable, truncated };
  }
  const walk = (curr) => {
    if (truncated) return;
    let realCurr;
    let ents;
    try {
      realCurr = fs.realpathSync(curr);
      ents = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch { unreadable.push(curr); return; }
    for (const e of ents) {
      if (count >= MAX_FILES) { truncated = true; return; }
      const full = path.join(curr, e.name);
      const rel = path.relative(norm, full).replace(/\\/g, '/');
      if (e.isSymbolicLink()) { unreadable.push('symlink_or_reparse:' + full); continue; }
      const reparseIssue = checkReparse(full, realCurr, e.name);
      if (reparseIssue) { unreadable.push(reparseIssue); continue; }
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        count++;
        const res = hashRo(full);
        if (res.error) unreadable.push(full + ':' + res.error);
        else files[rel] = res;
      }
    }
  };
  walk(norm);
  return { rootPath: norm, exists: true, files, unreadable, truncated };
}
const manifest = {
  schemaVersion: 1,
  capturedAt: new Date().toISOString(),
  portableDataDirDetected: Boolean(meta.portableDataDirDetected),
  portableDataRoots: Array.isArray(meta.portableDataRoots) ? meta.portableDataRoots : [],
  discoveryErrors: Array.isArray(meta.discoveryErrors) ? meta.discoveryErrors : [],
  roots: [...roots].map(snapRoot)
};
const tmp = outFile + '.' + process.pid + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
fs.renameSync(tmp, outFile);
'@
  Write-AtomicUtf8File -TargetPath $baselineScriptPath -Content $baselineScript
  & $nodeExe $baselineScriptPath $prodDataBaselinePath $discoveryMetaPath
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -Path $prodDataBaselinePath -PathType Leaf)) {
    throw "Failed to capture read-only production data baseline manifest."
  }

  # Copy isolated source snapshot (preserve tracked/untracked changes; exclude prod data, .env, caches, out, dist, node_modules)
  $currentStep = "source-snapshot"
  $excludeDirs = @("node_modules", ".git", "out", "dist", "data", "qa-artifacts", "coverage", ".arc-qa", "logs")
  $excludeFiles = @(".env", ".env.*", "*.pem", "*.key", "*.pfx", "secrets.json")
  $roboArgs = @($repoRoot, $snapshotDir, "/E", "/COPY:DAT", "/R:2", "/W:1", "/NFL", "/NDL", "/NP", "/XD") + $excludeDirs + @("/XF") + $excludeFiles
  & robocopy @roboArgs | Out-Null
  if ($LASTEXITCODE -ge 8) {
    throw "Source snapshot robocopy failed with exit code $LASTEXITCODE"
  }

  # Create verified node_modules junction (never write through it into source data)
  $srcNm = (Resolve-Path (Join-Path $repoRoot "node_modules")).Path
  $dstNm = Join-Path $snapshotDir "node_modules"
  New-Item -ItemType Junction -Path $dstNm -Target $srcNm | Out-Null
  $resolvedTarget = (Get-Item -LiteralPath $dstNm).Target
  if ($resolvedTarget -ne $srcNm) {
    throw "Verified node_modules junction target mismatch: expected $srcNm, got $resolvedTarget"
  }

  function Format-WinArg {
    param([string]$Arg)
    if ($Arg -eq "") { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    $escaped = $Arg -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
  }

  function Join-WinArgs {
    param([string[]]$Arguments)
    return (($Arguments | ForEach-Object { Format-WinArg $_ }) -join " ")
  }

  function Invoke-BuildStep {
    param(
      [string]$Label,
      [string]$FilePath,
      [string[]]$Arguments,
      [string]$WorkDir,
      [hashtable]$ExtraEnv = @{},
      [int]$TimeoutSec = $CommandTimeoutSec
    )
    $script:currentStep = $Label
    $logFile = Join-Path $logsDir ("build-" + ($Label -replace '[^A-Za-z0-9_-]', '_') + ".log")
    $script:lastLogFile = $logFile
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = Join-WinArgs $Arguments
    $psi.WorkingDirectory = $WorkDir
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    foreach ($kv in $ExtraEnv.GetEnumerator()) {
      $psi.EnvironmentVariables[$kv.Key] = [string]$kv.Value
    }
    $p = [System.Diagnostics.Process]::Start($psi)
    # Start async stream reads BEFORE WaitForExit to prevent stdout/stderr pipe deadlocks
    $stdoutTask = $p.StandardOutput.ReadToEndAsync()
    $stderrTask = $p.StandardError.ReadToEndAsync()
    $timeoutMs = [int]([math]::Max(10, $TimeoutSec) * 1000)
    $exited = $p.WaitForExit($timeoutMs)
    if (-not $exited) {
      try { $p.Kill() } catch {}
      try { $p.WaitForExit(5000) | Out-Null } catch {}
      $stdout = ""
      $stderr = ""
      try { if ($stdoutTask.Wait(2000)) { $stdout = $stdoutTask.Result } } catch {}
      try { if ($stderrTask.Wait(2000)) { $stderr = $stderrTask.Result } } catch {}
      Write-AtomicUtf8File -TargetPath $logFile -Content ("TIMEOUT_AFTER=${TimeoutSec}s`nCMD=$FilePath $($psi.Arguments)`n--- STDOUT ---`n$stdout`n--- STDERR ---`n$stderr")
      throw "Build step '$Label' timed out after ${TimeoutSec}s. See $logFile"
    }
    $p.WaitForExit()
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    Write-AtomicUtf8File -TargetPath $logFile -Content ("EXIT=$($p.ExitCode)`nCMD=$FilePath $($psi.Arguments)`n--- STDOUT ---`n$stdout`n--- STDERR ---`n$stderr")
    if ($p.ExitCode -ne 0) {
      throw "Build step '$Label' failed with exit code $($p.ExitCode). See $logFile"
    }
    return [ordered]@{ label = $Label; exitCode = $p.ExitCode; logFile = $logFile }
  }

  $buildSteps = @()

  # Phase B1: Static gates inside isolated snapshot
  if (-not $SkipStaticGates) {
    foreach ($gateScript in @("lint", "lint:strict", "check-boundaries", "check-visual-constitution", "check-sizes", "test")) {
      $buildSteps += Invoke-BuildStep -Label "gate-$gateScript" -FilePath $npmCmd.Source -Arguments @("run", $gateScript) -WorkDir $snapshotDir
    }
  }

  # Phase B2: Production baseline build (ARC_QA_ACCEPTANCE explicitly 0)
  $buildSteps += Invoke-BuildStep -Label "prod-baseline-build" -FilePath $npmCmd.Source -Arguments @("run", "build") -WorkDir $snapshotDir -ExtraEnv @{ ARC_QA_ACCEPTANCE = "0" }
  $prodOutCopy = Join-Path $CampaignRoot "prod-baseline-out"
  Copy-Item -Path (Join-Path $snapshotDir "out") -Destination $prodOutCopy -Recurse -Force

  # Remove stale out/dist before acceptance build
  foreach ($stale in @((Join-Path $snapshotDir "out"), (Join-Path $snapshotDir "dist"))) {
    if (Test-Path $stale) { Remove-Item -Path $stale -Recurse -Force }
  }

  # Phase B3: QA Acceptance build + package win-unpacked
  $distTimeout = [math]::Max($CommandTimeoutSec, 1200)
  $buildSteps += Invoke-BuildStep -Label "qa-acceptance-dist-win" -FilePath $npmCmd.Source -Arguments @("run", "dist:win") -WorkDir $snapshotDir -ExtraEnv @{ ARC_QA_ACCEPTANCE = "1" } -TimeoutSec $distTimeout

  $unpackedSrc = Join-Path $snapshotDir "dist\win-unpacked"
  if (-not (Test-Path -Path (Join-Path $unpackedSrc "A.R.C..exe") -PathType Leaf)) {
    throw "Packaged A.R.C..exe not found under $unpackedSrc"
  }
  Copy-Item -Path (Join-Path $unpackedSrc "*") -Destination $appDir -Recurse -Force
  $appExePath = Join-Path $appDir "A.R.C..exe"

  # Phase B4: Type-check and bundle standalone Supervisor CJS outside app.asar and out/**
  $tscCli = Join-Path $snapshotDir "node_modules\typescript\bin\tsc"
  $viteCli = Join-Path $snapshotDir "node_modules\vite\bin\vite.js"
  $buildSteps += Invoke-BuildStep -Label "supervisor-typecheck" -FilePath $nodeExe -Arguments @($tscCli, "-p", "scripts/arc-160/tsconfig.arc160.json", "--noEmit") -WorkDir $snapshotDir
  $buildSteps += Invoke-BuildStep -Label "supervisor-bundle" -FilePath $nodeExe -Arguments @($viteCli, "build", "--config", "scripts/arc-160/vite.supervisor.config.ts") -WorkDir $snapshotDir -ExtraEnv @{ ARC160_SUPERVISOR_OUT_DIR = $supervisorDir }

  $supervisorBundle = Join-Path $supervisorDir "arc-160-supervisor.cjs"
  if (-not (Test-Path -Path $supervisorBundle -PathType Leaf)) {
    throw "Supervisor bundle not generated at $supervisorBundle"
  }
  Copy-Item -Path (Join-Path $PSScriptRoot "untrusted-probe-preload.cjs") -Destination (Join-Path $supervisorDir "untrusted-probe-preload.cjs") -Force
  Copy-Item -Path $processGuardScript -Destination (Join-Path $supervisorDir "process-guard.ps1") -Force
  Copy-Item -Path $watchdogScript -Destination (Join-Path $supervisorDir "watchdog.ps1") -Force
  $probePreloadPath = Join-Path $supervisorDir "untrusted-probe-preload.cjs"
  $copiedGuardPath = Join-Path $supervisorDir "process-guard.ps1"
  $copiedWatchdogPath = Join-Path $supervisorDir "watchdog.ps1"

  # Compute artifact identity report via standalone .cjs helper without copying QA EXE hash into productionBaseline
  $currentStep = "artifact-identity"
  $manifestScriptPath = Join-Path $controlDir "compute-manifest.cjs"
  $manifestScript = @'
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const prodOut = process.argv[2];
const qaOut = process.argv[3];
const appExe = process.argv[4];
const asar = process.argv[5];
const sup = process.argv[6];
const sigs = ['bootstrapAcceptanceMain','startAcceptanceControlServer','acceptance-config','waitAtAcceptanceGate','runUntrustedIpcProbes','acceptance-active-target','--arc-acceptance-mode','/arc160/control'];
function sha(p){ if(!p || !fs.existsSync(p)) return null; return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function walkHash(d){
  const out = {}; if(!fs.existsSync(d)) return out;
  const w = (c)=>{ for(const e of fs.readdirSync(c,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){ const f=path.join(c,e.name); if(e.isDirectory()) w(f); else if(e.isFile()) out[path.relative(d,f).replace(/\\/g,'/')]=sha(f); } };
  w(d); return out;
}
function scan(dirs){
  const found = new Set();
  for(const d of dirs){ if(!fs.existsSync(d)) continue; const w=(c)=>{ for(const e of fs.readdirSync(c,{withFileTypes:true})){ const f=path.join(c,e.name); if(e.isDirectory()) w(f); else if(/\.(js|mjs|cjs|html|css)$/i.test(e.name)){ const t=fs.readFileSync(f,'utf8'); for(const s of sigs) if(t.includes(s)) found.add(s); } } }; w(d); }
  return [...found].sort();
}
function eq(a,b){ const ak=Object.keys(a).sort(), bk=Object.keys(b).sort(); return ak.length>0 && ak.length===bk.length && ak.every((k,i)=>k===bk[i] && a[k]===b[k]); }
function cmpHash(a,b){ if(!a || !b) return 'UNKNOWN'; return a===b ? 'MATCH' : 'MISMATCH'; }
const pb = { label:'production-baseline', generatedAt:new Date().toISOString(), mainHashes:walkHash(path.join(prodOut,'main')), preloadHashes:walkHash(path.join(prodOut,'preload')), rendererHashes:walkHash(path.join(prodOut,'renderer')), electronExeSha256:null, asarSha256:null, acceptanceSignaturesFound:scan([path.join(prodOut,'main'),path.join(prodOut,'preload'),path.join(prodOut,'renderer')]), instrumented:false };
pb.instrumented = pb.acceptanceSignaturesFound.length>0;
const qa = { label:'qa-acceptance', generatedAt:new Date().toISOString(), mainHashes:walkHash(path.join(qaOut,'main')), preloadHashes:walkHash(path.join(qaOut,'preload')), rendererHashes:walkHash(path.join(qaOut,'renderer')), electronExeSha256:sha(appExe), asarSha256:sha(asar), acceptanceSignaturesFound:scan([path.join(qaOut,'main'),path.join(qaOut,'preload'),path.join(qaOut,'renderer')]), instrumented:false };
qa.instrumented = qa.acceptanceSignaturesFound.length>0;
const mm = eq(pb.mainHashes,qa.mainHashes), pm = eq(pb.preloadHashes,qa.preloadHashes), rm = eq(pb.rendererHashes,qa.rendererHashes);
const exeCmp = cmpHash(pb.electronExeSha256, qa.electronExeSha256);
const asarCmp = cmpHash(pb.asarSha256, qa.asarSha256);
const report = {
  productionBaseline:pb,
  qaAcceptance:qa,
  mainMatches:mm,
  preloadMatches:pm,
  rendererMatches:rm,
  electronExeMatches:(exeCmp==='MATCH'),
  electronExeComparison:exeCmp,
  asarMatches:(asarCmp==='MATCH'),
  asarComparison:asarCmp,
  productionIdentical:(!qa.instrumented && mm && pm && rm && exeCmp==='MATCH' && asarCmp==='MATCH'),
  instrumented:qa.instrumented,
  supervisorOutsideAsar:true,
  supervisorBundleSha256:sha(sup),
  prodOutputClean:(pb.acceptanceSignaturesFound.length===0)
};
process.stdout.write(JSON.stringify(report));
'@
  Write-AtomicUtf8File -TargetPath $manifestScriptPath -Content $manifestScript
  $artifactIdentityRaw = & $nodeExe $manifestScriptPath $prodOutCopy (Join-Path $snapshotDir "out") $appExePath (Join-Path $appDir "resources\app.asar") $supervisorBundle
  $artifactIdentity = $artifactIdentityRaw | ConvertFrom-Json

  $prepDurationSec = [int][math]::Round(((Get-Date) - $prepStart).TotalSeconds)

  # Persist bootstrap-result.json (UTF-8 without BOM for Node JSON.parse)
  $bootstrapJson = [ordered]@{
    campaignId = $campaignId
    campaignRoot = $CampaignRoot
    campaignToken = $campaignToken
    appExePath = $appExePath
    workspaceDir = $snapshotDir
    qaRoot = $qaRoot
    mainUserData = $mainUserData
    mainSessionData = $mainSessionData
    controlMetaPath = $controlMetaPath
    gateDir = $gateDir
    probePreloadPath = $probePreloadPath
    processGuardPath = $copiedGuardPath
    prodDataBaselinePath = $prodDataBaselinePath
    preparationDurationSec = $prepDurationSec
    artifactIdentity = $artifactIdentity
    buildSteps = $buildSteps
  } | ConvertTo-Json -Depth 8
  Write-AtomicUtf8File -TargetPath $bootstrapResultPath -Content $bootstrapJson

  # Phase C: Select and verify Supervisor runtime (prefer copied A.R.C..exe with ELECTRON_RUN_AS_NODE=1)
  $currentStep = "supervisor-self-check"
  $supRuntime = $null
  $supRuntimeUseRunAsNode = $false
  try {
    $psiCheck = New-Object System.Diagnostics.ProcessStartInfo
    $psiCheck.FileName = $appExePath
    $psiCheck.RedirectStandardOutput = $true
    $psiCheck.RedirectStandardError = $true
    $psiCheck.UseShellExecute = $false
    $psiCheck.CreateNoWindow = $true
    $psiCheck.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1"
    $psiCheck.Arguments = Join-WinArgs @($supervisorBundle, "--self-check")
    $chk = [System.Diagnostics.Process]::Start($psiCheck)
    $chkOutTask = $chk.StandardOutput.ReadToEndAsync()
    $chkErrTask = $chk.StandardError.ReadToEndAsync()
    if ($chk.WaitForExit(10000)) {
      $chkOut = $chkOutTask.GetAwaiter().GetResult()
      if ($chk.ExitCode -eq 0 -and $chkOut.Contains('"ok":true')) {
        $supRuntime = $appExePath
        $supRuntimeUseRunAsNode = $true
      }
    } else {
      try { $chk.Kill() } catch {}
    }
  } catch {}

  if (-not $supRuntime) {
    $supRuntime = $nodeExe
    $supRuntimeUseRunAsNode = $false
  }

  # Launch Supervisor independently
  $currentStep = "supervisor-launch"
  $supArgs = @($supervisorBundle, "--bootstrap", $bootstrapResultPath, "--duration", $Duration, "--hard-max-duration", $HardMaxDuration)
  if ($DebugShortSoak) { $supArgs += "--debug-short-soak" }

  $supPsi = New-Object System.Diagnostics.ProcessStartInfo
  $supPsi.FileName = $supRuntime
  $supPsi.WorkingDirectory = $supervisorDir
  $supPsi.UseShellExecute = $false
  $supPsi.CreateNoWindow = $true
  if ($supRuntimeUseRunAsNode) {
    $supPsi.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1"
  }
  $supPsi.Arguments = Join-WinArgs $supArgs
  $supProc = [System.Diagnostics.Process]::Start($supPsi)

  Start-Sleep -Seconds 2
  $supSnapRaw = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $copiedGuardPath -Action inspect -TargetPid $supProc.Id
  $supSnap = $supSnapRaw | ConvertFrom-Json
  if (-not [bool]$supSnap.ok -or [bool]$supSnap.indeterminate -or -not [bool]$supSnap.alive -or [string]::IsNullOrWhiteSpace($supSnap.createdAtTicks)) {
    throw "Supervisor process failed to remain alive or could not verify creation timestamp (PID=$($supProc.Id), ok=$($supSnap.ok), error=$($supSnap.error))."
  }
  $supCreatedAtTicks = $supSnap.createdAtTicks
  $supImagePath = if (-not [string]::IsNullOrWhiteSpace($supSnap.imagePath)) { [string]$supSnap.imagePath } else { $supRuntime }

  # Start independent Watchdog AFTER Supervisor identity is registered
  $currentStep = "watchdog-launch"
  $watchdogProc = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $copiedWatchdogPath,
    "-CampaignRoot", $CampaignRoot,
    "-CampaignId", $campaignId,
    "-SupervisorPid", $supProc.Id,
    "-SupervisorCreatedAtTicks", $supCreatedAtTicks,
    "-SupervisorImagePath", $supImagePath,
    "-ProcessGuardPath", $copiedGuardPath,
    "-PowerGuardStopFile", $powerStopFile
  )
  Start-Sleep -Milliseconds 500
  if ($null -eq $watchdogProc -or $watchdogProc.HasExited) {
    throw "Watchdog failed to remain alive after launch."
  }
  $watchdogStarted = $true

  Write-Host "[ARC-160] Campaign started: $campaignId"
  Write-Host "[ARC-160] Supervisor PID: $($supProc.Id) | Runtime: $supRuntime (RunAsNode=$supRuntimeUseRunAsNode)"
  Write-Host "[ARC-160] Watchdog PID: $($watchdogProc.Id) | Power Guard PID: $($powerProc.Id)"
  Write-Host "[ARC-160] Expected Morning Report (JSON): $reportJsonPath"
  Write-Host "[ARC-160] Expected Morning Report (MD)  : $reportMdPath"
} catch {
  $errMsg = $_.Exception.Message
  if (-not $watchdogStarted) {
    # Never leave an unmonitored Supervisor running if Watchdog registration failed
    if ($null -ne $supProc -and -not $supProc.HasExited) {
      try {
        if (-not [string]::IsNullOrWhiteSpace($supCreatedAtTicks) -and $copiedGuardPath -and (Test-Path $copiedGuardPath)) {
          & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $copiedGuardPath -Action terminate -TargetPid $supProc.Id -ExpectedCreatedAtTicks $supCreatedAtTicks -ExpectedImagePath $supProc.StartInfo.FileName | Out-Null
        }
        $supProc.Refresh()
        if (-not $supProc.HasExited) {
          $supProc.Kill()
          $supProc.WaitForExit(5000) | Out-Null
        }
      } catch {}
    }
    try { Set-Content -Path $powerStopFile -Value (Get-Date).ToString("o") -Encoding UTF8 } catch {}
    if (-not (Test-Path -Path $reportJsonPath -PathType Leaf)) {
      $stopCode = if ($currentStep -eq "preflight-icons") { "PREFLIGHT_MISSING_BUILD_ICONS" } else { "LAUNCHER_ABORTED:$currentStep" }
      try {
        Write-BlockedPreflightReport -StopCondition $stopCode -Reason $errMsg -StepLabel $currentStep -LogFile $lastLogFile
      } catch {}
    }
  }
  throw
}
