import { app } from 'electron';
import { ensureQaDirectories, getQaPaths } from '../services/qa/qa-paths.util';
import { applyRestrictiveQaAcl } from '../services/qa/qa-acl.util';
import { startQaHostServer } from '../services/qa/qa-host-server';

export interface QaHostBootstrapArgs {
  qaRootOverride?: string;
}

/**
 * Independent headless QA Host process bootstrap:
 * - No BrowserWindow, no normal arc.db, no initPortablePaths
 * - No TTS, STT, VK WS, objective seeding, macro/trash schedulers
 * - No normal application single-instance lock
 */
export async function bootstrapQaHost(args: QaHostBootstrapArgs): Promise<void> {
  const paths = getQaPaths(args.qaRootOverride);
  ensureQaDirectories(paths);

  // Set strictly isolated Host Electron paths before any ready event.
  app.setPath('userData', paths.hostUserData);
  app.setPath('sessionData', paths.hostSessionData);

  const aclRes = await applyRestrictiveQaAcl(paths.qaRoot, 'directory');
  if (!aclRes.ok) {
    const aclErr = aclRes as { ok: false; error: 'HOST_ACL_FAILED'; reason: string };
    console.error(`[QA Host] ACL hardening failed: ${aclErr.error} (${aclErr.reason})`);
    app.exit(43);
    return;
  }

  // Keep headless Electron process alive without creating any windows.
  app.on('window-all-closed', () => {});

  await app.whenReady();
  const res = await startQaHostServer({
    paths,
    onRequestExit: (code) => app.exit(code)
  });

  if (!res.ok) {
    const fail = res as { ok: false; reason: string };
    if (fail.reason === 'ALREADY_RUNNING') {
      app.exit(0);
      return;
    }
    console.error(`[QA Host] Failed to start server: ${fail.reason}`);
    app.exit(44);
  }
}
