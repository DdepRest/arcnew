#!/usr/bin/env node
/**
 * scripts/verify-windows-qa-bundle.cjs
 * Deterministic 8-Gate Windows Release QA Evidence Validator for A.R.C. (ARC-078).
 * Aligned with real producer schemas:
 *   - scripts/verify-win-artifacts.ps1 (ARTIFACT_VERIFICATION.json)
 *   - scripts/windows-qa-preflight.ps1 (preflight & snapshot capture)
 *   - src/main/services/diagnostics.service.ts (DiagnosticsReport)
 *   - scripts/compare-qa-snapshots.cjs (upgrade & uninstall diff reports)
 *   - scripts/soak-report-analyzer.cjs (nested run-<run-id>/soak-analysis.json)
 */
const fs = require('fs');
const path = require('path');
const {
  SUPPORTED_WINDOWS_BUILDS,
  readAndHashFileSafe,
  scanDirectoryForLinks,
  findEvidenceFilesRecursive,
  validateImageBufferMagic,
  resolveElectronSupportStatusSync
} = require('./verify-windows-qa-helpers.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const REQUIRED_SCREENSHOT_MODES = ['1920x1080_100', '1366x768_100', '1366x768_125', '1280x720_100'];
const CRITICAL_PRESERVED_ASSETS = [
  'arc.db',
  'secrets.json',
  'tts-policy.json',
  'config/ai-providers.json',
  'macros',
  'models',
  'tts_dicts',
  'backups'
];
const HEX40_RE = /^[0-9a-f]{40}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

function parseSha256Sums(content) {
  const entries = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match) {
      entries.set(path.basename(match[2].trim()), match[1].toLowerCase());
    }
  }
  return entries;
}

function readJsonEvidence(rootDir, relPath, options) {
  const fileInfo = readAndHashFileSafe(rootDir, relPath, options);
  const parsed = JSON.parse(fileInfo.buffer.toString('utf8'));
  return { ...fileInfo, parsed };
}

function matchesExpectedCommit(actualCommit, expectedCommit, requireFull40 = false) {
  const actual = String(actualCommit || '').trim().toLowerCase();
  if (!actual || actual === 'unknown') return false;
  if (!expectedCommit) return !requireFull40 || HEX40_RE.test(actual);
  const expected = String(expectedCommit).trim().toLowerCase();
  if (requireFull40 || HEX40_RE.test(expected)) {
    return HEX40_RE.test(actual) && actual === expected;
  }
  return actual === expected || actual.startsWith(expected) || expected.startsWith(actual);
}

function validateCiArtifacts(evidenceDir, expectedVersion, expectedCommit, options = {}) {
  const errors = [];
  const validatedFiles = {};
  const artifactHashes = {};
  const artifactSizes = {};
  const sourceDir = options.artifactsDir ? path.resolve(options.artifactsDir) : evidenceDir;

  const requiredMetaFiles = ['SHA256SUMS.txt', 'ARTIFACT_VERIFICATION.json', 'sbom-cyclonedx.json'];
  const loaded = {};
  for (const metaName of requiredMetaFiles) {
    const evidenceMatches = findEvidenceFilesRecursive(evidenceDir, (_, name) => name === metaName, options);
    let dirToUse = null;
    let relToUse = metaName;

    if (evidenceMatches.length > 1) {
      errors.push(`Ambiguous duplicate ${metaName} files in evidence directory: ${evidenceMatches.join(', ')}`);
      continue;
    } else if (evidenceMatches.length === 1) {
      dirToUse = evidenceDir;
      relToUse = evidenceMatches[0];
    } else if (fs.existsSync(path.join(sourceDir, metaName))) {
      dirToUse = sourceDir;
      relToUse = metaName;
    } else {
      return { status: 'NOT_RUN', errors: [`Missing ${metaName}`], validatedFiles, details: { artifactHashes, artifactSizes } };
    }

    try {
      const info = readAndHashFileSafe(dirToUse, relToUse, options);
      loaded[metaName] = info;
      if (dirToUse === evidenceDir) validatedFiles[info.relPath] = info.sha256;
    } catch (err) {
      errors.push(`${metaName}: ${err.message}`);
    }
  }
  if (errors.length > 0) return { status: 'FAIL', errors, validatedFiles, details: { artifactHashes, artifactSizes } };

  const sums = parseSha256Sums(loaded['SHA256SUMS.txt'].buffer.toString('utf8'));
  const nsisName = `ARC-Setup-${expectedVersion}-x64.exe`;
  const portableName = `ARC-Portable-${expectedVersion}-x64.exe`;

  for (const binName of [nsisName, portableName]) {
    if (!sums.has(binName)) errors.push(`SHA256SUMS.txt missing checksum for ${binName}`);
    else artifactHashes[binName] = sums.get(binName);
  }

  try {
    const ver = JSON.parse(loaded['ARTIFACT_VERIFICATION.json'].buffer.toString('utf8'));
    if (ver.version !== expectedVersion) {
      errors.push(`ARTIFACT_VERIFICATION.json version mismatch: expected ${expectedVersion}, got ${ver.version}`);
    }
    if (!matchesExpectedCommit(ver.commit, expectedCommit, true)) {
      errors.push(`ARTIFACT_VERIFICATION.json commit mismatch: expected exact 40-char SHA ${expectedCommit || 'build commit'}, got ${ver.commit}`);
    }

    const artifactsObj = ver.artifacts;
    if (!artifactsObj || typeof artifactsObj !== 'object' || Array.isArray(artifactsObj)) {
      errors.push('ARTIFACT_VERIFICATION.json artifacts must be an object containing nsis, portable, and mainExe records');
    } else {
      const targetSpecs = [
        { key: 'nsis', expectedFile: nsisName },
        { key: 'portable', expectedFile: portableName }
      ];
      for (const { key, expectedFile } of targetSpecs) {
        const entry = artifactsObj[key];
        if (!entry || typeof entry !== 'object') {
          errors.push(`ARTIFACT_VERIFICATION.json missing artifacts.${key} record for ${expectedFile}`);
          continue;
        }
        if (entry.file !== expectedFile) {
          errors.push(`ARTIFACT_VERIFICATION.json artifacts.${key}.file mismatch: expected ${expectedFile}, got ${entry.file}`);
        }
        if (typeof entry.size !== 'number' || entry.size < 50_000_000) {
          errors.push(`Artifact ${expectedFile} size (${entry.size}) in artifacts.${key}.size is below 50 MB sanity floor`);
        } else {
          artifactSizes[expectedFile] = entry.size;
        }
        const entrySha = String(entry.sha256 || '').toLowerCase();
        if (!HEX64_RE.test(entrySha) || (sums.has(expectedFile) && entrySha !== sums.get(expectedFile))) {
          errors.push(`Checksum mismatch between SHA256SUMS.txt and ARTIFACT_VERIFICATION.json for ${expectedFile}`);
        }
      }

      const mainExe = artifactsObj.mainExe;
      if (!mainExe || typeof mainExe !== 'object') {
        errors.push('ARTIFACT_VERIFICATION.json missing artifacts.mainExe record');
      } else {
        if (typeof mainExe.file !== 'string' || !mainExe.file.toLowerCase().endsWith('.exe')) {
          errors.push(`ARTIFACT_VERIFICATION.json artifacts.mainExe.file is invalid: ${mainExe.file}`);
        }
        if (typeof mainExe.size !== 'number' || mainExe.size <= 0) {
          errors.push(`ARTIFACT_VERIFICATION.json artifacts.mainExe.size must be a positive integer, got ${mainExe.size}`);
        }
        if (mainExe.machine && String(mainExe.machine).toLowerCase() !== '0x8664') {
          errors.push(`ARTIFACT_VERIFICATION.json artifacts.mainExe.machine must be 0x8664, got ${mainExe.machine}`);
        }
      }
    }
  } catch (err) {
    errors.push(`Failed to parse ARTIFACT_VERIFICATION.json: ${err.message}`);
  }

  try {
    const sbom = JSON.parse(loaded['sbom-cyclonedx.json'].buffer.toString('utf8'));
    if (sbom.bomFormat !== 'CycloneDX' || sbom.specVersion !== '1.5') {
      errors.push('sbom-cyclonedx.json is not a valid CycloneDX 1.5 document');
    }
    if (sbom.metadata?.component?.version !== expectedVersion) {
      errors.push(`SBOM metadata version mismatch: expected ${expectedVersion}, got ${sbom.metadata?.component?.version}`);
    }
    const props = sbom.metadata?.component?.properties || [];
    const buildCommit = props.find((p) => p.name === 'arc:buildCommit')?.value;
    if (!matchesExpectedCommit(buildCommit, expectedCommit, true)) {
      errors.push(`SBOM arc:buildCommit (${buildCommit}) does not match expected 40-char commit (${expectedCommit})`);
    }
    const policy = props.find((p) => p.name === 'arc:distributionPolicy')?.value;
    if (policy !== 'non-commercial-open-source') {
      errors.push(`SBOM arc:distributionPolicy must be non-commercial-open-source, got ${policy}`);
    }
  } catch (err) {
    errors.push(`Failed to parse sbom-cyclonedx.json: ${err.message}`);
  }

  // When --artifacts-dir is supplied, verify actual downloaded release binaries on disk
  if (options.artifactsDir) {
    const requiredAssets = [
      nsisName,
      `${nsisName}.blockmap`,
      portableName,
      'SHA256SUMS.txt',
      'ARTIFACT_VERIFICATION.json',
      'sbom-cyclonedx.json',
      'THIRD_PARTY_NOTICES.md'
    ];
    for (const assetName of requiredAssets) {
      if (!fs.existsSync(path.join(sourceDir, assetName))) {
        errors.push(`Draft release artifacts directory missing required asset: ${assetName}`);
      }
    }
    for (const binName of [nsisName, portableName]) {
      const binPath = path.join(sourceDir, binName);
      if (fs.existsSync(binPath)) {
        try {
          const binInfo = readAndHashFileSafe(sourceDir, binName, options);
          if (artifactHashes[binName] && binInfo.sha256 !== artifactHashes[binName]) {
            errors.push(`Downloaded binary ${binName} SHA-256 (${binInfo.sha256}) does not match SHA256SUMS.txt (${artifactHashes[binName]})`);
          }
          if (artifactSizes[binName] && binInfo.size !== artifactSizes[binName]) {
            errors.push(`Downloaded binary ${binName} size (${binInfo.size}) does not match ARTIFACT_VERIFICATION.json (${artifactSizes[binName]})`);
          }
          artifactSizes[binName] = binInfo.size;
        } catch (err) {
          errors.push(`Failed to hash binary ${binName}: ${err.message}`);
        }
      }
    }
  }

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { artifactHashes, artifactSizes }
  };
}

function validatePreflightReports(evidenceDir, expectedVersion, artifactHashes, artifactSizes = {}, options = {}) {
  const files = findEvidenceFilesRecursive(
    evidenceDir,
    (_, name) => /^(?:qa-)?preflight(?:-[a-z0-9_.-]+)?\.json$/i.test(name),
    options
  );
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: ['No preflight JSON reports found'], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  if (files.length !== 4) {
    errors.push(`Expected exactly 4 preflight reports (Win10+NSIS, Win10+Portable, Win11+NSIS, Win11+Portable), found ${files.length}`);
  }

  const seenCombos = new Set();
  const win11Builds = new Set();
  const nsisName = `ARC-Setup-${expectedVersion}-x64.exe`;
  const portableName = `ARC-Portable-${expectedVersion}-x64.exe`;

  for (const file of files) {
    try {
      const { relPath, sha256, parsed: rep } = readJsonEvidence(evidenceDir, file, options);
      validatedFiles[relPath] = sha256;

      if (rep.mode !== undefined && rep.mode !== 'preflight') {
        errors.push(`${relPath}: preflight mode must be "preflight", got "${rep.mode}"`);
      }
      if (rep.environment?.isAdministrator !== false) {
        errors.push(`${relPath}: must be executed as a standard non-elevated user (isAdministrator must be false)`);
      }

      const buildNum = String(rep.os?.build || '').trim();
      const osVersion = String(rep.os?.version || '').trim();
      const osArch = String(rep.os?.arch || '').trim();
      const caption = String(rep.os?.caption || '');
      const buildSpec = SUPPORTED_WINDOWS_BUILDS[buildNum];
      if (!buildSpec) {
        errors.push(`${relPath}: unsupported Windows os.build "${buildNum}" (allowed: 19045, 22631, 26100)`);
      } else {
        if (!buildSpec.captionPattern.test(caption)) {
          errors.push(`${relPath}: OS caption "${caption}" does not match os.build "${buildNum}" (${buildSpec.family})`);
        }
        if (!osVersion || (!osVersion.endsWith(`.${buildNum}`) && osVersion !== buildNum)) {
          errors.push(`${relPath}: os.version "${osVersion}" does not agree with os.build "${buildNum}"`);
        }
      }
      if (!osArch || !/(?:64|x64|amd64)/i.test(osArch) || /arm/i.test(osArch)) {
        errors.push(`${relPath}: os.arch "${osArch}" must be 64-bit x64`);
      }

      const rawTarget = rep.targetType || rep.artifact?.targetType;
      const targetType = rawTarget === 'NSIS' || rawTarget === 'Portable' ? rawTarget : null;
      if (!targetType) {
        errors.push(`${relPath}: missing or invalid targetType "${rawTarget}" (must be NSIS or Portable)`);
      }
      if (buildSpec && targetType) {
        const comboKey = `${buildSpec.family}+${targetType}`;
        if (seenCombos.has(comboKey)) {
          errors.push(`${relPath}: duplicate preflight report for combination ${comboKey}`);
        }
        seenCombos.add(comboKey);
        if (buildSpec.family === 'Win11') win11Builds.add(buildNum);
      }

      const artFile = rep.artifact?.file ? path.basename(String(rep.artifact.file)) : '';
      const artSha = String(rep.artifact?.sha256 || '').toLowerCase();
      const artSize = rep.artifact?.sizeBytes;
      const expectedBin = targetType === 'NSIS' ? nsisName : targetType === 'Portable' ? portableName : '';
      if (!artFile || artFile !== expectedBin) {
        errors.push(`${relPath}: artifact.file (${artFile || 'missing'}) must equal ${expectedBin}`);
      }
      if (typeof artSize !== 'number' || artSize <= 0) {
        errors.push(`${relPath}: artifact.sizeBytes (${artSize}) must be a positive number`);
      } else if (expectedBin && artifactSizes[expectedBin] && artSize !== artifactSizes[expectedBin]) {
        errors.push(`${relPath}: artifact.sizeBytes (${artSize}) does not match release binary size (${artifactSizes[expectedBin]})`);
      }
      if (!HEX64_RE.test(artSha)) {
        errors.push(`${relPath}: artifact.sha256 is missing or invalid`);
      } else if (expectedBin && artifactHashes[expectedBin] && artSha !== artifactHashes[expectedBin]) {
        errors.push(`${relPath}: artifact.sha256 (${artSha}) does not match expected binary checksum (${artifactHashes[expectedBin]})`);
      }
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  for (const requiredCombo of ['Win10+NSIS', 'Win10+Portable', 'Win11+NSIS', 'Win11+Portable']) {
    if (!seenCombos.has(requiredCombo)) {
      errors.push(`Missing required Clean-OS preflight combination: ${requiredCombo}`);
    }
  }
  if (win11Builds.size > 1) {
    errors.push(`Windows 11 preflight reports must share a single OS build (22631 or 26100), found mixed builds: ${[...win11Builds].join(', ')}`);
  }

  const selectedWin11Build = win11Builds.size === 1 ? [...win11Builds][0] : null;
  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { combinations: [...seenCombos], selectedWin11Build }
  };
}

function validateDiagnosticsReports(evidenceDir, expectedVersion, expectedCommit, selectedWin11Build, options = {}) {
  const files = findEvidenceFilesRecursive(
    evidenceDir,
    (_, name) => /^(?:arc-)?diagnostics-[a-z0-9_.-]+\.json$/i.test(name),
    options
  );
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: ['No diagnostics JSON reports found'], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  if (files.length !== 2) {
    errors.push(`Expected exactly 2 diagnostics reports (1 Win10, 1 Win11), found ${files.length}`);
  }

  let win10Count = 0;
  let win11Count = 0;

  for (const file of files) {
    try {
      const { relPath, sha256, parsed: diag } = readJsonEvidence(evidenceDir, file, options);
      validatedFiles[relPath] = sha256;

      if (diag.app?.version !== expectedVersion) {
        errors.push(`${relPath}: app.version (${diag.app?.version}) !== expected ${expectedVersion}`);
      }
      if (diag.app?.platform !== 'win32' || diag.app?.arch !== 'x64') {
        errors.push(`${relPath}: diagnostics must come from win32/x64 runtime (got ${diag.app?.platform}/${diag.app?.arch})`);
      }
      if (!matchesExpectedCommit(diag.app?.commit, expectedCommit, true)) {
        errors.push(`${relPath}: app.commit (${diag.app?.commit}) must be exact 40-char SHA matching ${expectedCommit || 'build commit'}`);
      }

      const dbStatus = diag.storage?.dbStatus;
      if (!dbStatus || typeof dbStatus !== 'object') {
        errors.push(`${relPath}: missing storage.dbStatus in DiagnosticsReport`);
      } else {
        if (dbStatus.isSafeMode !== false) {
          errors.push(`${relPath}: storage.dbStatus.isSafeMode must be false, got ${dbStatus.isSafeMode}`);
        }
        if (dbStatus.readOnly !== false) {
          errors.push(`${relPath}: storage.dbStatus.readOnly must be false, got ${dbStatus.readOnly}`);
        }
        if (dbStatus.engine !== 'sqlite') {
          errors.push(`${relPath}: storage.dbStatus.engine must be "sqlite", got "${dbStatus.engine}"`);
        }
        if (dbStatus.storageStatus !== 'PERSISTENT_SQLITE') {
          errors.push(`${relPath}: storage.dbStatus.storageStatus must be "PERSISTENT_SQLITE", got "${dbStatus.storageStatus}"`);
        }
      }

      const osRelease = String(diag.system?.osRelease || '').trim();
      if (osRelease === '10.0.19045') {
        win10Count++;
      } else if (osRelease === '10.0.22631' || osRelease === '10.0.26100') {
        win11Count++;
        const diagBuild = osRelease.split('.')[2];
        if (selectedWin11Build && diagBuild !== selectedWin11Build) {
          errors.push(`${relPath}: Win11 diagnostics build (${diagBuild}) does not match preflight Win11 build (${selectedWin11Build})`);
        }
      } else {
        errors.push(`${relPath}: unsupported system.osRelease "${osRelease}" (must be 10.0.19045, 10.0.22631, or 10.0.26100)`);
      }
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  if (win10Count !== 1) errors.push(`Expected exactly 1 Windows 10 diagnostics report (10.0.19045), found ${win10Count}`);
  if (win11Count !== 1) errors.push(`Expected exactly 1 Windows 11 diagnostics report (10.0.22631/26100), found ${win11Count}`);

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { win10Count, win11Count }
  };
}

function validateDiffReports(evidenceDir, expectedScenario, options = {}) {
  const prefix = `qa-diff-${expectedScenario}`;
  const files = findEvidenceFilesRecursive(
    evidenceDir,
    (_, name) => name.startsWith(prefix) && name.endsWith('.json'),
    options
  );
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: [`No ${prefix}*.json report found`], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  if (files.length !== 1) {
    errors.push(`Expected exactly 1 ${prefix}*.json report, found ${files.length}`);
  }

  const failingStatuses = new Set(['deleted', 'truncated_to_zero', 'emptied', 'type_changed']);

  for (const file of files) {
    try {
      const { relPath, sha256, parsed: diff } = readJsonEvidence(evidenceDir, file, options);
      validatedFiles[relPath] = sha256;

      if (diff.scenario !== expectedScenario) {
        errors.push(`${relPath}: scenario mismatch (expected "${expectedScenario}", got "${diff.scenario}")`);
      }
      if (diff.verdict !== 'PASS') {
        errors.push(`${relPath}: verdict is ${diff.verdict}`);
      }
      if (!Array.isArray(diff.failures)) {
        errors.push(`${relPath}: failures must be an array`);
      } else if (diff.failures.length > 0) {
        errors.push(`${relPath}: failures present: ${diff.failures.join('; ')}`);
      }

      if (!Array.isArray(diff.assetDiffs) || diff.assetDiffs.length === 0) {
        errors.push(`${relPath}: assetDiffs must be a non-empty array`);
      } else {
        const byPath = new Map();
        for (const entry of diff.assetDiffs) {
          if (entry && typeof entry.path === 'string') {
            byPath.set(entry.path, entry);
          }
        }

        for (const requiredAsset of ['arc.db', 'secrets.json']) {
          const entry = byPath.get(requiredAsset);
          if (!entry) {
            errors.push(`${relPath}: missing required critical asset diff entry for ${requiredAsset}`);
          } else {
            if (!entry.before?.exists || !entry.after?.exists || Number(entry.after?.sizeBytes || 0) <= 0) {
              errors.push(`${relPath}: critical asset ${requiredAsset} was not preserved with non-zero size across ${expectedScenario}`);
            }
          }
        }

        for (const assetPath of CRITICAL_PRESERVED_ASSETS) {
          const entry = byPath.get(assetPath);
          if (!entry) {
            errors.push(`${relPath}: missing critical asset diff record for ${assetPath}`);
            continue;
          }
          if (failingStatuses.has(entry.status)) {
            errors.push(`${relPath}: critical asset ${assetPath} has failing preservation status "${entry.status}"`);
          }
          if (expectedScenario === 'uninstall' && entry.before?.exists && entry.status !== 'unchanged') {
            errors.push(`${relPath}: critical asset ${assetPath} was unexpectedly ${entry.status} during uninstall`);
          }
        }
      }
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { count: files.length }
  };
}

function validateSoakReport(evidenceDir, minWin11DurationSec = 7200, minWin10SmokeSec = 900, selectedWin11Build = null, options = {}) {
  const files = findEvidenceFilesRecursive(
    evidenceDir,
    (_, name) => /^soak-analysis(?:-[a-z0-9_.-]+)?\.json$/i.test(name),
    options
  );
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: ['No soak-analysis*.json reports found'], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  const win11Candidates = [];
  const win10Candidates = [];

  for (const file of files) {
    try {
      const { relPath, sha256, parsed: soak } = readJsonEvidence(evidenceDir, file, options);
      validatedFiles[relPath] = sha256;

      const hw = soak.summary?.hardwareBaseline;
      const osBuild = String(hw?.osBuild || '').trim();
      const osCaption = String(hw?.osCaption || '').trim();
      const buildSpec = SUPPORTED_WINDOWS_BUILDS[osBuild];

      if (!buildSpec) {
        errors.push(`${relPath}: unsupported or missing summary.hardwareBaseline.osBuild "${osBuild}" (expected 19045, 22631, or 26100)`);
        continue;
      }
      if (!osCaption || !buildSpec.captionPattern.test(osCaption)) {
        errors.push(`${relPath}: summary.hardwareBaseline.osCaption "${osCaption}" does not match osBuild "${osBuild}"`);
      }

      if (buildSpec.family === 'Win11') {
        win11Candidates.push({ file: relPath, soak, osBuild });
      } else {
        win10Candidates.push({ file: relPath, soak, osBuild });
      }
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  const checkCandidate = (cand, minSec, label) => {
    const { file, soak } = cand;
    if (soak.verdict !== 'PASS') errors.push(`${file} (${label}): verdict is ${soak.verdict}`);
    if (Array.isArray(soak.failures) && soak.failures.length > 0) {
      errors.push(`${file} (${label}): failures present: ${soak.failures.join('; ')}`);
    }
    const durationSec = soak.summary?.durationSec;
    if (typeof durationSec !== 'number' || durationSec < minSec) {
      errors.push(`${file} (${label}): summary.durationSec (${durationSec}) < required ${minSec}s`);
    }
    const orphanCount = soak.summary?.resources?.orphanCount;
    if (typeof orphanCount !== 'number' || orphanCount !== 0) {
      errors.push(`${file} (${label}): summary.resources.orphanCount (${orphanCount}) !== 0`);
    }
    const fatalErrors = soak.summary?.resources?.fatalErrors;
    if (typeof fatalErrors !== 'number' || fatalErrors !== 0) {
      errors.push(`${file} (${label}): summary.resources.fatalErrors (${fatalErrors}) !== 0`);
    }
    const completed = soak.summary?.scenarios?.completed;
    const missing = soak.summary?.scenarios?.missing;
    if (!Array.isArray(completed) || completed.length === 0) {
      errors.push(`${file} (${label}): summary.scenarios.completed must be a non-empty array`);
    }
    if (!Array.isArray(missing) || missing.length > 0) {
      errors.push(`${file} (${label}): summary.scenarios.missing must be an empty array`);
    }
  };

  if (win11Candidates.length !== 1) {
    errors.push(`Expected exactly 1 Windows 11 primary soak report (build 22631/26100), found ${win11Candidates.length}`);
  } else {
    if (selectedWin11Build && win11Candidates[0].osBuild !== selectedWin11Build) {
      errors.push(`${win11Candidates[0].file}: Win11 soak osBuild (${win11Candidates[0].osBuild}) !== preflight Win11 build (${selectedWin11Build})`);
    }
    checkCandidate(win11Candidates[0], minWin11DurationSec, 'win11Soak');
  }

  if (win10Candidates.length !== 1) {
    errors.push(`Expected exactly 1 Windows 10 multi-process smoke report (build 19045), found ${win10Candidates.length}`);
  } else {
    checkCandidate(win10Candidates[0], minWin10SmokeSec, 'win10Smoke');
  }

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: {
      win11SoakFile: win11Candidates[0]?.file || null,
      win10SmokeFile: win10Candidates[0]?.file || null
    }
  };
}

function validateScreenshots(evidenceDir, options = {}) {
  const shotsDir = path.join(evidenceDir, 'screenshots');
  if (!fs.existsSync(shotsDir)) {
    return { status: 'NOT_RUN', errors: ['Missing screenshots/ directory'], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  const allRelFiles = findEvidenceFilesRecursive(
    evidenceDir,
    (rel) => rel.startsWith('screenshots/'),
    options
  );
  const matchedFiles = new Set();

  for (const mode of REQUIRED_SCREENSHOT_MODES) {
    const matches = allRelFiles.filter((rel) => {
      const base = path.basename(rel);
      return base.startsWith(mode) && /\.(png|jpg|jpeg|webp)$/i.test(base);
    });
    if (matches.length === 0) {
      errors.push(`Missing screenshot for resolution/DPI mode: ${mode}`);
    } else if (matches.length > 1) {
      errors.push(`Ambiguous duplicate screenshots for mode ${mode}: ${matches.join(', ')}`);
    } else {
      const rel = matches[0];
      matchedFiles.add(rel);
      try {
        const info = readAndHashFileSafe(evidenceDir, rel, options);
        const magicErr = validateImageBufferMagic(rel, info.buffer);
        if (magicErr) errors.push(magicErr);
        validatedFiles[info.relPath] = info.sha256;
      } catch (err) {
        errors.push(`${rel}: ${err.message}`);
      }
    }
  }

  for (const rel of allRelFiles) {
    if (!matchedFiles.has(rel)) {
      errors.push(`Unreferenced or extra file in screenshots/: ${rel}`);
    }
  }

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { requiredModes: REQUIRED_SCREENSHOT_MODES }
  };
}

function validateManualQaSignoff(evidenceDir, expectedVersion, expectedCommit, priorGates, electronSupport, options = {}) {
  const signoffMatches = findEvidenceFilesRecursive(
    evidenceDir,
    (_, name) => name === 'manual-qa-signoff.json',
    options
  );
  if (signoffMatches.length === 0) {
    return {
      status: 'NOT_RUN',
      errors: ['Missing manual-qa-signoff.json'],
      validatedFiles: {},
      details: { eosRiskAcceptedValid: false }
    };
  }

  const errors = [];
  const validatedFiles = {};
  if (signoffMatches.length > 1) {
    return {
      status: 'FAIL',
      errors: [`Ambiguous duplicate manual-qa-signoff.json files: ${signoffMatches.join(', ')}`],
      validatedFiles,
      details: { eosRiskAcceptedValid: false }
    };
  }

  let signoff;
  try {
    const info = readJsonEvidence(evidenceDir, signoffMatches[0], options);
    validatedFiles[info.relPath] = info.sha256;
    signoff = info.parsed;
  } catch (err) {
    return {
      status: 'FAIL',
      errors: [`manual-qa-signoff.json: ${err.message}`],
      validatedFiles,
      details: { eosRiskAcceptedValid: false }
    };
  }

  if (signoff.schemaVersion !== 1) {
    errors.push(`manual-qa-signoff.json schemaVersion must be 1, got ${signoff.schemaVersion}`);
  }
  if (signoff.expectedVersion !== expectedVersion) {
    errors.push(`manual-qa-signoff.json expectedVersion (${signoff.expectedVersion}) !== ${expectedVersion}`);
  }
  const signoffCommit = String(signoff.expectedCommit || '').trim().toLowerCase();
  if (!HEX40_RE.test(signoffCommit) || !matchesExpectedCommit(signoffCommit, expectedCommit, true)) {
    errors.push(`manual-qa-signoff.json expectedCommit (${signoff.expectedCommit}) must be exact 40-char SHA matching ${expectedCommit || 'build commit'}`);
  }

  const expectedOwner = options.authenticatedOwner ? String(options.authenticatedOwner).trim() : '';
  if (!signoff.signedBy || typeof signoff.signedBy !== 'string' || signoff.signedBy.trim().length < 2) {
    errors.push('manual-qa-signoff.json missing valid signedBy identifier');
  } else if (expectedOwner && signoff.signedBy.trim() !== expectedOwner) {
    errors.push(`manual-qa-signoff.json signedBy (${signoff.signedBy}) does not match authenticated repository owner (${expectedOwner})`);
  }

  const checkOwnerActor = expectedOwner || (typeof signoff.signedBy === 'string' ? signoff.signedBy.trim() : '');
  if (options.actor && String(options.actor).trim() !== checkOwnerActor) {
    errors.push(`Workflow actor (${options.actor}) does not match authenticated repository owner (${checkOwnerActor})`);
  }
  if (options.triggeringActor && String(options.triggeringActor).trim() !== checkOwnerActor) {
    errors.push(`Workflow rerun authorization rejected: triggering_actor (${options.triggeringActor}) does not match authenticated repository owner (${checkOwnerActor})`);
  }

  const signedAtMs = Date.parse(String(signoff.signedAt || ''));
  if (!Number.isFinite(signedAtMs) || signedAtMs > Date.now() + 5 * 60 * 1000) {
    errors.push(`manual-qa-signoff.json signedAt (${signoff.signedAt}) is not a valid past ISO-8601 timestamp`);
  }

  const requiredBooleans = [
    'nsisChecklistCompleted',
    'portableChecklistCompleted',
    'soakChecklistCompleted',
    'upgradeChecklistCompleted',
    'uninstallChecklistCompleted',
    'uxMatrixChecklistCompleted',
    'smartScreenUnsignedVerified'
  ];
  for (const key of requiredBooleans) {
    if (signoff[key] !== true) errors.push(`manual-qa-signoff.json requires ${key} === true`);
  }
  if (signoff.verdict !== 'APPROVED') {
    errors.push(`manual-qa-signoff.json verdict must be "APPROVED", got "${signoff.verdict}"`);
  }

  const ev = signoff.evidenceFiles;
  if (!ev || typeof ev !== 'object') {
    errors.push('manual-qa-signoff.json missing evidenceFiles object');
  } else {
    const signoffMap = new Map();
    const checkRefList = (list, label, expectedCount) => {
      if (!Array.isArray(list) || list.length !== expectedCount) {
        errors.push(`evidenceFiles.${label} must be an array of exactly ${expectedCount} item(s)`);
        return {};
      }
      const catFiles = {};
      for (const item of list) {
        if (!item || typeof item.path !== 'string' || typeof item.sha256 !== 'string') {
          errors.push(`evidenceFiles.${label} contains malformed entry`);
          continue;
        }
        try {
          const diskInfo = readAndHashFileSafe(evidenceDir, item.path, options);
          const refSha = item.sha256.toLowerCase();
          if (!HEX64_RE.test(refSha) || refSha !== diskInfo.sha256) {
            errors.push(`evidenceFiles.${label} SHA-256 mismatch for ${diskInfo.relPath}: expected ${refSha}, actual ${diskInfo.sha256}`);
          }
          if (signoffMap.has(diskInfo.relPath)) {
            errors.push(`Duplicate evidence file reference in manual-qa-signoff.json: ${diskInfo.relPath}`);
          }
          signoffMap.set(diskInfo.relPath, refSha);
          catFiles[diskInfo.relPath] = diskInfo.sha256;
        } catch (err) {
          errors.push(`evidenceFiles.${label} invalid file reference "${item.path}": ${err.message}`);
        }
      }
      return catFiles;
    };

    const preflightRefs = checkRefList(ev.preflightReports, 'preflightReports', 4);
    const diagRefs = checkRefList(ev.diagnosticsReports, 'diagnosticsReports', 2);
    const upgradeRefs = checkRefList(ev.upgradeReports, 'upgradeReports', 1);
    const uninstallRefs = checkRefList(ev.uninstallReports, 'uninstallReports', 1);
    const shotRefs = checkRefList(ev.screenshots, 'screenshots', 4);
    const soakRefs = {
      ...checkRefList(ev.win11SoakReport ? [ev.win11SoakReport] : [], 'win11SoakReport', 1),
      ...checkRefList(ev.win10SmokeReport ? [ev.win10SmokeReport] : [], 'win10SmokeReport', 1)
    };

    const compareCategory = (catRefs, gateValidated, gateName) => {
      const catKeys = Object.keys(catRefs).sort();
      const gateKeys = Object.keys(gateValidated || {}).sort();
      if (JSON.stringify(catKeys) !== JSON.stringify(gateKeys)) {
        errors.push(`evidenceFiles for ${gateName} (${catKeys.join(', ')}) does not match validated gate files (${gateKeys.join(', ')})`);
      }
    };
    compareCategory(preflightRefs, priorGates.cleanOsPreflight?.validatedFiles, 'cleanOsPreflight');
    compareCategory(diagRefs, priorGates.diagnosticsProvenance?.validatedFiles, 'diagnosticsProvenance');
    compareCategory(upgradeRefs, priorGates.upgradePreservation?.validatedFiles, 'upgradePreservation');
    compareCategory(uninstallRefs, priorGates.uninstallPreservation?.validatedFiles, 'uninstallPreservation');
    compareCategory(soakRefs, priorGates.multiProcessSoak?.validatedFiles, 'multiProcessSoak');
    compareCategory(shotRefs, priorGates.uxScreenshots?.validatedFiles, 'uxScreenshots');

    const unionGateFiles = new Map();
    for (const g of [
      priorGates.cleanOsPreflight,
      priorGates.diagnosticsProvenance,
      priorGates.upgradePreservation,
      priorGates.uninstallPreservation,
      priorGates.multiProcessSoak,
      priorGates.uxScreenshots
    ]) {
      for (const [k, v] of Object.entries(g?.validatedFiles || {})) {
        unionGateFiles.set(k, v);
      }
    }
    for (const [k, v] of unionGateFiles.entries()) {
      if (!signoffMap.has(k) || signoffMap.get(k) !== v) {
        errors.push(`Validated gate evidence file missing or mismatched in manual-qa-signoff.json: ${k}`);
      }
    }
    for (const k of signoffMap.keys()) {
      if (!unionGateFiles.has(k)) {
        errors.push(`Extra unvalidated file referenced in manual-qa-signoff.json: ${k}`);
      }
    }
  }

  let eosRiskAcceptedValid = false;
  if (signoff.electronEosRiskAcceptance !== undefined) {
    const risk = signoff.electronEosRiskAcceptance;
    if (!risk || typeof risk !== 'object') {
      errors.push('electronEosRiskAcceptance must be an object when present');
    } else if (risk.accepted === true) {
      const riskErrors = [];
      if (!risk.owner || typeof risk.owner !== 'string' || risk.owner !== signoff.signedBy) {
        riskErrors.push('electronEosRiskAcceptance.owner must match signedBy');
      }
      if (options.verifyReleaseGate && (!expectedOwner || risk.owner !== expectedOwner)) {
        riskErrors.push('electronEosRiskAcceptance.owner must match --authenticated-owner in release gate mode');
      } else if (expectedOwner && risk.owner !== expectedOwner) {
        riskErrors.push(`electronEosRiskAcceptance.owner (${risk.owner}) !== authenticatedOwner (${expectedOwner})`);
      }
      if (options.triggeringActor && risk.owner !== String(options.triggeringActor).trim()) {
        riskErrors.push(`electronEosRiskAcceptance.owner (${risk.owner}) !== triggeringActor (${options.triggeringActor})`);
      }
      const accAtMs = Date.parse(String(risk.acceptedAt || ''));
      const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
      if (!Number.isFinite(accAtMs) || accAtMs > Date.now() + 5 * 60 * 1000 || Date.now() - accAtMs > maxAgeMs) {
        riskErrors.push('electronEosRiskAcceptance.acceptedAt must be a valid ISO-8601 timestamp within the last 30 days');
      }
      if (typeof risk.reason !== 'string' || risk.reason.trim().length < 20) {
        riskErrors.push('electronEosRiskAcceptance.reason must be at least 20 non-whitespace characters');
      }
      if (risk.targetUpgradeTicket !== 'ARC-082') {
        riskErrors.push('electronEosRiskAcceptance.targetUpgradeTicket must equal "ARC-082"');
      }
      if (risk.acknowledgedEngineVersion !== electronSupport.installedVersion) {
        riskErrors.push(
          `electronEosRiskAcceptance.acknowledgedEngineVersion (${risk.acknowledgedEngineVersion}) !== installed Electron (${electronSupport.installedVersion})`
        );
      }
      const expectedEosDate = electronSupport.eosDate || '2025-06-23';
      if (risk.acknowledgedEosDate !== expectedEosDate) {
        riskErrors.push(
          `electronEosRiskAcceptance.acknowledgedEosDate (${risk.acknowledgedEosDate}) !== official EoS date (${expectedEosDate})`
        );
      }
      if (riskErrors.length > 0) {
        errors.push(...riskErrors);
      } else {
        eosRiskAcceptedValid = true;
      }
    }
  }

  return {
    status: errors.length === 0 ? 'PASS' : 'FAIL',
    errors,
    validatedFiles,
    details: { signedBy: signoff.signedBy, eosRiskAcceptedValid }
  };
}

function verifyQaBundle(evidenceDir, options = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const expectedVersion = options.expectedVersion || pkg.version;
  const expectedCommit = (options.expectedCommit || '').trim();
  const minSoakDurationSec = options.minSoakDurationSec ?? 7200;
  const minSmokeDurationSec = options.minSmokeDurationSec ?? 900;

  const dirExists = Boolean(evidenceDir && fs.existsSync(evidenceDir));
  const linkErrors = dirExists
    ? scanDirectoryForLinks(evidenceDir, options)
    : [`Evidence directory does not exist: ${evidenceDir}`];
  const electronSupport = resolveElectronSupportStatusSync(options);

  const ciArtifacts = validateCiArtifacts(evidenceDir, expectedVersion, expectedCommit, options);
  const artifactHashes = ciArtifacts.details.artifactHashes || {};
  const artifactSizes = ciArtifacts.details.artifactSizes || {};
  const cleanOsPreflight = validatePreflightReports(
    evidenceDir,
    expectedVersion,
    artifactHashes,
    artifactSizes,
    options
  );
  const selectedWin11Build = cleanOsPreflight.details.selectedWin11Build || null;

  const diagnosticsProvenance = validateDiagnosticsReports(
    evidenceDir,
    expectedVersion,
    expectedCommit,
    selectedWin11Build,
    options
  );
  const upgradePreservation = validateDiffReports(evidenceDir, 'upgrade', options);
  const uninstallPreservation = validateDiffReports(evidenceDir, 'uninstall', options);
  const multiProcessSoak = validateSoakReport(
    evidenceDir,
    minSoakDurationSec,
    minSmokeDurationSec,
    selectedWin11Build,
    options
  );
  const uxScreenshots = validateScreenshots(evidenceDir, options);

  const priorGates = {
    ciArtifacts,
    cleanOsPreflight,
    diagnosticsProvenance,
    upgradePreservation,
    uninstallPreservation,
    multiProcessSoak,
    uxScreenshots
  };
  const manualQaSignoff = validateManualQaSignoff(
    evidenceDir,
    expectedVersion,
    expectedCommit,
    priorGates,
    electronSupport,
    options
  );

  const gates = { ...priorGates, manualQaSignoff };
  const statuses = Object.values(gates).map((g) => g.status);
  let overallVerdict = 'PASS';
  if (linkErrors.length > 0 || statuses.includes('FAIL')) {
    overallVerdict = 'FAIL';
  } else if (statuses.includes('NOT_RUN')) {
    overallVerdict = 'INCOMPLETE';
  }

  const electronSupportStatus = electronSupport.status;
  const eosRiskAcceptedValid = manualQaSignoff.details?.eosRiskAcceptedValid === true;
  const publicDistributionAllowed =
    overallVerdict === 'PASS' &&
    (electronSupportStatus === 'SUPPORTED' ||
      (electronSupportStatus === 'END_OF_SUPPORT' && eosRiskAcceptedValid));

  const blockingErrors = [
    ...linkErrors,
    ...Object.entries(gates).flatMap(([name, g]) => g.errors.map((e) => `[${name}] ${e}`))
  ];

  const releaseDecision = overallVerdict === 'PASS' ? 'RELEASE_READY' : 'HOLD_RELEASE';

  return {
    timestamp: new Date().toISOString(),
    evidenceDir,
    artifactsDir: options.artifactsDir || null,
    expectedVersion,
    expectedCommit: expectedCommit || 'unspecified',
    overallVerdict,
    verdict: releaseDecision,
    releaseDecision,
    electronVersion: electronSupport.installedVersion,
    electronSupportStatus,
    electronSupportDetails: electronSupport,
    publicDistributionAllowed,
    gates,
    blockingErrors,
    blockingReasons: blockingErrors,
    missingGates: Object.entries(gates)
      .filter(([, g]) => g.status === 'NOT_RUN')
      .map(([name]) => name)
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : '';
  };
  const dirArg = getArg('--dir');
  const artifactsDir = getArg('--artifacts-dir') || undefined;
  const expectedVersion = getArg('--expected-version') || undefined;
  const expectedCommit = getArg('--expected-commit') || process.env.BUILD_COMMIT || process.env.GITHUB_SHA || '';
  const authenticatedOwner = getArg('--authenticated-owner') || undefined;
  const actor = getArg('--actor') || undefined;
  const triggeringActor = getArg('--triggering-actor') || undefined;
  const outPath = getArg('--out');
  const verifyReleaseGate = args.includes('--verify-release-gate');

  const evidenceDir = dirArg ? path.resolve(dirArg) : path.join(REPO_ROOT, 'dist', 'qa-evidence');
  if (verifyReleaseGate) {
    if (!expectedVersion || !HEX40_RE.test(String(expectedCommit).toLowerCase()) || !artifactsDir || !authenticatedOwner) {
      console.error(
        'Release gate mode (--verify-release-gate) requires --expected-version, 40-char --expected-commit, --artifacts-dir, and --authenticated-owner.'
      );
      process.exit(1);
    }
  }

  const report = verifyQaBundle(evidenceDir, {
    artifactsDir,
    expectedVersion,
    expectedCommit,
    authenticatedOwner,
    actor,
    triggeringActor,
    verifyReleaseGate
  });

  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  console.log(JSON.stringify(report, null, 2));
  if (report.overallVerdict !== 'PASS' || (verifyReleaseGate && !report.publicDistributionAllowed)) {
    process.exit(1);
  }
}

module.exports = {
  verifyQaBundle,
  validateWindowsQaBundle: verifyQaBundle,
  validateCiArtifacts,
  validatePreflightReports,
  validateDiagnosticsReports,
  validateDiffReports,
  validateSoakReport,
  validateScreenshots,
  validateManualQaSignoff
};
