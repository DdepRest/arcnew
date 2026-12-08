# ARC-082 — Electron Supported Major Migration & Native ABI Verification

- **Status:** Proposed / Follow-up Engineering Specification (Tracked Release Gate Target)
- **Date:** 2026-12-08
- **Parent Task:** `ARC-078`
- **Target Repository:** `https://github.com/DdepRest/arcnew`
- **Scope:** Upgrade the shipped Electron runtime engine from End-of-Support `electron@^34.3.0` (`ABI 132`) to an actively supported stable Electron major line (latest stable release within the top 3 supported major branches per `https://releases.electronjs.org`) and re-verify all native Windows/Linux C++ addons.

---

## 1. Problem Statement & Security Context

1. **Shipped Runtime Engine Exposure:** Unlike build-only `devDependencies` (`vite`, `vitest`, `electron-builder`, `jimp`), the `electron` binary (`Chromium` + `Node.js` + `V8`) is packaged directly inside `ARC-Setup-<version>-x64.exe` and `ARC-Portable-<version>-x64.exe` (`arc:dependencyCategory = 'shipped-runtime-engine'` in `dist/sbom-cyclonedx.json`).
2. **End-of-Support Status:** Electron follows a rolling support policy covering only the **three latest stable major versions**. Electron `34.x` reached End-of-Support on `2025-06-23`, and `docs/security-audit-2026-12-08.json` records `high`-severity Chromium/Electron advisories affecting `<39.x`.
3. **Fail-Closed Release Gate (`ARC-078`):** `scripts/verify-windows-qa-bundle.cjs` queries official Electron release data and sets `electronSupportStatus: 'END_OF_SUPPORT'` and `publicDistributionAllowed: false` unless either:
   - the repository completes `ARC-082` and upgrades to a currently supported Electron major version (`electronSupportStatus === 'SUPPORTED'`), or
   - the authenticated repository owner signs an explicit time-bounded `electronEosRiskAcceptance` block in `manual-qa-signoff.json` referencing `targetUpgradeTicket: 'ARC-082'`.

---

## 2. Native Addon & ABI Compatibility Matrix

Upgrading Electron changes `process.versions.modules` (Node C++ ABI) and V8 headers. The following native dependencies in A.R.C. must be verified under Dual-ABI execution (Host Node.js `>=22.12.0` for Vitest + target Electron ABI for packaged runtime):

| Package | Current Version | Native Mechanism | Migration Verification Requirement |
|---|---|---|---|
| `better-sqlite3` | `^12.9.0` | Node-API / V8 C++ addon (`better_sqlite3.node`, unpacked via `asarUnpack`) | Verify `scripts/postinstall-check.js --force-electron` and `scripts/run-vitest.cjs` dual-ABI rebuild against the target Electron headers on both Linux CI and Windows x64 (`windows-2022`). |
| `sherpa-onnx-node` | `1.13.7` | N-API C addon + platform binary (`sherpa-onnx-win-x64`, `sherpa-onnx-linux-x64`) | Verify N-API symbol compatibility in `scripts/stt_worker.js` under `ELECTRON_RUN_AS_NODE=1` and main-process worker spawning. |
| `node-llama-cpp` | `3.19.0` | Prebuilt N-API / `@node-llama-cpp/win-x64*` binaries | Verify GGUF model loading and token streaming under target Electron Node runtime without triggering `cmake-js` fallback compilation. |

---

## 3. Step-by-Step Implementation Plan for `ARC-082`

### Phase A — Target Selection & Dependency Alignment
1. Query `https://releases.electronjs.org/?channel=stable` to select the latest stable version of the highest supported Electron major line compatible with `@electron/rebuild` and `electron-vite@5.0.0`.
2. Update `devDependencies.electron` in `package.json` to the exact target stable version and regenerate `package-lock.json` via `npm install --package-lock-only --ignore-scripts`.
3. Update `scripts/postinstall-check.js` if any target Electron ABI header URLs or rebuild flags require adjustment.

### Phase B — Dual-ABI Native Verification (`scripts/run-vitest.cjs`)
1. Run `npm ci` and verify that `scripts/run-vitest.cjs` cleanly rebuilds `better-sqlite3` for Host Node ABI before Vitest execution and restores Electron ABI on completion (`trap` / `finally`).
2. Execute all 10 runtime contract suites (`better-sqlite3` migrations, `diagnostics-service`, `window-close-cleanup`, `csp-policy`, `approval-service`, `secret-vault`, `stt-worker-protocol`).

### Phase C — Windows Packaging & 8-Gate Clean-OS Verification
1. Build `ARC-Setup-<version>-x64.exe` and `ARC-Portable-<version>-x64.exe` on `windows-2022`.
2. Execute the full 8-Gate Windows QA protocol (`cleanOsPreflight`, `diagnosticsProvenance`, `upgradePreservation`, `uninstallPreservation`, `multiProcessSoak`, `uxScreenshots`, `manualQaSignoff`) across Windows 10 22H2 (`19045`) and Windows 11 23H2/24H2 (`22631`/`26100`).
3. Confirm that `node scripts/verify-windows-qa-bundle.cjs` reports:
   - `electronSupportStatus === 'SUPPORTED'`
   - `publicDistributionAllowed === true` without requiring `electronEosRiskAcceptance`.

---

## 4. Acceptance Criteria

- `npm audit --json` reports `0` unmitigated `electron` advisories on the upgraded major line.
- `dist/sbom-cyclonedx.json` records the upgraded `electron` version under `arc:dependencyCategory = 'shipped-runtime-engine'`.
- `verify-windows-qa-bundle.cjs` resolves `electronSupportStatus: 'SUPPORTED'` against official Electron release data.
- Protected areas (`ReactorCore.vue`, `useReactor3D.ts`, `tokens.css`, `useVoice.ts`, `ObjectiveEngine.ts`, `Chat`/`Tasks`) remain untouched.
