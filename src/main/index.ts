import { app } from 'electron';
import {
  acquireMaintenanceLease,
  type ArcMaintenanceMode
} from './bootstrap/maintenance-lock.util';
import { parseArcStartupMode } from './bootstrap/startup-mode';

/**
 * Lightweight A.R.C. Electron startup dispatcher.
 * Acquires the shared maintenance lease before importing any bootstrap module
 * or heavy service across normal, qa-target, qa-host and acceptance modes.
 */
async function startArcMain(): Promise<void> {
  const parsed = parseArcStartupMode(process.argv);
  if (!parsed.ok) {
    console.error(`[Startup] Invalid startup arguments: ${parsed.error}`);
    app.exit(2);
    return;
  }

  const mode = parsed.mode;
  const isAcceptanceMode =
    mode.kind === 'normal' &&
    typeof __ARC_QA_ACCEPTANCE__ !== 'undefined' &&
    __ARC_QA_ACCEPTANCE__ &&
    process.argv.includes('--arc-acceptance-mode');

  const maintenanceMode: ArcMaintenanceMode = isAcceptanceMode ? 'acceptance' : mode.kind;
  const leaseResult = await acquireMaintenanceLease({
    mode: maintenanceMode,
    execPath: process.execPath
  });

  if (!leaseResult.ok) {
    const fail = leaseResult as { ok: false; exitCode: number; reason: string };
    console.error(`[MaintenanceLock] Startup blocked (${fail.reason}). Exiting with code ${fail.exitCode}.`);
    app.exit(fail.exitCode);
    return;
  }

  const releaseLease = leaseResult.release;
  app.once('will-quit', releaseLease);
  process.once('exit', releaseLease);
  process.once('SIGINT', () => {
    releaseLease();
    app.exit(130);
  });
  process.once('SIGTERM', () => {
    releaseLease();
    app.exit(143);
  });

  try {
    if (mode.kind === 'qa-host') {
      const { bootstrapQaHost } = await import('./bootstrap/qa-host.bootstrap');
      await bootstrapQaHost({ qaRootOverride: mode.qaRootOverride });
    } else if (mode.kind === 'qa-target') {
      const { bootstrapQaTarget } = await import('./bootstrap/qa-target.bootstrap');
      await bootstrapQaTarget({
        runId: mode.runId,
        profileDir: mode.profileDir,
        qaRootOverride: mode.qaRootOverride,
        mainEntryDir: __dirname
      });
    } else if (isAcceptanceMode) {
      const { bootstrapAcceptanceMain } = await import('./services/qa/acceptance/acceptance-bootstrap');
      await bootstrapAcceptanceMain({ mainEntryDir: __dirname });
    } else {
      const { bootstrapNormalApp } = await import('./bootstrap/normal-app.bootstrap');
      bootstrapNormalApp({ isQaTarget: false, mainEntryDir: __dirname });
    }
  } catch (err) {
    releaseLease();
    console.error('[Startup] Bootstrap failed:', err);
    app.exit(1);
  }
}

void startArcMain();
