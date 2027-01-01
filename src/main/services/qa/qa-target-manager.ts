import { spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { getQaTargetProfilePaths, type QaPaths } from './qa-paths.util';
import { killPidTree } from './qa-process-runner';
import { QaCdpAdapter } from './qa-cdp-adapter';
import type { QaUiAutomationAdapter } from './qa-ui-adapter.interface';

export interface QaActiveTarget {
  runId: string;
  pid: number;
  startedAt: string;
  userDataDir: string;
  adapter: QaUiAutomationAdapter;
}

export class QaTargetManager {
  private child: ChildProcess | null = null;
  private active: QaActiveTarget | null = null;
  private lastOptions?: { isPackaged?: boolean; mainEntryPath?: string };

  constructor(private readonly paths: QaPaths) {}

  public getActiveTarget(): QaActiveTarget | null {
    return this.active;
  }

  public async start(runId: string, options?: { isPackaged?: boolean; mainEntryPath?: string }): Promise<{ ok: true; target: QaActiveTarget } | { ok: false; error: string }> {
    await this.stop();
    this.lastOptions = options;
    const profilePaths = getQaTargetProfilePaths(runId, this.paths.qaRoot);
    fs.mkdirSync(profilePaths.userDataDir, { recursive: true });
    fs.mkdirSync(profilePaths.sessionDataDir, { recursive: true });

    const args: string[] = [];
    const isPackaged = options?.isPackaged ?? !process.env.ELECTRON_RENDERER_URL;
    if (!isPackaged && options?.mainEntryPath) {
      args.push(path.resolve(options.mainEntryPath));
    }
    args.push(
      '--arc-qa-target',
      `--arc-qa-run-id=${runId}`,
      `--arc-qa-profile=${profilePaths.userDataDir}`,
      `--arc-qa-root=${this.paths.qaRoot}`
    );

    let child: ChildProcess;
    try {
      child = spawn(process.execPath, args, {
        shell: false,
        windowsHide: false,
        detached: process.platform !== 'win32',
        stdio: 'ignore'
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'TARGET_SPAWN_FAILED' };
    }

    if (!child.pid) {
      return { ok: false, error: 'TARGET_SPAWN_NO_PID' };
    }

    this.child = child;
    const adapter = new QaCdpAdapter(profilePaths.userDataDir);
    const conn = await adapter.connect(15_000);
    if (!conn.ok) {
      await this.stop();
      return { ok: false, error: conn.error ?? 'CDP_CONNECT_TIMEOUT' };
    }

    this.active = {
      runId,
      pid: child.pid,
      startedAt: new Date().toISOString(),
      userDataDir: profilePaths.userDataDir,
      adapter
    };

    child.once('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.active = null;
      }
    });

    return { ok: true, target: this.active };
  }

  public async restart(runId: string): Promise<{ ok: true; target: QaActiveTarget } | { ok: false; error: string }> {
    const savedOptions = this.lastOptions;
    await this.stop();
    return this.start(runId, savedOptions);
  }

  public async stop(): Promise<void> {
    const active = this.active;
    const child = this.child;
    this.active = null;
    this.child = null;
    if (active) {
      await active.adapter.disconnect();
      await killPidTree(active.pid);
    } else if (child?.pid) {
      await killPidTree(child.pid);
    }
  }
}
