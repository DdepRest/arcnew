import { execFile, spawn } from 'child_process';
import { maskSecrets } from '../../../shared/utils/log-sanitizer';

export interface QaProcessRunOptions {
  executable: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** Explicitly allowlisted extra env vars to forward (values still come from explicit map). */
  extraEnv?: Record<string, string>;
}

const BASE_ENV_ALLOWLIST = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'SYSTEMDRIVE',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'SHELL',
  'TERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS'
]);

const SENSITIVE_ENV_KEY_RE = /(?:API_KEY|APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE_KEY|COOKIE|SESSION|OPENAI|GEMINI|ANTHROPIC|OPENROUTER|GROQ|DEEPSEEK|HF_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN)/i;

/**
 * Builds a minimal, secret-free environment for spawned QA subprocesses.
 * Never passes Main A.R.C. process.env verbatim to repo-executed code.
 */
export function buildSanitizedProcessEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue;
    const upper = key.toUpperCase();
    if (BASE_ENV_ALLOWLIST.has(upper) || upper === 'NODE_ENV') {
      result[key] = value;
    }
  }
  result.CI = '1';
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (SENSITIVE_ENV_KEY_RE.test(key)) continue;
      result[key] = value;
    }
  }
  return result;
}

export interface QaProcessRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  timedOut: boolean;
  aborted: boolean;
  spawnErrorCode?: string;
  spawnErrorMessage?: string;
  durationMs: number;
}

/**
 * Kills only the specified process tree by exact numeric PID.
 * Never kills by image name (/IM).
 */
export function killPidTree(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  if (platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { shell: false, windowsHide: true, timeout: 6_000 }, () => {
        resolve();
      });
    });
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already exited
    }
  }
  return new Promise((resolve) => {
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Already exited
        }
      }
      resolve();
    }, 150);
  });
}

export function runQaProcess(options: QaProcessRunOptions): Promise<QaProcessRunResult> {
  const startedAt = Date.now();
  const maxBytes = options.maxOutputBytes ?? 16 * 1024;
  let stdout = '';
  let stderr = '';
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let outputTruncated = false;
  let timedOut = false;
  let aborted = false;
  let settled = false;

  const append = (chunk: Buffer, isStderr: boolean) => {
    const str = chunk.toString('utf8');
    const len = Buffer.byteLength(str, 'utf8');
    if (isStderr) {
      if (stderrBytes >= maxBytes) {
        outputTruncated = true;
        return;
      }
      const allowed = str.slice(0, maxBytes - stderrBytes);
      stderr += allowed;
      stderrBytes += Buffer.byteLength(allowed, 'utf8');
      if (len > allowed.length) outputTruncated = true;
    } else {
      if (stdoutBytes >= maxBytes) {
        outputTruncated = true;
        return;
      }
      const allowed = str.slice(0, maxBytes - stdoutBytes);
      stdout += allowed;
      stdoutBytes += Buffer.byteLength(allowed, 'utf8');
      if (len > allowed.length) outputTruncated = true;
    }
  };

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(options.executable, options.args, {
        cwd: options.cwd,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: options.env ?? buildSanitizedProcessEnv(process.env, options.extraEnv),
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err: any) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        outputTruncated: false,
        timedOut: false,
        aborted: false,
        spawnErrorCode: err?.code,
        spawnErrorMessage: maskSecrets(err?.message ?? 'spawn failed'),
        durationMs: Date.now() - startedAt
      });
      return;
    }

    const finalize = (exitCode: number | null, spawnErrorCode?: string, spawnErrorMessage?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        stdout: maskSecrets(stdout),
        stderr: maskSecrets(stderr),
        outputTruncated,
        timedOut,
        aborted,
        ...(spawnErrorCode ? { spawnErrorCode } : {}),
        ...(spawnErrorMessage ? { spawnErrorMessage: maskSecrets(spawnErrorMessage) } : {}),
        durationMs: Date.now() - startedAt
      });
    };

    const onAbort = () => {
      aborted = true;
      if (child.pid) void killPidTree(child.pid);
    };

    if (options.signal?.aborted) {
      onAbort();
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) void killPidTree(child.pid);
    }, Math.max(100, options.timeoutMs));

    child.stdout?.on('data', (chunk: Buffer) => append(chunk, false));
    child.stderr?.on('data', (chunk: Buffer) => append(chunk, true));
    child.on('error', (err: any) => finalize(null, err?.code, err?.message));
    child.on('close', (code) => finalize(code));
  });
}
