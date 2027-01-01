import { randomBytes } from 'crypto';
import { gunzipSync } from 'zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseKeyChord } from './system-control.input';
import { buildWindowsKeyPressScript, buildWindowsUnicodeTypeScript, translateKeyChordToWindowsVk } from './system-control.win32-input';
import {
  buildWin32PowerShellLaunch,
  calculateWindowsCommandLineLength,
  quoteWindowsCommandArg,
  WIN32_COMMAND_LINE_BUDGET
} from './system-control.win32-launcher';

let gzipOverride: ((input: Buffer, opts?: unknown) => Buffer) | null = null;
vi.mock('zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zlib')>();
  return {
    ...actual,
    gzipSync: (input: Buffer, opts?: unknown) => (gzipOverride ? gzipOverride(input, opts) : actual.gzipSync(input, opts as any))
  };
});

const FULL_PS_EXE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const BOOTSTRAP_B64_RE = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/;

function decompressBootstrap(bootstrap: string): string {
  const match = bootstrap.match(BOOTSTRAP_B64_RE);
  expect(match).not.toBeNull();
  return gunzipSync(Buffer.from(match![1], 'base64')).toString('utf8');
}

describe('system-control.win32-launcher', () => {
  beforeEach(() => {
    gzipOverride = null;
  });

  it('round-trips the exact generated ARC-153 Unicode script within the 30,000-char budget for short and full exe paths', () => {
    const script = buildWindowsUnicodeTypeScript('9999999999', 429496729, 88500, { chunkSize: 64, pacingMs: 1000 });
    for (const exe of ['powershell.exe', FULL_PS_EXE]) {
      const launch = buildWin32PowerShellLaunch(script, exe);
      expect(launch.ok).toBe(true);
      if (!launch.ok) continue;
      expect(launch.file).toBe(exe);
      expect(launch.args.slice(0, 2)).toEqual(['-NoProfile', '-Command']);
      expect(launch.commandLineLength).toBe(calculateWindowsCommandLineLength(exe, launch.args));
      expect(launch.commandLineLength).toBeLessThanOrEqual(WIN32_COMMAND_LINE_BUDGET);
      expect(Buffer.from(decompressBootstrap(launch.args[2]), 'utf8').equals(Buffer.from(script, 'utf8'))).toBe(true);
    }
  });

  it('round-trips the exact generated ARC-153 key_press script within the 30,000-char budget', () => {
    const parsed = parseKeyChord('Ctrl+Alt+Shift+PageDown');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const vk = translateKeyChordToWindowsVk(parsed.value);
    expect(vk.ok).toBe(true);
    if (!vk.ok) return;

    const script = buildWindowsKeyPressScript('9999999999', 429496729, vk.value);
    for (const exe of ['powershell.exe', FULL_PS_EXE]) {
      const launch = buildWin32PowerShellLaunch(script, exe);
      expect(launch.ok).toBe(true);
      if (!launch.ok) continue;
      expect(launch.commandLineLength).toBeLessThanOrEqual(WIN32_COMMAND_LINE_BUDGET);
      expect(Buffer.from(decompressBootstrap(launch.args[2]), 'utf8').equals(Buffer.from(script, 'utf8'))).toBe(true);
    }
  });

  it('builds a clean single-line ASCII-only PowerShell 5.1 bootstrap without quotes, backslashes, or stdin access', () => {
    const launch = buildWin32PowerShellLaunch('Write-Output "hi"');
    expect(launch.ok).toBe(true);
    if (!launch.ok) return;
    const bootstrap = launch.args[2];
    expect(/^[\x20-\x7e]+$/.test(bootstrap)).toBe(true);
    expect(bootstrap).not.toContain('"');
    expect(bootstrap).not.toContain('\\');
    expect(bootstrap).not.toContain('\n');
    expect(bootstrap).not.toContain('\r');
    expect(bootstrap).toContain('New-Object IO.MemoryStream(,[Convert]::FromBase64String(');
    expect(bootstrap).toContain('IO.Compression.GZipStream');
    expect(bootstrap).toContain('IO.StreamReader');
    expect(bootstrap).toContain('$r.Dispose();$g.Dispose();$m.Dispose()');
    expect(bootstrap).toContain('&([ScriptBlock]::Create($s))');
    expect(bootstrap).not.toMatch(/Console\]::In|\$input|Read-Host/i);
  });

  it('quotes Windows arguments matching libuv rules and counts UTF-16 code units plus terminating NUL', () => {
    expect(quoteWindowsCommandArg('')).toBe('""');
    expect(quoteWindowsCommandArg('simple')).toBe('simple');
    expect(quoteWindowsCommandArg('a\\b')).toBe('a\\b');
    expect(quoteWindowsCommandArg('a b')).toBe('"a b"');
    expect(quoteWindowsCommandArg('a"b')).toBe('"a\\"b"');
    expect(quoteWindowsCommandArg('a\\"b')).toBe('"a\\\\\\"b"');
    expect(quoteWindowsCommandArg('a b\\')).toBe('"a b\\\\"');
    expect(calculateWindowsCommandLineLength('powershell.exe', ['-NoProfile', '-Command', 'a b'])).toBe(
      'powershell.exe -NoProfile -Command "a b"'.length + 1
    );
    const unicodeExe = 'C:\\Путь 😀\\powershell.exe';
    const expectedQuoted = `"${unicodeExe}"`;
    expect(calculateWindowsCommandLineLength(unicodeExe, ['-NoProfile'])).toBe(
      `${expectedQuoted} -NoProfile`.length + 1
    );
  });

  it('fails deterministically on oversized commands and compression failures', () => {
    // High-entropy base64 string cannot compress below 30,000 command-line characters.
    const incompressible = randomBytes(26_000).toString('base64');
    expect(buildWin32PowerShellLaunch(incompressible)).toEqual({ ok: false, error: 'WIN32_COMMAND_TOO_LONG' });
    expect(buildWin32PowerShellLaunch('')).toEqual({ ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' });

    gzipOverride = () => {
      throw new Error('ZLIB_BOOM');
    };
    expect(buildWin32PowerShellLaunch('exit 0')).toEqual({ ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' });

    gzipOverride = () => Buffer.alloc(0);
    expect(buildWin32PowerShellLaunch('exit 0')).toEqual({ ok: false, error: 'WIN32_COMMAND_COMPRESSION_FAILED' });
  });
});
