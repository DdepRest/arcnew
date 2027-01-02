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

  it('build/installer.nsh verifies EXE/app.asar unlock BEFORE deleting any file and preserves user dirs', () => {
    const root = path.resolve(__dirname, '../../..');
    const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8');
    const ebUninstaller = fs.readFileSync(path.join(root, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'uninstaller.nsh'), 'utf8');

    expect(ebUninstaller).toContain('!ifmacrodef customRemoveFiles');
    expect(nsh).toContain('!macro customRemoveFiles');
    expect(nsh).toContain('!ifdef BUILD_UNINSTALLER');
    expect(nsh).not.toMatch(/RMDir\s+\/r\s+"?\$INSTDIR"?\s*$/im);
    expect(nsh).not.toMatch(/RMDir\s+\/r\s+"\$INSTDIR\\resources"\s*$/im);
    for (const preserved of ['data', 'silero_env', 'python-embed', 'Voice', 'models', 'logs', 'backups', 'user_data', '.env']) {
      expect(nsh).toContain(`StrCmp $R2 "${preserved}"`);
    }

    const customRemoveStart = nsh.indexOf('!macro customRemoveFiles');
    const customRemoveBody = nsh.slice(customRemoveStart);
    const waitPos = customRemoveBody.indexOf('Call un.arcWaitAndVerifyUnlocked');
    const abortPos = customRemoveBody.indexOf('Abort ');
    const cleanPos = customRemoveBody.indexOf('Call un.arcCleanRootDir');
    expect(waitPos).toBeGreaterThan(-1);
    expect(abortPos).toBeGreaterThan(waitPos);
    expect(cleanPos).toBeGreaterThan(abortPos);
    expect(nsh).toContain('FileOpen $R2 "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" a');
    expect(nsh).toContain('FileOpen $R3 "$INSTDIR\\resources\\app.asar" a');

    const codeOnly = nsh.split(/\r?\n/).filter((l) => !l.trim().startsWith(';')).join('\n');
    expect((codeOnly.match(/\bPush\s+\$/g) || []).length).toBe((codeOnly.match(/\bPop\s+\$/g) || []).length);
    expect((codeOnly.match(/\bFindFirst\b/g) || []).length).toBe((codeOnly.match(/\bFindClose\b/g) || []).length);
    expect((codeOnly.match(/\bFileOpen\b/g) || []).length).toBe((codeOnly.match(/\bFileClose\b/g) || []).length);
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
