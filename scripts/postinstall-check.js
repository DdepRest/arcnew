/**
 * Post-install and pre-launch validation check for critical native binaries (ARC-078.2).
 * Ensures native modules (better-sqlite3) match the dynamically resolved Electron ABI
 * on both Linux and Windows when explicitly requested (--force-electron) or on local Windows,
 * using prebuild-install followed by @electron/rebuild fallback and fail-closed ABI verification,
 * while preserving the lightweight Node-ABI web-preview default in Google AI Studio.
 */

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const DEFAULT_ROOT_DIR = path.join(__dirname, '..');
const DEFAULT_SQLITE_DIR = path.join(DEFAULT_ROOT_DIR, 'node_modules', 'better-sqlite3');
const DEFAULT_BINARY_PATH = path.join(DEFAULT_SQLITE_DIR, 'build', 'Release', 'better_sqlite3.node');
const PROBE_TIMEOUT_MS = 8000;

function resolveElectronTargetInfo(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT_DIR;
  const fsImpl = options.fs || fs;
  const electronPkgPath =
    options.electronPkgPath || path.join(rootDir, 'node_modules', 'electron', 'package.json');

  if (!fsImpl.existsSync(electronPkgPath)) {
    return {
      ok: false,
      electronVersion: null,
      expectedAbi: null,
      error: `Missing installed Electron package.json at ${electronPkgPath}`
    };
  }

  let electronVersion = null;
  try {
    const raw = fsImpl.readFileSync(electronPkgPath, 'utf8');
    const parsed = JSON.parse(raw);
    electronVersion = typeof parsed.version === 'string' ? parsed.version.trim() : null;
  } catch (err) {
    return {
      ok: false,
      electronVersion: null,
      expectedAbi: null,
      error: `Failed to parse Electron package.json: ${(err && err.message) || err}`
    };
  }

  if (!electronVersion) {
    return {
      ok: false,
      electronVersion: null,
      expectedAbi: null,
      error: `Electron package.json at ${electronPkgPath} does not contain a valid version string`
    };
  }

  try {
    const getAbi =
      options.getAbi ||
      require(path.join(rootDir, 'node_modules', 'node-abi')).getAbi;
    const resolvedAbi = getAbi(electronVersion, 'electron');
    if (!resolvedAbi || typeof resolvedAbi !== 'string' || !/^\d+$/.test(String(resolvedAbi))) {
      return {
        ok: false,
        electronVersion,
        expectedAbi: null,
        error: `node-abi returned invalid ABI "${String(resolvedAbi)}" for Electron ${electronVersion}`
      };
    }
    return {
      ok: true,
      electronVersion,
      expectedAbi: String(resolvedAbi),
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      electronVersion,
      expectedAbi: null,
      error: `Failed to resolve Electron ABI via node-abi for Electron ${electronVersion}: ${(err && err.message) || err}`
    };
  }
}

function evaluatePostinstallAction(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const argv = options.argv || process.argv;
  const forceElectron =
    typeof options.forceElectron === 'boolean'
      ? options.forceElectron
      : argv.includes('--force-electron');

  const isWindows = platform === 'win32';
  const isContainerOrCI = Boolean(env.AI_STUDIO || env.CI || env.CONTAINER || !isWindows);

  if (forceElectron) {
    return {
      action: 'ensure-electron-abi',
      forceElectron: true,
      isWindows,
      isContainerOrCI,
      reason: 'Explicit --force-electron requested (overrides container/CI and SKIP_ELECTRON_REBUILD)'
    };
  }

  if (isContainerOrCI) {
    return {
      action: 'skip-container-default',
      forceElectron: false,
      isWindows,
      isContainerOrCI,
      reason: 'Linux/AI Studio container or default CI postinstall detected; skipping implicit Electron rebuild'
    };
  }

  if (env.SKIP_ELECTRON_REBUILD) {
    return {
      action: 'skip-env-flag',
      forceElectron: false,
      isWindows,
      isContainerOrCI,
      reason: 'SKIP_ELECTRON_REBUILD is set without --force-electron'
    };
  }

  return {
    action: 'ensure-electron-abi',
    forceElectron: false,
    isWindows,
    isContainerOrCI,
    reason: 'Local Windows environment detected'
  };
}

function buildPrebuildInstallArgs(electronVersion) {
  if (!electronVersion || typeof electronVersion !== 'string') {
    throw new Error('electronVersion is required to build prebuild-install arguments');
  }
  return ['--runtime=electron', `--target=${electronVersion}`, '--tag-prefix=v'];
}

function buildElectronRebuildArgs(electronVersion) {
  if (!electronVersion || typeof electronVersion !== 'string') {
    throw new Error('electronVersion is required to build @electron/rebuild arguments');
  }
  return ['-f', '-w', 'better-sqlite3', '-v', electronVersion, '--types=prod,optional,dev'];
}

function parseDlopenNodeModuleVersion(errorText) {
  const text = String(errorText || '');
  const match = text.match(/NODE_MODULE_VERSION\s+(\d+)/);
  return match ? match[1] : null;
}

function resolveInstalledElectronBinary(rootDir = DEFAULT_ROOT_DIR, fsImpl = fs) {
  try {
    const electronModulePath = path.join(rootDir, 'node_modules', 'electron');
    const candidate = require(electronModulePath);
    if (typeof candidate === 'string' && candidate.trim() && fsImpl.existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // Electron executable not resolved
  }
  return null;
}

function verifySqliteForElectronAbi(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT_DIR;
  const fsImpl = options.fs || fs;
  const spawnSyncImpl = options.spawnSync || cp.spawnSync;
  const platform = options.platform || process.platform;
  const systemNodeModulesAbi = String(options.systemNodeAbi || process.versions.modules);
  const binaryPath =
    options.binaryPath ||
    path.join(rootDir, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');

  let expectedAbi = options.expectedAbi ? String(options.expectedAbi) : null;
  let electronVersion = options.electronVersion || null;

  if (!expectedAbi) {
    const targetInfo = resolveElectronTargetInfo({
      rootDir,
      fs: fsImpl,
      getAbi: options.getAbi
    });
    if (!targetInfo.ok) {
      return {
        ok: false,
        method: 'target-resolution-failed',
        expectedAbi: null,
        detectedAbi: null,
        error: targetInfo.error
      };
    }
    expectedAbi = targetInfo.expectedAbi;
    electronVersion = targetInfo.electronVersion;
  }

  if (!fsImpl.existsSync(binaryPath)) {
    return {
      ok: false,
      method: 'missing-binary',
      expectedAbi,
      detectedAbi: null,
      error: `Native better-sqlite3 binary not found at ${binaryPath}`
    };
  }

  const electronBin =
    options.electronBin !== undefined
      ? options.electronBin
      : resolveInstalledElectronBinary(rootDir, fsImpl);

  if (!electronBin) {
    return {
      ok: false,
      method: 'missing-electron-binary',
      expectedAbi,
      detectedAbi: null,
      error: 'Installed Electron binary could not be resolved; run "node node_modules/electron/install.js" or "npm ci"'
    };
  }

  const probeScript = [
    'const out = {',
    '  arcGateMarker: "RUN_AS_NODE_OK",',
    '  electron: process.versions.electron || null,',
    '  node: process.versions.node || null,',
    '  modules: process.versions.modules || null,',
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

  const probe = spawnSyncImpl(electronBin, ['-e', probeScript], {
    cwd: rootDir,
    env: { ...(options.env || process.env), ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true
  });

  if (probe.error && probe.error.code === 'ETIMEDOUT') {
    return {
      ok: false,
      method: 'electron-probe-timeout',
      expectedAbi,
      detectedAbi: null,
      error: `Electron runtime ABI probe timed out after ${PROBE_TIMEOUT_MS}ms`
    };
  }

  const stderrText = String(probe.stderr || '');
  const isMissingLinuxSharedLib =
    platform === 'linux' &&
    probe.status === 127 &&
    stderrText.includes('error while loading shared libraries');

  if (isMissingLinuxSharedLib) {
    const nodeProbeScript = [
      'try {',
      '  const DB = require("better-sqlite3");',
      '  const db = new DB(":memory:");',
      '  const row = db.prepare("SELECT 1 AS ok").get();',
      '  db.close();',
      '  console.log(JSON.stringify({ loaded: Boolean(row && row.ok === 1), nodeAbi: process.versions.modules, err: null }));',
      '} catch (e) {',
      '  console.log(JSON.stringify({ loaded: false, nodeAbi: process.versions.modules, err: String((e && e.stack) || e) }));',
      '}'
    ].join(' ');

    const nodeProbe =
      typeof options.runSystemNodeProbe === 'function'
        ? options.runSystemNodeProbe()
        : (() => {
            const res = spawnSyncImpl(process.execPath, ['-e', nodeProbeScript], {
              cwd: rootDir,
              encoding: 'utf8',
              timeout: PROBE_TIMEOUT_MS,
              windowsHide: true
            });
            const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
            try {
              return JSON.parse(lines[lines.length - 1] || '{}');
            } catch {
              return { loaded: false, nodeAbi: systemNodeModulesAbi, err: String(res.stderr || 'Failed to parse node probe') };
            }
          })();

    const activeNodeAbi = String(nodeProbe.nodeAbi || systemNodeModulesAbi);
    if (nodeProbe.loaded) {
      if (activeNodeAbi === String(expectedAbi)) {
        return {
          ok: true,
          method: 'headless-node-same-abi',
          expectedAbi,
          detectedAbi: activeNodeAbi,
          electronVersion,
          error: null
        };
      }
      return {
        ok: false,
        method: 'headless-node-dlopen',
        expectedAbi,
        detectedAbi: activeNodeAbi,
        error: `better-sqlite3 loaded under system Node ABI ${activeNodeAbi}, but Electron ${electronVersion || ''} requires ABI ${expectedAbi}`
      };
    }

    const compiledAbi = parseDlopenNodeModuleVersion(nodeProbe.err);
    if (compiledAbi && String(compiledAbi) === String(expectedAbi)) {
      return {
        ok: true,
        method: 'headless-node-dlopen-abi-match',
        expectedAbi,
        detectedAbi: String(compiledAbi),
        electronVersion,
        error: null
      };
    }

    return {
      ok: false,
      method: 'headless-node-dlopen',
      expectedAbi,
      detectedAbi: compiledAbi,
      error: compiledAbi
        ? `better-sqlite3 binary is compiled for NODE_MODULE_VERSION ${compiledAbi}, expected Electron ABI ${expectedAbi}`
        : `better-sqlite3 failed headless ABI verification: ${String(nodeProbe.err || 'unknown dlopen error')}`
    };
  }

  const lines = String(probe.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const lastLine = lines.length > 0 ? lines[lines.length - 1] : '';
  let parsed = null;
  try {
    parsed = JSON.parse(lastLine);
  } catch {
    parsed = null;
  }

  if (!parsed || parsed.arcGateMarker !== 'RUN_AS_NODE_OK') {
    return {
      ok: false,
      method: 'electron-runtime',
      expectedAbi,
      detectedAbi: null,
      error: `Electron binary failed to execute Node-mode probe (status=${probe.status}, stderr=${stderrText.trim().slice(0, 300)})`
    };
  }

  if (String(parsed.modules) !== String(expectedAbi)) {
    return {
      ok: false,
      method: 'electron-runtime',
      expectedAbi,
      detectedAbi: String(parsed.modules),
      error: `Electron runtime reported process.versions.modules=${parsed.modules}, expected ${expectedAbi}`
    };
  }

  if (!parsed.sqliteOk) {
    const compiledAbi = parseDlopenNodeModuleVersion(parsed.sqliteErr);
    return {
      ok: false,
      method: 'electron-runtime',
      expectedAbi,
      detectedAbi: compiledAbi,
      error: `Electron runtime ABI ${parsed.modules} failed to load better-sqlite3: ${String(parsed.sqliteErr || 'unknown error')}`
    };
  }

  return {
    ok: true,
    method: 'electron-runtime',
    expectedAbi,
    detectedAbi: String(parsed.modules),
    electronVersion: parsed.electron || electronVersion,
    error: null
  };
}

function rebuildForElectron(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT_DIR;
  const sqliteDir = options.sqliteDir || path.join(rootDir, 'node_modules', 'better-sqlite3');
  const fsImpl = options.fs || fs;
  const spawnSyncImpl = options.spawnSync || cp.spawnSync;
  const verifyFn = options.verifyFn || ((verifyOpts) => verifySqliteForElectronAbi({ ...options, ...verifyOpts }));

  const targetInfo =
    options.targetInfo ||
    resolveElectronTargetInfo({ rootDir, fs: fsImpl, getAbi: options.getAbi });

  if (!targetInfo.ok) {
    return {
      ok: false,
      stage: 'target-resolution',
      verification: null,
      error: targetInfo.error
    };
  }

  const { electronVersion, expectedAbi } = targetInfo;
  const prebuildBin =
    options.prebuildBin || path.join(rootDir, 'node_modules', 'prebuild-install', 'bin.js');

  if (fsImpl.existsSync(prebuildBin) && fsImpl.existsSync(sqliteDir)) {
    const prebuildArgs = buildPrebuildInstallArgs(electronVersion);
    console.log(
      `[PostInstall] Fetching prebuilt better-sqlite3 binary for Electron v${electronVersion} (ABI ${expectedAbi})...`
    );
    const prebuildRes = spawnSyncImpl(process.execPath, [prebuildBin, ...prebuildArgs], {
      cwd: sqliteDir,
      stdio: options.stdio || 'inherit',
      windowsHide: true
    });

    if (prebuildRes.status === 0) {
      const postPrebuildVerify = verifyFn({ electronVersion, expectedAbi });
      if (postPrebuildVerify.ok) {
        return {
          ok: true,
          stage: 'prebuild-install',
          verification: postPrebuildVerify,
          error: null
        };
      }
      console.warn(
        `[PostInstall] prebuild-install exited 0, but post-prebuild ABI verification failed (${postPrebuildVerify.error}). Falling back to @electron/rebuild...`
      );
    } else {
      console.warn(
        `[PostInstall] prebuild-install exited with status ${prebuildRes.status}. Falling back to @electron/rebuild...`
      );
    }
  }

  const rebuildCli =
    options.rebuildCli ||
    path.join(rootDir, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js');

  if (!fsImpl.existsSync(rebuildCli)) {
    return {
      ok: false,
      stage: 'electron-rebuild-missing',
      verification: null,
      error: `Local @electron/rebuild CLI not found at ${rebuildCli}`
    };
  }

  const rebuildArgs = buildElectronRebuildArgs(electronVersion);
  console.log(
    `[PostInstall] Rebuilding better-sqlite3 for Electron v${electronVersion} (ABI ${expectedAbi}) via @electron/rebuild...`
  );
  const rebuildRes = spawnSyncImpl(process.execPath, [rebuildCli, ...rebuildArgs], {
    cwd: rootDir,
    stdio: options.stdio || 'inherit',
    windowsHide: true
  });

  const postRebuildVerify = verifyFn({ electronVersion, expectedAbi });
  if (rebuildRes.status === 0 && postRebuildVerify.ok) {
    return {
      ok: true,
      stage: 'electron-rebuild',
      verification: postRebuildVerify,
      error: null
    };
  }

  return {
    ok: false,
    stage: 'electron-rebuild',
    verification: postRebuildVerify,
    error:
      postRebuildVerify && postRebuildVerify.error
        ? postRebuildVerify.error
        : `@electron/rebuild exited with status ${rebuildRes.status}`
  };
}

function ensureElectronSqliteAbi(options = {}) {
  const rootDir = options.rootDir || DEFAULT_ROOT_DIR;
  const fsImpl = options.fs || fs;
  const verifyFn = options.verifyFn || ((verifyOpts) => verifySqliteForElectronAbi({ ...options, ...verifyOpts }));

  const targetInfo = resolveElectronTargetInfo({
    rootDir,
    fs: fsImpl,
    getAbi: options.getAbi
  });

  if (!targetInfo.ok) {
    return {
      ok: false,
      stage: 'target-resolution',
      skippedRebuild: false,
      verification: null,
      error: targetInfo.error
    };
  }

  const initialVerify = verifyFn({
    electronVersion: targetInfo.electronVersion,
    expectedAbi: targetInfo.expectedAbi
  });

  if (initialVerify.ok) {
    return {
      ok: true,
      stage: 'already-aligned',
      skippedRebuild: true,
      verification: initialVerify,
      error: null
    };
  }

  const rebuildResult = rebuildForElectron({
    ...options,
    rootDir,
    fs: fsImpl,
    targetInfo,
    verifyFn
  });

  return {
    ok: rebuildResult.ok,
    stage: rebuildResult.stage,
    skippedRebuild: false,
    verification: rebuildResult.verification,
    error: rebuildResult.error
  };
}

function sanitizePackagingResources(rootDir = DEFAULT_ROOT_DIR) {
  const obsoleteFiles = [
    path.join(rootDir, 'vosk_server.py'),
    path.join(rootDir, 'resources', 'vosk_server.py'),
    path.join(rootDir, 'dist', 'win-unpacked', 'vosk_server.py'),
    path.join(rootDir, 'dist', 'win-unpacked', 'resources', 'vosk_server.py'),
    path.join(rootDir, 'dist', 'win-unpacked', 'resources', 'resources', 'vosk_server.py')
  ];
  for (const file of obsoleteFiles) {
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        console.log(`[PostInstall Check] Removed legacy file: ${path.relative(rootDir, file)}`);
      }
    } catch {}
  }

  const bloatedDirs = [
    path.join(rootDir, 'resources', 'silero_env'),
    path.join(rootDir, 'dist', 'win-unpacked', 'silero_env'),
    path.join(rootDir, 'dist', 'win-unpacked', 'resources', 'silero_env'),
    path.join(rootDir, 'dist', 'win-unpacked', 'resources', 'resources', 'silero_env')
  ];
  for (const dir of bloatedDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        console.log(`[PostInstall Check] Removed bloated venv directory from package resources: ${path.relative(rootDir, dir)}`);
      }
    } catch {}
  }
}

function ensureSileroModelOnWindows(rootDir = DEFAULT_ROOT_DIR, decision = evaluatePostinstallAction()) {
  if (!decision.isWindows || decision.isContainerOrCI) return;
  const targetDir = path.join(rootDir, 'resources', 'models', 'silero-v5');
  const targetFile = path.join(targetDir, 'v5_6_ru.pt');
  try {
    if (fs.existsSync(targetFile) && fs.statSync(targetFile).size > 10 * 1024 * 1024) {
      console.log('[PostInstall Check] Silero v5.6 model present in resources/models/silero-v5/v5_6_ru.pt.');
      return;
    }
    fs.mkdirSync(targetDir, { recursive: true });
    const appData = process.env.APPDATA || '';
    const localAppData = process.env.LOCALAPPDATA || '';
    const userProfile = process.env.USERPROFILE || '';
    const localCandidates = [
      path.join(rootDir, 'models', 'silero-v5', 'v5_6_ru.pt'),
      path.join(rootDir, 'Voice', 'models', 'v5_6_ru.pt'),
      path.join(rootDir, 'v5_6_ru.pt'),
      appData ? path.join(appData, 'a.r.c.', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      appData ? path.join(appData, 'A.R.C.', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      localAppData ? path.join(localAppData, 'ARC_Voice', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      userProfile ? path.join(userProfile, '.cache', 'torch', 'hub', 'snakers4_silero-models_master', 'v5_6_ru.pt') : ''
    ];
    for (const candidate of localCandidates) {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).size > 10 * 1024 * 1024) {
        fs.copyFileSync(candidate, targetFile);
        return;
      }
    }
  } catch (err) {
    console.warn('[PostInstall Check] Could not auto-provision v5_6_ru.pt:', (err && err.message) || err);
  }
}

function runCli() {
  sanitizePackagingResources(DEFAULT_ROOT_DIR);
  const decision = evaluatePostinstallAction();

  if (decision.action === 'skip-container-default') {
    console.log(
      '[PostInstall Check] Linux/AI Studio container detected. Native Electron binary rebuild skipped (web preview active).'
    );
    process.exit(0);
  }

  ensureSileroModelOnWindows(DEFAULT_ROOT_DIR, decision);

  if (decision.action === 'skip-env-flag') {
    console.log(`[PostInstall Check] Skipping Electron native rebuild (${decision.reason}).`);
    process.exit(0);
  }

  const result = ensureElectronSqliteAbi({ rootDir: DEFAULT_ROOT_DIR });
  if (!result.ok) {
    console.error(
      `[PostInstall FAIL] Failed to prepare or verify better-sqlite3 for Electron ABI (stage=${result.stage}): ${result.error}`
    );
    process.exit(1);
  }

  console.log(
    `[PostInstall Check] Native better-sqlite3 binary verified for Electron v${result.verification.electronVersion} (ABI ${result.verification.expectedAbi}, method=${result.verification.method}, stage=${result.stage}).`
  );
  process.exit(0);
}

if (require.main === module) {
  runCli();
}

module.exports = {
  DEFAULT_ROOT_DIR,
  DEFAULT_SQLITE_DIR,
  DEFAULT_BINARY_PATH,
  resolveElectronTargetInfo,
  evaluatePostinstallAction,
  buildPrebuildInstallArgs,
  buildElectronRebuildArgs,
  parseDlopenNodeModuleVersion,
  resolveInstalledElectronBinary,
  verifySqliteForElectronAbi,
  rebuildForElectron,
  ensureElectronSqliteAbi,
  runCli
};
