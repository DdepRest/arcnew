# ARC-160 — Windows 11 Unattended Overnight QA Runbook

## One-Command Launcher

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\arc-160\run-arc160-acceptance.ps1
```

Optional flags:

- `-Duration "6h"` — default `6h`, allowed range `1h..12h`, hard max `12h` (never silently truncated).
- `-HardMaxDuration "12h"` — explicit hard ceiling (cannot exceed `12h`).
- `-CampaignRoot "C:\path\to\campaign"` — optional isolated directory (defaults to `%LOCALAPPDATA%\ARC-Acceptance\arc160-<timestamp>-<id>`).
- `-DebugShortSoak` — allows durations below `1h` for debugging; resulting report status is always capped at `BLOCKED` (never `PASS`).
- `-SkipStaticGates` — skips isolated snapshot static gates (`lint`, `lint:strict`, `check-boundaries`, `check-visual-constitution`, `check-sizes`, `test`).

## Isolated Campaign Layout

```text
%LOCALAPPDATA%\ARC-Acceptance\arc160-<timestamp>-<id>\
├── src-snapshot\              # Dirty/untracked working tree snapshot (excl. prod data, .env, keys, out, dist, .git)
├── app\                       # Copied win-unpacked A.R.C. acceptance artifact
├── supervisor\                # Standalone arc-160-supervisor.cjs + probe preload + process-guard.ps1
├── main\                      # Isolated userData, sessionData, logs, crashDumps
├── qa\                        # Isolated QA root (qa-host.json, secret, SQLite, evidence, scenarios)
├── control\                   # session.json, bootstrap-result.json, control-endpoint.json, gate\, watchdog-heartbeat.json, process-ledger.json
├── metrics\                   # soak-samples.jsonl
├── logs\                      # Build gate and campaign logs
└── reports\
    ├── arc-160-report.json    # Machine-readable morning report
    └── arc-160-report.md      # Human-readable morning report
```

## Morning Report Paths

After completion (or Watchdog emergency exit), inspect:

- `%LOCALAPPDATA%\ARC-Acceptance\<campaignId>\reports\arc-160-report.json`
- `%LOCALAPPDATA%\ARC-Acceptance\<campaignId>\reports\arc-160-report.md`

Campaign statuses are strictly `PASS | FAIL | BLOCKED | NOT_RUN`:

- `PASS` — all mandatory tests passed, full requested soak duration achieved, `debugShortSoak=false`, zero unexpected surviving processes, `prodOutputClean=true`, production data integrity verified.
- `FAIL` — any mandatory test failed, unexpected surviving process detected, `prodOutputClean=false`, production data integrity violated, or Watchdog emergency stop.
- `BLOCKED` — no hard failure, but a mandatory test is `BLOCKED`/`INTERRUPTED`/`NOT_RUN`, soak duration not achieved, or `-DebugShortSoak` used.
- `NOT_RUN` — mandatory suite did not execute.

Note: Optional fault scenario `G-15` (Target CDP timeout through Host RPC) reports `BLOCKED` (`NO_SAFE_CDP_TIMEOUT_SEAM`) and is listed under `optionalLimitations` without failing mandatory aggregation.

## Process Supervision & Exit Safety

- **Power Guard** (`scripts/arc-160/power-guard.ps1`): calls `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` without modifying permanent Windows power plans; released automatically via `power-guard.stop` on launcher failure, normal exit, or Watchdog exit.
- **Watchdog** (`scripts/arc-160/watchdog.ps1`): started only after Supervisor PID + Win32 `createdAtTicks` registration; requires 2 consecutive stale heartbeat checks before emergency report & handle-bound cleanup attributed to `watchdog`.
- **Win32 Process Guard** (`scripts/arc-160/process-guard.ps1`): validates `OpenProcess` → `QueryFullProcessImageNameW` → `GetProcessTimes` → `WaitForSingleObject` → `TerminateProcess` (same handle). No `taskkill /IM`, `taskkill /T`, or broad `Stop-Process`.

## Pre-Launch Checklist on Windows 11

1. Confirm Node.js `>= 22.12` and installed `node_modules` in the repository root.
2. Ensure `build/icon.ico` and `build/icon.png` exist before running `dist:win` / `check-boundaries` (missing icons are a known pre-existing packaging gap).
3. Close any running production A.R.C. instance only if desired (not required — acceptance paths are strictly isolated under `%LOCALAPPDATA%\ARC-Acceptance\`).
4. Run the one-command launcher above and leave the PC powered on.
