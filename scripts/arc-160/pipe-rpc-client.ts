import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import {
  decodeQaFrame,
  encodeQaFrame,
  QA_PROTOCOL_VERSION,
  type QaEnvelope,
  type QaRpcMethod
} from '../../src/shared/qa/qa-protocol';
import type { QaPaths } from '../../src/main/services/qa/qa-paths.util';
import type { QaHostLockMeta } from '../../src/main/services/qa/qa-host-lock';

export interface HostSecretData {
  instanceId: string;
  token: string;
  issuedAt: string;
  expiresAt: string;
}

export function readQaHostMeta(paths: QaPaths): QaHostLockMeta | null {
  try {
    if (!fs.existsSync(paths.hostLockMeta)) return null;
    const raw = JSON.parse(fs.readFileSync(paths.hostLockMeta, 'utf8'));
    if (!raw || typeof raw.instanceId !== 'string' || !Number.isInteger(raw.pid) || typeof raw.pipeName !== 'string') {
      return null;
    }
    return raw as QaHostLockMeta;
  } catch {
    return null;
  }
}

export function readQaHostSecret(paths: QaPaths): HostSecretData | null {
  try {
    if (!fs.existsSync(paths.hostSecretFile)) return null;
    const raw = JSON.parse(fs.readFileSync(paths.hostSecretFile, 'utf8'));
    if (!raw || typeof raw.instanceId !== 'string' || typeof raw.token !== 'string') return null;
    return raw as HostSecretData;
  } catch {
    return null;
  }
}

export class Arc160PipeRpcClient {
  private socket: net.Socket | null = null;
  private buffer = '';
  private pending = new Map<string, { resolve: (v: { ok: true; result?: unknown } | { ok: false; error: string; message?: string }) => void; timer: NodeJS.Timeout }>();

  public async connectAndAuth(
    paths: QaPaths,
    options?: { tokenOverride?: string; protocolVersionOverride?: number; timeoutMs?: number }
  ): Promise<{ ok: true; meta: QaHostLockMeta } | { ok: false; error: string; meta?: QaHostLockMeta }> {
    this.disconnect();
    const meta = readQaHostMeta(paths);
    if (!meta) return { ok: false, error: 'HOST_LOCK_META_MISSING' };
    const secret = readQaHostSecret(paths);
    if (!secret || secret.instanceId !== meta.instanceId) {
      return { ok: false, error: 'HOST_SECRET_MISSING_OR_STALE', meta };
    }

    const timeoutMs = options?.timeoutMs ?? 4_000;
    const socket = await new Promise<net.Socket | null>((resolve) => {
      const s = net.createConnection(meta.pipeName);
      const timer = setTimeout(() => {
        s.destroy();
        resolve(null);
      }, timeoutMs);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    if (!socket) return { ok: false, error: 'PIPE_CONNECT_FAILED', meta };

    this.socket = socket;
    this.buffer = '';
    socket.on('data', (chunk: Buffer) => this.handleData(chunk));
    socket.on('close', () => this.rejectAll('DISCONNECTED'));
    socket.on('error', () => this.rejectAll('PIPE_ERROR'));

    const res = await this.sendRawEnvelope(
      {
        version: (options?.protocolVersionOverride ?? QA_PROTOCOL_VERSION) as 1,
        type: 'request',
        id: crypto.randomUUID(),
        correlationId: crypto.randomUUID(),
        method: 'auth.hello',
        payload: {
          protocolVersion: options?.protocolVersionOverride ?? QA_PROTOCOL_VERSION,
          instanceId: meta.instanceId,
          token: options?.tokenOverride ?? secret.token
        },
        ts: new Date().toISOString()
      },
      timeoutMs
    );
    if (!res.ok) {
      this.disconnect();
      return { ok: false, error: 'error' in res ? res.error : 'AUTH_FAILED', meta };
    }
    return { ok: true, meta };
  }

  public async call(
    method: QaRpcMethod,
    payload?: unknown,
    timeoutMs = 15_000
  ): Promise<{ ok: true; result?: unknown } | { ok: false; error: string; message?: string }> {
    return this.sendRawEnvelope(
      {
        version: QA_PROTOCOL_VERSION,
        type: 'request',
        id: crypto.randomUUID(),
        correlationId: crypto.randomUUID(),
        method,
        payload,
        ts: new Date().toISOString()
      },
      timeoutMs
    );
  }

  public async sendRawEnvelope(
    envelope: QaEnvelope,
    timeoutMs = 10_000
  ): Promise<{ ok: true; result?: unknown } | { ok: false; error: string; message?: string }> {
    if (!this.socket || this.socket.destroyed) return { ok: false, error: 'NOT_CONNECTED' };
    const encoded = encodeQaFrame(envelope);
    if (!encoded.ok) return { ok: false, error: 'error' in encoded ? encoded.error : 'ENCODE_ERROR' };
    const id = envelope.id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'RPC_TIMEOUT' });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.socket!.write(encoded.data);
    });
  }

  public async sendRawLine(rawLine: string, waitMs = 1500): Promise<string | null> {
    if (!this.socket || this.socket.destroyed) return null;
    return new Promise((resolve) => {
      let settled = false;
      const done = (val: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.socket?.removeListener('data', onData);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), waitMs);
      const onData = (chunk: Buffer) => done(chunk.toString('utf8').trim());
      this.socket!.once('data', onData);
      this.socket!.write(`${rawLine}\n`);
    });
  }

  public destroySocketAbruptly(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    this.rejectAll('DISCONNECTED');
  }

  public disconnect(): void {
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      s.removeAllListeners();
      s.destroy();
    }
    this.rejectAll('DISCONNECTED');
  }

  private rejectAll(reason: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: reason });
    }
    this.pending.clear();
  }

  private handleData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let idx = this.buffer.indexOf('\n');
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.length > 0) {
        const decoded = decodeQaFrame(line);
        if (decoded.ok && decoded.envelope.type === 'response') {
          const entry = this.pending.get(decoded.envelope.id);
          if (entry) {
            this.pending.delete(decoded.envelope.id);
            clearTimeout(entry.timer);
            if (decoded.envelope.ok) entry.resolve({ ok: true, result: decoded.envelope.result });
            else entry.resolve({ ok: false, error: decoded.envelope.error || 'PROTOCOL_ERROR', message: decoded.envelope.message });
          }
        }
      }
      idx = this.buffer.indexOf('\n');
    }
  }
}
