import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ARC_MAINTENANCE_EXIT_CODE,
  acquireMaintenanceLease,
  canonicalizeWinInstallDir,
  computeInstallHash16,
  evaluateOwnerStale,
  isSameFileTime,
  parseFileTimeBigInt,
  validateGateMetadata,
  type ArcProcessProbe
} from './maintenance-lock.util';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const manifestHook = require('../../../scripts/after-pack-manifest.cjs');

const SHARED_HASH_VECTORS: Array<{ raw: string; norm: string; hash16: string }> = [
  { raw: 'C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.', norm: 'c:\\users\\user\\appdata\\local\\programs\\a.r.c.', hash16: '59552927694e7fb5' },
  { raw: 'C:/Users/User/AppData/Local/Programs/A.R.C./', norm: 'c:\\users\\user\\appdata\\local\\programs\\a.r.c.', hash16: '59552927694e7fb5' },
  { raw: 'C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.\\', norm: 'c:\\users\\user\\appdata\\local\\programs\\a.r.c.', hash16: '59552927694e7fb5' },
  { raw: 'C:\\Program Files\\A.R.C.\\sub\\..', norm: 'c:\\program files\\a.r.c.', hash16: '772acc273bcf1962' },
  { raw: 'C:\\Users\\Андрей\\AppData\\Local\\Programs\\A.R.C.', norm: 'c:\\users\\андрей\\appdata\\local\\programs\\a.r.c.', hash16: 'c50774812ea56506' },
  { raw: "C:\\Users\\O'Brien\\Programs\\A.R.C.\\", norm: "c:\\users\\o'brien\\programs\\a.r.c.", hash16: 'f5191e57afbdfbc1' },
  { raw: 'C:\\', norm: 'c:\\', hash16: '3dc8472eaebe1a9d' },
  { raw: 'C:/', norm: 'c:\\', hash16: '3dc8472eaebe1a9d' },
  { raw: 'D:\\Apps\\My A.R.C. (Test)\\', norm: 'd:\\apps\\my a.r.c. (test)', hash16: '76d9dc4eb4f1c1d8' },
  { raw: 'c:\\apps\\a.r.c.\\.\\', norm: 'c:\\apps\\a.r.c.', hash16: '82e120cb7cc4876d' }
];

function makeProbe(aliveMap: Record<number, string | null>, clockKind: 'win32-filetime-utc' | 'linux-proc-ticks' = 'win32-filetime-utc'): ArcProcessProbe {
  return {
    clockKind,
    isPidAlive: (pid) => Object.prototype.hasOwnProperty.call(aliveMap, pid),
    getProcessFileTimeUtc: async (pid) => (Object.prototype.hasOwnProperty.call(aliveMap, pid) ? aliveMap[pid] : null)
  };
}

describe('maintenance-lock.util & after-pack-manifest (ARC-162 v7)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-maint-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('matches all shared canonicalization and SHA-256 hash16 test vectors', () => {
    for (const vec of SHARED_HASH_VECTORS) {
      expect(canonicalizeWinInstallDir(vec.raw)).toBe(vec.norm);
      expect(computeInstallHash16(vec.raw)).toBe(vec.hash16);
    }
    expect(() => canonicalizeWinInstallDir('')).toThrow();
    expect(() => canonicalizeWinInstallDir('relative/path')).toThrow();
    expect(() => canonicalizeWinInstallDir('C:\\bad\0path')).toThrow();
  });

  it('preserves full 64-bit FILETIME precision via decimal strings and BigInt', () => {
    const a = '134118423191234567';
    const b = '134118423191234568';
    expect(Number(a)).toBe(Number(b)); // confirms JS number loses precision
    expect(parseFileTimeBigInt(a)).not.toBe(parseFileTimeBigInt(b));
    expect(isSameFileTime(a, '134118423192234567')).toBe(true); // +100 ms exact
    expect(isSameFileTime(a, '134118423192234568')).toBe(false); // >100 ms
    expect(parseFileTimeBigInt('12345')).toBeNull();
  });

  it('validates gate metadata strictly and rejects null FILETIME for setup/uninstaller', () => {
    const nonce = '0123456789abcdef0123456789abcdef';
    expect(validateGateMetadata({
      version: 1, role: 'setup', pid: 100, fileTimeUtc: '134118423191234567', installDir: 'c:\\arc', nonce
    })).not.toBeNull();
    expect(validateGateMetadata({
      version: 1, role: 'setup', pid: 100, fileTimeUtc: null, installDir: 'c:\\arc', nonce
    })).toBeNull();
    expect(validateGateMetadata({
      version: 1, role: 'app', pid: 100, fileTimeUtc: null, installDir: 'c:\\arc', nonce
    })).not.toBeNull();
    expect(validateGateMetadata({
      version: 2, role: 'setup', pid: 100, fileTimeUtc: '134118423191234567', installDir: 'c:\\arc', nonce
    })).toBeNull();
    expect(validateGateMetadata({
      version: 1, role: 'app', pid: 100, fileTimeUtc: 134118423191234567, installDir: 'c:\\arc', nonce
    })).toBeNull();
  });

  it('allows simultaneous leases for normal, qa-target, qa-host, and acceptance modes', async () => {
    const execPath = 'C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.\\A.R.C..exe';
    const probe = makeProbe({
      1001: '134118423191234567',
      1002: '134118423191234568',
      1003: '134118423191234569',
      1004: '134118423191234570'
    });
    const modes = ['normal', 'qa-target', 'qa-host', 'acceptance'] as const;
    const handles = [];
    for (let i = 0; i < modes.length; i += 1) {
      const res = await acquireMaintenanceLease({
        mode: modes[i],
        execPath,
        platform: 'win32',
        maintenanceDirOverride: tmpDir,
        pid: 1001 + i,
        probe
      });
      expect(res.ok).toBe(true);
      if (res.ok) handles.push(res);
    }
    expect(handles.length).toBe(4);
    // Gate file must be released after lease registration.
    expect(fs.existsSync(handles[0].gatePath)).toBe(false);
    // All four lease files must coexist simultaneously.
    for (const h of handles) {
      expect(fs.existsSync(h.leasePath)).toBe(true);
    }
    // Idempotent release removes only its own lease.
    for (const h of handles) {
      h.release();
      h.release();
      expect(fs.existsSync(h.leasePath)).toBe(false);
    }
  });

  it('blocks app startup with exitCode 75 when Setup or Uninstaller owns gate.lock', async () => {
    const execPath = 'C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.\\A.R.C..exe';
    const hash16 = computeInstallHash16('C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.');
    const gatePath = path.join(tmpDir, `${hash16}.gate.lock`);
    const nonce = 'abcdef0123456789abcdef0123456789';

    for (const role of ['setup', 'uninstaller'] as const) {
      fs.writeFileSync(gatePath, JSON.stringify({
        version: 1, role, pid: 2222, clockKind: 'win32-filetime-utc',
        fileTimeUtc: '134118423191234567', installDir: 'c:\\users\\user\\appdata\\local\\programs\\a.r.c.', nonce
      }), 'utf8');
      const res = await acquireMaintenanceLease({
        mode: 'normal',
        execPath,
        platform: 'win32',
        maintenanceDirOverride: tmpDir,
        pid: 3333,
        probe: makeProbe({ 2222: '134118423191234567', 3333: '134118423199999999' }),
        waitTimeoutMs: 120
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        const fail = res as { ok: false; exitCode: number; ownerRole?: string };
        expect(fail.exitCode).toBe(ARC_MAINTENANCE_EXIT_CODE);
        expect(fail.ownerRole).toBe(role);
      }
      expect(fs.existsSync(gatePath)).toBe(true);
    }
  });

  it('recovers stale app-owned gate only when PID absent or reused, never when FILETIME is null', async () => {
    const execPath = 'C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.\\A.R.C..exe';
    const hash16 = computeInstallHash16('C:\\Users\\User\\AppData\\Local\\Programs\\A.R.C.');
    const gatePath = path.join(tmpDir, `${hash16}.gate.lock`);
    const nonce = 'fedcba9876543210fedcba9876543210';

    // PID reuse (different FILETIME) -> stale
    expect(await evaluateOwnerStale(
      { pid: 4000, clockKind: 'win32-filetime-utc', fileTimeUtc: '134118423191234567' },
      makeProbe({ 4000: '134118423991234567' })
    )).toBe('stale');

    // Absent PID -> stale
    expect(await evaluateOwnerStale(
      { pid: 4001, clockKind: 'win32-filetime-utc', fileTimeUtc: '134118423191234567' },
      makeProbe({})
    )).toBe('stale');

    // Live PID + null FILETIME -> unknown (fail-closed)
    expect(await evaluateOwnerStale(
      { pid: 4002, clockKind: 'win32-filetime-utc', fileTimeUtc: null },
      makeProbe({ 4002: '134118423191234567' })
    )).toBe('unknown');

    // Live PID + query failure -> unknown (fail-closed)
    expect(await evaluateOwnerStale(
      { pid: 4003, clockKind: 'win32-filetime-utc', fileTimeUtc: '134118423191234567' },
      makeProbe({ 4003: null })
    )).toBe('unknown');

    // Integration: app recovers stale app gate with dead PID
    fs.writeFileSync(gatePath, JSON.stringify({
      version: 1, role: 'app', pid: 999999, clockKind: 'win32-filetime-utc',
      fileTimeUtc: '134118423191234567', installDir: 'c:\\users\\user\\appdata\\local\\programs\\a.r.c.', nonce
    }), 'utf8');
    const recovered = await acquireMaintenanceLease({
      mode: 'qa-target',
      execPath,
      platform: 'win32',
      maintenanceDirOverride: tmpDir,
      pid: 5000,
      probe: makeProbe({ 5000: '134118423199999999' })
    });
    expect(recovered.ok).toBe(true);
    if (recovered.ok) recovered.release();
  });

  it('generates deterministic core manifest, preserves protected roots, keeps A.R.C..exe, and rejects symlinks', () => {
    const appDir = path.join(tmpDir, 'win-unpacked');
    fs.mkdirSync(path.join(appDir, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'resources', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'resources', 'models', 'silero-v5'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'resources', 'resources', 'python-embed'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'data', 'database'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'user_data'), { recursive: true });

    fs.writeFileSync(path.join(appDir, 'A.R.C..exe'), 'exe');
    fs.writeFileSync(path.join(appDir, 'locales', 'ru.pak'), 'pak');
    fs.writeFileSync(path.join(appDir, 'resources', 'app.asar'), 'asar');
    fs.writeFileSync(path.join(appDir, 'resources', 'arc-core-manifest.txt'), 'self');
    fs.writeFileSync(path.join(appDir, 'resources', 'scripts', 'stt_worker.js'), 'js');
    fs.writeFileSync(path.join(appDir, 'resources', 'models', 'silero-v5', 'v5_6_ru.pt'), 'model');
    fs.writeFileSync(path.join(appDir, 'resources', 'resources', 'python-embed', 'python.exe'), 'py');
    fs.writeFileSync(path.join(appDir, 'data', 'database', 'arc.db'), 'db');
    fs.writeFileSync(path.join(appDir, 'user_data', 'note.txt'), 'note');
    fs.writeFileSync(path.join(appDir, '.env'), 'SECRET=1');

    const m = manifestHook.buildCoreManifest(appDir);
    const lines = m.text.trimEnd().split('\n');
    expect(lines[0]).toBe('ARC-CORE-MANIFEST-V1');
    expect(lines[lines.length - 1]).toBe('ARC-CORE-MANIFEST-END');
    expect(lines[1]).toBe(`ENTRIES=${m.totalEntries}`);
    expect(lines).toContain('F|A.R.C..exe');
    expect(lines).toContain('F|resources\\app.asar');
    expect(lines).toContain('F|resources\\scripts\\stt_worker.js');
    expect(m.text).not.toContain('arc-core-manifest.txt');
    for (const excluded of ['data', 'models', 'python-embed', 'user_data', '.env']) {
      expect(m.text.toLowerCase()).not.toContain(`|${excluded}`);
      expect(m.text.toLowerCase()).not.toContain(`\\${excluded}`);
    }
    // Deepest-first directory order check
    const dirLines = lines.filter((l: string) => l.startsWith('D|'));
    expect(dirLines.indexOf('D|resources\\scripts')).toBeLessThan(dirLines.indexOf('D|resources'));

    // Reject symlinks via lstat
    const symTarget = path.join(tmpDir, 'outside.txt');
    fs.writeFileSync(symTarget, 'outside');
    fs.symlinkSync(symTarget, path.join(appDir, 'evil-link.txt'));
    expect(() => manifestHook.buildCoreManifest(appDir)).toThrow(/symbolic link/i);
  });
});
