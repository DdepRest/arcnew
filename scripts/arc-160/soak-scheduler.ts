import {
  ARC160_DEFAULT_SOAK_SECONDS,
  ARC160_HARD_MAX_SECONDS,
  ARC160_MAX_SOAK_SECONDS,
  ARC160_MIN_SOAK_SECONDS,
  ARC160_SOAK_INTERVALS
} from '../../src/shared/qa/qa-acceptance-control';

export interface SoakDurationValidation {
  ok: true;
  requestedDurationSec: number;
  effectiveDurationSec: number;
  hardMaxDurationSec: number;
  debugShortSoak: boolean;
}

export type SoakDurationValidationResult =
  | SoakDurationValidation
  | { ok: false; error: 'DURATION_INVALID' | 'DURATION_EXCEEDS_HARD_MAX' | 'DURATION_BELOW_MIN'; message: string };

export function parseDurationToSeconds(raw: string | number | undefined): number | null {
  if (raw === undefined) return ARC160_DEFAULT_SOAK_SECONDS;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return ARC160_DEFAULT_SOAK_SECONDS;
  const m = trimmed.match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr)?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = m[2] ?? 's';
  if (unit === 'h' || unit === 'hr') return Math.round(num * 3600);
  if (unit === 'm' || unit === 'min') return Math.round(num * 60);
  return Math.round(num);
}

/**
 * Validates requested soak duration without ever silently truncating it.
 */
export function validateSoakDuration(params: {
  requestedRaw?: string | number;
  hardMaxRaw?: string | number;
  debugShortSoak?: boolean;
}): SoakDurationValidationResult {
  const hardMaxSec = parseDurationToSeconds(params.hardMaxRaw ?? ARC160_HARD_MAX_SECONDS);
  if (hardMaxSec === null || hardMaxSec <= 0 || hardMaxSec > ARC160_MAX_SOAK_SECONDS) {
    return {
      ok: false,
      error: 'DURATION_INVALID',
      message: `Invalid hard max duration (allowed up to ${ARC160_MAX_SOAK_SECONDS}s).`
    };
  }

  const requestedSec = parseDurationToSeconds(params.requestedRaw);
  if (requestedSec === null || requestedSec <= 0) {
    return {
      ok: false,
      error: 'DURATION_INVALID',
      message: `Invalid requested duration: ${String(params.requestedRaw)}`
    };
  }

  if (requestedSec > hardMaxSec) {
    return {
      ok: false,
      error: 'DURATION_EXCEEDS_HARD_MAX',
      message: `Requested duration (${requestedSec}s) exceeds hard maximum (${hardMaxSec}s).`
    };
  }

  const debugShortSoak = Boolean(params.debugShortSoak);
  if (!debugShortSoak && requestedSec < ARC160_MIN_SOAK_SECONDS) {
    return {
      ok: false,
      error: 'DURATION_BELOW_MIN',
      message: `Requested duration (${requestedSec}s) is below minimum (${ARC160_MIN_SOAK_SECONDS}s) without --debug-short-soak.`
    };
  }

  return {
    ok: true,
    requestedDurationSec: requestedSec,
    effectiveDurationSec: requestedSec,
    hardMaxDurationSec: hardMaxSec,
    debugShortSoak
  };
}

export interface SoakDueTasks {
  sampleMetrics: boolean;
  hostPing: boolean;
  targetCycle: boolean;
  mainRestartCycle: boolean;
}

export class SoakScheduler {
  private lastMetricsAt = 0;
  private lastHostPingAt = 0;
  private lastTargetCycleAt = 0;
  private lastMainRestartAt = 0;

  constructor(private readonly startMs: number) {
    this.lastMetricsAt = startMs - ARC160_SOAK_INTERVALS.METRICS_MS;
    this.lastHostPingAt = startMs - ARC160_SOAK_INTERVALS.HOST_PING_MS;
    this.lastTargetCycleAt = startMs;
    this.lastMainRestartAt = startMs;
  }

  public getDueTasks(nowMs: number): SoakDueTasks {
    const sampleMetrics = nowMs - this.lastMetricsAt >= ARC160_SOAK_INTERVALS.METRICS_MS;
    const hostPing = nowMs - this.lastHostPingAt >= ARC160_SOAK_INTERVALS.HOST_PING_MS;
    const targetCycle = nowMs - this.lastTargetCycleAt >= ARC160_SOAK_INTERVALS.TARGET_CYCLE_MS;
    const mainRestartCycle = nowMs - this.lastMainRestartAt >= ARC160_SOAK_INTERVALS.MAIN_RESTART_CYCLE_MS;

    if (sampleMetrics) this.lastMetricsAt = nowMs;
    if (hostPing) this.lastHostPingAt = nowMs;
    if (targetCycle) this.lastTargetCycleAt = nowMs;
    if (mainRestartCycle) this.lastMainRestartAt = nowMs;

    return { sampleMetrics, hostPing, targetCycle, mainRestartCycle };
  }
}

export function selectRetainedArtifacts(
  items: readonly string[],
  maxRetained: number,
  pinnedItems: ReadonlySet<string> = new Set()
): { keep: string[]; prune: string[] } {
  const limit = Math.max(2, maxRetained);
  if (items.length <= limit) {
    return { keep: [...items], prune: [] };
  }
  const keepSet = new Set<string>(pinnedItems);
  keepSet.add(items[0]);
  for (let i = items.length - 1; i >= 0 && keepSet.size < limit; i--) {
    keepSet.add(items[i]);
  }
  const keep: string[] = [];
  const prune: string[] = [];
  for (const item of items) {
    if (keepSet.has(item)) keep.push(item);
    else prune.push(item);
  }
  return { keep, prune };
}
