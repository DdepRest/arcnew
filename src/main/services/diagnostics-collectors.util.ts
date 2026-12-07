import fs from 'fs';
import path from 'path';
import os from 'os';
import * as si from 'systeminformation';
import { DatabaseService } from './database';
import { getDatabaseEngineMetadata } from './database-engine-metadata';
import type {
  DatabaseEngineCapabilities,
  DatabaseEngineType,
  StoragePersistenceStatus
} from './database-recovery.types';
import { logger } from '../utils/logger';
import type { BuildCommitSource } from '../../shared/config/build-metadata';

export interface DiagnosticsReport {
  timestamp: string;
  schemaVersion: 1;
  app: {
    version: string; commit: string; commitSource: BuildCommitSource;
    nodeVersion: string; chromeVersion: string; electronVersion: string;
    platform: string; arch: string;
  };
  system: {
    osRelease: string; cpuModel?: string; cpuCores?: number;
    totalMemoryMb?: number; freeMemoryMb?: number; uptimeSeconds?: number;
    gpuControllers: Array<{ model: string; vram: number | null }>;
  };
  metrics: {
    cpuLoadPercent?: number; ramUsedMb?: number; ramTotalMb?: number;
    gpuModel?: string; gpuTemperature?: number | null;
    vramUsedMb?: number | null; vramTotalMb?: number | null;
  };
  storage: {
    dbStatus: {
      mode: string; engine: string; storageStatus: string;
      readOnly: boolean; isSafeMode: boolean; schemaVersion: number;
      capabilities: DatabaseEngineCapabilities; limitations: string[];
    };
    counts: { tasks: number; sessions: number; objectives: number; memories: number };
    launcherIndex: { exists: boolean; totalItems?: number; indexedAt?: string; sizeBytes?: number };
    folderSizesBytes: { database: number; logs: number; models: number; macros: number };
  };
  providers: Array<{
    id: string; name: string; type: 'cloud' | 'local';
    enabled: boolean; model: string; hasApiKey: boolean; apiKeyStatus?: string;
  }>;
  scheduler: { activeTimerCount: number; cronCount: number; macrosScheduleEntries: number };
  recentLogTail: string[];
}

export function maskSecrets(text: string): string {
  if (!text) return '';
  return text
    .replace(/(sk-[a-zA-Z0-9_-]{8})[a-zA-Z0-9_-]+/g, '$1***')
    .replace(/(AIza[a-zA-Z0-9_-]{6})[a-zA-Z0-9_-]+/g, '$1***')
    .replace(/(?:hf_|ghp_)[a-zA-Z0-9_-]{6,}/g, '***')
    .replace(/Bearer\s+([a-zA-Z0-9_.-]{6})[a-zA-Z0-9_.-]+/gi, 'Bearer $1***')
    .replace(/([?&](?:api[_-]?key|key|token|access[_-]?token|secret)=)([^&\s"']+)/gi, '$1***')
    .replace(/password["']?\s*[:=]\s*["']?([^"',\s}]+)/gi, 'password: ***')
    .replace(/(?:x-goog-)?(?:x-)?api[_-]?key["']?\s*[:=]\s*["']?([^"',\s}]+)/gi, 'apiKey: ***')
    .replace(/([\\/](?:Users|home)[\\/])[^\\/\s"]+/gi, '$1***');
}

export function sanitizeLogLine(line: string): string {
  let cleaned = line;
  try {
    if (cleaned.trim().startsWith('{') && cleaned.trim().endsWith('}')) {
      const obj = JSON.parse(cleaned);
      if ('originalText' in obj) obj.originalText = '[STRIPPED]';
      if ('userText' in obj) obj.userText = '[STRIPPED]';
      if ('arcText' in obj) obj.arcText = '[STRIPPED]';
      if ('prompt' in obj) obj.prompt = '[STRIPPED]';
      cleaned = JSON.stringify(obj);
    }
  } catch (_) {
    cleaned = cleaned
      .replace(/"originalText"\s*:\s*"[^"]*"/g, '"originalText":"[STRIPPED]"')
      .replace(/"userText"\s*:\s*"[^"]*"/g, '"userText":"[STRIPPED]"')
      .replace(/"arcText"\s*:\s*"[^"]*"/g, '"arcText":"[STRIPPED]"');
  }
  return maskSecrets(cleaned);
}

export async function collectSystemAndMetrics(): Promise<{
  system: DiagnosticsReport['system'];
  metrics: DiagnosticsReport['metrics'];
}> {
  const cpus = os.cpus();
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();

  let cpuLoadPercent: number | undefined;
  let gpuModel: string | undefined;
  let gpuTemperature: number | null = null;
  let vramTotalMb: number | null = null;
  let gpuControllers: Array<{ model: string; vram: number | null }> = [];

  try {
    const currentLoad = await si.currentLoad();
    cpuLoadPercent = Math.round(currentLoad.currentLoad * 10) / 10;
  } catch (_) {}

  try {
    const graphics = await si.graphics();
    if (Array.isArray(graphics.controllers) && graphics.controllers.length > 0) {
      gpuControllers = graphics.controllers.map(c => ({
        model: c.model || 'Unknown GPU',
        vram: typeof c.vram === 'number' && c.vram > 0 ? c.vram : null
      }));
      const primaryGpu = graphics.controllers.find(c => c.vram && c.vram > 0) || graphics.controllers[0];
      gpuModel = primaryGpu.model;
      if (primaryGpu.vram) vramTotalMb = primaryGpu.vram;
    }
  } catch (_) {
    gpuControllers = [];
  }

  try {
    const temp = await si.cpuTemperature();
    if (temp.main && temp.main > 0) gpuTemperature = temp.main;
  } catch (_) {}

  return {
    system: {
      osRelease: os.release(),
      cpuModel: cpus.length > 0 ? cpus[0].model : undefined,
      cpuCores: cpus.length,
      totalMemoryMb: Math.round(totalMemBytes / (1024 * 1024)),
      freeMemoryMb: Math.round(freeMemBytes / (1024 * 1024)),
      uptimeSeconds: Math.round(os.uptime()),
      gpuControllers
    },
    metrics: {
      cpuLoadPercent,
      ramUsedMb: Math.round((totalMemBytes - freeMemBytes) / (1024 * 1024)),
      ramTotalMb: Math.round(totalMemBytes / (1024 * 1024)),
      gpuModel,
      gpuTemperature,
      vramUsedMb: null,
      vramTotalMb
    }
  };
}

export function collectStorageDiagnostics(userDataPath: string): DiagnosticsReport['storage'] {
  let healthStatus: any = {};
  try {
    healthStatus = DatabaseService.getHealthStatus ? DatabaseService.getHealthStatus() : {};
  } catch (_) {}

  const getTableCount = (table: string): number => {
    try {
      if (!DatabaseService.db) return 0;
      const res = DatabaseService.db.prepare(`SELECT COUNT(*) as n FROM ${table}`).get();
      return Number(res?.n ?? 0);
    } catch (_) {
      return 0;
    }
  };

  const counts = {
    tasks: getTableCount('arc_tasks'),
    sessions: getTableCount('sessions'),
    objectives: getTableCount('arc_objectives'),
    memories: getTableCount('ltm')
  };

  const launcherIndexPath = path.join(userDataPath, 'launcher-index.json');
  let launcherIndex: { exists: boolean; totalItems?: number; indexedAt?: string; sizeBytes?: number } = { exists: false };
  if (fs.existsSync(launcherIndexPath)) {
    try {
      const stat = fs.statSync(launcherIndexPath);
      const content = JSON.parse(fs.readFileSync(launcherIndexPath, 'utf-8'));
      launcherIndex = {
        exists: true,
        totalItems: Array.isArray(content?.items) ? content.items.length : (content?.totalItems ?? 0),
        indexedAt: content?.indexedAt || content?.timestamp,
        sizeBytes: stat.size
      };
    } catch (_) {
      launcherIndex = { exists: true };
    }
  }

  const rawEngine = (healthStatus.engine || 'sqlite') as DatabaseEngineType;
  const rawStorageStatus = (
    healthStatus.storageStatus ||
    (healthStatus.isSafeMode ? 'VOLATILE_STORAGE' : 'PERSISTENT_SQLITE')
  ) as StoragePersistenceStatus;
  const engineMeta = getDatabaseEngineMetadata(rawEngine, rawStorageStatus);

  const measureDirectBytes = (dirPath: string): number => {
    try {
      if (!fs.existsSync(dirPath)) return 0;
      const lstat = fs.lstatSync(dirPath);
      if (lstat.isSymbolicLink()) return 0;
      if (lstat.isFile()) return lstat.size;
      if (!lstat.isDirectory()) return 0;
      let total = 0;
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isFile()) continue;
        try { total += fs.statSync(path.join(dirPath, entry.name)).size; } catch (_) {}
      }
      return total;
    } catch (_) { return 0; }
  };

  const rootDbFiles = ['arc.db', 'arc.db-wal', 'arc.db-shm', 'arc_fallback.json'];
  const folderSizesBytes = {
    database: rootDbFiles.reduce((acc, f) => acc + measureDirectBytes(path.join(userDataPath, f)), measureDirectBytes(path.join(userDataPath, 'database'))),
    logs: measureDirectBytes(path.join(userDataPath, 'logs')) + measureDirectBytes(path.join(userDataPath, 'logs', 'dialogs')),
    models: measureDirectBytes(path.join(userDataPath, 'models')),
    macros: measureDirectBytes(path.join(userDataPath, 'macros'))
  };

  return {
    dbStatus: {
      mode: healthStatus.mode || 'NORMAL',
      engine: rawEngine,
      storageStatus: rawStorageStatus,
      readOnly: Boolean(healthStatus.readOnly || healthStatus.isSafeMode),
      isSafeMode: Boolean(healthStatus.isSafeMode),
      schemaVersion: Number(healthStatus.migration?.currentVersion ?? healthStatus.schemaVersion ?? 1),
      capabilities: healthStatus.capabilities || engineMeta.capabilities,
      limitations: Array.isArray(healthStatus.limitations) ? healthStatus.limitations : engineMeta.limitations
    },
    counts,
    launcherIndex,
    folderSizesBytes
  };
}

export function collectSchedulerAndLogTail(userDataPath: string): {
  scheduler: DiagnosticsReport['scheduler'];
  recentLogTail: string[];
} {
  const macrosDir = path.join(userDataPath, 'macros');
  let activeTimerCount = 0;
  let cronCount = 0;
  if (fs.existsSync(macrosDir)) {
    try {
      for (const file of fs.readdirSync(macrosDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const macroData = JSON.parse(fs.readFileSync(path.join(macrosDir, file), 'utf-8'));
          if (macroData && macroData.enabled !== false && Array.isArray(macroData.triggers)) {
            for (const trig of macroData.triggers) {
              if (typeof trig === 'string') {
                const trimmed = trig.trim();
                if (/^\d{1,2}:\d{2}$/.test(trimmed)) activeTimerCount++;
                else if (trimmed.includes('*') || trimmed.startsWith('cron:')) cronCount++;
              }
            }
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  let macrosScheduleEntries = 0;
  const scheduleStatePath = path.join(userDataPath, 'macros-schedule-state.json');
  try {
    if (fs.existsSync(scheduleStatePath)) {
      const parsedState = JSON.parse(fs.readFileSync(scheduleStatePath, 'utf-8'));
      if (parsedState && typeof parsedState === 'object' && !Array.isArray(parsedState)) {
        macrosScheduleEntries = Object.keys(parsedState).length;
      }
    }
  } catch (_) {
    macrosScheduleEntries = 0;
  }

  const logFilePath = path.join(userDataPath, 'logs', 'dialogs', 'dialogs.log');
  let recentLogTail: string[] = [];
  if (fs.existsSync(logFilePath)) {
    try {
      const rawLogs = fs.readFileSync(logFilePath, 'utf-8');
      recentLogTail = rawLogs.split('\n').map(l => l.trim()).filter(Boolean).slice(-100).map(sanitizeLogLine);
    } catch (err) {
      logger.warn('[Diagnostics] Failed reading dialog log tail:', err);
    }
  }

  return { scheduler: { activeTimerCount, cronCount, macrosScheduleEntries }, recentLogTail };
}
