import * as path from 'path';

export type ArcStartupMode =
  | { kind: 'normal' }
  | { kind: 'qa-host'; qaRootOverride?: string }
  | { kind: 'qa-target'; runId: string; profileDir: string; qaRootOverride?: string };

export type ArcStartupModeParseResult =
  | { ok: true; mode: ArcStartupMode; error?: never }
  | { ok: false; mode?: never; error: string };

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function readFlagValue(argv: readonly string[], prefix: string): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

/**
 * Pure parser for Electron startup modes. Rejects conflicting or malformed
 * QA flags before any heavy application module is imported.
 */
export function parseArcStartupMode(argv: readonly string[]): ArcStartupModeParseResult {
  const isHost = argv.includes('--arc-qa-host');
  const isTarget = argv.includes('--arc-qa-target');

  if (isHost && isTarget) {
    return { ok: false, error: 'CONFLICTING_STARTUP_FLAGS' };
  }

  const qaRootRaw = readFlagValue(argv, '--arc-qa-root=');
  let qaRootOverride: string | undefined;
  if (qaRootRaw !== undefined) {
    if (!qaRootRaw.trim() || qaRootRaw.includes('\0') || !path.isAbsolute(qaRootRaw)) {
      return { ok: false, error: 'INVALID_QA_ROOT_ARG' };
    }
    qaRootOverride = path.resolve(qaRootRaw);
  }

  if (isHost) {
    return {
      ok: true,
      mode: {
        kind: 'qa-host',
        ...(qaRootOverride ? { qaRootOverride } : {})
      }
    };
  }

  if (isTarget) {
    const runId = readFlagValue(argv, '--arc-qa-run-id=');
    const profileDir = readFlagValue(argv, '--arc-qa-profile=');
    if (!runId || !RUN_ID_RE.test(runId)) {
      return { ok: false, error: 'INVALID_QA_RUN_ID' };
    }
    if (!profileDir || !profileDir.trim() || profileDir.includes('\0') || !path.isAbsolute(profileDir)) {
      return { ok: false, error: 'INVALID_QA_PROFILE_DIR' };
    }
    return {
      ok: true,
      mode: {
        kind: 'qa-target',
        runId,
        profileDir: path.resolve(profileDir),
        ...(qaRootOverride ? { qaRootOverride } : {})
      }
    };
  }

  // Reject dangling target-only flags when --arc-qa-target is omitted.
  if (readFlagValue(argv, '--arc-qa-run-id=') !== undefined || readFlagValue(argv, '--arc-qa-profile=') !== undefined) {
    return { ok: false, error: 'ORPHAN_QA_TARGET_FLAGS' };
  }

  return { ok: true, mode: { kind: 'normal' } };
}
