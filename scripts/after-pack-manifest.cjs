'use strict';

const fs = require('fs');
const path = require('path');

const MANIFEST_HEADER = 'ARC-CORE-MANIFEST-V1';
const MANIFEST_FOOTER = 'ARC-CORE-MANIFEST-END';
const MANIFEST_REL_PATH = 'resources\\arc-core-manifest.txt';

const PROTECTED_SEGMENTS = new Set([
  'data',
  'silero_env',
  'python-embed',
  'voice',
  'models',
  'logs',
  'backups',
  'user_data',
  '.env'
]);

function hasProtectedSegment(relPosix) {
  const parts = relPosix.split('/');
  for (const part of parts) {
    if (PROTECTED_SEGMENTS.has(part.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function normalizeEntryRelWin(relPosix) {
  return relPosix.replace(/\//g, '\\');
}

function walkAppOutDir(rootDir, currentDir, files, dirs, seenExact, seenLower) {
  const entries = fs.readdirSync(currentDir);
  for (const name of entries) {
    if (!name || name === '.' || name === '..') continue;
    if (name.includes('\r') || name.includes('\n') || name.includes('|')) {
      throw new Error(`Invalid character in packaged path segment: ${name}`);
    }

    const fullPath = path.join(currentDir, name);
    const stat = fs.lstatSync(fullPath);

    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to package symbolic link / reparse point: ${fullPath}`);
    }

    const relPosix = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    if (!relPosix || relPosix === '..' || relPosix.startsWith('../') || path.isAbsolute(relPosix)) {
      throw new Error(`Packaged entry escapes appOutDir: ${fullPath}`);
    }

    if (hasProtectedSegment(relPosix)) {
      continue;
    }

    const relWin = normalizeEntryRelWin(relPosix);
    if (relWin.toLowerCase() === MANIFEST_REL_PATH.toLowerCase()) {
      continue;
    }

    const lowerKey = relWin.toLowerCase();
    if (seenExact.has(relWin)) {
      throw new Error(`Duplicate manifest path detected: ${relWin}`);
    }
    if (seenLower.has(lowerKey)) {
      throw new Error(`Case-insensitive manifest path collision detected: ${relWin}`);
    }
    seenExact.add(relWin);
    seenLower.add(lowerKey);

    if (stat.isDirectory()) {
      dirs.push(relWin);
      walkAppOutDir(rootDir, fullPath, files, dirs, seenExact, seenLower);
    } else if (stat.isFile()) {
      files.push(relWin);
    } else {
      throw new Error(`Unsupported special filesystem entry in appOutDir: ${fullPath}`);
    }
  }
}

function compareInvariant(a, b) {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildCoreManifest(appOutDir) {
  if (!appOutDir || typeof appOutDir !== 'string') {
    throw new Error('appOutDir is required');
  }
  const rootStat = fs.lstatSync(appOutDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`appOutDir must be a real directory: ${appOutDir}`);
  }

  const files = [];
  const dirs = [];
  const seenExact = new Set();
  const seenLower = new Set();

  walkAppOutDir(appOutDir, appOutDir, files, dirs, seenExact, seenLower);

  files.sort(compareInvariant);
  dirs.sort((a, b) => {
    const da = a.split('\\').length;
    const db = b.split('\\').length;
    if (da !== db) return db - da;
    return compareInvariant(a, b);
  });

  const records = [
    ...files.map((rel) => `F|${rel}`),
    ...dirs.map((rel) => `D|${rel}`)
  ];

  const lines = [
    MANIFEST_HEADER,
    `ENTRIES=${records.length}`,
    ...records,
    MANIFEST_FOOTER
  ];

  return {
    text: `${lines.join('\n')}\n`,
    fileCount: files.length,
    dirCount: dirs.length,
    totalEntries: records.length
  };
}

async function afterPack(context) {
  if (!context || context.electronPlatformName !== 'win32') {
    return;
  }
  const appOutDir = context.appOutDir;
  const manifest = buildCoreManifest(appOutDir);
  const resourcesDir = path.join(appOutDir, 'resources');
  if (!fs.existsSync(resourcesDir)) {
    fs.mkdirSync(resourcesDir, { recursive: true });
  }
  const manifestPath = path.join(resourcesDir, 'arc-core-manifest.txt');
  fs.writeFileSync(manifestPath, Buffer.from(manifest.text, 'utf8'));
  console.log(
    `[ARC Manifest] Generated ${manifestPath} (${manifest.fileCount} files, ${manifest.dirCount} dirs)`
  );
}

module.exports = afterPack;
module.exports.afterPack = afterPack;
module.exports.buildCoreManifest = buildCoreManifest;
module.exports.MANIFEST_HEADER = MANIFEST_HEADER;
module.exports.MANIFEST_FOOTER = MANIFEST_FOOTER;
module.exports.PROTECTED_SEGMENTS = PROTECTED_SEGMENTS;
