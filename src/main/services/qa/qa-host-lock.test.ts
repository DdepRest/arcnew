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
    fs.writeFileSync(paths.hostLockFile, '{}', 'utf8');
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
});
