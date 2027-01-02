<#
.SYNOPSIS
  Builds the branded A.R.C. Windows x64 Setup installer (NSIS .exe) and SHA256SUMS.txt.

.DESCRIPTION
  Produces dist\ARC-Setup-<version>-x64.exe (plus blockmap, latest.yml, and SHA256SUMS.txt)
  styled with A.R.C. obsidian/red installer graphics while keeping user data, Python venv,
  and voice models strictly untouched on upgrade and uninstall.
#>
param(
  [switch]$SkipRebuild,
  [switch]$IncludePortable,
  [switch]$GenerateMissingIcons,
  [switch]$PublishDraft
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

Write-Host "=====================================================" -ForegroundColor DarkGray
Write-Host "  A.R.C. SETUP .EXE BUILD PIPELINE (WINDOWS X64)" -ForegroundColor White
Write-Host "=====================================================" -ForegroundColor DarkGray

$IconIco = Join-Path $RepoRoot "build\icon.ico"
$IconPng = Join-Path $RepoRoot "build\icon.png"
if (-not (Test-Path $IconIco) -or -not (Test-Path $IconPng)) {
  if ($GenerateMissingIcons) {
    Write-Host "[1/6] Generating missing A.R.C. brand icons..." -ForegroundColor Yellow
    node scripts/generate-arc-icons.cjs --brand-emblem build
    if ($LASTEXITCODE -ne 0) { throw "Icon generation failed." }
  } else {
    throw "Missing build\icon.ico or build\icon.png. Restore them from Git or re-run with -GenerateMissingIcons."
  }
} else {
  Write-Host "[1/6] Brand icons verified (build\icon.ico, build\icon.png)." -ForegroundColor Green
}

Write-Host "[2/6] Generating branded A.R.C. NSIS graphics..." -ForegroundColor Cyan
node scripts/generate-installer-assets.cjs build
if ($LASTEXITCODE -ne 0) { throw "NSIS installer asset generation failed." }

$Pkg = Get-Content -Raw -Path (Join-Path $RepoRoot "package.json") -Encoding UTF8 | ConvertFrom-Json
$Version = [string]$Pkg.version
$CommitSha = ""
try { $CommitSha = (git rev-parse HEAD 2>$null).Trim() } catch { $CommitSha = "" }
if ($CommitSha) {
  $env:BUILD_COMMIT = $CommitSha
  Write-Host "[3/6] Building A.R.C. v$Version @ $($CommitSha.Substring(0, [Math]::Min(7, $CommitSha.Length)))" -ForegroundColor Cyan
} else {
  Write-Host "[3/6] Building A.R.C. v$Version (commit SHA unavailable)" -ForegroundColor Yellow
}

if (-not $SkipRebuild) {
  Write-Host "[4/6] Rebuilding native modules for Electron ABI..." -ForegroundColor Cyan
  npm run rebuild:electron
  if ($LASTEXITCODE -ne 0) { throw "npm run rebuild:electron failed." }
} else {
  Write-Host "[4/6] Skipping native module rebuild (-SkipRebuild)." -ForegroundColor DarkGray
}

Write-Host "[5/6] Building production Electron bundle..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }

$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
$Targets = @("nsis")
if ($IncludePortable) { $Targets += "portable" }

Write-Host "[6/6] Packaging Windows installer ($($Targets -join ', '))..." -ForegroundColor Cyan
$BuilderArgs = @("electron-builder", "--win") + $Targets + @("--x64", "--publish", "never")
npx @BuilderArgs
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed." }

$DistDir = Join-Path $RepoRoot "dist"
$SetupExeName = "ARC-Setup-$Version-x64.exe"
$SetupExePath = Join-Path $DistDir $SetupExeName
if (-not (Test-Path $SetupExePath)) { throw "Expected installer was not produced: $SetupExePath" }

$SumLines = @()
$SetupHash = (Get-FileHash -Path $SetupExePath -Algorithm SHA256).Hash.ToLowerInvariant()
$SumLines += "$SetupHash  $SetupExeName"
if ($IncludePortable) {
  $PortableExeName = "ARC-Portable-$Version-x64.exe"
  $PortableExePath = Join-Path $DistDir $PortableExeName
  if (Test-Path $PortableExePath) {
    $PortableHash = (Get-FileHash -Path $PortableExePath -Algorithm SHA256).Hash.ToLowerInvariant()
    $SumLines += "$PortableHash  $PortableExeName"
  }
}

$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$SumsPath = Join-Path $DistDir "SHA256SUMS.txt"
[System.IO.File]::WriteAllText($SumsPath, ($SumLines -join "`n") + "`n", $Utf8NoBom)

$LatestYmlPath = Join-Path $DistDir "latest.yml"
if (-not (Test-Path $LatestYmlPath)) {
  throw "Expected updater manifest was not produced: $LatestYmlPath"
}
$SetupItem = Get-Item $SetupExePath
$SetupBytes = [int64]$SetupItem.Length
$Sha512Alg = [System.Security.Cryptography.SHA512]::Create()
$SetupStream = [System.IO.File]::OpenRead($SetupExePath)
try { $SetupSha512 = [Convert]::ToBase64String($Sha512Alg.ComputeHash($SetupStream)) } finally { $SetupStream.Dispose(); $Sha512Alg.Dispose() }
$LatestText = Get-Content -Raw -Path $LatestYmlPath -Encoding UTF8
if ($LatestText -notmatch "(?m)^version:\s*['""]?$([regex]::Escape($Version))['""]?\s*$") {
  throw "latest.yml version does not match package.json version ($Version)."
}
if ($LatestText -notmatch "(?m)^path:\s*['""]?$([regex]::Escape($SetupExeName))['""]?\s*$") {
  throw "latest.yml path does not match installer filename ($SetupExeName)."
}
if ($LatestText -notmatch "(?m)^\s*-\s*url:\s*['""]?$([regex]::Escape($SetupExeName))['""]?\s*$") {
  throw "latest.yml files[].url does not match installer filename ($SetupExeName)."
}
if ($LatestText -notmatch "(?m)^sha512:\s*['""]?$([regex]::Escape($SetupSha512))['""]?\s*$") {
  throw "latest.yml sha512 does not match actual SHA-512 of $SetupExeName."
}
if ($LatestText -match "(?m)^\s+size:\s*(\d+)\s*$" -and [int64]$Matches[1] -ne $SetupBytes) {
  throw "latest.yml size ($($Matches[1])) does not match actual installer size ($SetupBytes)."
}

$SizeMb = [Math]::Round(($SetupBytes / 1MB), 2)
Write-Host ""
Write-Host "BUILD COMPLETE" -ForegroundColor Green
Write-Host "  Installer : $SetupExePath ($SizeMb MB)"
Write-Host "  SHA-256   : $SetupHash"
Write-Host "  SHA-512   : $SetupSha512 (verified against latest.yml)"
Write-Host "  Manifest  : $SumsPath"
Write-Host "  Updater   : $LatestYmlPath (version, path, sha512, size verified)"

if ($PublishDraft) {
  $TagName = "v$Version"
  Write-Host ""
  Write-Host "Uploading draft release $TagName to DdepRest/arcnew..." -ForegroundColor Cyan
  $Exists = $true
  try { gh release view $TagName | Out-Null } catch { $Exists = $false }
  if (-not $Exists) { gh release create $TagName --draft --title "A.R.C. $TagName" --generate-notes }
  $UploadFiles = @($SetupExePath, "$SetupExePath.blockmap", $SumsPath)
  if (Test-Path $LatestYmlPath) { $UploadFiles += $LatestYmlPath }
  gh release upload $TagName @UploadFiles --clobber
  if ($LASTEXITCODE -ne 0) { throw "gh release upload failed." }
  Write-Host "Draft release updated: $TagName" -ForegroundColor Green
}
