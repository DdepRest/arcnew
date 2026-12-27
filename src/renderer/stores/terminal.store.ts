import { defineStore } from 'pinia';
import { maskSecrets } from '../../shared/utils/log-sanitizer';

export type LogLevel = 'INFO' | 'VOICE' | 'EXEC' | 'WARN' | 'ERROR';

export interface TerminalLog {
  id: string;
  timestamp: Date | string | number;
  level: LogLevel;
  message: string;
  details?: any;
}

function sanitizeTerminalDetails(details: unknown): unknown {
  if (details === undefined || details === null) return details;
  if (typeof details === 'string') return maskSecrets(details);
  if (details instanceof Error) return maskSecrets(details.message || String(details));
  if (typeof details === 'object') {
    try {
      const seen = new WeakSet();
      const json = JSON.stringify(details, (_k, v) => {
        if (typeof v === 'object' && v !== null) {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        return v;
      });
      const masked = maskSecrets(json);
      try {
        return JSON.parse(masked);
      } catch {
        return masked;
      }
    } catch {
      return maskSecrets(String(details));
    }
  }
  return details;
}

export const useTerminalStore = defineStore('terminal', {
  state: () => ({
    logs: [] as TerminalLog[],
    isTerminalVisible: false,
    filter: 'ALL' as LogLevel | 'ALL'
  }),
  actions: {
    addLog(level: LogLevel, message: string, details?: any) {
      const log: TerminalLog = {
        id: crypto.randomUUID(),
        timestamp: new Date(),
        level,
        message: maskSecrets(message),
        details: sanitizeTerminalDetails(details)
      };
      this.logs.push(log);
      if (this.logs.length > 500) {
        this.logs.shift(); // Keep max 500 logs
      }
    },
    clearLogs() {
      this.logs = [];
    },
    toggleTerminal() {
      this.isTerminalVisible = !this.isTerminalVisible;
    },
    setFilter(filter: LogLevel | 'ALL') {
      this.filter = filter;
    }
  },
  getters: {
    filteredLogs: (state) => {
      if (state.filter === 'ALL') return state.logs;
      return state.logs.filter(log => log.level === state.filter);
    }
  }
});
