#!/usr/bin/env node
/**
 * Strict fail-closed verifier for electron-builder `latest.yml`.
 * Ensures top-level fields AND the exact matching `files[]` entry for the target
 * installer (`url`, `sha512`, `size`) are present and match the real binary.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function stripYamlQuotes(value) {
  const trimmed = String(value || '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseLatestYml(yamlText) {
  const top = {};
  const files = [];
  const lines = String(yamlText || '').split(/\r?\n/);

  let inFiles = false;
  let current = null;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.match(/^(\s*)/)[1].length;
    const trimmed = rawLine.trim();

    if (indent === 0) {
      if (current) {
        files.push(current);
        current = null;
      }
      inFiles = false;
      const sep = trimmed.indexOf(':');
      if (sep <= 0) continue;
      const key = trimmed.slice(0, sep).trim();
      const val = stripYamlQuotes(trimmed.slice(sep + 1));
      if (key === 'files' && val === '') {
        inFiles = true;
      } else {
        top[key] = val;
      }
      continue;
    }

    if (!inFiles) continue;

    if (trimmed.startsWith('-')) {
      if (current) files.push(current);
      current = {};
      const afterDash = trimmed.slice(1).trim();
      const sep = afterDash.indexOf(':');
      if (sep > 0) {
        const key = afterDash.slice(0, sep).trim();
        const val = stripYamlQuotes(afterDash.slice(sep + 1));
        current[key] = val;
      }
      continue;
    }

    if (current) {
      const sep = trimmed.indexOf(':');
      if (sep > 0) {
        const key = trimmed.slice(0, sep).trim();
        const val = stripYamlQuotes(trimmed.slice(sep + 1));
        current[key] = val;
      }
    }
  }

  if (current) files.push(current);
  return { top, files };
}

function verifyLatestYmlText({ yamlText, expectedVersion, expectedAssetName, actualSize, actualSha512 }) {
  const errors = [];
  if (!yamlText || !String(yamlText).trim()) {
    return { ok: false, errors: ['latest.yml is empty'] };
  }

  const { top, files } = parseLatestYml(yamlText);

  if (!top.version) errors.push('latest.yml missing required top-level field: version');
  else if (top.version !== expectedVersion) errors.push(`latest.yml version mismatch: expected ${expectedVersion}, got ${top.version}`);

  if (!top.path) errors.push('latest.yml missing required top-level field: path');
  else if (top.path !== expectedAssetName) errors.push(`latest.yml path mismatch: expected ${expectedAssetName}, got ${top.path}`);

  if (!top.sha512) errors.push('latest.yml missing required top-level field: sha512');
  else if (top.sha512 !== actualSha512) errors.push('latest.yml top-level sha512 does not match installer SHA-512');

  const matching = files.filter((entry) => entry.url === expectedAssetName);
  if (matching.length === 0) {
    errors.push(`latest.yml files[] has no entry with url "${expectedAssetName}"`);
  } else if (matching.length > 1) {
    errors.push(`latest.yml files[] has duplicate entries (${matching.length}) for url "${expectedAssetName}"`);
  } else {
    const entry = matching[0];
    if (!entry.url) errors.push('latest.yml files[] entry missing required field: url');
    if (!entry.sha512) errors.push(`latest.yml files[] entry for "${expectedAssetName}" missing required field: sha512`);
    else if (entry.sha512 !== actualSha512) errors.push(`latest.yml files[] sha512 for "${expectedAssetName}" does not match installer SHA-512`);

    if (entry.size === undefined || entry.size === '') {
      errors.push(`latest.yml files[] entry for "${expectedAssetName}" missing required field: size`);
    } else if (!/^\d+$/.test(String(entry.size))) {
      errors.push(`latest.yml files[] size for "${expectedAssetName}" is not a positive integer: ${entry.size}`);
    } else {
      const parsedSize = Number(entry.size);
      if (!Number.isSafeInteger(parsedSize) || parsedSize <= 0 || parsedSize !== actualSize) {
        errors.push(`latest.yml files[] size mismatch for "${expectedAssetName}": expected ${actualSize}, got ${entry.size}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, parsed: { top, files } };
}

function computeFileSha512Base64(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
    stream.on('error', reject);
  });
}

function parseArg(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
}

async function main() {
  const args = process.argv.slice(2);
  const manifestPath = parseArg(args, '--manifest');
  const exePath = parseArg(args, '--exe');
  const expectedAssetName = parseArg(args, '--asset');
  const expectedVersion = parseArg(args, '--version');

  if (!manifestPath || !exePath || !expectedAssetName || !expectedVersion) {
    console.error('Usage: node scripts/verify-latest-yml.cjs --manifest <latest.yml> --exe <setup.exe> --asset <filename> --version <semver>');
    process.exit(2);
  }
  if (!fs.existsSync(manifestPath)) {
    console.error(`Missing latest.yml manifest: ${path.resolve(manifestPath)}`);
    process.exit(1);
  }
  if (!fs.existsSync(exePath)) {
    console.error(`Missing installer binary: ${path.resolve(exePath)}`);
    process.exit(1);
  }

  const yamlText = fs.readFileSync(manifestPath, 'utf8');
  const actualSize = fs.statSync(exePath).size;
  const actualSha512 = await computeFileSha512Base64(exePath);
  const result = verifyLatestYmlText({ yamlText, expectedVersion, expectedAssetName, actualSize, actualSha512 });

  if (!result.ok) {
    console.error('[verify-latest-yml] FAIL:');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  console.log(`[verify-latest-yml] PASS: ${expectedAssetName} v${expectedVersion} (size=${actualSize}, sha512 verified in top-level and files[])`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[verify-latest-yml] ERROR: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = { parseLatestYml, verifyLatestYmlText, computeFileSha512Base64 };
