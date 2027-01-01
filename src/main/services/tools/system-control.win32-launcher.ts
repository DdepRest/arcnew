import * as zlib from 'zlib';

export const WIN32_COMMAND_LINE_BUDGET = 30_000;
export const WIN32_DEFAULT_POWERSHELL_EXE = 'powershell.exe';
const BASE64_ALPHABET_RE = /^[A-Za-z0-9+/=]+$/;
const NEEDS_QUOTING_RE = /[ \t"]/;
// eslint-disable-next-line no-control-regex
const ASCII_ONLY_RE = /^[\x20-\x7e]+$/;

export type Win32LaunchError = 'WIN32_COMMAND_COMPRESSION_FAILED' | 'WIN32_COMMAND_TOO_LONG';

export type Win32PowerShellLaunchResult =
  | { ok: true; file: string; args: string[]; commandLineLength: number; error?: never }
  | { ok: false; file?: never; args?: never; commandLineLength?: never; error: Win32LaunchError };

/**
 * Quotes a single Windows command-line argument matching libuv's quote_cmd_arg
 * behavior used by Node.js/Electron child_process.execFile (shell: false).
 */
export function quoteWindowsCommandArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!NEEDS_QUOTING_RE.test(arg)) return arg;

  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === '\\') {
      backslashes++;
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      out += '\\'.repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  out += '\\'.repeat(backslashes * 2) + '"';
  return out;
}

/**
 * Computes the complete Windows CreateProcessW command-line length in UTF-16
 * code units, including quoted executable, all arguments, spaces, and NUL.
 */
export function calculateWindowsCommandLineLength(executable: string, args: readonly string[]): number {
  const parts = [quoteWindowsCommandArg(executable), ...args.map((a) => quoteWindowsCommandArg(a))];
  return parts.join(' ').length + 1;
}

export function buildWin32CompressedBootstrap(gzipBase64: string): string {
  return (
    `$m=New-Object IO.MemoryStream(,[Convert]::FromBase64String('${gzipBase64}'));` +
    '$g=New-Object IO.Compression.GZipStream($m,[IO.Compression.CompressionMode]::Decompress);' +
    '$r=New-Object IO.StreamReader($g,[Text.Encoding]::UTF8);' +
    'try{$s=$r.ReadToEnd()}finally{$r.Dispose();$g.Dispose();$m.Dispose()};' +
    '&([ScriptBlock]::Create($s))'
  );
}

/**
 * Compresses generated PowerShell script source (never user payload) with gzip
 * and wraps it in a short, single-line, ASCII-only PowerShell 5.1 bootstrap.
 */
export function buildWin32PowerShellLaunch(
  script: string,
  executable: string = WIN32_DEFAULT_POWERSHELL_EXE
): Win32PowerShellLaunchResult {
  if (typeof script !== 'string' || script.length === 0 || typeof executable !== 'string' || executable.length === 0) {
    return { ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' };
  }

  let gzipBase64: string;
  try {
    const compressed = zlib.gzipSync(Buffer.from(script, 'utf8'), { level: 9 });
    if (!Buffer.isBuffer(compressed) || compressed.length === 0) {
      return { ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' };
    }
    gzipBase64 = compressed.toString('base64');
  } catch {
    return { ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' };
  }

  if (gzipBase64.length === 0 || !BASE64_ALPHABET_RE.test(gzipBase64)) {
    return { ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' };
  }

  const bootstrap = buildWin32CompressedBootstrap(gzipBase64);
  if (!ASCII_ONLY_RE.test(bootstrap) || bootstrap.includes('"') || bootstrap.includes('\\')) {
    return { ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' };
  }

  const args = ['-NoProfile', '-Command', bootstrap];
  const commandLineLength = calculateWindowsCommandLineLength(executable, args);
  if (!Number.isInteger(commandLineLength) || commandLineLength > WIN32_COMMAND_LINE_BUDGET) {
    return { ok: false, error: 'WIN32_COMMAND_TOO_LONG' };
  }

  return { ok: true, file: executable, args, commandLineLength };
}
