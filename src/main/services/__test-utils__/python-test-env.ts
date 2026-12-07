import * as cp from 'child_process';

let cachedPythonBin: string | null | undefined;

function isWindowsStoreAliasPath(candidatePath: string): boolean {
  return candidatePath.toLowerCase().includes('windowsapps');
}

function verifyPython3Candidate(
  spawnSyncFn: typeof cp.spawnSync,
  bin: string,
  prefixArgs: string[] = []
): string | null {
  if (!bin || isWindowsStoreAliasPath(bin)) return null;
  try {
    const probe = spawnSyncFn(
      bin,
      [...prefixArgs, '-c', 'import sys; print(f"{sys.version_info[0]}|{sys.executable}")'],
      {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        env: buildPythonUtf8Env()
      }
    );
    if (probe.error || probe.status !== 0) return null;
    const out = String(probe.stdout || '').trim().split(/\r?\n/).pop() || '';
    const [major, exePath] = out.split('|');
    if (major !== '3' || !exePath || isWindowsStoreAliasPath(exePath)) return null;
    return exePath.trim();
  } catch {
    return null;
  }
}

/**
 * Resolves a real Python 3 executable across Windows and POSIX, filtering out
 * Windows Store App Execution Aliases (WindowsApps\python3.exe -> exit code 9009).
 */
export function resolveTestPythonBin(spawnSyncFn: typeof cp.spawnSync = cp.spawnSync): string | null {
  if (cachedPythonBin !== undefined) return cachedPythonBin;

  const explicit = (process.env.ARC_TEST_PYTHON || '').trim();
  if (explicit) {
    const verifiedExplicit = verifyPython3Candidate(spawnSyncFn, explicit);
    if (verifiedExplicit) {
      cachedPythonBin = verifiedExplicit;
      return cachedPythonBin;
    }
  }

  if (process.platform === 'win32') {
    try {
      const whereRes = spawnSyncFn('where.exe', ['python'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      });
      if (whereRes.status === 0 && whereRes.stdout) {
        const lines = whereRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !isWindowsStoreAliasPath(l));
        for (const candidate of lines) {
          const verified = verifyPython3Candidate(spawnSyncFn, candidate);
          if (verified) {
            cachedPythonBin = verified;
            return cachedPythonBin;
          }
        }
      }
    } catch {
      // ignore where.exe errors
    }

    const pyLauncher = verifyPython3Candidate(spawnSyncFn, 'py', ['-3']);
    if (pyLauncher) {
      cachedPythonBin = pyLauncher;
      return cachedPythonBin;
    }

    for (const fallback of ['python', 'python3']) {
      const verified = verifyPython3Candidate(spawnSyncFn, fallback);
      if (verified) {
        cachedPythonBin = verified;
        return cachedPythonBin;
      }
    }
  } else {
    for (const candidate of ['python3', 'python']) {
      const verified = verifyPython3Candidate(spawnSyncFn, candidate);
      if (verified) {
        cachedPythonBin = verified;
        return cachedPythonBin;
      }
    }
  }

  cachedPythonBin = null;
  return cachedPythonBin;
}

/**
 * Builds child-process environment with UTF-8 enforced for Python stdio on Windows & POSIX,
 * mirroring production src/main/services/python_sync.util.ts.
 */
export function buildPythonUtf8Env(
  extraEnv: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    ...extraEnv
  };
}
