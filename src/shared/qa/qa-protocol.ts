export const QA_PROTOCOL_VERSION = 1;
export const QA_MAX_FRAME_BYTES = 256 * 1024;
export const QA_HEARTBEAT_INTERVAL_MS = 10_000;
export const QA_HANDSHAKE_TIMEOUT_MS = 3_000;
export const QA_MAX_CONNECTIONS = 4;
export const QA_MAX_AUTH_FAILURES_PER_CONN = 3;
export const QA_MAX_AUTH_FAILURES_WINDOW = 10;
export const QA_AUTH_FAILURE_WINDOW_MS = 60_000;

export const QA_PIPE_ACL_LIMITATION_NOTE =
  'Node.js Named Pipe не задаёт нативный SDDL DACL без аддона; защита опирается на ACL каталога/host.secret (icacls), CSPRNG-токен и лимиты соединений.';

export type QaRpcMethod =
  | 'auth.hello'
  | 'host.ping'
  | 'host.status'
  | 'host.shutdown'
  | 'run.start'
  | 'run.cancel'
  | 'run.get'
  | 'run.list'
  | 'scenario.list'
  | 'scenario.promote';

export type QaEnvelope =
  | {
      version: 1;
      type: 'request';
      id: string;
      correlationId: string;
      method: QaRpcMethod;
      payload?: unknown;
      ts: string;
    }
  | {
      version: 1;
      type: 'response';
      id: string;
      correlationId: string;
      ok: boolean;
      result?: unknown;
      error?: string;
      message?: string;
      ts: string;
    }
  | {
      version: 1;
      type: 'event';
      id: string;
      correlationId: string;
      event: string;
      payload: unknown;
      ts: string;
    };

const VALID_METHODS: ReadonlySet<string> = new Set<QaRpcMethod>([
  'auth.hello',
  'host.ping',
  'host.status',
  'host.shutdown',
  'run.start',
  'run.cancel',
  'run.get',
  'run.list',
  'scenario.list',
  'scenario.promote'
]);

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

export function encodeQaFrame(envelope: QaEnvelope): { ok: true; data: string } | { ok: false; error: 'MESSAGE_TOO_LARGE' } {
  const json = JSON.stringify(envelope);
  if (Buffer.byteLength(json, 'utf8') + 1 > QA_MAX_FRAME_BYTES) {
    return { ok: false, error: 'MESSAGE_TOO_LARGE' };
  }
  return { ok: true, data: `${json}\n` };
}

export function decodeQaFrame(line: string): { ok: true; envelope: QaEnvelope } | { ok: false; error: 'MESSAGE_TOO_LARGE' | 'PROTOCOL_ERROR' } {
  if (Buffer.byteLength(line, 'utf8') > QA_MAX_FRAME_BYTES) {
    return { ok: false, error: 'MESSAGE_TOO_LARGE' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, error: 'PROTOCOL_ERROR' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'PROTOCOL_ERROR' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== QA_PROTOCOL_VERSION) return { ok: false, error: 'PROTOCOL_ERROR' };
  if (typeof obj.id !== 'string' || !ID_RE.test(obj.id)) return { ok: false, error: 'PROTOCOL_ERROR' };
  if (typeof obj.correlationId !== 'string' || !ID_RE.test(obj.correlationId)) return { ok: false, error: 'PROTOCOL_ERROR' };
  if (typeof obj.ts !== 'string' || obj.ts.length > 64) return { ok: false, error: 'PROTOCOL_ERROR' };

  if (obj.type === 'request') {
    if (typeof obj.method !== 'string' || !VALID_METHODS.has(obj.method)) return { ok: false, error: 'PROTOCOL_ERROR' };
    return { ok: true, envelope: obj as unknown as QaEnvelope };
  }
  if (obj.type === 'response') {
    if (typeof obj.ok !== 'boolean') return { ok: false, error: 'PROTOCOL_ERROR' };
    return { ok: true, envelope: obj as unknown as QaEnvelope };
  }
  if (obj.type === 'event') {
    if (typeof obj.event !== 'string' || obj.event.length === 0 || obj.event.length > 64) return { ok: false, error: 'PROTOCOL_ERROR' };
    return { ok: true, envelope: obj as unknown as QaEnvelope };
  }
  return { ok: false, error: 'PROTOCOL_ERROR' };
}
