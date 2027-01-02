import * as path from 'path';
import type { QaPaths } from '../../src/main/services/qa/qa-paths.util';
import { buildQaPipeName } from '../../src/main/services/qa/qa-paths.util';

export function buildQaPathsFromRoot(qaRoot: string): QaPaths {
  const resolved = path.resolve(qaRoot);
  const hostRoot = path.join(resolved, 'host');
  const hostRuntime = path.join(hostRoot, 'runtime');
  const libraryRoot = path.join(resolved, 'library');
  return {
    qaRoot: resolved,
    hostUserData: path.join(hostRoot, 'userData'),
    hostSessionData: path.join(hostRoot, 'sessionData'),
    hostRuntime,
    hostLockFile: path.join(hostRuntime, 'host.lock'),
    hostLockMeta: path.join(hostRuntime, 'host-lock.json'),
    hostRecoveryLock: path.join(hostRuntime, 'host-recovery.lock'),
    hostSecretFile: path.join(hostRuntime, 'host.secret'),
    targetsRoot: path.join(resolved, 'targets'),
    libraryRoot,
    runsDir: path.join(libraryRoot, 'runs'),
    plansDir: path.join(libraryRoot, 'plans'),
    scenariosDir: path.join(libraryRoot, 'scenarios'),
    evidenceRoot: path.join(resolved, 'evidence'),
    pipeName: buildQaPipeName(resolved)
  };
}
