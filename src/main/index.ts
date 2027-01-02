import { app } from 'electron';
import { parseArcStartupMode } from './bootstrap/startup-mode';

/**
 * Lightweight A.R.C. Electron startup dispatcher.
 * Statically imports zero heavy services so --arc-qa-host and --arc-qa-target
 * isolate paths, locks, and process lifetime before any service module loads.
 */
const parsed = parseArcStartupMode(process.argv);

if (!parsed.ok) {
  console.error(`[Startup] Invalid startup arguments: ${parsed.error}`);
  app.exit(2);
} else {
  const mode = parsed.mode;
  if (mode.kind === 'qa-host') {
    void import('./bootstrap/qa-host.bootstrap').then(({ bootstrapQaHost }) =>
      bootstrapQaHost({ qaRootOverride: mode.qaRootOverride })
    );
  } else if (mode.kind === 'qa-target') {
    void import('./bootstrap/qa-target.bootstrap').then(({ bootstrapQaTarget }) =>
      bootstrapQaTarget({
        runId: mode.runId,
        profileDir: mode.profileDir,
        qaRootOverride: mode.qaRootOverride,
        mainEntryDir: __dirname
      })
    );
  } else if (typeof __ARC_QA_ACCEPTANCE__ !== 'undefined' && __ARC_QA_ACCEPTANCE__ && process.argv.includes('--arc-acceptance-mode')) {
    void import('./services/qa/acceptance/acceptance-bootstrap').then(({ bootstrapAcceptanceMain }) =>
      bootstrapAcceptanceMain({ mainEntryDir: __dirname })
    );
  } else {
    void import('./bootstrap/normal-app.bootstrap').then(({ bootstrapNormalApp }) =>
      bootstrapNormalApp({ isQaTarget: false, mainEntryDir: __dirname })
    );
  }
}
