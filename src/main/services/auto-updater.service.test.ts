import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.12', isPackaged: false, getPath: () => os.tmpdir(), quit: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }
}));

import { AutoUpdaterService } from './auto-updater.service';
import { spawnInstallerDetached } from './auto-updater-io.util';
import type { AutoUpdateState, GitHubReleasePayload } from '../../shared/config/updater';

function makeSyntheticExeBuffer(payload = 'ARC-TEST-INSTALLER'): Buffer {
  const buf = Buffer.alloc(64 + payload.length);
  buf[0] = 0x4d; buf[1] = 0x5a;
  buf.write(payload, 64, 'utf8');
  return buf;
}

describe('AutoUpdaterService', () => {
  let tmpDir: string;
  let exeBuf: Buffer;
  let exeHash: string;
  let releasePayload: GitHubReleasePayload;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-updater-test-'));
    exeBuf = makeSyntheticExeBuffer('ARC-SETUP-1.0.13');
    exeHash = crypto.createHash('sha256').update(exeBuf).digest('hex');
    releasePayload = {
      tag_name: 'v1.0.13',
      body: '## Highlights\n- Branded NSIS installer',
      html_url: 'https://github.com/DdepRest/arcnew/releases/tag/v1.0.13',
      assets: [
        { name: 'ARC-Setup-1.0.13-x64.exe', browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/ARC-Setup-1.0.13-x64.exe', size: exeBuf.length },
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/SHA256SUMS.txt' }
      ]
    };
  });

  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('downloads, verifies SHA-256, marks ready, notifies once, and launches installer preserving installDir', async () => {
    const events: AutoUpdateState[] = [];
    const spawnInstaller = vi.fn().mockResolvedValue(undefined);
    const quitApp = vi.fn();
    const notifyReadyToast = vi.fn();
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => true, getUserDataDir: () => tmpDir,
      getInstallDir: () => 'C:\\Users\\Operator\\AppData\\Local\\Programs\\A.R.C.',
      fetchRelease: async () => releasePayload,
      fetchManifest: async () => `${exeHash}  ARC-Setup-1.0.13-x64.exe\n`,
      downloadToFile: async (_url, destPath, _signal, onProgress) => {
        fs.writeFileSync(destPath, exeBuf); onProgress(exeBuf.length, exeBuf.length, exeBuf.length); return exeBuf.length;
      },
      spawnInstaller, quitApp, broadcastState: (s) => events.push(s), notifyReadyToast, minInstallerBytes: 16, platform: 'win32'
    });

    expect((await updater.checkForUpdates({ autoDownload: false })).hasUpdate).toBe(true);
    const dlRes = await updater.downloadUpdate();
    expect(dlRes.success).toBe(true);
    expect(dlRes.state.phase).toBe('ready');
    expect(dlRes.state.verificationMethod).toBe('sha256');
    expect(dlRes.state.downloadedFilePath).toBe('ARC-Setup-1.0.13-x64.exe');
    expect(notifyReadyToast).toHaveBeenCalledWith('1.0.13');

    const installRes = await updater.installUpdateNow();
    expect(installRes.success).toBe(true);
    expect(spawnInstaller).toHaveBeenCalledWith(
      path.join(tmpDir, 'updates', 'ARC-Setup-1.0.13-x64.exe'),
      ['/S', '--updated', '--force-run', '/D=C:\\Users\\Operator\\AppData\\Local\\Programs\\A.R.C.']
    );
    expect(quitApp).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.phase === 'verifying')).toBe(true);
  });

  it('does NOT quit A.R.C. when installer spawn fails and surfaces error state with retry enabled', async () => {
    const quitApp = vi.fn();
    const spawnInstaller = vi.fn().mockRejectedValue(new Error('EACCES: permission denied'));
    const events: AutoUpdateState[] = [];
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => true, getUserDataDir: () => tmpDir,
      getInstallDir: () => 'C:\\Programs\\A.R.C.',
      fetchRelease: async () => releasePayload,
      fetchManifest: async () => `${exeHash}  ARC-Setup-1.0.13-x64.exe\n`,
      downloadToFile: async (_url, destPath) => { fs.writeFileSync(destPath, exeBuf); return exeBuf.length; },
      spawnInstaller, quitApp, broadcastState: (s) => events.push(s), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });

    await updater.checkForUpdates();
    await updater.downloadUpdate();
    const installRes = await updater.installUpdateNow();

    expect(installRes.success).toBe(false);
    expect(installRes.state.phase).toBe('error');
    expect(installRes.state.canAutoInstall).toBe(true);
    expect(installRes.error).toContain('EACCES');
    expect(quitApp).not.toHaveBeenCalled();
  });

  it('prevents concurrent duplicate installer launches while spawn confirmation is pending', async () => {
    let resolveSpawn!: () => void;
    const spawnInstaller = vi.fn().mockImplementation(() => new Promise<void>((res) => { resolveSpawn = res; }));
    const quitApp = vi.fn();
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => true, getUserDataDir: () => tmpDir,
      getInstallDir: () => 'C:\\Programs\\A.R.C.',
      fetchRelease: async () => releasePayload,
      fetchManifest: async () => `${exeHash}  ARC-Setup-1.0.13-x64.exe\n`,
      downloadToFile: async (_url, destPath) => { fs.writeFileSync(destPath, exeBuf); return exeBuf.length; },
      spawnInstaller, quitApp, broadcastState: vi.fn(), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });

    await updater.checkForUpdates();
    await updater.downloadUpdate();

    const first = updater.installUpdateNow();
    await new Promise((r) => setTimeout(r, 15));
    expect(quitApp).not.toHaveBeenCalled();
    const second = await updater.installUpdateNow();
    expect(second.success).toBe(false);
    expect(spawnInstaller).toHaveBeenCalledTimes(1);

    resolveSpawn();
    const firstRes = await first;
    expect(firstRes.success).toBe(true);
    expect(quitApp).toHaveBeenCalledTimes(1);
  });

  it('spawnInstallerDetached rejects on ENOENT and resolves after valid child process spawn', async () => {
    const missing = path.join(tmpDir, 'nonexistent-arc-setup.exe');
    await expect(spawnInstallerDetached(missing, [], 2000)).rejects.toThrow();
    await expect(spawnInstallerDetached(process.execPath, ['-e', 'process.exit(0)'], 3000)).resolves.toBeUndefined();
  });

  it('blocks installation when SHA-256 mismatches and removes partial file', async () => {
    const spawnInstaller = vi.fn().mockResolvedValue(undefined);
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => true, getUserDataDir: () => tmpDir, getInstallDir: () => 'C:\\Programs\\A.R.C.',
      fetchRelease: async () => releasePayload, fetchManifest: async () => `${'0'.repeat(64)}  ARC-Setup-1.0.13-x64.exe\n`,
      downloadToFile: async (_url, destPath) => { fs.writeFileSync(destPath, exeBuf); return exeBuf.length; },
      spawnInstaller, quitApp: vi.fn(), broadcastState: vi.fn(), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });
    await updater.checkForUpdates();
    const dlRes = await updater.downloadUpdate();
    expect(dlRes.success).toBe(false);
    expect(dlRes.state.error).toContain('SHA256');
    expect(spawnInstaller).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmpDir, 'updates', 'ARC-Setup-1.0.13-x64.exe.part'))).toBe(false);
  });

  it('refuses auto-install without integrity manifest', async () => {
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => true, getUserDataDir: () => tmpDir, getInstallDir: () => 'C:\\Programs\\A.R.C.',
      fetchRelease: async () => ({ ...releasePayload, assets: [releasePayload.assets![0]] }),
      fetchManifest: async () => '', downloadToFile: async () => 0,
      spawnInstaller: vi.fn().mockResolvedValue(undefined), quitApp: vi.fn(), broadcastState: vi.fn(), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });
    await updater.checkForUpdates();
    expect((await updater.downloadUpdate()).state.error).toContain('SHA-256/SHA-512');
  });

  it('refuses auto-download and self-overwrite in unpackaged dev mode', async () => {
    const downloadToFile = vi.fn();
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.12', isPackaged: () => false, getUserDataDir: () => tmpDir, getInstallDir: () => tmpDir,
      fetchRelease: async () => releasePayload, fetchManifest: async () => '', downloadToFile,
      spawnInstaller: vi.fn().mockResolvedValue(undefined), quitApp: vi.fn(), broadcastState: vi.fn(), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });
    await updater.checkForUpdates({ autoDownload: true });
    expect((await updater.downloadUpdate()).success).toBe(false);
    expect(downloadToFile).not.toHaveBeenCalled();
  });

  it('returns up-to-date when versions match', async () => {
    const updater = new AutoUpdaterService({
      getVersion: () => '1.0.13', isPackaged: () => true, getUserDataDir: () => tmpDir, getInstallDir: () => tmpDir,
      fetchRelease: async () => releasePayload, fetchManifest: async () => '', downloadToFile: vi.fn(),
      spawnInstaller: vi.fn().mockResolvedValue(undefined), quitApp: vi.fn(), broadcastState: vi.fn(), notifyReadyToast: vi.fn(), minInstallerBytes: 16, platform: 'win32'
    });
    expect(await updater.checkForUpdates()).toMatchObject({ success: true, hasUpdate: false, currentVersion: '1.0.13', latestVersion: '1.0.13' });
  });

  it('build/installer.nsh enforces ARC-162 v7 gate protocol, graceful shutdown, and 3-phase manifest allowlist', () => {
    const root = path.resolve(__dirname, '../../..');
    const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8');
    const ebUninstaller = fs.readFileSync(path.join(root, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'uninstaller.nsh'), 'utf8');
    const entryMain = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

    // Hook & entrypoint wiring
    expect(pkg.build.afterPack).toBe('./scripts/after-pack-manifest.cjs');
    expect(entryMain.indexOf('acquireMaintenanceLease')).toBeGreaterThan(-1);
    expect(entryMain.indexOf('acquireMaintenanceLease')).toBeLessThan(entryMain.indexOf("import('./bootstrap/qa-host.bootstrap')"));
    expect(entryMain.indexOf('acquireMaintenanceLease')).toBeLessThan(entryMain.indexOf("import('./bootstrap/qa-target.bootstrap')"));
    expect(entryMain.indexOf('acquireMaintenanceLease')).toBeLessThan(entryMain.indexOf("import('./bootstrap/normal-app.bootstrap')"));
    expect(entryMain.indexOf('acquireMaintenanceLease')).toBeLessThan(entryMain.indexOf("import('./services/qa/acceptance/acceptance-bootstrap')"));

    // Both compilation contexts & zero force-kill / recursive deletion
    expect(ebUninstaller).toContain('!ifmacrodef customRemoveFiles');
    expect(nsh).toContain('!macro customCheckAppRunning');
    expect(nsh).toContain('!macro customInstall');
    expect(nsh).toContain('!macro customRemoveFiles');
    expect(nsh).toContain('!ifdef BUILD_UNINSTALLER');
    expect(nsh).toContain('!ifndef BUILD_UNINSTALLER');
    for (const forbidden of ['KILL_PROCESS', 'taskkill', 'Stop-Process', 'TerminateProcess', 'Remove-Item', 'RMDir /r']) {
      expect(nsh).not.toContain(forbidden);
    }

    // CreateFileW DELETE access + FILE_FLAG_DELETE_ON_CLOSE + compatible sharing flags
    expect(nsh).toContain('i 0xC0010000, i 0x00000005, p 0, i 1, i 0x04000080');
    expect(nsh).toContain('i 0x80000000, i 0x00000007, p 0, i 3, i 0x00000080');
    expect(nsh).toContain('GetProcessTimes');
    expect(nsh).toContain('FlushFileBuffers');
    expect(nsh).toContain('SetEnvironmentVariableW');
    expect(nsh).toContain('GetTickCount64');
    expect(nsh).toContain('GetModuleFileNameW');
    expect(nsh).toContain('ConvertFrom-Json');

    // First-migration fail-closed & customInstall release order BEFORE doStartApp
    expect(nsh).toContain('ArcSafeUninstall');
    expect(nsh).toContain('ArcSafeUninstallPath');
    expect(nsh).toContain('ArcCoreManifestSha256');
    const customInstallBody = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macro customRemoveFiles'));
    expect(customInstallBody.indexOf('WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcCoreManifestSha256"')).toBeGreaterThan(-1);
    expect(customInstallBody.indexOf('WriteRegDWORD SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstall" 1')).toBeGreaterThan(-1);
    expect(customInstallBody.indexOf('Call arcCloseGateHandle')).toBeGreaterThan(customInstallBody.indexOf('ReadRegStr $R2 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ArcSafeUninstallPath"'));

    // Idempotent Uninstaller state machine & 3-phase manifest allowlist
    expect(nsh).toContain('"setup-handoff"');
    expect(nsh).toContain('"standalone-owned"');
    expect(nsh).toContain('un.onUninstSuccess');
    expect(nsh).toContain('Delete /REBOOTOK');
    expect(nsh).toContain('RMDir /REBOOTOK');
    expect(nsh).toContain('ReparsePoint');
    expect(nsh).not.toContain("rel.Contains('..')");

    const customRemoveBody = nsh.slice(nsh.indexOf('!macro customRemoveFiles'));
    const waitPos = customRemoveBody.indexOf('Call un.arcWaitLeasesAndProcesses');
    const validatePos = customRemoveBody.indexOf('Call un.arcValidateAndPreflightManifest');
    const abortPos = customRemoveBody.indexOf('Abort "A.R.C. manifest validation');
    const cleanPos = customRemoveBody.indexOf('Call un.arcApplyManifestCleanup');
    const nsisFilesPos = customRemoveBody.indexOf('Call un.arcHandleNsisGeneratedFiles');
    expect(waitPos).toBeGreaterThan(-1);
    expect(validatePos).toBeGreaterThan(waitPos);
    expect(abortPos).toBeGreaterThan(validatePos);
    expect(cleanPos).toBeGreaterThan(abortPos);
    expect(nsisFilesPos).toBeGreaterThan(cleanPos);

    // Per-function exact stack balance check (accounts for arity, nsExec::ExecToStack, System::Alloc, and ?e)
    const codeOnly = nsh.split(/\r?\n/).filter((l) => !l.trim().startsWith(';')).join('\n');
    const calleeArity: Record<string, number> = {
      arcSetEnvChecked: 2,
      arcCloseGateHandle: 0,
      arcReadSelfIdentity: 0,
      arcComputeHash16: 1,
      arcEnsureMaintDir: 0,
      arcGenerateNonce: 0,
      arcWriteGateMetadata: 1,
      arcAcquireGateWithBudget: 2,
      arcWaitLeasesAndProcesses: 1,
      arcSecondaryFileProbe: 0,
      arcCheckMigrationAndDirPolicy: 0,
      arcVerifyAndHashInstalledManifest: 0,
      arcValidateSetupHandoff: 0,
      arcValidateAndPreflightManifest: 0,
      arcApplyManifestCleanup: 0,
      arcHandleNsisGeneratedFiles: 0
    };
    const fnMatches = codeOnly.match(/^Function\s+[^\n]+[\s\S]*?^FunctionEnd/gm) || [];
    expect(fnMatches.length).toBeGreaterThanOrEqual(15);
    for (const fnBody of fnMatches) {
      const nameMatch = fnBody.match(/^Function\s+(?:\$\{_PREFIX\}|un\.)?([A-Za-z0-9_]+)/);
      if (!nameMatch || nameMatch[1] === 'onUninstSuccess') continue;
      const fnName = nameMatch[1];
      const expectedArity = calleeArity[fnName];
      expect(expectedArity).toBeDefined();
      const pushes = (fnBody.match(/\bPush\s+/g) || []).length;
      const pops = (fnBody.match(/\bPop\s+\$/g) || []).length;
      const nsExecs = (fnBody.match(/nsExec::ExecToStack\b/g) || []).length;
      const allocs = (fnBody.match(/System::Alloc\b/g) || []).length;
      const lastErrs = (fnBody.match(/\?e(?=['"])/g) || []).length;
      const callNames = [...fnBody.matchAll(/\bCall\s+(?:\$\{_PREFIX\}|un\.)?([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      const consumedByCalls = callNames.reduce((acc, cn) => acc + (calleeArity[cn] ?? 0), 0);
      const netDelta = pushes + nsExecs * 2 + allocs + lastErrs - pops - consumedByCalls;
      expect(netDelta, `Stack imbalance in ${fnName}`).toBe(expectedArity === 0 ? 0 : -expectedArity);
    }
    expect((codeOnly.match(/\bFileOpen\b/g) || []).length).toBeLessThanOrEqual((codeOnly.match(/\bFileClose\b/g) || []).length);
    expect((codeOnly.match(/\bFileOpen\b/g) || []).length).toBe(3);
    expect((codeOnly.match(/System::Alloc\b/g) || []).length).toBeLessThanOrEqual((codeOnly.match(/System::Free\b/g) || []).length);
    expect(nsh).toMatch(/^\s*RMDir\s+"\$INSTDIR"\s*$/m);
  });

  it('verify-latest-yml strictly enforces url, sha512, and size inside the matching files[] entry', () => {
    const root = path.resolve(__dirname, '../../..');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { verifyLatestYmlText } = require(path.join(root, 'scripts', 'verify-latest-yml.cjs'));
    const asset = 'ARC-Setup-1.0.13-x64.exe';
    const sha512 = crypto.createHash('sha512').update(exeBuf).digest('base64');
    const size = exeBuf.length;

    const validYml = [
      'version: 1.0.13',
      'files:',
      `  - url: ${asset}`,
      `    sha512: ${sha512}`,
      `    size: ${size}`,
      `path: ${asset}`,
      `sha512: ${sha512}`,
      "releaseDate: '2027-01-02T00:00:00.000Z'"
    ].join('\n');
    expect(verifyLatestYmlText({ yamlText: validYml, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(true);

    // Missing files[].size MUST fail
    const noSize = validYml.replace(`    size: ${size}\n`, '');
    expect(verifyLatestYmlText({ yamlText: noSize, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);

    // Wrong files[].size MUST fail
    const wrongSize = validYml.replace(`size: ${size}`, `size: ${size + 1}`);
    expect(verifyLatestYmlText({ yamlText: wrongSize, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);

    // Mismatched files[].sha512 MUST fail even if top-level sha512 matches
    const wrongEntryHash = validYml.replace(`    sha512: ${sha512}`, '    sha512: AAAABBBBCCCC');
    expect(verifyLatestYmlText({ yamlText: wrongEntryHash, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);

    // Missing files[].sha512 MUST fail even if top-level sha512 matches
    const noEntryHash = validYml.replace(`    sha512: ${sha512}\n`, '');
    expect(verifyLatestYmlText({ yamlText: noEntryHash, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);

    // Wrong url MUST fail
    const wrongUrl = validYml.replace(`url: ${asset}`, 'url: ARC-Portable-1.0.13-x64.exe');
    expect(verifyLatestYmlText({ yamlText: wrongUrl, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);

    // Duplicate entry for same url MUST fail
    const dup = validYml.replace(`path: ${asset}`, `  - url: ${asset}\n    sha512: ${sha512}\n    size: ${size}\npath: ${asset}`);
    expect(verifyLatestYmlText({ yamlText: dup, expectedVersion: '1.0.13', expectedAssetName: asset, actualSize: size, actualSha512: sha512 }).ok).toBe(false);
  });
});
