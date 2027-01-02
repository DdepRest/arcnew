import { app, BrowserWindow } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import {
  ARC160_CONTROL_OPERATIONS,
  type Arc160ControlEndpointInfo,
  type Arc160ControlOperation,
  type Arc160ControlRequest,
  type Arc160ControlResponse
} from '../../../../shared/qa/qa-acceptance-control';
import { approvalService } from '../../approval.service';
import { StorageManagerService } from '../../storage-manager.service';
import { qaCoordinator } from '../qa-coordinator';
import { getActiveAcceptanceSession, type AcceptanceModeConfig } from './acceptance-config';
import { getAcceptanceGateStatus } from './acceptance-gate';
import { runUntrustedIpcProbes } from './acceptance-probe-window';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_SEEN_REQUEST_IDS = 2_048;
const REQUEST_TIMEOUT_MS = 10_000;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,80}$/;

export interface AcceptanceControlServerHandle {
  info: Arc160ControlEndpointInfo;
  close: () => Promise<void>;
}

function timingSafeEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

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

function sendJson(res: http.ServerResponse, statusCode: number, body: Arc160ControlResponse): void {
  const raw = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(raw, 'utf8')
  });
  res.end(raw);
}

async function readBoundedBody(req: http.IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (res: { ok: true; text: string } | { ok: false; error: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, error: 'REQUEST_TIMEOUT' });
    }, REQUEST_TIMEOUT_MS);

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        clearTimeout(timer);
        req.destroy();
        finish({ ok: false, error: 'PAYLOAD_TOO_LARGE' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', () => {
      clearTimeout(timer);
      finish({ ok: false, error: 'REQUEST_READ_ERROR' });
    });
  });
}

async function executeOperation(
  op: Arc160ControlOperation,
  config: AcceptanceModeConfig,
  payload?: Record<string, unknown>
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const session = getActiveAcceptanceSession();
  if (session) session.lastControlAt = new Date().toISOString();

  switch (op) {
    case 'health':
      return { ok: true, result: { alive: true, pid: process.pid, campaignId: config.campaignId } };
    case 'readiness': {
      const win = approvalService.getTrustedWindow();
      const ready = Boolean(win && !win.isDestroyed() && app.isReady());
      return { ok: true, result: { ready, appReady: app.isReady(), hasTrustedWindow: Boolean(win && !win.isDestroyed()) } };
    }
    case 'main.identity':
      return {
        ok: true,
        result: {
          pid: process.pid,
          execPath: process.execPath,
          isPackaged: app.isPackaged,
          version: app.getVersion(),
          campaignId: config.campaignId
        }
      };
    case 'main.paths':
      return {
        ok: true,
        result: {
          expectedUserData: config.mainUserData,
          actualUserData: app.getPath('userData'),
          expectedSessionData: config.mainSessionData,
          actualSessionData: app.getPath('sessionData'),
          storageDataDir: StorageManagerService.getDataDir(),
          qaRoot: config.qaRoot,
          matches:
            path.resolve(app.getPath('userData')) === path.resolve(config.mainUserData) &&
            path.resolve(StorageManagerService.getDataDir()) === path.resolve(config.mainUserData)
        }
      };
    case 'main.window_state': {
      const windows = BrowserWindow.getAllWindows();
      const trusted = approvalService.getTrustedWindow();
      return {
        ok: true,
        result: {
          windowCount: windows.length,
          trustedWindowId: trusted && !trusted.isDestroyed() ? trusted.id : null,
          windows: windows.map((w) => ({
            id: w.id,
            destroyed: w.isDestroyed(),
            visible: !w.isDestroyed() && w.isVisible(),
            focused: !w.isDestroyed() && w.isFocused(),
            title: !w.isDestroyed() ? w.getTitle() : ''
          }))
        }
      };
    }
    case 'main.screenshot': {
      const trusted = approvalService.getTrustedWindow();
      if (!trusted || trusted.isDestroyed()) return { ok: false, error: 'NO_TRUSTED_MAIN_WINDOW' };
      const rawName = typeof payload?.artifactName === 'string' ? payload.artifactName : 'main_capture.png';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.png$/.test(rawName)) {
        return { ok: false, error: 'INVALID_ARTIFACT_NAME' };
      }
      const img = await trusted.webContents.capturePage();
      fs.mkdirSync(config.evidenceDir, { recursive: true });
      const outPath = path.join(config.evidenceDir, rawName);
      fs.writeFileSync(outPath, img.toPNG());
      return { ok: true, result: { path: outPath, sizeBytes: img.toPNG().length } };
    }
    case 'main.graceful_close': {
      const trusted = approvalService.getTrustedWindow();
      setTimeout(() => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && win !== trusted) {
            win.close();
          }
        }
        if (trusted && !trusted.isDestroyed()) {
          trusted.close();
        }
        app.quit();
      }, 60);
      return { ok: true, result: { closing: true, pid: process.pid } };
    }
    case 'preload.probe': {
      const trusted = approvalService.getTrustedWindow();
      if (!trusted || trusted.isDestroyed()) return { ok: false, error: 'NO_TRUSTED_MAIN_WINDOW' };
      const probe = (await trusted.webContents.executeJavaScript(
        `(() => ({ hasWindowApi: Boolean(window.api), apiKeyCount: window.api ? Object.keys(window.api).length : 0, hasMockSkills: Object.prototype.hasOwnProperty.call(window, '_mockSkills') }))()`,
        false
      )) as { hasWindowApi: boolean; apiKeyCount: number; hasMockSkills: boolean };
      return { ok: true, result: probe };
    }
    case 'workspace.status':
      return { ok: true, result: qaCoordinator.getBoundWorkspaceStatusForAcceptance() };
    case 'dialog.call_count':
      return { ok: true, result: { dialogCallCount: session?.dialogCallCount ?? 0 } };
    case 'ipc.run_probes': {
      const result = await runUntrustedIpcProbes(config.probePreloadPath);
      return { ok: true, result };
    }
    case 'gate.status':
      return { ok: true, result: getAcceptanceGateStatus() };
    default:
      return { ok: false, error: 'UNSUPPORTED_OPERATION' };
  }
}

export async function startAcceptanceControlServer(config: AcceptanceModeConfig): Promise<AcceptanceControlServerHandle> {
  const seenIds = new Set<string>();
  const seenOrder: string[] = [];

  const rememberId = (id: string) => {
    seenIds.add(id);
    seenOrder.push(id);
    while (seenOrder.length > MAX_SEEN_REQUEST_IDS) {
      const oldest = seenOrder.shift();
      if (oldest) seenIds.delete(oldest);
    }
  };

  const server = http.createServer(async (req, res) => {
    const ts = new Date().toISOString();
    if (req.method !== 'POST' || req.url !== '/arc160/control') {
      sendJson(res, 404, { ok: false, requestId: 'unknown', op: 'unknown', error: 'NOT_FOUND', ts });
      return;
    }

    const bodyRes = await readBoundedBody(req);
    if (!bodyRes.ok) {
      const err = 'error' in bodyRes ? bodyRes.error : 'READ_BODY_ERROR';
      const code = err === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      sendJson(res, code, { ok: false, requestId: 'unknown', op: 'unknown', error: err, ts });
      return;
    }

    let parsed: Arc160ControlRequest;
    try {
      parsed = JSON.parse(bodyRes.text) as Arc160ControlRequest;
    } catch {
      sendJson(res, 400, { ok: false, requestId: 'unknown', op: 'unknown', error: 'MALFORMED_JSON', ts });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { ok: false, requestId: 'unknown', op: 'unknown', error: 'INVALID_REQUEST', ts });
      return;
    }
    const requestId = typeof parsed.requestId === 'string' && REQUEST_ID_RE.test(parsed.requestId) ? parsed.requestId : '';
    const opStr = typeof parsed.op === 'string' ? parsed.op : '';
    if (parsed.protocolVersion !== 1 || !requestId || !ARC160_CONTROL_OPERATIONS.has(opStr)) {
      sendJson(res, 400, { ok: false, requestId: requestId || 'invalid', op: opStr || 'invalid', error: 'INVALID_ENVELOPE', ts });
      return;
    }
    if (typeof parsed.campaignToken !== 'string' || !timingSafeEquals(config.campaignToken, parsed.campaignToken)) {
      sendJson(res, 403, { ok: false, requestId, op: opStr, error: 'UNAUTHORIZED', ts });
      return;
    }
    if (seenIds.has(requestId)) {
      sendJson(res, 409, { ok: false, requestId, op: opStr, error: 'REPLAYED_REQUEST', ts });
      return;
    }
    rememberId(requestId);

    try {
      const out = await executeOperation(opStr as Arc160ControlOperation, config, parsed.payload);
      if (out.ok) {
        sendJson(res, 200, { ok: true, requestId, op: opStr, result: out.result, ts: new Date().toISOString() });
      } else {
        const err = 'error' in out ? out.error : 'CONTROL_ERROR';
        sendJson(res, 400, { ok: false, requestId, op: opStr, error: err, ts: new Date().toISOString() });
      }
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        requestId,
        op: opStr,
        error: err instanceof Error ? err.message : 'CONTROL_ERROR',
        ts: new Date().toISOString()
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('CONTROL_SERVER_ADDRESS_UNAVAILABLE');
  }

  const info: Arc160ControlEndpointInfo = {
    host: '127.0.0.1',
    port: addr.port,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    campaignId: config.campaignId
  };
  writeJsonAtomic(config.controlMetaPath, info);

  return {
    info,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}
