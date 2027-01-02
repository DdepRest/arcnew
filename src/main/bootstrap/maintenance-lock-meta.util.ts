import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';

export type ArcMaintenanceMode = 'normal' | 'qa-target' | 'qa-host' | 'acceptance';
export type ArcGateRole = 'setup' | 'uninstaller' | 'app';
export type ArcClockKind = 'win32-filetime-utc' | 'linux-proc-ticks';

export const ARC_MAINTENANCE_EXIT_CODE = 75;
export const ARC_FILETIME_TOLERANCE_TICKS = 1_000_000n; // 100 ms in 100-ns FILETIME units
export const ARC_GATE_WAIT_TIMEOUT_MS = 2_500;
export const ARC_GATE_RETRY_INTERVAL_MS = 40;

export const DECIMAL_FILETIME_RE = /^\d{17,19}$/;
export const LINUX_TICKS_RE = /^\d+$/;
export const NONCE_RE = /^[a-f0-9]{32}$/;

export interface ArcGateMetadata {
  version: 1;
  role: ArcGateRole;
  pid: number;
  clockKind?: ArcClockKind;
  fileTimeUtc: string | null;
  installDir: string;
  nonce: string;
}

export interface ArcLeaseMetadata {
  version: 1;
  role: 'app';
  mode: ArcMaintenanceMode;
  pid: number;
  clockKind: ArcClockKind;
  fileTimeUtc: string | null;
  installDir: string;
  nonce: string;
}

export interface ArcProcessProbe {
  isPidAlive: (pid: number) => boolean;
  getProcessFileTimeUtc: (pid: number) => Promise<string | null>;
  clockKind: ArcClockKind;
}

export interface AcquireMaintenanceLeaseOptions {
  mode: ArcMaintenanceMode;
  execPath: string;
  maintenanceDirOverride?: string;
  platform?: NodeJS.Platform;
  pid?: number;
  nonce?: string;
  probe?: ArcProcessProbe;
  waitTimeoutMs?: number;
  retryIntervalMs?: number;
}

export type AcquireMaintenanceLeaseResult =
  | {
      ok: true;
      hash16: string;
      maintenanceDir: string;
      gatePath: string;
      leasePath: string;
      lease: ArcLeaseMetadata;
      release: () => void;
    }
  | {
      ok: false;
      exitCode: number;
      reason: string;
      ownerRole?: ArcGateRole;
    };

/**
 * Shared canonical Windows installation path normalizer (matches NSIS/.NET).
 * Never falls back to an alternate path on invalid input.
 */
export function canonicalizeWinInstallDir(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new Error('INVALID_INSTALL_DIR');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('INVALID_INSTALL_DIR');
  }
  const slashes = trimmed.replace(/\//g, '\\');
  const resolved = path.win32.resolve(slashes);
  if (!/^[A-Za-z]:\\/.test(resolved) && !resolved.startsWith('\\\\')) {
    throw new Error('NON_ABSOLUTE_INSTALL_DIR');
  }
  const withoutTrailing = /^[A-Za-z]:\\+$/.test(resolved)
    ? `${resolved.slice(0, 2)}\\`
    : resolved.replace(/\\+$/, '');
  return withoutTrailing.toLowerCase();
}

/**
 * Computes the shared 16-char lowercase hex SHA-256 identity (UTF-8, no BOM).
 */
export function computeInstallHash16(rawPath: string): string {
  const normalized = canonicalizeWinInstallDir(rawPath);
  return crypto
    .createHash('sha256')
    .update(Buffer.from(normalized, 'utf8'))
    .digest('hex')
    .slice(0, 16);
}

export function resolveMaintenanceDir(
  platform: NodeJS.Platform = process.platform,
  overrideDir?: string
): string {
  if (overrideDir && overrideDir.trim()) {
    return path.resolve(overrideDir);
  }
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    if (!localAppData) {
      throw new Error('MISSING_LOCALAPPDATA');
    }
    return path.join(localAppData, 'A.R.C.', 'maintenance');
  }
  return path.join(os.tmpdir(), 'arc-maintenance');
}

export function isValidDecimalFileTime(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_FILETIME_RE.test(value);
}

export function parseFileTimeBigInt(value: string): bigint | null {
  if (!DECIMAL_FILETIME_RE.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

export function isSameFileTime(
  expected: string,
  actual: string,
  toleranceTicks: bigint = ARC_FILETIME_TOLERANCE_TICKS
): boolean {
  const a = parseFileTimeBigInt(expected);
  const b = parseFileTimeBigInt(actual);
  if (a === null || b === null) return false;
  const diff = a >= b ? a - b : b - a;
  return diff <= toleranceTicks;
}

export function validateGateMetadata(raw: unknown): ArcGateMetadata | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (obj.role !== 'setup' && obj.role !== 'uninstaller' && obj.role !== 'app') return null;
  if (typeof obj.pid !== 'number' || !Number.isInteger(obj.pid) || obj.pid <= 0) return null;
  if (typeof obj.installDir !== 'string' || !obj.installDir.trim()) return null;
  if (typeof obj.nonce !== 'string' || !NONCE_RE.test(obj.nonce)) return null;

  const clockKind = obj.clockKind === 'linux-proc-ticks' ? 'linux-proc-ticks' : 'win32-filetime-utc';
  const rawFt = obj.fileTimeUtc;
  if (rawFt !== null) {
    if (typeof rawFt !== 'string') return null;
    if (clockKind === 'linux-proc-ticks') {
      if (!LINUX_TICKS_RE.test(rawFt)) return null;
    } else if (!isValidDecimalFileTime(rawFt)) {
      return null;
    }
  }
  // Setup and uninstaller gates must always carry a valid creation timestamp.
  if ((obj.role === 'setup' || obj.role === 'uninstaller') && rawFt === null) {
    return null;
  }

  const installDir = obj.installDir as string;
  const nonce = obj.nonce as string;
  const fileTimeUtc = rawFt === null ? null : (rawFt as string);
  return {
    version: 1,
    role: obj.role,
    pid: obj.pid,
    clockKind,
    fileTimeUtc,
    installDir,
    nonce
  };
}
