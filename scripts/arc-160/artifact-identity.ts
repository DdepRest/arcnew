import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160ArtifactIdentityReport,
  Arc160BundleManifest,
  Arc160ComparisonStatus
} from '../../src/shared/qa/qa-acceptance-control';

export const ACCEPTANCE_MODE_SIGNATURES = [
  'bootstrapAcceptanceMain',
  'startAcceptanceControlServer',
  'acceptance-config',
  'waitAtAcceptanceGate',
  'runUntrustedIpcProbes',
  'acceptance-active-target',
  '--arc-acceptance-mode',
  '/arc160/control'
] as const;

const SCAN_EXTS = new Set(['.js', '.mjs', '.cjs', '.html', '.css']);

function sha256File(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function hashDirectoryFiles(dirPath: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!fs.existsSync(dirPath)) return result;
  const walk = (curr: string) => {
    const entries = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(dirPath, full).replace(/\\/g, '/');
        const digest = sha256File(full);
        if (digest) result[rel] = digest;
      }
    }
  };
  walk(dirPath);
  return result;
}

export function scanDirForAcceptanceSignatures(dirs: readonly string[]): string[] {
  const found = new Set<string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const walk = (curr: string) => {
      for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
        const full = path.join(curr, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          if (entry.name.endsWith('.map')) continue;
          if (!SCAN_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
          const content = fs.readFileSync(full, 'utf8');
          for (const sig of ACCEPTANCE_MODE_SIGNATURES) {
            if (content.includes(sig)) found.add(sig);
          }
        }
      }
    };
    walk(dir);
  }
  return [...found].sort();
}

export function createBundleManifest(params: {
  label: 'production-baseline' | 'qa-acceptance';
  outRoot: string;
  electronExePath?: string;
  asarPath?: string;
}): Arc160BundleManifest {
  const mainDir = path.join(params.outRoot, 'main');
  const preloadDir = path.join(params.outRoot, 'preload');
  const rendererDir = path.join(params.outRoot, 'renderer');
  const sigs = scanDirForAcceptanceSignatures([mainDir, preloadDir, rendererDir]);

  return {
    label: params.label,
    generatedAt: new Date().toISOString(),
    mainHashes: hashDirectoryFiles(mainDir),
    preloadHashes: hashDirectoryFiles(preloadDir),
    rendererHashes: hashDirectoryFiles(rendererDir),
    electronExeSha256: params.electronExePath ? sha256File(params.electronExePath) : null,
    asarSha256: params.asarPath ? sha256File(params.asarPath) : null,
    acceptanceSignaturesFound: sigs,
    instrumented: sigs.length > 0
  };
}

function mapsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length || aKeys.length === 0) return false;
  for (let i = 0; i < aKeys.length; i++) {
    if (aKeys[i] !== bKeys[i]) return false;
    if (a[aKeys[i]] !== b[bKeys[i]]) return false;
  }
  return true;
}

export function compareBundleManifests(params: {
  productionBaseline: Arc160BundleManifest;
  qaAcceptance: Arc160BundleManifest;
  supervisorOutsideAsar: boolean;
  supervisorBundlePath?: string;
}): Arc160ArtifactIdentityReport {
  const mainMatches = mapsEqual(params.productionBaseline.mainHashes, params.qaAcceptance.mainHashes);
  const preloadMatches = mapsEqual(params.productionBaseline.preloadHashes, params.qaAcceptance.preloadHashes);
  const rendererMatches = mapsEqual(params.productionBaseline.rendererHashes, params.qaAcceptance.rendererHashes);
  const compareHash = (a: string | null, b: string | null): Arc160ComparisonStatus => {
    if (!a || !b) return 'UNKNOWN';
    return a === b ? 'MATCH' : 'MISMATCH';
  };
  const electronExeComparison = compareHash(
    params.productionBaseline.electronExeSha256,
    params.qaAcceptance.electronExeSha256
  );
  const asarComparison = compareHash(
    params.productionBaseline.asarSha256,
    params.qaAcceptance.asarSha256
  );
  const electronExeMatches = electronExeComparison === 'MATCH';
  const asarMatches = asarComparison === 'MATCH';

  const instrumented = params.qaAcceptance.instrumented;
  const prodOutputClean = params.productionBaseline.acceptanceSignaturesFound.length === 0;

  // Matching preload/renderer hashes NEVER override an instrumented or mismatched Main bundle or missing baseline.
  const productionIdentical =
    !instrumented &&
    mainMatches &&
    preloadMatches &&
    rendererMatches &&
    electronExeComparison === 'MATCH' &&
    asarComparison === 'MATCH';

  return {
    productionBaseline: params.productionBaseline,
    qaAcceptance: params.qaAcceptance,
    mainMatches,
    preloadMatches,
    rendererMatches,
    electronExeMatches,
    electronExeComparison,
    asarMatches,
    asarComparison,
    productionIdentical,
    instrumented,
    supervisorOutsideAsar: params.supervisorOutsideAsar,
    supervisorBundleSha256: params.supervisorBundlePath ? sha256File(params.supervisorBundlePath) : null,
    prodOutputClean
  };
}
