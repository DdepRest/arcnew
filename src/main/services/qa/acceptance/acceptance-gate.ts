import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  Arc160GateBinding,
  Arc160GateReadyRecord,
  Arc160GateReleaseRecord
} from '../../../../shared/qa/qa-acceptance-control';

export type AcceptanceGateWaitResult =
  | { ok: true; status: 'NOT_APPLICABLE' | 'RELEASED' }
  | { ok: false; status: 'ABORTED' | 'TIMEOUT' | 'INVALID_RELEASE' | 'WRITE_ERROR'; error: string };

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export interface AcceptanceGateStatusSnapshot {
  bound: boolean;
  waiting: boolean;
  runId: string | null;
  stepId: string | null;
  sessionId: string | null;
  readyFilePath: string | null;
  releaseFilePath: string | null;
  lastResult: string | null;
}

let activeBinding: Arc160GateBinding | null = null;
let boundSessionRunId: string | null = null;
let consumedSession = false;
let waitingNow = false;
let lastReadyPath: string | null = null;
let lastReleasePath: string | null = null;
let lastResult: string | null = null;

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

function timingSafeEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildGateFilePaths(gateDir: string, runId: string, stepId: string): { readyPath: string; releasePath: string } {
  if (!SAFE_SEGMENT_RE.test(runId) || !SAFE_SEGMENT_RE.test(stepId)) {
    throw new Error('INVALID_GATE_IDENTIFIER');
  }
  const base = path.resolve(gateDir);
  return {
    readyPath: path.join(base, `GATE_READY.${runId}.${stepId}.json`),
    releasePath: path.join(base, `GATE_RELEASE.${runId}.${stepId}.json`)
  };
}

export function bindAcceptanceGate(binding: Arc160GateBinding): { ok: true } | { ok: false; error: string } {
  if (!binding.campaignToken || !SAFE_SEGMENT_RE.test(binding.runId) || !SAFE_SEGMENT_RE.test(binding.stepId)) {
    return { ok: false, error: 'INVALID_GATE_BINDING' };
  }
  if (!path.isAbsolute(binding.gateDir)) {
    return { ok: false, error: 'INVALID_GATE_DIR' };
  }
  if (!Number.isInteger(binding.timeoutMs) || binding.timeoutMs < 100 || binding.timeoutMs > 600_000) {
    return { ok: false, error: 'INVALID_GATE_TIMEOUT' };
  }
  if (activeBinding) {
    return { ok: false, error: 'GATE_ALREADY_BOUND' };
  }
  activeBinding = { ...binding, gateDir: path.resolve(binding.gateDir) };
  lastResult = 'BOUND';
  return { ok: true };
}

export function readGateBindingFromEnv(env: NodeJS.ProcessEnv = process.env): Arc160GateBinding | null {
  const token = env.ARC160_GATE_TOKEN?.trim();
  const runId = env.ARC160_GATE_RUN_ID?.trim();
  const stepId = env.ARC160_GATE_STEP_ID?.trim();
  const sessionId = env.ARC160_GATE_SESSION_ID?.trim();
  const gateDir = env.ARC160_GATE_DIR?.trim();
  const timeoutRaw = Number(env.ARC160_GATE_TIMEOUT_MS ?? '60000');
  if (!token || !runId || !stepId || !sessionId || !gateDir) return null;
  if (!SAFE_SEGMENT_RE.test(runId) || !SAFE_SEGMENT_RE.test(stepId) || !SAFE_SEGMENT_RE.test(sessionId)) return null;
  if (!path.isAbsolute(gateDir)) return null;
  const timeoutMs = Number.isFinite(timeoutRaw) ? Math.min(Math.max(Math.round(timeoutRaw), 100), 600_000) : 60_000;
  return { campaignToken: token, runId, stepId, sessionId, gateDir: path.resolve(gateDir), timeoutMs };
}

export function clearAcceptanceGate(): void {
  activeBinding = null;
  boundSessionRunId = null;
  consumedSession = false;
  waitingNow = false;
  lastReadyPath = null;
  lastReleasePath = null;
  lastResult = null;
}

export function getAcceptanceGateStatus(): AcceptanceGateStatusSnapshot {
  return {
    bound: activeBinding !== null,
    waiting: waitingNow,
    runId: activeBinding?.runId ?? null,
    stepId: activeBinding?.stepId ?? null,
    sessionId: activeBinding?.sessionId ?? null,
    readyFilePath: lastReadyPath,
    releaseFilePath: lastReleasePath,
    lastResult
  };
}

export async function waitAtAcceptanceGate(params: {
  runId: string;
  stepId: string;
  hostInstanceId: string | null;
  targetPid: number;
  targetUserDataDir: string;
  runStatus: string;
  signal: AbortSignal;
  bindingOverride?: Arc160GateBinding;
  pollIntervalMs?: number;
}): Promise<AcceptanceGateWaitResult> {
  const binding = params.bindingOverride ?? activeBinding;
  if (!binding || consumedSession) {
    return { ok: true, status: 'NOT_APPLICABLE' };
  }
  if (params.stepId !== binding.stepId) {
    return { ok: true, status: 'NOT_APPLICABLE' };
  }
  let effectiveRunId = params.runId;
  if (binding.runId === 'BIND_FIRST_RUN') {
    if (boundSessionRunId === null) {
      boundSessionRunId = params.runId;
    } else if (boundSessionRunId !== params.runId) {
      return { ok: true, status: 'NOT_APPLICABLE' };
    }
    effectiveRunId = boundSessionRunId;
  } else if (params.runId !== binding.runId) {
    return { ok: true, status: 'NOT_APPLICABLE' };
  }
  consumedSession = true;

  let readyPath: string;
  let releasePath: string;
  try {
    const paths = buildGateFilePaths(binding.gateDir, effectiveRunId, binding.stepId);
    readyPath = paths.readyPath;
    releasePath = paths.releasePath;
    lastReadyPath = readyPath;
    lastReleasePath = releasePath;

    const readyRecord: Arc160GateReadyRecord = {
      schemaVersion: 1,
      campaignToken: binding.campaignToken,
      sessionId: binding.sessionId,
      runId: effectiveRunId,
      stepId: params.stepId,
      hostPid: process.pid,
      hostInstanceId: params.hostInstanceId,
      targetPid: params.targetPid,
      targetUserDataDir: params.targetUserDataDir,
      runStatus: params.runStatus,
      createdAt: new Date().toISOString()
    };
    writeJsonAtomic(readyPath, readyRecord);
  } catch (err) {
    lastResult = 'WRITE_ERROR';
    return {
      ok: false,
      status: 'WRITE_ERROR',
      error: err instanceof Error ? err.message : 'GATE_READY_WRITE_FAILED'
    };
  }

  waitingNow = true;
  lastResult = 'WAITING';
  const deadline = Date.now() + binding.timeoutMs;
  const pollMs = Math.max(20, Math.min(params.pollIntervalMs ?? 50, 500));

  try {
    while (Date.now() < deadline) {
      if (params.signal.aborted) {
        lastResult = 'ABORTED';
        return { ok: false, status: 'ABORTED', error: 'GATE_ABORTED_BY_SIGNAL' };
      }
      if (fs.existsSync(releasePath)) {
        let parsed: Arc160GateReleaseRecord;
        try {
          parsed = JSON.parse(fs.readFileSync(releasePath, 'utf8')) as Arc160GateReleaseRecord;
        } catch {
          lastResult = 'INVALID_RELEASE';
          return { ok: false, status: 'INVALID_RELEASE', error: 'GATE_RELEASE_MALFORMED_JSON' };
        }
        const tokenOk = typeof parsed.campaignToken === 'string' && timingSafeEquals(binding.campaignToken, parsed.campaignToken);
        const identityOk =
          parsed.schemaVersion === 1 &&
          parsed.sessionId === binding.sessionId &&
          parsed.runId === effectiveRunId &&
          parsed.stepId === binding.stepId;
        if (!tokenOk || !identityOk) {
          lastResult = 'INVALID_RELEASE';
          return { ok: false, status: 'INVALID_RELEASE', error: 'GATE_RELEASE_IDENTITY_MISMATCH' };
        }
        if (parsed.action === 'abort') {
          lastResult = 'ABORTED';
          return { ok: false, status: 'ABORTED', error: parsed.reason || 'GATE_ABORTED_BY_SUPERVISOR' };
        }
        if (parsed.action === 'release') {
          lastResult = 'RELEASED';
          return { ok: true, status: 'RELEASED' };
        }
        lastResult = 'INVALID_RELEASE';
        return { ok: false, status: 'INVALID_RELEASE', error: 'GATE_RELEASE_INVALID_ACTION' };
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pollMs);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        params.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    lastResult = 'TIMEOUT';
    return { ok: false, status: 'TIMEOUT', error: 'GATE_WAIT_TIMEOUT' };
  } finally {
    waitingNow = false;
  }
}
