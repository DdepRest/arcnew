import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { QaPaths } from './qa-paths.util';
import { applyRestrictiveQaAcl, type QaAclCommandRunner } from './qa-acl.util';

export interface QaHostLockMeta {
  instanceId: string;
  pid: number;
  processCreatedAt: string | null;
  startedAt: string;
  pipeName: string;
  protocolVersion: 1;
}

export interface QaHostSecretRecord {
  instanceId: string;
  token: string;
  issuedAt: string;
  expiresAt: string;
}

export interface QaHostLockHandle {
  fd: number;
  meta: QaHostLockMeta;
  secret: QaHostSecretRecord;
  release: () => void;
}

export interface QaProcessProbe {
  isAlive: (pid: number) => boolean;
  getProcessCreatedAt: (pid: number) => Promise<string | null>;
}

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function readJsonOwnerInstanceId(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return raw && typeof raw.instanceId === 'string' ? raw.instanceId : null;
  } catch {
    return null;
  }
}

function unlinkIfOwned(filePath: string, expectedInstanceId: string): void {
  const owner = readJsonOwnerInstanceId(filePath);
  if (owner === expectedInstanceId) {
    safeUnlink(filePath);
  }
}

function writeJsonAtomicSync(filePath: string, data: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

export async function defaultGetProcessCreatedAt(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const endParen = stat.lastIndexOf(')');
      if (endParen === -1) return null;
      const fields = stat.slice(endParen + 2).trim().split(/\s+/);
      // Field 22 (index 19 after comm + state/ppid offset) is starttime in clock ticks.
      return fields[19] || null;
    } catch {
      return null;
    }
  }
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const script = `[Console]::Write((Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks)`;
      execFile('powershell.exe', ['-NoProfile', '-Command', script], { shell: false, windowsHide: true, timeout: 4_000 }, (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const raw = String(stdout ?? '').trim();
        resolve(/^\d+$/.test(raw) ? raw : null);
      });
    });
  }
  return null;
}

export const defaultProcessProbe: QaProcessProbe = {
  isAlive: defaultIsPidAlive,
  getProcessCreatedAt: defaultGetProcessCreatedAt
};

export function readHostLockMeta(paths: QaPaths): QaHostLockMeta | null {
  try {
    if (!fs.existsSync(paths.hostLockMeta)) return null;
    const raw = JSON.parse(fs.readFileSync(paths.hostLockMeta, 'utf8'));
    if (
      !raw ||
      typeof raw.instanceId !== 'string' ||
      !Number.isInteger(raw.pid) ||
      typeof raw.pipeName !== 'string' ||
      raw.protocolVersion !== 1
    ) {
      return null;
    }
    return raw as QaHostLockMeta;
  } catch {
    return null;
  }
}

export function readHostSecret(paths: QaPaths): QaHostSecretRecord | null {
  try {
    if (!fs.existsSync(paths.hostSecretFile)) return null;
    const raw = JSON.parse(fs.readFileSync(paths.hostSecretFile, 'utf8'));
    if (
      !raw ||
      typeof raw.instanceId !== 'string' ||
      typeof raw.token !== 'string' ||
      typeof raw.expiresAt !== 'string'
    ) {
      return null;
    }
    return raw as QaHostSecretRecord;
  } catch {
    return null;
  }
}

function tryAcquireRecoveryLock(lockPath: string): number | null {
  try {
    // Never steal host-recovery.lock by age alone — another process may still own it.
    return fs.openSync(lockPath, 'wx', 0o600);
  } catch {
    return null;
  }
}

function safeUnlink(p: string): void {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    // Best-effort cleanup
  }
}

export type AcquireQaHostLockResult =
  | { ok: true; handle: QaHostLockHandle }
  | { ok: false; reason: 'ALREADY_RUNNING' | 'HOST_UNRESPONSIVE' | 'HOST_ACL_FAILED' | 'LOCK_CONTENTION'; meta?: QaHostLockMeta };

/**
 * Acquires an exclusive host.lock file handle held for the entire Host lifetime.
 * Separates non-secret host-lock.json from ACL-protected host.secret.
 * Never steals a lock merely because the pipe timed out.
 */
export async function acquireQaHostLock(
  paths: QaPaths,
  options?: {
    probe?: QaProcessProbe;
    aclRunner?: QaAclCommandRunner;
    platform?: NodeJS.Platform;
    pingOwner?: (meta: QaHostLockMeta) => Promise<boolean>;
  }
): Promise<AcquireQaHostLockResult> {
  const probe = options?.probe ?? defaultProcessProbe;
  const platform = options?.platform ?? process.platform;
  fs.mkdirSync(paths.hostRuntime, { recursive: true, mode: platform === 'win32' ? undefined : 0o700 });

  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(paths.hostLockFile, 'wx', 0o600);
    } catch (err: any) {
      if (err?.code !== 'EEXIST') {
        return { ok: false, reason: 'LOCK_CONTENTION' };
      }

      const existing = readHostLockMeta(paths);
      if (existing) {
        const alive = probe.isAlive(existing.pid);
        if (alive) {
          const actualCreatedAt = await probe.getProcessCreatedAt(existing.pid);
          const confirmedPidReuse =
            Boolean(existing.processCreatedAt && actualCreatedAt && existing.processCreatedAt !== actualCreatedAt);
          if (!confirmedPidReuse) {
            if (options?.pingOwner) {
              const healthy = await options.pingOwner(existing).catch(() => false);
              return { ok: false, reason: healthy ? 'ALREADY_RUNNING' : 'HOST_UNRESPONSIVE', meta: existing };
            }
            return { ok: false, reason: 'ALREADY_RUNNING', meta: existing };
          }
        }
      } else {
        // Missing or unreadable metadata NEVER proves the lock owner exited — do not steal by age.
        return { ok: false, reason: 'LOCK_CONTENTION' };
      }

      // Only reclaim provably dead/reused PID inside an exclusive recovery lock.
      const recoveryFd = tryAcquireRecoveryLock(paths.hostRecoveryLock);
      if (recoveryFd === null) {
        return { ok: false, reason: 'LOCK_CONTENTION', meta: existing ?? undefined };
      }
      try {
        // Re-verify owner didn't change while acquiring recovery lock.
        const current = readHostLockMeta(paths);
        if (!current) {
          return { ok: false, reason: 'LOCK_CONTENTION' };
        }
        if (probe.isAlive(current.pid)) {
          const actualCreatedAt = await probe.getProcessCreatedAt(current.pid);
          const reused = Boolean(current.processCreatedAt && actualCreatedAt && current.processCreatedAt !== actualCreatedAt);
          if (!reused) {
            return { ok: false, reason: 'HOST_UNRESPONSIVE', meta: current };
          }
        }
        // Only remove files belonging to the verified dead/reused instanceId.
        const deadId = current.instanceId;
        unlinkIfOwned(paths.hostLockMeta, deadId);
        unlinkIfOwned(paths.hostSecretFile, deadId);
        unlinkIfOwned(paths.hostLockFile, deadId);
        if (platform !== 'win32') safeUnlink(paths.pipeName);
      } finally {
        try { fs.closeSync(recoveryFd); } catch {}
        safeUnlink(paths.hostRecoveryLock);
      }
      continue;
    }

    let createdInstanceId: string | null = null;
    try {
      const instanceId = crypto.randomUUID();
      createdInstanceId = instanceId;
      const now = new Date();
      const processCreatedAt = await probe.getProcessCreatedAt(process.pid);
      const meta: QaHostLockMeta = {
        instanceId,
        pid: process.pid,
        processCreatedAt,
        startedAt: now.toISOString(),
        pipeName: paths.pipeName,
        protocolVersion: 1
      };
      const secret: QaHostSecretRecord = {
        instanceId,
        token: crypto.randomBytes(32).toString('hex'),
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + TOKEN_TTL_MS).toISOString()
      };

      fs.writeFileSync(fd, JSON.stringify({ instanceId, pid: process.pid, startedAt: meta.startedAt }), 'utf8');
      fs.fsyncSync(fd);
      writeJsonAtomicSync(paths.hostSecretFile, secret, 0o600);
      const acl = await applyRestrictiveQaAcl(paths.hostSecretFile, 'file', { platform, runner: options?.aclRunner });
      if (!acl.ok) {
        unlinkIfOwned(paths.hostSecretFile, instanceId);
        if (platform !== 'win32') {
          unlinkIfOwned(paths.hostLockFile, instanceId);
          try { fs.closeSync(fd); } catch {}
        } else {
          try { fs.closeSync(fd); } catch {}
          unlinkIfOwned(paths.hostLockFile, instanceId);
        }
        return { ok: false, reason: 'HOST_ACL_FAILED' };
      }
      writeJsonAtomicSync(paths.hostLockMeta, meta, 0o644);

      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        // Remove owned metadata and secret WHILE still holding the exclusive host.lock handle.
        unlinkIfOwned(paths.hostLockMeta, instanceId);
        unlinkIfOwned(paths.hostSecretFile, instanceId);
        // Remove host.lock while still holding fd on POSIX; on Windows close first and verify ownership.
        if (platform !== 'win32') {
          unlinkIfOwned(paths.hostLockFile, instanceId);
          try { fs.closeSync(fd!); } catch {}
        } else {
          try { fs.closeSync(fd!); } catch {}
          unlinkIfOwned(paths.hostLockFile, instanceId);
        }
      };

      return { ok: true, handle: { fd, meta, secret, release } };
    } catch {
      if (createdInstanceId) {
        unlinkIfOwned(paths.hostLockMeta, createdInstanceId);
        unlinkIfOwned(paths.hostSecretFile, createdInstanceId);
      }
      const removeOwnLock = () => {
        if (createdInstanceId && readJsonOwnerInstanceId(paths.hostLockFile) === createdInstanceId) {
          safeUnlink(paths.hostLockFile);
          return;
        }
        try {
          if (fs.existsSync(paths.hostLockFile) && fs.readFileSync(paths.hostLockFile, 'utf8') === '') {
            safeUnlink(paths.hostLockFile);
          }
        } catch {
          // Best-effort cleanup
        }
      };
      if (platform !== 'win32') {
        removeOwnLock();
        try { if (fd !== null) fs.closeSync(fd); } catch {}
      } else {
        try { if (fd !== null) fs.closeSync(fd); } catch {}
        removeOwnLock();
      }
      return { ok: false, reason: 'LOCK_CONTENTION' };
    }
  }

  return { ok: false, reason: 'LOCK_CONTENTION' };
}
