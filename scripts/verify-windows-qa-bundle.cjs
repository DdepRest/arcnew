#!/usr/bin/env node
/**
 * scripts/verify-windows-qa-bundle.cjs
 * Deterministic 8-Gate Windows Release QA Evidence Validator for A.R.C. (ARC-078).
 */
const fs = require('fs');
const path = require('path');
const {
  SUPPORTED_WINDOWS_BUILDS,
  readAndHashFileSafe,
  scanDirectoryForLinks,
  validateImageBufferMagic,
  resolveElectronSupportStatusSync
} = require('./verify-windows-qa-helpers.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const REQUIRED_SCREENSHOT_MODES = ['1920x1080_100', '1366x768_100', '1366x768_125', '1280x720_100'];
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
  const sourceDir = options.artifactsDir ? path.resolve(options.artifactsDir) : evidenceDir;

  const requiredMetaFiles = ['SHA256SUMS.txt', 'ARTIFACT_VERIFICATION.json', 'sbom-cyclonedx.json'];
  const loaded = {};
  for (const rel of requiredMetaFiles) {
    const dirToUse = fs.existsSync(path.join(evidenceDir, rel)) ? evidenceDir : sourceDir;
    if (!fs.existsSync(path.join(dirToUse, rel))) {
      return { status: 'NOT_RUN', errors: [`Missing ${rel}`], validatedFiles, details: { artifactHashes } };
    }
    try {
      const info = readAndHashFileSafe(dirToUse, rel, options);
      loaded[rel] = info;
      if (dirToUse === evidenceDir) validatedFiles[info.relPath] = info.sha256;
    } catch (err) {
      errors.push(`${rel}: ${err.message}`);
    }
  }
  if (errors.length > 0) return { status: 'FAIL', errors, validatedFiles, details: { artifactHashes } };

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
    if (!matchesExpectedCommit(ver.commit, expectedCommit, Boolean(expectedCommit && HEX40_RE.test(expectedCommit)))) {
      errors.push(`ARTIFACT_VERIFICATION.json commit mismatch: expected ${expectedCommit || '40-char SHA'}, got ${ver.commit}`);
    }
    const items = Array.isArray(ver.artifacts) ? ver.artifacts : [];
    for (const binName of [nsisName, portableName]) {
      const entry = items.find((a) => a.file === binName);
      if (!entry) {
        errors.push(`ARTIFACT_VERIFICATION.json missing artifact record for ${binName}`);
      } else {
        if (typeof entry.sizeBytes !== 'number' || entry.sizeBytes < 50_000_000) {
          errors.push(`Artifact ${binName} sizeBytes (${entry.sizeBytes}) is below 50 MB sanity floor`);
        }
        const entrySha = String(entry.sha256 || '').toLowerCase();
        if (!HEX64_RE.test(entrySha) || (sums.has(binName) && entrySha !== sums.get(binName))) {
          errors.push(`Checksum mismatch between SHA256SUMS.txt and ARTIFACT_VERIFICATION.json for ${binName}`);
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
    if (expectedCommit && !matchesExpectedCommit(buildCommit, expectedCommit, HEX40_RE.test(expectedCommit))) {
      errors.push(`SBOM arc:buildCommit (${buildCommit}) does not match expected commit (${expectedCommit})`);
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
    details: { artifactHashes }
  };
}

function validatePreflightReports(evidenceDir, expectedVersion, artifactHashes, options = {}) {
  const files = fs.existsSync(evidenceDir)
    ? fs.readdirSync(evidenceDir).filter((f) => f.startsWith('preflight-') && f.endsWith('.json')).sort()
    : [];
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: ['No preflight-*.json reports found'], validatedFiles: {}, details: {} };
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

      if (rep.verdict !== 'PASS') {
        errors.push(`${file}: preflight verdict is ${rep.verdict} (blockingIssues: ${(rep.blockingIssues || []).join('; ')})`);
      }
      if (rep.environment?.isAdministrator !== false) {
        errors.push(`${file}: must be executed as a standard non-elevated user (isAdministrator must be false)`);
      }

      const buildNum = String(rep.os?.buildNumber || '').trim();
      const caption = String(rep.os?.caption || '');
      const buildSpec = SUPPORTED_WINDOWS_BUILDS[buildNum];
      if (!buildSpec) {
        errors.push(`${file}: unsupported Windows buildNumber "${buildNum}" (allowed: 19045, 22631, 26100)`);
      } else if (!buildSpec.captionPattern.test(caption)) {
        errors.push(`${file}: OS caption "${caption}" does not match buildNumber "${buildNum}" (${buildSpec.family})`);
      }

      const targetType = rep.targetType === 'NSIS' || rep.targetType === 'Portable' ? rep.targetType : null;
      if (!targetType) {
        errors.push(`${file}: invalid targetType "${rep.targetType}" (must be NSIS or Portable)`);
      }
      if (buildSpec && targetType) {
        const comboKey = `${buildSpec.family}+${targetType}`;
        if (seenCombos.has(comboKey)) {
          errors.push(`${file}: duplicate preflight report for combination ${comboKey}`);
        }
        seenCombos.add(comboKey);
        if (buildSpec.family === 'Win11') win11Builds.add(buildNum);
      }

      if (rep.smartScreen?.zoneIdentifierPresent !== true) {
        errors.push(`${file}: SmartScreen MOTW Zone.Identifier was not verified on downloaded installer`);
      }
      if (rep.smartScreen?.publisherStatus !== 'Unsigned / Unknown Publisher' || rep.smartScreen?.authenticodeStatus === 'Valid') {
        errors.push(`${file}: unsigned release must record publisherStatus="Unsigned / Unknown Publisher" and non-Valid Authenticode`);
      }
      if (!rep.webview2?.installed) errors.push(`${file}: WebView2 Runtime not installed`);
      if (!rep.vcRedistX64?.installed) errors.push(`${file}: VC++ 2015-2022 x64 Redistributable not installed`);
      if (!rep.microphonePermission?.win32AppsAllowed) errors.push(`${file}: Windows microphone privacy toggle blocks desktop apps`);
      if ((rep.gpuSummary?.adapterCount || 0) < 1) errors.push(`${file}: no GPU adapter reported`);

      const fw = rep.firewallAndLoopback;
      if (!fw?.sileroLoopback127_5002 || fw.sileroLoopback127_5002.unexpectedForeignListener === true) {
        errors.push(`${file}: invalid or conflicted loopback probe on 127.0.0.1:5002`);
      }
      if (!fw?.ollamaLoopback127_11434 || fw.ollamaLoopback127_11434.unexpectedForeignListener === true) {
        errors.push(`${file}: invalid or conflicted loopback probe on 127.0.0.1:11434`);
      }

      const artFile = rep.artifact?.file ? path.basename(String(rep.artifact.file)) : '';
      const artSha = String(rep.artifact?.sha256 || '').toLowerCase();
      const expectedBin = targetType === 'NSIS' ? nsisName : targetType === 'Portable' ? portableName : '';
      if (!artFile || artFile !== expectedBin) {
        errors.push(`${file}: artifact.file (${artFile || 'missing'}) must equal ${expectedBin}`);
      }
      if (!HEX64_RE.test(artSha)) {
        errors.push(`${file}: artifact.sha256 is missing or invalid`);
      } else if (expectedBin && artifactHashes[expectedBin] && artSha !== artifactHashes[expectedBin]) {
        errors.push(`${file}: artifact.sha256 (${artSha}) does not match expected binary checksum (${artifactHashes[expectedBin]})`);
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
  const files = fs.existsSync(evidenceDir)
    ? fs.readdirSync(evidenceDir).filter((f) => f.startsWith('diagnostics-') && f.endsWith('.json')).sort()
    : [];
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: ['No diagnostics-*.json reports found'], validatedFiles: {}, details: {} };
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
        errors.push(`${file}: app.version (${diag.app?.version}) !== expected ${expectedVersion}`);
      }
      if (diag.app?.platform !== 'win32' || diag.app?.arch !== 'x64') {
        errors.push(`${file}: diagnostics must come from win32/x64 runtime (got ${diag.app?.platform}/${diag.app?.arch})`);
      }
      if (!matchesExpectedCommit(diag.app?.commit, expectedCommit, true)) {
        errors.push(`${file}: app.commit (${diag.app?.commit}) must be exact 40-char SHA matching ${expectedCommit || 'build commit'}`);
      }
      if (diag.database?.integrityOk !== true) errors.push(`${file}: database.integrityOk is not true`);
      if (diag.runtime?.rendererReady !== true) errors.push(`${file}: runtime.rendererReady is not true`);
      if (diag.runtime?.reactor3dLive !== true) errors.push(`${file}: runtime.reactor3dLive is not true`);

      const osRelease = String(diag.system?.osRelease || '').trim();
      if (osRelease === '10.0.19045') {
        win10Count++;
      } else if (osRelease === '10.0.22631' || osRelease === '10.0.26100') {
        win11Count++;
        const diagBuild = osRelease.split('.')[2];
        if (selectedWin11Build && diagBuild !== selectedWin11Build) {
          errors.push(`${file}: Win11 diagnostics build (${diagBuild}) does not match preflight Win11 build (${selectedWin11Build})`);
        }
      } else {
        errors.push(`${file}: unsupported system.osRelease "${osRelease}" (must be 10.0.19045, 10.0.22631, or 10.0.26100)`);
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

function validateDiffReports(evidenceDir, expectedMode, options = {}) {
  const prefix = `qa-diff-${expectedMode}-`;
  const files = fs.existsSync(evidenceDir)
    ? fs.readdirSync(evidenceDir).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort()
    : [];
  if (files.length === 0) {
    return { status: 'NOT_RUN', errors: [`No ${prefix}*.json report found`], validatedFiles: {}, details: {} };
  }

  const errors = [];
  const validatedFiles = {};
  if (files.length !== 1) {
    errors.push(`Expected exactly 1 ${prefix}*.json report, found ${files.length}`);
  }

  for (const file of files) {
    try {
      const { relPath, sha256, parsed: diff } = readJsonEvidence(evidenceDir, file, options);
      validatedFiles[relPath] = sha256;
      if (diff.mode !== expectedMode) errors.push(`${file}: mode mismatch (${diff.mode} !== ${expectedMode})`);
      if (diff.verdict !== 'PASS') errors.push(`${file}: verdict is ${diff.verdict}`);
      if ((diff.criticalMismatches?.length || 0) > 0) {
        errors.push(`${file}: criticalMismatches present: ${diff.criticalMismatches.join('; ')}`);
      }
      if ((diff.summary?.preservedDatabaseFiles || 0) < 1) {
        errors.push(`${file}: preservedDatabaseFiles < 1`);
      }
      if (diff.summary?.preservedSecretVault !== true) {
        errors.push(`${file}: secrets.json was not preserved`);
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
  const files = fs.existsSync(evidenceDir)
    ? fs.readdirSync(evidenceDir).filter((f) => f.startsWith('soak-analysis') && f.endsWith('.json')).sort()
    : [];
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

      const osBuild = String(soak.osBuild || (soak.osRelease ? String(soak.osRelease).split('.')[2] : '') || '').trim();
      if (osBuild === '22631' || osBuild === '26100') {
        win11Candidates.push({ file, soak, osBuild });
      } else if (osBuild === '19045') {
        win10Candidates.push({ file, soak, osBuild });
      } else {
        errors.push(`${file}: unsupported or missing soak osBuild "${osBuild}" (expected 19045, 22631, or 26100)`);
      }
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  const checkCandidate = (cand, minSec, label) => {
    const { file, soak } = cand;
    if (soak.verdict !== 'PASS') errors.push(`${file} (${label}): verdict is ${soak.verdict}`);
    if (typeof soak.durationSec !== 'number' || soak.durationSec < minSec) {
      errors.push(`${file} (${label}): durationSec (${soak.durationSec}) < required ${minSec}s`);
    }
    if ((soak.orphanCount || 0) > 0) errors.push(`${file} (${label}): orphanCount (${soak.orphanCount}) > 0`);
    if ((soak.fatalErrors || 0) > 0) errors.push(`${file} (${label}): fatalErrors (${soak.fatalErrors}) > 0`);
    const completed = soak.subsystems?.completed;
    const missing = soak.subsystems?.missing;
    if (!Array.isArray(completed) || completed.length === 0) {
      errors.push(`${file} (${label}): subsystems.completed must be a non-empty array`);
    }
    if (!Array.isArray(missing) || missing.length > 0) {
      errors.push(`${file} (${label}): subsystems.missing must be an empty array`);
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
  const allFiles = fs.readdirSync(shotsDir).sort();
  const matchedFiles = new Set();

  for (const mode of REQUIRED_SCREENSHOT_MODES) {
    const matches = allFiles.filter((f) => f.startsWith(mode) && /\.(png|jpg|jpeg|webp)$/i.test(f));
    if (matches.length === 0) {
      errors.push(`Missing screenshot for resolution/DPI mode: ${mode}`);
    } else if (matches.length > 1) {
      errors.push(`Ambiguous duplicate screenshots for mode ${mode}: ${matches.join(', ')}`);
    } else {
      const rel = `screenshots/${matches[0]}`;
      matchedFiles.add(matches[0]);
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

  for (const f of allFiles) {
    if (!matchedFiles.has(f)) {
      errors.push(`Unreferenced or extra file in screenshots/: screenshots/${f}`);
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
  const signoffPath = path.join(evidenceDir, 'manual-qa-signoff.json');
  if (!fs.existsSync(signoffPath)) {
    return {
      status: 'NOT_RUN',
      errors: ['Missing manual-qa-signoff.json'],
      validatedFiles: {},
      details: { eosRiskAcceptedValid: false }
    };
  }

  const errors = [];
  const validatedFiles = {};
  let signoff;
  try {
    const info = readJsonEvidence(evidenceDir, 'manual-qa-signoff.json', options);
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
  if (!signoff.signedBy || typeof signoff.signedBy !== 'string' || signoff.signedBy.trim().length < 2) {
    errors.push('manual-qa-signoff.json missing valid signedBy identifier');
  } else if (options.authenticatedOwner && signoff.signedBy.trim() !== options.authenticatedOwner) {
    errors.push(`manual-qa-signoff.json signedBy (${signoff.signedBy}) does not match authenticated repository owner (${options.authenticatedOwner})`);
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

  // Validate cryptographic evidenceFiles map against gates 2-7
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

    // Union check across all evidence gates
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

  // Validate optional electronEosRiskAcceptance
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
      if (options.verifyReleaseGate && (!options.authenticatedOwner || risk.owner !== options.authenticatedOwner)) {
        riskErrors.push('electronEosRiskAcceptance.owner must match --authenticated-owner in release gate mode');
      } else if (options.authenticatedOwner && risk.owner !== options.authenticatedOwner) {
        riskErrors.push(`electronEosRiskAcceptance.owner (${risk.owner}) !== authenticatedOwner (${options.authenticatedOwner})`);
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
  const cleanOsPreflight = validatePreflightReports(evidenceDir, expectedVersion, artifactHashes, options);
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
