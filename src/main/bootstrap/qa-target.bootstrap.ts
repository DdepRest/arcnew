import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getQaPaths, getQaTargetProfilePaths, validateStrictTargetIsolation } from '../services/qa/qa-paths.util';
import { StorageManagerService } from '../services/storage-manager.service';

export interface QaTargetBootstrapArgs {
  runId: string;
  profileDir: string;
  qaRootOverride?: string;
  mainEntryDir?: string;
}

/**
 * Configures strictly isolated userData, sessionData, logs, crashDumps, and
 * loopback-only CDP BEFORE importing normal-app.bootstrap.ts or app.whenReady().
 */
export async function bootstrapQaTarget(args: QaTargetBootstrapArgs): Promise<void> {
  const paths = getQaPaths(args.qaRootOverride);
  const targetPaths = getQaTargetProfilePaths(args.runId, args.qaRootOverride);
  const mainDataDir = path.resolve(path.join(StorageManagerService.getAppRoot(), 'data'));

  const validation = validateStrictTargetIsolation({
    runId: args.runId,
    profileDir: args.profileDir,
    qaRoot: paths.qaRoot,
    mainDataDir
  });
  if (!validation.ok) {
    console.error(`[QA Target] Isolation rejected: ${(validation as { ok: false; error: string }).error}`);
    app.exit(41);
    return;
  }

  const profileInit = StorageManagerService.initIsolatedProfilePath(
    targetPaths.userDataDir,
    targetPaths.sessionDataDir
  );
  if (!profileInit.ok) {
    console.error(`[QA Target] Profile init rejected: ${(profileInit as { ok: false; error: string }).error}`);
    app.exit(41);
    return;
  }

  fs.mkdirSync(targetPaths.logsDir, { recursive: true });
  fs.mkdirSync(targetPaths.crashDumpsDir, { recursive: true });
  app.setPath('logs', targetPaths.logsDir);
  app.setPath('crashDumps', targetPaths.crashDumpsDir);

  // Enable ephemeral CDP strictly bound to localhost loopback for this Target only.
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  app.commandLine.appendSwitch('remote-debugging-port', '0');

  const { bootstrapNormalApp } = await import('./normal-app.bootstrap');
  bootstrapNormalApp({
    isQaTarget: true,
    qaTargetRunId: args.runId,
    strictIsolatedProfileDir: targetPaths.userDataDir,
    mainEntryDir: args.mainEntryDir
  });
}
