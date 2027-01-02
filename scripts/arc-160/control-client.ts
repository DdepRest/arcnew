import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type {
  Arc160ControlEndpointInfo,
  Arc160ControlOperation,
  Arc160ControlRequest,
  Arc160ControlResponse
} from '../../src/shared/qa/qa-acceptance-control';

export class AcceptanceControlClient {
  constructor(
    private readonly metaPath: string,
    private readonly campaignToken: string
  ) {}

  public readEndpoint(): Arc160ControlEndpointInfo | null {
    try {
      if (!fs.existsSync(this.metaPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')) as Arc160ControlEndpointInfo;
      if (parsed && parsed.host === '127.0.0.1' && Number.isInteger(parsed.port) && parsed.port > 0) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  public async waitUntilReady(timeoutMs = 30_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await this.call<{ ready: boolean }>('readiness', undefined, 3_000);
      if (res.ok && res.result?.ready === true) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  }

  public call<T = unknown>(
    op: Arc160ControlOperation,
    payload?: Record<string, unknown>,
    timeoutMs = 15_000
  ): Promise<Arc160ControlResponse<T>> {
    const info = this.readEndpoint();
    const requestId = `req_${crypto.randomBytes(10).toString('hex')}`;
    if (!info) {
      return Promise.resolve({
        ok: false,
        requestId,
        op,
        error: 'CONTROL_ENDPOINT_UNAVAILABLE',
        ts: new Date().toISOString()
      });
    }

    const reqBody: Arc160ControlRequest = {
      protocolVersion: 1,
      campaignToken: this.campaignToken,
      requestId,
      op,
      ...(payload ? { payload } : {})
    };
    const bodyStr = JSON.stringify(reqBody);

    return new Promise((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: info.port,
          path: '/arc160/control',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyStr, 'utf8')
          },
          timeout: timeoutMs
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Arc160ControlResponse<T>);
            } catch {
              resolve({
                ok: false,
                requestId,
                op,
                error: 'CONTROL_INVALID_JSON',
                ts: new Date().toISOString()
              });
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, requestId, op, error: 'CONTROL_TIMEOUT', ts: new Date().toISOString() });
      });
      req.on('error', (err) => {
        resolve({ ok: false, requestId, op, error: err.message || 'CONTROL_ERROR', ts: new Date().toISOString() });
      });
      req.write(bodyStr);
      req.end();
    });
  }
}
