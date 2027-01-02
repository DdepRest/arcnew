/**
 * Shared A.R.C. auto-updater contracts, URL allowlist, manifest parsers,
 * and asset selection helpers. Pure logic with zero Electron/DOM dependencies.
 */

export const ARC_UPDATE_REPO_OWNER = 'DdepRest';
export const ARC_UPDATE_REPO_NAME = 'arcnew';
export const ARC_UPDATE_GITHUB_REPO_URL = `https://github.com/${ARC_UPDATE_REPO_OWNER}/${ARC_UPDATE_REPO_NAME}`;
export const ARC_GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${ARC_UPDATE_REPO_OWNER}/${ARC_UPDATE_REPO_NAME}/releases/latest`;
export const ARC_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
export const ARC_UPDATE_STARTUP_DELAY_MS = 15 * 1000; // 15 seconds
export const ARC_MIN_INSTALLER_BYTES = 10 * 1024 * 1024; // 10 MB sanity floor against HTML error pages
export const ARC_MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB upper bound
export const ARC_MAX_MANIFEST_BYTES = 1024 * 1024; // 1 MB max for SHA256SUMS.txt / latest.yml

const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

export type AutoUpdatePhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export type AutoUpdateVerificationMethod = 'sha256' | 'sha512' | 'none';

export interface AutoUpdateState {
  phase: AutoUpdatePhase;
  currentVersion: string;
  latestVersion: string;
  changelog: string;
  releaseUrl: string;
  assetName: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
  lastCheckedAt: string;
  error: string;
  isPackaged: boolean;
  canAutoInstall: boolean;
  verificationMethod: AutoUpdateVerificationMethod;
  downloadedFilePath: string;
}

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface UpdateCheckResponse {
  success: boolean;
  hasUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  changelog?: string;
  downloadUrl?: string;
  error?: string;
}

export interface UpdateActionResponse {
  success: boolean;
  state: AutoUpdateState;
  error?: string;
}

export function createInitialUpdateState(currentVersion: string, isPackaged: boolean): AutoUpdateState {
  return {
    phase: 'idle',
    currentVersion: normalizeVersion(currentVersion) || '0.0.0',
    latestVersion: '',
    changelog: '',
    releaseUrl: '',
    assetName: '',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    bytesPerSecond: 0,
    lastCheckedAt: '',
    error: '',
    isPackaged,
    canAutoInstall: false,
    verificationMethod: 'none',
    downloadedFilePath: ''
  };
}

export function normalizeVersion(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^v/i, '');
}

/**
 * Compares two semver-like strings (ignoring prerelease suffixes after '-').
 * Returns true strictly when `latest` > `current`.
 */
export function semverGt(latest: string, current: string): boolean {
  const cleanA = normalizeVersion(latest).split('-')[0];
  const cleanB = normalizeVersion(current).split('-')[0];
  if (!cleanA || !/^\d+(\.\d+)*$/.test(cleanA)) return false;
  if (!cleanB || !/^\d+(\.\d+)*$/.test(cleanB)) return false;
  const partsA = cleanA.split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = cleanB.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length, 3);
  for (let i = 0; i < len; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA > numB) return true;
    if (numA < numB) return false;
  }
  return false;
}

/**
 * Strictly validates that a download or API URL uses HTTPS and points to an allowlisted GitHub host.
 */
export function isAllowedGitHubUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const hostname = parsed.hostname.toLowerCase();
    return ALLOWED_GITHUB_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

/**
 * Validates that a release asset filename is a safe single basename (no path traversal or separators).
 */
export function isSafeAssetFilename(name: unknown): boolean {
  if (typeof name !== 'string' || !name.trim()) return false;
  if (name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0') || name.includes('..')) {
    return false;
  }
  return /^[a-zA-Z0-9._-]+$/.test(name);
}

/**
 * Selects the Windows x64 NSIS Setup installer and integrity manifest assets from a GitHub Release.
 */
export function selectReleaseAssets(release: GitHubReleasePayload): {
  installer: GitHubReleaseAsset | null;
  sha256Sums: GitHubReleaseAsset | null;
  latestYml: GitHubReleaseAsset | null;
} {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  let installer: GitHubReleaseAsset | null = null;
  let sha256Sums: GitHubReleaseAsset | null = null;
  let latestYml: GitHubReleaseAsset | null = null;

  for (const asset of assets) {
    if (!asset || !isSafeAssetFilename(asset.name) || !isAllowedGitHubUrl(asset.browser_download_url)) {
      continue;
    }
    const lower = asset.name.toLowerCase();
    if (!installer && /^arc-setup-.+-x64\.exe$/i.test(asset.name)) {
      installer = asset;
    } else if (!sha256Sums && lower === 'sha256sums.txt') {
      sha256Sums = asset;
    } else if (!latestYml && lower === 'latest.yml') {
      latestYml = asset;
    }
  }

  return { installer, sha256Sums, latestYml };
}

/**
 * Parses standard SHA256SUMS.txt (`<64-hex>  <filename>` or `<64-hex> *<filename>`)
 * and returns the lowercase hex SHA-256 for the target asset basename, or null if absent.
 */
export function parseSha256SumsForAsset(manifestText: string, assetName: string): string | null {
  if (!manifestText || !isSafeAssetFilename(assetName)) return null;
  const target = assetName.toLowerCase();
  const lines = manifestText.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const entryName = match[2].trim();
    if (entryName.toLowerCase() === target) {
      return hash;
    }
  }
  return null;
}

/**
 * Parses electron-builder `latest.yml` safely without a YAML library to extract
 * the expected SHA-512 base64 digest for a matching installer filename.
 */
export function parseLatestYmlSha512(yamlText: string, assetName: string): string | null {
  if (!yamlText || !isSafeAssetFilename(assetName)) return null;
  const target = assetName.toLowerCase();
  const lines = yamlText.split(/\r?\n/);

  let currentFile = '';
  let currentSha512 = '';
  let topLevelPath = '';
  let topLevelSha512 = '';

  const flushEntry = (): string | null => {
    if (currentFile.toLowerCase() === target && currentSha512) {
      return currentSha512;
    }
    return null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('- url:')) {
      const matched = flushEntry();
      if (matched) return matched;
      currentFile = trimmed.slice('- url:'.length).trim().replace(/^['"]|['"]$/g, '');
      currentSha512 = '';
      continue;
    }
    if (currentFile && trimmed.startsWith('sha512:')) {
      currentSha512 = trimmed.slice('sha512:'.length).trim().replace(/^['"]|['"]$/g, '');
      continue;
    }
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      if (trimmed.startsWith('path:')) {
        topLevelPath = trimmed.slice('path:'.length).trim().replace(/^['"]|['"]$/g, '');
      } else if (trimmed.startsWith('sha512:')) {
        topLevelSha512 = trimmed.slice('sha512:'.length).trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }

  const lastEntry = flushEntry();
  if (lastEntry) return lastEntry;

  if (topLevelPath.toLowerCase() === target && topLevelSha512) {
    return topLevelSha512;
  }
  return null;
}

/**
 * Formats byte sizes into compact technical strings for the Updates HUD.
 */
export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/**
 * Builds NSIS installer arguments for updating in place without touching user data or models.
 * Passes `/D=<installDir>` as the final unquoted argument per NSIS specification.
 */
export function buildNsisUpdateArgs(installDir: string, silent = true): string[] {
  const args: string[] = [];
  if (silent) args.push('/S');
  args.push('--updated', '--force-run');
  if (installDir && installDir.trim()) {
    args.push(`/D=${installDir.trim()}`);
  }
  return args;
}

/**
 * Validates that a candidate state object contains no unsafe paths before sending to renderer.
 */
export function sanitizeUpdateStateForRenderer(state: AutoUpdateState): AutoUpdateState {
  return {
    ...state,
    downloadedFilePath: state.phase === 'ready' || state.phase === 'installing'
      ? state.assetName
      : ''
  };
}
