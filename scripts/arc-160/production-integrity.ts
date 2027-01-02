import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface ProductionFileEntry {
  sha256: string;
  size: number;
}

export interface ProductionRootSnapshot {
  rootPath: string;
  exists: boolean;
  files: Record<string, ProductionFileEntry>;
  unreadable: string[];
  truncated: boolean;
}

export interface ProductionDataBaselineManifest {
  schemaVersion: 1;
  capturedAt: string;
  roots: ProductionRootSnapshot[];
  portableDataDirDetected?: boolean;
  portableDataRoots?: string[];
  discoveryErrors?: string[];
}

export interface ProductionDataIntegrityResult {
  verified: boolean;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  changedFiles: string[];
  addedFiles: string[];
  removedFiles: string[];
  modifiedFiles: string[];
  unreadablePaths: string[];
  overlapDetected: boolean;
  details: string;
}

export interface CanonicalProductionRootOptions {
  repoRoot?: string;
  appExePath?: string;
  explicitProductionDataDirs?: readonly string[];
}

const MAX_FILES_PER_ROOT = 20_000;
const MAX_SINGLE_FILE_BYTES = 256 * 1024 * 1024;

export function getCanonicalProductionRoots(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
  options: CanonicalProductionRootOptions = {}
): string[] {
  const roots = new Set<string>();
  if (env.APPDATA?.trim()) {
    roots.add(path.resolve(env.APPDATA.trim(), 'a.r.c.'));
    roots.add(path.resolve(env.APPDATA.trim(), 'A.R.C.'));
  }
  if (env.LOCALAPPDATA?.trim()) {
    roots.add(path.resolve(env.LOCALAPPDATA.trim(), 'ARC', 'qa'));
    roots.add(path.resolve(env.LOCALAPPDATA.trim(), 'Programs', 'a.r.c.', 'data'));
    roots.add(path.resolve(env.LOCALAPPDATA.trim(), 'Programs', 'A.R.C.', 'data'));
  }
  if (env.ProgramFiles?.trim()) {
    roots.add(path.resolve(env.ProgramFiles.trim(), 'a.r.c.', 'data'));
    roots.add(path.resolve(env.ProgramFiles.trim(), 'A.R.C.', 'data'));
  }
  if (options.repoRoot?.trim()) {
    roots.add(path.resolve(options.repoRoot.trim(), 'data'));
  }
  if (options.appExePath?.trim()) {
    roots.add(path.resolve(path.dirname(options.appExePath.trim()), 'data'));
  }
  for (const dir of options.explicitProductionDataDirs ?? []) {
    if (dir?.trim()) {
      roots.add(path.resolve(dir.trim()));
    }
  }
  roots.add(path.resolve(homeDir, '.local', 'state', 'arc-qa'));
  return [...roots];
}

function hashFileReadOnly(filePath: string): ProductionFileEntry | { error: string } {
  let fd: number | null = null;
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile()) return { error: 'NOT_REGULAR_FILE' };
    if (st.size > MAX_SINGLE_FILE_BYTES) return { error: 'FILE_TOO_LARGE_FOR_HASH' };
    const hash = crypto.createHash('sha256');
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(64 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
    }
    return { sha256: hash.digest('hex'), size: st.size };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'READ_ERROR' };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function checkReparseOrJunction(entryPath: string, expectedParentReal: string | null, entryName: string | null): string | null {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(entryPath);
  } catch (err) {
    return `lstat_failed:${entryPath}:${err instanceof Error ? err.message : 'ERROR'}`;
  }
  if (lst.isSymbolicLink()) {
    return `symlink_or_reparse:${entryPath}`;
  }
  try {
    const real = fs.realpathSync(entryPath);
    if (expectedParentReal !== null && entryName !== null) {
      const expected = path.join(expectedParentReal, entryName);
      if (normalizePathForCompare(real) !== normalizePathForCompare(expected)) {
        return `junction_or_reparse:${entryPath}->${real}`;
      }
    } else if (process.platform === 'win32') {
      if (normalizePathForCompare(real) !== normalizePathForCompare(entryPath)) {
        return `junction_or_reparse:${entryPath}->${real}`;
      }
    }
  } catch (err) {
    return `realpath_failed:${entryPath}:${err instanceof Error ? err.message : 'ERROR'}`;
  }
  return null;
}

function snapshotRootReadOnly(rootPath: string): ProductionRootSnapshot {
  const normalized = path.resolve(rootPath);
  let rootExists = false;
  try {
    fs.lstatSync(normalized);
    rootExists = true;
  } catch {
    rootExists = false;
  }
  if (!rootExists) {
    return { rootPath: normalized, exists: false, files: {}, unreadable: [], truncated: false };
  }

  const files: Record<string, ProductionFileEntry> = {};
  const unreadable: string[] = [];
  let truncated = false;
  let count = 0;

  const rootReparse = checkReparseOrJunction(normalized, null, null);
  if (rootReparse) {
    unreadable.push(rootReparse);
    return { rootPath: normalized, exists: true, files, unreadable, truncated };
  }

  const walk = (curr: string) => {
    if (truncated) return;
    let realCurr: string;
    let entries: fs.Dirent[];
    try {
      realCurr = fs.realpathSync(curr);
      entries = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      unreadable.push(curr);
      return;
    }
    for (const entry of entries) {
      if (count >= MAX_FILES_PER_ROOT) {
        truncated = true;
        return;
      }
      const full = path.join(curr, entry.name);
      const rel = path.relative(normalized, full).replace(/\\/g, '/');
      if (entry.isSymbolicLink()) {
        unreadable.push(`symlink_or_reparse:${full}`);
        continue;
      }
      const reparseIssue = checkReparseOrJunction(full, realCurr, entry.name);
      if (reparseIssue) {
        unreadable.push(reparseIssue);
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        count++;
        const hashed = hashFileReadOnly(full);
        if ('error' in hashed) {
          unreadable.push(`${full}:${hashed.error}`);
        } else {
          files[rel] = hashed;
        }
      }
    }
  };

  walk(normalized);
  return { rootPath: normalized, exists: true, files, unreadable, truncated };
}

export function captureProductionBaselineManifest(
  roots: readonly string[] = getCanonicalProductionRoots(),
  meta?: { portableDataDirDetected?: boolean; portableDataRoots?: string[]; discoveryErrors?: string[] }
): ProductionDataBaselineManifest {
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    roots: roots.map((r) => snapshotRootReadOnly(r)),
    ...(meta?.portableDataDirDetected !== undefined ? { portableDataDirDetected: meta.portableDataDirDetected } : {}),
    ...(meta?.portableDataRoots ? { portableDataRoots: [...meta.portableDataRoots] } : {}),
    ...(meta?.discoveryErrors ? { discoveryErrors: [...meta.discoveryErrors] } : {})
  };
}

function pathsOverlapCaseInsensitive(a: string, b: string): boolean {
  const na = path.resolve(a).replace(/\\/g, '/').toLowerCase();
  const nb = path.resolve(b).replace(/\\/g, '/').toLowerCase();
  const withSlash = (p: string) => (p.endsWith('/') ? p : `${p}/`);
  return na === nb || withSlash(na).startsWith(withSlash(nb)) || withSlash(nb).startsWith(withSlash(na));
}

export function verifyProductionIntegrity(params: {
  baseline: ProductionDataBaselineManifest | null;
  campaignRoot: string;
}): ProductionDataIntegrityResult {
  if (!params.baseline || !Array.isArray(params.baseline.roots) || params.baseline.roots.length === 0) {
    return {
      verified: false,
      status: 'BLOCKED',
      changedFiles: [],
      addedFiles: [],
      removedFiles: [],
      modifiedFiles: [],
      unreadablePaths: [],
      overlapDetected: false,
      details: 'Production data baseline manifest is missing or empty; integrity cannot be verified.'
    };
  }
  if (params.baseline.portableDataDirDetected === false) {
    return {
      verified: false,
      status: 'BLOCKED',
      changedFiles: [],
      addedFiles: [],
      removedFiles: [],
      modifiedFiles: [],
      unreadablePaths: params.baseline.discoveryErrors ? [...params.baseline.discoveryErrors] : [],
      overlapDetected: false,
      details: 'Production portable data directory (<dirname(exe)>/data or <repo>/data) could not be detected; integrity cannot be verified.'
    };
  }
  if (Array.isArray(params.baseline.discoveryErrors) && params.baseline.discoveryErrors.length > 0) {
    return {
      verified: false,
      status: 'BLOCKED',
      changedFiles: [],
      addedFiles: [],
      removedFiles: [],
      modifiedFiles: [],
      unreadablePaths: [...params.baseline.discoveryErrors],
      overlapDetected: false,
      details: `Production data discovery encountered ${params.baseline.discoveryErrors.length} error(s).`
    };
  }

  let overlapDetected = false;
  const addedFiles: string[] = [];
  const removedFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const unreadablePaths: string[] = [];

  for (const baseRoot of params.baseline.roots) {
    if (pathsOverlapCaseInsensitive(params.campaignRoot, baseRoot.rootPath)) {
      overlapDetected = true;
    }
    const current = snapshotRootReadOnly(baseRoot.rootPath);
    for (const u of baseRoot.unreadable) unreadablePaths.push(`baseline:${u}`);
    for (const u of current.unreadable) unreadablePaths.push(`post:${u}`);
    if (baseRoot.truncated) unreadablePaths.push(`baseline_truncated:${baseRoot.rootPath}`);
    if (current.truncated) unreadablePaths.push(`post_truncated:${baseRoot.rootPath}`);

    const allKeys = new Set<string>([...Object.keys(baseRoot.files), ...Object.keys(current.files)]);
    for (const rel of [...allKeys].sort()) {
      const before = baseRoot.files[rel];
      const after = current.files[rel];
      const label = `${baseRoot.rootPath}:${rel}`;
      if (!before && after) addedFiles.push(label);
      else if (before && !after) removedFiles.push(label);
      else if (before && after && (before.sha256 !== after.sha256 || before.size !== after.size)) {
        modifiedFiles.push(label);
      }
    }
  }

  const changedFiles = [...addedFiles, ...removedFiles, ...modifiedFiles];
  if (overlapDetected || changedFiles.length > 0) {
    return {
      verified: false,
      status: 'FAIL',
      changedFiles,
      addedFiles,
      removedFiles,
      modifiedFiles,
      unreadablePaths,
      overlapDetected,
      details: overlapDetected
        ? 'Campaign root overlaps a production data directory.'
        : `Detected ${changedFiles.length} production data change(s): +${addedFiles.length} -${removedFiles.length} ~${modifiedFiles.length}.`
    };
  }
  if (unreadablePaths.length > 0) {
    return {
      verified: false,
      status: 'BLOCKED',
      changedFiles: [],
      addedFiles: [],
      removedFiles: [],
      modifiedFiles: [],
      unreadablePaths,
      overlapDetected: false,
      details: `Integrity scan encountered ${unreadablePaths.length} unreadable or truncated path(s).`
    };
  }
  return {
    verified: true,
    status: 'PASS',
    changedFiles: [],
    addedFiles: [],
    removedFiles: [],
    modifiedFiles: [],
    unreadablePaths: [],
    overlapDetected: false,
    details: `Verified ${params.baseline.roots.length} production root(s) read-only via SHA-256 with zero differences.`
  };
}
