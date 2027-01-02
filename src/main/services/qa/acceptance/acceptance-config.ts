import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isPathInsideOrEqual } from '../qa-paths.util';

export interface AcceptanceModeConfig {
  campaignId: string;
  campaignToken: string;
  campaignRoot: string;
  qaRoot: string;
  mainUserData: string;
  mainSessionData: string;
  mainLogsDir: string;
  mainCrashDumpsDir: string;
  workspaceDir: string;
  controlMetaPath: string;
  gateDir: string;
  probePreloadPath: string;
  evidenceDir: string;
}

export interface AcceptanceSessionContext {
  config: AcceptanceModeConfig;
  activatedAt: string;
  workspaceBoundOnce: boolean;
  dialogCallCount: number;
  lastControlAt: string | null;
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/;
const TOKEN_RE = /^[A-Fa-f0-9]{32,128}$/;

let activeSession: AcceptanceSessionContext | null = null;

function readFlag(argv: readonly string[], prefix: string): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

function assertAbsoluteCleanPath(raw: string | undefined, name: string): { ok: true; value: string } | { ok: false; error: string } {
  if (!raw || !raw.trim() || raw.includes('\0') || !path.isAbsolute(raw)) {
    return { ok: false, error: `INVALID_${name}` };
  }
  return { ok: true, value: path.resolve(raw) };
}

function pathsOverlap(a: string, b: string): boolean {
  return isPathInsideOrEqual(a, b) || isPathInsideOrEqual(b, a);
}

export function getDefaultProdPaths(execPath: string = process.execPath, env: NodeJS.ProcessEnv = process.env): string[] {
  const results = new Set<string>();
  results.add(path.resolve(path.dirname(execPath), 'data'));
  if (env.LOCALAPPDATA?.trim()) {
    results.add(path.resolve(env.LOCALAPPDATA.trim(), 'ARC', 'qa'));
  }
  if (env.APPDATA?.trim()) {
    results.add(path.resolve(env.APPDATA.trim(), 'a.r.c.'));
    results.add(path.resolve(env.APPDATA.trim(), 'A.R.C.'));
  }
  results.add(path.resolve(os.homedir(), '.local', 'state', 'arc-qa'));
  return [...results];
}

export function parseAcceptanceModeArgs(
  argv: readonly string[],
  options?: { execPath?: string; env?: NodeJS.ProcessEnv }
): { ok: true; config: AcceptanceModeConfig } | { ok: false; error: string } {
  if (!argv.includes('--arc-acceptance-mode')) {
    return { ok: false, error: 'ACCEPTANCE_FLAG_MISSING' };
  }
  const campaignId = readFlag(argv, '--arc-acceptance-campaign-id=') ?? '';
  if (!SAFE_ID_RE.test(campaignId)) {
    return { ok: false, error: 'INVALID_CAMPAIGN_ID' };
  }
  const campaignToken = readFlag(argv, '--arc-acceptance-token=') ?? '';
  if (!TOKEN_RE.test(campaignToken)) {
    return { ok: false, error: 'INVALID_CAMPAIGN_TOKEN' };
  }

  const campaignRootRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-campaign-root='), 'CAMPAIGN_ROOT');
  if (!campaignRootRes.ok) return { ok: false, error: 'error' in campaignRootRes ? campaignRootRes.error : 'INVALID_CAMPAIGN_ROOT' };
  const qaRootRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-qa-root='), 'QA_ROOT');
  if (!qaRootRes.ok) return { ok: false, error: 'error' in qaRootRes ? qaRootRes.error : 'INVALID_QA_ROOT' };
  const mainUserDataRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-main-user-data='), 'MAIN_USER_DATA');
  if (!mainUserDataRes.ok) return { ok: false, error: 'error' in mainUserDataRes ? mainUserDataRes.error : 'INVALID_MAIN_USER_DATA' };
  const mainSessionDataRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-main-session-data='), 'MAIN_SESSION_DATA');
  if (!mainSessionDataRes.ok) return { ok: false, error: 'error' in mainSessionDataRes ? mainSessionDataRes.error : 'INVALID_MAIN_SESSION_DATA' };
  const workspaceRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-workspace='), 'WORKSPACE_DIR');
  if (!workspaceRes.ok) return { ok: false, error: 'error' in workspaceRes ? workspaceRes.error : 'INVALID_WORKSPACE_DIR' };
  const controlMetaRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-control-meta='), 'CONTROL_META_PATH');
  if (!controlMetaRes.ok) return { ok: false, error: 'error' in controlMetaRes ? controlMetaRes.error : 'INVALID_CONTROL_META_PATH' };
  const gateDirRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-gate-dir='), 'GATE_DIR');
  if (!gateDirRes.ok) return { ok: false, error: 'error' in gateDirRes ? gateDirRes.error : 'INVALID_GATE_DIR' };
  const probePreloadRes = assertAbsoluteCleanPath(readFlag(argv, '--arc-acceptance-probe-preload='), 'PROBE_PRELOAD_PATH');
  if (!probePreloadRes.ok) return { ok: false, error: 'error' in probePreloadRes ? probePreloadRes.error : 'INVALID_PROBE_PRELOAD_PATH' };

  const campaignRoot = campaignRootRes.value;
  const isolatedPaths = [
    qaRootRes.value,
    mainUserDataRes.value,
    mainSessionDataRes.value,
    workspaceRes.value,
    controlMetaRes.value,
    gateDirRes.value
  ];
  for (const p of isolatedPaths) {
    if (!isPathInsideOrEqual(p, campaignRoot)) {
      return { ok: false, error: 'ACCEPTANCE_PATH_OUTSIDE_CAMPAIGN_ROOT' };
    }
  }

  const prodPaths = getDefaultProdPaths(options?.execPath, options?.env);
  for (const p of [qaRootRes.value, mainUserDataRes.value, mainSessionDataRes.value]) {
    for (const prod of prodPaths) {
      if (pathsOverlap(p, prod)) {
        return { ok: false, error: 'ACCEPTANCE_PATH_OVERLAPS_PRODUCTION' };
      }
    }
  }

  const mainRoot = path.dirname(mainUserDataRes.value);
  return {
    ok: true,
    config: {
      campaignId,
      campaignToken,
      campaignRoot,
      qaRoot: qaRootRes.value,
      mainUserData: mainUserDataRes.value,
      mainSessionData: mainSessionDataRes.value,
      mainLogsDir: path.join(mainRoot, 'logs'),
      mainCrashDumpsDir: path.join(mainRoot, 'crashDumps'),
      workspaceDir: workspaceRes.value,
      controlMetaPath: controlMetaRes.value,
      gateDir: gateDirRes.value,
      probePreloadPath: probePreloadRes.value,
      evidenceDir: path.join(campaignRoot, 'evidence')
    }
  };
}

export function rejectSymlinkSegments(targetPath: string): { ok: true } | { ok: false; error: string } {
  const resolved = path.resolve(targetPath);
  const parts = resolved.split(path.sep);
  let cursor = resolved.startsWith(path.sep) ? path.sep : (parts[0] + path.sep);
  const startIdx = resolved.startsWith(path.sep) ? 1 : 1;
  for (let i = startIdx; i < parts.length; i++) {
    if (!parts[i]) continue;
    cursor = path.join(cursor, parts[i]);
    if (!fs.existsSync(cursor)) break;
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        return { ok: false, error: `SYMLINK_REJECTED:${cursor}` };
      }
    } catch {
      return { ok: false, error: `STAT_FAILED:${cursor}` };
    }
  }
  return { ok: true };
}

export function activateAcceptanceSession(config: AcceptanceModeConfig): { ok: true; session: AcceptanceSessionContext } | { ok: false; error: string } {
  if (activeSession) {
    return { ok: false, error: 'ACCEPTANCE_SESSION_ALREADY_ACTIVE' };
  }
  activeSession = {
    config,
    activatedAt: new Date().toISOString(),
    workspaceBoundOnce: false,
    dialogCallCount: 0,
    lastControlAt: null
  };
  return { ok: true, session: activeSession };
}

export function getActiveAcceptanceSession(): AcceptanceSessionContext | null {
  return activeSession;
}

export function isAcceptanceSessionActive(): boolean {
  return activeSession !== null;
}

export function markAcceptanceWorkspaceBound(): { ok: true } | { ok: false; error: string } {
  if (!activeSession) return { ok: false, error: 'ACCEPTANCE_SESSION_NOT_ACTIVE' };
  if (activeSession.workspaceBoundOnce) return { ok: false, error: 'ACCEPTANCE_WORKSPACE_ALREADY_BOUND' };
  activeSession.workspaceBoundOnce = true;
  return { ok: true };
}

export function recordAcceptanceDialogCall(): void {
  if (activeSession) {
    activeSession.dialogCallCount += 1;
  }
}

export function validateAcceptanceWorkspacePath(workspaceDir: string): { ok: true; resolved: string } | { ok: false; error: string } {
  if (!activeSession) return { ok: false, error: 'ACCEPTANCE_SESSION_NOT_ACTIVE' };
  const abs = assertAbsoluteCleanPath(workspaceDir, 'WORKSPACE_DIR');
  if (!abs.ok) return { ok: false, error: 'error' in abs ? abs.error : 'INVALID_WORKSPACE_DIR' };
  if (!isPathInsideOrEqual(abs.value, activeSession.config.campaignRoot)) {
    return { ok: false, error: 'ACCEPTANCE_WORKSPACE_OUTSIDE_CAMPAIGN' };
  }
  if (path.resolve(abs.value) !== path.resolve(activeSession.config.workspaceDir)) {
    return { ok: false, error: 'ACCEPTANCE_WORKSPACE_MISMATCH' };
  }
  const sym = rejectSymlinkSegments(abs.value);
  if (!sym.ok) return { ok: false, error: 'error' in sym ? sym.error : 'SYMLINK_REJECTED' };
  return { ok: true, resolved: abs.value };
}

export function clearAcceptanceSessionForTests(): void {
  activeSession = null;
}
