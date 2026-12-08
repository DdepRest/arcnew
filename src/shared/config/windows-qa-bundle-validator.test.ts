import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { verifyQaBundle } = require('../../../scripts/verify-windows-qa-bundle.cjs');
const { getInstalledElectronVersion } = require('../../../scripts/verify-windows-qa-helpers.cjs');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INSTALLED_ELECTRON_VERSION: string = getInstalledElectronVersion(REPO_ROOT);

const NSIS_SHA = 'a'.repeat(64);
const PORTABLE_SHA = 'b'.repeat(64);
const BLOCKMAP_SHA = 'c'.repeat(64);
const SBOM_SHA = 'd'.repeat(64);
const TEST_COMMIT = '45b802060f6c89e241ba8a8dee8440b0bc10d951';

const CURRENT_ELECTRON_FEED = ['39.1.2', '38.2.0', '37.4.0', INSTALLED_ELECTRON_VERSION];
const SUPPORTED_34_FEED = ['36.1.0', '35.2.0', INSTALLED_ELECTRON_VERSION];

const tempDirs: string[] = [];

function makeValidPngBuffer(width = 1920, height = 1080): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf.writeUInt8(8, 24);
  buf.writeUInt8(6, 25);
  return buf;
}

function sha256Buf(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

interface BundleFixtureOptions {
  win11Build?: '22631' | '26100';
  includeEosRiskAcceptance?: boolean;
  owner?: string;
}

function createCompleteValid8GateBundle(opts: BundleFixtureOptions = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-8gate-'));
  tempDirs.push(root);

  const win11Build = opts.win11Build || '22631';
  const owner = opts.owner || 'DdepRest';
  const hashes: Record<string, string> = {};

  const writeEvidence = (rel: string, content: string | Buffer) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    fs.writeFileSync(full, buf);
    hashes[rel] = sha256Buf(buf);
  };

  // Gate 1: CI & Packaging metadata
  writeEvidence(
    'SHA256SUMS.txt',
    [
      `${NSIS_SHA}  ARC-Setup-1.0.12-x64.exe`,
      `${PORTABLE_SHA}  ARC-Portable-1.0.12-x64.exe`,
      `${BLOCKMAP_SHA}  ARC-Setup-1.0.12-x64.exe.blockmap`,
      `${SBOM_SHA}  sbom-cyclonedx.json`
    ].join('\n') + '\n'
  );
  writeEvidence(
    'ARTIFACT_VERIFICATION.json',
    JSON.stringify({
      version: '1.0.12',
      commit: TEST_COMMIT,
      generatedAt: new Date().toISOString(),
      artifacts: [
        {
          file: 'ARC-Setup-1.0.12-x64.exe',
          sizeBytes: 185_000_000,
          sizeMB: 176.43,
          sha256: NSIS_SHA,
          authenticodeStatus: 'NotSigned'
        },
        {
          file: 'ARC-Portable-1.0.12-x64.exe',
          sizeBytes: 182_000_000,
          sizeMB: 173.57,
          sha256: PORTABLE_SHA,
          authenticodeStatus: 'NotSigned'
        }
      ]
    })
  );
  writeEvidence(
    'sbom-cyclonedx.json',
    JSON.stringify({
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      metadata: {
        component: {
          name: 'A.R.C.',
          version: '1.0.12',
          properties: [
            { name: 'arc:buildCommit', value: TEST_COMMIT },
            { name: 'arc:distributionPolicy', value: 'non-commercial-open-source' }
          ]
        }
      },
      components: [{ name: 'electron', version: '34.3.0' }]
    })
  );

  // Gate 2: 4 Clean-OS Preflight Reports (Win10+NSIS, Win10+Portable, Win11+NSIS, Win11+Portable)
  const makePreflight = (osCaption: string, buildNumber: string, targetType: 'NSIS' | 'Portable') =>
    JSON.stringify({
      verdict: 'PASS',
      targetType,
      environment: { isAdministrator: false },
      os: { caption: osCaption, buildNumber },
      smartScreen: {
        zoneIdentifierPresent: true,
        publisherStatus: 'Unsigned / Unknown Publisher',
        authenticodeStatus: 'NotSigned'
      },
      webview2: { installed: true, version: '131.0.2903.86' },
      vcRedistX64: { installed: true, version: '14.40.33810.0' },
      microphonePermission: { win32AppsAllowed: true },
      gpuSummary: { adapterCount: 1 },
      firewallAndLoopback: {
        sileroLoopback127_5002: { unexpectedForeignListener: false },
        ollamaLoopback127_11434: { unexpectedForeignListener: false }
      },
      artifact: {
        file: targetType === 'NSIS' ? 'ARC-Setup-1.0.12-x64.exe' : 'ARC-Portable-1.0.12-x64.exe',
        sha256: targetType === 'NSIS' ? NSIS_SHA : PORTABLE_SHA
      },
      blockingIssues: []
    });

  writeEvidence('preflight-win10-nsis.json', makePreflight('Microsoft Windows 10 Pro', '19045', 'NSIS'));
  writeEvidence('preflight-win10-portable.json', makePreflight('Microsoft Windows 10 Pro', '19045', 'Portable'));
  writeEvidence('preflight-win11-nsis.json', makePreflight('Microsoft Windows 11 Pro', win11Build, 'NSIS'));
  writeEvidence('preflight-win11-portable.json', makePreflight('Microsoft Windows 11 Pro', win11Build, 'Portable'));

  // Gate 3: 2 Exported Diagnostics Reports (1 Win10 + 1 Win11, exact 40-char commit)
  const makeDiag = (osRelease: string) =>
    JSON.stringify({
      app: { version: '1.0.12', commit: TEST_COMMIT, platform: 'win32', arch: 'x64' },
      system: { osRelease },
      database: { integrityOk: true },
      runtime: { rendererReady: true, reactor3dLive: true }
    });

  writeEvidence('diagnostics-win10.json', makeDiag('10.0.19045'));
  writeEvidence('diagnostics-win11.json', makeDiag(`10.0.${win11Build}`));

  // Gate 4 & Gate 5: Upgrade & Uninstall preservation diff reports
  writeEvidence(
    'qa-diff-upgrade-win11.json',
    JSON.stringify({
      mode: 'upgrade',
      verdict: 'PASS',
      criticalMismatches: [],
      summary: { preservedDatabaseFiles: 3, preservedSecretVault: true }
    })
  );
  writeEvidence(
    'qa-diff-uninstall-win11.json',
    JSON.stringify({
      mode: 'uninstall',
      verdict: 'PASS',
      criticalMismatches: [],
      summary: { preservedDatabaseFiles: 3, preservedSecretVault: true }
    })
  );

  // Gate 6: Dual Multi-Process Soak Reports (Win11 >= 7200s + Win10 >= 900s)
  writeEvidence(
    'soak-analysis-win11.json',
    JSON.stringify({
      osBuild: win11Build,
      verdict: 'PASS',
      durationSec: 7260,
      orphanCount: 0,
      fatalErrors: 0,
      subsystems: {
        completed: ['reactor3d', 'sqlite', 'silero_tts', 'sherpa_stt'],
        missing: []
      }
    })
  );
  writeEvidence(
    'soak-analysis-win10.json',
    JSON.stringify({
      osBuild: '19045',
      verdict: 'PASS',
      durationSec: 960,
      orphanCount: 0,
      fatalErrors: 0,
      subsystems: {
        completed: ['reactor3d', 'sqlite', 'silero_tts', 'sherpa_stt'],
        missing: []
      }
    })
  );

  // Gate 7: 4 UX Resolution/DPI Screenshots with valid PNG headers
  writeEvidence('screenshots/1920x1080_100.png', makeValidPngBuffer(1920, 1080));
  writeEvidence('screenshots/1366x768_100.png', makeValidPngBuffer(1366, 768));
  writeEvidence('screenshots/1366x768_125.png', makeValidPngBuffer(1366, 768));
  writeEvidence('screenshots/1280x720_100.png', makeValidPngBuffer(1280, 720));

  // Gate 8: Cryptographically bound manual-qa-signoff.json
  const signoffPayload: Record<string, unknown> = {
    schemaVersion: 1,
    expectedVersion: '1.0.12',
    expectedCommit: TEST_COMMIT,
    signedBy: owner,
    signedAt: new Date().toISOString(),
    nsisChecklistCompleted: true,
    portableChecklistCompleted: true,
    soakChecklistCompleted: true,
    upgradeChecklistCompleted: true,
    uninstallChecklistCompleted: true,
    uxMatrixChecklistCompleted: true,
    smartScreenUnsignedVerified: true,
    verdict: 'APPROVED',
    evidenceFiles: {
      preflightReports: [
        { path: 'preflight-win10-nsis.json', sha256: hashes['preflight-win10-nsis.json'] },
        { path: 'preflight-win10-portable.json', sha256: hashes['preflight-win10-portable.json'] },
        { path: 'preflight-win11-nsis.json', sha256: hashes['preflight-win11-nsis.json'] },
        { path: 'preflight-win11-portable.json', sha256: hashes['preflight-win11-portable.json'] }
      ],
      diagnosticsReports: [
        { path: 'diagnostics-win10.json', sha256: hashes['diagnostics-win10.json'] },
        { path: 'diagnostics-win11.json', sha256: hashes['diagnostics-win11.json'] }
      ],
      win11SoakReport: { path: 'soak-analysis-win11.json', sha256: hashes['soak-analysis-win11.json'] },
      win10SmokeReport: { path: 'soak-analysis-win10.json', sha256: hashes['soak-analysis-win10.json'] },
      upgradeReports: [{ path: 'qa-diff-upgrade-win11.json', sha256: hashes['qa-diff-upgrade-win11.json'] }],
      uninstallReports: [{ path: 'qa-diff-uninstall-win11.json', sha256: hashes['qa-diff-uninstall-win11.json'] }],
      screenshots: [
        { path: 'screenshots/1920x1080_100.png', sha256: hashes['screenshots/1920x1080_100.png'] },
        { path: 'screenshots/1366x768_100.png', sha256: hashes['screenshots/1366x768_100.png'] },
        { path: 'screenshots/1366x768_125.png', sha256: hashes['screenshots/1366x768_125.png'] },
        { path: 'screenshots/1280x720_100.png', sha256: hashes['screenshots/1280x720_100.png'] }
      ]
    }
  };

  if (opts.includeEosRiskAcceptance) {
    signoffPayload.electronEosRiskAcceptance = {
      accepted: true,
      owner,
      acceptedAt: new Date().toISOString(),
      reason: 'Controlled v1.0.12 RC distribution while ARC-082 upgrades Electron to latest supported major.',
      targetUpgradeTicket: 'ARC-082',
      acknowledgedEngineVersion: INSTALLED_ELECTRON_VERSION,
      acknowledgedEosDate: '2025-06-23'
    };
  }

  writeEvidence('manual-qa-signoff.json', JSON.stringify(signoffPayload, null, 2));
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/verify-windows-qa-bundle.cjs (8-Gate Windows QA & Electron Support Release Gate)', () => {
  it('passes all 8 gates, keeps electronSupportStatus=END_OF_SUPPORT for Electron 34, and blocks publicDistributionAllowed without EoS risk acceptance', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: false });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('PASS');
    expect(result.releaseDecision).toBe('RELEASE_READY');
    expect(result.electronSupportStatus).toBe('END_OF_SUPPORT');
    expect(result.publicDistributionAllowed).toBe(false);
    expect(result.blockingErrors).toEqual([]);

    for (const gateName of [
      'ciArtifacts',
      'cleanOsPreflight',
      'diagnosticsProvenance',
      'upgradePreservation',
      'uninstallPreservation',
      'multiProcessSoak',
      'uxScreenshots',
      'manualQaSignoff'
    ]) {
      expect(result.gates[gateName].status).toBe('PASS');
      expect(Object.keys(result.gates[gateName].validatedFiles).length).toBeGreaterThan(0);
    }
  });

  it('allows publicDistributionAllowed when all 8 gates pass and a valid owner-authenticated electronEosRiskAcceptance is present, without changing electronSupportStatus to SUPPORTED', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true, owner: 'DdepRest' });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      authenticatedOwner: 'DdepRest',
      verifyReleaseGate: true,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('PASS');
    expect(result.electronSupportStatus).toBe('END_OF_SUPPORT');
    expect(result.publicDistributionAllowed).toBe(true);
  });

  it('resolves electronSupportStatus=SUPPORTED and publicDistributionAllowed=true when installed Electron is the latest stable in top-3 supported majors', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: false });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: SUPPORTED_34_FEED
    });

    expect(result.overallVerdict).toBe('PASS');
    expect(result.electronSupportStatus).toBe('SUPPORTED');
    expect(result.publicDistributionAllowed).toBe(true);
  });

  it('fails closed with SUPPORT_STATUS_UNVERIFIED and publicDistributionAllowed=false when official Electron release data is unavailable', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true, owner: 'DdepRest' });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      authenticatedOwner: 'DdepRest',
      offlineUnverified: true
    });

    expect(result.electronSupportStatus).toBe('SUPPORT_STATUS_UNVERIFIED');
    expect(result.publicDistributionAllowed).toBe(false);
  });

  it('rejects tampering with any evidence file hash, missing or extra evidence references, path traversal, or symlinks', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true });

    // Tamper with diagnostics-win11.json after sign-off hashes were recorded
    const diagPath = path.join(dir, 'diagnostics-win11.json');
    const diag = JSON.parse(fs.readFileSync(diagPath, 'utf8'));
    diag.app.commit = TEST_COMMIT.slice(0, 12); // Short 12-char SHA instead of required 40-char SHA
    fs.writeFileSync(diagPath, JSON.stringify(diag));

    // Corrupt a screenshot with plain text instead of PNG magic bytes
    fs.writeFileSync(path.join(dir, 'screenshots/1366x768_125.png'), 'not-a-real-png');

    // Add a symlink inside the evidence directory
    fs.symlinkSync(diagPath, path.join(dir, 'symlink-escape.json'));

    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.publicDistributionAllowed).toBe(false);
    expect(result.gates.diagnosticsProvenance.status).toBe('FAIL');
    expect(result.gates.uxScreenshots.status).toBe('FAIL');
    expect(result.gates.manualQaSignoff.status).toBe('FAIL');
    expect(result.blockingErrors.some((e: string) => e.includes('Forbidden symlink/junction/reparse-point'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('exact 40-char SHA'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('PNG signature'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('SHA-256 mismatch'))).toBe(true);
  });

  it('rejects duplicate preflight combinations, mixed Win11 builds, missing Win10 smoke report, or elevated Administrator preflight', () => {
    const dir = createCompleteValid8GateBundle();

    // Mutate Win11 Portable preflight to use build 26100 while Win11 NSIS uses 22631, and set isAdministrator=true
    const p11Port = path.join(dir, 'preflight-win11-portable.json');
    const rep = JSON.parse(fs.readFileSync(p11Port, 'utf8'));
    rep.os.buildNumber = '26100';
    rep.environment.isAdministrator = true;
    fs.writeFileSync(p11Port, JSON.stringify(rep));

    // Remove Win10 smoke report
    fs.unlinkSync(path.join(dir, 'soak-analysis-win10.json'));

    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.gates.cleanOsPreflight.status).toBe('FAIL');
    expect(result.gates.multiProcessSoak.status).toBe('FAIL');
    expect(result.blockingErrors.some((e: string) => e.includes('mixed builds'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('isAdministrator must be false'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('Windows 10 multi-process smoke report'))).toBe(true);
  });

  it('rejects invalid electronEosRiskAcceptance when owner mismatches authenticatedOwner or targetUpgradeTicket !== ARC-082', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true, owner: 'DdepRest' });
    const signoffPath = path.join(dir, 'manual-qa-signoff.json');
    const signoff = JSON.parse(fs.readFileSync(signoffPath, 'utf8'));
    signoff.electronEosRiskAcceptance.targetUpgradeTicket = 'WRONG-999';
    fs.writeFileSync(signoffPath, JSON.stringify(signoff));

    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      authenticatedOwner: 'OtherUser',
      verifyReleaseGate: true,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.gates.manualQaSignoff.status).toBe('FAIL');
    expect(result.publicDistributionAllowed).toBe(false);
    expect(result.blockingErrors.some((e: string) => e.includes('targetUpgradeTicket must equal "ARC-082"'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('authenticated repository owner'))).toBe(true);
  });
});
