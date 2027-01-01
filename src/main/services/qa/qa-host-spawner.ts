import { spawn } from 'child_process';
import * as path from 'path';
import type { QaPaths } from './qa-paths.util';
import { readHostLockMeta, readHostSecret } from './qa-host-lock';

export interface QaHostSpawnOptions {
  paths: QaPaths;
  isPackaged: boolean;
  execPath?: string;
  mainEntryPath?: string;
  waitTimeoutMs?: number;
}

export function buildQaHostSpawnArgs(options: {
  isPackaged: boolean;
  mainEntryPath?: string;
  qaRoot: string;
}): string[] {
  const args: string[] = [];
  if (!options.isPackaged && options.mainEntryPath) {
    args.push(path.resolve(options.mainEntryPath));
  }
  args.push('--arc-qa-host', `--arc-qa-root=${path.resolve(options.qaRoot)}`);
  return args;
}

/**
 * Spawns the independent QA Host detached from Main A.R.C. lifetime.
 * Uses process.execPath, detached:true, windowsHide:true, stdio:'ignore', child.unref().
 */
export async function spawnDetachedQaHost(options: QaHostSpawnOptions): Promise<{ ok: true } | { ok: false; error: string }> {
  const execPath = options.execPath ?? process.execPath;
  const args = buildQaHostSpawnArgs({
    isPackaged: options.isPackaged,
    mainEntryPath: options.mainEntryPath,
    qaRoot: options.paths.qaRoot
  });

  try {
    const child = spawn(execPath, args, {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      shell: false
    });
    child.unref();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'SPAWN_FAILED' };
  }

  const deadline = Date.now() + (options.waitTimeoutMs ?? 8_000);
  while (Date.now() < deadline) {
    const meta = readHostLockMeta(options.paths);
    const secret = readHostSecret(options.paths);
    if (meta && secret && meta.instanceId === secret.instanceId) {
      return { ok: true };
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  return { ok: false, error: 'HOST_UNRESPONSIVE' };
}
