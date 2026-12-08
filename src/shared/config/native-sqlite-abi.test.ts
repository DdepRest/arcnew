import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const nodeRequire = createRequire(import.meta.url);

interface ElectronTargetInfo {
  ok: boolean;
  electronVersion: string | null;
  expectedAbi: string | null;
  error: string | null;
}

interface PostinstallDecision {
  action: 'ensure-electron-abi' | 'skip-container-default' | 'skip-env-flag';
  forceElectron: boolean;
  isWindows: boolean;
  isContainerOrCI: boolean;
  reason: string;
}

interface AbiVerificationResult {
  ok: boolean;
  method: string;
  expectedAbi: string | null;
  detectedAbi: string | null;
  electronVersion?: string | null;
  error: string | null;
}

interface EnsureAbiResult {
  ok: boolean;
  stage: string;
  skippedRebuild: boolean;
  verification: AbiVerificationResult | null;
  error: string | null;
}

const postinstallModule = nodeRequire(path.join(REPO_ROOT, 'scripts', 'postinstall-check.js')) as {
  resolveElectronTargetInfo: (opts?: Record<string, unknown>) => ElectronTargetInfo;
  evaluatePostinstallAction: (opts?: Record<string, unknown>) => PostinstallDecision;
  buildPrebuildInstallArgs: (electronVersion: string) => string[];
  buildElectronRebuildArgs: (electronVersion: string) => string[];
  verifySqliteForElectronAbi: (opts?: Record<string, unknown>) => AbiVerificationResult;
  ensureElectronSqliteAbi: (opts?: Record<string, unknown>) => EnsureAbiResult;
};

const runVitestModule = nodeRequire(path.join(REPO_ROOT, 'scripts', 'run-vitest.cjs')) as {
  resolveExpectedElectronAbi: (opts?: Record<string, unknown>) => {
    ok: boolean;
    expectedAbi: string | null;
    electronVersion: string | null;
    source: string;
    error: string | null;
  };
};

describe('ARC-078.2 Native SQLite ABI Alignment & CI Contract', () => {
  it('declares direct devDependencies for @electron/rebuild (4.2.0) and node-abi (3.94.0) in package.json and package-lock.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));

    expect(pkg.devDependencies?.['@electron/rebuild']).toBe('4.2.0');
    expect(pkg.devDependencies?.['node-abi']).toBe('3.94.0');
    expect(Object.keys(pkg.dependencies || {}).length).toBe(19);
    expect(pkg.dependencies?.['better-sqlite3']).toBe('^12.9.0');
    expect(pkg.devDependencies).not.toHaveProperty('better-sqlite3');

    expect(lock.packages?.['']?.devDependencies?.['@electron/rebuild']).toBe('4.2.0');
    expect(lock.packages?.['']?.devDependencies?.['node-abi']).toBe('3.94.0');
    expect(lock.packages?.['node_modules/@electron/rebuild']?.version).toBe('4.2.0');
    expect(lock.packages?.['node_modules/node-abi']?.version).toBe('3.94.0');
    expect(
      fs.existsSync(path.join(REPO_ROOT, 'node_modules', '@electron', 'rebuild', 'lib', 'cli.js'))
    ).toBe(true);
  });

  it('dynamically resolves installed Electron version and ABI via node-abi and fails closed when unresolvable', () => {
    const liveInfo = postinstallModule.resolveElectronTargetInfo({ rootDir: REPO_ROOT });
    expect(liveInfo.ok).toBe(true);
    expect(liveInfo.electronVersion).toBe('34.5.8');
    expect(liveInfo.expectedAbi).toBe('132');

    const vitestAbi = runVitestModule.resolveExpectedElectronAbi({
      rootDir: REPO_ROOT,
      env: {}
    });
    expect(vitestAbi.ok).toBe(true);
    expect(vitestAbi.expectedAbi).toBe('132');
    expect(vitestAbi.source).toBe('node-abi');

    // Missing electron/package.json must fail closed (never fallback to hardcoded '132')
    const missingPkgInfo = postinstallModule.resolveElectronTargetInfo({
      rootDir: REPO_ROOT,
      fs: {
        existsSync: () => false,
        readFileSync: () => '{}'
      }
    });
    expect(missingPkgInfo.ok).toBe(false);
    expect(missingPkgInfo.expectedAbi).toBeNull();

    // Unknown Electron version rejected by node-abi must fail closed
    const unmappedInfo = postinstallModule.resolveElectronTargetInfo({
      rootDir: REPO_ROOT,
      fs: {
        existsSync: () => true,
        readFileSync: () => JSON.stringify({ version: '999.0.0' })
      },
      getAbi: () => {
        throw new Error('Could not detect abi for version 999.0.0 and runtime electron');
      }
    });
    expect(unmappedInfo.ok).toBe(false);
    expect(unmappedInfo.expectedAbi).toBeNull();
    expect(unmappedInfo.error).toContain('999.0.0');
  });

  it('enforces postinstall decision matrix and --force-electron precedence over container/CI and SKIP_ELECTRON_REBUILD', () => {
    // 1. Default AI Studio / Linux container postinstall skips Electron rebuild
    const aiStudioDefault = postinstallModule.evaluatePostinstallAction({
      platform: 'linux',
      env: { AI_STUDIO: '1' },
      argv: ['node', 'scripts/postinstall-check.js']
    });
    expect(aiStudioDefault.action).toBe('skip-container-default');

    // 2. Default CI postinstall on Windows skips implicit rebuild during npm ci
    const winCiDefault = postinstallModule.evaluatePostinstallAction({
      platform: 'win32',
      env: { CI: 'true' },
      argv: ['node', 'scripts/postinstall-check.js']
    });
    expect(winCiDefault.action).toBe('skip-container-default');

    // 3. Explicit --force-electron on Linux CI executes Electron ABI preparation
    const linuxForce = postinstallModule.evaluatePostinstallAction({
      platform: 'linux',
      env: { CI: 'true' },
      argv: ['node', 'scripts/postinstall-check.js', '--force-electron']
    });
    expect(linuxForce.action).toBe('ensure-electron-abi');
    expect(linuxForce.forceElectron).toBe(true);

    // 4. Explicit --force-electron overrides SKIP_ELECTRON_REBUILD on both Linux and Windows
    const forceOverridesSkip = postinstallModule.evaluatePostinstallAction({
      platform: 'win32',
      env: { SKIP_ELECTRON_REBUILD: '1', CI: 'true' },
      argv: ['node', 'scripts/postinstall-check.js', '--force-electron']
    });
    expect(forceOverridesSkip.action).toBe('ensure-electron-abi');
    expect(forceOverridesSkip.forceElectron).toBe(true);

    // 5. Local Windows with SKIP_ELECTRON_REBUILD and without --force-electron honors skip flag
    const localWinSkipped = postinstallModule.evaluatePostinstallAction({
      platform: 'win32',
      env: { SKIP_ELECTRON_REBUILD: '1' },
      argv: ['node', 'scripts/postinstall-check.js']
    });
    expect(localWinSkipped.action).toBe('skip-env-flag');
  });

  it('builds supported prebuild-install arguments without --force and @electron/rebuild arguments with --types=prod,optional,dev', () => {
    const prebuildArgs = postinstallModule.buildPrebuildInstallArgs('34.5.8');
    expect(prebuildArgs).toEqual(['--runtime=electron', '--target=34.5.8', '--tag-prefix=v']);
    expect(prebuildArgs).not.toContain('--force');
    expect(prebuildArgs).not.toContain('-f');

    const rebuildArgs = postinstallModule.buildElectronRebuildArgs('34.5.8');
    expect(rebuildArgs).toEqual([
      '-f',
      '-w',
      'better-sqlite3',
      '-v',
      '34.5.8',
      '--types=prod,optional,dev'
    ]);
    const typesFlag = rebuildArgs.find((arg) => arg.startsWith('--types=')) || '';
    const typesList = typesFlag.replace('--types=', '').split(',');
    expect(typesList).toEqual(expect.arrayContaining(['prod', 'optional', 'dev']));
  });

  it('verifies native binary ABI via direct Electron probe and headless Linux dlopen fallback without accepting wrong ABIs', () => {
    const mockFs = {
      existsSync: () => true,
      readFileSync: () => JSON.stringify({ version: '34.5.8' })
    };

    // Case 1: Direct Electron runtime probe succeeds with matching ABI 132
    const electronOk = postinstallModule.verifySqliteForElectronAbi({
      rootDir: REPO_ROOT,
      fs: mockFs,
      electronBin: '/mock/electron',
      expectedAbi: '132',
      spawnSync: () => ({
        status: 0,
        stdout: JSON.stringify({
          arcGateMarker: 'RUN_AS_NODE_OK',
          electron: '34.5.8',
          node: '20.18.3',
          modules: '132',
          sqliteOk: true,
          sqliteErr: null
        }),
        stderr: ''
      })
    });
    expect(electronOk.ok).toBe(true);
    expect(electronOk.method).toBe('electron-runtime');
    expect(electronOk.detectedAbi).toBe('132');

    // Case 2: Direct Electron runtime probe detects Node ABI 127 mismatch -> fails closed
    const electronMismatch127 = postinstallModule.verifySqliteForElectronAbi({
      rootDir: REPO_ROOT,
      fs: mockFs,
      electronBin: '/mock/electron',
      expectedAbi: '132',
      spawnSync: () => ({
        status: 0,
        stdout: JSON.stringify({
          arcGateMarker: 'RUN_AS_NODE_OK',
          electron: '34.5.8',
          node: '20.18.3',
          modules: '132',
          sqliteOk: false,
          sqliteErr:
            'Error: The module was compiled against a different Node.js version using NODE_MODULE_VERSION 127. This version of Node.js requires NODE_MODULE_VERSION 132.'
        }),
        stderr: ''
      })
    });
    expect(electronMismatch127.ok).toBe(false);
    expect(electronMismatch127.detectedAbi).toBe('127');

    // Case 3: Headless Linux status 127 fallback where dlopen reports exact expected ABI 132 -> passes
    const headlessAbi132 = postinstallModule.verifySqliteForElectronAbi({
      rootDir: REPO_ROOT,
      platform: 'linux',
      fs: mockFs,
      electronBin: '/mock/electron',
      expectedAbi: '132',
      spawnSync: () => ({
        status: 127,
        stdout: '',
        stderr: 'electron: error while loading shared libraries: libgtk-3.so.0'
      }),
      runSystemNodeProbe: () => ({
        loaded: false,
        nodeAbi: '127',
        err: 'Error: compiled against a different Node.js version using NODE_MODULE_VERSION 132.'
      })
    });
    expect(headlessAbi132.ok).toBe(true);
    expect(headlessAbi132.method).toBe('headless-node-dlopen-abi-match');

    // Case 4: Headless Linux status 127 fallback where dlopen reports wrong Electron ABI 130 -> fails closed
    const headlessWrongAbi130 = postinstallModule.verifySqliteForElectronAbi({
      rootDir: REPO_ROOT,
      platform: 'linux',
      fs: mockFs,
      electronBin: '/mock/electron',
      expectedAbi: '132',
      spawnSync: () => ({
        status: 127,
        stdout: '',
        stderr: 'electron: error while loading shared libraries: libgtk-3.so.0'
      }),
      runSystemNodeProbe: () => ({
        loaded: false,
        nodeAbi: '127',
        err: 'Error: compiled against a different Node.js version using NODE_MODULE_VERSION 130.'
      })
    });
    expect(headlessWrongAbi130.ok).toBe(false);
    expect(headlessWrongAbi130.detectedAbi).toBe('130');

    // Case 5: Headless Linux status 127 fallback where system Node ABI equals expectedAbi and loads cleanly -> passes
    const headlessSameAbi = postinstallModule.verifySqliteForElectronAbi({
      rootDir: REPO_ROOT,
      platform: 'linux',
      fs: mockFs,
      electronBin: '/mock/electron',
      expectedAbi: '127',
      spawnSync: () => ({
        status: 127,
        stdout: '',
        stderr: 'electron: error while loading shared libraries: libgtk-3.so.0'
      }),
      runSystemNodeProbe: () => ({
        loaded: true,
        nodeAbi: '127',
        err: null
      })
    });
    expect(headlessSameAbi.ok).toBe(true);
    expect(headlessSameAbi.method).toBe('headless-node-same-abi');
  });

  it('falls back to @electron/rebuild when prebuild-install verification fails, and fails closed if fallback also fails', () => {
    const mockFs = {
      existsSync: () => true,
      readFileSync: () => JSON.stringify({ version: '34.5.8' })
    };

    const spawnCalls: Array<{ args: string[] }> = [];
    let verifyCount = 0;

    // Scenario A: prebuild-install exits 0, but verification still sees ABI 127; fallback @electron/rebuild succeeds and verifies ABI 132
    const fallbackSuccess = postinstallModule.ensureElectronSqliteAbi({
      rootDir: REPO_ROOT,
      fs: mockFs,
      getAbi: () => '132',
      stdio: 'pipe',
      spawnSync: (_cmd: string, args: string[]) => {
        spawnCalls.push({ args });
        return { status: 0, stdout: '', stderr: '' };
      },
      verifyFn: () => {
        verifyCount++;
        // Call 1 (initial pre-check): fail
        // Call 2 (after prebuild-install): fail (simulating unreplaced binary)
        // Call 3 (after @electron/rebuild): pass
        if (verifyCount < 3) {
          return {
            ok: false,
            method: 'electron-runtime',
            expectedAbi: '132',
            detectedAbi: '127',
            error: 'Still on Node ABI 127'
          };
        }
        return {
          ok: true,
          method: 'electron-runtime',
          expectedAbi: '132',
          detectedAbi: '132',
          electronVersion: '34.5.8',
          error: null
        };
      }
    });

    expect(fallbackSuccess.ok).toBe(true);
    expect(fallbackSuccess.stage).toBe('electron-rebuild');
    expect(spawnCalls.length).toBe(2);
    expect(spawnCalls[0].args.slice(1)).toEqual([
      '--runtime=electron',
      '--target=34.5.8',
      '--tag-prefix=v'
    ]);
    expect(spawnCalls[1].args.slice(1)).toEqual([
      '-f',
      '-w',
      'better-sqlite3',
      '-v',
      '34.5.8',
      '--types=prod,optional,dev'
    ]);

    // Scenario B: Both prebuild-install and @electron/rebuild fail verification -> fails closed
    const failClosed = postinstallModule.ensureElectronSqliteAbi({
      rootDir: REPO_ROOT,
      fs: mockFs,
      getAbi: () => '132',
      stdio: 'pipe',
      spawnSync: () => ({ status: 1, stdout: '', stderr: 'compile failed' }),
      verifyFn: () => ({
        ok: false,
        method: 'electron-runtime',
        expectedAbi: '132',
        detectedAbi: '127',
        error: 'Binary remained on Node ABI 127'
      })
    });
    expect(failClosed.ok).toBe(false);
    expect(failClosed.error).toContain('Node ABI 127');
  });

  it('enforces native SQLite Electron ABI preparation ordering in .github/workflows/ci.yml and .github/workflows/release.yml', () => {
    const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const releaseYml = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8'
    );

    // ci.yml: Linux validate job ordering (npm ci -> npm run rebuild:electron -> npm test)
    const ciPackageWinSplit = ciYml.indexOf('  package-win:');
    expect(ciPackageWinSplit).toBeGreaterThan(0);
    const ciValidateBlock = ciYml.slice(0, ciPackageWinSplit);
    const ciWinBlock = ciYml.slice(ciPackageWinSplit);

    const linuxNpmCiIdx = ciValidateBlock.indexOf('run: npm ci');
    const linuxRebuildIdx = ciValidateBlock.indexOf('run: npm run rebuild:electron');
    const linuxVitestIdx = ciValidateBlock.indexOf('run: npm test');
    expect(linuxNpmCiIdx).toBeGreaterThan(0);
    expect(linuxRebuildIdx).toBeGreaterThan(linuxNpmCiIdx);
    expect(linuxVitestIdx).toBeGreaterThan(linuxRebuildIdx);

    // ci.yml: Windows package-win job ordering (npm ci -> npm run rebuild:electron -> npm test -> npm run pack:win)
    const winNpmCiIdx = ciWinBlock.indexOf('run: npm ci');
    const winRebuildIdx = ciWinBlock.indexOf('run: npm run rebuild:electron');
    const winVitestIdx = ciWinBlock.indexOf('run: npm test');
    const winPackIdx = ciWinBlock.indexOf('run: npm run pack:win');
    expect(winNpmCiIdx).toBeGreaterThan(0);
    expect(winRebuildIdx).toBeGreaterThan(winNpmCiIdx);
    expect(winVitestIdx).toBeGreaterThan(winRebuildIdx);
    expect(winPackIdx).toBeGreaterThan(winVitestIdx);

    // release.yml: Stage 1A ordering (npm ci --ignore-scripts -> node node_modules/electron/install.js -> npm run rebuild:electron -> npm run test)
    const stage1BSplit = releaseYml.indexOf('  prepare-draft-release:');
    const stage2Split = releaseYml.indexOf('  publish-release:');
    expect(stage1BSplit).toBeGreaterThan(0);
    expect(stage2Split).toBeGreaterThan(stage1BSplit);

    const stage1ABlock = releaseYml.slice(0, stage1BSplit);
    const stage1BBlock = releaseYml.slice(stage1BSplit, stage2Split);

    const s1aIgnoreScriptsIdx = stage1ABlock.indexOf('run: npm ci --ignore-scripts');
    const s1aElectronInstallIdx = stage1ABlock.indexOf('node node_modules/electron/install.js');
    const s1aRebuildIdx = stage1ABlock.indexOf('npm run rebuild:electron');
    const s1aTestIdx = stage1ABlock.indexOf('run: npm run test');
    expect(s1aIgnoreScriptsIdx).toBeGreaterThan(0);
    expect(s1aElectronInstallIdx).toBeGreaterThan(s1aIgnoreScriptsIdx);
    expect(s1aRebuildIdx).toBeGreaterThan(s1aElectronInstallIdx);
    expect(s1aTestIdx).toBeGreaterThan(s1aRebuildIdx);

    // release.yml: Stage 1B ordering (npm ci -> npm run rebuild:electron -> npm run pack:win)
    const s1bNpmCiIdx = stage1BBlock.indexOf('run: npm ci');
    const s1bRebuildIdx = stage1BBlock.indexOf('run: npm run rebuild:electron');
    const s1bPackIdx = stage1BBlock.indexOf('run: npm run pack:win');
    expect(s1bNpmCiIdx).toBeGreaterThan(0);
    expect(s1bRebuildIdx).toBeGreaterThan(s1bNpmCiIdx);
    expect(s1bPackIdx).toBeGreaterThan(s1bRebuildIdx);
  });
});
