import { ref } from 'vue';
import { maskSecrets } from '../../shared/utils/log-sanitizer';

const MAX_LOGS = 500;
const systemLogs = ref<string[]>([]);

let originalLog: any = null;
let originalError: any = null;
let originalWarn: any = null;

function formatLocalTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function safeStringifyLog(obj: any): string {
  let raw: string;
  if (typeof obj === 'string') {
    raw = obj;
  } else if (obj === null || obj === undefined || typeof obj !== 'object') {
    raw = String(obj);
  } else if (obj instanceof Error) {
    raw = obj.message || String(obj);
  } else {
    try {
      const seen = new WeakSet();
      const str = JSON.stringify(obj, (_key, value) => {
        if (typeof value === 'object' && value !== null) {
          if (seen.has(value)) return '[Circular]';
          seen.add(value);
        }
        return value;
      });
      raw = str && str.length > 600 ? str.slice(0, 600) + '…' : (str || '');
    } catch {
      raw = String(obj);
    }
  }
  return maskSecrets(raw);
}

export function initSysLogs() {
  if (originalLog) return;
  
  originalLog = console.log;
  originalError = console.error;
  originalWarn = console.warn;

  let lastErrorMsg = '';
  let errorCount = 0;
  let lastDownloadLogTime = 0;
  let lastWakeHitFalseTime = 0;
  let lastWasDownload = false;
  let isFlushing = false;
  let flushScheduled = false;

  type PendingSysLogOp = { kind: 'push' | 'replace-last'; entry: string };
  const pendingOps: PendingSysLogOp[] = [];
  const MAX_PENDING_OPS = MAX_LOGS * 2;

  const flushPending = () => {
    flushScheduled = false;
    if (isFlushing || pendingOps.length === 0) return;
    isFlushing = true;
    try {
      const batch = pendingOps.splice(0, pendingOps.length);
      const next = systemLogs.value.slice();
      for (let i = 0; i < batch.length; i++) {
        const op = batch[i];
        if (op.kind === 'replace-last' && next.length > 0) {
          next[next.length - 1] = op.entry;
        } else {
          next.push(op.entry);
        }
      }
      if (next.length > MAX_LOGS) {
        next.splice(0, next.length - MAX_LOGS);
      }
      systemLogs.value = next;
    } finally {
      isFlushing = false;
      if (pendingOps.length > 0 && !flushScheduled) {
        flushScheduled = true;
        queueMicrotask(flushPending);
      }
    }
  };

  const enqueueOp = (kind: 'push' | 'replace-last', entry: string) => {
    if (kind === 'replace-last' && pendingOps.length > 0) {
      pendingOps[pendingOps.length - 1] = {
        kind: pendingOps[pendingOps.length - 1].kind,
        entry
      };
    } else {
      pendingOps.push({ kind, entry });
      if (pendingOps.length > MAX_PENDING_OPS) {
        pendingOps.splice(0, pendingOps.length - MAX_PENDING_OPS);
      }
    }
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flushPending);
    }
  };

  const isProd = process.env.NODE_ENV === 'production';

  const intercept = (originalFn: any, level: string) => {
    return (...args: any[]) => {
      if (isFlushing) {
        originalFn.apply(console, args);
        return;
      }
      const msg = args.map(a => safeStringifyLog(a)).join(' ');

      // Filter benign ONNX/ort-wasm noise from console and system telemetry logs
      if (
        (msg.includes('Removing initializer') && msg.includes('not used by any node')) ||
        (msg.includes('ort-wasm') && msg.includes('Removing initializer')) ||
        (msg.includes('onnxruntime') && msg.includes('Removing initializer')) ||
        msg.includes('Unable to determine content-length') ||
        msg.includes('[Reactor Telemetry')
      ) {
        return;
      }

      const now = Date.now();
      const ts = formatLocalTime(new Date(now));

      // Throttling: BuiltIn-LLM Download (at most once every 2 seconds in console, update last in UI)
      const isDownloadMsg = msg.includes('[BuiltIn-LLM Download]') || msg.includes('[BuiltIn-LLM] Download');
      if (isDownloadMsg) {
        if (lastWasDownload) {
          enqueueOp('replace-last', `[${ts}] [${level}] ${msg}`);
          if (now - lastDownloadLogTime < 2000) {
            return; // Suppress rapid stdout spam
          }
          lastDownloadLogTime = now;
        } else {
          lastDownloadLogTime = now;
        }
      }

      // Throttling: WakeWord hit: false spam suppression (at most once per 2s)
      if (msg.includes('[WakeWord] hit: false') || msg.includes('[Wake word] Rejected')) {
        if (now - lastWakeHitFalseTime < 2000 || isProd) {
          return; // Suppress frequent negative detection misses
        }
        lastWakeHitFalseTime = now;
      }

      // Suppress verbose wake-word info logs in production builds
      if (isProd && level === 'INFO' && (msg.includes('[WakeWord]') || msg.includes('[Voice:evaluateVoiceTrigger]'))) {
        return;
      }

      if (level === 'ERROR' || level === 'WARN') {
        if (msg === lastErrorMsg) {
          errorCount++;
          enqueueOp('replace-last', `[${ts}] [${level}] ${msg} (x${errorCount + 1})`);
          return; // Skip console output for repeats to prevent terminal spam
        } else {
          lastErrorMsg = msg;
          errorCount = 0;
        }
      } else {
        // Reset counter if a normal info log comes in
        lastErrorMsg = '';
        errorCount = 0;
      }

      originalFn.apply(console, args);
      lastWasDownload = isDownloadMsg;
      enqueueOp('push', `[${ts}] [${level}] ${msg}`);
    };
  };

  console.log = intercept(originalLog, 'INFO');
  console.error = intercept(originalError, 'ERROR');
  console.warn = intercept(originalWarn, 'WARN');
}

export function useSysLogs() {
  return {
    systemLogs,
    copyLogsToClipboard: async () => {
      const txt = systemLogs.value.join('\n');
      try {
        if (window.api && typeof window.api.writeClipboard === 'function') {
          const success = await window.api.writeClipboard(txt);
          if (success) return true;
        }
      } catch {}

      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(txt);
          return true;
        }
      } catch (e) {
        // Silently continue to fallback
      }

      // Fallback method using textarea selection
      try {
        const textArea = document.createElement('textarea');
        textArea.value = txt;
        textArea.style.top = '0';
        textArea.style.left = '0';
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const successful = document.execCommand('copy');
        document.body.removeChild(textArea);
        return successful;
      } catch (err) {
        return false;
      }
    }
  };
}