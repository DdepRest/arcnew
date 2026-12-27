export interface AppProcessEntry {
  pid: number;
  type: string;
  memoryMb: number | null;
  privateMemoryMb?: number | null;
  cpuPercent?: number;
  label?: 'python' | 'stt';
}

export interface AggregatedAppMetrics {
  appMemoryMb: number | null;
  privateMemoryMb?: number | null;
  memoryMetricSource?: 'working_set' | 'private';
  appMemoryIncludesSharedPages?: boolean;
  appProcesses: AppProcessEntry[];
}

export interface CollectAppMetricsOptions {
  getAppMetrics?: () => Array<{
    pid: number;
    type?: string;
    memory?: {
      workingSetSize?: number; // in KB in Electron
      peakWorkingSetSize?: number;
      privateBytes?: number; // in KB in Electron when available
    };
    cpu?: {
      percentCPUUsage?: number;
    };
  }>;
  pythonPid?: number | null;
  sttPid?: number | null;
}

export function aggregateAppMetrics(
  rawMetrics: Array<{
    pid: number;
    type?: string;
    memory?: { workingSetSize?: number; privateBytes?: number };
    cpu?: { percentCPUUsage?: number };
  }> | null | undefined,
  childPids?: { pythonPid?: number | null; sttPid?: number | null }
): AggregatedAppMetrics {
  if (!rawMetrics || !Array.isArray(rawMetrics)) {
    return { appMemoryMb: null, privateMemoryMb: null, appProcesses: [] };
  }

  let totalWorkingSetKb = 0;
  let validWorkingSetCount = 0;
  let totalPrivateKb = 0;
  let validPrivateCount = 0;
  const appProcesses: AppProcessEntry[] = [];

  for (const m of rawMetrics) {
    if (!m || typeof m.pid !== 'number') continue;
    const rawWs = m.memory?.workingSetSize;
    const hasValidWs = typeof rawWs === 'number' && Number.isFinite(rawWs) && rawWs >= 0;
    const workingSetKb = hasValidWs ? rawWs : null;
    if (workingSetKb !== null) {
      totalWorkingSetKb += workingSetKb;
      validWorkingSetCount++;
    }

    const rawPriv = m.memory?.privateBytes;
    const hasValidPriv = typeof rawPriv === 'number' && Number.isFinite(rawPriv) && rawPriv >= 0;
    const privateKb = hasValidPriv ? rawPriv : null;
    if (privateKb !== null) {
      totalPrivateKb += privateKb;
      validPrivateCount++;
    }

    const entry: AppProcessEntry = {
      pid: m.pid,
      type: m.type || 'Unknown',
      memoryMb: workingSetKb !== null ? Math.round(workingSetKb / 1024) : null,
      ...(privateKb !== null ? { privateMemoryMb: Math.round(privateKb / 1024) } : {})
    };

    if (typeof m.cpu?.percentCPUUsage === 'number' && !Number.isNaN(m.cpu.percentCPUUsage)) {
      entry.cpuPercent = Math.round(m.cpu.percentCPUUsage * 10) / 10;
    }

    appProcesses.push(entry);
  }

  const appMemoryMb = validWorkingSetCount > 0 ? Math.round(totalWorkingSetKb / 1024) : null;
  const privateMemoryMb = validPrivateCount > 0 ? Math.round(totalPrivateKb / 1024) : null;

  // Merge child processes (Python TTS server, STT worker)
  const pythonPid = childPids?.pythonPid;
  if (typeof pythonPid === 'number' && pythonPid > 0) {
    const existing = appProcesses.find(p => p.pid === pythonPid);
    if (existing) {
      existing.label = 'python';
    } else {
      appProcesses.push({
        pid: pythonPid,
        type: 'child',
        memoryMb: null,
        label: 'python'
      });
    }
  }

  const sttPid = childPids?.sttPid;
  if (typeof sttPid === 'number' && sttPid > 0) {
    const existing = appProcesses.find(p => p.pid === sttPid);
    if (existing) {
      existing.label = 'stt';
    } else {
      appProcesses.push({
        pid: sttPid,
        type: 'child',
        memoryMb: null,
        label: 'stt'
      });
    }
  }

  return {
    appMemoryMb,
    privateMemoryMb,
    memoryMetricSource: privateMemoryMb !== null ? 'private' : 'working_set',
    appMemoryIncludesSharedPages: appMemoryMb !== null,
    appProcesses
  };
}

export function collectAppMetrics(options: CollectAppMetricsOptions = {}): AggregatedAppMetrics {
  try {
    const rawMetrics = options.getAppMetrics ? options.getAppMetrics() : [];
    return aggregateAppMetrics(rawMetrics, {
      pythonPid: options.pythonPid,
      sttPid: options.sttPid
    });
  } catch (err) {
    console.warn('[AppMetrics] Failed to collect app metrics:', err);
    return { appMemoryMb: null, appProcesses: [] };
  }
}
