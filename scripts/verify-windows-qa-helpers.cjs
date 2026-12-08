/**
 * scripts/verify-windows-qa-helpers.cjs
 * Security, cryptographic file-descriptor hashing, image magic-byte validation,
 * and official Electron support status verification helpers for ARC-078.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFileSync } = require('child_process');

const SUPPORTED_WINDOWS_BUILDS = {
  '19045': { family: 'Win10', release: '22H2', captionPattern: /Windows 10/i },
  '22631': { family: 'Win11', release: '23H2', captionPattern: /Windows 11/i },
  '26100': { family: 'Win11', release: '24H2', captionPattern: /Windows 11/i }
};

const KNOWN_ELECTRON_EOS_DATES = {
  34: '2025-06-23',
  33: '2025-04-14',
  32: '2025-01-20'
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii');
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii');

function normalizeSafeRelativePath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
    throw new Error(`Invalid relative evidence path: ${JSON.stringify(relPath)}`);
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error(`Absolute or drive-prefixed path rejected: ${relPath}`);
  }
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Path traversal or empty segment rejected: ${relPath}`);
    }
  }
  return segments.join('/');
}

function isWindowsReparsePoint(absPath, customHook) {
  if (typeof customHook === 'function' && customHook(absPath)) return true;
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${absPath.replace(/'/g, "''")}' -Force).Attributes.ToString()`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }
    );
    return out.includes('ReparsePoint');
  } catch {
    return false;
  }
}

/**
 * Safely opens, verifies (no symlinks, junctions, reparse points, or path traversal),
 * reads, and SHA-256 hashes a file within rootDir using a file descriptor.
 */
function readAndHashFileSafe(rootDir, relPath, options = {}) {
  const safeRel = normalizeSafeRelativePath(relPath);
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Evidence root directory does not exist: ${resolvedRoot}`);
  }
  const rootLstat = fs.lstatSync(resolvedRoot);
  if (rootLstat.isSymbolicLink() || isWindowsReparsePoint(resolvedRoot, options.isReparsePoint)) {
    throw new Error(`Evidence root directory cannot be a symlink or reparse point: ${resolvedRoot}`);
  }
  const realRoot = fs.realpathSync(resolvedRoot);

  // Walk every intermediate segment to catch directory symlinks or junctions
  let currentPath = resolvedRoot;
  const parts = safeRel.split('/');
  for (let i = 0; i < parts.length; i++) {
    currentPath = path.join(currentPath, parts[i]);
    if (!fs.existsSync(currentPath)) {
      throw new Error(`Evidence file does not exist: ${safeRel}`);
    }
    const st = fs.lstatSync(currentPath);
    if (st.isSymbolicLink() || isWindowsReparsePoint(currentPath, options.isReparsePoint)) {
      throw new Error(`Symlink, junction, or reparse point rejected at: ${safeRel}`);
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new Error(`Intermediate path segment is not a directory: ${safeRel}`);
    }
    if (i === parts.length - 1 && !st.isFile()) {
      throw new Error(`Evidence target is not a regular file: ${safeRel}`);
    }
  }

  const realTarget = fs.realpathSync(currentPath);
  const relFromRealRoot = path.relative(realRoot, realTarget).replace(/\\/g, '/');
  if (
    relFromRealRoot.startsWith('..') ||
    path.isAbsolute(relFromRealRoot) ||
    relFromRealRoot.toLowerCase() !== safeRel.toLowerCase()
  ) {
    throw new Error(`Canonical realpath escaped evidence root or redirected via junction: ${safeRel}`);
  }

  const lstat = fs.lstatSync(currentPath);
  const fd = fs.openSync(currentPath, 'r');
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.isDirectory()) {
      throw new Error(`File descriptor is not a regular file: ${safeRel}`);
    }
    if (fstat.size !== lstat.size || (lstat.ino && fstat.ino && lstat.ino !== fstat.ino)) {
      throw new Error(`TOCTOU file descriptor mismatch detected for: ${safeRel}`);
    }
    const buffer = Buffer.alloc(fstat.size);
    let offset = 0;
    while (offset < fstat.size) {
      const bytesRead = fs.readSync(fd, buffer, offset, fstat.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset !== fstat.size) {
      throw new Error(`Incomplete read on evidence file: ${safeRel}`);
    }
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    return { relPath: safeRel, absPath: currentPath, buffer, sha256, size: fstat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function scanDirectoryForLinks(rootDir, options = {}) {
  const errors = [];
  if (!fs.existsSync(rootDir)) return errors;
  const walk = (dir, relPrefix = '') => {
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      const full = path.join(dir, entry);
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink() || isWindowsReparsePoint(full, options.isReparsePoint)) {
        errors.push(`Forbidden symlink/junction/reparse-point detected inside evidence bundle: ${rel}`);
        continue;
      }
      if (st.isDirectory()) walk(full, rel);
    }
  };
  walk(rootDir);
  return errors;
}

function findEvidenceFilesRecursive(rootDir, predicate, options = {}) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;
  const walk = (dir, relPrefix = '') => {
    const entries = fs.readdirSync(dir).sort();
    for (const entry of entries) {
      const full = path.join(dir, entry);
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink() || isWindowsReparsePoint(full, options.isReparsePoint)) {
        continue;
      }
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile() && predicate(rel, entry)) {
        results.push(rel);
      }
    }
  };
  walk(rootDir);
  return results.sort();
}

function validateImageBufferMagic(relPath, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return `Screenshot file ${relPath} is empty (0 bytes)`;
  }
  const ext = path.extname(relPath).toLowerCase();
  if (ext === '.png') {
    if (
      buf.length < 24 ||
      !buf.subarray(0, 8).equals(PNG_MAGIC) ||
      buf.subarray(12, 16).toString('ascii') !== 'IHDR'
    ) {
      return `Screenshot file ${relPath} does not have a valid PNG signature and IHDR header`;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width < 640 || height < 480) {
      return `Screenshot file ${relPath} has invalid PNG dimensions (${width}x${height})`;
    }
    return null;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    if (buf.length < 4 || !buf.subarray(0, 3).equals(JPEG_MAGIC)) {
      return `Screenshot file ${relPath} does not have a valid JPEG magic header`;
    }
    return null;
  }
  if (ext === '.webp') {
    if (
      buf.length < 12 ||
      !buf.subarray(0, 4).equals(RIFF_MAGIC) ||
      !buf.subarray(8, 12).equals(WEBP_MAGIC)
    ) {
      return `Screenshot file ${relPath} does not have a valid RIFF/WEBP header`;
    }
    return null;
  }
  return `Unsupported screenshot file extension for ${relPath}`;
}

function compareSemverTuple(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

function evaluateElectronReleasesList(installedVersion, releaseVersions, options = {}) {
  const cleanInstalled = String(installedVersion || '').trim().replace(/^[\^~v]/, '');
  const mInstalled = cleanInstalled.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!mInstalled) {
    return {
      status: 'END_OF_SUPPORT', installedVersion: cleanInstalled, installedMajor: null,
      supportedMajors: [], latestStableInMajor: null, eosDate: null,
      reason: `Installed Electron version "${cleanInstalled}" is non-stable or unparseable`
    };
  }
  const installedTuple = [Number(mInstalled[1]), Number(mInstalled[2]), Number(mInstalled[3])];
  const installedMajor = installedTuple[0];

  const stableByMajor = new Map();
  for (const rawVer of releaseVersions) {
    const ver = String(rawVer || '').trim().replace(/^v/, '');
    const m = ver.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!m) continue;
    const tuple = [Number(m[1]), Number(m[2]), Number(m[3])];
    const major = tuple[0];
    const currentBest = stableByMajor.get(major);
    if (!currentBest || compareSemverTuple(tuple, currentBest.tuple) < 0) {
      stableByMajor.set(major, { version: ver, tuple });
    }
  }

  if (stableByMajor.size < 3) {
    return {
      status: 'SUPPORT_STATUS_UNVERIFIED', installedVersion: cleanInstalled, installedMajor,
      supportedMajors: [], latestStableInMajor: null, eosDate: KNOWN_ELECTRON_EOS_DATES[installedMajor] || null,
      reason: 'Insufficient stable major lines in Electron release feed (< 3 majors)'
    };
  }

  const sortedMajors = [...stableByMajor.keys()].sort((a, b) => b - a);
  const supportedMajors = sortedMajors.slice(0, 3);
  const latestInMajor = stableByMajor.get(installedMajor)?.version || null;
  const eosDate = options.scheduleByMajor?.[installedMajor]?.end || KNOWN_ELECTRON_EOS_DATES[installedMajor] || null;
  const isMajorSupported = supportedMajors.includes(installedMajor);
  const isLatestPatchInMajor = latestInMajor === cleanInstalled;

  if (isMajorSupported && isLatestPatchInMajor) {
    return {
      status: 'SUPPORTED', installedVersion: cleanInstalled, installedMajor,
      supportedMajors, latestStableInMajor: latestInMajor, eosDate,
      reason: `Electron ${cleanInstalled} is the latest stable release in supported major line ${installedMajor}`
    };
  }

  return {
    status: 'END_OF_SUPPORT', installedVersion: cleanInstalled, installedMajor,
    supportedMajors, latestStableInMajor: latestInMajor, eosDate,
    reason: !isMajorSupported
      ? `Electron major ${installedMajor} is outside the 3 supported stable major lines (${supportedMajors.join(', ')})`
      : `Electron ${cleanInstalled} is outdated within major ${installedMajor} (latest stable: ${latestInMajor})`
  };
}

function fetchHttpsTextSync(url, timeoutMs = 4000) {
  const script = `
    const https = require('https');
    const url = process.argv[1];
    const timeoutMs = Number(process.argv[2]) || 4000;
    function get(u) {
      const req = https.get(u, { headers: { 'User-Agent': 'ARC-Release-Gate-Validator/1.0.12' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return get(new URL(res.headers.location, u).toString());
        }
        if (res.statusCode !== 200) process.exit(2);
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { process.stdout.write(Buffer.concat(chunks).toString('utf8')); process.exit(0); });
      });
      req.on('error', () => process.exit(3));
      req.setTimeout(timeoutMs, () => { req.destroy(); process.exit(4); });
    }
    get(url);
  `;
  return execFileSync(process.execPath, ['-e', script, url, String(timeoutMs)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: timeoutMs + 1000,
    maxBuffer: 32 * 1024 * 1024
  });
}

function getInstalledElectronVersion(repoRoot) {
  const elPkgPath = path.join(repoRoot, 'node_modules', 'electron', 'package.json');
  if (fs.existsSync(elPkgPath)) {
    return JSON.parse(fs.readFileSync(elPkgPath, 'utf8')).version;
  }
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return String(rootPkg.devDependencies?.electron || rootPkg.dependencies?.electron || '0.0.0').replace(/^[\^~]/, '');
}

function resolveElectronSupportStatusSync(options = {}) {
  const repoRoot = options.repoRoot || path.resolve(__dirname, '..');
  const installedVersion = options.installedElectronVersion || getInstalledElectronVersion(repoRoot);
  const major = Number(String(installedVersion).split('.')[0]) || null;

  if (options.offlineUnverified === true) {
    return {
      status: 'SUPPORT_STATUS_UNVERIFIED', installedVersion, installedMajor: major,
      supportedMajors: [], latestStableInMajor: null, eosDate: KNOWN_ELECTRON_EOS_DATES[major] || null,
      source: 'offline-unverified', reason: 'Official Electron release feed unavailable or unverified'
    };
  }

  if (Array.isArray(options.electronReleaseVersions)) {
    return {
      ...evaluateElectronReleasesList(installedVersion, options.electronReleaseVersions, options),
      source: 'injected-release-list'
    };
  }

  const urls = [
    'https://releases.electronjs.org/?channel=stable',
    'https://releases.electronjs.org/schedule',
    'https://releases.electronjs.org/releases.json'
  ];

  const fetcher = options.fetchReleaseFeedSync || fetchHttpsTextSync;
  for (const url of urls) {
    try {
      const body = fetcher(url, options.fetchTimeoutMs || 4000);
      if (typeof body !== 'string' || body.length === 0) continue;
      const versions = [];
      for (const m of body.matchAll(/\b(\d{2}\.\d+\.\d+)\b/g)) {
        versions.push(m[1]);
      }
      const evaluated = evaluateElectronReleasesList(installedVersion, versions, options);
      if (evaluated.status !== 'SUPPORT_STATUS_UNVERIFIED') {
        return { ...evaluated, source: url };
      }
    } catch {
      // Try next official endpoint; fail closed to SUPPORT_STATUS_UNVERIFIED if all fail
    }
  }

  return {
    status: 'SUPPORT_STATUS_UNVERIFIED', installedVersion, installedMajor: major,
    supportedMajors: [], latestStableInMajor: null, eosDate: KNOWN_ELECTRON_EOS_DATES[major] || null,
    source: 'unverified-network-failure', reason: 'Failed to retrieve or verify live official Electron release data'
  };
}

module.exports = {
  SUPPORTED_WINDOWS_BUILDS,
  KNOWN_ELECTRON_EOS_DATES,
  normalizeSafeRelativePath,
  readAndHashFileSafe,
  scanDirectoryForLinks,
  findEvidenceFilesRecursive,
  validateImageBufferMagic,
  evaluateElectronReleasesList,
  getInstalledElectronVersion,
  resolveElectronSupportStatusSync
};
