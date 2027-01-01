import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import WebSocket from 'ws';
import { QA_TEST_ID_SELECTOR_RE } from '../../../shared/qa/qa-assertion';
import type { QaUiActionResult, QaUiAutomationAdapter } from './qa-ui-adapter.interface';

export interface CdpEndpointInfo {
  port: number;
  host: '127.0.0.1';
  browserPath: string;
}

/**
 * Reads Electron DevToolsActivePort file and strictly enforces 127.0.0.1 loopback-only.
 */
export function parseDevToolsActivePort(raw: string): CdpEndpointInfo | null {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { port, host: '127.0.0.1', browserPath: lines[1] };
}

export function isLoopbackWsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'ws:' && parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function fetchJsonLoopback(port: number, reqPath: string, timeoutMs = 2_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: reqPath, timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += String(chunk); });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('CDP_HTTP_TIMEOUT')); });
  });
}

function assertSafeTestId(selector: string): string {
  if (!QA_TEST_ID_SELECTOR_RE.test(selector)) {
    throw new Error('INVALID_SELECTOR');
  }
  return selector;
}

export class QaCdpAdapter implements QaUiAutomationAdapter {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly targetUserDataDir: string) {}

  public async connect(timeoutMs = 10_000): Promise<{ ok: boolean; error?: string }> {
    const portFile = path.join(this.targetUserDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(portFile)) {
        const parsed = parseDevToolsActivePort(fs.readFileSync(portFile, 'utf8'));
        if (parsed) {
          try {
            const targets = await fetchJsonLoopback(parsed.port, '/json/list', 2_000);
            const page = Array.isArray(targets)
              ? targets.find((t: any) => t?.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
              : null;
            if (page && isLoopbackWsUrl(page.webSocketDebuggerUrl)) {
              await this.openSocket(page.webSocketDebuggerUrl, 4_000);
              return { ok: true };
            }
          } catch {
            // Target still starting
          }
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, error: 'CDP_CONNECT_TIMEOUT' };
  }

  private openSocket(wsUrl: string, timeoutMs: number): Promise<void> {
    if (!isLoopbackWsUrl(wsUrl)) return Promise.reject(new Error('CDP_NON_LOOPBACK_REJECTED'));
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('CDP_WS_TIMEOUT'));
      }, timeoutMs);
      ws.once('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        ws.on('message', (data) => this.handleMessage(String(data)));
        ws.on('close', () => this.rejectAll('CDP_CLOSED'));
        ws.on('error', () => this.rejectAll('CDP_ERROR'));
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  private rejectAll(reason: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private handleMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw);
      if (typeof msg?.id !== 'number') return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || 'CDP_ERROR'));
      else entry.resolve(msg.result);
    } catch {
      // Ignore malformed frame
    }
  }

  private sendCommand(method: string, params?: Record<string, unknown>, timeoutMs = 8_000): Promise<any> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP_NOT_CONNECTED'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP_CMD_TIMEOUT'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params: params ?? {} }));
    });
  }

  private async evalTemplate(expression: string, timeoutMs = 6_000): Promise<any> {
    const res = await this.sendCommand('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false
    }, timeoutMs);
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'CDP_EVAL_ERROR');
    }
    return res?.result?.value;
  }

  public async disconnect(): Promise<void> {
    this.rejectAll('CDP_DISCONNECTED');
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  public async waitReady(timeoutMs = 15_000): Promise<QaUiActionResult> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ready = await this.evalTemplate('document.readyState === "complete" && Boolean(document.body)');
        if (ready === true) return { ok: true, resultCode: 'READY' };
      } catch {
        // Retry until deadline
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, resultCode: 'TIMEOUT', error: 'Target renderer did not become ready' };
  }

  public async waitTestId(selector: string, timeoutMs = 10_000): Promise<QaUiActionResult> {
    const safeId = assertSafeTestId(selector);
    const expr = `(() => { const el = document.querySelector('[data-testid=' + ${JSON.stringify(safeId)} + ']'); if (!el) return null; const r = el.getBoundingClientRect(); return { visible: r.width > 0 && r.height > 0, text: (el.textContent || ''), value: ('value' in el ? String(el.value || '') : '') }; })()`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await this.evalTemplate(expr);
        if (val && val.visible) {
          return { ok: true, resultCode: 'FOUND', probe: { available: true, visible: true, text: val.text, value: val.value } };
        }
      } catch {
        // Keep polling
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return { ok: false, resultCode: 'NOT_FOUND', probe: { available: true, visible: false, text: null, value: null }, error: `Element [data-testid="${safeId}"] not visible` };
  }

  public async clickTestId(selector: string, timeoutMs = 8_000): Promise<QaUiActionResult> {
    const safeId = assertSafeTestId(selector);
    const found = await this.waitTestId(safeId, timeoutMs);
    if (!found.ok) return found;
    const expr = `(() => { const el = document.querySelector('[data-testid=' + ${JSON.stringify(safeId)} + ']'); if (!el) return false; el.click(); return true; })()`;
    const clicked = await this.evalTemplate(expr);
    return clicked ? { ok: true, resultCode: 'CLICKED', probe: found.probe } : { ok: false, resultCode: 'NOT_FOUND', error: 'Click target disappeared' };
  }

  public async fillTestId(selector: string, value: string, timeoutMs = 8_000): Promise<QaUiActionResult> {
    const safeId = assertSafeTestId(selector);
    const found = await this.waitTestId(safeId, timeoutMs);
    if (!found.ok) return found;
    const expr = `(() => { const el = document.querySelector('[data-testid=' + ${JSON.stringify(safeId)} + ']'); if (!el) return false; el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return String(el.value); })()`;
    const actual = await this.evalTemplate(expr);
    if (actual === false) return { ok: false, resultCode: 'NOT_FOUND', error: 'Input element disappeared' };
    return { ok: true, resultCode: 'FILLED', probe: { available: true, visible: true, value: String(actual), text: found.probe?.text ?? '' } };
  }

  public async assertVisible(selector: string, timeoutMs = 6_000): Promise<QaUiActionResult> {
    const res = await this.waitTestId(selector, timeoutMs);
    return { ok: res.ok, resultCode: res.ok ? 'VISIBLE' : 'HIDDEN', probe: res.probe, error: res.error };
  }

  public async assertText(selector: string, expected: string, matchMode: 'equals' | 'contains', timeoutMs = 6_000): Promise<QaUiActionResult> {
    const res = await this.waitTestId(selector, timeoutMs);
    if (!res.ok) return res;
    const text = res.probe?.text ?? '';
    const pass = matchMode === 'equals' ? text.trim() === expected.trim() : text.includes(expected);
    return { ok: pass, resultCode: pass ? 'TEXT_MATCH' : 'TEXT_MISMATCH', probe: res.probe, ...(pass ? {} : { error: 'Text mismatch' }) };
  }

  public async captureScreenshot(evidenceDir: string, artifactName?: string): Promise<QaUiActionResult> {
    const safeName = artifactName && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.png$/.test(artifactName)
      ? artifactName
      : `shot_${crypto.randomBytes(4).toString('hex')}.png`;
    const res = await this.sendCommand('Page.captureScreenshot', { format: 'png' }, 12_000);
    if (!res?.data || typeof res.data !== 'string') {
      return { ok: false, resultCode: 'SCREENSHOT_FAILED', error: 'Empty CDP screenshot payload' };
    }
    fs.mkdirSync(evidenceDir, { recursive: true });
    const outPath = path.join(evidenceDir, safeName);
    fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'));
    return { ok: true, resultCode: 'CAPTURED', screenshotRelPath: safeName };
  }
}
