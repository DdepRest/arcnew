import { app, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { StorageManagerService } from '../../storage-manager.service';
import { qaCoordinator } from '../qa-coordinator';
import {
  activateAcceptanceSession,
  parseAcceptanceModeArgs,
  recordAcceptanceDialogCall,
  rejectSymlinkSegments
} from './acceptance-config';
import { startAcceptanceControlServer, type AcceptanceControlServerHandle } from './acceptance-control-server';

export interface AcceptanceBootstrapOptions {
  mainEntryDir: string;
}

let controlServerHandle: AcceptanceControlServerHandle | null = null;
let dialogCountersInstalled = false;

function installDialogCallCounters(): void {
  if (dialogCountersInstalled) return;
  dialogCountersInstalled = true;

  const origOpen = dialog.showOpenDialog.bind(dialog);
  dialog.showOpenDialog = ((...args: Parameters<typeof dialog.showOpenDialog>) => {
    recordAcceptanceDialogCall();
    return origOpen(...args);
  }) as typeof dialog.showOpenDialog;

  const origSave = dialog.showSaveDialog.bind(dialog);
  dialog.showSaveDialog = ((...args: Parameters<typeof dialog.showSaveDialog>) => {
    recordAcceptanceDialogCall();
    return origSave(...args);
  }) as typeof dialog.showSaveDialog;

  const origMsg = dialog.showMessageBox.bind(dialog);
  dialog.showMessageBox = ((...args: Parameters<typeof dialog.showMessageBox>) => {
    recordAcceptanceDialogCall();
    return origMsg(...args);
  }) as typeof dialog.showMessageBox;
}

/**
 * Acceptance-only Main bootstrap.
 * Runs BEFORE bootstrapNormalApp() and requestSingleInstanceLock() without modifying normal-app.bootstrap.ts.
 */
export async function bootstrapAcceptanceMain(options: AcceptanceBootstrapOptions): Promise<void> {
  const parsed = parseAcceptanceModeArgs(process.argv);
  if (!parsed.ok) {
    const err = 'error' in parsed ? parsed.error : 'INVALID_CONFIG';
    console.error(`[ARC-160 Acceptance] Invalid configuration: ${err}`);
    app.exit(51);
    return;
  }
  const cfg = parsed.config;

  for (const checkPath of [cfg.campaignRoot, cfg.qaRoot, cfg.mainUserData, cfg.mainSessionData, cfg.workspaceDir]) {
    const sym = rejectSymlinkSegments(checkPath);
    if (!sym.ok) {
      const err = 'error' in sym ? sym.error : 'SYMLINK_REJECTED';
      console.error(`[ARC-160 Acceptance] Path safety rejected: ${err}`);
      app.exit(52);
      return;
    }
  }

  for (const dir of [cfg.mainUserData, cfg.mainSessionData, cfg.mainLogsDir, cfg.mainCrashDumpsDir, cfg.evidenceDir, cfg.gateDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const activated = activateAcceptanceSession(cfg);
  if (!activated.ok) {
    const err = 'error' in activated ? activated.error : 'SESSION_ACTIVATION_FAILED';
    console.error(`[ARC-160 Acceptance] Session activation rejected: ${err}`);
    app.exit(53);
    return;
  }

  // Must happen BEFORE normal-app.bootstrap.ts calls requestSingleInstanceLock() and initPortablePaths().
  StorageManagerService.setDataDirForTests(cfg.mainUserData);
  app.setPath('userData', cfg.mainUserData);
  app.setPath('sessionData', cfg.mainSessionData);
  app.setPath('logs', cfg.mainLogsDir);
  app.setPath('crashDumps', cfg.mainCrashDumpsDir);

  const rootRes = qaCoordinator.setQaRootOverride(cfg.qaRoot);
  if (!rootRes.ok) {
    console.error(`[ARC-160 Acceptance] qaCoordinator.setQaRootOverride failed: ${rootRes.error}`);
    app.exit(54);
    return;
  }

  const wsRes = await qaCoordinator.setBoundWorkspaceForAcceptance(cfg.workspaceDir);
  if (!wsRes.ok) {
    console.error(`[ARC-160 Acceptance] setBoundWorkspaceForAcceptance failed: ${wsRes.error}`);
    app.exit(55);
    return;
  }

  installDialogCallCounters();

  try {
    controlServerHandle = await startAcceptanceControlServer(cfg);
  } catch (err) {
    console.error('[ARC-160 Acceptance] Failed to start control server:', err);
    app.exit(56);
    return;
  }

  app.on('will-quit', () => {
    if (controlServerHandle) {
      const handle = controlServerHandle;
      controlServerHandle = null;
      void handle.close();
    }
  });

  // Verify isolation was preserved after normal-app.bootstrap.ts calls initPortablePaths().
  void app.whenReady().then(() => {
    const actualUserData = path.resolve(app.getPath('userData'));
    const actualDataDir = path.resolve(StorageManagerService.getDataDir());
    const expected = path.resolve(cfg.mainUserData);
    if (actualUserData !== expected || actualDataDir !== expected) {
      console.error(
        `[ARC-160 Acceptance] Isolation invariant violated! expected=${expected}, userData=${actualUserData}, dataDir=${actualDataDir}`
      );
      app.exit(57);
    }
  });

  const { bootstrapNormalApp } = await import('../../../bootstrap/normal-app.bootstrap');
  bootstrapNormalApp({
    isQaTarget: false,
    mainEntryDir: options.mainEntryDir
  });
}
