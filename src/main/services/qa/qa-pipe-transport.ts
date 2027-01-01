import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import {
  decodeQaFrame,
  encodeQaFrame,
  QA_AUTH_FAILURE_WINDOW_MS,
  QA_HANDSHAKE_TIMEOUT_MS,
  QA_MAX_AUTH_FAILURES_PER_CONN,
  QA_MAX_AUTH_FAILURES_WINDOW,
  QA_MAX_CONNECTIONS,
  QA_MAX_FRAME_BYTES,
  QA_PROTOCOL_VERSION,
  type QaEnvelope,
  type QaRpcMethod
} from '../../../shared/qa/qa-protocol';

export interface QaPipeServerOptions {
  pipeName: string;
  instanceId: string;
  token: string;
  onRequest: (method: QaRpcMethod, payload: unknown, correlationId: string) => Promise<{ ok: true; result?: unknown } | { ok: false; error: string; message?: string }>;
}

export interface QaPipeServerHandle {
  broadcastEvent: (event: string, payload: unknown) => void;
  close: () => Promise<void>;
  getConnectionCount: () => number;
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function writeEnvelope(socket: net.Socket, envelope: QaEnvelope): void {
  if (socket.destroyed || !socket.writable) return;
  const encoded = encodeQaFrame(envelope);
  if (!encoded.ok) return;
  socket.write(encoded.data);
}

export async function startQaPipeServer(options: QaPipeServerOptions): Promise<QaPipeServerHandle> {
  if (process.platform !== 'win32') {
    try {
      if (fs.existsSync(options.pipeName)) fs.unlinkSync(options.pipeName);
    } catch {
      // Ignore unlink race
    }
  }

  const sockets = new Set<net.Socket>();
  const authedSockets = new Set<net.Socket>();
  const authFailures: number[] = [];

  const pruneAuthFailures = () => {
    const cutoff = Date.now() - QA_AUTH_FAILURE_WINDOW_MS;
    while (authFailures.length > 0 && authFailures[0] < cutoff) {
      authFailures.shift();
    }
  };

  const server = net.createServer((socket) => {
    if (sockets.size >= QA_MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    let authenticated = false;
    let connAuthFailures = 0;
    let buffer = '';

    const handshakeTimer = setTimeout(() => {
      if (!authenticated) socket.destroy();
    }, QA_HANDSHAKE_TIMEOUT_MS);

    const respondError = (id: string, correlationId: string, error: string, message?: string) => {
      writeEnvelope(socket, {
        version: QA_PROTOCOL_VERSION,
        type: 'response',
        id,
        correlationId,
        ok: false,
        error,
        ...(message ? { message } : {}),
        ts: new Date().toISOString()
      });
    };

    const handleLine = async (line: string) => {
      const decoded = decodeQaFrame(line);
      if (!decoded.ok) {
        const err = (decoded as { ok: false; error: 'MESSAGE_TOO_LARGE' | 'PROTOCOL_ERROR' }).error;
        respondError('err', 'err', err);
        if (err === 'MESSAGE_TOO_LARGE') socket.destroy();
        return;
      }
      const msg = decoded.envelope;
      if (msg.type !== 'request') return;

      if (!authenticated) {
        if (msg.method !== 'auth.hello') {
          respondError(msg.id, msg.correlationId, 'UNAUTHORIZED');
          return;
        }
        pruneAuthFailures();
        if (authFailures.length >= QA_MAX_AUTH_FAILURES_WINDOW) {
          respondError(msg.id, msg.correlationId, 'AUTH_RATE_LIMITED');
          socket.destroy();
          return;
        }
        const p = (msg.payload ?? {}) as { token?: unknown; instanceId?: unknown; protocolVersion?: unknown };
        if (p.protocolVersion !== QA_PROTOCOL_VERSION) {
          connAuthFailures++;
          authFailures.push(Date.now());
          respondError(msg.id, msg.correlationId, 'PROTOCOL_ERROR');
          if (connAuthFailures >= QA_MAX_AUTH_FAILURES_PER_CONN) socket.destroy();
          return;
        }
        if (typeof p.instanceId !== 'string' || p.instanceId !== options.instanceId) {
          connAuthFailures++;
          authFailures.push(Date.now());
          respondError(msg.id, msg.correlationId, 'STALE_TOKEN');
          if (connAuthFailures >= QA_MAX_AUTH_FAILURES_PER_CONN) socket.destroy();
          return;
        }
        if (typeof p.token !== 'string' || !timingSafeTokenMatch(options.token, p.token)) {
          connAuthFailures++;
          authFailures.push(Date.now());
          respondError(msg.id, msg.correlationId, 'UNAUTHORIZED');
          if (connAuthFailures >= QA_MAX_AUTH_FAILURES_PER_CONN) socket.destroy();
          return;
        }
        authenticated = true;
        clearTimeout(handshakeTimer);
        authedSockets.add(socket);
        writeEnvelope(socket, {
          version: QA_PROTOCOL_VERSION,
          type: 'response',
          id: msg.id,
          correlationId: msg.correlationId,
          ok: true,
          result: { instanceId: options.instanceId, protocolVersion: QA_PROTOCOL_VERSION },
          ts: new Date().toISOString()
        });
        return;
      }

      if (msg.method === 'auth.hello') {
        writeEnvelope(socket, {
          version: QA_PROTOCOL_VERSION,
          type: 'response',
          id: msg.id,
          correlationId: msg.correlationId,
          ok: true,
          result: { instanceId: options.instanceId, protocolVersion: QA_PROTOCOL_VERSION },
          ts: new Date().toISOString()
        });
        return;
      }

      try {
        const res = await options.onRequest(msg.method, msg.payload, msg.correlationId);
        if (res.ok) {
          writeEnvelope(socket, {
            version: QA_PROTOCOL_VERSION,
            type: 'response',
            id: msg.id,
            correlationId: msg.correlationId,
            ok: true,
            result: res.result,
            ts: new Date().toISOString()
          });
        } else {
          const fail = res as { ok: false; error: string; message?: string };
          respondError(msg.id, msg.correlationId, fail.error, fail.message);
        }
      } catch (err) {
        respondError(msg.id, msg.correlationId, 'PROTOCOL_ERROR', err instanceof Error ? err.message : 'Handler failed');
      }
    };

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > QA_MAX_FRAME_BYTES * 2) {
        socket.destroy();
        return;
      }
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) void handleLine(line);
        idx = buffer.indexOf('\n');
      }
    });

    const cleanup = () => {
      clearTimeout(handshakeTimer);
      sockets.delete(socket);
      authedSockets.delete(socket);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(options.pipeName, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });

  return {
    broadcastEvent: (event: string, payload: unknown) => {
      const env: QaEnvelope = {
        version: QA_PROTOCOL_VERSION,
        type: 'event',
        id: crypto.randomUUID(),
        correlationId: crypto.randomUUID(),
        event,
        payload,
        ts: new Date().toISOString()
      };
      for (const s of authedSockets) writeEnvelope(s, env);
    },
    getConnectionCount: () => sockets.size,
    close: async () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
      authedSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') {
        try { if (fs.existsSync(options.pipeName)) fs.unlinkSync(options.pipeName); } catch {}
      }
    }
  };
}
