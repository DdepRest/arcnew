import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyRestrictiveQaAcl } from './qa-acl.util';
import { acquireQaHostLock, readHostLockMeta, readHostSecret } from './qa-host-lock';
import { getQaPaths } from './qa-paths.util';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('qa-host-lock', () => {
  it('acquires exclusive lock, separates host-lock.json and host.secret, and blocks concurrent acquisition', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-lock-'));
    tempDirs.push(root);
    const paths = getQaPaths(root);

    const first = await acquireQaHostLock(paths, { platform: 'linux' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const meta = readHostLockMeta(paths);
    const secret = readHostSecret(paths);
    expect(meta?.instanceId).toBe(first.handle.meta.instanceId);
    expect(secret?.instanceId).toBe(first.handle.meta.instanceId);
    expect('token' in (meta as any)).toBe(false);

    const second = await acquireQaHostLock(paths, {
      platform: 'linux',
      pingOwner: async () => false
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      // Must NOT steal lock from alive process even if ping fails.
      expect((second as { ok: false; reason: string }).reason).toBe('HOST_UNRESPONSIVE');
    }

    first.handle.release();
    expect(fs.existsSync(paths.hostLockFile)).toBe(false);
  });

  it('reclaims stale lock when PID is dead or confirmed reused', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-stale-'));
    tempDirs.push(root);
    const paths = getQaPaths(root);
    fs.mkdirSync(paths.hostRuntime, { recursive: true });
    fs.writeFileSync(paths.hostLockFile, JSON.stringify({ instanceId: 'old-id', pid: 999999 }), 'utf8');
    fs.writeFileSync(paths.hostLockMeta, JSON.stringify({
      instanceId: 'old-id',
      pid: 999999,
      processCreatedAt: '111',
      startedAt: new Date().toISOString(),
      pipeName: paths.pipeName,
      protocolVersion: 1
    }), 'utf8');

    const acquired = await acquireQaHostLock(paths, {
      platform: 'linux',
      probe: {
        isAlive: () => true,
        getProcessCreatedAt: async (pid) => (pid === 999999 ? '222' : '333')
      }
    });
    expect(acquired.ok).toBe(true);
    if (acquired.ok) acquired.handle.release();
  });

  it('fails closed when Windows ACL runner fails', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-acl-'));
    tempDirs.push(root);
    const res = await applyRestrictiveQaAcl(root, 'directory', {
      platform: 'win32',
      runner: { run: async () => ({ ok: false, stdout: '', stderr: 'access denied', exitCode: 5 }) }
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect((res as { ok: false; error: string }).error).toBe('HOST_ACL_FAILED');
  });

  it('invokes fixed whoami.exe and icacls.exe on win32 simulation', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-acl-ok-'));
    tempDirs.push(root);
    const calls: Array<{ exe: string; args: string[] }> = [];
    const res = await applyRestrictiveQaAcl(root, 'file', {
      platform: 'win32',
      runner: {
        run: async (exe, args) => {
          calls.push({ exe, args });
          if (exe === 'whoami.exe') return { ok: true, stdout: '"DOMAIN\\User","S-1-5-21-100-200-300-1000"\n', stderr: '', exitCode: 0 };
          return { ok: true, stdout: 'processed', stderr: '', exitCode: 0 };
        }
      }
    });
    expect(res.ok).toBe(true);
    expect(calls[0].exe).toBe('whoami.exe');
    expect(calls[1].exe).toBe('icacls.exe');
    expect(calls[1].args).toContain('/inheritance:r');
    expect(calls[1].args.some((a) => a.includes('S-1-5-21-100-200-300-1000'))).toBe(true);
  });

  it('allows only one winner under concurrent startup attempts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-conc-'));
    tempDirs.push(root);
    const paths = getQaPaths(root);
    const [a, b] = await Promise.all([
      acquireQaHostLock(paths, { platform: 'linux' }),
      acquireQaHostLock(paths, { platform: 'linux' })
    ]);
    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    if (a.ok) a.handle.release();
    if (b.ok) b.handle.release();
  });

  it('never steals host.lock with missing/corrupt metadata or old host-recovery.lock based on age', async () => {
    const root1 = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-no-steal-meta-'));
    tempDirs.push(root1);
    const paths1 = getQaPaths(root1);
    fs.mkdirSync(paths1.hostRuntime, { recursive: true });
    fs.writeFileSync(paths1.hostLockFile, '{', 'utf8');
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(paths1.hostLockFile, oldTime, oldTime);

    const r1 = await acquireQaHostLock(paths1, { platform: 'linux' });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect((r1 as { ok: false; reason: string }).reason).toBe('LOCK_CONTENTION');
    expect(fs.existsSync(paths1.hostLockFile)).toBe(true);

    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-no-steal-rec-'));
    tempDirs.push(root2);
    const paths2 = getQaPaths(root2);
    fs.mkdirSync(paths2.hostRuntime, { recursive: true });
    fs.writeFileSync(paths2.hostLockFile, JSON.stringify({ instanceId: 'dead-id' }), 'utf8');
    fs.writeFileSync(paths2.hostLockMeta, JSON.stringify({
      instanceId: 'dead-id',
      pid: 999998,
      processCreatedAt: '1',
      startedAt: oldTime.toISOString(),
      pipeName: paths2.pipeName,
      protocolVersion: 1
    }), 'utf8');
    fs.writeFileSync(paths2.hostRecoveryLock, '', 'utf8');
    fs.utimesSync(paths2.hostRecoveryLock, oldTime, oldTime);

    const r2 = await acquireQaHostLock(paths2, {
      platform: 'linux',
      probe: { isAlive: () => false, getProcessCreatedAt: async () => null }
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect((r2 as { ok: false; reason: string }).reason).toBe('LOCK_CONTENTION');
    expect(fs.existsSync(paths2.hostRecoveryLock)).toBe(true);
  });

  it('does not delete another instance files during release()', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-owner-release-'));
    tempDirs.push(root);
    const paths = getQaPaths(root);
    const first = await acquireQaHostLock(paths, { platform: 'linux' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    fs.writeFileSync(paths.hostLockMeta, JSON.stringify({
      instanceId: 'new-owner-id',
      pid: 1234,
      processCreatedAt: null,
      startedAt: new Date().toISOString(),
      pipeName: paths.pipeName,
      protocolVersion: 1
    }), 'utf8');
    fs.writeFileSync(paths.hostSecretFile, JSON.stringify({
      instanceId: 'new-owner-id',
      token: 'abc',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    }), 'utf8');

    first.handle.release();
    expect(fs.existsSync(paths.hostLockMeta)).toBe(true);
    expect(fs.existsSync(paths.hostSecretFile)).toBe(true);
    expect(fs.existsSync(paths.hostLockFile)).toBe(false);
  });

  it('returns SPAWN_FAILED immediately on async spawn error without waiting full timeout', async () => {
    const { spawnDetachedQaHost } = await import('./qa-host-spawner');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-spawn-err-'));
    tempDirs.push(root);
    const start = Date.now();
    const res = await spawnDetachedQaHost({
      paths: getQaPaths(root),
      isPackaged: true,
      execPath: path.join(root, 'definitely-missing-executable-arc-qa'),
      waitTimeoutMs: 5_000
    });
    const elapsed = Date.now() - start;
    expect(res.ok).toBe(false);
    if (!res.ok) expect((res as { ok: false; error: string }).error).toContain('SPAWN_FAILED');
    expect(elapsed).toBeLessThan(2_000);
  });
});
