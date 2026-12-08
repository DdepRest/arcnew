#!/usr/bin/env node
/**
 * A.R.C. — ARC-072.1 / ARC-078.2 Dual-ABI Vitest Runner
 *
 * Executes Vitest inside the installed Electron binary with ELECTRON_RUN_AS_NODE=1
 * so that native modules compiled for the dynamically resolved Electron ABI (e.g. better-sqlite3)
 * load natively without overwriting node_modules/better-sqlite3/build/Release/better_sqlite3.node.
 *
 * Includes a bounded-timeout pre-flight check (8000ms) with 4 deterministic failure codes:
 *   41 - GATE_TIMEOUT (Electron process hung / GUI mode opened instead of runAsNode)
 *   42 - RUN_AS_NODE_DISABLED (Electron exited without executing -e script in Node mode)
 *   43 - ABI_MISMATCH (process.versions.modules !== expectedElectronAbi)
 *   44 - NATIVE_MODULE_LOAD_FAILED (ABI matched, but better-sqlite3 failed to load/query)
 *
 * In headless Linux containers where Electron's shared GUI libraries (e.g. libgtk-3.so.0)
 * are absent (exit code 127) and ARC_REQUIRE_ELECTRON_TEST_RUNTIME !== '1', falls back
 * transparently to the current Node.js runtime if better-sqlite3 loads in system Node.
 */

const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { resolveElectronTargetInfo } = require('./postinstall-check.js');

const PREFLIGHT_TIMEOUT_MS = Number(process.env.ARC_VITEST_PREFLIGHT_TIMEOUT_MS) || 8000;

function resolveExpectedElectronAbi(options = {}) {
  const env = options.env || process.env;
  if (env.ARC_EXPECTED_ELECTRON_ABI && String(env.ARC_EXPECTED_ELECTRON_ABI).trim()) {
    return {
      ok: true,
      expectedAbi: String(env.ARC_EXPECTED_ELECTRON_ABI).trim(),
      electronVersion: null,
      source: 'env-override',
      error: null
    };
  }

  const targetInfo = resolveElectronTargetInfo({
    rootDir: options.rootDir || path.resolve(__dirname, '..'),
    fs: options.fs || fs,
    getAbi: options.getAbi
  });

  if (!targetInfo.ok) {
    return {
      ok: false,
      expectedAbi: null,
      electronVersion: targetInfo.electronVersion,
      source: 'node-abi',
      error: targetInfo.error
    };
  }

  return {
    ok: true,
    expectedAbi: targetInfo.expectedAbi,
    electronVersion: targetInfo.electronVersion,
    source: 'node-abi',
    error: null
  };
}

function terminateTimedOutProcess(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    cp.spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true
    });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // process already exited
    }
  }
}

function resolveElectronBinary() {
  try {
    const candidate = require('electron');
    if (typeof candidate === 'string' && candidate.trim() && fs.existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // electron package or binary not installed in this environment
  }
  return null;
}

function canSystemNodeLoadSqlite() {
  try {
    const DB = require('better-sqlite3');
    const db = new DB(':memory:');
    const row = db.prepare('SELECT 1 AS ok').get();
    db.close();
    return Boolean(row && row.ok === 1);
  } catch {
    return false;
  }
}

function resolveVitestEntry() {
  const candidate = path.resolve(__dirname, '..', 'node_modules', 'vitest', 'vitest.mjs');
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  try {
    const pkgPath = require.resolve('vitest/package.json');
    const resolved = path.join(path.dirname(pkgPath), 'vitest.mjs');
    if (fs.existsSync(resolved)) return resolved;
  } catch {
    // fall through
  }
  console.error('[ARC-072.1][run-vitest] Failed to resolve node_modules/vitest/vitest.mjs');
  process.exit(1);
}

function runElectronPreflight(electronBin, requireElectron) {
  const abiInfo = resolveExpectedElectronAbi();
  if (!abiInfo.ok) {
    console.error(`[ARC-072.1 FAIL][43 ABI_MISMATCH] ${abiInfo.error}`);
    process.exit(43);
  }
  const expectedElectronAbi = abiInfo.expectedAbi;

  const childScript = [
    'const out = {',
    '  arcGateMarker: "RUN_AS_NODE_OK",',
    '  electron: process.versions.electron || null,',
    '  node: process.versions.node || null,',
    '  modules: process.versions.modules || null,',
    '  arch: process.arch,',
    '  sqliteOk: false,',
    '  sqliteErr: null',
    '};',
    'try {',
    '  const DB = require("better-sqlite3");',
    '  const db = new DB(":memory:");',
    '  const row = db.prepare("SELECT 1 AS ok").get();',
    '  db.close();',
    '  out.sqliteOk = Boolean(row && row.ok === 1);',
    '} catch (e) {',
    '  out.sqliteErr = String((e && e.stack) || e);',
    '}',
    'console.log(JSON.stringify(out));'
  ].join(' ');

  const probe = cp.spawnSync(electronBin, ['-e', childScript], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: PREFLIGHT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true
  });

  if (probe.error && probe.error.code === 'ETIMEDOUT') {
    terminateTimedOutProcess(probe.pid);
    console.error(
      `[ARC-072.1 FAIL][41 GATE_TIMEOUT] Electron pre-flight timed out after ${PREFLIGHT_TIMEOUT_MS}ms and was terminated (runAsNode fuse likely disabled or GUI hang).`
    );
    process.exit(41);
  }

  const stderrText = String(probe.stderr || '');
  const isMissingLinuxSharedLib =
    !requireElectron &&
    process.platform === 'linux' &&
    probe.status === 127 &&
    stderrText.includes('error while loading shared libraries');

  if (isMissingLinuxSharedLib && canSystemNodeLoadSqlite()) {
    return {
      fallbackToSystemNode: true,
      reason: stderrText.trim().split(/\r?\n/)[0],
      node: process.versions.node,
      modules: process.versions.modules
    };
  }

  const lines = String(probe.stdout || '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : '';
  let parsed = null;
  try {
    parsed = JSON.parse(lastLine);
  } catch {
    parsed = null;
  }

  if (!parsed || parsed.arcGateMarker !== 'RUN_AS_NODE_OK') {
    console.error(
      '[ARC-072.1 FAIL][42 RUN_AS_NODE_DISABLED] Electron binary did not execute -e script in Node mode.',
      {
        status: probe.status,
        signal: probe.signal,
        stdout: String(probe.stdout || '').slice(0, 500),
        stderr: stderrText.slice(0, 500)
      }
    );
    process.exit(42);
  }

  if (String(parsed.modules) !== String(expectedElectronAbi)) {
    console.error(
      `[ARC-072.1 FAIL][43 ABI_MISMATCH] Expected Electron runtime ABI ${expectedElectronAbi}, got ${parsed.modules} (node ${parsed.node}, electron ${parsed.electron}).`
    );
    process.exit(43);
  }

  if (!parsed.sqliteOk) {
    console.error(
      `[ARC-072.1 FAIL][44 NATIVE_MODULE_LOAD_FAILED] Electron ABI ${parsed.modules} confirmed, but better-sqlite3 failed to load/query. Run "npm run rebuild:electron" to restore the Electron ABI binary.`,
      parsed.sqliteErr
    );
    process.exit(44);
  }

  return parsed;
}

function main() {
  const rawArgs = process.argv.slice(2);
  const preflightOnly = rawArgs.includes('--preflight-only');
  const vitestArgs = rawArgs.filter((arg) => arg !== '--preflight-only');

  const electronBin = resolveElectronBinary();
  const requireElectron =
    process.env.ARC_REQUIRE_ELECTRON_TEST_RUNTIME === '1' || process.platform === 'win32';

  if (!electronBin) {
    if (requireElectron) {
      console.error(
        '[ARC-072.1 FAIL] Installed Electron binary could not be resolved via require("electron"). Run "npm install" first.'
      );
      process.exit(1);
    }
    if (preflightOnly) {
      console.warn(
        `[ARC-072.1 NOTICE] Electron binary not installed on ${process.platform}; falling back to system Node (${process.version}, ABI ${process.versions.modules}).`
      );
      process.exit(0);
    }
    const vitestEntry = resolveVitestEntry();
    const res = cp.spawnSync(process.execPath, [vitestEntry, ...vitestArgs], {
      stdio: 'inherit',
      windowsHide: true,
      env: process.env
    });
    process.exit(res.status ?? 1);
  }

  const info = runElectronPreflight(electronBin, requireElectron);
  if (info && info.fallbackToSystemNode) {
    if (preflightOnly) {
      console.log(
        '[ARC-072.1 Pre-Flight PASS (Headless Linux System-Node Fallback)]',
        JSON.stringify(info)
      );
      process.exit(0);
    }
    const vitestEntry = resolveVitestEntry();
    const res = cp.spawnSync(process.execPath, [vitestEntry, ...vitestArgs], {
      stdio: 'inherit',
      windowsHide: true,
      env: process.env
    });
    process.exit(res.status ?? 1);
  }

  if (preflightOnly) {
    console.log('[ARC-072.1 Pre-Flight PASS]', JSON.stringify(info));
    process.exit(0);
  }

  const vitestEntry = resolveVitestEntry();
  const result = cp.spawnSync(electronBin, [vitestEntry, ...vitestArgs], {
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1'
    }
  });

  if (result.error) {
    console.error('[ARC-072.1 FAIL] Failed to spawn Vitest under Electron runtime:', result.error);
    process.exit(1);
  }

  process.exit(result.status ?? 1);
}

if (require.main === module) {
  main();
}

module.exports = {
  resolveExpectedElectronAbi,
  resolveElectronBinary,
  canSystemNodeLoadSqlite,
  runElectronPreflight,
  main
};
