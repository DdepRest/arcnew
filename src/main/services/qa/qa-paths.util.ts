import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface QaPaths {
  qaRoot: string;
  hostUserData: string;
  hostSessionData: string;
  hostRuntime: string;
  hostLockFile: string;
  hostLockMeta: string;
  hostRecoveryLock: string;
  hostSecretFile: string;
  targetsRoot: string;
  libraryRoot: string;
  runsDir: string;
  plansDir: string;
  scenariosDir: string;
  evidenceRoot: string;
  pipeName: string;
}

export function resolveQaRootDir(overrideDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (overrideDir && path.isAbsolute(overrideDir)) {
    return path.resolve(overrideDir);
  }
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      return path.join(path.resolve(localAppData), 'ARC', 'qa');
    }
    const appData = env.APPDATA?.trim();
    if (appData) {
      return path.join(path.resolve(appData), 'ARC', 'qa');
    }
    return path.join(os.homedir(), 'AppData', 'Local', 'ARC', 'qa');
  }
  const xdgState = env.XDG_STATE_HOME?.trim();
  if (xdgState && path.isAbsolute(xdgState)) {
    return path.join(path.resolve(xdgState), 'arc-qa');
  }
  return path.join(os.homedir(), '.local', 'state', 'arc-qa');
}

export function buildQaPipeName(qaRoot: string, userHint?: string): string {
  const identity = `${userHint ?? os.userInfo().username}:${path.resolve(qaRoot)}`;
  const hash = crypto.createHash('sha256').update(identity, 'utf8').digest('hex').slice(0, 24);
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\arc-qa-host-${hash}`;
  }
  return path.join(qaRoot, 'host', 'runtime', `qa-${hash.slice(0, 12)}.sock`);
}

export function getQaPaths(overrideDir?: string): QaPaths {
  const qaRoot = resolveQaRootDir(overrideDir);
  const hostRoot = path.join(qaRoot, 'host');
  const hostRuntime = path.join(hostRoot, 'runtime');
  const libraryRoot = path.join(qaRoot, 'library');

  return {
    qaRoot,
    hostUserData: path.join(hostRoot, 'userData'),
    hostSessionData: path.join(hostRoot, 'sessionData'),
    hostRuntime,
    hostLockFile: path.join(hostRuntime, 'host.lock'),
    hostLockMeta: path.join(hostRuntime, 'host-lock.json'),
    hostRecoveryLock: path.join(hostRuntime, 'host-recovery.lock'),
    hostSecretFile: path.join(hostRuntime, 'host.secret'),
    targetsRoot: path.join(qaRoot, 'targets'),
    libraryRoot,
    runsDir: path.join(libraryRoot, 'runs'),
    plansDir: path.join(libraryRoot, 'plans'),
    scenariosDir: path.join(libraryRoot, 'scenarios'),
    evidenceRoot: path.join(qaRoot, 'evidence'),
    pipeName: buildQaPipeName(qaRoot)
  };
}

export function getQaTargetProfilePaths(runId: string, qaRootOverride?: string): {
  targetRoot: string;
  userDataDir: string;
  sessionDataDir: string;
  logsDir: string;
  crashDumpsDir: string;
} {
  const paths = getQaPaths(qaRootOverride);
  const targetRoot = path.resolve(paths.targetsRoot, runId);
  return {
    targetRoot,
    userDataDir: path.join(targetRoot, 'userData'),
    sessionDataDir: path.join(targetRoot, 'sessionData'),
    logsDir: path.join(targetRoot, 'logs'),
    crashDumpsDir: path.join(targetRoot, 'crashDumps')
  };
}

export function isPathInsideOrEqual(candidate: string, base: string): boolean {
  const rel = path.relative(path.resolve(base), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function ensureQaDirectories(paths: QaPaths): void {
  const dirs = [
    paths.qaRoot,
    paths.hostUserData,
    paths.hostSessionData,
    paths.hostRuntime,
    paths.targetsRoot,
    paths.libraryRoot,
    paths.runsDir,
    paths.plansDir,
    paths.scenariosDir,
    paths.evidenceRoot
  ];
  const mode = process.platform === 'win32' ? undefined : 0o700;
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, ...(mode ? { mode } : {}) });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // Ignore on filesystems without chmod support
      }
    }
  }
}

export function validateStrictTargetIsolation(params: {
  runId: string;
  profileDir: string;
  qaRoot: string;
  mainDataDir?: string;
}): { ok: true; resolvedProfileDir: string } | { ok: false; error: string } {
  const { runId, profileDir, qaRoot, mainDataDir } = params;
  const expectedBase = path.resolve(qaRoot, 'targets', runId);
  const resolvedProfile = path.resolve(profileDir);

  if (!isPathInsideOrEqual(resolvedProfile, expectedBase)) {
    return { ok: false, error: 'TARGET_PROFILE_OUTSIDE_RUN_ROOT' };
  }
  const hostRoot = path.resolve(qaRoot, 'host');
  if (isPathInsideOrEqual(resolvedProfile, hostRoot) || isPathInsideOrEqual(hostRoot, resolvedProfile)) {
    return { ok: false, error: 'TARGET_PROFILE_OVERLAPS_HOST' };
  }
  if (mainDataDir) {
    const resolvedMain = path.resolve(mainDataDir);
    if (isPathInsideOrEqual(resolvedProfile, resolvedMain) || isPathInsideOrEqual(resolvedMain, resolvedProfile)) {
      return { ok: false, error: 'TARGET_PROFILE_OVERLAPS_MAIN_DATA' };
    }
  }
  if (fs.existsSync(resolvedProfile)) {
    try {
      const realProfile = fs.realpathSync(resolvedProfile);
      const realTargets = fs.existsSync(path.resolve(qaRoot, 'targets'))
        ? fs.realpathSync(path.resolve(qaRoot, 'targets'))
        : path.resolve(qaRoot, 'targets');
      if (!isPathInsideOrEqual(realProfile, realTargets)) {
        return { ok: false, error: 'TARGET_PROFILE_SYMLINK_ESCAPE' };
      }
    } catch {
      return { ok: false, error: 'TARGET_PROFILE_REALPATH_FAILED' };
    }
  }
  return { ok: true, resolvedProfileDir: resolvedProfile };
}
