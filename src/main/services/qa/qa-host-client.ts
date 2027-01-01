import * as crypto from 'crypto';
import * as net from 'net';
import {
  decodeQaFrame,
  encodeQaFrame,
  QA_HEARTBEAT_INTERVAL_MS,
  QA_MAX_FRAME_BYTES,
  QA_PIPE_ACL_LIMITATION_NOTE,
  QA_PROTOCOL_VERSION,
  type QaEnvelope,
  type QaRpcMethod
} from '../../../shared/qa/qa-protocol';
import type { QaHostStatusSnapshot } from '../../../shared/qa/qa.types';
import type { QaPaths } from './qa-paths.util';
import { defaultIsPidAlive, readHostLockMeta, readHostSecret } from './qa-host-lock';

type PendingRpc = {
  resolve: (val: { ok: true; result?: unknown } | { ok: false; error: string; message?: string }) => void;
  timer: NodeJS.Timeout;
};

export interface QaHostClientOptions {
  paths: QaPaths;
  onEvent?: (event: string, payload: unknown) => void;
  onStatusChange?: (status: QaHostStatusSnapshot) => void;
  heartbeatIntervalMs?: number;
}

export class QaHostClient {
  private socket: net.Socket | null = null;
  private pending = new Map<string, PendingRpc>();
  private buffer = '';
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private instanceId: string | undefined;
  private lastHeartbeatAt: string | undefined;
  private status: QaHostStatusSnapshot = {
    state: 'STOPPED',
    protocolVersion: QA_PROTOCOL_VERSION,
    pipeAclLimitationNote: QA_PIPE_ACL_LIMITATION_NOTE
  };

  constructor(private readonly options: QaHostClientOptions) {}

  public getStatus(): QaHostStatusSnapshot {
    return { ...this.status };
  }

  private updateStatus(partial: Partial<QaHostStatusSnapshot>): void {
    this.status = {
      ...this.status,
      ...partial,
      protocolVersion: QA_PROTOCOL_VERSION,
      pipeAclLimitationNote: QA_PIPE_ACL_LIMITATION_NOTE
    };
    this.options.onStatusChange?.(this.getStatus());
  }

  public async connect(timeoutMs = 3_000): Promise<{ ok: true; status: QaHostStatusSnapshot } | { ok: false; error: string; status: QaHostStatusSnapshot }> {
    if (this.socket && !this.socket.destroyed && this.status.state === 'CONNECTED') {
      return { ok: true, status: this.getStatus() };
    }
    this.disconnect();

    const meta = readHostLockMeta(this.options.paths);
    if (!meta) {
      this.updateStatus({ state: 'STOPPED', instanceId: undefined, error: undefined });
      return { ok: false, error: 'HOST_NOT_RUNNING', status: this.getStatus() };
    }
    if (!defaultIsPidAlive(meta.pid)) {
      this.updateStatus({ state: 'STOPPED', instanceId: undefined, error: 'HOST_NOT_RUNNING' });
      return { ok: false, error: 'HOST_NOT_RUNNING', status: this.getStatus() };
    }
    const secret = readHostSecret(this.options.paths);
    if (!secret || secret.instanceId !== meta.instanceId) {
      this.updateStatus({ state: 'HOST_UNRESPONSIVE', instanceId: meta.instanceId, error: 'STALE_TOKEN' });
      return { ok: false, error: 'STALE_TOKEN', status: this.getStatus() };
    }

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

    if (!socket) {
      this.updateStatus({ state: 'HOST_UNRESPONSIVE', instanceId: meta.instanceId, error: 'HOST_UNRESPONSIVE' });
      return { ok: false, error: 'HOST_UNRESPONSIVE', status: this.getStatus() };
    }

    this.socket = socket;
    this.buffer = '';
    socket.on('data', (chunk: Buffer) => this.handleData(chunk));
    socket.on('close', () => this.handleDisconnect());
    socket.on('error', () => this.handleDisconnect());

    const auth = await this.call('auth.hello', {
      protocolVersion: QA_PROTOCOL_VERSION,
      instanceId: meta.instanceId,
      token: secret.token
    }, timeoutMs);

    if (!auth.ok) {
      const err = (auth as { ok: false; error: string }).error;
      this.disconnect();
      this.updateStatus({ state: 'ERROR', error: err });
      return { ok: false, error: err, status: this.getStatus() };
    }

    this.instanceId = meta.instanceId;
    this.lastHeartbeatAt = new Date().toISOString();
    this.updateStatus({
      state: 'CONNECTED',
      instanceId: meta.instanceId,
      startedAt: meta.startedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      error: undefined
    });
    this.startHeartbeat();
    return { ok: true, status: this.getStatus() };
  }

  public async call(
    method: QaRpcMethod,
    payload?: unknown,
    timeoutMs = 15_000
  ): Promise<{ ok: true; result?: unknown } | { ok: false; error: string; message?: string }> {
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      return { ok: false, error: 'HOST_NOT_RUNNING' };
    }
    const id = crypto.randomUUID();
    const correlationId = crypto.randomUUID();
    const env: QaEnvelope = {
      version: QA_PROTOCOL_VERSION,
      type: 'request',
      id,
      correlationId,
      method,
      payload,
      ts: new Date().toISOString()
    };
    const encoded = encodeQaFrame(env);
    if (!encoded.ok) return { ok: false, error: (encoded as { ok: false; error: string }).error };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'HOST_UNRESPONSIVE' });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      socket.write(encoded.data);
    });
  }

  public disconnect(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      s.removeAllListeners();
      s.destroy();
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: 'DISCONNECTED' });
    }
    this.pending.clear();
  }

  private handleDisconnect(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.socket = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: 'DISCONNECTED' });
    }
    this.pending.clear();
    if (this.status.state === 'CONNECTED') {
      this.updateStatus({ state: 'DISCONNECTED' });
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    const interval = this.options.heartbeatIntervalMs ?? QA_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimer = setInterval(async () => {
      if (!this.socket || this.socket.destroyed) return;
      const res = await this.call('host.ping', undefined, 4_000);
      if (res.ok) {
        this.lastHeartbeatAt = new Date().toISOString();
        this.updateStatus({ state: 'CONNECTED', instanceId: this.instanceId, lastHeartbeatAt: this.lastHeartbeatAt });
      } else {
        this.updateStatus({ state: 'HOST_UNRESPONSIVE', error: (res as { ok: false; error: string }).error });
      }
    }, interval);
    this.heartbeatTimer.unref?.();
  }

  private handleData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    if (Buffer.byteLength(this.buffer, 'utf8') > QA_MAX_FRAME_BYTES * 2) {
      this.disconnect();
      return;
    }
    let idx = this.buffer.indexOf('\n');
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.length > 0) this.processLine(line);
      idx = this.buffer.indexOf('\n');
    }
  }

  private processLine(line: string): void {
    const decoded = decodeQaFrame(line);
    if (!decoded.ok) return;
    const msg = decoded.envelope;
    if (msg.type === 'response') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.ok) pending.resolve({ ok: true, result: msg.result });
      else pending.resolve({ ok: false, error: msg.error || 'PROTOCOL_ERROR', message: msg.message });
    } else if (msg.type === 'event') {
      this.options.onEvent?.(msg.event, msg.payload);
    }
  }
}
