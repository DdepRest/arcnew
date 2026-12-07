import type * as cp from 'child_process';

export const HEARTBEAT_DEFAULT_INTERVAL_MS = 2000;
export const HEARTBEAT_RECOVERY_GRACE_MS = 3000;
export const WORKER_INIT_TIMEOUT_MS = 30000;
export const CIRCULAR_BUFFER_MIN_INTERVAL_MS = 2000;
export const CIRCULAR_BUFFER_RESET_WINDOW_MS = 60000;
export const CIRCULAR_BUFFER_FALLBACK_COUNT = 3;
export const CRASH_HISTORY_WINDOW_MS = 30000;
export const CRASH_LOOP_LIMIT = 3;

export interface SttHeartbeatCallbacks {
  isCurrentWorker: (worker: cp.ChildProcess) => boolean;
  isShuttingDown: () => boolean;
  onForceRestartRequired: (worker: cp.ChildProcess) => void;
}

export type CircularBufferAction = 'ignore' | 'reset_buffer' | 'fallback_to_whisper';

export function computeHeartbeatTimeoutThreshold(intervalMs: number): number {
  return intervalMs >= 15000 ? Math.max(intervalMs + 15000, 45000) : 15000;
}

export class SttWatchdog {
  private activeInitTimer: NodeJS.Timeout | null = null;
  private heartbeatIntervalTimer: NodeJS.Timeout | null = null;
  private heartbeatResetTimer: NodeJS.Timeout | null = null;
  private activeHeartbeatWorker: cp.ChildProcess | null = null;
  private lastHeartbeatAt = 0;
  private isRecoveringHeartbeat = false;

  private lastCircularBufferErrorTime = 0;
  private consecutiveBufferResets = 0;
  private crashTimestamps: number[] = [];

  startInitTimer(
    worker: cp.ChildProcess,
    onTimeout: () => void,
    timeoutMs: number = WORKER_INIT_TIMEOUT_MS
  ): void {
    this.clearInitTimer();
    this.activeInitTimer = setTimeout(() => {
      this.activeInitTimer = null;
      onTimeout();
    }, timeoutMs);
  }

  clearInitTimer(): void {
    if (this.activeInitTimer) {
      clearTimeout(this.activeInitTimer);
      this.activeInitTimer = null;
    }
  }

  startHeartbeat(
    worker: cp.ChildProcess | null,
    intervalMs: number = HEARTBEAT_DEFAULT_INTERVAL_MS,
    callbacks: SttHeartbeatCallbacks
  ): void {
    this.clearHeartbeatIntervalOnly();
    if (!worker || !worker.connected || !callbacks.isCurrentWorker(worker)) {
      return;
    }

    if (this.activeHeartbeatWorker !== worker) {
      if (this.heartbeatResetTimer) {
        clearTimeout(this.heartbeatResetTimer);
        this.heartbeatResetTimer = null;
      }
      this.isRecoveringHeartbeat = false;
      this.activeHeartbeatWorker = worker;
    }

    this.lastHeartbeatAt = Date.now();
    const timeoutThreshold = computeHeartbeatTimeoutThreshold(intervalMs);

    this.heartbeatIntervalTimer = setInterval(() => {
      if (!worker.connected || !callbacks.isCurrentWorker(worker)) return;
      if (this.isRecoveringHeartbeat) return;

      if (Date.now() - this.lastHeartbeatAt > timeoutThreshold) {
        console.warn(`[STT] Heartbeat timeout (${timeoutThreshold / 1000}s), attempting reset_buffer first`);
        this.isRecoveringHeartbeat = true;
        try {
          worker.send({ type: 'reset_buffer' });
          worker.send({ type: 'ping' });
        } catch {}

        if (this.heartbeatResetTimer) clearTimeout(this.heartbeatResetTimer);
        this.heartbeatResetTimer = setTimeout(() => {
          if (
            !this.isRecoveringHeartbeat ||
            callbacks.isShuttingDown() ||
            this.activeHeartbeatWorker !== worker ||
            !callbacks.isCurrentWorker(worker)
          ) {
            return;
          }
          console.error('[STT] Worker did not recover after reset_buffer. Force restarting via SIGTERM...');
          callbacks.onForceRestartRequired(worker);
        }, HEARTBEAT_RECOVERY_GRACE_MS);
      } else {
        try {
          worker.send({ type: 'ping' });
        } catch {}
      }
    }, intervalMs);
  }

  private clearHeartbeatIntervalOnly(): void {
    if (this.heartbeatIntervalTimer) {
      clearInterval(this.heartbeatIntervalTimer);
      this.heartbeatIntervalTimer = null;
    }
  }

  stopHeartbeat(): void {
    this.clearInitTimer();
    this.clearHeartbeatIntervalOnly();
    if (this.heartbeatResetTimer) {
      clearTimeout(this.heartbeatResetTimer);
      this.heartbeatResetTimer = null;
    }
    this.isRecoveringHeartbeat = false;
    this.activeHeartbeatWorker = null;
  }

  handlePong(worker: cp.ChildProcess, now: number = Date.now()): boolean {
    if (this.activeHeartbeatWorker && this.activeHeartbeatWorker !== worker) {
      return false;
    }
    this.lastHeartbeatAt = now;
    if (this.isRecoveringHeartbeat) {
      console.log('[STT] Worker responded to ping/pong after reset_buffer, recovery avoided');
      this.isRecoveringHeartbeat = false;
      if (this.heartbeatResetTimer) {
        clearTimeout(this.heartbeatResetTimer);
        this.heartbeatResetTimer = null;
      }
      return true;
    }
    return false;
  }

  resetWorkerSession(): void {
    this.lastCircularBufferErrorTime = 0;
    this.consecutiveBufferResets = 0;
  }

  handleStderrChunk(errStr: string, now: number = Date.now()): CircularBufferAction {
    if (!errStr.includes('Invalid n: -')) {
      return 'ignore';
    }
    if (now - this.lastCircularBufferErrorTime <= CIRCULAR_BUFFER_MIN_INTERVAL_MS) {
      return 'ignore';
    }
    if (now - this.lastCircularBufferErrorTime > CIRCULAR_BUFFER_RESET_WINDOW_MS) {
      this.consecutiveBufferResets = 0;
    }
    this.lastCircularBufferErrorTime = now;
    this.consecutiveBufferResets++;
    console.error('[STT] Circular buffer error detected! Stack trace:\n' + new Error().stack);
    if (this.consecutiveBufferResets >= CIRCULAR_BUFFER_FALLBACK_COUNT) {
      console.warn('[STT] 3 consecutive buffer resets failed. Falling back to Whisper floor...');
      return 'fallback_to_whisper';
    }
    console.warn(`[STT] Buffer reset ${this.consecutiveBufferResets}/3 to recover from Invalid n error...`);
    return 'reset_buffer';
  }

  recordUnexpectedExit(now: number = Date.now()): { trippedCrashLoop: boolean; crashCount: number } {
    this.crashTimestamps = this.crashTimestamps.filter((t) => now - t < CRASH_HISTORY_WINDOW_MS);
    this.crashTimestamps.push(now);
    return {
      trippedCrashLoop: this.crashTimestamps.length >= CRASH_LOOP_LIMIT,
      crashCount: this.crashTimestamps.length
    };
  }

  getConsecutiveBufferResets(): number {
    return this.consecutiveBufferResets;
  }

  getCrashCount(now: number = Date.now()): number {
    return this.crashTimestamps.filter((t) => now - t < CRASH_HISTORY_WINDOW_MS).length;
  }
}
