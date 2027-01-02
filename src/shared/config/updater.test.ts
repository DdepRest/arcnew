import { describe, it, expect } from 'vitest';
import {
  ARC_GITHUB_RELEASES_API_URL,
  ARC_UPDATE_GITHUB_REPO_URL,
  buildNsisUpdateArgs,
  createInitialUpdateState,
  formatUpdateBytes,
  isAllowedGitHubUrl,
  isSafeAssetFilename,
  parseLatestYmlSha512,
  parseSha256SumsForAsset,
  sanitizeUpdateStateForRenderer,
  selectReleaseAssets,
  semverGt
} from './updater';

describe('A.R.C. shared updater config & helpers', () => {
  it('targets DdepRest/arcnew GitHub Releases', () => {
    expect(ARC_UPDATE_GITHUB_REPO_URL).toBe('https://github.com/DdepRest/arcnew');
    expect(ARC_GITHUB_RELEASES_API_URL).toBe(
      'https://api.github.com/repos/DdepRest/arcnew/releases/latest'
    );
  });

  it('compares semantic versions accurately', () => {
    expect(semverGt('1.0.13', '1.0.12')).toBe(true);
    expect(semverGt('v2.0.0', '1.9.9')).toBe(true);
    expect(semverGt('1.0.12', '1.0.12')).toBe(false);
    expect(semverGt('1.0.11', '1.0.12')).toBe(false);
    expect(semverGt('v1.0.12-rc.1', '1.0.12')).toBe(false);
    expect(semverGt('not-a-version', '1.0.12')).toBe(false);
    expect(semverGt('', '1.0.12')).toBe(false);
  });

  it('allows only HTTPS URLs on official GitHub hosts', () => {
    expect(isAllowedGitHubUrl('https://api.github.com/repos/DdepRest/arcnew/releases/latest')).toBe(true);
    expect(isAllowedGitHubUrl('https://github.com/DdepRest/arcnew/releases/download/v1.0.13/ARC-Setup-1.0.13-x64.exe')).toBe(true);
    expect(isAllowedGitHubUrl('https://objects.githubusercontent.com/some/asset')).toBe(true);
    expect(isAllowedGitHubUrl('https://release-assets.githubusercontent.com/some/asset')).toBe(true);

    expect(isAllowedGitHubUrl('http://github.com/DdepRest/arcnew')).toBe(false);
    expect(isAllowedGitHubUrl('https://evil.example.com/ARC-Setup-1.0.13-x64.exe')).toBe(false);
    expect(isAllowedGitHubUrl('https://github.com.evil.test/asset')).toBe(false);
    expect(isAllowedGitHubUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedGitHubUrl('http://127.0.0.1:8080/asset')).toBe(false);
    expect(isAllowedGitHubUrl('')).toBe(false);
  });

  it('rejects traversal or unsafe asset filenames', () => {
    expect(isSafeAssetFilename('ARC-Setup-1.0.13-x64.exe')).toBe(true);
    expect(isSafeAssetFilename('SHA256SUMS.txt')).toBe(true);
    expect(isSafeAssetFilename('../evil.exe')).toBe(false);
    expect(isSafeAssetFilename('sub/ARC-Setup.exe')).toBe(false);
    expect(isSafeAssetFilename('sub\\ARC-Setup.exe')).toBe(false);
    expect(isSafeAssetFilename('..')).toBe(false);
    expect(isSafeAssetFilename('bad name.exe')).toBe(false);
  });

  it('selects NSIS x64 setup, SHA256SUMS.txt, and latest.yml while ignoring untrusted assets', () => {
    const selected = selectReleaseAssets({
      tag_name: 'v1.0.13',
      assets: [
        {
          name: 'ARC-Portable-1.0.13-x64.exe',
          browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/ARC-Portable-1.0.13-x64.exe'
        },
        {
          name: 'ARC-Setup-1.0.13-x64.exe',
          browser_download_url: 'https://evil.example.com/fake.exe'
        },
        {
          name: 'ARC-Setup-1.0.13-x64.exe',
          browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/ARC-Setup-1.0.13-x64.exe',
          size: 95_000_000
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/SHA256SUMS.txt'
        },
        {
          name: 'latest.yml',
          browser_download_url: 'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/latest.yml'
        }
      ]
    });

    expect(selected.installer?.browser_download_url).toBe(
      'https://github.com/DdepRest/arcnew/releases/download/v1.0.13/ARC-Setup-1.0.13-x64.exe'
    );
    expect(selected.sha256Sums?.name).toBe('SHA256SUMS.txt');
    expect(selected.latestYml?.name).toBe('latest.yml');
  });

  it('parses SHA256SUMS.txt for exact asset match', () => {
    const hash = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    const manifest = [
      '# checksums',
      `${other}  ARC-Portable-1.0.13-x64.exe`,
      `${hash.toUpperCase()} *ARC-Setup-1.0.13-x64.exe`
    ].join('\n');

    expect(parseSha256SumsForAsset(manifest, 'ARC-Setup-1.0.13-x64.exe')).toBe(hash);
    expect(parseSha256SumsForAsset(manifest, 'missing.exe')).toBeNull();
    expect(parseSha256SumsForAsset(manifest, '../ARC-Setup-1.0.13-x64.exe')).toBeNull();
  });

  it('parses latest.yml SHA-512 digests for matching installer', () => {
    const yaml = [
      'version: 1.0.13',
      'files:',
      '  - url: ARC-Setup-1.0.13-x64.exe',
      '    sha512: AbCdEf==',
      '    size: 123456',
      'path: ARC-Setup-1.0.13-x64.exe',
      'sha512: AbCdEf=='
    ].join('\n');

    expect(parseLatestYmlSha512(yaml, 'ARC-Setup-1.0.13-x64.exe')).toBe('AbCdEf==');
    expect(parseLatestYmlSha512(yaml, 'other.exe')).toBeNull();
  });

  it('builds safe NSIS update arguments keeping /D last', () => {
    expect(buildNsisUpdateArgs('C:\\Programs\\A.R.C.', true)).toEqual([
      '/S',
      '--updated',
      '--force-run',
      '/D=C:\\Programs\\A.R.C.'
    ]);
    expect(buildNsisUpdateArgs('', false)).toEqual(['--updated', '--force-run']);
  });

  it('formats byte values and redacts local filesystem path in renderer snapshot', () => {
    expect(formatUpdateBytes(0)).toBe('0 B');
    expect(formatUpdateBytes(2048)).toBe('2.0 KB');
    expect(formatUpdateBytes(5 * 1024 * 1024)).toBe('5.0 MB');

    const ready = {
      ...createInitialUpdateState('1.0.12', true),
      phase: 'ready' as const,
      assetName: 'ARC-Setup-1.0.13-x64.exe',
      downloadedFilePath: 'C:\\Users\\user\\AppData\\Roaming\\a.r.c.\\updates\\ARC-Setup-1.0.13-x64.exe'
    };
    expect(sanitizeUpdateStateForRenderer(ready).downloadedFilePath).toBe('ARC-Setup-1.0.13-x64.exe');
  });
});
