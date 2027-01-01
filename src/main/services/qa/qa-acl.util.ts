import { execFile } from 'child_process';
import * as fs from 'fs';

export interface QaAclCommandRunner {
  run: (file: string, args: string[]) => Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number | null }>;
}

const SID_RE = /^S-1-\d+(?:-\d+)+$/;

const defaultRunner: QaAclCommandRunner = {
  run: (file, args) =>
    new Promise((resolve) => {
      execFile(file, args, { shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
        const exitCode = typeof (err as { code?: unknown } | null)?.code === 'number'
          ? ((err as { code: number }).code)
          : (err ? 1 : 0);
        resolve({
          ok: !err && exitCode === 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          exitCode
        });
      });
    })
};

export function parseWhoamiUserSid(csvOutput: string): string | null {
  const line = csvOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  const parts = line.split(',').map((p) => p.trim().replace(/^"|"$/g, ''));
  const candidate = parts[parts.length - 1] || '';
  return SID_RE.test(candidate) ? candidate : null;
}

/**
 * Applies restrictive per-user NTFS ACLs on Windows via fixed shell:false calls
 * to whoami.exe and icacls.exe. Fails closed if ACL hardening cannot be verified.
 * On POSIX, enforces strict 0700 (dir) / 0600 (file) permissions.
 */
export async function applyRestrictiveQaAcl(
  targetPath: string,
  kind: 'directory' | 'file',
  options?: { platform?: NodeJS.Platform; runner?: QaAclCommandRunner }
): Promise<{ ok: true } | { ok: false; error: 'HOST_ACL_FAILED'; reason: string }> {
  const platform = options?.platform ?? process.platform;
  const runner = options?.runner ?? defaultRunner;

  if (platform !== 'win32') {
    try {
      fs.chmodSync(targetPath, kind === 'directory' ? 0o700 : 0o600);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: 'HOST_ACL_FAILED', reason: err instanceof Error ? err.message : 'chmod failed' };
    }
  }

  const whoami = await runner.run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  if (!whoami.ok) {
    return { ok: false, error: 'HOST_ACL_FAILED', reason: 'whoami.exe failed' };
  }
  const sid = parseWhoamiUserSid(whoami.stdout);
  if (!sid) {
    return { ok: false, error: 'HOST_ACL_FAILED', reason: 'Invalid user SID format' };
  }

  const perm = kind === 'directory' ? `*${sid}:(OI)(CI)F` : `*${sid}:(F)`;
  const icacls = await runner.run('icacls.exe', [targetPath, '/inheritance:r', '/grant:r', perm]);
  if (!icacls.ok) {
    return { ok: false, error: 'HOST_ACL_FAILED', reason: 'icacls.exe failed' };
  }
  return { ok: true };
}
