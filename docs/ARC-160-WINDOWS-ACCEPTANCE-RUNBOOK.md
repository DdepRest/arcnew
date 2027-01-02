# ARC-160 — Windows 11 Unattended Overnight QA Runbook

## One-Command Launcher

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\arc-160\run-arc160-acceptance.ps1
```

Optional flags:

- `-Duration "6h"` — default `6h`, allowed range `1h..12h`, hard max `12h` (never silently truncated).
- `-HardMaxDuration "12h"` — explicit hard ceiling (cannot exceed `12h`).
- `-CampaignRoot "C:\path\to\campaign"` — optional isolated directory (defaults to `%LOCALAPPDATA%\ARC-Acceptance\arc160-<timestamp>-<id>`).
- `-CommandTimeoutSec 900` — per-step timeout (seconds) for build/static commands (`dist:win` uses at least `1200`). Async stdout/stderr prevents pipe deadlocks; timed-out commands are terminated and recorded in a `BLOCKED` report.
- `-DebugShortSoak` — allows durations below `1h` for debugging; resulting report status is always capped at `BLOCKED` (never `PASS`).
- `-SkipStaticGates` — skips isolated snapshot static gates (`lint`, `lint:strict`, `check-boundaries`, `check-visual-constitution`, `check-sizes`, `test`).

## Isolated Campaign Layout

```text
%LOCALAPPDATA%\ARC-Acceptance\arc160-<timestamp>-<id>\
├── src-snapshot\              # Dirty/untracked working tree snapshot (excl. prod data, .env, keys, out, dist, .git)
├── app\                       # Copied win-unpacked A.R.C. acceptance artifact
├── supervisor\                # Standalone arc-160-supervisor.cjs + probe preload + process-guard.ps1 + watchdog.ps1
├── main\                      # Isolated userData, sessionData, logs, crashDumps
├── qa\                        # Isolated QA root (qa-host.json, secret, SQLite, evidence, scenarios, acceptance-active-target.json)
├── control\                   # session.json, prod-data-baseline.json, bootstrap-result.json, control-endpoint.json, gate\, watchdog-heartbeat.json, process-ledger.json
├── metrics\                   # soak-samples.jsonl (rotated to soak-samples.prev.jsonl at 10 MB)
├── logs\                      # Build gate and campaign logs
└── reports\
    ├── arc-160-report.json    # Machine-readable morning report
    └── arc-160-report.md      # Human-readable morning report
```

## Morning Report Paths

After completion (preflight abort, Watchdog emergency exit, or full campaign), inspect:

- `%LOCALAPPDATA%\ARC-Acceptance\<campaignId>\reports\arc-160-report.json`
- `%LOCALAPPDATA%\ARC-Acceptance\<campaignId>\reports\arc-160-report.md`

Campaign statuses are strictly `PASS | FAIL | BLOCKED | NOT_RUN`:

- `PASS` — all mandatory tests passed (including soak host ping, target cycle, and Main restart checks), full requested soak duration achieved, `debugShortSoak=false`, zero unexpected surviving processes, zero `cleanupFailed`, `prodOutputClean=true`, and `productionDataIntegrity.status === "PASS"` (read-only SHA-256 baseline verified with zero diffs and no unreadable/truncated paths).
- `FAIL` — any mandatory test failed, unexpected surviving process or `cleanupFailed` detected, `prodOutputClean=false`, `productionDataIntegrity.status === "FAIL"` (added/removed/modified file or path overlap), or Watchdog emergency stop.
- `BLOCKED` — no hard failure, but preflight/build/bootstrap aborted before runtime start, a mandatory test is `BLOCKED`/`INTERRUPTED`/`NOT_RUN`, `productionDataIntegrity.status === "BLOCKED"` (missing baseline or unreadable/symlink/truncated path), soak duration not achieved, or `-DebugShortSoak` used.
- `NOT_RUN` — mandatory suite did not execute.

Artifact identity compares `productionBaseline` and `qaAcceptance` independently:

- When no separate packaged production `A.R.C..exe` / `app.asar` baseline exists, `productionBaseline.electronExeSha256` and `asarSha256` remain `null` and `electronExeComparison` / `asarComparison` are reported as `UNKNOWN` (never copied from the QA EXE).
- `productionIdentical` is `true` only when `!instrumented`, Main/Preload/Renderer hashes match, and both `electronExeComparison` and `asarComparison` are `MATCH`.

Note: Optional fault scenario `G-15` (Target CDP timeout through Host RPC) reports `BLOCKED` (`NO_SAFE_CDP_TIMEOUT_SEAM`) and is listed under `optionalLimitations` without failing mandatory aggregation.

## Process Supervision & Exit Safety

- **Power Guard** (`scripts/arc-160/power-guard.ps1`): calls `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` without modifying permanent Windows power plans; released automatically via `power-guard.stop` on launcher failure, normal exit, or Watchdog exit.
- **Watchdog** (`scripts/arc-160/watchdog.ps1`, copied into `supervisor\`): started only after Supervisor PID + Win32 `createdAtTicks` registration; requires 2 consecutive stale heartbeat checks before emergency report & handle-bound cleanup attributed to `watchdog`. If Watchdog fails to launch, the launcher terminates the unmonitored Supervisor PID immediately and emits a `BLOCKED` report.
- **Win32 Process Guard** (`scripts/arc-160/process-guard.ps1`): validates `OpenProcess` → `QueryFullProcessImageNameW` → `GetProcessTimes` (creation timestamp + CPU time) → `WaitForSingleObject` → `TerminateProcess` (same handle). Process ledger entries are marked exited only after confirmed termination AND independent `verifyProcessExited` check. No `taskkill /IM`, `taskkill /T`, or broad `Stop-Process`.

## Known Pre-Launch Blocker: Missing Brand Icons

Currently `build/icon.ico` and `build/icon.png` do **not** exist in the repository (`build/` directory is absent). Both `npm run check-boundaries` and `npm run dist:win` require these real brand assets. The launcher checks for them explicitly during preflight and emits a valid `BLOCKED` report (`PREFLIGHT_MISSING_BUILD_ICONS`) instead of fabricating placeholders or suppressing checks.

## Pre-Launch Checklist on Windows 11

1. Confirm Node.js `>= 22.12` and installed `node_modules` in the repository root.
2. Add the real brand packaging assets `build/icon.ico` and `build/icon.png` before running ARC-160.
3. Close any running production A.R.C. instance only if desired (not required — acceptance paths are strictly isolated under `%LOCALAPPDATA%\ARC-Acceptance\`, and production roots are read-only SHA-256 baselined before runtime).
4. Run the one-command launcher above and leave the PC powered on.

