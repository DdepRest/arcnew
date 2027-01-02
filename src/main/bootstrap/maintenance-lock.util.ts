import * as crypto from 'crypto';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  ARC_GATE_RETRY_INTERVAL_MS,
  ARC_GATE_WAIT_TIMEOUT_MS,
  ARC_MAINTENANCE_EXIT_CODE,
  LINUX_TICKS_RE,
  NONCE_RE,
  canonicalizeWinInstallDir,
  computeInstallHash16,
  isSameFileTime,
  isValidDecimalFileTime,
  resolveMaintenanceDir,
  validateGateMetadata
} from './maintenance-lock-meta.util';
import type {
  AcquireMaintenanceLeaseOptions,
  AcquireMaintenanceLeaseResult,
  ArcGateMetadata,
  ArcLeaseMetadata,
  ArcProcessProbe
} from './maintenance-lock-meta.util';

export * from './maintenance-lock-meta.util';

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export async function defaultGetProcessFileTimeUtc(
  pid: number,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const endParen = stat.lastIndexOf(')');
      if (endParen === -1) return null;
      const fields = stat.slice(endParen + 2).trim().split(/\s+/);
      const startTicks = fields[19];
      return startTicks && LINUX_TICKS_RE.test(startTicks) ? startTicks : null;
    } catch {
      return null;
    }
  }
  if (platform === 'win32') {
    return await new Promise<string | null>((resolve) => {
      const script =
        "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';" +
        "$p=Get-Process -Id ([int]$env:ARC_TARGET_PID) -ErrorAction Stop;" +
        "[Console]::Write($p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString())";
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          shell: false,
          windowsHide: true,
          timeout: 4_000,
          env: { ...process.env, ARC_TARGET_PID: String(pid) }
        },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          const raw = String(stdout ?? '').trim();
          resolve(isValidDecimalFileTime(raw) ? raw : null);
        }
      );
    });
  }
  return null;
}

export function createDefaultProcessProbe(platform: NodeJS.Platform = process.platform): ArcProcessProbe {
  return {
    isPidAlive: defaultIsPidAlive,
    getProcessFileTimeUtc: (pid) => defaultGetProcessFileTimeUtc(pid, platform),
    clockKind: platform === 'linux' ? 'linux-proc-ticks' : 'win32-filetime-utc'
  };
}

export type StaleCheckVerdict = 'stale' | 'alive' | 'unknown';

/**
 * Evaluates whether a gate/lease owner is provably stale.
 * Never classifies a lock as stale based on file age.
 */
export async function evaluateOwnerStale(
  meta: Pick<ArcGateMetadata, 'pid' | 'fileTimeUtc' | 'clockKind'>,
  probe: ArcProcessProbe
): Promise<StaleCheckVerdict> {
  let alive = false;
  try {
    alive = probe.isPidAlive(meta.pid);
  } catch {
    return 'unknown';
  }
  if (!alive) {
    return 'stale';
  }
  if (meta.fileTimeUtc === null) {
    return 'unknown';
  }
  const actual = await probe.getProcessFileTimeUtc(meta.pid);
  if (actual === null) {
    return 'unknown';
  }
  if (meta.clockKind === 'linux-proc-ticks') {
    return actual === meta.fileTimeUtc ? 'alive' : 'stale';
  }
  return isSameFileTime(meta.fileTimeUtc, actual) ? 'alive' : 'stale';
}

function readGateMetadataSync(gatePath: string): { ok: true; meta: ArcGateMetadata } | { ok: false; code?: string } {
  let fd: number | null = null;
  try {
    fd = fs.openSync(gatePath, 'r');
    const content = fs.readFileSync(fd, 'utf8');
    const parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
    const meta = validateGateMetadata(parsed);
    return meta ? { ok: true, meta } : { ok: false, code: 'INVALID_META' };
  } catch (err: unknown) {
    return { ok: false, code: (err as NodeJS.ErrnoException)?.code };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeUnlinkSync(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {}
}

function isRetryableGateError(code: string | undefined): boolean {
  return code === 'EEXIST' || code === 'EACCES' || code === 'EPERM' || code === 'EBUSY';
}

function writeJsonFdSync(fd: number, payload: unknown): void {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) throw new Error('SHORT_WRITE');
    offset += written;
  }
  fs.fsyncSync(fd);
}

/**
 * Acquires one process lease coordinated via the shared exclusive gate.lock.
 * Fails closed with exitCode 75 when Setup or Uninstaller owns the gate.
 */
export async function acquireMaintenanceLease(
  options: AcquireMaintenanceLeaseOptions
): Promise<AcquireMaintenanceLeaseResult> {
  const platform = options.platform ?? process.platform;
  const pid = options.pid ?? process.pid;
  const nonce = options.nonce ?? crypto.randomBytes(16).toString('hex');
  const probe = options.probe ?? createDefaultProcessProbe(platform);
  const waitTimeoutMs = options.waitTimeoutMs ?? ARC_GATE_WAIT_TIMEOUT_MS;
  const retryIntervalMs = options.retryIntervalMs ?? ARC_GATE_RETRY_INTERVAL_MS;

  if (!NONCE_RE.test(nonce)) {
    return { ok: false, exitCode: ARC_MAINTENANCE_EXIT_CODE, reason: 'INVALID_NONCE' };
  }

  let installDir: string;
  let hash16: string;
  let maintenanceDir: string;
  try {
    const rawDir = platform === 'win32' ? path.win32.dirname(options.execPath) : path.dirname(options.execPath);
    installDir = platform === 'win32' ? canonicalizeWinInstallDir(rawDir) : path.resolve(rawDir);
    hash16 = platform === 'win32'
      ? computeInstallHash16(installDir)
      : crypto.createHash('sha256').update(Buffer.from(installDir, 'utf8')).digest('hex').slice(0, 16);
    maintenanceDir = resolveMaintenanceDir(platform, options.maintenanceDirOverride);
    fs.mkdirSync(maintenanceDir, { recursive: true });
  } catch (err: unknown) {
    return {
      ok: false,
      exitCode: ARC_MAINTENANCE_EXIT_CODE,
      reason: err instanceof Error ? err.message : 'MAINTENANCE_INIT_FAILED'
    };
  }

  const gatePath = path.join(maintenanceDir, `${hash16}.gate.lock`);
  const leasePath = path.join(maintenanceDir, `${hash16}.lease.${pid}.${nonce}.json`);
  const selfFileTimeUtc = await probe.getProcessFileTimeUtc(pid);

  const deadline = Date.now() + waitTimeoutMs;
  let gateFd: number | null = null;

  try {
    while (true) {
      // Fast check before exclusive acquire so Setup/Uninstaller exits immediately.
      if (fs.existsSync(gatePath)) {
        const inspected = readGateMetadataSync(gatePath);
        if (inspected.ok) {
          if (inspected.meta.role === 'setup' || inspected.meta.role === 'uninstaller') {
            return {
              ok: false,
              exitCode: ARC_MAINTENANCE_EXIT_CODE,
              reason: `MAINTENANCE_${inspected.meta.role.toUpperCase()}_ACTIVE`,
              ownerRole: inspected.meta.role
            };
          }
          // App-owned gate: only recover if provably stale (never by age).
          const verdict = await evaluateOwnerStale(inspected.meta, probe);
          if (verdict === 'stale') {
            safeUnlinkSync(gatePath);
            continue;
          }
        }
        if (Date.now() >= deadline) {
          return {
            ok: false,
            exitCode: ARC_MAINTENANCE_EXIT_CODE,
            reason: inspected.ok ? 'GATE_BUSY_TIMEOUT' : 'GATE_UNREADABLE_FAIL_CLOSED'
          };
        }
        await sleepMs(retryIntervalMs);
        continue;
      }

      try {
        gateFd = fs.openSync(gatePath, 'wx');
        const gateMeta: ArcGateMetadata = {
          version: 1,
          role: 'app',
          pid,
          clockKind: probe.clockKind,
          fileTimeUtc: selfFileTimeUtc,
          installDir,
          nonce
        };
        writeJsonFdSync(gateFd, gateMeta);
        break;
      } catch (err: unknown) {
        if (gateFd !== null) {
          try {
            fs.closeSync(gateFd);
          } catch {}
          gateFd = null;
          safeUnlinkSync(gatePath);
        }
        const code = (err as NodeJS.ErrnoException)?.code;
        if (!isRetryableGateError(code) || Date.now() >= deadline) {
          return {
            ok: false,
            exitCode: ARC_MAINTENANCE_EXIT_CODE,
            reason: `GATE_ACQUIRE_FAILED:${code || 'UNKNOWN'}`
          };
        }
        await sleepMs(retryIntervalMs);
      }
    }

    const lease: ArcLeaseMetadata = {
      version: 1,
      role: 'app',
      mode: options.mode,
      pid,
      clockKind: probe.clockKind,
      fileTimeUtc: selfFileTimeUtc,
      installDir,
      nonce
    };
    const leaseFd = fs.openSync(leasePath, 'wx');
    try {
      writeJsonFdSync(leaseFd, lease);
    } finally {
      fs.closeSync(leaseFd);
    }

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      safeUnlinkSync(leasePath);
    };

    return { ok: true, hash16, maintenanceDir, gatePath, leasePath, lease, release };
  } finally {
    if (gateFd !== null) {
      try {
        fs.closeSync(gateFd);
      } catch {}
      safeUnlinkSync(gatePath);
    }
  }
}
