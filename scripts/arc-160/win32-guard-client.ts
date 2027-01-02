import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface Win32ProcessSnapshot {
  ok: boolean;
  pid: number;
  alive: boolean;
  imagePath: string | null;
  createdAtTicks: string | null;
  commandLine: string | null;
  parentPid: number | null;
  privateMemoryMb?: number;
  handleCount?: number;
  threadCount?: number;
  cpuTimeMs?: number | null;
  cpuCount?: number;
  indeterminate?: boolean;
  error?: string;
}

export interface Win32TerminateResult {
  ok: boolean;
  pid: number;
  outcome: 'TERMINATED' | 'ALREADY_EXITED' | 'IDENTITY_MISMATCH' | 'ACCESS_DENIED' | 'ERROR';
  exitCode: number | null;
  error?: string;
}

export class Win32GuardClient {
  constructor(private readonly scriptPath: string) {}

  private invoke(args: string[], timeoutMs = 15_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    if (process.platform !== 'win32') {
      return Promise.resolve({ ok: false, stdout: '', stderr: 'WIN32_REQUIRED' });
    }
    if (!fs.existsSync(this.scriptPath)) {
      return Promise.resolve({ ok: false, stdout: '', stderr: `GUARD_SCRIPT_MISSING:${this.scriptPath}` });
    }
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.resolve(this.scriptPath), ...args],
        { shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024 },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout ?? '').trim(),
            stderr: String(stderr ?? '').trim()
          });
        }
      );
    });
  }

  public async inspectProcess(pid: number): Promise<Win32ProcessSnapshot> {
    const res = await this.invoke(['-Action', 'inspect', '-TargetPid', String(pid)]);
    if (!res.stdout) {
      return {
        ok: false,
        pid,
        alive: false,
        indeterminate: true,
        imagePath: null,
        createdAtTicks: null,
        commandLine: null,
        parentPid: null,
        error: res.stderr || 'INSPECT_FAILED'
      };
    }
    try {
      const parsed = JSON.parse(res.stdout) as Win32ProcessSnapshot;
      if (typeof parsed.ok !== 'boolean' || typeof parsed.alive !== 'boolean') {
        return {
          ok: false,
          pid,
          alive: false,
          indeterminate: true,
          imagePath: null,
          createdAtTicks: null,
          commandLine: null,
          parentPid: null,
          error: 'INSPECT_INVALID_SCHEMA'
        };
      }
      return parsed;
    } catch {
      return {
        ok: false,
        pid,
        alive: false,
        indeterminate: true,
        imagePath: null,
        createdAtTicks: null,
        commandLine: null,
        parentPid: null,
        error: 'INSPECT_INVALID_JSON'
      };
    }
  }

  public async terminateVerifiedProcess(params: {
    pid: number;
    expectedCreatedAtTicks: string;
    expectedImagePath: string;
    expectedCmdSubstring?: string;
    exitCode?: number;
    waitMs?: number;
  }): Promise<Win32TerminateResult> {
    const args = [
      '-Action', 'terminate',
      '-TargetPid', String(params.pid),
      '-ExpectedCreatedAtTicks', params.expectedCreatedAtTicks,
      '-ExpectedImagePath', params.expectedImagePath,
      '-ExitCode', String(params.exitCode ?? 1),
      '-WaitMs', String(params.waitMs ?? 8000)
    ];
    if (params.expectedCmdSubstring) {
      args.push('-ExpectedCmdSubstring', params.expectedCmdSubstring);
    }
    const res = await this.invoke(args, Math.max(15_000, (params.waitMs ?? 8000) + 10_000));
    if (!res.stdout) {
      return {
        ok: false,
        pid: params.pid,
        outcome: 'ERROR',
        exitCode: null,
        error: res.stderr || 'TERMINATE_FAILED'
      };
    }
    try {
      return JSON.parse(res.stdout) as Win32TerminateResult;
    } catch {
      return {
        ok: false,
        pid: params.pid,
        outcome: 'ERROR',
        exitCode: null,
        error: 'TERMINATE_INVALID_JSON'
      };
    }
  }

  public async verifyProcessExited(pid: number, expectedCreatedAtTicks?: string | null): Promise<boolean> {
    const snap = await this.inspectProcess(pid);
    if (!snap.ok || snap.indeterminate) {
      // Failed inspection (e.g. ACCESS_DENIED / Win32 error) must NEVER be treated as exited.
      return false;
    }
    if (!snap.alive) return true;
    if (expectedCreatedAtTicks && snap.createdAtTicks && snap.createdAtTicks !== expectedCreatedAtTicks) {
      // PID was reused by an unrelated process with a verified different creation timestamp.
      return true;
    }
    return false;
  }
}
