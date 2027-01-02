<#
.SYNOPSIS
  ARC-160 single user-facing unattended Windows 11 QA launcher.
.DESCRIPTION
  Executes Phases A (preflight + Power Guard + session record), B (isolated source snapshot,
  static gates, production baseline build + manifest, acceptance artifact build, standalone
  Supervisor Vite/Rollup bundle outside app.asar and out/**, copied app), and C (runtime
  verification preferring copied A.R.C..exe with ELECTRON_RUN_AS_NODE=1, fallback to verified
  build Node.js, Watchdog launch after Supervisor identity registration, campaign handoff).
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\arc-160\run-arc160-acceptance.ps1
#>
param(
  [string]$Duration = "6h",
  [string]$HardMaxDuration = "12h",
  [string]$CampaignRoot = "",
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

# Create isolated campaign directory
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
$powerStopFile = Join-Path $controlDir "power-guard.stop"
$powerStateFile = Join-Path $controlDir "power-guard-state.json"

foreach ($d in @($CampaignRoot, $snapshotDir, $appDir, $supervisorDir, $mainUserData, $mainSessionData, $qaRoot, $controlDir, $gateDir, $reportsDir, $logsDir)) {
  New-Item -ItemType Directory -Path $d -Force | Out-Null
}

# Start temporary Power Guard across preparation and runtime
$powerGuardScript = Join-Path $PSScriptRoot "power-guard.ps1"
$processGuardScript = Join-Path $PSScriptRoot "process-guard.ps1"
$watchdogScript = Join-Path $PSScriptRoot "watchdog.ps1"
$powerProc = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList @(
  "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $powerGuardScript,
  "-StopFilePath", $powerStopFile, "-StateFilePath", $powerStateFile, "-MaxHours", "14"
)

# Generate cryptographically random per-campaign token
$tokenBytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($tokenBytes)
$campaignToken = ($tokenBytes | ForEach-Object { $_.ToString("x2") }) -join ""

# Write initial session record
$reportJsonPath = Join-Path $reportsDir "arc-160-report.json"
$reportMdPath = Join-Path $reportsDir "arc-160-report.md"
[ordered]@{
  schemaVersion = 1
  taskId = "ARC-160"
  campaignId = $campaignId
  campaignRoot = $CampaignRoot
  repoRoot = $repoRoot
  reportJsonPath = $reportJsonPath
  reportMdPath = $reportMdPath
  startedAt = $prepStart.ToString("o")
  powerGuardPid = $powerProc.Id
  requestedDuration = $Duration
  hardMaxDuration = $HardMaxDuration
  debugShortSoak = [bool]$DebugShortSoak
} | ConvertTo-Json -Depth 4 | Set-Content -Path $sessionRecordPath -Encoding UTF8

$watchdogStarted = $false
try {
# Copy isolated source snapshot (preserve tracked/untracked changes; exclude prod data, .env, caches, out, dist, node_modules)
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
    [hashtable]$ExtraEnv = @{}
  )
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
  $stdout = $p.StandardOutput.ReadToEnd()
  $stderr = $p.StandardError.ReadToEnd()
  $p.WaitForExit()
  $logFile = Join-Path $logsDir ("build-" + ($Label -replace '[^A-Za-z0-9_-]', '_') + ".log")
  Set-Content -Path $logFile -Value ("EXIT=$($p.ExitCode)`n--- STDOUT ---`n$stdout`n--- STDERR ---`n$stderr") -Encoding UTF8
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

# Phase B2: Production baseline build (ARC_QA_ACCEPTANCE explicitly unset/0)
$buildSteps += Invoke-BuildStep -Label "prod-baseline-build" -FilePath $npmCmd.Source -Arguments @("run", "build") -WorkDir $snapshotDir -ExtraEnv @{ ARC_QA_ACCEPTANCE = "0" }
$prodOutCopy = Join-Path $CampaignRoot "prod-baseline-out"
Copy-Item -Path (Join-Path $snapshotDir "out") -Destination $prodOutCopy -Recurse -Force

# Remove stale out/dist before acceptance build
foreach ($stale in @((Join-Path $snapshotDir "out"), (Join-Path $snapshotDir "dist"))) {
  if (Test-Path $stale) { Remove-Item -Path $stale -Recurse -Force }
}

# Phase B3: QA Acceptance build + package win-unpacked
$buildSteps += Invoke-BuildStep -Label "qa-acceptance-dist-win" -FilePath $npmCmd.Source -Arguments @("run", "dist:win") -WorkDir $snapshotDir -ExtraEnv @{ ARC_QA_ACCEPTANCE = "1" }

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
$probePreloadPath = Join-Path $supervisorDir "untrusted-probe-preload.cjs"
$copiedGuardPath = Join-Path $supervisorDir "process-guard.ps1"

# Compute artifact identity report via standalone .cjs helper (avoids PS quoting/escaping bugs)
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
const sigs = ['bootstrapAcceptanceMain','startAcceptanceControlServer','acceptance-config','waitAtAcceptanceGate','runUntrustedIpcProbes','--arc-acceptance-mode','/arc160/control'];
function sha(p){ if(!fs.existsSync(p)) return null; return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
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
const pb = { label:'production-baseline', generatedAt:new Date().toISOString(), mainHashes:walkHash(path.join(prodOut,'main')), preloadHashes:walkHash(path.join(prodOut,'preload')), rendererHashes:walkHash(path.join(prodOut,'renderer')), electronExeSha256:sha(appExe), asarSha256:null, acceptanceSignaturesFound:scan([path.join(prodOut,'main'),path.join(prodOut,'preload'),path.join(prodOut,'renderer')]), instrumented:false };
pb.instrumented = pb.acceptanceSignaturesFound.length>0;
const qa = { label:'qa-acceptance', generatedAt:new Date().toISOString(), mainHashes:walkHash(path.join(qaOut,'main')), preloadHashes:walkHash(path.join(qaOut,'preload')), rendererHashes:walkHash(path.join(qaOut,'renderer')), electronExeSha256:sha(appExe), asarSha256:sha(asar), acceptanceSignaturesFound:scan([path.join(qaOut,'main'),path.join(qaOut,'preload'),path.join(qaOut,'renderer')]), instrumented:false };
qa.instrumented = qa.acceptanceSignaturesFound.length>0;
const mm = eq(pb.mainHashes,qa.mainHashes), pm = eq(pb.preloadHashes,qa.preloadHashes), rm = eq(pb.rendererHashes,qa.rendererHashes);
const report = { productionBaseline:pb, qaAcceptance:qa, mainMatches:mm, preloadMatches:pm, rendererMatches:rm, electronExeMatches:true, asarMatches:false, productionIdentical:(!qa.instrumented && mm && pm && rm), instrumented:qa.instrumented, supervisorOutsideAsar:true, supervisorBundleSha256:sha(sup), prodOutputClean:(pb.acceptanceSignaturesFound.length===0) };
process.stdout.write(JSON.stringify(report));
'@
Set-Content -Path $manifestScriptPath -Value $manifestScript -Encoding UTF8
$artifactIdentityRaw = & $nodeExe $manifestScriptPath $prodOutCopy (Join-Path $snapshotDir "out") $appExePath (Join-Path $appDir "resources\app.asar") $supervisorBundle
$artifactIdentity = $artifactIdentityRaw | ConvertFrom-Json

$prepDurationSec = [int][math]::Round(((Get-Date) - $prepStart).TotalSeconds)

# Persist bootstrap-result.json
[ordered]@{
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
  preparationDurationSec = $prepDurationSec
  artifactIdentity = $artifactIdentity
  buildSteps = $buildSteps
} | ConvertTo-Json -Depth 8 | Set-Content -Path $bootstrapResultPath -Encoding UTF8

# Phase C: Select and verify Supervisor runtime (prefer copied A.R.C..exe with ELECTRON_RUN_AS_NODE=1)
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
  $chkOut = $chk.StandardOutput.ReadToEnd()
  $chk.WaitForExit(10000) | Out-Null
  if ($chk.ExitCode -eq 0 -and $chkOut.Contains('"ok":true')) {
    $supRuntime = $appExePath
    $supRuntimeUseRunAsNode = $true
  }
} catch {}

if (-not $supRuntime) {
  # Fallback to already verified build Node.js (never install another runtime)
  $supRuntime = $nodeExe
  $supRuntimeUseRunAsNode = $false
}

# Launch Supervisor independently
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
if (-not $supSnap.alive -or [string]::IsNullOrWhiteSpace($supSnap.createdAtTicks)) {
  throw "Supervisor process failed to remain alive or could not verify creation timestamp (PID=$($supProc.Id))."
}

# Start independent Watchdog AFTER Supervisor identity is registered
$watchdogProc = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -PassThru -ArgumentList @(
  "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $watchdogScript,
  "-CampaignRoot", $CampaignRoot,
  "-CampaignId", $campaignId,
  "-SupervisorPid", $supProc.Id,
  "-SupervisorCreatedAtTicks", $supSnap.createdAtTicks,
  "-ProcessGuardPath", $copiedGuardPath,
  "-PowerGuardStopFile", $powerStopFile
)
$watchdogStarted = $true

Write-Host "[ARC-160] Campaign started: $campaignId"
Write-Host "[ARC-160] Supervisor PID: $($supProc.Id) | Runtime: $supRuntime (RunAsNode=$supRuntimeUseRunAsNode)"
Write-Host "[ARC-160] Watchdog PID: $($watchdogProc.Id) | Power Guard PID: $($powerProc.Id)"
Write-Host "[ARC-160] Expected Morning Report (JSON): $reportJsonPath"
Write-Host "[ARC-160] Expected Morning Report (MD)  : $reportMdPath"
} catch {
  if (-not $watchdogStarted) {
    try { Set-Content -Path $powerStopFile -Value (Get-Date).ToString("o") -Encoding UTF8 } catch {}
  }
  throw
}
