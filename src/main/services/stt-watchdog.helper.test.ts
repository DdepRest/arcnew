import { describe, it, expect, vi } from 'vitest';
import { SttWatchdog, computeHeartbeatTimeoutThreshold } from './stt-watchdog.helper';

describe('stt-watchdog.helper', () => {
  describe('computeHeartbeatTimeoutThreshold', () => {
    it('computes 15000ms for active 2000ms interval and >=45000ms for eco 30000ms interval', () => {
      expect(computeHeartbeatTimeoutThreshold(2000)).toBe(15000);
      expect(computeHeartbeatTimeoutThreshold(30000)).toBe(45000);
    });
  });

  describe('SttWatchdog init timer and pong identity', () => {
    it('fires init timeout callback after 30000ms only if not cleared', () => {
      vi.useFakeTimers();
      try {
        const watchdog = new SttWatchdog();
        const worker = { connected: true, send: vi.fn() } as any;
        const onTimeout = vi.fn();

        watchdog.startInitTimer(worker, onTimeout, 30000);
        vi.advanceTimersByTime(29999);
        expect(onTimeout).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1);
        expect(onTimeout).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('updates lastHeartbeatAt only when handlePong is called for the activeHeartbeatWorker', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1000);
        const watchdog = new SttWatchdog();
        const worker1 = { connected: true, send: vi.fn() } as any;
        const worker2 = { connected: true, send: vi.fn() } as any;

        watchdog.startHeartbeat(worker1, 2000, {
          isCurrentWorker: (w) => w === worker1,
          isShuttingDown: () => false,
          onForceRestartRequired: vi.fn()
        });

        vi.setSystemTime(12000);
        // Pong from stale worker2 must be ignored
        expect(watchdog.handlePong(worker2, 12000)).toBe(false);

        vi.setSystemTime(17000);
        vi.advanceTimersByTime(2000);
        // Since worker1 did not pong and 17000 - 1000 = 16000 > 15000, recovery reset_buffer + ping is sent to worker1
        expect(worker1.send).toHaveBeenCalledWith({ type: 'reset_buffer' });
        expect(worker1.send).toHaveBeenCalledWith({ type: 'ping' });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('SttWatchdog two-stage heartbeat recovery and force restart', () => {
    it('sends reset_buffer + ping on first stall, waits 3000ms grace period, and invokes onForceRestartRequired if still unresponsive', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1000);
        const watchdog = new SttWatchdog();
        const worker = { connected: true, send: vi.fn() } as any;
        const onForceRestartRequired = vi.fn();

        watchdog.startHeartbeat(worker, 2000, {
          isCurrentWorker: (w) => w === worker,
          isShuttingDown: () => false,
          onForceRestartRequired
        });

        // Advance time past 15000ms threshold
        vi.setSystemTime(17000);
        vi.advanceTimersByTime(2000);

        expect(worker.send).toHaveBeenCalledWith({ type: 'reset_buffer' });
        expect(worker.send).toHaveBeenCalledWith({ type: 'ping' });
        expect(onForceRestartRequired).not.toHaveBeenCalled();

        // Advance 2999ms: grace timer has not fired yet
        vi.setSystemTime(19999);
        vi.advanceTimersByTime(2999);
        expect(onForceRestartRequired).not.toHaveBeenCalled();

        // Advance 1ms to hit 3000ms grace deadline without pong
        vi.setSystemTime(20000);
        vi.advanceTimersByTime(1);
        expect(onForceRestartRequired).toHaveBeenCalledTimes(1);
        expect(onForceRestartRequired).toHaveBeenCalledWith(worker);
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels force restart if worker responds with pong during the 3000ms grace period', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1000);
        const watchdog = new SttWatchdog();
        const worker = { connected: true, send: vi.fn() } as any;
        const onForceRestartRequired = vi.fn();

        watchdog.startHeartbeat(worker, 2000, {
          isCurrentWorker: (w) => w === worker,
          isShuttingDown: () => false,
          onForceRestartRequired
        });

        vi.setSystemTime(17000);
        vi.advanceTimersByTime(2000);
        expect(worker.send).toHaveBeenCalledWith({ type: 'reset_buffer' });

        // Worker responds at 18000ms (within 3000ms grace window)
        vi.setSystemTime(18000);
        expect(watchdog.handlePong(worker, 18000)).toBe(true);

        vi.setSystemTime(21000);
        vi.advanceTimersByTime(3000);
        expect(onForceRestartRequired).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('SttWatchdog stderr Invalid n: - escalation and 60s decay', () => {
    it('ignores errors within <= 2000ms, returns reset_buffer on 1st and 2nd qualifying errors, and fallback_to_whisper on 3rd', () => {
      let now = 100000;
      const watchdog = new SttWatchdog();

      expect(watchdog.handleStderrChunk('Some normal warning', now)).toBe('ignore');

      // 1st qualifying error
      expect(watchdog.handleStderrChunk('ORT Error: Invalid n: -5', now)).toBe('reset_buffer');
      expect(watchdog.getConsecutiveBufferResets()).toBe(1);

      // Within 2000ms (now + 1500): ignored
      now += 1500;
      expect(watchdog.handleStderrChunk('ORT Error: Invalid n: -5', now)).toBe('ignore');
      expect(watchdog.getConsecutiveBufferResets()).toBe(1);

      // After > 2000ms (now + 2100 from last reset): 2nd qualifying error
      now += 600;
      expect(watchdog.handleStderrChunk('ORT Error: Invalid n: -5', now)).toBe('reset_buffer');
      expect(watchdog.getConsecutiveBufferResets()).toBe(2);

      // After > 2000ms: 3rd qualifying error triggers fallback_to_whisper
      now += 2500;
      expect(watchdog.handleStderrChunk('ORT Error: Invalid n: -5', now)).toBe('fallback_to_whisper');
      expect(watchdog.getConsecutiveBufferResets()).toBe(3);
    });

    it('resets consecutiveBufferResets counter after > 60000ms of clean operation', () => {
      let now = 100000;
      const watchdog = new SttWatchdog();

      expect(watchdog.handleStderrChunk('Invalid n: -1', now)).toBe('reset_buffer');
      now += 3000;
      expect(watchdog.handleStderrChunk('Invalid n: -1', now)).toBe('reset_buffer');
      expect(watchdog.getConsecutiveBufferResets()).toBe(2);

      // 60001ms later: counter decays back to 0 first, then increments to 1
      now += 60001;
      expect(watchdog.handleStderrChunk('Invalid n: -1', now)).toBe('reset_buffer');
      expect(watchdog.getConsecutiveBufferResets()).toBe(1);
    });
  });

  describe('SttWatchdog crash-loop tracking across worker sessions', () => {
    it('preserves crashTimestamps across resetWorkerSession() and trips on 3rd crash within 30000ms', () => {
      let now = 50000;
      const watchdog = new SttWatchdog();

      expect(watchdog.recordUnexpectedExit(now)).toEqual({ trippedCrashLoop: false, crashCount: 1 });
      watchdog.resetWorkerSession();

      now += 10000;
      expect(watchdog.recordUnexpectedExit(now)).toEqual({ trippedCrashLoop: false, crashCount: 2 });
      watchdog.resetWorkerSession();

      now += 10000;
      expect(watchdog.recordUnexpectedExit(now)).toEqual({ trippedCrashLoop: true, crashCount: 3 });

      // After > 30000ms window expires, old crashes are pruned
      now += 35000;
      expect(watchdog.recordUnexpectedExit(now)).toEqual({ trippedCrashLoop: false, crashCount: 1 });
    });
  });
});
