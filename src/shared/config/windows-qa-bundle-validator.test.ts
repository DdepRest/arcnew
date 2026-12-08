import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { verifyQaBundle } = require('../../../scripts/verify-windows-qa-bundle.cjs');
const { getInstalledElectronVersion } = require('../../../scripts/verify-windows-qa-helpers.cjs');
const { compareQaSnapshots, CRITICAL_PRESERVED_ASSETS } = require('../../../scripts/compare-qa-snapshots.cjs');
const { REQUIRED_SOAK_SCENARIOS } = require('../../../scripts/soak-report-analyzer.cjs');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INSTALLED_ELECTRON_VERSION: string = getInstalledElectronVersion(REPO_ROOT);

const NSIS_SHA = 'a'.repeat(64);
const PORTABLE_SHA = 'b'.repeat(64);
const NSIS_SIZE = 185_000_000;
const PORTABLE_SIZE = 182_000_000;
const MAIN_EXE_SIZE = 168_000_000;
const TEST_COMMIT = '662c67379686d2433c7463e2fc89331acdba30e0';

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

function makeSnapshotPayload(mode: 'snapshot-before' | 'snapshot-after') {
  const userDataSnapshot = (CRITICAL_PRESERVED_ASSETS as string[]).map((relPath) => {
    const isDir = !relPath.includes('.');
    if (isDir) {
      return {
        path: relPath,
        exists: true,
        type: 'directory',
        fileCount: 3,
        sizeBytes: 12_288
      };
    }
    return {
      path: relPath,
      exists: true,
      type: 'file',
      sizeBytes: 4096,
      sha256: 'e'.repeat(64)
    };
  });
  return {
    capturedAt: new Date().toISOString(),
    mode,
    userDataExists: true,
    userDataSnapshot
  };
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

  const writeEvidence = (rel: string, content: string | Buffer, trackHash = true) => {
    const normalizedRel = rel.replace(/\\/g, '/');
    const full = path.join(root, normalizedRel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    fs.writeFileSync(full, buf);
    if (trackHash) {
      hashes[normalizedRel] = sha256Buf(buf);
    }
  };

  // Gate 1: Actual verify-win-artifacts.ps1 & generate-sbom.cjs outputs
  writeEvidence(
    'SHA256SUMS.txt',
    [`${NSIS_SHA}  ARC-Setup-1.0.12-x64.exe`, `${PORTABLE_SHA}  ARC-Portable-1.0.12-x64.exe`].join('\n') + '\n'
  );
  writeEvidence(
    'ARTIFACT_VERIFICATION.json',
    JSON.stringify({
      version: '1.0.12',
      commit: TEST_COMMIT,
      productName: 'A.R.C.',
      overallSigningStatus: 'UNSIGNED',
      requireSigned: false,
      artifacts: {
        nsis: {
          file: 'ARC-Setup-1.0.12-x64.exe',
          sha256: NSIS_SHA,
          size: NSIS_SIZE,
          machine: '0x8664',
          versionInfo: { ProductName: 'A.R.C.', ProductVersion: '1.0.12' },
          signature: { Status: 'NotSigned', IsTrustedSigned: false, Classification: 'UNSIGNED' }
        },
        portable: {
          file: 'ARC-Portable-1.0.12-x64.exe',
          sha256: PORTABLE_SHA,
          size: PORTABLE_SIZE,
          machine: '0x8664',
          versionInfo: { ProductName: 'A.R.C.', ProductVersion: '1.0.12' },
          signature: { Status: 'NotSigned', IsTrustedSigned: false, Classification: 'UNSIGNED' }
        },
        mainExe: {
          file: 'win-unpacked/A.R.C.exe',
          size: MAIN_EXE_SIZE,
          machine: '0x8664',
          versionInfo: { ProductName: 'A.R.C.', ProductVersion: '1.0.12' },
          signature: { Status: 'NotSigned', IsTrustedSigned: false, Classification: 'UNSIGNED' }
        }
      }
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
      components: [{ name: 'electron', version: INSTALLED_ELECTRON_VERSION }]
    })
  );

  // Gate 2: 4 Clean-OS Preflight Reports in preflight/ matching scripts/windows-qa-preflight.ps1
  const makePreflight = (osCaption: string, build: string, targetType: 'NSIS' | 'Portable') =>
    JSON.stringify({
      capturedAt: new Date().toISOString(),
      mode: 'preflight',
      targetType,
      os: {
        caption: osCaption,
        version: `10.0.${build}`,
        build,
        arch: '64-bit'
      },
      hardware: {
        cpu: 'AMD Ryzen 7 5800X 8-Core Processor',
        logicalCores: 16,
        totalRamGb: 31.93,
        gpu: 'NVIDIA GeForce RTX 3060'
      },
      environment: {
        isAdministrator: false,
        hasSpacesInProfile: true,
        hasNonAsciiProfile: true,
        pythonInstalled: false,
        ffmpegInstalled: false
      },
      artifact: {
        file: targetType === 'NSIS' ? 'ARC-Setup-1.0.12-x64.exe' : 'ARC-Portable-1.0.12-x64.exe',
        targetType,
        sizeBytes: targetType === 'NSIS' ? NSIS_SIZE : PORTABLE_SIZE,
        sha256: targetType === 'NSIS' ? NSIS_SHA : PORTABLE_SHA,
        authenticode: 'NotSigned',
        signerSubject: ''
      },
      userDataExists: false,
      userDataSnapshot: []
    });

  writeEvidence(
    'preflight/qa-preflight-nsis-20261208-100001.json',
    makePreflight('Microsoft Windows 10 Pro', '19045', 'NSIS')
  );
  writeEvidence(
    'preflight/qa-preflight-portable-20261208-100002.json',
    makePreflight('Microsoft Windows 10 Pro', '19045', 'Portable')
  );
  writeEvidence(
    'preflight/qa-preflight-nsis-20261208-100003.json',
    makePreflight('Microsoft Windows 11 Pro', win11Build, 'NSIS')
  );
  writeEvidence(
    'preflight/qa-preflight-portable-20261208-100004.json',
    makePreflight('Microsoft Windows 11 Pro', win11Build, 'Portable')
  );

  // Gate 3: 2 Exported Diagnostics Reports in diagnostics/ matching DiagnosticsReport contract
  const makeDiag = (osRelease: string) =>
    JSON.stringify({
      timestamp: new Date().toISOString(),
      schemaVersion: 1,
      app: {
        version: '1.0.12',
        commit: TEST_COMMIT,
        commitSource: 'build-env',
        nodeVersion: '20.18.1',
        chromeVersion: '132.0.6834.83',
        electronVersion: INSTALLED_ELECTRON_VERSION,
        platform: 'win32',
        arch: 'x64'
      },
      system: {
        osRelease,
        cpuModel: 'AMD Ryzen 7 5800X',
        cpuCores: 16,
        totalMemoryMb: 32768,
        freeMemoryMb: 20480,
        uptimeSeconds: 3600,
        gpuControllers: [{ model: 'NVIDIA GeForce RTX 3060', vram: 12288 }]
      },
      metrics: {
        cpuLoadPercent: 4.2,
        ramUsedMb: 12288,
        ramTotalMb: 32768,
        gpuModel: 'NVIDIA GeForce RTX 3060',
        gpuTemperature: 44,
        vramUsedMb: null,
        vramTotalMb: 12288
      },
      storage: {
        dbStatus: {
          mode: 'NORMAL',
          engine: 'sqlite',
          storageStatus: 'PERSISTENT_SQLITE',
          readOnly: false,
          isSafeMode: false,
          schemaVersion: 8,
          capabilities: { persistent: true, transactional: true, fts: true },
          limitations: []
        },
        counts: { tasks: 4, sessions: 2, objectives: 1, memories: 10 },
        launcherIndex: { exists: true, totalItems: 42 },
        folderSizesBytes: { database: 65536, logs: 8192, models: 0, macros: 4096 }
      },
      providers: [],
      scheduler: { activeTimerCount: 0, cronCount: 0, macrosScheduleEntries: 0 },
      recentLogTail: []
    });

  writeEvidence('diagnostics/arc-diagnostics-win10.json', makeDiag('10.0.19045'));
  writeEvidence('diagnostics/arc-diagnostics-win11.json', makeDiag(`10.0.${win11Build}`));

  // Gate 4 & Gate 5: Real compareQaSnapshots() output in upgrade/ and uninstall/ subdirectories
  const beforeSnap = makeSnapshotPayload('snapshot-before');
  const afterSnap = makeSnapshotPayload('snapshot-after');
  const upgradeDiff = compareQaSnapshots(beforeSnap, afterSnap, { scenario: 'upgrade' });
  const uninstallDiff = compareQaSnapshots(beforeSnap, afterSnap, { scenario: 'uninstall' });

  // Also place raw before/after snapshots in upgrade/ to verify recursive discovery ignores auxiliary files
  writeEvidence('upgrade/qa-snapshot-before-20261208-110000.json', JSON.stringify(beforeSnap), false);
  writeEvidence('upgrade/qa-snapshot-after-20261208-110500.json', JSON.stringify(afterSnap), false);
  writeEvidence('upgrade/qa-diff-upgrade-20261208-110600.json', JSON.stringify(upgradeDiff));
  writeEvidence('uninstall/qa-diff-uninstall-20261208-111500.json', JSON.stringify(uninstallDiff));

  // Gate 6: Real soak-report-analyzer.cjs schema inside nested soak/run-*/ directories
  const makeSoakAnalysis = (osCaption: string, osBuild: string, durationSec: number) =>
    JSON.stringify({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      summary: {
        sampleCount: Math.floor(durationSec / 15),
        durationSec,
        hardwareBaseline: {
          osCaption,
          osBuild,
          cpuName: 'AMD Ryzen 7 5800X',
          logicalCores: 16,
          totalRamGb: 31.93,
          gpuName: 'NVIDIA GeForce RTX 3060',
          artifactSha256: NSIS_SHA
        },
        memoryMb: {
          peakTotalRssMb: 482.5,
          peakMainRssMb: 142.1,
          peakRendererGpuRssMb: 280.4,
          peakPythonTtsRssMb: 0,
          peakSttWorkerRssMb: 60.0,
          peakLocalLlmRssMb: 0,
          postWarmupSlopeMbPerHour: 4.12,
          postWarmupRSquared: 0.18
        },
        resources: {
          peakHandles: 940,
          peakWalKb: 512,
          idleCpuP95: 2.4,
          restartsTotal: 0,
          fatalErrors: 0,
          orphanCount: 0
        },
        latency: {
          dbWrite: { count: 120, p50Ms: 1.2, p95Ms: 3.4, maxMs: 7.1 },
          stt: { count: 40, p50Ms: 110, p95Ms: 210, maxMs: 320 },
          tts: { count: 40, p50Ms: 95, p95Ms: 180, maxMs: 260 }
        },
        scenarios: {
          completed: [...REQUIRED_SOAK_SCENARIOS].sort(),
          missing: []
        }
      }
    });

  writeEvidence(
    'soak/run-20261208-120000/soak-analysis.json',
    makeSoakAnalysis('Microsoft Windows 11 Pro', win11Build, 7260)
  );
  writeEvidence(
    'soak/run-20261208-143000/soak-analysis.json',
    makeSoakAnalysis('Microsoft Windows 10 Pro', '19045', 960)
  );

  // Gate 7: 4 UX Resolution/DPI Screenshots with valid PNG headers
  writeEvidence('screenshots/1920x1080_100.png', makeValidPngBuffer(1920, 1080));
  writeEvidence('screenshots/1366x768_100.png', makeValidPngBuffer(1366, 768));
  writeEvidence('screenshots/1366x768_125.png', makeValidPngBuffer(1366, 768));
  writeEvidence('screenshots/1280x720_100.png', makeValidPngBuffer(1280, 720));

  // Gate 8: Cryptographically bound manual-qa-signoff.json with relative paths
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
        {
          path: 'preflight/qa-preflight-nsis-20261208-100001.json',
          sha256: hashes['preflight/qa-preflight-nsis-20261208-100001.json']
        },
        {
          path: 'preflight/qa-preflight-portable-20261208-100002.json',
          sha256: hashes['preflight/qa-preflight-portable-20261208-100002.json']
        },
        {
          path: 'preflight/qa-preflight-nsis-20261208-100003.json',
          sha256: hashes['preflight/qa-preflight-nsis-20261208-100003.json']
        },
        {
          path: 'preflight/qa-preflight-portable-20261208-100004.json',
          sha256: hashes['preflight/qa-preflight-portable-20261208-100004.json']
        }
      ],
      diagnosticsReports: [
        { path: 'diagnostics/arc-diagnostics-win10.json', sha256: hashes['diagnostics/arc-diagnostics-win10.json'] },
        { path: 'diagnostics/arc-diagnostics-win11.json', sha256: hashes['diagnostics/arc-diagnostics-win11.json'] }
      ],
      win11SoakReport: {
        path: 'soak/run-20261208-120000/soak-analysis.json',
        sha256: hashes['soak/run-20261208-120000/soak-analysis.json']
      },
      win10SmokeReport: {
        path: 'soak/run-20261208-143000/soak-analysis.json',
        sha256: hashes['soak/run-20261208-143000/soak-analysis.json']
      },
      upgradeReports: [
        {
          path: 'upgrade/qa-diff-upgrade-20261208-110600.json',
          sha256: hashes['upgrade/qa-diff-upgrade-20261208-110600.json']
        }
      ],
      uninstallReports: [
        {
          path: 'uninstall/qa-diff-uninstall-20261208-111500.json',
          sha256: hashes['uninstall/qa-diff-uninstall-20261208-111500.json']
        }
      ],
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

describe('scripts/verify-windows-qa-bundle.cjs (Producer-Aligned 8-Gate Windows QA Validator)', () => {
  it('validates actual producer schemas across recursive directories (preflight/, diagnostics/, upgrade/, uninstall/, soak/run-*/) and blocks publicDistributionAllowed without EoS risk acceptance', () => {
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

    expect(result.gates.multiProcessSoak.details.win11SoakFile).toBe('soak/run-20261208-120000/soak-analysis.json');
    expect(result.gates.multiProcessSoak.details.win10SmokeFile).toBe('soak/run-20261208-143000/soak-analysis.json');
  });

  it('allows publicDistributionAllowed when all 8 gates pass and a valid owner-authenticated electronEosRiskAcceptance is present', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true, owner: 'DdepRest' });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      authenticatedOwner: 'DdepRest',
      actor: 'DdepRest',
      triggeringActor: 'DdepRest',
      verifyReleaseGate: true,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('PASS');
    expect(result.electronSupportStatus).toBe('END_OF_SUPPORT');
    expect(result.publicDistributionAllowed).toBe(true);
  });

  it('resolves electronSupportStatus=SUPPORTED and publicDistributionAllowed=true when installed Electron is in top-3 supported majors', () => {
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

  it('rejects full commit mismatches across ARTIFACT_VERIFICATION.json, DiagnosticsReport, and manual-qa-signoff.json', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true });

    // Mutate ARTIFACT_VERIFICATION.json commit to a short 12-char prefix
    const artVerPath = path.join(dir, 'ARTIFACT_VERIFICATION.json');
    const artVer = JSON.parse(fs.readFileSync(artVerPath, 'utf8'));
    artVer.commit = TEST_COMMIT.slice(0, 12);
    fs.writeFileSync(artVerPath, JSON.stringify(artVer));

    // Mutate DiagnosticsReport commit to a different 40-char SHA
    const diagPath = path.join(dir, 'diagnostics/arc-diagnostics-win11.json');
    const diag = JSON.parse(fs.readFileSync(diagPath, 'utf8'));
    diag.app.commit = '1'.repeat(40);
    fs.writeFileSync(diagPath, JSON.stringify(diag));

    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.gates.ciArtifacts.status).toBe('FAIL');
    expect(result.gates.diagnosticsProvenance.status).toBe('FAIL');
    expect(result.blockingErrors.some((e: string) => e.includes('ARTIFACT_VERIFICATION.json commit mismatch'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('app.commit'))).toBe(true);
  });

  it('rejects duplicate soak/preflight reports, missing reports, or corrupted DiagnosticsReport / compare-qa-snapshots output', () => {
    const dir = createCompleteValid8GateBundle();

    // Mutate Win11 Portable preflight to duplicate Win11+NSIS targetType and set isAdministrator=true
    const p11Port = path.join(dir, 'preflight/qa-preflight-portable-20261208-100004.json');
    const rep = JSON.parse(fs.readFileSync(p11Port, 'utf8'));
    rep.targetType = 'NSIS';
    rep.environment.isAdministrator = true;
    fs.writeFileSync(p11Port, JSON.stringify(rep));

    // Add an ambiguous duplicate Win11 soak report in another nested run-* folder
    const win11SoakPath = path.join(dir, 'soak/run-20261208-120000/soak-analysis.json');
    const dupSoakDir = path.join(dir, 'soak/run-20261208-160000');
    fs.mkdirSync(dupSoakDir, { recursive: true });
    fs.copyFileSync(win11SoakPath, path.join(dupSoakDir, 'soak-analysis.json'));

    // Remove Win10 smoke report
    fs.unlinkSync(path.join(dir, 'soak/run-20261208-143000/soak-analysis.json'));

    // Corrupt upgrade diff report to mark secrets.json as deleted
    const upgPath = path.join(dir, 'upgrade/qa-diff-upgrade-20261208-110600.json');
    const upg = JSON.parse(fs.readFileSync(upgPath, 'utf8'));
    const secretEntry = upg.assetDiffs.find((a: { path: string }) => a.path === 'secrets.json');
    secretEntry.status = 'deleted';
    secretEntry.after.exists = false;
    fs.writeFileSync(upgPath, JSON.stringify(upg));

    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.gates.cleanOsPreflight.status).toBe('FAIL');
    expect(result.gates.multiProcessSoak.status).toBe('FAIL');
    expect(result.gates.upgradePreservation.status).toBe('FAIL');
    expect(result.blockingErrors.some((e: string) => e.includes('duplicate preflight report for combination Win11+NSIS'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('isAdministrator must be false'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('Expected exactly 1 Windows 11 primary soak report (build 22631/26100), found 2'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('Expected exactly 1 Windows 10 multi-process smoke report (build 19045), found 0'))).toBe(true);
    expect(result.blockingErrors.some((e: string) => e.includes('secrets.json'))).toBe(true);
  });

  it('rejects non-owner workflow rerun authorization (triggering_actor !== repository_owner) and enforces it in .github/workflows/release.yml', () => {
    const dir = createCompleteValid8GateBundle({ includeEosRiskAcceptance: true, owner: 'DdepRest' });
    const result = verifyQaBundle(dir, {
      expectedVersion: '1.0.12',
      expectedCommit: TEST_COMMIT,
      authenticatedOwner: 'DdepRest',
      actor: 'DdepRest',
      triggeringActor: 'NonOwnerCollaborator',
      verifyReleaseGate: true,
      electronReleaseVersions: CURRENT_ELECTRON_FEED
    });

    expect(result.overallVerdict).toBe('FAIL');
    expect(result.gates.manualQaSignoff.status).toBe('FAIL');
    expect(result.publicDistributionAllowed).toBe(false);
    expect(result.blockingErrors.some((e: string) => e.includes('triggering_actor (NonOwnerCollaborator)'))).toBe(true);

    const releaseYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseYml).toContain('TRIGGERING_ACTOR: ${{ github.triggering_actor }}');
    expect(releaseYml).toContain('if [ "$ACTOR" != "$OWNER" ] || [ "$TRIGGERING_ACTOR" != "$OWNER" ]; then');
    expect(releaseYml).toContain('--triggering-actor "$TRIGGERING_ACTOR"');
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
